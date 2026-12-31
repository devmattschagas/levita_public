(() => {
  const DEFAULT_THEME_ID = "eventos_especiais";
  const ALTERNATE_THEME_ID = "novo_tema";
  const LEGACY_THEME_ALIASES = {
    padrao: DEFAULT_THEME_ID,
    eventos: ALTERNATE_THEME_ID
  };

  const normalizeThemeId = (value, fallback = DEFAULT_THEME_ID) => {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return fallback;
    return LEGACY_THEME_ALIASES[raw] || raw;
  };

  const defaultThemes = [
    {
      id: "coletanea_2027",
      name: "ICM 2027 Oficial",
      description: "Tema oficial da projeção 2027",
      preview: "LOUVOR",
      order: 1,
      previewColors: {
        bgStart: "#2a4e5a",
        bgMid: "#24434e",
        bgEnd: "#1b333c",
        border: "#15262d",
        bandStart: "#4a5e63",
        bandEnd: "#5d7176",
        bandText: "#dccc67",
        text: "#ffffff"
      }
    },
    {
      id: DEFAULT_THEME_ID,
      name: "ICM Padrão",
      description: "Tema principal customizado",
      preview: "LOUVOR",
      order: 2,
      previewColors: {
        bgStart: "#1e3a5f",
        bgMid: "#1e3a5f",
        bgEnd: "#1e3a5f",
        border: "#0f172a",
        bandStart: "#7f0d0d",
        bandEnd: "#7f0d0d",
        bandText: "#f8fafc",
        text: "#f8fafc"
      }
    },
    {
      id: ALTERNATE_THEME_ID,
      name: "ICM Eventos",
      description: "Tema alternativo customizado",
      preview: "VIGILIA",
      previewColors: {
        bgStart: "#1e3a5f",
        bgMid: "#1e3a5f",
        bgEnd: "#1e3a5f",
        border: "#0f172a",
        bandStart: "#8b0f12",
        bandEnd: "#b31320",
        bandText: "#ffeea3",
        text: "#f8fafc"
      }
    }
  ];

  const defaultPages = [
    {
      id: "louvores",
      name: "Louvores",
      icon: "ph-presentation-chart",
      position: "top",
      order: 1,
      htmlPath: "paginas/louvores/index.html",
      scriptPath: "paginas/louvores/page.js",
      stylePath: "paginas/louvores/page.css"
    },
    {
      id: "biblia",
      name: "Bíblia",
      icon: "ph-book-open",
      position: "top",
      order: 2,
      htmlPath: "paginas/biblia/index.html",
      scriptPath: "paginas/biblia/page.js",
      stylePath: "paginas/biblia/page.css"
    },
    {
      id: "personalizado",
      name: "Personalizado",
      icon: "ph-layout",
      position: "top",
      order: 3,
      htmlPath: "paginas/personalizado/index.html",
      scriptPath: "paginas/personalizado/page.js",
      stylePath: "paginas/personalizado/page.css"
    },
    {
      id: "configuracoes",
      name: "Configurações",
      icon: "ph-gear",
      position: "bottom",
      order: 99,
      htmlPath: "paginas/configuracoes/index.html",
      scriptPath: "paginas/configuracoes/page.js",
      stylePath: "paginas/configuracoes/page.css",
      required: true
    }
  ];

  const EMPTY_STYLESHEET_HREF = "data:text/css,";
  const MAX_SCRIPT_CACHE = 64;
  const MAX_STYLE_CACHE = 32;
  const MAX_PAGE_HTML_CACHE = 16;
  const SCRIPT_LOAD_TIMEOUT_MS = 8000;
  const STYLE_LOAD_TIMEOUT_MS = 300;
  const scriptPromises = new Map();
  const stylePromises = new Map();
  const pageHtmlCache = new Map();
  const navButtonById = new Map();

  const setBoundedMap = (map, key, value, maxSize) => {
    if (map.has(key)) map.delete(key);
    if (map.size >= maxSize) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, value);
    return value;
  };

  const appState = {
    pages: [],
    pageById: {},
    activePageId: "",
    templates: [],
    selectedThemeId: "",
    themeMeta: null,
    louvorRenderMode: "slide",
    projectionFrozen: false,
    scriptsLoaded: new Set(),
    templateListeners: new Set(),
    louvorModeListeners: new Set(),
    accessibilityListeners: new Set(),
    freezeListeners: new Set(),
    initialized: false,
    openToken: 0,
    sessionReady: false,
    sessionState: {
      projectionThemeId: "",
      louvorRenderMode: "slide",
      bibleState: {
        translationId: "",
        bookId: "",
        chapterIndex: 0,
        verseIndex: 0,
        hasSelection: false
      },
      accessibility: {
        enabled: false,
        mode: "hybrid",
        position: "bottom-right",
        size: "medium",
        shape: "rounded",
        cameraDeviceId: "",
        cameraMirror: true,
        bpm: 60,
        maxRate: 1.8
      }
    }
  };

  const navTop = document.getElementById("nav-pages");
  const navBottom = document.getElementById("nav-pages-bottom");
  const pageRoot = document.getElementById("page-root");
  const pageStyleLink = document.getElementById("page-style-link");
  const globalFreezeBanner = document.getElementById("global-freeze-banner");
  const API_BOOTSTRAP_TIMEOUT_MS = 2200;

  const escapeHtml = (value) => {
    if (window.LevitaShared && typeof window.LevitaShared.escapeHtml === "function") {
      return window.LevitaShared.escapeHtml(value);
    }
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  const getStoredValue = (key) => {
    try {
      return localStorage.getItem(key) || "";
    } catch (error) {
      return "";
    }
  };

  const setStoredValue = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (error) {
      // ignore
    }
  };

  const getApi = () =>
    window.pywebview &&
    window.pywebview.api
      ? window.pywebview.api
      : null;

  const withApiTimeout = async (factory, fallbackValue = null, timeoutMs = API_BOOTSTRAP_TIMEOUT_MS) => {
    let timerId = null;
    try {
      const timeoutPromise = new Promise((resolve) => {
        timerId = window.setTimeout(() => resolve(fallbackValue), timeoutMs);
      });
      const value = await Promise.race([Promise.resolve().then(factory), timeoutPromise]);
      return value;
    } catch (error) {
      return fallbackValue;
    } finally {
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    }
  };

  const hasSessionApi = () => {
    const api = getApi();
    return Boolean(
      api &&
      typeof api.get_ui_session_state === "function" &&
      typeof api.save_ui_session_state === "function"
    );
  };

  const normalizeAccessibilityState = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const bpmRaw = Number(source.bpm ?? 60);
    const maxRateRaw = Number(source.maxRate ?? 1.8);
    const bpm = Number.isFinite(bpmRaw) ? Math.max(30, Math.min(240, Math.round(bpmRaw))) : 60;
    const maxRate = Number.isFinite(maxRateRaw)
      ? Math.max(1, Math.min(4, Math.round(maxRateRaw * 100) / 100))
      : 1.8;
    const modeRaw = String(source.mode || "hybrid").trim().toLowerCase();
    const mode = ["hybrid", "track", "camera", "pack"].includes(modeRaw) ? modeRaw : "hybrid";
    const posRaw = String(source.position || "bottom-right").trim().toLowerCase();
    const position = ["bottom-right", "bottom-left", "top-right", "top-left"].includes(posRaw)
      ? posRaw
      : "bottom-right";
    const sizeRaw = String(source.size || "medium").trim().toLowerCase();
    const size = ["small", "medium", "large"].includes(sizeRaw) ? sizeRaw : "medium";
    const shapeRaw = String(source.shape || "rounded").trim().toLowerCase();
    const shape = ["rounded", "circle"].includes(shapeRaw) ? shapeRaw : "rounded";
    const signPackId = String(source.signPackId || "bzs").trim() || "bzs";
    const showGlossCaption = source.showGlossCaption !== false;
    return {
      enabled: Boolean(source.enabled),
      mode,
      position,
      size,
      shape,
      cameraDeviceId: String(source.cameraDeviceId || "").trim(),
      cameraMirror: source.cameraMirror !== false,
      bpm,
      maxRate,
      signPackId,
      showGlossCaption
    };
  };

  const persistUiSessionState = async (patch) => {
    const api = getApi();
    if (!api || typeof api.save_ui_session_state !== "function") return;
    if (!patch || typeof patch !== "object") return;
    try {
      const payload = await api.save_ui_session_state(patch);
      const session = payload?.session;
      if (session && typeof session === "object") {
        appState.sessionState = {
          ...appState.sessionState,
          ...session,
          bibleState: {
            ...(appState.sessionState.bibleState || {}),
            ...(session.bibleState && typeof session.bibleState === "object"
              ? session.bibleState
              : {})
          }
        };
      }
    } catch (error) {
      // ignore persistence errors and keep UI running
    }
  };

  const hydrateUiSessionState = async (forceApi = false) => {
    const api = getApi();
    const fallback = {
      projectionThemeId: normalizeThemeId(getStoredValue("levitaProjectionTheme") || DEFAULT_THEME_ID),
      louvorRenderMode: normalizeLouvorRenderMode(getStoredValue("levitaLouvorRenderMode") || "slide"),
      bibleState: {
        translationId: "",
        bookId: "",
        chapterIndex: 0,
        verseIndex: 0,
        hasSelection: false
      },
      accessibility: normalizeAccessibilityState({
        enabled: getStoredValue("levitaAccessibilityEnabled") === "1",
        mode: getStoredValue("levitaAccessibilityMode") || "hybrid",
        bpm: getStoredValue("levitaAccessibilityBpm") || "60",
        maxRate: getStoredValue("levitaAccessibilityMaxRate") || "1.8",
        signPackId: getStoredValue("levitaAccessibilitySignPack") || "bzs",
        showGlossCaption: getStoredValue("levitaAccessibilityGlossCaption") !== "0"
      })
    };
    if (!api || typeof api.get_ui_session_state !== "function") {
      if (forceApi && appState.sessionReady) {
        return appState.sessionState;
      }
      appState.sessionState = fallback;
      appState.sessionReady = true;
      return fallback;
    }
    try {
      const payload = await withApiTimeout(() => api.get_ui_session_state(), null);
      const session = payload && typeof payload === "object" ? payload : {};
      appState.sessionState = {
        projectionThemeId: normalizeThemeId(String(session.projectionThemeId || fallback.projectionThemeId)),
        louvorRenderMode: normalizeLouvorRenderMode(
          String(session.louvorRenderMode || fallback.louvorRenderMode)
        ),
        bibleState:
          session.bibleState && typeof session.bibleState === "object"
            ? { ...fallback.bibleState, ...session.bibleState }
            : fallback.bibleState,
        accessibility: normalizeAccessibilityState(session.accessibility || fallback.accessibility)
      };
      setStoredValue("levitaProjectionTheme", appState.sessionState.projectionThemeId);
      setStoredValue("levitaLouvorRenderMode", appState.sessionState.louvorRenderMode);
      setStoredValue(
        "levitaAccessibilityEnabled",
        appState.sessionState.accessibility.enabled ? "1" : "0"
      );
      setStoredValue("levitaAccessibilityBpm", String(appState.sessionState.accessibility.bpm));
      setStoredValue(
        "levitaAccessibilityMaxRate",
        String(appState.sessionState.accessibility.maxRate)
      );
      setStoredValue(
        "levitaAccessibilitySignPack",
        String(appState.sessionState.accessibility.signPackId || "bzs")
      );
      setStoredValue(
        "levitaAccessibilityGlossCaption",
        appState.sessionState.accessibility.showGlossCaption !== false ? "1" : "0"
      );
      appState.sessionReady = true;
      return appState.sessionState;
    } catch (error) {
      appState.sessionState = fallback;
      appState.sessionReady = true;
      return fallback;
    }
  };

  const getThemeById = (themeId) => {
    const normalizedId = normalizeThemeId(themeId, "");
    return appState.templates.find((theme) => theme.id === normalizedId);
  };

  const getStoredBoolean = (key) => {
    try {
      const value = localStorage.getItem(key);
      return value === "1" || value === "true";
    } catch (error) {
      return false;
    }
  };

  const setTemplateStyles = (theme) => {
    const link = document.getElementById("template-theme-link");
    if (!link) return;
    const href = theme?.cssHref || EMPTY_STYLESHEET_HREF;
    link.setAttribute("href", href);
    if (href === EMPTY_STYLESHEET_HREF) {
      link.setAttribute("disabled", "true");
    } else {
      link.removeAttribute("disabled");
    }
  };

  const notifyTemplates = () => {
    const payload = {
      templates: appState.templates,
      selectedThemeId: appState.selectedThemeId
    };
    appState.templateListeners.forEach((callback) => {
      try {
        callback(payload);
      } catch (error) {
        // ignore
      }
    });
    window.dispatchEvent(new CustomEvent("levitaTemplatesChanged", { detail: payload }));
  };

  const normalizeLouvorRenderMode = (mode) => {
    if (mode === "levita") return "levita";
    if (mode === "levita+") return "levita+";
    return "slide";
  };

  const notifyLouvorMode = () => {
    const mode = appState.louvorRenderMode;
    appState.louvorModeListeners.forEach((callback) => {
      try {
        callback(mode);
      } catch (error) {
        // ignore
      }
    });
  };

  const notifyProjectionFreeze = () => {
    const frozen = appState.projectionFrozen;
    appState.freezeListeners.forEach((callback) => {
      try {
        callback(frozen);
      } catch (error) {
        // ignore
      }
    });
  };

  const notifyAccessibility = () => {
    const payload = normalizeAccessibilityState(appState.sessionState.accessibility);
    appState.accessibilityListeners.forEach((callback) => {
      try {
        callback(payload);
      } catch (error) {
        // ignore
      }
    });
    window.dispatchEvent(
      new CustomEvent("levitaAccessibilityChanged", {
        detail: payload
      })
    );
  };

  // Versão desta compilação da interface. Sem ela, os arquivos das páginas servidos de dentro
  // do APK (data zerada, sem ?v=) podiam continuar vindo do cache após atualizar o app.
  const UI_BUILD_VERSION = "20261216-celular";
  const withBuildVersion = (href) => {
    const value = String(href || "");
    if (!value || value.startsWith("data:") || /[?&]v=/.test(value)) return value;
    return `${value}${value.includes("?") ? "&" : "?"}v=${UI_BUILD_VERSION}`;
  };

  // Mede a claridade média de uma imagem (miniatura 24x16).
  const measureImageLuminance = (src) =>
    new Promise((resolve) => {
      if (!src || typeof Image !== "function") {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 24;
          canvas.height = 16;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 24, 16);
          const data = ctx.getImageData(0, 0, 24, 16).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          }
          resolve(sum / (data.length / 4));
        } catch (error) {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });

  // Temas de fundo claro gravados com letra clara (ex.: "ICM Eventos": creme com
  // letra branca) ficavam ilegíveis. O fundo é medido ao carregar o tema e, se for
  // claro, a projeção usa tinta escura para a letra (ver projection_templates).
  const LIGHT_BACKGROUND_LUMINANCE = 175;
  const CONTRAST_CACHE_KEY = "levitaContrastCache";
  const MAX_CONTRAST_CACHE = 32;
  let contrastCache = null;

  const readContrastCache = () => {
    if (contrastCache) return contrastCache;
    contrastCache = new Map();
    try {
      const raw = localStorage.getItem(CONTRAST_CACHE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
          if (typeof v === "number" && Number.isFinite(v)) {
            contrastCache.set(k, v);
            if (contrastCache.size >= MAX_CONTRAST_CACHE) break;
          }
        }
      }
    } catch {
      // ignora cache inválido
    }
    return contrastCache;
  };

  const writeContrastCache = (key, luminance) => {
    if (!key || !Number.isFinite(luminance)) return;
    const cache = readContrastCache();
    setBoundedMap(cache, key, Math.round(luminance * 10) / 10, MAX_CONTRAST_CACHE);
    try {
      localStorage.setItem(CONTRAST_CACHE_KEY, JSON.stringify(Object.fromEntries(cache)));
    } catch {
      // ignore storage errors
    }
  };

  const resolveThemeAsset = (theme, path) => {
    const value = String(path || "").trim();
    if (!value) return "";
    const base = theme?.basePath || theme?.assetBase || "";
    const renderer = window.LevitaProjectionRenderer;
    return renderer?.resolveAsset ? renderer.resolveAsset(base, value) : value;
  };

  const inkFromLuminance = (luminance) =>
    Number.isFinite(luminance) && luminance >= LIGHT_BACKGROUND_LUMINANCE
      ? { text: "#7a0f14", title: "#8b0f12" }
      : null;

  const measureAndCacheInk = async (theme, path) => {
    const src = resolveThemeAsset(theme, path);
    if (!src) return null;
    const cache = readContrastCache();
    if (cache.has(src)) return inkFromLuminance(cache.get(src));
    const luminance = await measureImageLuminance(src);
    if (Number.isFinite(luminance)) writeContrastCache(src, luminance);
    return inkFromLuminance(luminance);
  };

  const annotateThemeContrast = async (theme, { includeLouvor = true, includeBible = true } = {}) => {
    if (!theme || typeof theme !== "object") return theme;
    const existing = theme.contrastInk && typeof theme.contrastInk === "object" ? theme.contrastInk : {};
    const louvorSrc = resolveThemeAsset(theme, theme.louvorBgImage);
    const bibliaSrc = resolveThemeAsset(theme, theme.bibliaBgImage);
    const cache = readContrastCache();
    const needsLouvorFetch = Boolean(louvorSrc) && !cache.has(louvorSrc) && !includeLouvor;
    const needsBibleFetch = Boolean(bibliaSrc) && !cache.has(bibliaSrc) && !includeBible;
    const [louvor, biblia] = await Promise.all([
      needsLouvorFetch ? Promise.resolve(existing.louvor ?? null) : measureAndCacheInk(theme, theme.louvorBgImage),
      needsBibleFetch ? Promise.resolve(existing.biblia ?? null) : measureAndCacheInk(theme, theme.bibliaBgImage)
    ]);
    theme.contrastInk = { louvor, biblia };
    if (needsLouvorFetch) {
      theme._louvorContrastPending = true;
    } else {
      delete theme._louvorContrastPending;
    }
    if (needsBibleFetch) {
      theme._bibliaContrastPending = true;
    } else {
      delete theme._bibliaContrastPending;
    }
    return theme;
  };

  const ensureLouvorContrast = async (theme = appState.themeMeta) => {
    if (!theme || !theme._louvorContrastPending) return theme;
    const louvor = await measureAndCacheInk(theme, theme.louvorBgImage);
    theme.contrastInk = { ...(theme.contrastInk || {}), louvor };
    delete theme._louvorContrastPending;
    if (theme === appState.themeMeta) {
      notifyTemplates();
    }
    return theme;
  };

  const ensureBibleContrast = async (theme = appState.themeMeta) => {
    if (!theme || !theme._bibliaContrastPending) return theme;
    const biblia = await measureAndCacheInk(theme, theme.bibliaBgImage);
    theme.contrastInk = { ...(theme.contrastInk || {}), biblia };
    delete theme._bibliaContrastPending;
    if (theme === appState.themeMeta) {
      notifyTemplates();
    }
    return theme;
  };

  window.LevitaThemeContrast = {
    annotate: annotateThemeContrast,
    ensureLouvor: ensureLouvorContrast,
    ensureBible: ensureBibleContrast
  };

  let themeLoadToken = 0;

  const THEME_CACHE_SCHEMA_VERSION = 3;

  const themeSignature = (theme) => {
    if (!theme || typeof theme !== "object") return "";
    return JSON.stringify({
      id: normalizeThemeId(theme.id || "", ""),
      cssHref: theme.cssHref || "",
      louvorBgImage: theme.louvorBgImage || "",
      bibliaBgImage: theme.bibliaBgImage || "",
      previewColors: theme.previewColors || null,
      louvorSlides: theme.louvorSlides || null,
      bibliaSlides: theme.bibliaSlides || null,
      contrastInk: theme.contrastInk || null
    });
  };

  const readCachedThemeMeta = (expectedId = "") => {
    try {
      const raw = localStorage.getItem("levitaThemeMeta");
      if (!raw) return null;
      if (/#706100|#706600/i.test(raw)) {
        localStorage.removeItem("levitaThemeMeta");
        return null;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || parsed._cacheVersion !== THEME_CACHE_SCHEMA_VERSION) {
        localStorage.removeItem("levitaThemeMeta");
        return null;
      }
      if (expectedId) {
        const cachedId = normalizeThemeId(parsed.id || "", "");
        if (cachedId && cachedId !== normalizeThemeId(expectedId, "")) {
          return null;
        }
      }
      return parsed;
    } catch (error) {
      return null;
    }
  };

  /**
   * Aplica o tema de projeção ativo sem limpar `themeMeta` antes da resposta do backend.
   * Isso evita que a Bíblia ou Louvores caiam no layout fallback azul/vermelho durante o carregamento.
   */
  const applyProjectionTheme = async (themeId, options = {}) => {
    const persist = options?.persist !== false;
    let nextId = normalizeThemeId(themeId || DEFAULT_THEME_ID);
    if (!getThemeById(nextId)) {
      nextId = appState.templates[0]?.id || DEFAULT_THEME_ID;
    }
    // Comparar com o tema que estava na tela antes de consultar o cache.
    // O tema recuperado pode já ser o novo, mas a prévia continua no anterior.
    const prevSig = themeSignature(appState.themeMeta);
    const previousId = appState.selectedThemeId;
    const token = ++themeLoadToken;
    appState.selectedThemeId = nextId;
    const theme = getThemeById(nextId);
    setTemplateStyles(theme);
    setStoredValue("levitaProjectionTheme", nextId);

    // Mantém o themeMeta em cache se compatível até que o backend retorne o template atualizado
    const cachedMeta = readCachedThemeMeta(nextId);
    if (cachedMeta && (!appState.themeMeta || normalizeThemeId(appState.themeMeta.id || "", "") !== nextId)) {
      appState.themeMeta = cachedMeta;
    }

    if (persist) {
      appState.sessionState.projectionThemeId = nextId;
      persistUiSessionState({ projectionThemeId: nextId });
    }

    let loadedUnchanged = false;
    if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.load_template === "function") {
      try {
        const payload = await withApiTimeout(() => window.pywebview.api.load_template(nextId), null);
        if (token !== themeLoadToken) return appState.themeMeta;
        if (payload && payload.theme) {
          const prevInk =
            appState.themeMeta && normalizeThemeId(appState.themeMeta.id || "", "") === nextId
              ? appState.themeMeta.contrastInk
              : null;
          if (prevInk && !payload.theme.contrastInk) {
            payload.theme.contrastInk = prevInk;
          }
          loadedUnchanged = Boolean(prevSig && prevSig === themeSignature(payload.theme));
          appState.themeMeta = payload.theme;
          const wantLouvorContrast =
            appState.louvorRenderMode !== "slide" || appState.activePageId === "configuracoes";
          const wantBibleContrast =
            appState.activePageId === "biblia" || appState.activePageId === "configuracoes";
          const beforeJson = JSON.stringify(payload.theme.contrastInk || null);
          annotateThemeContrast(payload.theme, {
            includeLouvor: wantLouvorContrast,
            includeBible: wantBibleContrast
          })
            .then((annotated) => {
              if (token !== themeLoadToken) return;
              try {
                localStorage.setItem(
                  "levitaThemeMeta",
                  JSON.stringify(Object.assign({}, annotated, { _cacheVersion: THEME_CACHE_SCHEMA_VERSION }))
                );
              } catch (error) {
                // ignore
              }
              if (JSON.stringify(annotated?.contrastInk || null) !== beforeJson) {
                notifyTemplates();
              }
            })
            .catch(() => {});
        }
      } catch (error) {
        console.warn("[Levita] theme meta load failed", error);
      }
    }

    if (token === themeLoadToken) {
      setTemplateStyles(getThemeById(appState.selectedThemeId));
      if (previousId !== nextId || !loadedUnchanged || options?.forceNotify) {
        notifyTemplates();
      }
    }
    return appState.themeMeta;
  };

  const getLouvorRenderMode = () => appState.louvorRenderMode;
  const getThemeMeta = () => appState.themeMeta;

  const getProjectionFrozen = () => appState.projectionFrozen;

  let syncChannel = null;
  try {
    if (typeof BroadcastChannel === "function") {
      syncChannel = new BroadcastChannel("levita-sync");
    }
  } catch (err) {
    syncChannel = null;
  }

  // Carregadores sob demanda com deduplicação e limites fixos (evitam bloquear a primeira pintura).
  const loadScript = (rawSrc) => {
    const src = withBuildVersion(rawSrc);
    if (!src) return Promise.resolve(false);
    if (appState.scriptsLoaded.has(src)) return Promise.resolve(true);
    const pending = scriptPromises.get(src);
    if (pending) return pending;

    const existing = document.querySelector(`script[src="${src.replace(/"/g, '\\"')}"]`);
    if (
      existing &&
      (existing.dataset.levitaLoaded === "1" ||
        (!existing.async && document.readyState === "complete"))
    ) {
      appState.scriptsLoaded.add(src);
      return Promise.resolve(true);
    }

    const promise = new Promise((resolve) => {
      let settled = false;
      let timerId = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) window.clearTimeout(timerId);
        if (ok) {
          appState.scriptsLoaded.add(src);
        } else {
          scriptPromises.delete(src);
        }
        resolve(ok);
      };
      const script = existing || document.createElement("script");
      script.addEventListener("load", () => {
        script.dataset.levitaLoaded = "1";
        finish(true);
      }, { once: true });
      script.addEventListener("error", () => finish(false), { once: true });
      timerId = window.setTimeout(() => finish(false), SCRIPT_LOAD_TIMEOUT_MS);
      if (!existing) {
        script.src = src;
        script.async = true;
        document.body.appendChild(script);
      }
    });
    return setBoundedMap(scriptPromises, src, promise, MAX_SCRIPT_CACHE);
  };

  const loadScripts = async (list) => {
    const items = Array.isArray(list) ? list : [];
    let allOk = true;
    for (let i = 0; i < items.length; i += 1) {
      const ok = await loadScript(items[i]);
      if (!ok) allOk = false;
    }
    return allOk;
  };

  const loadStyle = (rawHref, id = "") => {
    const href = withBuildVersion(rawHref);
    if (!href) return Promise.resolve(false);
    const pending = stylePromises.get(href);
    if (pending) return pending;
    const existing = id ? document.getElementById(id) : document.querySelector(`link[rel="stylesheet"][href="${href.replace(/"/g, '\\"')}"]`);
    if (existing && existing.dataset.levitaLoaded === "1") {
      return Promise.resolve(true);
    }
    const promise = new Promise((resolve) => {
      let settled = false;
      let timerId = null;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (timerId !== null) window.clearTimeout(timerId);
        if (!ok) stylePromises.delete(href);
        resolve(ok);
      };
      const link = existing || document.createElement("link");
      link.addEventListener("load", () => {
        link.dataset.levitaLoaded = "1";
        finish(true);
      }, { once: true });
      link.addEventListener("error", () => finish(false), { once: true });
      timerId = window.setTimeout(() => finish(true), STYLE_LOAD_TIMEOUT_MS);
      if (!existing) {
        link.rel = "stylesheet";
        if (id) link.id = id;
        link.href = href;
        const anchor = document.getElementById("page-style-link");
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(link, anchor);
        else document.head.appendChild(link);
      }
    });
    return setBoundedMap(stylePromises, href, promise, MAX_STYLE_CACHE);
  };

  const ensureAccessibility = async () => {
    const ok = await loadScripts(["js/sign_pack_engine.js", "js/accessibility_engine.js"]);
    if (ok) syncAccessibilityCamera(appState.sessionState.accessibility);
    return ok;
  };

  const ensureLevitaPlus = () =>
    loadScripts([
      "js/levita_plus_steps.js",
      "js/levita_plus_media_engine.js",
      "projection_templates/levita_plus.js"
    ]);

  const ensureSignPoseEditor = async () => {
    const ok = await loadScript("js/sign_pack_engine.js");
    if (window.LevitaSignPoseEditor) return ok;
    return (await loadScript("js/sign_pose_editor.js")) && ok;
  };

  const ensureBibleTemplate = () => loadScript("projection_templates/bible.js");

  const ensurePageDependencies = (pageId) => {
    if (pageId === "biblia") {
      return Promise.all([
        loadStyle("phosphor/fill/style.css", "phosphor-fill-link"),
        loadScript("paginas/biblia/trechos.js"),
        ensureBibleTemplate(),
        ensureBibleContrast()
      ]);
    }
    if (pageId === "configuracoes") {
      return Promise.all([
        ensureBibleTemplate(),
        ensureBibleContrast(),
        ensureLouvorContrast(),
        ensureAccessibility(),
        ensureSignPoseEditor()
      ]);
    }
    if (pageId === "louvores" && appState.louvorRenderMode === "levita+") {
      return ensureLevitaPlus();
    }
    return Promise.resolve();
  };

  const updateGlobalFreezeBanner = (frozen) => {
    if (!globalFreezeBanner) return;
    globalFreezeBanner.classList.toggle("hidden", !frozen);
  };

  const setProjectionFrozen = (value) => {
    const frozen = Boolean(value);
    appState.projectionFrozen = frozen;
    setStoredValue("levitaProjectionFrozen", frozen ? "1" : "0");
    updateGlobalFreezeBanner(frozen);
    notifyProjectionFreeze();
    window.dispatchEvent(
      new CustomEvent("levitaProjectionFreezeChanged", { detail: { frozen } })
    );
    if (syncChannel) {
      try {
        syncChannel.postMessage({ type: "freeze", frozen });
      } catch (err) {
        // ignore channel error
      }
    }
  };

  const syncAccessibilityCamera = (accState) => {
    const engine = window.LevitaAccessibilityEngine;
    if (!engine) return;
    const wantsCamera =
      Boolean(accState?.enabled) &&
      (accState.mode === "camera" || accState.mode === "hybrid");
    if (wantsCamera) {
      engine.startCamera(accState.cameraDeviceId || "").catch(() => {});
    } else {
      engine.stopCamera();
    }
  };

  const setLouvorRenderMode = (mode, options = {}) => {
    const persist = options?.persist !== false;
    const normalized = normalizeLouvorRenderMode(mode);
    appState.louvorRenderMode = normalized;
    setStoredValue("levitaLouvorRenderMode", normalized);
    if (normalized !== "slide") ensureLouvorContrast();
    if (normalized === "levita+") {
      ensureLevitaPlus().then(() => {
        if (appState.louvorRenderMode === "levita+") {
          notifyLouvorMode();
          window.dispatchEvent(new CustomEvent("levitaLouvorModeChanged", { detail: { mode: normalized } }));
        }
      });
    } else {
      notifyLouvorMode();
      window.dispatchEvent(new CustomEvent("levitaLouvorModeChanged", { detail: { mode: normalized } }));
    }
    if (persist) {
      appState.sessionState.louvorRenderMode = normalized;
      persistUiSessionState({ louvorRenderMode: normalized });
    }
  };

  const getAccessibilityState = () =>
    normalizeAccessibilityState(appState.sessionState.accessibility);

  const setAccessibilityState = (patch, options = {}) => {
    const persist = options?.persist !== false;
    const wasEnabled = appState.sessionState.accessibility.enabled;
    const next = normalizeAccessibilityState({
      ...appState.sessionState.accessibility,
      ...(patch && typeof patch === "object" ? patch : {})
    });
    appState.sessionState.accessibility = next;
    setStoredValue("levitaAccessibilityEnabled", next.enabled ? "1" : "0");
    setStoredValue("levitaAccessibilityMode", next.mode);
    setStoredValue("levitaAccessibilityPosition", next.position);
    setStoredValue("levitaAccessibilitySize", next.size);
    setStoredValue("levitaAccessibilityShape", next.shape);
    setStoredValue("levitaAccessibilityCameraId", next.cameraDeviceId);
    setStoredValue("levitaAccessibilityCameraMirror", next.cameraMirror ? "1" : "0");
    setStoredValue("levitaAccessibilityBpm", String(next.bpm));
    setStoredValue("levitaAccessibilityMaxRate", String(next.maxRate));
    setStoredValue("levitaAccessibilitySignPack", next.signPackId);
    setStoredValue("levitaAccessibilityGlossCaption", next.showGlossCaption ? "1" : "0");
    if (wasEnabled !== next.enabled) {
      try {
        syncChannel?.postMessage({ type: "accessibility-enabled", enabled: next.enabled });
      } catch (err) {
        // The storage event also synchronizes the output windows.
      }
    }
    if (next.enabled && !window.LevitaAccessibilityEngine) {
      ensureAccessibility().then(() => {
        notifyAccessibility();
      });
    } else {
      syncAccessibilityCamera(next);
    }
    notifyAccessibility();
    if (persist) {
      persistUiSessionState({ accessibility: next });
    }
  };

  const onProjectionFreezeChanged = (callback) => {
    if (typeof callback !== "function") return () => {};
    appState.freezeListeners.add(callback);
    callback(appState.projectionFrozen);
    return () => {
      appState.freezeListeners.delete(callback);
    };
  };

  const onLouvorRenderModeChanged = (callback) => {
    if (typeof callback !== "function") return () => {};
    appState.louvorModeListeners.add(callback);
    callback(appState.louvorRenderMode);
    return () => {
      appState.louvorModeListeners.delete(callback);
    };
  };

  const onAccessibilityChanged = (callback) => {
    if (typeof callback !== "function") return () => {};
    appState.accessibilityListeners.add(callback);
    callback(getAccessibilityState());
    return () => {
      appState.accessibilityListeners.delete(callback);
    };
  };

  const onTemplatesChanged = (callback) => {
    if (typeof callback !== "function") return () => {};
    appState.templateListeners.add(callback);
    callback({
      templates: appState.templates,
      selectedThemeId: appState.selectedThemeId
    });
    return () => {
      appState.templateListeners.delete(callback);
    };
  };

  const loadTemplates = async (forceApi = false) => {
    let templates = [];
    const apiReady =
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.list_templates === "function";
    if (apiReady) {
      try {
        const payload = await withApiTimeout(() => window.pywebview.api.list_templates(), []);
        templates = Array.isArray(payload) ? payload : [];
      } catch (error) {
        templates = [];
      }
    }

    if (!templates.length && !apiReady && !forceApi) {
      templates = defaultThemes.map((theme) => ({ ...theme, cssHref: "" }));
    }

    if (!templates.length) {
      templates = defaultThemes.map((theme) => ({ ...theme, cssHref: "" }));
    }

    const templatesListChanged =
      templates.length !== appState.templates.length ||
      templates.some((t, i) => {
        const cur = appState.templates[i];
        return !cur || cur.id !== String(t?.id || "").toLowerCase() || cur.name !== t?.name || cur.cssHref !== t?.cssHref;
      });
    appState.templates = templates.map((theme) => ({
      ...theme,
      id: String(theme?.id || "").toLowerCase()
    }));

    const stored =
      appState.sessionState.projectionThemeId ||
      getStoredValue("levitaProjectionTheme") ||
      DEFAULT_THEME_ID;
    const storedTheme = getThemeById(stored);
    const selected = storedTheme || appState.templates[0];
    await applyProjectionTheme(selected?.id || DEFAULT_THEME_ID, {
      persist: false,
      forceNotify: templatesListChanged
    });
  };

  const normalizePage = (page) => {
    const id = String(page?.id || "").toLowerCase();
    const orderValue = Number(page?.order);
    return {
      id,
      name: String(page?.name || id || "Página"),
      icon: String(page?.icon || "ph-squares-four"),
      position: page?.position === "bottom" ? "bottom" : "top",
      order: Number.isFinite(orderValue) ? orderValue : 999,
      htmlHref: String(page?.htmlHref || ""),
      scriptHref: String(page?.scriptHref || ""),
      styleHref: String(page?.styleHref || ""),
      htmlPath: String(page?.htmlPath || ""),
      scriptPath: String(page?.scriptPath || ""),
      stylePath: String(page?.stylePath || ""),
      required: Boolean(page?.required)
    };
  };

  const buildNavButton = (page) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.pageId = page.id;
    button.className =
      "nav-btn w-full h-12 rounded-lg flex items-center px-3 gap-4 transition-all text-slate-400 hover:text-white";

    const icon = document.createElement("i");
    icon.className = `ph-bold ${page.icon} text-xl shrink-0`;

    const label = document.createElement("span");
    label.className = "nav-label text-sm font-black uppercase tracking-widest";
    label.setAttribute("data-i18n", `nav.${page.id}`);
    label.textContent =
      (window.LevitaI18n && window.LevitaI18n.t(`nav.${page.id}`, page.name)) || page.name;

    button.appendChild(icon);
    button.appendChild(label);

    return button;
  };

  const renderNav = () => {
    if (!navTop || !navBottom) return;
    navTop.innerHTML = "";
    navBottom.innerHTML = "";
    navButtonById.clear();

    const topFrag = document.createDocumentFragment();
    const bottomFrag = document.createDocumentFragment();
    appState.pages.forEach((page) => {
      const button = buildNavButton(page);
      navButtonById.set(page.id, button);
      if (page.id === appState.activePageId) {
        button.classList.add("nav-btn-active");
      }
      if (page.position === "bottom") {
        bottomFrag.appendChild(button);
      } else {
        topFrag.appendChild(button);
      }
    });
    navTop.appendChild(topFrag);
    navBottom.appendChild(bottomFrag);
  };

  let activeNavButton = null;
  const setActiveNavButton = (pageId) => {
    const nextButton = navButtonById.get(pageId) || null;
    if (activeNavButton && activeNavButton !== nextButton) {
      activeNavButton.classList.remove("nav-btn-active");
    }
    if (nextButton) {
      nextButton.classList.add("nav-btn-active");
    } else if (navButtonById.size === 0) {
      document.querySelectorAll(".nav-btn").forEach((button) => {
        button.classList.toggle("nav-btn-active", button.dataset.pageId === pageId);
      });
    }
    activeNavButton = nextButton;
  };

  const loadPageHtml = async (page) => {
    if (!page) return "";
    const cached = pageHtmlCache.get(page.id);
    if (cached) return cached;

    let html = "";
    const apiReady =
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.get_page_html === "function";
    if (apiReady) {
      try {
        const res = await withApiTimeout(() => window.pywebview.api.get_page_html(page.id), "");
        if (res) html = String(res);
      } catch {
        // Usar a URL direta se a ponte ainda estiver iniciando.
      }
    }

    if (!html) {
      const href = withBuildVersion(page.htmlHref || page.htmlPath);
      if (href) {
        try {
          const response = await fetch(href);
          if (response.ok) html = await response.text();
        } catch {
          html = "";
        }
      }
    }

    if (html) setBoundedMap(pageHtmlCache, page.id, html, MAX_PAGE_HTML_CACHE);
    return html;
  };

  const ensurePageScript = (page) => {
    if (!page) return Promise.resolve();
    const src = page.scriptHref || page.scriptPath;
    if (!src) return Promise.resolve();
    return loadScript(src);
  };

  const ensurePageStyle = (page) =>
    new Promise((resolve) => {
      if (!pageStyleLink) {
        resolve();
        return;
      }
      const href = withBuildVersion(page?.styleHref || page?.stylePath || "");
      if (!href) {
        pageStyleLink.setAttribute("href", EMPTY_STYLESHEET_HREF);
        pageStyleLink.removeAttribute("data-page-style");
        resolve();
        return;
      }
      if (pageStyleLink.getAttribute("href") === href) {
        resolve();
        return;
      }
      const done = () => {
        pageStyleLink.removeEventListener("load", done);
        pageStyleLink.removeEventListener("error", done);
        resolve();
      };
      pageStyleLink.addEventListener("load", done, { once: true });
      pageStyleLink.addEventListener("error", done, { once: true });
      pageStyleLink.setAttribute("data-page-style", page.id || "");
      pageStyleLink.setAttribute("href", href);
      window.setTimeout(done, 300);
    });

  const openPage = async (pageId, { trigger } = {}) => {
    if (!pageRoot) return;
    const page = appState.pageById[pageId];
    if (!page) return;

    if (appState.activePageId === pageId && pageRoot.innerHTML) {
      return;
    }

    const token = appState.openToken + 1;
    appState.openToken = token;

    window.LevitaProjectionSession.detach();
    const previousId = appState.activePageId;
    appState.activePageId = pageId;
    setActiveNavButton(pageId);
    setStoredValue("levitaActivePage", pageId);

    if (previousId && window.LevitaPages && window.LevitaPages[previousId]) {
      const previousPage = window.LevitaPages[previousId];
      if (typeof previousPage.cleanup === "function") {
        try {
          previousPage.cleanup();
        } catch (error) {
          // ignore
        }
      }
    }

    if (!pageHtmlCache.has(page.id)) {
      pageRoot.innerHTML =
        "<div class=\"h-full w-full flex items-center justify-center text-slate-400 text-sm font-bold uppercase tracking-widest\">Carregando...</div>";
    }

    const [html] = await Promise.all([
      loadPageHtml(page),
      ensurePageStyle(page),
      ensurePageDependencies(pageId),
      ensurePageScript(page)
    ]);
    if (appState.openToken !== token) return;

    pageRoot.innerHTML = html ||
      "<div class=\"h-full w-full flex items-center justify-center text-slate-400 text-sm font-bold uppercase tracking-widest\">Página não encontrada</div>";

    if (window.LevitaI18n && typeof window.LevitaI18n.apply === "function") {
      window.LevitaI18n.apply(pageRoot);
    }

    if (appState.openToken !== token) return;

    if (window.LevitaPages && window.LevitaPages[pageId]) {
      const currentPage = window.LevitaPages[pageId];
      if (typeof currentPage.init === "function") {
        try {
          currentPage.init({ root: pageRoot, app: window.LevitaApp });
        } catch (error) {
          pageRoot.innerHTML =
            "<div class=\"h-full w-full flex items-center justify-center text-slate-400 text-sm font-bold uppercase tracking-widest\">Falha ao iniciar página</div>";
        }
      }
    }
  };

  const loadPages = async (forceApi = false) => {
    let pages = [];
    const apiReady =
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.list_pages === "function";

    if (apiReady) {
      try {
        const payload = await withApiTimeout(() => window.pywebview.api.list_pages(), []);
        pages = Array.isArray(payload) ? payload : [];
      } catch (error) {
        pages = [];
      }
    }

    if (!pages.length && !apiReady && !forceApi) {
      pages = defaultPages;
    }

    if (!pages.length) {
      pages = defaultPages;
    }

    const normalized = pages.map(normalizePage).filter((page) => page.id);
    normalized.sort((a, b) => {
      if (a.position !== b.position) {
        return a.position === "bottom" ? 1 : -1;
      }
      if (a.order !== b.order) return a.order - b.order;
      return a.id.localeCompare(b.id);
    });

    appState.pages = normalized;
    appState.pageById = normalized.reduce((acc, page) => {
      acc[page.id] = page;
      return acc;
    }, {});

    renderNav();

    const stored = getStoredValue("levitaActivePage");
    let targetId = stored && appState.pageById[stored] ? stored : "";
    if (!targetId && appState.pageById[appState.activePageId]) {
      targetId = appState.activePageId;
    }
    if (!targetId) {
      targetId = appState.pages[0]?.id || "";
    }
    if (targetId) {
      openPage(targetId);
    }
  };

  const handleNavClick = (event) => {
    const target = event.target.closest("[data-page-id]");
    if (!target) return;
    const pageId = target.dataset.pageId;
    if (pageId) {
      openPage(pageId, { trigger: target });
    }
  };

  const init = () => {
    if (appState.initialized) return;
    appState.initialized = true;

    if (navTop) navTop.addEventListener("click", handleNavClick);
    if (navBottom) navBottom.addEventListener("click", handleNavClick);

    window.LevitaPages = window.LevitaPages || {};
    window.LevitaApp = {
      getTemplates: () => [...appState.templates],
      getSelectedThemeId: () => appState.selectedThemeId,
      listLouvorCollections: async () => {
        if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.list_louvor_collections === "function") {
          return await window.pywebview.api.list_louvor_collections();
        }
        return [];
      },
      listLouvorSongs: async (collectionId) => {
        if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.list_louvor_songs === "function") {
          return await window.pywebview.api.list_louvor_songs(collectionId);
        }
        return [];
      },
      listAccessibilityTracks: async () => {
        if (
          window.pywebview &&
          window.pywebview.api &&
          typeof window.pywebview.api.list_accessibility_tracks === "function"
        ) {
          return await window.pywebview.api.list_accessibility_tracks();
        }
        return [];
      },
      listSignPacks: async () => {
        if (
          window.pywebview &&
          window.pywebview.api &&
          typeof window.pywebview.api.list_sign_packs === "function"
        ) {
          return await window.pywebview.api.list_sign_packs();
        }
        return [];
      },
      loadSignPack: async (packId) => {
        if (
          window.pywebview &&
          window.pywebview.api &&
          typeof window.pywebview.api.load_sign_pack === "function"
        ) {
          return await window.pywebview.api.load_sign_pack(packId);
        }
        return null;
      },
      suggestSignGloss: async (text, packId) => {
        if (
          window.pywebview &&
          window.pywebview.api &&
          typeof window.pywebview.api.suggest_sign_gloss === "function"
        ) {
          return await window.pywebview.api.suggest_sign_gloss(text, packId);
        }
        return { tokens: [], gloss: "" };
      },
      applyProjectionTheme,
      getThemeMeta,
      getUiSessionState: () => ({ ...appState.sessionState }),
      refreshTemplates: (forceApi = true) => loadTemplates(Boolean(forceApi)),
      onTemplatesChanged,
      getLouvorRenderMode,
      setLouvorRenderMode,
      onLouvorRenderModeChanged,
      getAccessibilityState,
      setAccessibilityState,
      onAccessibilityChanged,
      getProjectionFrozen,
      setProjectionFrozen,
      onProjectionFreezeChanged,
      loadScript,
      loadScripts,
      loadStyle,
      ensureAccessibility,
      ensureLevitaPlus,
      ensureSignPoseEditor,
      ensureBibleTemplate,
      openPage
    };

    const storedLouvorMode =
      appState.sessionState.louvorRenderMode ||
      getStoredValue("levitaLouvorRenderMode") ||
      "slide";
    appState.louvorRenderMode = normalizeLouvorRenderMode(storedLouvorMode);
    appState.projectionFrozen = getStoredBoolean("levitaProjectionFrozen");
    updateGlobalFreezeBanner(appState.projectionFrozen);
    notifyLouvorMode();
    notifyAccessibility();
    notifyProjectionFreeze();

    let bootstrapToken = 0;
    const runBootstrap = async (forceApi = false) => {
      const token = ++bootstrapToken;
      try {
        // Inicia sessão, páginas e temas em paralelo (sem cascata sequencial no boot).
        const sessionPromise = hydrateUiSessionState(forceApi).then(async (session) => {
          if (token !== bootstrapToken) return session;
          const nextMode = normalizeLouvorRenderMode(
            session?.louvorRenderMode || getStoredValue("levitaLouvorRenderMode") || "slide"
          );
          const modeChanged = nextMode !== appState.louvorRenderMode;
          appState.louvorRenderMode = nextMode;
          appState.sessionState.accessibility = normalizeAccessibilityState(
            session?.accessibility
          );
          const eagerDeps = [];
          if (appState.louvorRenderMode === "levita+") eagerDeps.push(ensureLevitaPlus());
          if (appState.sessionState.accessibility.enabled) eagerDeps.push(ensureAccessibility());
          if (eagerDeps.length) await Promise.all(eagerDeps);
          if (token !== bootstrapToken) return session;
          if (modeChanged || appState.louvorRenderMode === "levita+") notifyLouvorMode();
          notifyAccessibility();
          if (appState.louvorRenderMode !== "slide") ensureLouvorContrast();
          return session;
        });
        const pagesPromise = loadPages(Boolean(forceApi));
        const templatesPromise = loadTemplates(Boolean(forceApi));
        const [session] = await Promise.all([sessionPromise, pagesPromise, templatesPromise]);
        if (token !== bootstrapToken) return;
        const wantedTheme = normalizeThemeId(
          session?.projectionThemeId || getStoredValue("levitaProjectionTheme") || DEFAULT_THEME_ID
        );
        if (wantedTheme && wantedTheme !== appState.selectedThemeId && getThemeById(wantedTheme)) {
          await applyProjectionTheme(wantedTheme, { persist: false });
        }
      } catch (error) {
        if (token !== bootstrapToken) return;
        console.error("[Levita] bootstrap failed, using local fallback", error);
        await Promise.all([
          loadTemplates(false),
          loadPages(false)
        ]);
      }
    };

    let backendBootstrapDone = false;
    let pollId = null;
    const stopPoll = () => {
      if (pollId !== null) {
        window.clearInterval(pollId);
        pollId = null;
      }
    };
    const runBackendBootstrapIfReady = () => {
      if (backendBootstrapDone) return;
      if (!hasSessionApi()) return;
      backendBootstrapDone = true;
      stopPoll();
      runBootstrap(true);
    };

    if (hasSessionApi()) {
      backendBootstrapDone = true;
      runBootstrap(true);
      return;
    }

    if (window.pywebview) {
      // Immediate local bootstrap avoids a blank UI when backend API is delayed.
      runBootstrap(false);
      window.addEventListener("pywebviewready", runBackendBootstrapIfReady, { once: true });
      const pollStart = Date.now();
      pollId = window.setInterval(() => {
        runBackendBootstrapIfReady();
        if (backendBootstrapDone || Date.now() - pollStart > 10000) {
          stopPoll();
          if (!backendBootstrapDone) {
            // Hard fallback for unexpected API startup failures.
            backendBootstrapDone = true;
            runBootstrap(false);
          }
        }
      }, 120);
      return;
    }

    runBootstrap(false);
  };

  const showOnboarding = (forceOpen = false) => {
    const guideVersion = "2";
    if (!forceOpen) {
      try {
        if (localStorage.getItem("levita_onboarded") === guideVersion) return;
      } catch (e) {
        return;
      }
    }

    const existing = document.getElementById("levita-onboarding");
    if (existing) existing.remove();

    const tr = (key, fallback) =>
      (window.LevitaI18n && window.LevitaI18n.t(key, fallback)) || fallback;

    const overlay = document.createElement("div");
    overlay.id = "levita-onboarding";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "levita-onboarding-title");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:99999;background:rgba(2,6,23,0.78);backdrop-filter:blur(6px);" +
      "display:flex;align-items:center;justify-content:center;padding:1.5rem;";

    const card = document.createElement("div");
    card.style.cssText =
      "background:#ffffff;border-radius:1.25rem;padding:2rem 2.25rem;max-width:min(34rem,92vw);width:100%;" +
      "box-shadow:0 1.5rem 3.75rem rgba(2,6,23,0.45);border:1px solid #e2e8f0;max-height:90vh;overflow:auto;";

    const previousFocus = document.activeElement;
    card.innerHTML = `
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.75rem;margin-bottom:0.875rem;">
        <div style="display:flex;align-items:center;gap:0.75rem;min-width:0;">
          <div style="width:2.75rem;height:2.75rem;border-radius:0.75rem;background:#fef2f2;color:#990000;display:flex;align-items:center;justify-content:center;font-size:1.5rem;flex-shrink:0;">
            <i class="ph-bold ph-leaf"></i>
          </div>
          <div>
            <div style="font-size:0.75rem;font-weight:900;letter-spacing:0.14em;text-transform:uppercase;color:#990000;">${escapeHtml(tr("onboarding.badge", "Bem-vindo ao Levita"))}</div>
            <h2 id="levita-onboarding-title" style="font-size:1.2rem;font-weight:900;color:#0f172a;margin:0.125rem 0 0;">${escapeHtml(tr("onboarding.title", "Projeção acessível, bonita e simples para sua igreja"))}</h2>
          </div>
        </div>
        <button type="button" data-guide-close aria-label="${escapeHtml(tr("common.close", "Fechar"))}" title="${escapeHtml(tr("common.close", "Fechar"))}" style="width:2.25rem;height:2.25rem;border-radius:0.65rem;border:1px solid #e2e8f0;background:#f8fafc;color:#475569;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0;font-size:1.1rem;line-height:1;">
          <i class="ph-bold ph-x" aria-hidden="true"></i>
        </button>
      </div>
      <div data-guide-page="0" style="display:flex;flex-direction:column;gap:0.75rem;margin:1.25rem 0 1.6rem;">
        <div style="display:flex;gap:0.75rem;align-items:flex-start;padding:0.75rem 0.875rem;border-radius:0.75rem;background:#f8fafc;border:1px solid #e2e8f0;">
          <i class="ph-bold ph-magnifying-glass" style="font-size:1.25rem;color:#990000;margin-top:0.125rem;"></i>
          <div>
            <div style="font-size:0.9rem;font-weight:800;color:#1e293b;">${escapeHtml(tr("onboarding.step1Title", "1. Escolha um louvor ou versículo"))}</div>
            <div style="font-size:0.825rem;color:#475569;margin-top:0.125rem;">${escapeHtml(tr("onboarding.step1Desc", "Use a barra de busca em qualquer idioma ou navegue pela Bíblia."))}</div>
          </div>
        </div>
        <div style="display:flex;gap:0.75rem;align-items:flex-start;padding:0.75rem 0.875rem;border-radius:0.75rem;background:#f8fafc;border:1px solid #e2e8f0;">
          <i class="ph-bold ph-broadcast" style="font-size:1.25rem;color:#990000;margin-top:0.125rem;"></i>
          <div>
            <div style="font-size:0.9rem;font-weight:800;color:#1e293b;">${escapeHtml(tr("onboarding.step2Title", "2. Clique em PROJETAR"))}</div>
            <div style="font-size:0.825rem;color:#475569;margin-top:0.125rem;">${escapeHtml(tr("onboarding.step2Desc", "O conteúdo vai direto para o telão. Use as setas do teclado para avançar slides."))}</div>
          </div>
        </div>
        <div style="display:flex;gap:0.75rem;align-items:flex-start;padding:0.75rem 0.875rem;border-radius:0.75rem;background:#f8fafc;border:1px solid #e2e8f0;">
          <i class="ph-bold ph-hand-waving" style="font-size:1.25rem;color:#990000;margin-top:0.125rem;"></i>
          <div>
            <div style="font-size:0.9rem;font-weight:800;color:#1e293b;">${escapeHtml(tr("onboarding.step3Title", "3. Acessibilidade e personalização"))}</div>
            <div style="font-size:0.825rem;color:#475569;margin-top:0.125rem;">${escapeHtml(tr("onboarding.step3Desc", "Ative língua de sinais (vídeo ou câmera do intérprete), temas e idioma nos Ajustes."))}</div>
          </div>
        </div>
      </div>
      <section data-guide-page="1" style="display:none;flex-direction:column;gap:0.75rem;margin:1.25rem 0 1.6rem;">
        <h3 tabindex="-1" style="font-size:1.1rem;font-weight:850;color:#0f172a;outline:none;">${escapeHtml(tr("onboarding.offlineTitle", "Língua de sinais offline"))}</h3>
        <p style="padding:0.75rem 0.875rem;background:#fff5d9;border-radius:0.65rem;color:#402800;font-weight:700;">${escapeHtml(tr("onboarding.offlineNotice", "O avatar está em desenvolvimento e o repertório é incompleto. O aviso aparece junto ao avatar na projeção."))}</p>
        <p style="font-size:0.9rem;color:#475569;">${escapeHtml(tr("onboarding.offlineEditor", "Em Ajustes → Língua de Sinais → Editor de sinais offline, escolha uma palavra ou expressão, mova o avatar em cada pose e salve a sequência no pacote selecionado."))}</p>
      </section>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem;">
        <span data-guide-index aria-live="polite" style="font-size:0.85rem;color:#475569;">1 / 2</span>
        <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
          <button type="button" data-guide-back hidden style="color:#7f1d1d;padding:0.6rem;font-weight:750;">${escapeHtml(tr("onboarding.backButton", "Voltar"))}</button>
        <button type="button" id="levita-onboarding-start" style="background:#990000;color:#ffffff;border:none;padding:0.75rem 1.75rem;border-radius:0.75rem;font-size:0.9rem;font-weight:800;cursor:pointer;text-transform:uppercase;letter-spacing:0.08em;">
          ${escapeHtml(tr("onboarding.nextButton", "Continuar"))}
        </button>
        </div>
      </div>
    `;

    overlay.appendChild(card);
    document.body.appendChild(overlay);

    const onGuideKeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeGuide();
      }
    };
    const closeGuide = () => {
      document.removeEventListener("keydown", onGuideKeydown, true);
      overlay.remove();
      try {
        localStorage.setItem("levita_onboarded", guideVersion);
      } catch (e) {
        // ignore
      }
      if (previousFocus && typeof previousFocus.focus === "function" && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
    const startBtn = card.querySelector("#levita-onboarding-start");
    const backBtn = card.querySelector("[data-guide-back]");
    const closeBtn = card.querySelector("[data-guide-close]");
    const pages = Array.from(card.querySelectorAll("[data-guide-page]"));
    let page = 0;
    const showPage = (index) => {
      page = index;
      pages.forEach((element, number) => { element.style.display = number === page ? "flex" : "none"; });
      backBtn.hidden = page === 0;
      card.querySelector("[data-guide-index]").textContent = `${page + 1} / ${pages.length}`;
      startBtn.textContent = page === 0
        ? tr("onboarding.nextButton", "Continuar")
        : tr("onboarding.startButton", "Começar a usar");
      if (page === 1) pages[page].querySelector("h3").focus();
      else startBtn.focus();
    };
    document.addEventListener("keydown", onGuideKeydown, true);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeGuide();
    });
    if (closeBtn) closeBtn.addEventListener("click", closeGuide);
    backBtn.addEventListener("click", () => showPage(0));
    startBtn.addEventListener("click", () => {
      if (page === 0) showPage(1);
      else closeGuide();
    });
    startBtn.focus();
  };

  const bindShellControls = () => {
    const pinBtn = document.getElementById("sidebar-pin-btn");
    const guideBtn = document.getElementById("sidebar-guide-btn");
    const unfreezeBtn = document.getElementById("global-unfreeze-btn");
    const sidebar = document.getElementById("main-sidebar");

    const applySidebarPinned = (pinned) => {
      document.body.classList.toggle("sidebar-pinned", pinned);
      if (sidebar) sidebar.classList.toggle("sidebar--pinned", pinned);
      if (pinBtn) {
        pinBtn.classList.toggle("is-active", pinned);
        const label = pinBtn.querySelector(".nav-label");
        const key = pinned ? "app.unpinSidebar" : "app.pinSidebar";
        const text =
          (window.LevitaI18n && window.LevitaI18n.t(key, pinned ? "Soltar menu" : "Fixar menu")) ||
          (pinned ? "Soltar menu" : "Fixar menu");
        pinBtn.setAttribute("data-i18n-title", key);
        pinBtn.setAttribute("data-i18n-aria-label", key);
        pinBtn.title = text;
        pinBtn.setAttribute("aria-label", text);
        pinBtn.setAttribute("aria-pressed", pinned ? "true" : "false");
        if (label) {
          label.setAttribute("data-i18n", key);
          label.textContent = text;
        }
      }
    };

    // Default = unpinned (smooth hover expand/collapse over content as requested!)
    applySidebarPinned(getStoredValue("levitaSidebarPinned") === "1");

    if (pinBtn) {
      pinBtn.addEventListener("click", () => {
        const nextPinned = !document.body.classList.contains("sidebar-pinned");
        setStoredValue("levitaSidebarPinned", nextPinned ? "1" : "0");
        applySidebarPinned(nextPinned);
      });
    }

    if (guideBtn) {
      guideBtn.addEventListener("click", () => showOnboarding(true));
    }

    if (unfreezeBtn) {
      unfreezeBtn.addEventListener("click", () => setProjectionFrozen(false));
    }

    updateGlobalFreezeBanner(appState.projectionFrozen);
  };

  bindShellControls();

  let mainCloseConfirmOpen = false;
  window.addEventListener("levitaMainRequestClose", async () => {
    if (mainCloseConfirmOpen) return;
    mainCloseConfirmOpen = true;
    try {
      const message =
        "O Editor de Louvores tem alterações não salvas. Se você sair do Levita agora, as modificações serão perdidas.";
      const discard = window.LevitaConfirmModal?.confirm
        ? await window.LevitaConfirmModal.confirm({
            title: "Alterações não salvas",
            message,
            confirmLabel: "Descartar e sair",
            cancelLabel: "Continuar editando",
            danger: true
          })
        : false;
      if (discard) {
        await window.pywebview?.api?.confirm_close_main_window?.().catch(() => {});
      } else {
        window.pywebview?.api?.cancel_close_main_window?.().catch(() => {});
      }
    } finally {
      mainCloseConfirmOpen = false;
    }
  });

  const startApp = () => {
    const i18nPromise =
      window.LevitaI18n && typeof window.LevitaI18n.init === "function"
        ? window.LevitaI18n.init().catch((err) => {
            console.warn("[Levita] i18n init fallback", err);
          })
        : Promise.resolve();
    init();
    // Não bloqueia o boot pelo idioma; aguarda só antes do guia de boas-vindas.
    i18nPromise.finally(() => showOnboarding(false));
  };

  startApp();
})();
