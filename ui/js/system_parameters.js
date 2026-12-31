(() => {
  "use strict";

  const STORAGE_KEY = "levitaSystemParameters";
  const EMPTY_CSS_HREF = "data:text/css,";
  const FONT_OPTIONS = Object.freeze([
    { id: "inter", label: "Inter", stack: '"Inter", sans-serif' },
    { id: "arial", label: "Arial", stack: 'Arial, "Helvetica Neue", Helvetica, sans-serif' },
    { id: "trebuchet", label: "Trebuchet MS", stack: '"Trebuchet MS", Helvetica, sans-serif' },
    { id: "verdana", label: "Verdana", stack: 'Verdana, Geneva, sans-serif' },
    { id: "tahoma", label: "Tahoma", stack: 'Tahoma, Geneva, sans-serif' },
    { id: "georgia", label: "Georgia", stack: 'Georgia, "Times New Roman", serif' },
    { id: "times", label: "Times New Roman", stack: '"Times New Roman", Times, serif' },
    { id: "century_gothic", label: "Century Gothic", stack: '"Century Gothic", CenturyGothic, AppleGothic, sans-serif' }
  ]);
  const PERFORMANCE_MODES = Object.freeze(["auto", "full", "lite"]);
  const DEFAULTS = Object.freeze({
    louvorFontFamily: "inter",
    bibleAnimations: true,
    performanceMode: "full",
    accentColor: ""
  });

  const fontMap = new Map(FONT_OPTIONS.map((option) => [option.id, option]));
  const docEl = document.documentElement;
  const reducedMotionMq =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  let current = { ...DEFAULTS };
  let hydrateTimer = null;
  let hydrateAttempts = 0;
  let hydratePromise = null;
  let cachedCustomCssLink = null;
  let lastAppliedFontId = "";
  let lastAppliedProfile = "";
  let lastAppliedAccent = null;

  const isEmbeddedPreviewFrame = (() => {
    try {
      return window.self !== window.top && !window.frameElement?.hasAttribute("data-levita-dialog");
    } catch {
      return true;
    }
  })();

  const detectLowSpecHardware = () => {
    if (reducedMotionMq && reducedMotionMq.matches) return true;
    const cores = Number(navigator.hardwareConcurrency || 0);
    const memoryGb = Number(navigator.deviceMemory || 0);
    if (cores > 0 && cores <= 2) return true;
    if (memoryGb > 0 && memoryGb <= 4) return true;
    return false;
  };

  const darkenHex = (hex, factor = 0.78) => {
    const clean = String(hex || "").replace("#", "");
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return "#790000";
    const ch = (idx) => {
      const value = Math.round(parseInt(clean.slice(idx, idx + 2), 16) * factor);
      return Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0");
    };
    return `#${ch(0)}${ch(2)}${ch(4)}`;
  };

  const readStored = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULTS };
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : { ...DEFAULTS };
    } catch {
      return { ...DEFAULTS };
    }
  };

  const writeStored = (value) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // ignore storage failures
    }
  };

  const getFontOption = (value) => {
    const key = String(value || "").trim().toLowerCase();
    return fontMap.get(key) || fontMap.get(DEFAULTS.louvorFontFamily);
  };

  const normalizeBibleAnimations = (value) => {
    if (value === undefined || value === null) return DEFAULTS.bibleAnimations;
    if (value === false || value === 0) return false;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "false" || normalized === "0") return false;
    }
    return Boolean(value);
  };

  const normalizePerformanceMode = (value) => {
    const mode = String(value || DEFAULTS.performanceMode).trim().toLowerCase();
    return PERFORMANCE_MODES.includes(mode) ? mode : DEFAULTS.performanceMode;
  };

  const normalizeAccentColor = (value) => {
    const raw = String(value || "").trim();
    return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : "";
  };

  const normalize = (value) => {
    const source = value && typeof value === "object" ? value : {};
    return {
      louvorFontFamily: getFontOption(source.louvorFontFamily).id,
      bibleAnimations: normalizeBibleAnimations(source.bibleAnimations),
      performanceMode: normalizePerformanceMode(source.performanceMode),
      accentColor: normalizeAccentColor(source.accentColor)
    };
  };

  const resolveEffectivePerfProfile = (mode) => {
    if (mode === "lite") return "lite";
    if (mode === "full") return "full";
    return detectLowSpecHardware() ? "lite" : "full";
  };

  const applyCssVariables = (params) => {
    if (!docEl) return;
    if (params.louvorFontFamily !== lastAppliedFontId) {
      lastAppliedFontId = params.louvorFontFamily;
      const font = getFontOption(params.louvorFontFamily);
      docEl.style.setProperty("--levita-ui-font-family", font.stack);
      docEl.style.setProperty("--levita-lyrics-font-family", font.stack);
      docEl.style.setProperty(
        "--levita-script-font-family",
        `"Imperial Script", ${font.stack}, serif`
      );
    }

    const profile = resolveEffectivePerfProfile(params.performanceMode);
    if (profile !== lastAppliedProfile) {
      lastAppliedProfile = profile;
      docEl.classList.toggle("levita-perf-lite", profile === "lite");
      docEl.dataset.perfProfile = profile;
    }

    if (params.accentColor !== lastAppliedAccent) {
      lastAppliedAccent = params.accentColor;
      if (params.accentColor) {
        docEl.classList.add("levita-custom-accent");
        docEl.style.setProperty("--levita-accent", params.accentColor);
        docEl.style.setProperty("--levita-accent-dark", darkenHex(params.accentColor, 0.78));
      } else {
        docEl.classList.remove("levita-custom-accent");
        docEl.style.removeProperty("--levita-accent");
        docEl.style.removeProperty("--levita-accent-dark");
      }
    }
  };

  const loadUserCustomCss = async () => {
    if (!cachedCustomCssLink || !cachedCustomCssLink.isConnected) {
      cachedCustomCssLink = document.getElementById("user-custom-css-link");
    }
    const link = cachedCustomCssLink;
    if (!link) return;
    const api = window.pywebview && window.pywebview.api ? window.pywebview.api : null;
    if (!api || typeof api.get_custom_css_url !== "function") return;
    try {
      const href = String((await api.get_custom_css_url()) || "").trim();
      const safe = href && window.LevitaShared?.sanitizeUrl ? window.LevitaShared.sanitizeUrl(href) : href;
      const targetHref = safe || EMPTY_CSS_HREF;
      if (link.getAttribute("href") !== targetHref) {
        link.setAttribute("href", targetHref);
      }
      if (safe) {
        link.removeAttribute("disabled");
      } else {
        link.setAttribute("disabled", "true");
      }
    } catch {
      // custom.css é opcional
    }
  };

  // Registro seguro de ganchos para customização sem alterar o núcleo.
  const customHooks = new Map();
  const MAX_CUSTOM_HOOKS_PER_EVENT = 32;
  const LevitaCustom = {
    on(eventName, handler) {
      const key = String(eventName || "").trim();
      if (!key || typeof handler !== "function") return () => {};
      let set = customHooks.get(key);
      if (!set) customHooks.set(key, (set = new Set()));
      if (set.size >= MAX_CUSTOM_HOOKS_PER_EVENT) return () => {};
      set.add(handler);
      return () => set.delete(handler);
    },
    emit(eventName, detail) {
      const set = customHooks.get(String(eventName || "").trim());
      if (!set) return;
      for (const fn of set) {
        try {
          fn(detail);
        } catch (error) {
          console.warn("[LevitaCustom] hook error:", error);
        }
      }
    },
    setCssVar(name, value) {
      const prop = String(name || "").trim();
      if (!/^--[a-zA-Z0-9_-]{1,64}$/.test(prop)) return false;
      document.documentElement?.style.setProperty(prop, String(value ?? ""));
      return true;
    },
    getPerformanceProfile() {
      return resolveEffectivePerfProfile(current.performanceMode);
    },
    reloadCustomCss: loadUserCustomCss
  };

  const applyFromPayload = (payload, options = {}) => {
    current = normalize(payload);
    applyCssVariables(current);
    if (options.persist !== false) {
      writeStored(current);
    }
    LevitaCustom.emit("systemParameters", { ...current });
    return { ...current };
  };

  const getCurrent = () => ({ ...current });

  const hydrateFromApi = () => {
    const api = window.pywebview && window.pywebview.api ? window.pywebview.api : null;
    if (!api || typeof api.get_system_parameters !== "function") {
      return Promise.resolve(getCurrent());
    }
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      try {
        const payload = await api.get_system_parameters();
        const applied = applyFromPayload(payload?.systemParameters || payload, { persist: true });
        loadUserCustomCss();
        return applied;
      } catch {
        return getCurrent();
      } finally {
        hydratePromise = null;
      }
    })();
    return hydratePromise;
  };

  const scheduleHydrate = () => {
    // Prévias embutidas não instalam pywebview; evita polling de 10s por iframe.
    if (isEmbeddedPreviewFrame || hydrateTimer !== null) return;
    hydrateTimer = window.setInterval(async () => {
      hydrateAttempts += 1;
      const apiReady =
        window.pywebview &&
        window.pywebview.api &&
        typeof window.pywebview.api.get_system_parameters === "function";
      if (apiReady) {
        window.clearInterval(hydrateTimer);
        hydrateTimer = null;
        await hydrateFromApi();
        return;
      }
      if (hydrateAttempts >= 40) {
        window.clearInterval(hydrateTimer);
        hydrateTimer = null;
      }
    }, 250);
  };

  applyFromPayload(readStored(), { persist: false });

  window.addEventListener("levitaSystemParametersChanged", (event) => {
    applyFromPayload(event?.detail || {}, { persist: true });
  });

  window.addEventListener("pywebviewready", () => {
    hydrateFromApi();
  });

  if (window.pywebview && window.pywebview.api) {
    window.setTimeout(() => {
      hydrateFromApi();
    }, 0);
  } else {
    scheduleHydrate();
  }

  window.LevitaCustom = window.LevitaCustom || LevitaCustom;
  window.LevitaSystemParameters = {
    FONT_OPTIONS,
    PERFORMANCE_MODES,
    DEFAULTS,
    normalize,
    getCurrent,
    getFontOption,
    detectLowSpecHardware,
    resolveEffectivePerfProfile,
    applyFromPayload,
    hydrateFromApi,
    loadUserCustomCss
  };
})();
