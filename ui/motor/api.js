/*
 * Motor do Levita — API (porte de api/app_api.py).
 *
 * Expõe os mesmos métodos que a interface chamava em window.pywebview.api,
 * com os mesmos nomes, argumentos e respostas. Métodos que dependem do estado
 * do programa (janelas abertas, ajustes, alvos pendentes) rodam na janela
 * principal; nas demais janelas são encaminhados a ela por RPC.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const API_SRC = (document.currentScript && document.currentScript.src) || new URL("motor/api.js", window.location.href).href;
  const U = M.util;
  const fs = M.fs;
  const J = M.janelas;
  const { isPlainObject, clone, slugify } = U;
  const clonePlain = (M.songStorage && M.songStorage.clonePlain) || clone;
  const hasOwn = Object.prototype.hasOwnProperty;

  // Pastas (mesmos nomes do Levita original).
  const DIR = {
    ui: "ui",
    pages: "ui/paginas",
    bible: "biblia",
    templates: "templates",
    louvores: "louvores",
    personalizado: "personalizado",
    videos: "videos",
    accessibility: "acessibilidade",
    packs: "acessibilidade/packs",
    locales: "locales",
    settings: "config/settings.json",
  };

  const DEFAULT_LOCALE = "pt-BR";
  const DEFAULT_THEME_ID = "eventos_especiais";
  const ALTERNATE_THEME_ID = "novo_tema";
  const LEGACY_THEME_ALIASES = { padrao: DEFAULT_THEME_ID, eventos: ALTERNATE_THEME_ID };
  const HIDDEN_THEME_IDS = new Set(Object.keys(LEGACY_THEME_ALIASES));
  const PROTECTED_THEME_IDS = new Set(["coletanea_2027", DEFAULT_THEME_ID, ALTERNATE_THEME_ID]);
  const DEFAULT_SYSTEM_PARAMETERS = {
    louvorFontFamily: "inter",
    bibleAnimations: true,
    performanceMode: "full",
    accentColor: "",
  };
  const ALLOWED_PERFORMANCE_MODES = new Set(["auto", "full", "lite"]);
  const FORBIDDEN_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const MAX_RECURSION_DEPTH = 16;
  const ALLOWED_FONTS = new Set(["inter", "arial", "trebuchet", "verdana", "tahoma", "georgia", "times", "century_gothic"]);
  const ACCESSIBILITY_MEDIA_EXTS = new Set([".mp4", ".webm", ".gif"]);
  const ACCESSIBILITY_VIDEO_EXTS = new Set([".mp4", ".webm"]);
  const MEDIA_EXTS = new Set([
    ".mp4", ".webm", ".ogg", ".mov", ".m4v", ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".svg",
  ]);
  const DEFAULT_SLIDE_SIZE = { unit: "emu", cx: 12192000, cy: 6858000 };
  const DATA_IMAGE_RE = /^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/;
  const WS_ANY_RE = /\s/;
  const WS_GLOBAL_RE = /\s+/g;
  const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
  const ROOT_CSS_RE = /:root\s*{/;
  const SONG_ID_PREFIX_RE = /^(\d{1,4})_/;
  const MAX_SONG_CACHE_ITEMS = 16;
  const MAX_SONG_CACHE_BYTES = 6 * 1024 * 1024;
  const MAX_IN_FLIGHT = 64;
  const SESSION_KEYS = ["locale", "projectionThemeId", "louvorRenderMode", "bibleState", "accessibility"];
  const CHILD_WINDOW_KEYS = ["_importWindow", "_editorWindow", "_themeEditorWindow", "_personalizadoEditorWindow"];

  // Cache TTL+LRU limitado (NASA Rule 3) para eliminar varreduras/leituras repetidas.
  class TimedCache {
    constructor(maxEntries, ttlMs) {
      this._max = maxEntries;
      this._ttl = ttlMs;
      this._map = new Map();
    }
    get(key) {
      const entry = this._map.get(key);
      if (!entry) return undefined;
      if (Date.now() - entry.at >= this._ttl) {
        this._map.delete(key);
        return undefined;
      }
      this._map.delete(key);
      this._map.set(key, entry);
      return entry.value;
    }
    set(key, value) {
      this._map.delete(key);
      if (this._map.size >= this._max) this._map.delete(this._map.keys().next().value);
      this._map.set(key, { at: Date.now(), value });
      return value;
    }
    delete(key) {
      this._map.delete(key);
    }
    clear() {
      this._map.clear();
    }
  }

  const hasKeys = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    for (const key in obj) if (hasOwn.call(obj, key)) return true;
    return false;
  };

  const normalizeThemeId = (value) => {
    const raw = String(value ?? "").trim().toLowerCase();
    if (!raw) return DEFAULT_THEME_ID;
    return hasOwn.call(LEGACY_THEME_ALIASES, raw) ? LEGACY_THEME_ALIASES[raw] : raw;
  };

  const intOr = (fallback, value) => {
    const parsed = U.toInt(value, null);
    return parsed === null ? fallback : Math.max(0, parsed);
  };

  // ---------------------------------------------------------------------------
  // Imagens embutidas (porte de core/image_utils.py)
  // ---------------------------------------------------------------------------
  async function storeDataImage(dataUrl, imagesDir) {
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) return dataUrl;
    const match = DATA_IMAGE_RE.exec(dataUrl);
    if (!match) return dataUrl;
    let ext = match[1].toLowerCase();
    if (ext === "jpg") ext = "jpeg";
    else if (ext === "svg+xml") ext = "svg";
    const b64 = WS_ANY_RE.test(match[2]) ? match[2].replace(WS_GLOBAL_RE, "") : match[2];
    let raw;
    try {
      const binary = atob(b64);
      const len = binary.length;
      raw = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) raw[i] = binary.charCodeAt(i);
    } catch {
      return dataUrl;
    }
    const normalizedDir = String(imagesDir || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const useSharedPool = normalizedDir.startsWith("louvores/");
    const targetDir = useSharedPool ? "louvores/_media" : imagesDir;
    const fileName = useSharedPool
      ? `${U.sha1(raw)}.${ext}`
      : `${U.sha256(raw).slice(0, 16)}.${ext === "jpeg" ? "jpg" : ext}`;
    const target = fs.join(targetDir, fileName);
    try {
      if (!(await fs.exists(target))) await fs.writeBytes(target, raw);
    } catch {
      return dataUrl;
    }
    return useSharedPool ? `/louvores/_media/${fileName}` : `images/${fileName}`;
  }

  async function processSlideImages(slides, imagesDir) {
    if (!Array.isArray(slides)) return;
    for (let i = 0; i < slides.length; i += 1) {
      const slide = slides[i];
      if (!isPlainObject(slide)) continue;
      const bg = slide.background;
      if (isPlainObject(bg) && typeof bg.image === "string") bg.image = await storeDataImage(bg.image, imagesDir);
      const objs = slide.objects;
      if (!Array.isArray(objs)) continue;
      for (let j = 0; j < objs.length; j += 1) {
        const obj = objs[j];
        if (isPlainObject(obj) && obj.type === "image" && typeof obj.image === "string") {
          obj.image = await storeDataImage(obj.image, imagesDir);
        }
      }
    }
  }

  const hasDataImage = (value, depth = 0) => {
    if (depth > MAX_RECURSION_DEPTH) return false;
    if (typeof value === "string") return value.startsWith("data:image/");
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (hasDataImage(value[i], depth + 1)) return true;
      }
      return false;
    }
    if (isPlainObject(value)) {
      for (const key in value) {
        if (hasOwn.call(value, key) && hasDataImage(value[key], depth + 1)) return true;
      }
    }
    return false;
  };

  // ---------------------------------------------------------------------------
  // CSS do tema (porte de core/theme_utils.py)
  // ---------------------------------------------------------------------------
  const normalizeHex = (value, fallback) => {
    const clean = String(value || "").trim();
    return HEX6_RE.test(clean) ? clean : fallback;
  };
  const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  async function updateThemeCss(cssPath, colors) {
    const vars = {
      "--bible-bg-start": normalizeHex(colors.bgStart, "#1e3a5f"),
      "--bible-bg-mid": normalizeHex(colors.bgMid, "#10253f"),
      "--bible-bg-end": normalizeHex(colors.bgEnd, "#0b1f34"),
      "--bible-border": normalizeHex(colors.border, "#0f172a"),
      "--bible-band-start": normalizeHex(colors.bandStart, "#7f0d0d"),
      "--bible-band-end": normalizeHex(colors.bandEnd, "#a31212"),
      "--bible-band-text": normalizeHex(colors.bandText, "#f8fafc"),
      "--bible-text-color": normalizeHex(colors.text, "#f8fafc"),
    };
    let css = (await fs.exists(cssPath)) ? (await fs.readText(cssPath)) || "" : "";
    if (!css) {
      const lines = [":root {", ...Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`), "}"];
      try {
        await fs.writeText(cssPath, `${lines.join("\n")}\n`);
        return "";
      } catch (error) {
        return String(error.message || error);
      }
    }
    for (const [key, value] of Object.entries(vars)) {
      const pattern = new RegExp(`(${escapeRegex(key)}\\s*:\\s*)([^;]+)(;)`, "g");
      if (pattern.test(css)) {
        css = css.replace(pattern, (_, a, __, c) => `${a}${value}${c}`);
      } else {
        const root = ROOT_CSS_RE.exec(css);
        if (root) {
          const start = root.index + root[0].length;
          const end = css.indexOf("}", start);
          if (end !== -1) css = `${css.slice(0, end)}\n  ${key}: ${value};${css.slice(end)}`;
        } else {
          css = `:root {\n  ${key}: ${value};\n}\n${css}`;
        }
      }
    }
    try {
      await fs.writeText(cssPath, css);
      return "";
    } catch (error) {
      return String(error.message || error);
    }
  }

  // ---------------------------------------------------------------------------
  // Idiomas (porte de core/locale_utils.py)
  // ---------------------------------------------------------------------------
  const deepMerge = (base, override, depth = 0) => {
    const result = { ...base };
    if (depth > MAX_RECURSION_DEPTH || !isPlainObject(override)) return result;
    for (const [key, value] of Object.entries(override)) {
      if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
      result[key] = isPlainObject(value) && isPlainObject(result[key])
        ? deepMerge(result[key], value, depth + 1)
        : value;
    }
    return result;
  };

  async function localeFiles() {
    return (await fs.list(DIR.locales)).filter((f) => f.isFile && f.name.toLowerCase().endsWith(".json"));
  }

  async function readLocaleEntry(file, cache = null) {
    const payload = await fs.tryReadJson(fs.join(DIR.locales, file.name));
    if (!isPlainObject(payload) || !hasKeys(payload)) return null;
    if (cache) cache.set(`raw:${file.name}`, payload);
    const meta = isPlainObject(payload._meta) ? payload._meta : {};
    const stemName = fs.stem(file.name);
    const code = String(meta.code || stemName).trim() || stemName;
    const name = String(meta.name || code).trim();
    let direction = String(meta.direction || "ltr").trim().toLowerCase();
    if (direction !== "ltr" && direction !== "rtl") direction = "ltr";
    return { code, name, nativeName: String(meta.nativeName || name).trim(), direction, file: file.name };
  }

  async function listLocalesUncached(cache = null) {
    const files = await localeFiles();
    if (cache) cache.set("__files__", files);
    const loaded = await U.mapBounded(files, 8, (file) => readLocaleEntry(file, cache));
    const items = loaded.filter(Boolean);
    const defLower = DEFAULT_LOCALE.toLowerCase();
    items.sort(
      (a, b) =>
        (a.code.toLowerCase() === defLower ? 0 : 1) - (b.code.toLowerCase() === defLower ? 0 : 1) ||
        U.cmp(a.nativeName.toLowerCase(), b.nativeName.toLowerCase()),
    );
    return items;
  }

  async function loadLocaleUncached(code, cache = null) {
    const cachedFiles = cache ? cache.get("__files__") : null;
    const files = Array.isArray(cachedFiles) ? cachedFiles : await localeFiles();
    if (!files.length) return { code: DEFAULT_LOCALE, messages: {} };
    const requested = String(code || DEFAULT_LOCALE).trim();
    const readCachedLocale = async (fileName) => {
      const hit = cache ? cache.get(`raw:${fileName}`) : undefined;
      if (isPlainObject(hit) && hasKeys(hit)) return hit;
      const loaded = await fs.tryReadJson(fs.join(DIR.locales, fileName));
      if (cache && isPlainObject(loaded) && hasKeys(loaded)) cache.set(`raw:${fileName}`, loaded);
      return loaded;
    };
    const find = async (wanted) => {
      const target = wanted.toLowerCase();
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        if (fs.stem(file.name).toLowerCase() === target) {
          const data = await readCachedLocale(file.name);
          if (isPlainObject(data) && hasKeys(data)) {
            const meta = isPlainObject(data._meta) ? data._meta : {};
            return [String(meta.code || fs.stem(file.name)), data];
          }
        }
      }
      const prefix = target.split("-")[0].split("_")[0];
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        if (fs.stem(file.name).toLowerCase().split("-")[0].split("_")[0] === prefix) {
          const data = await readCachedLocale(file.name);
          if (isPlainObject(data) && hasKeys(data)) {
            const meta = isPlainObject(data._meta) ? data._meta : {};
            return [String(meta.code || fs.stem(file.name)), data];
          }
        }
      }
      return null;
    };
    const [base, chosenDirect] = await Promise.all([
      find(DEFAULT_LOCALE),
      requested.toLowerCase() === DEFAULT_LOCALE.toLowerCase() ? null : find(requested),
    ]);
    const chosen = chosenDirect || base;
    if (!chosen) return { code: requested || DEFAULT_LOCALE, messages: {} };
    const [resolved, data] = chosen;
    const merged = base && base[0].toLowerCase() !== resolved.toLowerCase() ? deepMerge(base[1], data) : data;
    return { code: resolved, messages: merged };
  }

  // ---------------------------------------------------------------------------
  // Estado do programa (ajustes) — vive na janela principal
  // ---------------------------------------------------------------------------
  function normalizeUiSession(source, settings) {
    const src = isPlainObject(source) ? source : settings;
    const locale = String(src.locale || settings.locale || DEFAULT_LOCALE).trim() || DEFAULT_LOCALE;
    const projectionThemeId = normalizeThemeId(src.projectionThemeId || DEFAULT_THEME_ID);
    let louvorRenderMode = String(src.louvorRenderMode || "slide").trim().toLowerCase();
    if (louvorRenderMode !== "slide" && louvorRenderMode !== "levita" && louvorRenderMode !== "levita+") {
      louvorRenderMode = "slide";
    }
    const bible = isPlainObject(src.bibleState) ? src.bibleState : {};
    const acc = isPlainObject(src.accessibility) ? src.accessibility : {};
    const bpm = Math.min(240, Math.max(30, intOr(60, acc.bpm)));
    let maxRate = Number.parseFloat(acc.maxRate || 1.8);
    if (!Number.isFinite(maxRate)) maxRate = 1.8;
    maxRate = Math.min(4, Math.max(1, maxRate));
    const pick = (value, allowed, fallback) => {
      const v = String(value || fallback).trim().toLowerCase();
      return allowed.includes(v) ? v : fallback;
    };
    return {
      locale,
      projectionThemeId,
      louvorRenderMode,
      bibleState: {
        translationId: String(bible.translationId || "").trim().toLowerCase(),
        bookId: String(bible.bookId || "").trim().toLowerCase(),
        chapterIndex: intOr(0, bible.chapterIndex),
        verseIndex: intOr(0, bible.verseIndex),
        hasSelection: Boolean(bible.hasSelection),
      },
      accessibility: {
        enabled: Boolean(acc.enabled),
        mode: pick(acc.mode, ["hybrid", "track", "camera", "pack"], "hybrid"),
        position: pick(acc.position, ["bottom-right", "bottom-left", "top-right", "top-left"], "bottom-right"),
        size: pick(acc.size, ["small", "medium", "large"], "medium"),
        shape: pick(acc.shape, ["rounded", "circle"], "rounded"),
        cameraDeviceId: String(acc.cameraDeviceId || "").trim(),
        cameraMirror: acc.cameraMirror === undefined ? true : Boolean(acc.cameraMirror),
        signPackId: M.sinais.normalizePackId(acc.signPackId, "bzs"),
        showGlossCaption: acc.showGlossCaption === undefined ? true : Boolean(acc.showGlossCaption),
        bpm,
        maxRate: Math.round(maxRate * 100) / 100,
      },
    };
  }

  function normalizeSystemParameters(payload) {
    const src = isPlainObject(payload) ? payload : {};
    let font = String(src.louvorFontFamily || DEFAULT_SYSTEM_PARAMETERS.louvorFontFamily).trim().toLowerCase();
    if (!ALLOWED_FONTS.has(font)) font = DEFAULT_SYSTEM_PARAMETERS.louvorFontFamily;
    const raw = src.bibleAnimations;
    let bibleAnimations;
    if (raw === undefined || raw === null) bibleAnimations = DEFAULT_SYSTEM_PARAMETERS.bibleAnimations;
    else if (typeof raw === "string") bibleAnimations = !["false", "0", "no", "off", ""].includes(raw.trim().toLowerCase());
    else bibleAnimations = Boolean(raw);
    let performanceMode = String(src.performanceMode || DEFAULT_SYSTEM_PARAMETERS.performanceMode).trim().toLowerCase();
    if (!ALLOWED_PERFORMANCE_MODES.has(performanceMode)) performanceMode = DEFAULT_SYSTEM_PARAMETERS.performanceMode;
    const rawAccent = String(src.accentColor || "").trim();
    const accentColor = HEX6_RE.test(rawAccent) ? rawAccent.toLowerCase() : "";
    return { louvorFontFamily: font, bibleAnimations, performanceMode, accentColor };
  }

  class AppApi {
    constructor() {
      this._settings = {};
      this._settingsReady = null;
      this._selectedDisplayIds = [];
      this._selectedSignDisplayId = "";
      this._projectionWindows = new Map();
      this._signWindows = new Map();
      this._projectionThemeHref = "";
      this._lastProjectionPayload = null;
      this._lastProjectionPayloadJson = "";
      this._editorWindow = null;
      this._importWindow = null;
      this._themeEditorWindow = null;
      this._personalizadoEditorWindow = null;
      this._pendingPersonalizadoFile = "";
      this._pendingLouvorTarget = {};
      this._louvorEditorDirty = false;
      this._louvorIndex = new M.LouvorSearchIndex(DIR.louvores, { backgroundRefresh: true });
      this._louvorSongCache = new Map();
      this._louvorSongCacheBytes = 0;

      // Caches TTL/LRU + coalescência de requisições simultâneas idênticas.
      this._inFlight = new Map();
      this._localesCache = new TimedCache(16, 60000);
      this._templatesCache = new TimedCache(16, 30000);
      this._pagesCache = new TimedCache(4, 60000);
      this._collectionsCache = new TimedCache(2, 10000);
      this._collectionDirCache = new TimedCache(128, 30000);
      this._mediaListCache = new TimedCache(64, 5000);
      this._signPacksCache = new TimedCache(16, 15000);
      this._customListCache = new TimedCache(2, 10000);
      this._accessibilityCache = new TimedCache(2, 10000);
    }

    _coalesce(key, factory) {
      const pending = this._inFlight.get(key);
      if (pending) return pending;
      const promise = Promise.resolve().then(factory).finally(() => {
        if (this._inFlight.get(key) === promise) this._inFlight.delete(key);
      });
      if (this._inFlight.size >= MAX_IN_FLIGHT) this._inFlight.delete(this._inFlight.keys().next().value);
      this._inFlight.set(key, promise);
      return promise;
    }

    // ---------------------------------------------------------------- ajustes
    async _ensureSettings() {
      if (!this._settingsReady) {
        this._settingsReady = (async () => {
          const loaded = await fs.tryReadJson(DIR.settings);
          const hadFile = isPlainObject(loaded);
          this._settings = hadFile ? loaded : {};
          const beforeJson = hadFile ? JSON.stringify(this._settings) : "";
          const session = normalizeUiSession(this._settings, this._settings);
          Object.assign(this._settings, {
            locale: session.locale,
            projectionThemeId: session.projectionThemeId,
            louvorRenderMode: session.louvorRenderMode,
            bibleState: session.bibleState,
            accessibility: session.accessibility,
            systemParameters: normalizeSystemParameters(this._settings.systemParameters),
          });
          const stored = Array.isArray(this._settings.selectedDisplayIds) ? this._settings.selectedDisplayIds : [];
          this._selectedDisplayIds = stored.filter(Boolean).map(String);
          this._selectedSignDisplayId = String(this._settings.selectedSignDisplayId || "").trim();
          const changed = !hadFile || JSON.stringify(this._settings) !== beforeJson;
          if (J.isMain && changed) await this._saveSettings();
        })();
      }
      return this._settingsReady;
    }

    async _saveSettings() {
      await fs.writeJson(DIR.settings, this._settings);
    }

    async _toUrl(path, options) {
      return fs.url(path, options);
    }

    _clearSongCache() {
      this._louvorSongCache.clear();
      this._louvorSongCacheBytes = 0;
    }

    _songCacheGet(key) {
      const entry = this._louvorSongCache.get(key);
      if (!entry) return null;
      this._louvorSongCache.delete(key);
      this._louvorSongCache.set(key, entry);
      return entry;
    }

    _songCacheSet(key, mtime, bytes, data) {
      const existing = this._louvorSongCache.get(key);
      if (existing) {
        this._louvorSongCacheBytes -= existing.bytes;
        this._louvorSongCache.delete(key);
      }
      const weight = Math.max(256, bytes || 0);
      if (weight > MAX_SONG_CACHE_BYTES) return;
      while (
        this._louvorSongCache.size >= MAX_SONG_CACHE_ITEMS ||
        this._louvorSongCacheBytes + weight > MAX_SONG_CACHE_BYTES
      ) {
        const oldestKey = this._louvorSongCache.keys().next().value;
        if (oldestKey === undefined) break;
        this._louvorSongCacheBytes -= this._louvorSongCache.get(oldestKey).bytes;
        this._louvorSongCache.delete(oldestKey);
      }
      this._louvorSongCache.set(key, { mtime, bytes: weight, data });
      this._louvorSongCacheBytes += weight;
    }

    // Louvores mudaram no disco: invalida esta janela e avisa as outras.
    _louvoresChanged(collectionName, broadcast = true) {
      if (collectionName) this._louvorIndex.invalidateCollection(collectionName);
      else this._louvorIndex.invalidate();
      this._clearSongCache();
      this._collectionsCache.clear();
      this._collectionDirCache.clear();
      this._mediaListCache.clear();
      if (broadcast) J.send("all", "louvoresChanged", { collection: collectionName || null });
    }

    _invalidateTemplates() {
      this._templatesCache.clear();
    }

    // ---------------------------------------------------------------- idiomas
    async list_locales() {
      const cached = this._localesCache.get("__list__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("locales:list", () => listLocalesUncached(this._localesCache));
      return clonePlain(this._localesCache.set("__list__", list));
    }

    async load_locale(localeCode = DEFAULT_LOCALE) {
      const key = `loc:${String(localeCode || DEFAULT_LOCALE).trim().toLowerCase()}`;
      const cached = this._localesCache.get(key);
      if (cached) return clonePlain(cached);
      const loaded = await this._coalesce(key, () => loadLocaleUncached(localeCode, this._localesCache));
      return clonePlain(this._localesCache.set(key, loaded));
    }

    async get_locale() {
      await this._ensureSettings();
      return String(this._settings.locale || DEFAULT_LOCALE);
    }

    async set_locale(localeCode) {
      await this._ensureSettings();
      const loaded = await this.load_locale(String(localeCode || DEFAULT_LOCALE));
      const code = String(loaded.code || DEFAULT_LOCALE);
      const changed = this._settings.locale !== code;
      if (changed) {
        this._settings.locale = code;
        await this._saveSettings();
        J.send("all", "event", { name: "levitaLocaleChanged", detail: { code } });
      }
      return { status: "ok", code, messages: loaded.messages || {} };
    }

    // ---------------------------------------------------------------- Bíblia
    async list_translations() {
      return M.biblia.listTranslations(DIR.bible);
    }

    async load_translation(translationId) {
      return M.biblia.loadTranslation(DIR.bible, translationId);
    }

    async select_bible_file() {
      const files = await M.plataforma.pickFiles({ multiple: false, accept: ".json,.zip" });
      return files[0] || "";
    }

    async import_bible(filePath, label = "", language = "") {
      const source = filePath ? await M.plataforma.readPicked(filePath) : null;
      if (!source) return { status: "error", message: "Arquivo da Bíblia não encontrado." };
      return M.biblia.importBibleSource(source, DIR.bible, { label: String(label || ""), language: String(language || "") });
    }

    // ---------------------------------------------------------------- telas
    async list_displays() {
      return M.plataforma.listDisplays();
    }

    async set_selected_displays(displayIds) {
      if (!Array.isArray(displayIds)) return null;
      await this._ensureSettings();
      const next = displayIds.filter(Boolean).map(String);
      const same = next.length === this._selectedDisplayIds.length && next.every((id, i) => id === this._selectedDisplayIds[i]);
      if (same) return null;
      this._selectedDisplayIds = next;
      this._settings.selectedDisplayIds = [...next];
      await this._saveSettings();
      return null;
    }

    async set_sign_display(displayId) {
      await this._ensureSettings();
      const next = String(displayId || "").trim();
      if (next !== this._selectedSignDisplayId) {
        this._selectedSignDisplayId = next;
        this._settings.selectedSignDisplayId = next;
        await this._saveSettings();
      }
      return { status: "ok", signDisplayId: this._selectedSignDisplayId };
    }

    async get_display_settings() {
      await this._ensureSettings();
      return { selectedDisplayIds: [...this._selectedDisplayIds], signDisplayId: this._selectedSignDisplayId };
    }

    async get_ui_session_state() {
      await this._ensureSettings();
      return normalizeUiSession(null, this._settings);
    }

    async save_ui_session_state(payload = null) {
      await this._ensureSettings();
      if (payload !== null && payload !== undefined && !isPlainObject(payload)) {
        return { status: "error", code: "invalid_payload", message: "Dados de sessão inválidos." };
      }
      const next = normalizeUiSession(isPlainObject(payload) ? payload : this._settings, this._settings);
      let changed = false;
      for (let i = 0; i < SESSION_KEYS.length; i += 1) {
        const key = SESSION_KEYS[i];
        if (!isPlainObject(payload) || key in payload) {
          if (JSON.stringify(this._settings[key]) !== JSON.stringify(next[key])) {
            this._settings[key] = next[key];
            changed = true;
          }
        }
      }
      if (changed) await this._saveSettings();
      return { status: "ok", session: normalizeUiSession(null, this._settings) };
    }

    async get_system_parameters() {
      await this._ensureSettings();
      const normalized = normalizeSystemParameters(this._settings.systemParameters);
      this._settings.systemParameters = normalized;
      return { systemParameters: { ...normalized } };
    }

    async save_system_parameters(payload = null) {
      await this._ensureSettings();
      if (payload !== null && payload !== undefined && !isPlainObject(payload)) {
        return { status: "error", code: "invalid_payload", message: "Parâmetros do sistema inválidos." };
      }
      let source = isPlainObject(payload) ? payload : {};
      if (isPlainObject(source.systemParameters)) source = source.systemParameters;
      const merged = { ...(this._settings.systemParameters || {}), ...source };
      const normalized = normalizeSystemParameters(merged);
      const prevJson = JSON.stringify(this._settings.systemParameters || {});
      const nextJson = JSON.stringify(normalized);
      if (prevJson !== nextJson) {
        this._settings.systemParameters = normalized;
        await this._saveSettings();
        J.send("all", "systemParameters", { payload: normalized });
      }
      return { status: "ok", systemParameters: { ...normalized } };
    }

    async get_custom_css_url() {
      const customPath = "config/custom.css";
      const info = await fs.stat(customPath);
      if (!info || !info.isFile) return "";
      return this._toUrl(customPath, { info });
    }

    // ---------------------------------------------------------------- projeção
    _pruneClosed() {
      for (const map of [this._projectionWindows, this._signWindows]) {
        for (const [id, handle] of map) if (!handle || handle.closed) map.delete(id);
      }
    }

    async _resolveProjectionDisplays(displayIds) {
      const displays = await this.list_displays();
      const byId = new Map(displays.map((d) => [String(d.id), d]));
      const resolved = [];
      let fallbackPrimary = false;
      for (const id of displayIds || []) {
        const display = byId.get(String(id));
        if (display && !resolved.includes(display)) resolved.push(display);
      }
      if (!resolved.length && displays.length) {
        const last = displays[displays.length - 1];
        if ((displayIds || []).length && last.primary) fallbackPrimary = true;
        resolved.push(last);
      }
      return { displays: resolved, fallbackPrimary };
    }

    async _openProjectionWindow(display, themeHref, role) {
      const scale = Number(display.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
      const physW = Math.max(320, Math.trunc(display.width || 1280));
      const physH = Math.max(240, Math.trunc(display.height || 720));
      const params = new URLSearchParams();
      if (role === "sign") params.set("role", "sign");
      if (themeHref) params.set("theme", themeHref);
      let url = await this._toUrl(fs.join(DIR.ui, "projection.html"));
      const query = params.toString();
      if (query) url += `${url.includes("?") ? "&" : "?"}${query}`;
      return M.plataforma.openWindow({
        kind: role,
        label: `${role}-${String(display.id || "display").replace(/[^A-Za-z0-9_-]/g, "_")}`,
        title: role === "sign" ? "Levita - Língua de Sinais" : "Levita - Projeção",
        url,
        display,
        x: Math.round((display.x || 0) / scale),
        y: Math.round((display.y || 0) / scale),
        width: Math.max(320, Math.round(physW / scale)),
        height: Math.max(240, Math.round(physH / scale)),
        fullscreen: true,
        resizable: false,
        focus: false,
        background: "#000000",
      });
    }

    async open_projection(options = null) {
      await this._ensureSettings();
      const opts = isPlainObject(options) ? options : {};
      let displayIds = opts.displayIds;
      if (!Array.isArray(displayIds) || !displayIds.length) displayIds = this._selectedDisplayIds;
      const signDisplayId = String(opts.signDisplayId || this._selectedSignDisplayId || "").trim();
      const themeHref = String(opts.themeHref || "");
      await this.close_projection();
      this._projectionThemeHref = themeHref;
      const { displays, fallbackPrimary } = await this._resolveProjectionDisplays(displayIds);
      const used = new Set();
      for (let i = 0; i < displays.length; i += 1) {
        const display = displays[i];
        const id = String(display.id || "display");
        used.add(id);
        const handle = await this._openProjectionWindow(display, themeHref, "projection");
        if (handle) this._projectionWindows.set(id, handle);
      }
      if (signDisplayId && !used.has(signDisplayId)) {
        const all = await this.list_displays();
        const signDisplay = all.find((d) => String(d.id) === signDisplayId);
        if (signDisplay) {
          const handle = await this._openProjectionWindow(signDisplay, themeHref, "sign");
          if (handle) this._signWindows.set(signDisplayId, handle);
        }
      }
      const count = this._projectionWindows.size;
      const signCount = this._signWindows.size;
      if (!count && !signCount) {
        return {
          status: "error",
          code: "projection_open_failed",
          message: "Não foi possível abrir a janela de projeção.",
          count: 0,
          signCount: 0,
          fallbackPrimary,
        };
      }
      return { status: "ok", count, signCount, fallbackPrimary };
    }

    async close_projection() {
      for (const handle of [...this._projectionWindows.values(), ...this._signWindows.values()]) {
        try {
          handle.close();
        } catch {
          // ignora
        }
      }
      this._projectionWindows.clear();
      this._signWindows.clear();
      this._lastProjectionPayload = null;
      this._lastProjectionPayloadJson = "";
      return { status: "ok" };
    }

    async update_projection(payload = null, force = false) {
      this._pruneClosed();
      if (!this._projectionWindows.size && !this._signWindows.size) {
        return { status: "error", code: "projection_not_open", message: "A janela de projeção não está aberta." };
      }
      const data = isPlainObject(payload) ? { ...payload } : {};
      if (this._projectionThemeHref && !("themeHref" in data)) data.themeHref = this._projectionThemeHref;
      const forceSend = Boolean(force || data._force);
      delete data._force;
      let json;
      try {
        json = JSON.stringify(data);
      } catch {
        json = "{}";
      }
      const deduped = !forceSend && json === this._lastProjectionPayloadJson;
      if (deduped) return { status: "ok", deduped: true };
      this._lastProjectionPayloadJson = json;
      this._lastProjectionPayload = JSON.parse(json);
      J.send(["projection", "sign"], "render", { payload: this._lastProjectionPayload });
      return { status: "ok", deduped: false };
    }

    async projection_status() {
      this._pruneClosed();
      return {
        open: Boolean(this._projectionWindows.size || this._signWindows.size),
        count: this._projectionWindows.size,
        signCount: this._signWindows.size,
      };
    }

    async sync_preview_to_projection(payload) {
      let json;
      try {
        json = JSON.stringify(payload);
      } catch {
        return { status: "error", code: "invalid_payload", message: "Dados de prévia inválidos." };
      }
      if (json !== this._lastProjectionPayloadJson || this._lastProjectionPayload === null) {
        this._lastProjectionPayloadJson = json;
        this._lastProjectionPayload = payload === undefined ? null : JSON.parse(json ?? "null");
      }
      J.send(["projection", "sign"], "render", { payload: this._lastProjectionPayload });
      J.send("all", "event", { name: "levitaLouvorLivePreview", detail: this._lastProjectionPayload });
      return { status: "ok" };
    }

    // ---------------------------------------------------------------- janelas auxiliares
    async _openChild(kind, fileName, { title, width, height, query, minWidth, minHeight }) {
      let url = await this._toUrl(fs.join(DIR.ui, fileName));
      if (query) url += `${url.includes("?") ? "&" : "?"}${new URLSearchParams(query)}`;
      const work = window.screen;
      const w = Math.min(width, Math.max(minWidth || 0, (work.availWidth || width) - 40));
      const h = Math.min(height, Math.max(minHeight || 0, (work.availHeight || height) - 60));
      return M.plataforma.openWindow({
        kind,
        label: kind,
        title,
        url,
        width: w,
        height: h,
        x: Math.max(0, Math.round(((work.availWidth || w) - w) / 2)),
        y: Math.max(0, Math.round(((work.availHeight || h) - h) / 2)),
        resizable: true,
        minWidth,
        minHeight,
      });
    }

    async open_louvor_editor(collectionId = "", fileName = "", slideIndex = 0) {
      let slide = Number.parseInt(slideIndex ?? 0, 10);
      slide = Number.isFinite(slide) ? Math.max(0, slide) : 0;
      const hasTarget = Boolean(String(collectionId || "").trim() || String(fileName || "").trim());
      const target = hasTarget
        ? { collectionId: String(collectionId || ""), file: String(fileName || ""), slideIndex: slide, slide }
        : {};
      if (this._editorWindow && !this._editorWindow.closed) {
        this._editorWindow.focus();
        if (hasTarget) J.send("editor", "event", { name: "levitaEditorOpenTarget", detail: target });
        return { status: "ok", message: "Editor de louvores já está aberto." };
      }
      this._pendingLouvorTarget = { ...target };
      this._louvorEditorDirty = false;
      const query = hasTarget ? { collection: String(collectionId || ""), file: String(fileName || ""), slide } : null;
      this._editorWindow = await this._openChild("editor", "editor_louvores.html", {
        title: "Levita - Editor de Louvores",
        width: 1400,
        height: 900,
        minWidth: 1000,
        minHeight: 700,
        query,
      });
      if (!this._editorWindow) {
        return { status: "error", code: "open_failed", message: "Não foi possível abrir o editor de louvores." };
      }
      return { status: "ok" };
    }

    async open_import_louvores() {
      if (this._importWindow && !this._importWindow.closed) {
        this._importWindow.focus();
        return { status: "ok", message: "Janela de importação já está aberta." };
      }
      this._importWindow = await this._openChild("import", "import_louvores.html", {
        title: "Levita - Importar louvores",
        width: 780,
        height: 640,
        minWidth: 660,
        minHeight: 520,
      });
      if (!this._importWindow) {
        return { status: "error", code: "open_failed", message: "Não foi possível abrir a janela de importação." };
      }
      return { status: "ok" };
    }

    async close_import_louvores() {
      if (!this._importWindow || this._importWindow.closed) {
        this._importWindow = null;
        J.send("import", "closeSelf");
        return { status: "ok", message: "Janela de importação já está fechada." };
      }
      this._importWindow.close();
      this._importWindow = null;
      return { status: "ok" };
    }

    async open_theme_editor() {
      if (this._themeEditorWindow && !this._themeEditorWindow.closed) {
        this._themeEditorWindow.focus();
        return { status: "ok", message: "Editor de temas já está aberto." };
      }
      this._themeEditorWindow = await this._openChild("theme-editor", "editor_temas.html", {
        title: "Levita - Editor de Temas",
        width: 1100,
        height: 760,
        minWidth: 900,
        minHeight: 640,
      });
      if (!this._themeEditorWindow) {
        return { status: "error", code: "open_failed", message: "Não foi possível abrir o editor de temas." };
      }
      return { status: "ok" };
    }

    async close_theme_editor() {
      if (!this._themeEditorWindow || this._themeEditorWindow.closed) {
        this._themeEditorWindow = null;
        J.send("theme-editor", "closeSelf");
        return { status: "ok", message: "Editor de temas já está fechado." };
      }
      this._themeEditorWindow.close();
      this._themeEditorWindow = null;
      return { status: "ok" };
    }

    async open_personalizado_editor(fileName = "") {
      const target = String(fileName || "").trim();
      if (this._personalizadoEditorWindow && !this._personalizadoEditorWindow.closed) {
        this._pendingPersonalizadoFile = target;
        this._personalizadoEditorWindow.focus();
        if (target) {
          J.send("personalizado-editor", "event", { name: "levitaPersonalizadoOpenTarget", detail: { file: target } });
        }
        return { status: "ok", message: "Editor personalizado já está aberto." };
      }
      this._pendingPersonalizadoFile = target;
      this._personalizadoEditorWindow = await this._openChild("personalizado-editor", "editor_personalizado.html", {
        title: "Levita - Editor Personalizado",
        width: 1400,
        height: 900,
        minWidth: 1000,
        minHeight: 700,
        query: target ? { file: target } : null,
      });
      if (!this._personalizadoEditorWindow) {
        return { status: "error", code: "open_failed", message: "Não foi possível abrir o editor personalizado." };
      }
      return { status: "ok" };
    }

    async set_louvor_editor_dirty(dirty) {
      this._louvorEditorDirty = dirty === true;
      return null;
    }

    async confirm_close_louvor_editor() {
      this._louvorEditorDirty = false;
      if (this._editorWindow) this._editorWindow.close();
      else J.send("editor", "closeSelf");
      this._editorWindow = null;
      return { status: "ok" };
    }

    async cancel_close_louvor_editor() {
      return { status: "ok" };
    }

    async confirm_close_main_window() {
      this._louvorEditorDirty = false;
      await this.close_all_windows();
      M.plataforma.windowAction("close");
      return { status: "ok" };
    }

    async cancel_close_main_window() {
      return { status: "ok" };
    }

    async close_all_windows() {
      await this.close_projection();
      for (let i = 0; i < CHILD_WINDOW_KEYS.length; i += 1) {
        const key = CHILD_WINDOW_KEYS[i];
        if (this[key]) this[key].close();
        this[key] = null;
      }
      return null;
    }

    async window_action(action) {
      if (!action) return null;
      M.plataforma.windowAction(String(action).toLowerCase());
      return null;
    }

    async get_pending_personalizado_file() {
      const value = this._pendingPersonalizadoFile || "";
      this._pendingPersonalizadoFile = "";
      return value;
    }

    async get_pending_louvor_target() {
      const value = { ...(this._pendingLouvorTarget || {}) };
      this._pendingLouvorTarget = {};
      return value;
    }

    // ---------------------------------------------------------------- temas
    async list_templates() {
      const cached = this._templatesCache.get("__list__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("templates:list", async () => {
        const dirs = (await fs.list(DIR.templates)).filter((item) => item.isDir);
        const loaded = await U.mapBounded(dirs, 8, async (item) => {
          const base = fs.join(DIR.templates, item.name);
          const data = await fs.tryReadJson(fs.join(base, "template.json"));
          if (!isPlainObject(data)) return null;
          const id = String(data.id || item.name).toLowerCase();
          if (HIDDEN_THEME_IDS.has(id)) return null;
          const order = U.toInt(data.order ?? 999, 999);
          const cssPath = fs.join(base, String(data.css || "theme.css"));
          const [cssInfo, basePath] = await Promise.all([
            fs.stat(cssPath),
            this._toUrl(base, { trailingSlash: true }),
          ]);
          const cssHref = cssInfo ? await this._toUrl(cssPath, { info: cssInfo }) : "";
          const louvorSlides = data.louvorSlides;
          const bibliaSlides = data.bibliaSlides;
          const hasLouvor = Array.isArray(louvorSlides) && louvorSlides.length > 0;
          const hasBiblia = Array.isArray(bibliaSlides) && bibliaSlides.length > 0;
          const previewSlide = hasLouvor ? louvorSlides[0] : hasBiblia ? bibliaSlides[0] : null;
          if (
            !hasDataImage(louvorSlides) &&
            !hasDataImage(bibliaSlides) &&
            !hasDataImage(data.louvorBgImage) &&
            !hasDataImage(data.bibliaBgImage)
          ) {
            this._templatesCache.set(`tpl:${normalizeThemeId(id)}`, {
              theme: {
                id,
                name: data.name ?? id,
                description: data.description ?? "",
                preview: data.preview ?? "",
                previewColors: data.previewColors ?? {},
                previewSlide,
                louvorSlides: (hasLouvor ? louvorSlides : null) || [],
                bibliaSlides: (hasBiblia ? bibliaSlides : null) || [],
                louvorBgImage: data.louvorBgImage ?? "",
                bibliaBgImage: data.bibliaBgImage ?? "",
                assetBase: basePath,
                cssHref,
              },
            });
          }
          return [
            order,
            id,
            {
              id,
              name: data.name ?? id,
              description: data.description ?? "",
              preview: data.preview ?? "",
              previewColors: data.previewColors ?? {},
              previewSlide,
              biblePreviewSlide: hasBiblia ? bibliaSlides[0] : null,
              basePath,
              louvorBgImage: data.louvorBgImage ?? "",
              bibliaBgImage: data.bibliaBgImage ?? "",
              cssHref,
              hasLouvorSlides: hasLouvor,
              hasBibliaSlides: hasBiblia,
              protected: PROTECTED_THEME_IDS.has(id),
            },
          ];
        });
        const templates = loaded.filter(Boolean);
        templates.sort((a, b) => a[0] - b[0] || U.cmp(a[1], b[1]));
        return templates.map((t) => t[2]);
      });
      return clonePlain(this._templatesCache.set("__list__", list));
    }

    _notifyTemplatesChanged() {
      this._invalidateTemplates();
      J.send("main", "refreshTemplates");
    }

    async load_template(templateId) {
      if (!templateId) return { theme: {} };
      const id = normalizeThemeId(templateId);
      const cacheKey = `tpl:${id}`;
      const cached = this._templatesCache.get(cacheKey);
      if (cached) return clonePlain(cached);
      const result = await this._coalesce(cacheKey, async () => {
        if (!(await fs.isDir(DIR.templates))) return { theme: {} };
        let path = fs.resolveChild(DIR.templates, id) || fs.join(DIR.templates, "__invalid__");
        let data = (await fs.exists(path)) ? await fs.tryReadJson(fs.join(path, "template.json")) : undefined;
        if (data === undefined) {
          for (const item of await fs.list(DIR.templates)) {
            if (!item.isDir) continue;
            const candidate = await fs.tryReadJson(fs.join(DIR.templates, item.name, "template.json"));
            if (!isPlainObject(candidate)) continue;
            if (normalizeThemeId(String(candidate.id || item.name).toLowerCase()) === id.toLowerCase()) {
              data = candidate;
              path = fs.join(DIR.templates, item.name);
              break;
            }
          }
        }
        if (!isPlainObject(data)) return { theme: {} };
        const themeId = String(data.id || fs.basename(path)).toLowerCase();
        const louvorSlides = data.louvorSlides;
        const bibliaSlides = data.bibliaSlides;
        if (hasDataImage(louvorSlides) || hasDataImage(bibliaSlides) || hasDataImage(data.louvorBgImage) || hasDataImage(data.bibliaBgImage)) {
          const images = fs.join(path, "images");
          data.louvorBgImage = await storeDataImage(String(data.louvorBgImage || ""), images);
          data.bibliaBgImage = await storeDataImage(String(data.bibliaBgImage || ""), images);
          if (Array.isArray(louvorSlides)) await processSlideImages(louvorSlides, images);
          if (Array.isArray(bibliaSlides)) await processSlideImages(bibliaSlides, images);
          data.louvorSlides = louvorSlides || [];
          data.bibliaSlides = bibliaSlides || [];
          await fs.writeJson(fs.join(path, "template.json"), data);
        }
        const cssPath = fs.join(path, String(data.css || "theme.css"));
        const [cssInfo, assetBase] = await Promise.all([
          fs.stat(cssPath),
          this._toUrl(path, { trailingSlash: true }),
        ]);
        const preview =
          Array.isArray(louvorSlides) && louvorSlides.length
            ? louvorSlides[0]
            : Array.isArray(bibliaSlides) && bibliaSlides.length
              ? bibliaSlides[0]
              : null;
        return {
          theme: {
            id: themeId,
            name: data.name ?? themeId,
            description: data.description ?? "",
            preview: data.preview ?? "",
            previewColors: data.previewColors ?? {},
            previewSlide: preview,
            louvorSlides: (Array.isArray(louvorSlides) && louvorSlides.length ? louvorSlides : null) || [],
            bibliaSlides: (Array.isArray(bibliaSlides) && bibliaSlides.length ? bibliaSlides : null) || [],
            louvorBgImage: data.louvorBgImage ?? "",
            bibliaBgImage: data.bibliaBgImage ?? "",
            assetBase,
            cssHref: cssInfo ? await this._toUrl(cssPath, { info: cssInfo }) : "",
          },
        };
      });
      return clonePlain(this._templatesCache.set(cacheKey, result));
    }

    async delete_template(templateId) {
      const id = String(templateId || "").trim().toLowerCase();
      if (!id) return { status: "error", code: "invalid_id", message: "ID do tema inválido." };
      if (PROTECTED_THEME_IDS.has(id)) {
        return { status: "error", code: "protected_theme", message: "Este tema é protegido e não pode ser excluído." };
      }
      const path = fs.resolveChild(DIR.templates, id);
      const info = path ? await fs.stat(path) : null;
      if (!info) return { status: "error", code: "theme_not_found", message: "Tema não encontrado." };
      if (!info.isDir) return { status: "error", code: "invalid_theme", message: "Tema inválido." };
      try {
        await fs.remove(path, { recursive: true });
      } catch {
        return { status: "error", code: "delete_failed", message: "Não foi possível excluir o tema." };
      }
      this._notifyTemplatesChanged();
      return { status: "ok", id };
    }

    async save_template(payload) {
      if (!isPlainObject(payload)) return { status: "error", code: "invalid_payload", message: "Dados do tema inválidos." };
      let safeId = slugify(String(payload.id || payload.name || "").trim());
      if (HIDDEN_THEME_IDS.has(safeId)) safeId = `tema_${safeId}`;
      const name = String(payload.name || safeId).trim() || safeId;
      const previewColors = isPlainObject(payload.previewColors) ? payload.previewColors : {};
      const louvorSlides = Array.isArray(payload.louvorSlides) ? payload.louvorSlides : [];
      const bibliaSlides = Array.isArray(payload.bibliaSlides) ? payload.bibliaSlides : [];
      let louvorBg = String(payload.louvorBgImage || "").trim();
      let bibliaBg = String(payload.bibliaBgImage || "").trim();
      const target = fs.resolveChild(DIR.templates, safeId);
      if (!target) return { status: "error", code: "invalid_id", message: "ID do tema inválido." };
      const images = fs.join(target, "images");
      try {
        if (louvorBg) louvorBg = await storeDataImage(louvorBg, images);
        if (bibliaBg) bibliaBg = await storeDataImage(bibliaBg, images);
        await processSlideImages(louvorSlides, images);
        await processSlideImages(bibliaSlides, images);
      } catch {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar o tema no disco." };
      }
      const metaPath = fs.join(target, "template.json");
      let meta = await fs.tryReadJson(metaPath);
      if (!isPlainObject(meta)) meta = {};
      const cssName = String(meta.css || "theme.css");
      Object.assign(meta, {
        id: safeId,
        name,
        description: String(payload.description || "").trim(),
        preview: String(payload.preview || "").trim(),
        order: U.toInt(meta.order ?? 99, 99),
        css: cssName,
        previewColors,
        louvorSlides,
        bibliaSlides,
        louvorBgImage: louvorBg,
        bibliaBgImage: bibliaBg,
      });
      if (await fs.writeJson(metaPath, meta)) {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar os dados do tema no disco." };
      }
      if (await updateThemeCss(fs.join(target, cssName), previewColors)) {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar o arquivo de estilo do tema." };
      }
      this._notifyTemplatesChanged();
      return { status: "ok", id: safeId };
    }

    // ---------------------------------------------------------------- páginas
    async _loadPages() {
      const cached = this._pagesCache.get("__pages__");
      if (cached) return cached;
      const pages = await this._coalesce("pages:meta", async () => {
        const dirs = (await fs.list(DIR.pages)).filter((item) => item.isDir);
        const isTauri = fs.backend === "tauri";
        const loaded = await U.mapBounded(dirs, 8, async (item) => {
          const base = fs.join(DIR.pages, item.name);
          const [data, entries] = await Promise.all([
            fs.tryReadJson(fs.join(base, "page.json")),
            isTauri ? fs.list(base) : Promise.resolve(null),
          ]);
          if (!isPlainObject(data)) return null;
          const id = String(data.id || item.name).toLowerCase();
          const htmlName = String(data.html || "index.html");
          const scriptName = String(data.script || "page.js");
          const styleName = String(data.style || "page.css");
          const fileSet = entries ? new Set(entries.filter((e) => e.isFile).map((e) => e.name)) : null;
          const checkExists = (name) => (fileSet && !name.includes("/") ? fileSet.has(name) : null);
          return {
            id,
            name: data.name ?? id,
            icon: data.icon ?? "ph-squares-four",
            position: data.position ?? "top",
            order: U.toInt(data.order ?? 999, 999),
            html: fs.join(base, htmlName),
            script: fs.join(base, scriptName),
            style: fs.join(base, styleName),
            htmlExists: checkExists(htmlName),
            scriptExists: checkExists(scriptName),
            styleExists: checkExists(styleName),
            required: Boolean(data.required),
          };
        });
        const sorted = loaded.filter(Boolean);
        sorted.sort((a, b) => a.order - b.order || U.cmp(a.id, b.id));
        return sorted;
      });
      return this._pagesCache.set("__pages__", pages);
    }

    async list_pages() {
      const cached = this._pagesCache.get("__list__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("pages:list", async () => {
        const pages = await this._loadPages();
        const href = async (p, existsFlag) => {
          if (existsFlag === true) return fs.rawUrl(p);
          if (existsFlag === false) return "";
          const info = await fs.stat(p);
          return info ? this._toUrl(p, { info }) : "";
        };
        return U.mapBounded(pages, 8, async (page) => {
          const [htmlHref, scriptHref, styleHref] = await Promise.all([
            href(page.html, page.htmlExists),
            href(page.script, page.scriptExists),
            href(page.style, page.styleExists),
          ]);
          return {
            id: page.id,
            name: page.name,
            icon: page.icon,
            position: page.position,
            order: page.order,
            required: page.required,
            htmlHref,
            scriptHref,
            styleHref,
          };
        });
      });
      return clonePlain(this._pagesCache.set("__list__", list));
    }

    async get_page_html(pageId) {
      if (!pageId) return "";
      const key = `html:${pageId}`;
      const cached = this._pagesCache.get(key);
      if (cached !== undefined) return cached;
      const html = await this._coalesce(`pages:${key}`, async () => {
        const pages = await this._loadPages();
        for (let i = 0; i < pages.length; i += 1) {
          if (pages[i].id === pageId) return (await fs.readText(pages[i].html)) || "";
        }
        return "";
      });
      return html ? this._pagesCache.set(key, html) : html;
    }

    // ---------------------------------------------------------------- louvores
    async _songFiles(collectionDir) {
      return (await fs.list(fs.join(collectionDir, "songs")))
        .filter((f) => f.isFile && f.name.toLowerCase().endsWith(".json"))
        .map((f) => f.name);
    }

    async list_louvor_collections() {
      const cached = this._collectionsCache.get("__all__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("louvores:collections", async () => {
        const dirs = (await fs.list(DIR.louvores)).filter((item) => item.isDir && !item.name.startsWith(".") && item.name !== "_media");
        const loaded = await U.mapBounded(dirs, 8, async (item) => {
          const base = fs.join(DIR.louvores, item.name);
          const data = await fs.tryReadJson(fs.join(base, "collection.json"));
          if (isPlainObject(data)) {
            return {
              id: data.id ?? item.name,
              name: data.name ?? item.name,
              songs: M.songStorage.collectionSongs(data).length,
              slideSize: isPlainObject(data.slideSize) ? data.slideSize : null,
            };
          }
          const files = await this._songFiles(base);
          if (!files.length) return null;
          let slideSize = null;
          for (let i = 0; i < files.length; i += 1) {
            const song = await fs.tryReadJson(fs.join(base, "songs", files[i]));
            if (isPlainObject(song)) slideSize = song.slideSize;
            if (isPlainObject(slideSize)) break;
          }
          return {
            id: item.name,
            name: item.name,
            songs: files.length,
            slideSize: isPlainObject(slideSize) ? slideSize : null,
          };
        });
        return loaded.filter(Boolean);
      });
      return clonePlain(this._collectionsCache.set("__all__", list));
    }

    async list_louvor_library(offset = 0, limit = null) {
      const full = await this._louvorIndex.getLibrary();
      if (limit !== null && limit !== undefined) {
        const start = Math.max(0, U.toInt(offset ?? 0, 0));
        const size = U.toInt(limit, null);
        if (size === null) return full.slice(start);
        return full.slice(start, start + Math.max(1, size));
      }
      return full;
    }

    async list_louvor_songs(collectionId) {
      if (!collectionId) return [];
      const base = await this._resolveCollectionDir(collectionId);
      if (!base) return [];
      const data = await fs.tryReadJson(fs.join(base, "collection.json"));
      if (isPlainObject(data)) {
        if (!Array.isArray(data.songs)) return [];
        const slideSize = isPlainObject(data.slideSize) ? data.slideSize : null;
        const resolvedId = data.id ?? collectionId;
        const response = [];
        for (const song of M.songStorage.collectionSongs(data)) {
          if (!isPlainObject(song)) continue;
          response.push({
            id: song.id ?? null,
            title: song.title ?? null,
            code: song.code ?? null,
            file: song.file ?? null,
            slideCount: song.slideCount ?? null,
            collectionId: resolvedId,
            slideSize: slideSize ? { ...slideSize } : null,
          });
        }
        return response;
      }
      const files = await this._songFiles(base);
      const loaded = await U.mapBounded(files, 8, async (file) => {
        const song = await fs.tryReadJson(fs.join(base, "songs", file));
        if (!isPlainObject(song)) return null;
        return {
          id: song.id ?? fs.stem(file),
          title: song.title ?? fs.stem(file),
          code: song.code ?? null,
          file: `songs/${file}`,
          slideCount: Array.isArray(song.slides) ? song.slides.length : 0,
          collectionId,
          slideSize: isPlainObject(song.slideSize) ? song.slideSize : null,
        };
      });
      return loaded.filter(Boolean);
    }

    async list_louvor_lyrics() {
      return this._louvorIndex.getLyrics();
    }

    async search_louvor_library(query, limit = 80) {
      return this._louvorIndex.search(query, limit);
    }

    async _resolveCollectionDir(collectionId) {
      const id = String(collectionId || "").trim();
      if (!id) return null;
      const cached = this._collectionDirCache.get(id);
      if (cached !== undefined) return cached;
      const base = fs.resolveChild(DIR.louvores, id);
      if (!base || base.split("/").length !== 2) return null;
      if (await fs.isDir(base)) return this._collectionDirCache.set(id, base);
      if (!(await fs.isDir(DIR.louvores))) return null;
      const items = (await fs.list(DIR.louvores)).filter((item) => item.isDir && !item.name.startsWith(".") && item.name !== "_media");
      const matched = await U.mapBounded(items, 8, async (item) => {
        const data = await fs.tryReadJson(fs.join(DIR.louvores, item.name, "collection.json"));
        return isPlainObject(data) && String(data.id || "") === id ? fs.join(DIR.louvores, item.name) : null;
      });
      const found = matched.find(Boolean) || base;
      return this._collectionDirCache.set(id, found);
    }

    async _collectMediaEntries(mediaDir, relativeTo = null) {
      const cacheKey = `${mediaDir}\u0000${relativeTo || ""}`;
      const cached = this._mediaListCache.get(cacheKey);
      if (cached) return cached;
      const items = [];
      const files = await fs.list(mediaDir);
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        if (!file.isFile || !MEDIA_EXTS.has(fs.extname(file.name))) continue;
        const full = fs.join(mediaDir, file.name);
        if (relativeTo) items.push(full.slice(relativeTo.length + 1));
        else items.push(fs.rawUrl(full));
      }
      return this._mediaListCache.set(cacheKey, items);
    }

    async _attachSongContext(data, base, collectionId, manifest) {
      if (isPlainObject(manifest)) {
        if (!("slideSize" in data) && isPlainObject(manifest.slideSize)) data.slideSize = clonePlain(manifest.slideSize);
        data.collectionId = manifest.id ?? collectionId;
      }
      const [media, globalMedia] = await Promise.all([
        this._collectMediaEntries(fs.join(base, "videos"), base),
        this._collectMediaEntries(DIR.videos),
      ]);
      if (media.length) data.media = media.slice();
      if (globalMedia.length) data.globalMedia = globalMedia.slice();
      data.assetBase = fs.rawUrl(base).replace(/\/?$/, "/");
    }

    async load_louvor_song(collectionId, songFile) {
      if (!collectionId || !songFile) return {};
      const base = await this._resolveCollectionDir(collectionId);
      if (!base) return {};
      const target = fs.resolveChild(base, songFile);
      if (!target) return {};
      const key = `${collectionId}\u0000${songFile}`;
      const cached = this._songCacheGet(key);
      if (cached) {
        const info = await fs.stat(target);
        if (!info || !info.isFile) return {};
        if (cached.mtime === info.mtime) {
          const copy = clonePlain(cached.data);
          const manifest = await fs.tryReadJson(fs.join(base, "collection.json"));
          await this._attachSongContext(copy, base, collectionId, manifest);
          return copy;
        }
      }
      const flightKey = `song:${key}`;
      const existing = this._inFlight.get(flightKey);
      if (existing) existing._shared = true;
      const promise = this._coalesce(flightKey, async () => {
        const [rawEntry, manifest] = await Promise.all([
          // Não duplica compactSlides bruto dentro do jsonCache e evita stat prévio no Tauri.
          typeof fs.readJsonWithMeta === "function"
            ? fs.readJsonWithMeta(target)
            : fs.tryReadJson(target, { useCache: false, skipStat: true }).then((data) =>
                data === undefined ? null : { data, mtime: null, size: 0 },
              ),
          fs.tryReadJson(fs.join(base, "collection.json")),
        ]);
        const rawData = rawEntry ? rawEntry.data : undefined;
        if (!isPlainObject(rawData)) return {};
        const entry = M.songStorage.collectionSongs(manifest).find(s => s?.file === songFile);
        let data = await M.songStorage.joinContinuation(base, entry, rawData);
        if (M.songStorage.isCompactSlideSong(data)) {
          data = M.songStorage.inflateSlideSong(data, { dropCompact: true, mutate: true });
        }
        data = M.compactLyrics.inflateCompactSong(data);
        if (isPlainObject(manifest) && !("slideSize" in data) && isPlainObject(manifest.slideSize)) {
          data.slideSize = clonePlain(manifest.slideSize);
        }
        // Bibliotecas anteriores também recebem o ajuste, só na cópia em memória.
        M.songStorage.preparePptxSong(data, data.slideSize);
        const entryMtime = rawEntry.mtime !== null ? rawEntry.mtime : (await fs.stat(target))?.mtime ?? 0;
        const entrySize = rawEntry.size || 0;
        this._songCacheSet(key, entryMtime, entrySize, clonePlain(data));
        await this._attachSongContext(data, base, collectionId, manifest);
        return data;
      });
      const result = await promise;
      if (!hasKeys(result)) return {};
      // Chamada única evita clone extra; se houve coalescência concorrente, cada
      // chamador recebe cópia própria para evitar mutação compartilhada.
      return promise._shared ? clonePlain(result) : result;
    }

    async save_louvor_song(collectionId, songFile, payload) {
      if (!collectionId || !songFile || !isPlainObject(payload)) {
        return { status: "error", code: "invalid_payload", message: "Dados do louvor inválidos." };
      }
      const base = await this._resolveCollectionDir(collectionId);
      if (!base) return { status: "error", code: "invalid_collection", message: "Coletânea inválida." };
      const target = fs.resolveChild(base, songFile);
      if (!target) return { status: "error", code: "invalid_path", message: "Caminho do arquivo inválido." };
      if (!(await fs.isFile(target))) return { status: "error", code: "file_not_found", message: "Arquivo do louvor não encontrado." };
      let data = { ...payload };
      delete data.assetBase;
      delete data.collectionId;
      const rawSlides = Array.isArray(data.slides) ? data.slides : [];
      await processSlideImages(rawSlides, fs.join(base, "images"));
      let slideCount = rawSlides.length;
      const editedInLevita = Boolean(
        data.editedInLevita ||
          String(data.format || "").trim().toLowerCase() === "compact-slide" ||
          rawSlides.some((s) => isPlainObject(s) && s.editedInLevita),
      );
      if (editedInLevita) {
        delete data.compact;
        data.format = "compact-slide";
        data = M.songStorage.compactSlideSong(data);
      } else {
        data = M.compactLyrics.compactLyricsSong(M.songStorage.compactSlideSong(data));
      }
      if (await fs.writeJson(target, data, { compact: true })) {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar o louvor no disco." };
      }
      if (slideCount <= 0) slideCount = M.compactLyrics.compactSongSlideCount(data);
      if (slideCount <= 0) slideCount = M.songStorage.compactSlideCount(data);
      const manifestPath = fs.join(base, "collection.json");
      const manifest = await fs.tryReadJson(manifestPath);
      if (isPlainObject(manifest) && Array.isArray(manifest.songs)) {
        for (let i = 0; i < manifest.songs.length; i += 1) {
          const song = manifest.songs[i];
          if (!isPlainObject(song) || song.file !== songFile) continue;
          const entry = M.songStorage.collectionSongs(manifest).find(s => s?.file === songFile);
          if (M.songStorage.hasContinuation(entry)) song.continuationsMerged = true;
          song.slideCount = slideCount;
          if (data.title) song.title = data.title;
          if (data.code) song.code = data.code;
          if (data.bpm !== undefined && data.bpm !== null) song.bpm = data.bpm;
          break;
        }
        await fs.writeJson(manifestPath, manifest);
      }
      this._louvoresChanged(fs.basename(base));
      J.send("all", "event", { name: "levitaLouvorUpdated", detail: { collectionId, file: songFile } });
      return { status: "ok" };
    }

    async reorder_louvor_songs(collectionId, files) {
      if (!collectionId || !Array.isArray(files)) {
        return { status: "error", code: "invalid_payload", message: "Dados de reordenação inválidos." };
      }
      const base = await this._resolveCollectionDir(collectionId);
      if (!base) return { status: "error", code: "invalid_collection", message: "Coletânea inválida." };
      const manifestPath = fs.join(base, "collection.json");
      if (!(await fs.exists(manifestPath))) return { status: "error", code: "collection_not_found", message: "Coletânea não encontrada." };
      const manifest = await fs.tryReadJson(manifestPath);
      if (manifest === undefined) {
        return { status: "error", code: "invalid_manifest", message: "Não foi possível ler o índice da coletânea." };
      }
      if (!isPlainObject(manifest)) return { status: "error", code: "invalid_manifest", message: "Índice da coletânea inválido." };
      if (!Array.isArray(manifest.songs)) return { status: "error", code: "invalid_songs_list", message: "Lista de louvores inválida." };
      const order = new Map();
      for (let i = 0; i < files.length; i += 1) {
        if (files[i]) order.set(String(files[i]), i);
      }
      if (!order.size) return { status: "error", code: "empty_order", message: "A ordem dos louvores está vazia." };
      const rank = (item) => (order.has(String((item && item.file) || "")) ? order.get(String(item.file)) : order.size);
      manifest.songs.sort((a, b) => rank(a) - rank(b));
      if (await fs.writeJson(manifestPath, manifest)) {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar a nova ordem dos louvores." };
      }
      this._louvoresChanged(fs.basename(base));
      return { status: "ok" };
    }

    async create_louvor_song(collectionId = "", title = "") {
      const safeTitle = String(title || "").trim() || "Novo Louvor";
      const rawCollection = String(collectionId || "").trim();
      let slug = rawCollection ? slugify(rawCollection) : "manual";
      if (rawCollection) {
        const existing = await this._resolveCollectionDir(rawCollection);
        if (existing && (await fs.isDir(existing))) slug = fs.basename(existing);
      }
      const collectionDir = fs.resolveChild(DIR.louvores, slug);
      if (!collectionDir) return { status: "error", code: "invalid_collection", message: "Coletânea inválida." };
      const manifestPath = fs.join(collectionDir, "collection.json");
      let manifest = await fs.tryReadJson(manifestPath);
      if (!isPlainObject(manifest) || !hasKeys(manifest)) {
        manifest = {
          id: slug,
          name: collectionId || "Louvores Manuais",
          source: { file: "manual", type: "manual", hash: "", importedAt: U.utcNowIso() },
          slideSize: { ...DEFAULT_SLIDE_SIZE },
          songs: [],
        };
      }
      if (!isPlainObject(manifest.slideSize)) manifest.slideSize = { ...DEFAULT_SLIDE_SIZE };
      let maxId = 0;
      const songsList = manifest.songs;
      if (Array.isArray(songsList)) {
        for (let i = 0; i < songsList.length; i += 1) {
          const song = songsList[i];
          if (!isPlainObject(song)) continue;
          const parsed = U.toInt(String(song.id ?? ""), null);
          if (parsed !== null && parsed > maxId) maxId = parsed;
        }
      }
      const songFiles = await this._songFiles(collectionDir);
      for (let i = 0; i < songFiles.length; i += 1) {
        const match = SONG_ID_PREFIX_RE.exec(songFiles[i]);
        if (match) {
          const n = Number(match[1]);
          if (n > maxId) maxId = n;
        }
      }
      const songId = U.pad(maxId + 1, 4);
      let fileName = `${songId}_${slugify(safeTitle)}.json`;
      if (await fs.exists(fs.join(collectionDir, "songs", fileName))) {
        fileName = `${songId}_${slugify(safeTitle)}_${U.utcTimestamp()}.json`;
      }
      const song = {
        id: songId,
        title: safeTitle,
        code: null,
        bpm: 60,
        createdAt: U.utcNowIso(),
        slides: [
          {
            name: "slide1",
            background: { type: "solid", color: "#0b1f34", alpha: 1 },
            transition: null,
            timing: null,
            objects: [],
            plainText: "",
          },
        ],
      };
      if (await fs.writeJson(fs.join(collectionDir, "songs", fileName), song, { compact: true })) {
        return { status: "error", code: "write_failed", message: "Não foi possível criar o louvor no disco." };
      }
      if (Array.isArray(songsList)) {
        songsList.push({ id: songId, title: safeTitle, code: null, bpm: 60, file: `songs/${fileName}`, slideCount: 1 });
        manifest.songs = songsList;
      }
      await fs.writeJson(manifestPath, manifest);
      this._louvoresChanged(fs.basename(collectionDir));
      return { status: "ok", collectionId: slug, file: `songs/${fileName}`, title: safeTitle };
    }

    async _refreshImportedLibrary() {
      // O índice normalmente é atualizado em segundo plano. Após importar,
      // a primeira busca e a fila já precisam enxergar os novos arquivos.
      fs.invalidate();
      this._clearSongCache();
      this._collectionsCache.clear();
      this._collectionDirCache.clear();
      this._mediaListCache.clear();
      if (this._louvorIndex.loading) await this._louvorIndex.loading;
      await this._louvorIndex.refreshSnapshot();
      window.dispatchEvent(new CustomEvent("levitaLouvorLibraryUpdated"));
    }

    async notify_louvor_library_updated() {
      J.send(["main", "editor", "theme-editor", "personalizado-editor", "projection", "sign"], "libraryImported");
      if (J.isMain) await this._refreshImportedLibrary();
      return { status: "ok" };
    }

    async select_import_files() {
      return M.plataforma.pickFiles({ multiple: true, accept: ".pptx,.ppt,.odp,.pdf,.musicxml,.mxl,.xml,.abc" });
    }

    async import_louvores(filePath = "", conflictPolicy = "version", mode = "coletanea") {
      try {
        await M.carregarImportadores();
      } catch {
        // tratado abaixo
      }
      if (!M.importadores) {
        return {
          status: "error",
          code: "importer_unavailable",
          message: "Importador indisponível.",
          errors: ["O módulo de importação não pôde ser carregado."],
        };
      }
      let source = filePath ? await M.plataforma.readPicked(filePath) : null;
      if (filePath && !source) {
        return {
          status: "error",
          code: "file_not_found",
          message: "Arquivo de origem não encontrado.",
          errors: ["O arquivo selecionado não foi encontrado."],
        };
      }
      if (!source) {
        const picked = await M.plataforma.pickFiles({ multiple: false, accept: ".pptx,.odp,.pdf,.musicxml,.mxl,.xml,.abc" });
        if (!picked.length) return { status: "cancelled", code: "cancelled", message: "Nenhum arquivo selecionado." };
        source = await M.plataforma.readPicked(picked[0]);
        if (!source) return { status: "error", code: "invalid_path", message: "Caminho do arquivo inválido." };
      }
      const progress = (current, total, label) => {
        J.send("import", "importProgress", { current, total, label });
      };
      let result;
      try {
        result = await M.importadores.importCollection(source, DIR.louvores, { conflictPolicy, mode, progress });
      } catch (error) {
        console.error("[Levita] falha ao importar", error);
        return {
          status: "error",
          code: "import_failed",
          message: "Falha ao importar arquivo.",
          errors: ["Não foi possível importar o arquivo selecionado."],
        };
      }
      if (result.status === "ok" || result.status === "warning") {
        const colPath = isPlainObject(result.collection) ? result.collection.path : null;
        this._louvoresChanged(colPath ? fs.basename(colPath) : null);
      }
      let errors = [...(result.errors || [])];
      let message = result.message;
      if (result.status === "error" && !errors.length && message === "no_songs_imported") {
        errors = ["Nenhum louvor válido foi encontrado no arquivo."];
        message = "Nenhum louvor encontrado.";
      }
      return { status: result.status, message, collection: result.collection, warnings: result.warnings, errors };
    }

    // ---------------------------------------------------------------- acessibilidade
    async _trackMedia(folder) {
      const files = (await fs.list(folder)).filter((f) => f.isFile && ACCESSIBILITY_MEDIA_EXTS.has(fs.extname(f.name)));
      files.sort((a, b) => U.cmp(a.name.toLowerCase(), b.name.toLowerCase()));
      const media = new Array(files.length);
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        media[i] = {
          url: fs.rawUrl(fs.join(folder, file.name)),
          type: ACCESSIBILITY_VIDEO_EXTS.has(fs.extname(file.name)) ? "video" : "gif",
          name: file.name,
        };
      }
      return media;
    }

    _trackPayload(folderName, media) {
      const urls = new Array(media.length);
      let hasVideo = false;
      for (let i = 0; i < media.length; i += 1) {
        urls[i] = media[i].url;
        if (media[i].type === "video") hasVideo = true;
      }
      return {
        id: folderName.toLowerCase(),
        folderName,
        title: folderName,
        slug: slugify(folderName),
        mediaCount: media.length,
        media,
        hasVideo,
        gifCount: urls.length,
        gifs: urls,
      };
    }

    async list_accessibility_tracks() {
      const cached = this._accessibilityCache.get("__list__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("accessibility:tracks", async () => {
        const folders = (await fs.list(DIR.accessibility)).filter((f) => f.isDir && f.name.toLowerCase() !== "packs");
        folders.sort((a, b) => U.cmp(a.name.toLowerCase(), b.name.toLowerCase()));
        const loaded = await U.mapBounded(folders, 6, async (folder) => {
          const media = await this._trackMedia(fs.join(DIR.accessibility, folder.name));
          return media.length ? this._trackPayload(folder.name, media) : null;
        });
        return loaded.filter(Boolean);
      });
      return clonePlain(this._accessibilityCache.set("__list__", list));
    }

    _sanitizeTrackName(value) {
      const raw = String(value || "").trim();
      let cleaned = raw.replace(/[\\/:*?"<>|]+/g, "").trim().replace(WS_GLOBAL_RE, " ");
      if (!cleaned || cleaned === "." || cleaned === "..") cleaned = slugify(raw || "faixa");
      return cleaned;
    }

    async select_accessibility_media() {
      return M.plataforma.pickFiles({ multiple: true, accept: ".mp4,.webm,.gif" });
    }

    async select_accessibility_gifs() {
      return this.select_accessibility_media();
    }

    async save_accessibility_track(trackTitle, gifPaths) {
      const title = String(trackTitle || "").trim();
      if (!title) return { status: "error", code: "missing_title", message: "Informe um título para a faixa de acessibilidade." };
      if (!Array.isArray(gifPaths)) return { status: "error", code: "invalid_files", message: "Lista de arquivos de mídia inválida." };
      const sources = [];
      for (let i = 0; i < gifPaths.length; i += 1) {
        const raw = gifPaths[i];
        if (!raw) continue;
        const picked = await M.plataforma.readPicked(raw);
        if (picked && ACCESSIBILITY_MEDIA_EXTS.has(fs.extname(picked.name))) sources.push(picked);
      }
      if (!sources.length) {
        return { status: "error", code: "no_media_selected", message: "Nenhuma mídia válida (MP4, WebM ou GIF) foi selecionada." };
      }
      const safeName = this._sanitizeTrackName(title);
      if (safeName.toLowerCase() === "packs") {
        return {
          status: "error",
          code: "reserved_name",
          message: "O nome 'packs' é reservado pelo sistema. Escolha outro título para a faixa.",
        };
      }
      const target = fs.resolveChild(DIR.accessibility, safeName);
      if (!target || target.split("/").length !== 2) {
        return { status: "error", code: "invalid_path", message: "Nome ou caminho inválido para a faixa de acessibilidade." };
      }
      const staging = fs.join(DIR.accessibility, `.track_stage_${U.uuidHex(8)}`);
      try {
        const staged = [];
        for (let i = 0; i < sources.length; i += 1) {
          const name = `${U.pad(i + 1)}${fs.extname(sources[i].name)}`;
          await fs.writeBytes(fs.join(staging, name), sources[i].bytes);
          staged.push(name);
        }
        await fs.mkdir(target);
        for (const existing of await fs.list(target)) {
          if (existing.isFile && ACCESSIBILITY_MEDIA_EXTS.has(fs.extname(existing.name))) {
            await fs.remove(fs.join(target, existing.name));
          }
        }
        for (let i = 0; i < staged.length; i += 1) await fs.rename(fs.join(staging, staged[i]), fs.join(target, staged[i]));
      } catch {
        return {
          status: "error",
          code: "io_error",
          message: "Não foi possível salvar os arquivos da faixa. Verifique se algum vídeo está em uso.",
        };
      } finally {
        await fs.remove(staging, { recursive: true }).catch(() => {});
      }
      this._accessibilityCache.clear();
      const media = await this._trackMedia(target);
      return { status: "ok", ...this._trackPayload(fs.basename(target), media) };
    }

    async delete_accessibility_track(trackId) {
      const name = String(trackId || "").trim();
      if (!name) return { status: "error", code: "missing_track", message: "Informe a faixa que deseja excluir." };
      const notFound = { status: "error", code: "track_not_found", message: "Faixa de acessibilidade não encontrada." };
      let target = fs.resolveChild(DIR.accessibility, name);
      if (!target || target.split("/").length !== 2 || !(await fs.isDir(target))) {
        const needle = name.toLowerCase();
        target = null;
        for (const folder of await fs.list(DIR.accessibility)) {
          if (!folder.isDir || folder.name.toLowerCase() === "packs") continue;
          if (folder.name.toLowerCase() === needle || slugify(folder.name) === needle) {
            target = fs.join(DIR.accessibility, folder.name);
            break;
          }
        }
      }
      if (!target || fs.basename(target).toLowerCase() === "packs" || !(await fs.isDir(target))) return notFound;
      try {
        await fs.remove(target, { recursive: true });
      } catch {
        return {
          status: "error",
          code: "file_in_use",
          message: "Não foi possível excluir a faixa porque um arquivo está em uso ou protegido.",
        };
      }
      this._accessibilityCache.clear();
      return { status: "ok" };
    }

    async list_sign_packs() {
      const cached = this._signPacksCache.get("__list__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("signs:list", () => M.sinais.listSignPacks(DIR.packs));
      return clonePlain(this._signPacksCache.set("__list__", list));
    }

    async load_sign_pack(packId) {
      const key = `pack:${String(packId || "").trim().toLowerCase()}`;
      const cached = this._signPacksCache.get(key);
      if (cached) return clonePlain(cached);
      const pack = await this._coalesce(`signs:${key}`, () => M.sinais.loadSignPack(DIR.packs, packId));
      return clonePlain(pack && pack.status === "ok" ? this._signPacksCache.set(key, pack) : pack);
    }

    async save_sign_pose(packId, pose, editing = false) {
      const res = await M.sinais.saveSignPose(DIR.packs, packId, pose, editing === true);
      if (res && res.status === "ok") this._signPacksCache.clear();
      return res;
    }

    async suggest_sign_gloss(text, packId = "") {
      await this._ensureSettings();
      const acc = this._settings.accessibility;
      const fallback = isPlainObject(acc) ? M.sinais.normalizePackId(acc.signPackId, "bzs") : "bzs";
      const resolved = String(packId || "").trim() ? M.sinais.normalizePackId(packId, fallback) : fallback;
      return M.sinais.suggestGlossForText(DIR.packs, resolved, text);
    }

    // ---------------------------------------------------------------- personalizado
    _resolvePersonalizadoFile(fileName) {
      const raw = String(fileName || "").trim();
      if (!raw || raw.includes("/") || raw.includes("\\") || fs.extname(raw) !== ".json") return null;
      return fs.resolveChild(DIR.personalizado, raw);
    }

    _presentationAssets(path) {
      return fs.join(DIR.personalizado, `${fs.stem(path)}_pptx`);
    }

    async list_custom_presentations() {
      const cached = this._customListCache.get("__list__");
      if (cached) return clonePlain(cached);
      const list = await this._coalesce("custom:list", async () => {
        const files = (await fs.list(DIR.personalizado)).filter((f) => f.isFile && f.name.toLowerCase().endsWith(".json"));
        const loaded = await U.mapBounded(files, 12, async (file) => {
          const data = await fs.tryReadJson(fs.join(DIR.personalizado, file.name));
          if (!isPlainObject(data)) return null;
          return {
            id: fs.stem(file.name),
            title: String(data.title || fs.stem(file.name)),
            file: file.name,
            slideCount: Array.isArray(data.slides) ? data.slides.length : 0,
            updatedAt: data.updatedAt || data.createdAt || "",
          };
        });
        return loaded.filter(Boolean);
      });
      return clonePlain(this._customListCache.set("__list__", list));
    }

    async load_custom_presentation(fileName) {
      const path = this._resolvePersonalizadoFile(fileName);
      if (!path) return { slides: [] };
      const data = await fs.tryReadJson(path);
      if (!isPlainObject(data)) return { slides: [] };
      const assets = this._presentationAssets(path);
      if (await fs.isDir(assets)) data.assetBase = fs.rawUrl(assets).replace(/\/?$/, "/");
      else data.assetBase = data.assetBase || fs.rawUrl(DIR.personalizado).replace(/\/?$/, "/");
      return data;
    }

    async save_custom_presentation(fileName, data) {
      const target = this._resolvePersonalizadoFile(fileName);
      if (!target) return { status: "error", code: "invalid_file", message: "Arquivo de apresentação inválido." };
      const payload = isPlainObject(data) ? { ...data } : {};
      if (await fs.isDir(this._presentationAssets(target))) delete payload.assetBase;
      payload.updatedAt = U.utcNowIso();
      if (!("createdAt" in payload)) payload.createdAt = payload.updatedAt;
      if (await fs.writeJson(target, payload)) {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar a apresentação no disco." };
      }
      this._customListCache.clear();
      return { status: "ok" };
    }

    async create_custom_presentation(title = "") {
      const safeTitle = String(title || "").trim() || "Nova apresentação";
      const fileName = `${slugify(safeTitle)}_${U.utcTimestamp()}_${U.uuidHex(12)}.json`;
      const now = U.utcNowIso();
      const base = {
        title: safeTitle,
        createdAt: now,
        updatedAt: now,
        slideSize: { ...DEFAULT_SLIDE_SIZE },
        slides: [
          {
            name: "slide_1",
            background: { type: "solid", color: "#0b1f34", alpha: 1 },
            objects: [],
            plainText: "",
          },
        ],
        themeId: DEFAULT_THEME_ID,
      };
      if (await fs.writeJson(fs.join(DIR.personalizado, fileName), base)) {
        return { status: "error", code: "write_failed", message: "Não foi possível criar a apresentação no disco." };
      }
      this._customListCache.clear();
      return { status: "ok", file: fileName, title: safeTitle };
    }

    async import_custom_presentation(filePath = "") {
      let picked = filePath;
      if (!picked) {
        const files = await M.plataforma.pickFiles({ multiple: false, accept: ".pptx" });
        if (!files.length) return { status: "cancelled" };
        picked = files[0];
      }
      const source = await M.plataforma.readPicked(picked);
      if (!source) return { status: "error", message: "O arquivo selecionado não foi encontrado." };
      if (fs.extname(source.name) !== ".pptx") return { status: "error", message: "Selecione um arquivo PowerPoint (.pptx)." };
      await M.carregarImportadores().catch(() => {});
      if (!M.importadores || !M.importadores.readPptxPresentation) {
        return { status: "error", message: "Não foi possível ler ou salvar a apresentação do PowerPoint." };
      }
      const slug = slugify(fs.stem(source.name)).slice(0, 48);
      const fileName = `${slug}_${U.utcTimestamp()}_${U.uuidHex(12)}.json`;
      const target = this._resolvePersonalizadoFile(fileName);
      const assets = target ? this._presentationAssets(target) : null;
      if (!target || !assets) return { status: "error", message: "Pasta de apresentações indisponível." };
      const staging = fs.join(DIR.personalizado, `.pptx-${U.uuidHex(8)}`);
      let presentation;
      try {
        presentation = await M.importadores.readPptxPresentation(source, fs.join(staging, "assets", "images"));
        presentation.updatedAt = presentation.createdAt;
        if (await fs.writeJson(fs.join(staging, fileName), presentation)) throw new Error("write");
        if (await fs.exists(fs.join(staging, "assets"))) await fs.rename(fs.join(staging, "assets"), assets);
        else await fs.mkdir(assets);
        try {
          await fs.rename(fs.join(staging, fileName), target);
        } catch (error) {
          await fs.remove(assets, { recursive: true }).catch(() => {});
          throw error;
        }
      } catch (error) {
        console.warn("[Levita] falha ao importar apresentação", error);
        return { status: "error", message: "Não foi possível ler ou salvar a apresentação do PowerPoint." };
      } finally {
        await fs.remove(staging, { recursive: true }).catch(() => {});
      }
      this._customListCache.clear();
      return { status: "ok", file: fileName, title: presentation.title, slideCount: presentation.slides.length };
    }

    async delete_custom_presentation(fileName) {
      const path = this._resolvePersonalizadoFile(fileName);
      if (!path) return { status: "error", code: "invalid_file", message: "Arquivo de apresentação inválido." };
      if (!(await fs.exists(path))) return { status: "error", code: "file_not_found", message: "Apresentação não encontrada." };
      try {
        await fs.remove(path);
      } catch {
        return { status: "error", code: "delete_failed", message: "Não foi possível excluir a apresentação." };
      }
      const assets = this._presentationAssets(path);
      if (await fs.isDir(assets)) await fs.remove(assets, { recursive: true }).catch(() => {});
      this._customListCache.clear();
      return { status: "ok" };
    }
  }

  // Métodos que guardam estado do programa: executados na janela principal.
  const MAIN_OWNED = new Set([
    "get_locale",
    "set_locale",
    "set_selected_displays",
    "set_sign_display",
    "get_display_settings",
    "get_ui_session_state",
    "save_ui_session_state",
    "get_system_parameters",
    "save_system_parameters",
    "open_projection",
    "close_projection",
    "update_projection",
    "projection_status",
    "sync_preview_to_projection",
    "open_louvor_editor",
    "open_import_louvores",
    "close_import_louvores",
    "open_theme_editor",
    "close_theme_editor",
    "open_personalizado_editor",
    "set_louvor_editor_dirty",
    "confirm_close_louvor_editor",
    "cancel_close_louvor_editor",
    "confirm_close_main_window",
    "cancel_close_main_window",
    "close_all_windows",
    "window_action",
    "get_pending_personalizado_file",
    "get_pending_louvor_target",
  ]);

  // O importador é grande: só é carregado quando alguém importa algo.
  let importadoresPromise = null;
  M.carregarImportadores = () => {
    if (M.importadores) return Promise.resolve(M.importadores);
    if (!importadoresPromise) {
      importadoresPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = new URL("importadores.js", API_SRC).href;
        script.onload = () => resolve(M.importadores);
        script.onerror = () => {
          importadoresPromise = null;
          reject(new Error("importador indisponível"));
        };
        document.head.appendChild(script);
      });
    }
    return importadoresPromise;
  };

  M.AppApi = AppApi;
  M.MAIN_OWNED = MAIN_OWNED;
  M.api = { DIR, storeDataImage, processSlideImages, updateThemeCss, normalizeThemeId, DEFAULT_SLIDE_SIZE };
})();
