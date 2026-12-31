(() => {
  "use strict";
  // Modular i18n engine backed by editable JSON files in app/locales/*.json.
  const STORAGE_KEY = "levitaLocale";
  const DEFAULT_LOCALE = "pt-BR";
  const I18N_SELECTOR = "[data-i18n],[data-i18n-placeholder],[data-i18n-title],[data-i18n-aria-label]";
  const MAX_FLAT_KEYS = 4096;
  const MAX_FLATTEN_DEPTH = 12;
  const FALLBACK_LOCALES = [
    { code: "pt-BR", name: "Português (Brasil)", nativeName: "Português (Brasil)", direction: "ltr" },
    { code: "es", name: "Español", nativeName: "Español", direction: "ltr" },
    { code: "ru", name: "Русский", nativeName: "Русский", direction: "ltr" },
    { code: "en", name: "English", nativeName: "English", direction: "ltr" }
  ];

  const docEl = document.documentElement;
  let cachedUrlLang;
  const readUrlLang = () => {
    if (cachedUrlLang !== undefined) return cachedUrlLang;
    try {
      const fromUrl = new URLSearchParams(window.location.search).get("lang");
      cachedUrlLang = fromUrl && fromUrl.trim() ? fromUrl.trim() : "";
    } catch {
      cachedUrlLang = "";
    }
    return cachedUrlLang;
  };

  const state = {
    code: DEFAULT_LOCALE,
    messages: {},
    flatMap: new Map(),
    available: [...FALLBACK_LOCALES],
    initialized: false
  };

  const rebuildFlatMap = (messages) => {
    const map = new Map();
    if (!messages || typeof messages !== "object") return map;
    const stack = [{ obj: messages, prefix: "", depth: 0 }];
    while (stack.length && map.size < MAX_FLAT_KEYS) {
      const { obj, prefix, depth } = stack.pop();
      if (depth > MAX_FLATTEN_DEPTH) continue;
      for (const key of Object.keys(obj)) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        const val = obj[key];
        const fullKey = prefix ? `${prefix}.${key}` : key;
        if (typeof val === "string") {
          map.set(fullKey, val);
          if (map.size >= MAX_FLAT_KEYS) break;
        } else if (val && typeof val === "object" && !Array.isArray(val)) {
          stack.push({ obj: val, prefix: fullKey, depth: depth + 1 });
        }
      }
    }
    return map;
  };

  const listeners = new Set();
  let syncChannel = null;
  try {
    if (typeof BroadcastChannel === "function") {
      syncChannel = new BroadcastChannel("levita-sync");
    }
  } catch (err) {
    syncChannel = null;
  }

  const getApi = () =>
    window.pywebview && window.pywebview.api ? window.pywebview.api : null;

  const readStoredLocale = () => {
    const fromUrl = readUrlLang();
    if (fromUrl) return fromUrl;
    try {
      return localStorage.getItem(STORAGE_KEY) || DEFAULT_LOCALE;
    } catch (err) {
      return DEFAULT_LOCALE;
    }
  };

  const writeStoredLocale = (code) => {
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch (err) {
      // ignore storage errors
    }
  };

  const lookup = (key) => {
    if (!key) return undefined;
    return state.flatMap.get(String(key));
  };

  const t = (key, fallback = "", vars = null) => {
    let text = lookup(key);
    if (text === undefined) {
      text = fallback || key;
    }
    if (vars && typeof vars === "object") {
      for (const [k, v] of Object.entries(vars)) {
        text = text.replaceAll(`{${k}}`, String(v ?? ""));
      }
    }
    return text;
  };

  const setAttrIfChanged = (el, attr, value) => {
    if (el.getAttribute(attr) !== value) {
      el.setAttribute(attr, value);
    }
  };

  const apply = (root = document) => {
    if (!root || !root.querySelectorAll) return;
    if (root === document) {
      const nextCode = state.code || DEFAULT_LOCALE;
      if (docEl.lang !== nextCode) docEl.lang = nextCode;
      const dir = state.messages?._meta?.direction || "ltr";
      if (docEl.dir !== dir) docEl.dir = dir;
      const appTitle = lookup("app.title");
      if (appTitle && document.body && !document.body.dataset.editorMode && document.title !== appTitle) {
        document.title = appTitle;
      }
    }

    // Única varredura no DOM em vez de 4 querySelectorAll separados.
    const nodes = root.querySelectorAll(I18N_SELECTOR);
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      const textKey = el.getAttribute("data-i18n");
      if (textKey) {
        const translated = state.flatMap.get(textKey);
        if (translated !== undefined && el.textContent !== translated) {
          el.textContent = translated;
        }
      }
      const placeholderKey = el.getAttribute("data-i18n-placeholder");
      if (placeholderKey) {
        const translated = state.flatMap.get(placeholderKey);
        if (translated !== undefined) setAttrIfChanged(el, "placeholder", translated);
      }
      const titleKey = el.getAttribute("data-i18n-title");
      if (titleKey) {
        const translated = state.flatMap.get(titleKey);
        if (translated !== undefined) setAttrIfChanged(el, "title", translated);
      }
      const ariaKey = el.getAttribute("data-i18n-aria-label");
      if (ariaKey) {
        const translated = state.flatMap.get(ariaKey);
        if (translated !== undefined) setAttrIfChanged(el, "aria-label", translated);
      }
    }
  };

  const notify = () => {
    apply(document);
    listeners.forEach((cb) => {
      try {
        cb(state.code, state.messages);
      } catch (err) {
        console.warn("[LevitaI18n] listener error", err);
      }
    });
    window.dispatchEvent(
      new CustomEvent("levitaI18nApplied", {
        detail: { code: state.code, messages: state.messages }
      })
    );
  };

  const fetchLocaleHttp = async (code) => {
    const clean = encodeURIComponent(code || DEFAULT_LOCALE);
    const candidates = [
      `/assets/locales/${clean}.json`,
      `../locales/${clean}.json`
    ];
    for (const url of candidates) {
      try {
        const resp = await fetch(url, { cache: "no-store" });
        if (resp.ok) {
          const data = await resp.json();
          if (data && typeof data === "object") {
            return { code: data._meta?.code || code, messages: data };
          }
        }
      } catch (err) {
        // try next fallback path
      }
    }
    return null;
  };

  const loadLocalePayload = async (code) => {
    const api = getApi();
    if (api && typeof api.load_locale === "function") {
      try {
        const res = await api.load_locale(code);
        if (res && typeof res === "object" && res.messages) {
          return res;
        }
      } catch (err) {
        console.warn("[LevitaI18n] pywebview load_locale failed, falling back to HTTP", err);
      }
    }
    const viaHttp = await fetchLocaleHttp(code);
    if (viaHttp) return viaHttp;
    if (code !== DEFAULT_LOCALE) {
      const defHttp = await fetchLocaleHttp(DEFAULT_LOCALE);
      if (defHttp) return defHttp;
    }
    return { code: DEFAULT_LOCALE, messages: {} };
  };

  const refreshAvailable = async () => {
    const api = getApi();
    if (api && typeof api.list_locales === "function") {
      try {
        const items = await api.list_locales();
        if (Array.isArray(items) && items.length) {
          state.available = items;
          return state.available;
        }
      } catch (err) {
        console.warn("[LevitaI18n] list_locales failed", err);
      }
    }
    return state.available;
  };

  const setLocale = async (code, { persist = true, broadcast = true } = {}) => {
    const target = String(code || DEFAULT_LOCALE).trim() || DEFAULT_LOCALE;
    const api = getApi();
    let payload = null;
    if (persist && api && typeof api.set_locale === "function") {
      try {
        const res = await api.set_locale(target);
        if (res && res.messages) {
          payload = { code: res.code || target, messages: res.messages };
        }
      } catch (err) {
        console.warn("[LevitaI18n] api.set_locale failed", err);
      }
    }
    if (!payload) {
      payload = await loadLocalePayload(target);
    }
    state.code = payload.code || target;
    state.messages = payload.messages || {};
    state.flatMap = rebuildFlatMap(state.messages);
    writeStoredLocale(state.code);
    notify();
    if (broadcast && syncChannel) {
      try {
        syncChannel.postMessage({ type: "locale", code: state.code });
      } catch (err) {
        // ignore channel error
      }
    }
    return state.code;
  };

  const init = async () => {
    let initialCode = readStoredLocale();
    const api = getApi();
    if (api && typeof api.get_locale === "function" && !readUrlLang()) {
      try {
        const saved = await api.get_locale();
        if (saved) initialCode = saved;
      } catch (err) {
        // fallback to stored locale
      }
    }
    await refreshAvailable();
    const payload = await loadLocalePayload(initialCode);
    state.code = payload.code || initialCode;
    state.messages = payload.messages || {};
    state.flatMap = rebuildFlatMap(state.messages);
    state.initialized = true;
    writeStoredLocale(state.code);
    notify();
    return state.code;
  };

  window.addEventListener("levitaLocaleChanged", (event) => {
    const nextCode = event?.detail?.code;
    if (nextCode && nextCode !== state.code) {
      setLocale(nextCode, { persist: false, broadcast: false });
    }
  });

  if (syncChannel) {
    syncChannel.addEventListener("message", (event) => {
      if (event?.data?.type === "locale" && event.data.code && event.data.code !== state.code) {
        setLocale(event.data.code, { persist: false, broadcast: false });
      }
    });
  }

  window.LevitaI18n = {
    init,
    t,
    apply,
    setLocale,
    refreshAvailable,
    getLocale: () => state.code,
    getMessages: () => state.messages,
    getAvailableLocales: () => [...state.available],
    onChange: (cb) => {
      if (typeof cb === "function") listeners.add(cb);
      return () => listeners.delete(cb);
    }
  };
})();
