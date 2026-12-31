(() => {
  "use strict";
  const DEFAULT_THEME_ID = "eventos_especiais";
  const ALTERNATE_THEME_ID = "novo_tema";
  const LEGACY_THEME_ALIASES = {
    padrao: DEFAULT_THEME_ID,
    eventos: ALTERNATE_THEME_ID
  };
  const EMU_PER_PX = 9525;
  const EMU_PER_PT = 12700;
  const PT_TO_PX = 96 / 72;
  const MAX_CLONE_DEPTH = 24;
  const MAX_COLOR_CACHE = 256;
  const MAX_HISTORY_ENTRIES = 50;
  const HISTORY_CAPTURE_DEBOUNCE_MS = 350;
  const THUMB_REFRESH_DEBOUNCE_MS = 180;
  const LIVE_PREVIEW_DEBOUNCE_MS = 60;
  const LIBRARY_BATCH_SIZE = 40;
  const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const safe = (value) => (value == null ? {} : value);
  const clampNumber = (value, min, max) => Math.max(min, Math.min(max, value));
  const DEFAULT_EDITOR_FONT_SIZE = 36;
  const escapeCssId = (value) => {
    const raw = String(value ?? "");
    return typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(raw)
      : raw.replace(/(["\\])/g, "\\$1");
  };
  // Bounded deep clone without JSON string encode/decode overhead or prototype pollution.
  const clonePlain = (value, depth = 0) => {
    if (value === null || typeof value !== "object" || depth >= MAX_CLONE_DEPTH) {
      return value;
    }
    if (Array.isArray(value)) {
      const out = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        out[i] = clonePlain(value[i], depth + 1);
      }
      return out;
    }
    const out = {};
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (UNSAFE_KEYS.has(key)) continue;
      out[key] = clonePlain(value[key], depth + 1);
    }
    return out;
  };
  // Mantém a matemática de fonte do editor 100% idêntica ao Preview e ao Projetor (sem clamp artificial 24..52px)
  const resolveEditorFontSize = (value, fallback = DEFAULT_EDITOR_FONT_SIZE) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  // Safe helper to call pywebview APIs without breaking the UI when unavailable
  const invokeApi = async (method, ...args) => {
    try {
      const api = safe(window.pywebview).api;
      if (api && typeof api[method] === "function") {
        return await Promise.race([
          api[method](...args),
          new Promise((resolve) => setTimeout(() => resolve(null), 5000))
        ]);
      }
    } catch (error) {
      console.warn("invokeApi failed", method, error);
    }
    return null;
  };

  // Debounce utility for search / input handlers
  const debounce = (fn, delay = 200) => {
    let timer = null;
    const debounced = (...args) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn(...args);
      }, delay);
    };
    debounced.cancel = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return debounced;
  };

  const editorMode = (() => {
    const bodyMode = safe(safe(document.body).dataset).editorMode;
    const params = new URLSearchParams(window.location.search);
    const paramMode = params.get("mode");
    return String(bodyMode || paramMode || "louvores").toLowerCase();
  })();
  const isCustom = editorMode === "personalizado";
  const isThemeEditor = editorMode === "temas";
  const urlSearchParams = new URLSearchParams(window.location.search);
  const initialCollectionParam = urlSearchParams.get("collection") || "";
  const initialFileParam = urlSearchParams.get("file") || "";
  const initialSlideParam = urlSearchParams.get("slide");
  let editorSearchToken = 0;
  let songLoadRequest = 0;
  const readStoredValue = (key, fallback = "") => {
    try {
      const value = localStorage.getItem(key);
      return value == null ? fallback : value;
    } catch (error) {
      return fallback;
    }
  };

  const getThemeCssLink = () =>
    document.getElementById("template-theme-link") ||
    document.getElementById("theme-css");

  const getThemeHref = () => {
    const link = getThemeCssLink();
    return link && !link.hasAttribute("disabled") ? link.getAttribute("href") || "" : "";
  };

  const getStoredLouvorMode = () => readStoredValue("levitaLouvorRenderMode", "slide");
  const getMonitor = () => window.LevitaProjectionMonitor;

  const normalizeThemeId = (value, fallback = DEFAULT_THEME_ID) => {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return fallback;
    return LEGACY_THEME_ALIASES[raw] || raw;
  };

  const state = {
    library: [],
    filteredLibrary: [],
    slides: [],
    activeSlideId: "",
    selectedElementId: "",
    inlineEditElementId: "",
    inlineEditHtml: "",
    selectedSong: null,
    sourceSong: null,
    assetBase: "",
    slideSize: null,
    deferSourceSync: true,
    customThemeId: DEFAULT_THEME_ID,
    projectionThemeId: DEFAULT_THEME_ID,
    themeCssHref: "",
    themeMeta: null,
    themeSectionFilter: "louvor",
    accessibilityTracks: [],
    activeAccessibilityTrack: null,
    accessibilityTrackName: "",
    accessibilityStatus: { message: "", tone: "" },
    accessibilityBusy: false,
    accessibilityPreviewSlideKey: "",
    accessibilityPreviewStartedAtMs: 0,
    canvasScale: 1,
    forceInlineStyle: false,
    lastInlineElementId: "",
    sourceSongIsCompact: false,
    usingDemoFallback: false,
    loadFailed: false,
    activeSidebarTab: "library",
    fonts: [
      "Inter",
      "Imperial Script",
      "Arial Black",
      "Bebas Neue",
      "Futura Hv BT",
      "Montserrat"
    ]
  };

  let rootRef = null;
  let canvasRef = null;
  let resizeObserver = null;
  let thumbnailObserver = null;
  let resizeRaf = 0;
  let resizeWaitTimer = 0;
  let dragState = null;
  let searchHandler = null;
  let libraryHandler = null;
  let richSyncTimer = null;
  let inlineEditorRef = null;
  let lastSyncedInlineHtml = "";
  let savedSongDraft = null;
  let songDraftDirty = false;
  let themeOtherSectionDirty = false;
  let inlineSelectionRange = null;
  let lastNonCollapsedRange = null;
  let lastSelectionOffsets = null;
  let lastSelectionElementId = "";
  let lastSelectionText = "";
  let lastInlineSelectionSnapshot = null;
  let holdInlineSelection = false;
  let copyBuffer = null;
  let openColorPanel = null;
  let closeColorPanel = null;
  let guideXRef = null;
  let guideYRef = null;
  let animationPanelRef = null;
  let pendingAnimPanel = null;
  let openAnimationPanel = null;
  let closeAnimationPanel = null;
  let suppressInlineBlur = false;
  let hasInlineSelectionListener = false;
  let projectionThemeLoadPromise = null;
  let lastAnimatedCanvasKey = "";
  let elementAnimPreviewTimer = null;
  let isHoverPreviewingAnim = false;
  let lastSlidesStripSignature = "";
  let lastActiveThumbSlideId = "";
  let activeThumbRefreshTimer = null;
  let lastActiveLibraryKey = "";
  let lastLibraryQuerySig = "";
  let lastAccessibilityGridKey = "";
  let accessibilityPanelDirty = true;
  let bootFallbackTimer = 0;
  let colorPanelHideTimer = 0;
  let animPanelHideTimer = 0;
  let livePreviewTimer = 0;
  let hexInputDebounceTimer = 0;
  let wheelPickRaf = 0;
  let selectionBarFrame = 0;
  let selectionBarRef = null;
  let colorLoupeRef = null;
  let colorLoupeFrame = 0;
  let libraryObserver = null;
  let cleanupCallbacks = [];
  let cachedAnimOptionValues = null;
  let cachedAnimOptionSelect = null;
  const dirtyThumbnailSlideIds = new Set();
  const historyDirtySlideIds = new Set();
  const dom = Object.create(null);

  const registerCleanup = (fn) => {
    if (typeof fn === "function") cleanupCallbacks.push(fn);
  };

  const listen = (target, type, handler, options) => {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, handler, options);
    cleanupCallbacks.push(() => target.removeEventListener(type, handler, options));
  };

  const cacheDomRefs = () => {
    const get = (sel) => (rootRef ? rootRef.querySelector(sel) : null);
    dom.slideList = get("#editor-slide-list");
    dom.library = get("#editor-library");
    dom.search = get("#editor-search");
    dom.slideLabel = get("#editor-slide-label");
    dom.elementLabel = get("#editor-element-label");
    dom.draftStatus = get("#editor-song-draft-status");
    dom.customSaveStatus = get("#custom-editor-save-status");
    dom.saveButton = get("[data-action='export-json']");
    dom.undoBtn = get("#editor-undo-btn");
    dom.redoBtn = get("#editor-redo-btn");
    dom.transitionSelect = get("#editor-slide-transition, #editor-transition");
    dom.transitionDuration = get("#editor-transition-duration");
    dom.songTitle = get("#editor-song-title");
    dom.songBpm = get("#editor-song-bpm");
    dom.finalStyleSelect = get("#editor-levita-plus-final");
    dom.finalPreviewButton = get("#editor-levita-plus-final-preview");
    dom.fontSelect = get("#editor-font");
    dom.fontSize = get("#editor-font-size");
    dom.colorInput = get("#editor-color");
    dom.colorChip = get("#editor-color-chip");
    dom.colorGroup = get("#editor-color-group");
    dom.boldToggle = get("#editor-bold");
    dom.italicToggle = get("#editor-italic");
    dom.uppercaseToggle = get("#editor-uppercase");
    dom.lineSpacing = get("#editor-line-spacing");
    dom.paragraphSpacing = get("#editor-paragraph-spacing");
    dom.rotation = get("#editor-rotation");
    dom.zIndex = get("#editor-z-index");
    dom.alignSelect = get("#editor-align");
    dom.valignSelect = get("#editor-valign");
    dom.animationSelect = get("#editor-animation");
    dom.animTrigger = get("#editor-anim-trigger");
    dom.animOrder = get("#editor-anim-order");
    dom.animDuration = get("#editor-anim-duration");
    dom.animDelay = get("#editor-anim-delay");
    dom.animLoop = get("#editor-anim-loop");
    dom.animAutoReverse = get("#editor-anim-autoreverse");
    dom.animAmplitude = get("#editor-anim-amplitude");
    dom.animCycles = get("#editor-anim-cycles");
    dom.animPath = get("#editor-anim-path");
    dom.animAddBtn = get("#editor-anim-add");
    dom.animList = get("#editor-anim-list");
    dom.animPreviewBtn = get("#editor-preview-animation");
    dom.animStepBtn = get("#editor-step-animation");
    dom.animStepLabel = get("#editor-step-animation-label");
    dom.animSlideClickBtn = get("#editor-anim-slide-click");
    dom.animSlideAutoBtn = get("#editor-anim-slide-auto");
    dom.deleteElementBtn = get("#editor-delete-element-btn");
    dom.openAnimPanelBtn = get("#editor-open-anim-panel");
    dom.textRoleGroup = get("#editor-text-role-group");
    dom.textRoleSelect = get("#editor-text-role");
    dom.posX = get("#editor-pos-x");
    dom.posY = get("#editor-pos-y");
    dom.sizeW = get("#editor-size-w");
    dom.sizeH = get("#editor-size-h");
    dom.themeSelect = get("#editor-theme");
    dom.timerControls = get("#timer-controls");
    dom.timerMode = get("#editor-timer-mode");
    dom.timerMinutes = get("#editor-timer-minutes");
    dom.timerSeconds = get("#editor-timer-seconds");
    dom.properties = get("#editor-properties");
    dom.ctxToolbar = get("#editor-contextual-toolbar");
    dom.accBadge = get("#editor-accessibility-badge");
    dom.accTrackInput = get("#editor-accessibility-track-name");
    dom.accGrid = get("#editor-accessibility-grid");
    dom.accUpload = get("#editor-accessibility-upload");
    dom.accRemove = get("#editor-accessibility-remove");
    dom.accPackLabel = get("#editor-accessibility-pack-label");
    dom.accGloss = get("#editor-accessibility-gloss");
    dom.accSuggestGloss = get("#editor-accessibility-suggest-gloss");
    dom.accStatus = get("#editor-accessibility-status");
  };

  const getDom = (key, selector) => {
    const cached = dom[key];
    if (cached && cached.isConnected !== false) return cached;
    if (!rootRef) return null;
    const found = rootRef.querySelector(selector);
    dom[key] = found;
    return found;
  };

  const markSlideHistoryDirty = (slideOrId) => {
    const id = typeof slideOrId === "string" ? slideOrId : slideOrId?.id;
    if (id) historyDirtySlideIds.add(String(id));
  };

  const markThumbnailDirty = (slideOrId) => {
    const id = typeof slideOrId === "string" ? slideOrId : slideOrId?.id;
    if (id) dirtyThumbnailSlideIds.add(String(id));
  };

  const clearElementAnimationPreviewTimer = () => {
    if (elementAnimPreviewTimer !== null) {
      clearTimeout(elementAnimPreviewTimer);
      elementAnimPreviewTimer = null;
    }
    isHoverPreviewingAnim = false;
  };

  const historyState = {
    undoStack: [],
    redoStack: [],
    currentEntry: null,
    isRestoring: false,
    structureDirty: true,
    hasPendingEdit: false,
    timer: null,
    maxEntries: MAX_HISTORY_ENTRIES
  };

  // Conjunto de demonstração com letra real para manter o canvas funcional quando a API não estiver ativa.
  const sampleLibrary = [
    {
      collectionId: "demo",
      collectionName: "Coletânea",
      id: "001",
      title: "Aclame ao Senhor",
      code: "001",
      file: "songs/001_aclame_ao_senhor.json",
      slideCount: 4,
      lyrics:
        "Meu Jesus, Salvador\nOutro igual não há\nTodos os dias quero louvar\nAs maravilhas de Teu amor\n\nConsolo, abrigo\nForça e refúgio é o Senhor\nCom todo o meu ser, com tudo o que sou\nSempre Te adorarei\n\nAclame ao Senhor toda a Terra e cantemos\nPoder, majestade e louvores ao Rei\nMontanhas se prostrem e rujam os mares\nAo som de Teu nome\n\nAlegre Te louvo por Teus grandes feitos\nFirmado estarei, sempre Te amarei\nIncomparáveis são Tuas promessas para mim"
    },
    {
      collectionId: "demo",
      collectionName: "Coletânea",
      id: "002",
      title: "Maranata o Senhor Jesus Vem",
      code: "002",
      file: "songs/002_maranata.json",
      slideCount: 3,
      lyrics:
        "Maranata! O Senhor Jesus vem!\nA Igreja espera o Seu Rei\nEm santidade e comunhão\nPreparada para subir\n\nOlhai para o alto, a redenção se aproxima\nAs trombetas em breve soarão\nMaranata! Ora vem, Senhor Jesus!"
    },
    {
      collectionId: "demo",
      collectionName: "Coletânea",
      id: "003",
      title: "Vem, Senhor, e Reina",
      code: "003",
      file: "songs/003_vem_senhor.json",
      slideCount: 3,
      lyrics:
        "Vem, Senhor, e reina em meu coração\nToma o Teu trono em nossa adoração\nToda a glória, honra e louvor\nPertencem a Ti, Cordeiro de Deus"
    }
  ];

  const createId = () => `id_${Math.random().toString(36).slice(2, 10)}`;

  const hasStyleVariation = (blocks) => {
    if (!Array.isArray(blocks) || !blocks.length) return false;
    let firstStyle = null;
    for (const block of blocks) {
      const runs = Array.isArray(block.runs) ? block.runs : [];
      for (const run of runs) {
        const style = run.style || {};
        const styleKey = JSON.stringify({
          color: style.color || "",
          bold: Boolean(style.bold),
          italic: Boolean(style.italic),
          underline: Boolean(style.underline),
          font: style.font || "",
          sizePt: typeof style.sizePt === "number" ? Math.round(style.sizePt) : ""
        });
        if (!firstStyle) {
          firstStyle = styleKey;
        } else if (firstStyle !== styleKey) {
          return true;
        }
      }
    }
    return false;
  };

  const restoreRichTextFromSource = (element) => {
    if (!element || element.type !== "text") return;
    const source = element.source;
    if (!source || !source.text) return;
    const sourceBlocks = extractRichTextBlocks(source);
    if (!Array.isArray(sourceBlocks) || !sourceBlocks.length) return;
    const targetBlocks = Array.isArray(element.richTextBlocks)
      ? element.richTextBlocks
      : [];
    if (targetBlocks.length) {
      const sourceHasVariation = hasStyleVariation(sourceBlocks);
      const targetHasVariation = hasStyleVariation(targetBlocks);
      if (!sourceHasVariation || targetHasVariation) return;
    }
    element.richTextBlocks = sourceBlocks;
    element.richText = true;
    element.text = buildPlainTextFromBlocks(sourceBlocks);
    if (!element.lineSpacing && sourceBlocks[0]?.lineSpacing) {
      element.lineSpacing = sourceBlocks[0].lineSpacing;
    }
    if (!element.paragraphSpacing && sourceBlocks[0]?.spaceAfter) {
      element.paragraphSpacing = sourceBlocks[0].spaceAfter;
    }
  };

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const normalizeSelectionOffsets = (offsets) => {
    if (
      !offsets ||
      !Number.isFinite(Number(offsets.start)) ||
      !Number.isFinite(Number(offsets.end))
    ) {
      return null;
    }
    const start = Math.max(0, Number(offsets.start || 0));
    const end = Math.max(start, Number(offsets.end || 0));
    if (end <= start) return null;
    return { start, end };
  };

  const rememberInlineSelectionSnapshot = (elementId, selectionInfo = null) => {
    const resolvedElementId = String(
      elementId ||
      state.inlineEditElementId ||
      state.lastInlineElementId ||
      state.selectedElementId ||
      ""
    ).trim();
    const raw = selectionInfo && typeof selectionInfo === "object" ? selectionInfo : {};
    const offsets = normalizeSelectionOffsets(raw.offsets || lastSelectionOffsets);
    const text = String(raw.text || lastSelectionText || "").trim();
    if (!resolvedElementId || (!offsets && !text)) return null;
    lastInlineSelectionSnapshot = {
      elementId: resolvedElementId,
      text,
      offsets
    };
    return lastInlineSelectionSnapshot;
  };

  const getRememberedInlineSelectionSnapshot = (elementId, fullText = "") => {
    const targetElementId = String(
      elementId ||
      state.inlineEditElementId ||
      state.lastInlineElementId ||
      state.selectedElementId ||
      ""
    ).trim();
    const snapshot = lastInlineSelectionSnapshot;
    if (!snapshot || !targetElementId || snapshot.elementId !== targetElementId) {
      return null;
    }
    const offsets = normalizeSelectionOffsets(snapshot.offsets);
    const text = String(snapshot.text || "").trim();
    if (offsets) {
      return {
        text: text || String(fullText || "").slice(offsets.start, offsets.end),
        offsets
      };
    }
    if (text) {
      return { text, offsets: null };
    }
    return null;
  };

  const clearInlineSelectionSnapshot = () => {
    lastInlineSelectionSnapshot = null;
  };

  const resolveAsset = (assetBase, relativePath) => {
    if (!relativePath) return "";
    if (/^(?:levita:|https?:|file:|data:|blob:)/i.test(relativePath)) return relativePath;
    const normalized = String(relativePath || "").replace(/\\/g, "/");
    if (/^\/(?:louvores|templates|personalizado|videos|acessibilidade|locales|biblia|assets|ui)\//i.test(normalized)) {
      const originMatch = String(assetBase || "").match(/^([a-z]+:\/\/[^/]+)/i);
      return originMatch ? `${originMatch[1]}${normalized}` : normalized;
    }
    const cleanBase = String(assetBase || "").replace(/\/$/, "");
    const cleanPath = normalized.replace(/^\/+/, "");
    return cleanBase ? `${cleanBase}/${cleanPath}` : cleanPath;
  };

  const getRenderer = () => window.LevitaProjectionRenderer;

  const normalizeSlideSize = (size) => {
    const cx = Number(safe(size).cx || 0);
    const cy = Number(safe(size).cy || 0);
    if (cx > 0 && cy > 0) return { ...size, cx, cy };
    return { cx: 1280, cy: 720 };
  };

  const getSlideSize = (song, slide) => {
    if (safe(safe(song).slideSize).cx && safe(safe(song).slideSize).cy) {
      return normalizeSlideSize(song.slideSize);
    }
    if (safe(state).slideSize && safe(state.slideSize).cx && safe(state.slideSize).cy) {
      return normalizeSlideSize(state.slideSize);
    }
    const objects = Array.isArray(safe(slide).objects) ? slide.objects : [];
    let maxX = 0;
    let maxY = 0;
    objects.forEach((obj) => {
      const bounds = safe(obj).bounds || {};
      const right = (bounds.x || 0) + (bounds.cx || 0);
      const bottom = (bounds.y || 0) + (bounds.cy || 0);
      if (right > maxX) maxX = right;
      if (bottom > maxY) maxY = bottom;
    });
    if (!maxX || !maxY) return { cx: 1280, cy: 720 };
    return normalizeSlideSize({
      cx: Math.max(1280, maxX),
      cy: Math.max(720, maxY)
    });
  };

  const STROKE_ONLY_SHAPES = new Set([
    "rightBrace",
    "leftBrace",
    "rightBracket",
    "leftBracket",
    "line"
  ]);
  const isStrokeOnlyShapeName = (shapeName) => STROKE_ONLY_SHAPES.has(String(shapeName || ""));

  const resolveEditorFontName = (rawFont) => {
    const clean = String(rawFont || "").trim();
    if (!clean) return "";
    if (/^\+mj-(lt|ea|cs)$/i.test(clean)) return "Calibri Light";
    if (/^\+mn-(lt|ea|cs)$/i.test(clean)) return "Calibri";
    return clean;
  };

  const ensureFontOption = (fontName) => {
    const resolved = resolveEditorFontName(fontName);
    if (!resolved) return false;
    if (!state.fonts.includes(resolved)) {
      state.fonts.push(resolved);
      return true;
    }
    return false;
  };

  const pickTextStyle = (obj) => {
    const paragraphs = safe(safe(obj).text).paragraphs || [];
    let dominant = null;
    let dominantLength = 0;
    let totalLength = 0;
    let align = "l";
    const colorTotals = new Map();
    for (const para of paragraphs) {
      if (para?.align) align = para.align;
      const paraStyle = para?.style || {};
      const runs = Array.isArray(para.runs) ? para.runs : [];
      for (const run of runs) {
        const text = String(run?.text || "").trim();
        if (!text) continue;
        const len = text.length;
        totalLength += len;
        if (len > dominantLength) {
          dominantLength = len;
          dominant = { ...paraStyle, ...(run.style || {}) };
        }
        const runColor = run?.style?.color || para?.style?.color || null;
        const hex = runColor ? hexFromColor(runColor) : "#ffffff";
        if (hex) {
          colorTotals.set(hex, (colorTotals.get(hex) || 0) + len);
        }
      }
    }
    let dominantColor = "";
    if (colorTotals.size) {
      let bestScore = -1;
      for (const [hex, score] of colorTotals.entries()) {
        if (score > bestScore) {
          bestScore = score;
          dominantColor = hex;
        }
      }
      if (totalLength && bestScore >= 0 && bestScore < totalLength * 0.5) {
        dominantColor = "#ffffff";
      }
    }
    const style = { ...(dominant || {}) };
    if (style.font) {
      style.font = resolveEditorFontName(style.font);
    }
    if (dominantColor) {
      style.color = buildColorFill(dominantColor);
    }
    return { style, align };
  };

  const normalizeRichTextColors = (blocks, fallbackColor) => {
    if (!Array.isArray(blocks)) return blocks;
    const fallbackFill =
      typeof fallbackColor === "string"
        ? buildColorFill(fallbackColor)
        : fallbackColor || null;
    return blocks.map((block) => {
      const runs = Array.isArray(block.runs) ? block.runs : [];
      const nextRuns = runs.map((run) => {
        if (run.type === "break") return { type: "break" };
        const style = run.style || {};
        // Apenas preenche quando nÃƒÂ£o existe cor definida no run.
        const resolvedColor = style.color || fallbackFill || null;
        return resolvedColor
          ? { ...run, style: { ...style, color: resolvedColor } }
          : { ...run, style: { ...style } };
      });
      return {
        ...block,
        runs: nextRuns,
        style: block.style ? { ...block.style } : {}
      };
    });
  };

  const hexFromColor = (color) => {
    if (!color) return "#ffffff";
    if (typeof color === "string") return color;
    if (color.color) return color.color;
    return "#ffffff";
  };

  const extractValidColor = (color, fallback = "transparent") => {
    if (!color) return fallback;
    if (typeof color === "string") {
      const trimmed = color.trim();
      return trimmed || fallback;
    }
    if (color.type === "none" || color.type === "transparent") return "transparent";
    const ink = color.color || color.stops?.[0]?.color;
    if (typeof ink === "string" && ink.trim()) return ink.trim();
    return fallback;
  };

  const resolveElementColor = (value, fallback = "#ffffff") => {
    const resolved = typeof value === "string" ? value : hexFromColor(value);
    const normalized = String(resolved || "").trim().toLowerCase();
    if (!normalized || normalized === "#000000") return fallback;
    return resolved;
  };

  const ColorWheel = window.LevitaEditorColorWheel || {};
  const hexToRgb = (hex) => (typeof ColorWheel.hexToRgb === "function" ? ColorWheel.hexToRgb(hex) : null);

  const colorToCss = (color) => {
    if (!color) return "#ffffff";
    if (typeof color === "string") return color;
    if (!color.color) return "#ffffff";
    const rgb = hexToRgb(color.color);
    if (!rgb) return color.color;
    const alpha = typeof color.alpha === "number" ? color.alpha : 1;
    if (alpha >= 1) return color.color;
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
  };

  // Delega utilitários da roda de cores HSV e atualização visual para editor_color_wheel.js
  const updateColorPanelPreview = (panel, value) =>
    ColorWheel.updateColorPanelPreview?.(panel, value);
  const hsvToHex = (h, s, v) => ColorWheel.hsvToHex?.(h, s, v) || "#ffffff";
  const hexToHsv = (hex, fallbackHue = 0) =>
    ColorWheel.hexToHsv?.(hex, fallbackHue) || { h: 0, s: 100, v: 100 };
  const wheelAngleToHue = (angleDeg) =>
    typeof ColorWheel.wheelAngleToHue === "function" ? ColorWheel.wheelAngleToHue(angleDeg) : angleDeg;
  const hueToWheelAngle = (hueDeg) =>
    typeof ColorWheel.hueToWheelAngle === "function" ? ColorWheel.hueToWheelAngle(hueDeg) : hueDeg;

  const resolveAlign = (value) => {
    const normalized = String(value || "").toLowerCase();
    if (normalized === "r" || normalized === "right") return "right";
    if (normalized === "l" || normalized === "left") return "left";
    if (normalized === "ctr" || normalized === "center") return "center";
    return "left";
  };

  const resolveVerticalAlign = (anchor, fallback = "flex-start") => {
    const value = String(anchor || "").trim().toLowerCase();
    if (!value) return fallback;
    if (value === "t" || value === "top" || value === "flex-start") return "flex-start";
    if (value === "b" || value === "bottom" || value === "flex-end") return "flex-end";
    if (value === "ctr" || value === "center" || value === "mid" || value === "middle") return "center";
    return fallback;
  };

  const mapAlignToPpt = (align) => {
    const normalized = String(align || "").toLowerCase();
    if (normalized === "left" || normalized === "l") return "l";
    if (normalized === "right" || normalized === "r") return "r";
    if (normalized === "center" || normalized === "ctr") return "ctr";
    return "l";
  };

  const mapValignToAnchor = (valign) => {
    const normalized = String(valign || "").toLowerCase();
    if (normalized === "center" || normalized === "ctr" || normalized === "mid") return "ctr";
    if (normalized === "flex-end" || normalized === "b" || normalized === "bottom") return "b";
    return "t";
  };

  const rgbToHex = (value) => {
    const clean = value.replace(/[^\d,]/g, "");
    const parts = clean.split(",").map((item) => Number(item.trim()));
    if (parts.length < 3) return null;
    const [r, g, b] = parts;
    if ([r, g, b].some((part) => Number.isNaN(part))) return null;
    return (
      "#" +
      [r, g, b]
        .map((part) => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, "0"))
        .join("")
    );
  };

  const NAMED_CSS_COLORS = {
    white: "#ffffff",
    black: "#000000",
    red: "#ff0000",
    green: "#008000",
    blue: "#0000ff",
    yellow: "#ffff00",
    cyan: "#00ffff",
    magenta: "#ff00ff",
    gray: "#808080",
    grey: "#808080",
    orange: "#ffa500",
    purple: "#800080",
    gold: "#ffd700",
    silver: "#c0c0c0",
    navy: "#000080",
    maroon: "#800000",
    crimson: "#dc143c"
  };
  const cssColorCache = new Map();
  const RGB_FUNC_RE = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i;
  const HEX_SHORT_RE = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
  const HEX_FULL_RE = /^#[0-9a-f]{6}$/i;

  const cacheCssColor = (key, parsed) => {
    if (cssColorCache.size >= MAX_COLOR_CACHE) {
      const oldest = cssColorCache.keys().next().value;
      if (oldest !== undefined) cssColorCache.delete(oldest);
    }
    cssColorCache.set(key, parsed);
    return parsed;
  };

  const parseCssColor = (value) => {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return null;
    if (cssColorCache.has(raw)) return cssColorCache.get(raw);
    if (HEX_FULL_RE.test(raw)) return cacheCssColor(raw, { hex: raw, alpha: 1 });
    const shortMatch = HEX_SHORT_RE.exec(raw);
    if (shortMatch) {
      return cacheCssColor(raw, {
        hex: `#${shortMatch[1]}${shortMatch[1]}${shortMatch[2]}${shortMatch[2]}${shortMatch[3]}${shortMatch[3]}`,
        alpha: 1
      });
    }
    if (raw.startsWith("#")) return cacheCssColor(raw, { hex: raw, alpha: 1 });
    if (raw === "transparent") return cacheCssColor(raw, { hex: "#000000", alpha: 0 });
    if (Object.prototype.hasOwnProperty.call(NAMED_CSS_COLORS, raw)) {
      return cacheCssColor(raw, { hex: NAMED_CSS_COLORS[raw], alpha: 1 });
    }
    const rgbMatch = RGB_FUNC_RE.exec(raw);
    if (rgbMatch) {
      const r = Number(rgbMatch[1]);
      const g = Number(rgbMatch[2]);
      const b = Number(rgbMatch[3]);
      if ([r, g, b].every(Number.isFinite)) {
        const alpha = rgbMatch[4] === undefined ? 1 : clampNumber(Number(rgbMatch[4]) || 0, 0, 1);
        const hex =
          "#" +
          Math.max(0, Math.min(255, Math.round(r))).toString(16).padStart(2, "0") +
          Math.max(0, Math.min(255, Math.round(g))).toString(16).padStart(2, "0") +
          Math.max(0, Math.min(255, Math.round(b))).toString(16).padStart(2, "0");
        return cacheCssColor(raw, { hex, alpha });
      }
    }
    // Fallback DOM probe only for exotic CSS color keywords; result is memoized.
    const temp = document.createElement("div");
    temp.style.color = raw;
    document.body.appendChild(temp);
    const computed = window.getComputedStyle(temp).color;
    document.body.removeChild(temp);

    if (computed.startsWith("rgb")) {
      const hex = rgbToHex(computed);
      let alpha = 1;
      const alphaMatch = computed.match(/rgba\(([^)]+)\)/i);
      if (alphaMatch) {
        const parts = alphaMatch[1].split(",").map((p) => p.trim());
        if (parts.length === 4) alpha = Math.max(0, Math.min(1, Number(parts[3]) || 1));
      }
      return cacheCssColor(raw, hex ? { hex, alpha } : null);
    }
    return cacheCssColor(raw, null);
  };

  const getParagraphBaseSize = (para, fallback) => {
    if (safe(para).style && typeof para.style.sizePt === "number") {
      return para.style.sizePt;
    }
    if (Array.isArray(safe(para).runs)) {
      for (const run of para.runs) {
        if (safe(run).style && typeof run.style.sizePt === "number") {
          return run.style.sizePt;
        }
      }
    }
    return fallback;
  };

  const resolveSpacingRatio = (spacing, baseSizePt) => {
    if (!spacing || !baseSizePt) return null;
    if (spacing.type === "pct") {
      return spacing.value / 100000;
    }
    if (spacing.type === "pt") {
      return (spacing.value / 100) / baseSizePt;
    }
    return null;
  };

  const spacingToValue = (spacing) => {
    if (!spacing) return "";
    if (spacing.type === "pct") {
      return (spacing.value / 100000).toFixed(2).replace(/\.?0+$/, "");
    }
    if (spacing.type === "pt") {
      return (spacing.value / 100).toFixed(2).replace(/\.?0+$/, "");
    }
    return "";
  };

  const valueToSpacing = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return null;
    return { type: "pct", value: Math.round(num * 100000) };
  };

  const parseHtmlRichTextBlocks = (html, align = "ctr", scale = 1) => {
    if (!html || typeof html !== "string") return null;
    const wrapper = document.createElement("div");
    wrapper.style.position = "absolute";
    wrapper.style.left = "-99999px";
    wrapper.style.top = "-99999px";
    wrapper.style.visibility = "hidden";
    wrapper.style.pointerEvents = "none";
    wrapper.style.textAlign = resolveAlign(align);
    wrapper.innerHTML = html;
    document.body.appendChild(wrapper);
    const blocks = parseRichTextBlocksFromDom(wrapper, align, scale);
    document.body.removeChild(wrapper);
    return blocks;
  };

  const extractRichTextBlocks = (obj) => {
    const text = safe(obj).text || {};
    const paragraphs = Array.isArray(text.paragraphs) ? text.paragraphs : [];
    if (paragraphs.length) {
      return paragraphs.map((para) => ({
        align: para.align || "ctr",
        style: para.style ? { ...para.style } : {},
        lineSpacing: para.lineSpacing || null,
        spaceBefore: para.spaceBefore || null,
        spaceAfter: para.spaceAfter || null,
        text: para.text || "",
        runs: Array.isArray(para.runs)
          ? para.runs.map((run) => ({
              type: run.type || "text",
              text: run.text || "",
              style: run.style ? { ...run.style } : {}
            }))
          : []
      }));
    }

    const runs = Array.isArray(text.runs) ? text.runs : [];
    if (runs.length) {
      return [
        {
          align: text.align || "ctr",
          style: text.style ? { ...text.style } : {},
          lineSpacing: text.lineSpacing || null,
          spaceBefore: text.spaceBefore || null,
          spaceAfter: text.spaceAfter || null,
          text: text.text || "",
          runs: runs.map((run) => ({
            type: run.type || "text",
            text: run.text || "",
            style: run.style ? { ...run.style } : {}
          }))
        }
      ];
    }

    const html = typeof text.html === "string" ? text.html : text.text;
    if (typeof html === "string" && /<[^>]+>/.test(html)) {
      const parsed = parseHtmlRichTextBlocks(html, text.align || "ctr", 1);
      if (Array.isArray(parsed) && parsed.length) return parsed;
    }

    return null;
  };

  const buildTextPadding = (textBox, bounds) => {
    if (!textBox || !safe(bounds).cx || !safe(bounds).cy) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
    const clampPercent = (value) => {
      if (!Number.isFinite(value)) return 0;
      return Math.max(0, Math.min(100, value));
    };
    return {
      top: clampPercent(((textBox.tIns || 0) / bounds.cy) * 100),
      right: clampPercent(((textBox.rIns || 0) / bounds.cx) * 100),
      bottom: clampPercent(((textBox.bIns || 0) / bounds.cy) * 100),
      left: clampPercent(((textBox.lIns || 0) / bounds.cx) * 100)
    };
  };

  // ============================================================================
  // Schema Canônico de Múltiplas Animações Ordenadas e Transições (#20 e #22)
  // ============================================================================

  const getAnimationType = (anim) => {
    if (!anim) return "none";
    if (typeof anim === "string") return anim.trim() || "none";
    return String(anim.type || "none").trim() || "none";
  };

  const inferAnimationCategory = (type, explicitCategory = "") => {
    const valid = new Set(["entrance", "emphasis", "motion", "exit"]);
    const rawCat = String(explicitCategory || "").trim().toLowerCase();
    if (valid.has(rawCat)) return rawCat;
    const t = String(type || "").trim().toLowerCase();
    if (["wave", "arc", "orbit", "pendulum", "path"].includes(t)) return "motion";
    if (["float", "pulse", "spin", "bounce"].includes(t)) return "emphasis";
    if (t.startsWith("exit-") || t === "fade-out" || t === "zoom-out") return "exit";
    return "entrance";
  };

  const normalizeElementAnimation = (raw, fallbackOrder = 1) => {
    const isObj = raw && typeof raw === "object";
    const type = getAnimationType(raw);
    const category = inferAnimationCategory(type, isObj ? raw.category : "");
    const triggerRaw = String(isObj && raw.trigger ? raw.trigger : "on-enter").trim();
    const validTriggers = new Set(["on-enter", "with-previous", "after-previous", "on-click"]);
    const trigger = validTriggers.has(triggerRaw) ? triggerRaw : "on-enter";
    const defaultDuration = category === "motion" ? 1200 : 500;
    const durationRaw = isObj ? Number(raw.durationMs) : NaN;
    const durationMs = Number.isFinite(durationRaw) && durationRaw >= 0
      ? Math.round(durationRaw)
      : defaultDuration;
    const delayRaw = isObj ? Number(raw.delayMs) : NaN;
    const delayMs = Number.isFinite(delayRaw) && delayRaw >= 0
      ? Math.round(delayRaw)
      : 0;
    const defaultEasing =
      type === "float" || type === "pulse" || type === "wave" || type === "pendulum"
        ? "ease-in-out"
        : type === "spin" || type === "orbit"
          ? "linear"
          : type === "pop" || type === "bounce"
            ? "spring"
            : "ease-out";
    const easing = String((isObj && raw.easing) || defaultEasing).trim() || defaultEasing;
    const loop = isObj && typeof raw.loop === "boolean"
      ? raw.loop
      : (type === "float" || type === "pulse" || type === "orbit" || type === "pendulum");
    const autoReverse = isObj && typeof raw.autoReverse === "boolean"
      ? raw.autoReverse
      : (type === "pendulum" || type === "float");
    const amplitudeRaw = isObj ? Number(raw.amplitude) : NaN;
    const amplitude = Number.isFinite(amplitudeRaw) && amplitudeRaw > 0
      ? clampNumber(Math.round(amplitudeRaw), 1, 600)
      : 40;
    const cyclesRaw = isObj ? Number(raw.cycles) : NaN;
    const cycles = Number.isFinite(cyclesRaw) && cyclesRaw > 0
      ? clampNumber(Number(cyclesRaw), 0.25, 20)
      : 2;
    const defaultPath = "M 0 0 C 0.25 -0.2 0.75 0.2 1 0";
    const path = String((isObj && raw.path) || (type === "path" ? defaultPath : "")).trim();
    const orderRaw = isObj ? Number(raw.order) : NaN;
    const order = Number.isFinite(orderRaw) && orderRaw >= 0
      ? Math.max(0, Math.round(orderRaw))
      : Math.max(1, Math.round(Number(fallbackOrder) || 1));
    const id = String((isObj && raw.id) || `anim_${Math.random().toString(36).slice(2, 8)}`);
    return {
      ...(isObj ? raw : {}),
      id,
      type,
      category,
      trigger,
      order,
      durationMs,
      delayMs,
      delayMode: isObj && ["relative", "timeline", "group"].includes(raw.delayMode) ? raw.delayMode : "",
      easing,
      loop,
      autoReverse,
      amplitude,
      cycles,
      path
    };
  };

  const normalizeElementAnimationsList = (animationsInput, legacyAnimationInput = null, fallbackOrder = 1) => {
    const rawList = Array.isArray(animationsInput) ? animationsInput : [];
    const normalized = rawList
      .map((item, idx) => normalizeElementAnimation(item, (Number(fallbackOrder) || 1) + idx))
      .filter((item) => item && item.type && item.type !== "none");
    if (normalized.length) {
      normalized.sort((a, b) => (a.order || 0) - (b.order || 0));
      return normalized;
    }
    const legacyType = getAnimationType(legacyAnimationInput);
    if (legacyType && legacyType !== "none") {
      return [normalizeElementAnimation(legacyAnimationInput, fallbackOrder)];
    }
    return [];
  };

  const syncElementAnimations = (element, fallbackOrder = 1) => {
    if (!element || typeof element !== "object") return [];
    const list = normalizeElementAnimationsList(element.animations, element.animation, fallbackOrder);
    element.animations = list;
    if (list[0]) {
      element.animation = { ...list[0] };
    } else if (element.animation?.type !== "none" || !element.animation.id) {
      element.animation = normalizeElementAnimation("none", fallbackOrder);
    }
    return list;
  };

  const getTransitionType = (transition) => {
    if (!transition) return "none";
    if (typeof transition === "string") return transition.trim() || "none";
    return String(transition.type || "none").trim() || "none";
  };

  const normalizeSlideTransition = (raw) => {
    const isObj = raw && typeof raw === "object";
    const type = getTransitionType(raw);
    const durationRaw = isObj ? Number(raw.durationMs) : NaN;
    const durationMs = Number.isFinite(durationRaw) && durationRaw > 0
      ? clampNumber(Math.round(durationRaw), 50, 5000)
      : 350;
    return {
      ...(isObj ? raw : {}),
      type,
      durationMs
    };
  };

  const createSourceSlide = () => ({
    name: "",
    background: null,
    transition: { type: "none", durationMs: 350 },
    timing: null,
    objects: [],
    plainText: ""
  });

  const createSlide = (sourceSlide = null) => ({
    id: createId(),
    transition: normalizeSlideTransition(safe(sourceSlide).transition),
    background: safe(sourceSlide).background ? clonePlain(sourceSlide.background) : null,
    elements: [],
    sourceSlide
  });

  const createTextElement = () => ({
    id: createId(),
    type: "text",
    z: null,
    x: 0.1,
    y: 0.2,
    w: 0.8,
    h: 0.25,
    text: "Novo texto",
    font: "Inter",
    size: 36,
    color: "#ffffff",
    align: "center",
    bold: false,
    italic: false,
    underline: false,
    uppercase: false,
    animation: normalizeElementAnimation("none", 0),
    rotation: 0,
    wrap: "square",
    valign: "flex-start",
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    lineSpacing: null,
    paragraphSpacing: null,
    textRole: "",
    richText: false,
    richTextBlocks: null
  });

  const applyTimerText = (element) => {
    if (!safe(element).timer) return;
    if (element.timer.mode === "clock") {
      element.text = "00:00";
      return;
    }
    const total = Math.max(0, Number(element.timer.seconds || 0));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    element.text = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  };

  const createTimerElement = () => {
    const element = createTextElement();
    element.text = "00:00";
    element.size = 48;
    element.align = "center";
    element.timer = { mode: "clock", seconds: 300 };
    applyTimerText(element);
    return element;
  };

  const getNextZ = (slide) => {
    if (!slide || !Array.isArray(slide.elements) || !slide.elements.length) return 0;
    return (
      slide.elements.reduce((max, el) => {
        const parsedZ = Number(safe(el).z);
        const z = Number.isFinite(parsedZ) ? parsedZ : 0;
        return z > max ? z : max;
      }, 0) + 1
    );
  };

  const attachElementToSlide = (element, slide) => {
    if (!slide || !element) return;
    const nextZ = Number.isFinite(element.z) ? element.z : getNextZ(slide);
    element.z = nextZ;
    element.__userModifiedStyle = true;
    element.__userModifiedBounds = true;
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
    }
    const size = getSlideSize(state.sourceSong, slide.sourceSlide || slide);
    if (slide.sourceSlide && safe(size).cx && safe(size).cy) {
      const source = createSourceObjectFromElement(element, size, nextZ);
      element.source = source;
      slide.sourceSlide.objects = slide.sourceSlide.objects || [];
      slide.sourceSlide.objects.push(source);
    }
    slide.elements.push(element);
    markSlideHistoryDirty(slide);
    markThumbnailDirty(slide);
    if (slide === getActiveSlide()) selectElement(element.id);
    else renderSlides();
  };

  const createImageElement = (src) => ({
    id: createId(),
    type: "image",
    z: null,
    x: 0.1,
    y: 0.1,
    w: 0.5,
    h: 0.5,
    src,
    image: src,
    animation: normalizeElementAnimation("none", 0),
    rotation: 0,
    flipH: false,
    flipV: false
  });

  const createShapeElement = (data) => ({
    id: createId(),
    type: "shape",
    z: null,
    x: 0.1,
    y: 0.1,
    w: 0.4,
    h: 0.2,
    shape: safe(data).shape || "",
    color: safe(data).color || "transparent",
    stroke: safe(data).stroke || "",
    strokeWidth: safe(data).strokeWidth || 0,
    animation: normalizeElementAnimation(safe(data).animation || "none", 0),
    rotation: safe(data).rotation || 0,
    flipH: Boolean(safe(data).flipH),
    flipV: Boolean(safe(data).flipV)
  });

  const buildThemeSlides = (themeMeta, section) => {
    const colors = safe(themeMeta).previewColors || {};
    const bgColor = colors.bgMid || colors.bgStart || "#1e3a5f";
    const bandColor = colors.bandStart || "#7f0d0d";
    const bandText = colors.bandText || "#f8fafc";
    const bodyText = colors.text || "#f8fafc";
    const makeSlide = (role, titleText, body, bodyRole = "lyrics") => {
      const sourceSlide = createSourceSlide();
      sourceSlide.themeRole = role;
      const slide = createSlide(sourceSlide);
      slide.themeRole = role;
      const bg = createShapeElement({ shape: "rect", color: bgColor });
      bg.x = 0;
      bg.y = 0;
      bg.w = 1;
      bg.h = 1;
      bg.z = 0;
      bg.themeRole = "bg";

      const band = createShapeElement({ shape: "rect", color: bandColor });
      band.x = 0.05;
      band.y = 0.08;
      band.w = 0.9;
      band.h = 0.12;
      band.z = 1;
      band.themeRole = "band";

      const title = createTextElement();
      title.text = titleText;
      title.x = 0.08;
      title.y = 0.085;
      title.w = 0.84;
      title.h = 0.1;
      title.size = 44;
      title.color = bandText;
      title.align = "center";
      title.bold = true;
      title.z = 2;
      title.themeRole = "bandText";
      title.textRole = "title";

      const bodyEl = createTextElement();
      bodyEl.text = body;
      bodyEl.x = 0.1;
      bodyEl.y = 0.25;
      bodyEl.w = 0.8;
      bodyEl.h = 0.6;
      bodyEl.size = 36;
      bodyEl.color = bodyText;
      bodyEl.align = section === "louvor" ? "left" : "center";
      bodyEl.italic = section !== "louvor";
      bodyEl.z = 2;
      bodyEl.themeRole = "text";
      bodyEl.textRole = bodyRole;

      slide.elements.push(bg, band, title, bodyEl);
      const themeSlideSize = { cx: 1280, cy: 720 };
      sourceSlide.objects = slide.elements.map((el, idx) => {
        const srcObj = createSourceObjectFromElement(
          el,
          themeSlideSize,
          Number.isFinite(el.z) ? el.z : idx
        );
        el.source = srcObj;
        return srcObj;
      });
      sourceSlide.plainText = buildPlainText(sourceSlide);
      return slide;
    };

    if (section === "biblia") {
      return [
        makeSlide(
          "biblia",
          safe(themeMeta).preview || "SALMO 121:1",
          "“Elevo os meus olhos para os montes; de onde me vem o socorro?”",
          "verse"
        )
      ];
    }

    return [
      makeSlide("louvor-title", "LOUVOR", "Título / Capa", "caption"),
      makeSlide("louvor-lyrics", "LETRA", "Digite a letra do louvor aqui.", "lyrics"),
      makeSlide("louvor-final", "FIM", "Encerramento / verso final.", "final")
    ];
  };

  const pickThemeBackgroundImage = (slides, slideSize) => {
    if (!Array.isArray(slides) || !slides.length) return "";
    const size = slideSize || { cx: 1280, cy: 720 };
    let best = null;
    slides.forEach((slide) => {
      (slide.objects || []).forEach((obj) => {
        if (!obj || obj.type !== "image") return;
        const metaRole = String(obj?.meta?.themeRole || "").toLowerCase();
        const bounds = obj.bounds || {};
        const covers =
          bounds.cx >= size.cx * 0.8 &&
          bounds.cy >= size.cy * 0.8 &&
          bounds.x <= size.cx * 0.05 &&
          bounds.y <= size.cy * 0.05;
        if (!(metaRole === "bg" || covers)) return;
        const z = Number.isFinite(obj.z) ? obj.z : 0;
        if (!best || z < best.z) {
          best = { image: obj.image || "", z };
        }
      });
    });
    return best?.image || "";
  };

  const mapThemeRoleToTextRole = (role) => {
    const value = String(role || "").toLowerCase();
    if (!value) return "";
    if (value.includes("bandtext") || value.includes("title")) return "title";
    if (value.includes("verse") || value.includes("biblia")) return "verse";
    if (value.includes("final")) return "final";
    if (value.includes("caption")) return "caption";
    if (value.includes("lyrics") || value.includes("text")) return "lyrics";
    return "";
  };

  const mapTextRoleToThemeRole = (role) => {
    const value = String(role || "").toLowerCase();
    if (value === "title") return "bandText";
    if (value === "lyrics") return "text";
    if (value === "final") return "text";
    if (value === "verse") return "text";
    if (value === "caption") return "";
    return "";
  };

  const buildColorFill = (hex) => {
    if (!hex || hex === "transparent") return null;
    return {
      type: "solid",
      color: hex,
      alpha: 1.0,
      scheme: null
    };
  };

  const buildTextParagraphs = (element) => {
    const raw = String(safe(element).text || "");
    const lines = raw.split(/\r?\n/);
    const sizePt = Math.max(1, (safe(element).size || 1) / PT_TO_PX);
    const align =
      safe(element).align === "left" ? "l" : safe(element).align === "right" ? "r" : "ctr";
    const baseStyle = {
      sizePt,
      font: safe(element).font || "Inter",
      bold: Boolean(safe(element).bold),
      italic: Boolean(safe(element).italic),
      underline: Boolean(safe(element).underline)
    };
    if (safe(element).color) {
      baseStyle.color = buildColorFill(element.color);
    }
    const lineSpacing = safe(element).lineSpacing || null;
    const paragraphSpacing = safe(element).paragraphSpacing || null;
    const safeLines = lines.length ? lines : [""];
    return safeLines.map((line) => ({
      text: line,
      align,
      runs: [
        {
          text: line,
          style: { ...baseStyle }
        }
      ],
      lineSpacing,
      spaceAfter: paragraphSpacing
    }));
  };

    const buildRichParagraphs = (element) => {
    const blocks = Array.isArray(safe(element).richTextBlocks) ? element.richTextBlocks : [];
    const alignFallback = mapAlignToPpt(safe(element).align);
    const paragraphs = blocks.map((block) => {
      const runs = Array.isArray(block.runs) ? block.runs : [];
      const paraStyle = block && block.style ? block.style : {};
      const normalizedRuns = runs.map((run) => {
        if (run.type === "break") {
          return { type: "break" };
        }

        // âœ… Herda estilo do parÃ¡grafo quando o run nÃ£o traz tudo
        const merged = { ...paraStyle, ...(run.style || {}) };

        const sizePt =
          typeof merged.sizePt === "number" ? merged.sizePt : (safe(element).size || 28) / PT_TO_PX;

        const nextStyle = {
          ...merged,
          sizePt,
          font: merged.font || safe(element).font || "Inter"
        };

        return {
          text: run.text || "",
          style: nextStyle
        };
      });

      return {
        text: normalizedRuns.length
          ? normalizedRuns.map((run) => run.type === "break" ? "\n" : run.text).join("")
          : block.text || "",
        align: block.align || alignFallback,
        runs: normalizedRuns,
        style: block.style || {},
        lineSpacing: block.lineSpacing || null,
        spaceBefore: block.spaceBefore || null,
        spaceAfter: block.spaceAfter || null
      };
    });
    return paragraphs;
  };

  const getEditedShapeStyle = (element, sizeIsEmu) => {
    const source = safe(element.source);
    const stroke = element.stroke || (element.shape === "line" ? element.color : "");
    const sourceStroke = extractValidColor(source.line?.fill, "");
    const rawWidth = Number(source.line?.width) || 0;
    const previousWidth = Math.max(1, sizeIsEmu || rawWidth > 100 ? rawWidth / EMU_PER_PT : Math.round(rawWidth));
    const sameColor = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
    const width = Math.max(1, Number(element.strokeWidth) || 2);
    const sameStroke = sameColor(stroke, sourceStroke) && width === previousWidth;
    return {
      fill: element.shape === "line"
        ? null
        : sameColor(element.color, extractValidColor(source.fill)) ? source.fill || null : buildColorFill(element.color),
      line: sameStroke && source.line
        ? source.line
        : stroke && stroke !== "transparent"
          ? { width: sizeIsEmu ? Math.round(width * EMU_PER_PT) : width, fill: buildColorFill(stroke) }
          : null
    };
  };

  const createSourceObjectFromElement = (element, slideSize, zIndex = 0) => {
    const resolvedZ = Number.isFinite(zIndex)
      ? zIndex
      : Number.isFinite(safe(element).z)
        ? element.z
        : 0;
    // Garante que o ID do objeto de projeção [data-object-id] seja idêntico ao ID do elemento no editor
    const existingId = safe(element).id || safe(safe(element).source).id;
    const resolvedId = String(existingId || createId());
    if (element && typeof element === "object") {
      element.id = resolvedId;
      if (element.source && typeof element.source === "object") {
        element.source.id = resolvedId;
      }
    }
    const resolvedAnimations = syncElementAnimations(element, resolvedZ + 1);
    const resolvedAnimation = element.animation || normalizeElementAnimation("none", resolvedZ + 1);
    const source = element.source?.type === element.type ? element.source : {};
    const bounds = {
      ...source.bounds,
      x: Math.round((element.x || 0) * slideSize.cx),
      y: Math.round((element.y || 0) * slideSize.cy),
      cx: Math.round((element.w || 0) * slideSize.cx),
      cy: Math.round((element.h || 0) * slideSize.cy),
      rot: element.rotation || 0
    };

    const meta = { ...source.meta };
    if (safe(element).themeRole) meta.themeRole = element.themeRole;
    if (safe(element).textRole) meta.textRole = element.textRole;
    if (element.repeatRange) meta.repeatRange = { ...element.repeatRange };
    if (safe(element).timer) meta.timer = { ...element.timer };
    if (safe(element).uppercase) meta.uppercase = true;
    if (
      safe(element).__userModifiedStyle ||
      safe(element).__userModifiedBounds ||
      safe(safe(safe(element).source).meta).userEdited
    ) {
      meta.userEdited = true;
    }

    const sizeIsEmu =
      safe(slideSize).unit === "emu" ||
      Number(safe(slideSize).cx) > 10000 ||
      Number(safe(slideSize).cy) > 10000;
    if (element.type === "image") {
      return {
        ...source,
        id: resolvedId,
        name: source.name || "Imagem",
        type: "image",
        image: element.image || element.src || "",
        crop: source.crop || null,
        opacity: source.opacity ?? 1,
        bounds: {
          ...bounds,
          flipH: Boolean(element.flipH),
          flipV: Boolean(element.flipV)
        },
        animation: resolvedAnimation,
        animations: resolvedAnimations.map((a) => ({ ...a })),
        meta: Object.keys(meta).length ? meta : null,
        z: resolvedZ
      };
    }

    if (element.type === "shape") {
      const shapeName = element.shape || "rect";
      const sourceShape = safe(safe(element).source).shape;
      const resolvedShape =
        sourceShape && (sourceShape.path || sourceShape.name === shapeName)
          ? { ...sourceShape, type: sourceShape.type || (sourceShape.path ? "custom" : "prst"), name: shapeName }
          : { type: "prst", name: shapeName };
      const shapeBounds = {
        ...bounds,
        flipH: Boolean(element.flipH),
        flipV: Boolean(element.flipV)
      };
      return {
        ...source,
        id: resolvedId,
        name: source.name || (shapeName === "line" ? "Linha" : "Forma"),
        type: "shape",
        bounds: shapeBounds,
        ...getEditedShapeStyle(element, sizeIsEmu),
        shape: resolvedShape,
        animation: resolvedAnimation,
        animations: resolvedAnimations.map((a) => ({ ...a })),
        meta: Object.keys(meta).length ? meta : null,
        z: resolvedZ
      };
    }

    const paragraphs = element.richText ? buildRichParagraphs(element) : buildTextParagraphs(element);
    const padding = element.padding || {};
    const text = paragraphs.map((para) => para.text).join("\n");
    const isRepeat = element.textRole === "marker";
    const preservedTextShape =
      safe(safe(element).source).shape && safe(element.source.shape).name
        ? clonePlain(element.source.shape)
        : { type: "prst", name: "rect" };
    const out = {
      ...source,
      id: resolvedId,
      name: source.name || "Texto",
      type: "text",
      bounds,
      fill: source.fill || null,
      line: source.line || null,
      shape: preservedTextShape,
      textBox: {
        ...source.textBox,
        lIns: Math.round(((padding.left || 0) / 100) * bounds.cx),
        tIns: Math.round(((padding.top || 0) / 100) * bounds.cy),
        rIns: Math.round(((padding.right || 0) / 100) * bounds.cx),
        bIns: Math.round(((padding.bottom || 0) / 100) * bounds.cy),
        anchor: mapValignToAnchor(element.valign),
        wrap: element.wrap || "square",
        autoFit: source.textBox ? source.textBox.autoFit : "shape"
      },
      text: {
        ...source.text,
        text,
        paragraphs
      },
      ...(isRepeat ? { role: "repeat", repeat: getRenderer()?.helpers?.detectRepeatMarker(text) || text.trim() } : {}),
      meta: Object.keys(meta).length ? meta : null,
      animation: resolvedAnimation,
      animations: resolvedAnimations.map((a) => ({ ...a })),
      z: resolvedZ
    };
    if (!isRepeat) {
      if (out.role === "repeat") delete out.role;
      delete out.repeat;
    }
    return out;
  };

  const syncElementToSource = (element, slide) => {
    if (!element || !safe(slide).sourceSlide || !element.source) return;
    const source = element.source;
    if (element.id) {
      source.id = String(element.id);
    }
    const size = getSlideSize(state.sourceSong, slide.sourceSlide);
    if (safe(size).cx && safe(size).cy) {
      source.bounds = source.bounds || {};
      source.bounds.x = Math.round((element.x || 0) * size.cx);
      source.bounds.y = Math.round((element.y || 0) * size.cy);
      source.bounds.cx = Math.round((element.w || 0) * size.cx);
      source.bounds.cy = Math.round((element.h || 0) * size.cy);
      source.bounds.rot = element.rotation || 0;
      if (element.type === "image" || element.type === "shape") {
        source.bounds.flipH = Boolean(element.flipH);
        source.bounds.flipV = Boolean(element.flipV);
      }
    }
    if (Number.isFinite(element.z)) {
      source.z = element.z;
    }
    const syncedAnims = syncElementAnimations(
      element,
      (Number.isFinite(element.z) ? element.z : 0) + 1
    );
    source.animation = element.animation;
    source.animations = syncedAnims.map((a) => ({ ...a }));

    if (element.type === "text") {
      if (!source.textBox) {
        source.textBox = {
          lIns: 0,
          tIns: 0,
          rIns: 0,
          bIns: 0,
          anchor: null,
          wrap: "square",
          autoFit: "shape"
        };
      }
      if (!source.shape) {
        source.shape = { type: "prst", name: "rect" };
      }
      if (safe(size).cx && safe(size).cy) {
        const padding = safe(element).padding || {};
        source.textBox.lIns = Math.round(((padding.left || 0) / 100) * (source.bounds?.cx || 0));
        source.textBox.tIns = Math.round(((padding.top || 0) / 100) * (source.bounds?.cy || 0));
        source.textBox.rIns = Math.round(((padding.right || 0) / 100) * (source.bounds?.cx || 0));
        source.textBox.bIns = Math.round(((padding.bottom || 0) / 100) * (source.bounds?.cy || 0));
      }
      source.textBox.anchor = mapValignToAnchor(element.valign);
      source.textBox.wrap = element.wrap || source.textBox.wrap || "square";
      if (element.richText) {
        const paragraphs = buildRichParagraphs(element);
        source.text = source.text || {};
        source.text.text = buildPlainTextFromBlocks(element.richTextBlocks || []);
        source.text.paragraphs = paragraphs;
      } else {
        const paragraphs = buildTextParagraphs(element);
        source.text = source.text || {};
        source.text.text = paragraphs.map((para) => para.text).join("\n");
        source.text.paragraphs = paragraphs;
      }
      if (element.textRole === "marker") {
        source.role = "repeat";
        source.repeat = getRenderer()?.helpers?.detectRepeatMarker(source.text.text) || source.text.text.trim();
      } else {
        if (source.role === "repeat") delete source.role;
        delete source.repeat;
      }
    }

    if (element.type === "shape") {
      const sizeIsEmu =
        safe(size).unit === "emu" ||
        Number(safe(size).cx) > 10000 ||
        Number(safe(size).cy) > 10000;
      Object.assign(source, getEditedShapeStyle(element, sizeIsEmu));
      if (element.shape && !safe(source.shape).path && safe(source.shape).name !== element.shape) {
        source.shape = { type: safe(source.shape).type || "prst", name: element.shape };
      }
    }

    if (element.__userModifiedStyle || element.__userModifiedBounds) {
      source.meta = source.meta && typeof source.meta === "object" ? source.meta : {};
      source.meta.userEdited = true;
    }

    if (element.type === "image" && (element.image || element.src)) {
      source.image = element.image || element.src;
    }
    markSlideHistoryDirty(slide);
    markThumbnailDirty(slide);
  };

  const syncElementToSourceIfAllowed = (element, slide, force = false) => {
    if (!force && state.deferSourceSync) return;
    syncElementToSource(element, slide);
  };

  const buildSourceSlideFromElements = (editorSlide, baseSlide, slideSize) => {
    const base =
      baseSlide && Object.keys(baseSlide).length
        ? clonePlain(baseSlide)
        : createSourceSlide();
    if (safe(editorSlide).background !== undefined && safe(editorSlide).background !== null) {
      base.background = clonePlain(editorSlide.background);
    }
    if (safe(editorSlide).themeRole) {
      base.themeRole = editorSlide.themeRole;
    }
    if (safe(editorSlide).transition) {
      base.transition = normalizeSlideTransition(editorSlide.transition);
    } else if (base.transition) {
      base.transition = normalizeSlideTransition(base.transition);
    }
    const size = slideSize || getSlideSize(state.sourceSong, base);
    const items = Array.isArray(safe(editorSlide).elements) ? editorSlide.elements : [];
    const withOrder = items.map((el, index) => {
      const parsedZ = Number(safe(el).z);
      const parsedSourceZ = Number(safe(safe(el).source).z);
      return {
        el,
        z: Number.isFinite(parsedZ)
          ? parsedZ
          : Number.isFinite(parsedSourceZ)
            ? parsedSourceZ
            : index
      };
    });
    withOrder.sort((a, b) => a.z - b.z);
    base.objects = withOrder.map((item) =>
      createSourceObjectFromElement(item.el, size, item.z)
    );
    base.plainText = buildPlainText(base);
    if (safe(editorSlide).signGloss !== undefined) {
      base.signGloss =
        typeof editorSlide.signGloss === "object" && editorSlide.signGloss !== null
          ? clonePlain(editorSlide.signGloss)
          : String(editorSlide.signGloss || "");
    }
    return base;
  };

  // Sincroniza IDs, bounds e elementos extras do slide do editor com o themeMeta usado pelo template "levita"
  // Clona apenas o slide-alvo e seus objetos modificados (sem deep-clone de todo o themeMeta).
  const buildSyncedEditorThemeMeta = (editorSlide, slideIndex, totalSlides) => {
    const rawMeta = state.themeMeta;
    if (!rawMeta || !Array.isArray(rawMeta.louvorSlides) || !rawMeta.louvorSlides.length) {
      return rawMeta || null;
    }
    const slides = rawMeta.louvorSlides;
    const targetRole =
      slideIndex === 0
        ? "louvor-title"
        : totalSlides && slideIndex === totalSlides - 1
          ? "louvor-final"
          : "louvor-lyrics";
    let targetIdx = slides.findIndex((s) => String(safe(s).themeRole || "").toLowerCase() === targetRole);
    if (targetIdx < 0) targetIdx = 0;
    const rawTargetSlide = slides[targetIdx];
    if (!rawTargetSlide || !Array.isArray(rawTargetSlide.objects)) {
      return rawMeta;
    }
    const targetSlide = {
      ...rawTargetSlide,
      objects: rawTargetSlide.objects.slice()
    };
    const nextSlides = slides.slice();
    nextSlides[targetIdx] = targetSlide;
    const clonedMeta = { ...rawMeta, louvorSlides: nextSlides };

    const themeSize = normalizeSlideSize(clonedMeta.slideSize || targetSlide.slideSize || { cx: 1280, cy: 720 });
    const elements = Array.isArray(safe(editorSlide).elements) ? editorSlide.elements : [];
    const textElements = elements.filter((el) => el && el.type === "text");
    const titleEl =
      textElements.find((el) => {
        const r = String(el.textRole || el.themeRole || "").toLowerCase();
        return r.includes("title") || r.includes("band");
      }) || null;
    const lyricsEl =
      textElements.find((el) => {
        if (titleEl && el.id === titleEl.id) return false;
        const r = String(el.textRole || el.themeRole || "").toLowerCase();
        return !r || r.includes("lyrics") || r.includes("text") || r.includes("final");
      }) ||
      textElements.find((el) => !titleEl || el.id !== titleEl.id) ||
      null;

    const matchedElementIds = new Set();
    targetSlide.objects = targetSlide.objects.map((rawObj) => {
      if (!rawObj || rawObj.type !== "text") return rawObj;
      const role = String(safe(rawObj.meta).textRole || safe(rawObj.meta).themeRole || "").toLowerCase();
      const isTitleObj = role.includes("title") || role.includes("bandtext");
      const isLyricsObj = role.includes("lyrics") || role.includes("text") || role.includes("final");
      const matchedEl = isTitleObj ? titleEl : isLyricsObj ? lyricsEl : null;
      if (!matchedEl) return rawObj;

      matchedElementIds.add(matchedEl.id);
      const obj = { ...rawObj };
      obj.id = String(matchedEl.id);
      const syncedAnims = syncElementAnimations(matchedEl, (obj.z || 0) + 1);
      obj.animation = matchedEl.animation;
      obj.animations = syncedAnims.map((a) => ({ ...a }));

      const sourceMeta = safe(safe(matchedEl.source).meta);
      const userEditedStyle = Boolean(matchedEl.__userModifiedStyle || sourceMeta.userEdited);
      const userEditedBounds = Boolean(matchedEl.__userModifiedBounds || sourceMeta.userEdited);

      if (userEditedStyle || userEditedBounds) {
        obj.meta = obj.meta && typeof obj.meta === "object" ? { ...obj.meta } : {};
        obj.meta.userEdited = true;
      }

      if (userEditedBounds && themeSize.cx && themeSize.cy) {
        obj.bounds = {
          ...(obj.bounds || {}),
          x: Math.round((matchedEl.x || 0) * themeSize.cx),
          y: Math.round((matchedEl.y || 0) * themeSize.cy),
          cx: Math.round((matchedEl.w || 0) * themeSize.cx),
          cy: Math.round((matchedEl.h || 0) * themeSize.cy),
          rot: matchedEl.rotation || 0
        };
      }
      if (userEditedStyle) {
        obj.text = obj.text && typeof obj.text === "object" ? { ...obj.text } : {};
        obj.text.paragraphs = matchedEl.richText
          ? buildRichParagraphs(matchedEl)
          : buildTextParagraphs(matchedEl);
        obj.text.text = matchedEl.richText
          ? buildPlainTextFromBlocks(matchedEl.richTextBlocks || [])
          : String(matchedEl.text || "");
        obj.textBox = obj.textBox && typeof obj.textBox === "object"
          ? { ...obj.textBox }
          : {
              lIns: 0,
              tIns: 0,
              rIns: 0,
              bIns: 0,
              anchor: "ctr",
              wrap: "square",
              autoFit: "shape"
            };
        obj.textBox.anchor = matchedEl.valign ? mapValignToAnchor(matchedEl.valign) : "ctr";
        obj.textBox.wrap = matchedEl.wrap || obj.textBox.wrap || "square";
        if (typeof matchedEl.uppercase === "boolean") {
          obj.meta = obj.meta && typeof obj.meta === "object" ? { ...obj.meta } : {};
          obj.meta.uppercase = matchedEl.uppercase;
        }
      } else if (!isTitleObj && obj.textBox) {
        obj.textBox = {
          ...obj.textBox,
          anchor: matchedEl.valign ? mapValignToAnchor(matchedEl.valign) : "ctr",
          wrap: matchedEl.wrap || obj.textBox.wrap || "square"
        };
      }
      return obj;
    });

    // Inclui elementos extras adicionados pelo usuário (ex: chave BIS, imagens extras, textos adicionais)
    elements.forEach((el, idx) => {
      if (!el || matchedElementIds.has(el.id)) return;
      if (el.themeRole === "bg" || el.themeRole === "band") return;
      const extraObj = createSourceObjectFromElement(el, themeSize, Number.isFinite(el.z) ? el.z : 10 + idx);
      if (extraObj.type === "image") {
        extraObj.image = resolveAsset(state.assetBase, extraObj.image || el.src || "");
      }
      targetSlide.objects.push(extraObj);
    });

    if (safe(editorSlide).transition) {
      targetSlide.transition = normalizeSlideTransition(editorSlide.transition);
    }

    return clonedMeta;
  };

  const buildEditorProjectionPayload = (editorSlide, options = {}) => {
    const slide = editorSlide || getActiveSlide();
    if (!slide) return null;
    const sourceSlide = slide.sourceSlide || createSourceSlide();
    const slideSize = getSlideSize(state.sourceSong, sourceSlide || slide);
    const builtSlide = buildSourceSlideFromElements(slide, sourceSlide, slideSize);
    if (state.sourceSong?.editedInLevita) {
      builtSlide.editedInLevita = true;
    }
    const slideIndex = Math.max(
      0,
      state.slides.findIndex((item) => item.id === slide.id)
    );
    const totalSlides = Math.max(0, Number(state.slides.length || 0));
    const positionedRepeat = getRenderer()?.helpers?.hasPositionedRepeat(builtSlide);
    const hasCustomBg = Boolean(builtSlide?.background?.customBg);
    const selectedMode = (isThemeEditor || isCustom || hasCustomBg) ? "slide" :
      options.previewFinal ? "levita+" : positionedRepeat ? "slide" : getPreviewTemplateName();
    const target = String(options.target || "editor-preview");
    const isThumbnail = target === "editor-thumbnail";
    // Levita+ compõe trechos da letra. O palco editável usa as caixas completas do tema.
    const mode = (target === "editor-canvas" || isThumbnail) && selectedMode === "levita+"
      ? "levita" : selectedMode;
    const song = {
      title: String(state.sourceSong?.title || state.selectedSong?.title || ""),
      code: String(state.sourceSong?.code || state.selectedSong?.code || "")
    };
    const themeHref = getThemeHref();
    const themeMeta =
      mode === "levita"
        ? buildSyncedEditorThemeMeta(slide, slideIndex, totalSlides)
        : (state.themeMeta || null);
    const themeAssetBase = themeMeta?.assetBase || (themeHref ? themeHref.replace(/\/[^/]+$/, "") : "");
    const useThemeAssets = mode === "levita" || mode === "levita+";
    if (useThemeAssets && state.assetBase && Array.isArray(builtSlide?.objects)) {
      builtSlide.objects.forEach((obj) => {
        if (!obj || obj.type !== "image") return;
        const role = String(safe(obj.meta).themeRole || obj.themeRole || "").toLowerCase().trim();
        if (role === "bg" || role === "band") return;
        const rawSrc = obj.image || obj.src || "";
        if (rawSrc) {
          obj.image = resolveAsset(state.assetBase, rawSrc);
        }
      });
    }
    const activeTrack = isThumbnail ? null : resolveAccessibilityTrackForEditor();
    const accessibilityBase = isThumbnail ? {} : getEditorAccessibilityBaseSettings();
    const slideSyncKey = [
      String(state.selectedSong?.collectionId || ""),
      String(state.selectedSong?.file || ""),
      String(slide.id || slideIndex)
    ].join("::");
    let levitaPlusSync;
    if (mode === "levita+" && window.LevitaPlusSteps) {
      const compiler = window.LevitaPlusSteps;
      const data = getRenderer()?.helpers?.getLevitaSlideData(builtSlide);
      const steps = compiler.build(data?.text || "", {
        repeats: data?.repeats,
        songTitle: song.title,
        songCode: song.code,
        includeIntro: slideIndex === 0,
        isLastSlide: slideIndex === totalSlides - 1,
        finalStyle: compiler.getFinalStyle(state.sourceSong)
      });
      const stepIndex = options.previewFinal ? steps.length - 1 : 0;
      const step = steps[stepIndex];
      if (step) {
        levitaPlusSync = {
          phrase: step.text,
          special: step.special,
          isIntro: step.isIntro,
          isFinal: step.isFinal,
          finalWord: step.finalWord,
          stepIndex,
          stepKey: `${slideSyncKey}::${stepIndex}`
        };
      }
    }
    if (!isThumbnail && state.accessibilityPreviewSlideKey !== slideSyncKey) {
      state.accessibilityPreviewSlideKey = slideSyncKey;
      state.accessibilityPreviewStartedAtMs = Date.now();
    }
    const activeTrackMedia = activeTrack ? getEditorTrackMediaItems(activeTrack) : [];
    const activeTrackGifs =
      Array.isArray(activeTrack?.gifs) && activeTrack.gifs.length
        ? activeTrack.gifs
        : activeTrackMedia.map((item) => item.url);
    return {
      mode,
      template: mode,
      slide: builtSlide,
      slideSize,
      assetBase: useThemeAssets && themeAssetBase ? themeAssetBase : state.assetBase,
      mediaAssetBase: state.assetBase || "",
      song,
      slideIndex,
      showTitle: slideIndex === 0,
      totalSlides,
      animationIndex: options.animationIndex,
      editorAutoPlay: Boolean(options.editorAutoPlay),
      themeMeta,
      themeHref,
      levitaPlusSync,
      levitaPlus: state.sourceSong?.levitaPlus || null,
      media: state.sourceSong?.media || null,
      globalMedia: state.sourceSong?.globalMedia || null,
      accessibility:
        activeTrack && (activeTrackMedia.length > 0 || activeTrackGifs.length > 0)
          ? {
              enabled: true,
              context: "louvor",
              trackId: activeTrack.id || activeTrack.slug || activeTrack.title || "",
              trackTitle: activeTrack.title || "",
              media:
                Array.isArray(activeTrack.media) && activeTrack.media.length
                  ? activeTrack.media
                  : activeTrackMedia,
              gifs: activeTrackGifs,
              gifCount: getAccessibilityTrackCount(activeTrack),
              bpm: Number(accessibilityBase.bpm || 60),
              songBpm: normalizeSongBpm(state.sourceSong?.bpm ?? state.selectedSong?.bpm ?? 60, 60),
              maxRate: Number(accessibilityBase.maxRate || 1.8),
              advanceMode: "per-slide",
              slideIndex,
              slideCount: totalSlides,
              slideSyncKey,
              slideStartedAtMs: Number(state.accessibilityPreviewStartedAtMs || Date.now())
            }
          : { enabled: false },
      reader: {
        target,
        viewport: options.viewport || null
      }
    };
  };

  const getActiveSlide = () =>
    state.slides.find((slide) => slide.id === state.activeSlideId);

  const getSelectedElement = () => {
    const slide = getActiveSlide();
    if (!slide) return null;
    return slide.elements.find((element) => element.id === state.selectedElementId) || null;
  };

  const renderSlideThumbnail = (thumbnail, slide) => {
    const payload = buildEditorProjectionPayload(slide, { target: "editor-thumbnail" });
    if (!payload) return;
    getRenderer()?.renderProjection(payload, {
      container: thumbnail,
      preview: true,
      staticPreview: true,
      disableAccessibilityOverlay: true,
      skipGlobalThemeLink: true
    });
    const imgs = thumbnail.querySelectorAll("img");
    for (let i = 0; i < imgs.length; i += 1) {
      imgs[i].loading = "lazy";
      imgs[i].decoding = "async";
    }
    dirtyThumbnailSlideIds.delete(String(slide.id || ""));
  };

  const isReservedCompactTitle = (slide) =>
    isCompactSong() && getRenderer()?.helpers?.isLevitaTitleCard(slide?.sourceSlide);

  const renderSlides = () => {
    const list = getDom("slideList", "#editor-slide-list");
    if (!list) return;
    const songKey = String(
      state.selectedSong?.key ||
      state.selectedSong?.file ||
      state.selectedSong?.themeId ||
      state.sourceSong?.title ||
      ""
    );
    const slideIdsSig = (state.slides || []).map((slide) => String(slide?.id || "")).join("|");
    const nextSignature = `${songKey}::${state.slides.length}::${slideIdsSig}`;
    if (
      lastSlidesStripSignature &&
      lastSlidesStripSignature === nextSignature &&
      list.children.length === state.slides.length &&
      state.slides.length > 0
    ) {
      const activeId = String(state.activeSlideId || "");
      if (lastActiveThumbSlideId !== activeId) {
        if (lastActiveThumbSlideId) {
          const prevBtn = list.querySelector(`[data-slide-id="${escapeCssId(lastActiveThumbSlideId)}"]`);
          prevBtn?.classList.remove("editor-slide-thumb--active");
        }
        if (activeId) {
          const nextBtn = list.querySelector(`[data-slide-id="${escapeCssId(activeId)}"]`);
          nextBtn?.classList.add("editor-slide-thumb--active");
        }
        lastActiveThumbSlideId = activeId;
      }
      if (dirtyThumbnailSlideIds.size > 0) {
        if (activeThumbRefreshTimer) clearTimeout(activeThumbRefreshTimer);
        activeThumbRefreshTimer = setTimeout(() => {
          activeThumbRefreshTimer = null;
          if (!list.isConnected || !dirtyThumbnailSlideIds.size) return;
          const pendingIds = Array.from(dirtyThumbnailSlideIds);
          dirtyThumbnailSlideIds.clear();
          for (let i = 0; i < pendingIds.length; i += 1) {
            const slideId = pendingIds[i];
            const slide = state.slides.find((item) => String(item?.id || "") === slideId);
            if (!slide) continue;
            const thumb = list.querySelector(
              `[data-slide-id="${escapeCssId(slideId)}"] .editor-slide-thumb__preview`
            );
            if (thumb && thumb.isConnected && thumb.firstElementChild) {
              renderSlideThumbnail(thumb, slide);
            }
          }
        }, THUMB_REFRESH_DEBOUNCE_MS);
      }
      return;
    }
    if (activeThumbRefreshTimer) {
      clearTimeout(activeThumbRefreshTimer);
      activeThumbRefreshTimer = null;
    }
    dirtyThumbnailSlideIds.clear();
    const scrollLeft = list.scrollLeft;
    thumbnailObserver?.disconnect();
    thumbnailObserver = typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries, observer) => {
          for (const entry of entries) {
            if (!entry.isIntersecting || !entry.target.isConnected) continue;
            observer.unobserve(entry.target);
            const slide = state.slides[Number(entry.target.parentElement?.dataset?.slideIndex)];
            if (slide) renderSlideThumbnail(entry.target, slide);
          }
        }, { root: list, rootMargin: "200px" })
      : null;
    list.innerHTML = "";
    const fragment = document.createDocumentFragment();
    const immediateThumbnails = [];
    const deferredThumbnails = [];
    const canDragDefault = !isLevitaStyleLockedSong();
    state.slides.forEach((slide, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.draggable = false;
      const canDrag = canDragDefault && !isReservedCompactTitle(slide);
      button.dataset.canDrag = canDrag ? "true" : "false";
      button.className = "editor-slide-thumb";
      if (slide.id === state.activeSlideId) {
        button.classList.add("editor-slide-thumb--active");
      }
      button.dataset.slideId = slide.id;
      button.dataset.slideIndex = String(index);
      const thumbnail = document.createElement("span");
      thumbnail.className = "editor-slide-thumb__preview";
      thumbnail.setAttribute("aria-hidden", "true");
      thumbnail.style.contain = "layout style paint";
      const size = getSlideSize(state.sourceSong, slide.sourceSlide || slide);
      thumbnail.style.aspectRatio = `${size.cx} / ${size.cy}`;
      const label = document.createElement("span");
      label.className = "editor-slide-thumb__title";
      label.textContent = `Slide ${index + 1}`;
      if (canDrag) {
        const grip = document.createElement("i");
        grip.className = "editor-slide-grip ph-bold ph-dots-six-vertical";
        grip.setAttribute("aria-hidden", "true");
        label.prepend(grip);
        label.title = "Arraste para reordenar";
        button.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
      }
      button.append(thumbnail, label);
      fragment.appendChild(button);
      if (index < 8 || slide.id === state.activeSlideId || !thumbnailObserver) {
        immediateThumbnails.push({ thumbnail, slide });
      } else {
        deferredThumbnails.push(thumbnail);
      }
    });
    list.appendChild(fragment);
    for (let i = 0; i < immediateThumbnails.length; i += 1) {
      renderSlideThumbnail(immediateThumbnails[i].thumbnail, immediateThumbnails[i].slide);
    }
    if (thumbnailObserver) {
      for (let i = 0; i < deferredThumbnails.length; i += 1) {
        thumbnailObserver.observe(deferredThumbnails[i]);
      }
    }
    if (immediateThumbnails.length && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const renderer = getRenderer();
        if (!renderer?.updateStageScale) return;
        for (let i = 0; i < immediateThumbnails.length; i += 1) {
          const thumb = immediateThumbnails[i].thumbnail;
          if (thumb.isConnected) {
            renderer.updateStageScale(thumb);
          }
        }
      });
    }
    list.scrollLeft = scrollLeft;
    lastSlidesStripSignature = nextSignature;
    lastActiveThumbSlideId = String(state.activeSlideId || "");
  };

  const reorderSlides = (fromId, toId, afterTarget) => {
    if (!fromId || !toId || fromId === toId) return;
    const fromIndex = state.slides.findIndex((slide) => slide.id === fromId);
    const toIndex = state.slides.findIndex((slide) => slide.id === toId);
    if (fromIndex < 0 || toIndex < 0) return;
    if (isReservedCompactTitle(state.slides[fromIndex]) || isReservedCompactTitle(state.slides[toIndex])) return;
    const insertAt = toIndex + Number(afterTarget) - Number(fromIndex < toIndex);
    if (insertAt === fromIndex) return;
    const [moved] = state.slides.splice(fromIndex, 1);
    state.slides.splice(insertAt, 0, moved);
    if (state.sourceSong && Array.isArray(state.sourceSong.slides)) {
      state.sourceSong.slides = state.slides.map((slide) => slide.sourceSlide || createSourceSlide());
    }
    historyState.structureDirty = true;
    lastSlidesStripSignature = "";
    render();
    updateSelectedSongSlideCount();
  };

  const updateActiveLibraryItemDom = (list, nextKey) => {
    if (!list) return false;
    const prevKey = lastActiveLibraryKey;
    if (prevKey === nextKey) return true;
    if (prevKey) {
      const prevBtn = list.querySelector(`[data-song-key="${escapeCssId(prevKey)}"]`);
      prevBtn?.classList.remove("editor-library-item--active");
    }
    if (nextKey) {
      const nextBtn = list.querySelector(`[data-song-key="${escapeCssId(nextKey)}"]`);
      nextBtn?.classList.add("editor-library-item--active");
    }
    lastActiveLibraryKey = nextKey;
    return true;
  };

  const renderLibraryList = (list, items, querySig = "") => {
    state.filteredLibrary = items;
    const activeKey = String(safe(state.selectedSong).key || "");

    if (!state.filteredLibrary.length) {
      const emptyMessage = isThemeEditor
        ? "Nenhum tema encontrado"
        : isCustom
          ? "Nenhuma apresentação encontrada"
          : "Nenhum louvor carregado";
      list.innerHTML = `<div class="editor-library-empty">${emptyMessage}</div>`;
      lastLibraryQuerySig = "";
      lastActiveLibraryKey = "";
      _disconnectLibraryObserver();
      return;
    }

    const iconClass = isThemeEditor ? "ph-palette" : isCustom ? "ph-slideshow" : "ph-music-notes";
    const createSongItem = (song) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = activeKey && activeKey === song.key;
      btn.className = isActive ? "editor-library-item editor-library-item--active" : "editor-library-item";
      btn.style.contentVisibility = "auto";
      btn.style.containIntrinsicSize = "auto 56px";
      btn.dataset.songKey = song.key || "";
      btn.dataset.collectionId = song.collectionId || "";
      btn.dataset.file = song.file || "";
      btn.dataset.title = song.title || "";
      btn.dataset.code = song.code || "";
      btn.dataset.collectionName = song.collectionName || "";

      const normCollection = song._normCollection ?? normalizeText(song.collectionName || "");
      const normTitle = song._normTitle ?? normalizeText(song.title || "");
      const normCode = song._normCode ?? normalizeText(song.code || "");
      const slideCount = Number(song.slideCount) || 0;
      const slideCountLabel = `${slideCount} ${slideCount === 1 ? "slide" : "slides"}`;
      const codeInTitle =
        Boolean(normCode) &&
        (normTitle === normCode ||
          normTitle.startsWith(`${normCode} `) ||
          normTitle.startsWith(`${normCode}-`) ||
          normTitle.startsWith(`${normCode} -`) ||
          normTitle.startsWith(`${normCode}.`));
      const displayCode = codeInTitle ? "" : String(song.code || "").trim();
      let subtitle = "";
      if (isThemeEditor) {
        subtitle = String(song.description || "").trim() || "Tema de projeção";
      } else if (isCustom) {
        subtitle = slideCountLabel;
      } else {
        subtitle =
          !normCollection || normCollection === normTitle
            ? [displayCode, slideCountLabel].filter(Boolean).join(" • ")
            : [displayCode, song.collectionName].filter(Boolean).join(" • ") || slideCountLabel;
      }

      const iconWrap = document.createElement("div");
      iconWrap.className = "editor-library-item__icon";
      const icon = document.createElement("i");
      icon.className = `ph-bold ${iconClass} text-base`;
      iconWrap.appendChild(icon);

      const body = document.createElement("div");
      body.className = "editor-library-item__body";
      const titleSpan = document.createElement("span");
      titleSpan.className = "editor-library-item__title";
      titleSpan.textContent = song.title || "";
      const subtitleSpan = document.createElement("span");
      subtitleSpan.className = "editor-library-item__subtitle";
      subtitleSpan.textContent = subtitle;
      body.append(titleSpan, subtitleSpan);
      btn.append(iconWrap, body);
      return btn;
    };

    const initialCount = Math.min(LIBRARY_BATCH_SIZE, items.length);
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < initialCount; i += 1) {
      fragment.appendChild(createSongItem(items[i]));
    }
    list.innerHTML = "";
    list.appendChild(fragment);
    lastLibraryQuerySig = querySig;
    lastActiveLibraryKey = activeKey;

    if (items.length > LIBRARY_BATCH_SIZE && typeof IntersectionObserver === "function") {
      const sentinel = document.createElement("div");
      sentinel.className = "editor-library-sentinel";
      sentinel.style.height = "1px";
      list.appendChild(sentinel);

      let renderedCount = initialCount;
      _disconnectLibraryObserver();

      libraryObserver = new IntersectionObserver(
        (entries) => {
          if (!entries[0]?.isIntersecting) return;
          if (renderedCount >= items.length) {
            _disconnectLibraryObserver();
            return;
          }
          const end = Math.min(items.length, renderedCount + LIBRARY_BATCH_SIZE);
          const batchFragment = document.createDocumentFragment();
          for (let i = renderedCount; i < end; i += 1) {
            batchFragment.appendChild(createSongItem(items[i]));
          }
          renderedCount = end;
          list.insertBefore(batchFragment, sentinel);
          if (renderedCount >= items.length) {
            _disconnectLibraryObserver();
          }
        },
        { root: list.parentElement || list, rootMargin: "300px" }
      );
      libraryObserver.observe(sentinel);
    } else {
      _disconnectLibraryObserver();
    }
  };

  const runBackendLibrarySearch = debounce(async (queryText, token, localScored) => {
    if (token !== editorSearchToken || isCustom || isThemeEditor) return;
    const raw = await invokeApi("search_louvor_library", queryText, 80);
    if (token !== editorSearchToken) return;
    const list = getDom("library", "#editor-library");
    if (!list) return;
    const backendItems = coerceArray(raw).filter(Boolean).map((item) => {
      const collectionId = String(item.collectionId || item.collection || "");
      const file = String(item.file || "");
      const title = String(item.title || "");
      const code = String(item.code || "");
      const collectionName = String(item.collectionName || collectionId);
      const key = item.key || `${collectionId}::${file}`;
      return {
        ...item,
        collectionId,
        collectionName,
        file,
        title,
        code,
        key,
        _normTitle: normalizeText(title),
        _normCode: normalizeText(code),
        _normCollection: normalizeText(collectionName)
      };
    });
    if (!backendItems.length) return;

    const merged = [];
    const seen = new Set();
    const pushUnique = (song) => {
      if (!song || !song.key || seen.has(song.key)) return;
      seen.add(song.key);
      merged.push(song);
    };
    localScored.filter((entry) => entry.score >= 12000).forEach((entry) => pushUnique(entry.song));
    backendItems.forEach((song) => pushUnique(song));
    localScored.forEach((entry) => pushUnique(entry.song));
    renderLibraryList(list, merged, `backend::${queryText}`);
  }, 120);

  const renderLibrary = (query, { activeOnly = false } = {}) => {
    const list = getDom("library", "#editor-library");
    if (!list) return;

    const normalized = normalizeText(query || "");
    const querySig = `${state.library.length}::${isThemeEditor ? state.themeSectionFilter : ""}::${normalized}`;
    if (activeOnly && lastLibraryQuerySig === querySig && list.children.length > 0) {
      updateActiveLibraryItemDom(list, String(safe(state.selectedSong).key || ""));
      return;
    }

    const tokens = normalized ? normalized.split(/\s+/).filter(Boolean) : [];
    const library = Array.isArray(state.library) ? state.library : [];
    const sectionFilter = isThemeEditor && state.themeSectionFilter ? state.themeSectionFilter : "";
    const candidates = sectionFilter
      ? library.filter((song) => song && (!song.themeSection || String(song.themeSection).toLowerCase() === sectionFilter))
      : library.filter(Boolean);

    if (!tokens.length) {
      editorSearchToken += 1;
      runBackendLibrarySearch.cancel();
      renderLibraryList(list, candidates, querySig);
      return;
    }

    const scored = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const song = candidates[i];
      const normTitle = song._normTitle ?? normalizeText(song.title || "");
      const normCode = song._normCode ?? normalizeText(song.code || "");
      const searchText = song.search || normalizeText(`${song.title || ""} ${song.code || ""} ${song.collectionName || ""}`);
      let score = 0;
      if (normCode && normCode === normalized) {
        score = 15000;
      } else if (normTitle && normTitle.startsWith(normalized)) {
        score = 12000;
      } else if (tokens.every((token) => searchText.includes(token))) {
        score = 9000;
      } else if (searchText.includes(normalized) || tokens.some((token) => searchText.includes(token))) {
        score = 5000;
      }
      if (score > 0) {
        scored.push({ song, score, index: i });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    const filtered = scored.map((entry) => entry.song);
    renderLibraryList(list, filtered, querySig);

    if (!isCustom && !isThemeEditor && normalized.length >= 2) {
      editorSearchToken += 1;
      runBackendLibrarySearch(normalized, editorSearchToken, scored);
    } else {
      editorSearchToken += 1;
      runBackendLibrarySearch.cancel();
    }
  };

  const _disconnectLibraryObserver = () => {
    if (libraryObserver) {
      libraryObserver.disconnect();
      libraryObserver = null;
    }
  };

  const updateThemeToggleUI = () => {
    if (!isThemeEditor || !rootRef) return;
    const toggleRow = rootRef.querySelector("#theme-section-toggle");
    if (!toggleRow) return;
    toggleRow.querySelectorAll("[data-theme-section]").forEach((btn) => {
      const section = String(btn.dataset.themeSection || "").toLowerCase();
      if (section === state.themeSectionFilter) {
        btn.classList.add("is-active");
      } else {
        btn.classList.remove("is-active");
      }
    });
  };

  const applyThemeCss = (href) => {
    const link = getThemeCssLink();
    if (!link) return;
    const nextHref = href || "data:text/css,";
    link.setAttribute("href", nextHref);
    if (nextHref === "data:text/css,") {
      link.setAttribute("disabled", "true");
    } else {
      link.removeAttribute("disabled");
    }
    state.themeCssHref = nextHref;
  };

  const stashThemeSection = () => {
    if (!isThemeEditor || !state.themeMeta) return;
    const section = state.themeSectionFilter || "louvor";
    const slideSize = state.slideSize || { cx: 1280, cy: 720 };
    const builtSlides = state.slides.map((slide) =>
      buildSourceSlideFromElements(slide, slide.sourceSlide || createSourceSlide(), slideSize)
    );
    if (section === "biblia") {
      state.themeMeta.bibliaSlides = builtSlides;
    } else {
      state.themeMeta.louvorSlides = builtSlides;
    }
  };

  const loadThemeSection = (section) => {
    if (!state.themeMeta) return;
    if (songDraftDirty) {
      themeOtherSectionDirty = true;
    }
    const wasDirty = songDraftDirty || themeOtherSectionDirty;
    const target = String(section || "louvor").toLowerCase();
    state.themeSectionFilter = target;
    state.sourceSong.themeSection = target;
    const stored = target === "biblia" ? state.themeMeta.bibliaSlides : state.themeMeta.louvorSlides;
    if (Array.isArray(stored) && stored.length) {
      state.sourceSong.slides = stored;
      const converted = stored.map((slide) =>
        convertSourceSlideToEditor(slide, state.slideSize, state.assetBase)
      );
      state.slides = converted;
      state.activeSlideId = converted[0]?.id || "";
    } else {
      const slides = buildThemeSlides(state.themeMeta, target);
      state.slides = slides;
      state.activeSlideId = slides[0]?.id || "";
    }
    state.selectedElementId = "";
    state.inlineEditElementId = "";
    lastSlidesStripSignature = "";
    lastAnimatedCanvasKey = "";
    updateThemeToggleUI();
    render();
    resetHistoryBaseline();
    if (!wasDirty) {
      savedSongDraft = readSongDraft(historyState.currentEntry);
    }
    updateSongDraftStatus();
  };

  const getPreviewTemplateName = () => {
    if (!isLevitaForcedSong()) return "slide";
    const stored = getStoredLouvorMode();
    if (stored === "levita+") return "levita+";
    return "levita";
  };

  const resolveLevitaThemeTextDefaults = (slideIndex = 0, totalSlides = 0, role = "lyrics") => {
    const isTitle = String(role || "").toLowerCase().includes("title") || String(role || "").toLowerCase().includes("band");
    const fallbackBounds = isTitle
      ? { x: 48 / 1280, y: 40 / 720, w: 1184 / 1280, h: 68 / 720 }
      : slideIndex === 0
        ? { x: 96 / 1280, y: 152 / 720, w: 1088 / 1280, h: 500 / 720 }
        : { x: 96 / 1280, y: 80 / 720, w: 1088 / 1280, h: 560 / 720 };
    const fallback = {
      font: "Inter",
      size: isTitle ? Math.round(30 * PT_TO_PX) : Math.round(40 * PT_TO_PX),
      sizePt: isTitle ? 30 : 40,
      color: isTitle ? "#ffeea3" : "#f8fafc",
      bold: true,
      italic: false,
      align: "center",
      valign: "center",
      uppercase: isTitle,
      ...fallbackBounds
    };
    const meta = state.themeMeta;
    const slides = Array.isArray(safe(meta).louvorSlides) ? meta.louvorSlides : [];
    if (!slides.length) return fallback;
    const targetRole =
      slideIndex === 0
        ? "louvor-title"
        : totalSlides > 0 && slideIndex === totalSlides - 1
          ? "louvor-final"
          : "louvor-lyrics";
    const templateSlide =
      slides.find((s) => String(safe(s).themeRole || "").toLowerCase() === targetRole) ||
      slides[0];
    if (!templateSlide || !Array.isArray(templateSlide.objects)) return fallback;
    const themeSize = normalizeSlideSize(meta.slideSize || templateSlide.slideSize || { cx: 1280, cy: 720 });
    const targetObj = templateSlide.objects.find((obj) => {
      if (!obj || obj.type !== "text") return false;
      const r = String(safe(obj.meta).textRole || safe(obj.meta).themeRole || "").toLowerCase();
      if (isTitle) return r.includes("title") || r.includes("bandtext");
      return r.includes("lyrics") || r.includes("text") || r.includes("final");
    });
    if (!targetObj) return fallback;
    const firstPara = safe(safe(targetObj).text).paragraphs?.[0] || null;
    const firstRunStyle = safe(firstPara).runs?.[0]?.style || {};
    const paraStyle = safe(firstPara).style || {};
    const mergedStyle = { ...paraStyle, ...firstRunStyle };
    const sizePt = Number(mergedStyle.sizePt) > 0 ? Number(mergedStyle.sizePt) : fallback.sizePt;
    const extractedColor = extractValidColor(mergedStyle.color, fallback.color);
    const bounds = safe(targetObj).bounds || {};
    const hasBounds = Number(bounds.cx) > 0 && Number(bounds.cy) > 0 && themeSize.cx > 0 && themeSize.cy > 0;
    return {
      font: resolveEditorFontName(mergedStyle.font) || fallback.font,
      size: Math.round(sizePt * PT_TO_PX),
      sizePt,
      color: extractedColor === "transparent" ? fallback.color : extractedColor,
      bold: typeof mergedStyle.bold === "boolean" ? mergedStyle.bold : fallback.bold,
      italic: typeof mergedStyle.italic === "boolean" ? mergedStyle.italic : fallback.italic,
      align: resolveAlign(safe(firstPara).align || "ctr"),
      valign: resolveVerticalAlign(safe(targetObj.textBox).anchor, "center"),
      uppercase: Boolean(safe(targetObj.meta).uppercase),
      x: hasBounds ? (bounds.x || 0) / themeSize.cx : fallback.x,
      y: hasBounds ? (bounds.y || 0) / themeSize.cy : fallback.y,
      w: hasBounds ? bounds.cx / themeSize.cx : fallback.w,
      h: hasBounds ? bounds.cy / themeSize.cy : fallback.h
    };
  };

  const loadActiveProjectionTheme = async (force = false) => {
    if (isThemeEditor) return state.themeMeta;
    if (!force && state.themeMeta && state.themeCssHref) {
      return state.themeMeta;
    }
    if (projectionThemeLoadPromise && !force) {
      return projectionThemeLoadPromise;
    }
    const request = (async () => {
      const storedThemeId = readStoredValue("levitaProjectionTheme");
      const session = storedThemeId ? null : await invokeApi("get_ui_session_state");
      const themeId = normalizeThemeId(storedThemeId || session?.projectionThemeId,
        state.projectionThemeId || DEFAULT_THEME_ID);
      const payload = themeId ? await invokeApi("load_template", themeId) : null;
      if (projectionThemeLoadPromise !== request) return state.themeMeta;
      state.projectionThemeId = themeId;
      const theme = payload?.theme?.id ? payload.theme : null;
      if (theme) {
        state.themeMeta = theme;
        state.projectionThemeId = normalizeThemeId(theme.id || themeId, themeId);
        applyThemeCss(theme.cssHref || "");
        return theme;
      }
      state.themeMeta = null;
      applyThemeCss("");
      return null;
    })();
    projectionThemeLoadPromise = request;
    try {
      return await request;
    } finally {
      if (projectionThemeLoadPromise === request) projectionThemeLoadPromise = null;
    }
  };

  const isLevitaForcedSong = () => {
    if (!state.sourceSong) return false;
    if (state.sourceSong.forceLevita) return true;
    const tags = Array.isArray(state.sourceSong.tags) ? state.sourceSong.tags : [];
    return tags.some((tag) => String(tag || "").toUpperCase() === "LEVITA");
  };

  const isCompactSong = (song = null) => {
    const target = song || state.sourceSong || {};
    if (!target || typeof target !== "object") return false;
    const targetIsCurrent = !song || target === state.sourceSong;
    const markAsCompact = () => {
      target.__compactSong = true;
      const source = safe(target.source);
      if (source && typeof source === "object" && !source.format) {
        source.format = "compact";
      }
      if (!target.format) {
        target.format = "compact";
      }
      if (targetIsCurrent) {
        state.sourceSongIsCompact = true;
      }
      return true;
    };

    if (target.__compactSong) return markAsCompact();
    if (targetIsCurrent && state.sourceSongIsCompact) return true;

    const source = safe(target.source);
    const format = String(target.format || source.format || source.type || "").toLowerCase();
    if (format === "compact") return markAsCompact();

    const sourceFile = String(source.file || target.file || "");
    if (/\.compact$/i.test(sourceFile)) return markAsCompact();

    const sourceEntryId = Number(source.entryId);
    if (Number.isFinite(sourceEntryId) && sourceEntryId > 0) return markAsCompact();

    // Fallback para importacoes antigas: JSON de origem compacta sem metadata completa.
    if (!target.forceLevita) return false;
    const slides = Array.isArray(target.slides) ? target.slides : [];
    if (!slides.length) return false;
    let textObjects = 0;
    let boundedObjects = 0;
    let nonTextObjects = 0;
    let slidesWithText = 0;
    let singleTextSlides = 0;
    slides.slice(0, 12).forEach((slide) => {
      const objects = Array.isArray(safe(slide).objects) ? slide.objects : [];
      let textInSlide = 0;
      objects.forEach((obj) => {
        if (String(safe(obj).type || "").toLowerCase() !== "text") {
          nonTextObjects += 1;
          return;
        }
        textObjects += 1;
        textInSlide += 1;
        const bounds = safe(obj).bounds;
        if (bounds && Number(bounds.cx) > 0 && Number(bounds.cy) > 0) {
          boundedObjects += 1;
        }
      });
      if (textInSlide > 0) {
        slidesWithText += 1;
        if (textInSlide === 1 && objects.length === 1) {
          singleTextSlides += 1;
        }
      }
    });

    const legacyUnbounded = textObjects > 0 && boundedObjects === 0;
    const mostlySingleTextSlides =
      slidesWithText > 0 && singleTextSlides / slidesWithText >= 0.75;
    const noVisualObjects = nonTextObjects === 0;
    const hasTextPerSlide = slidesWithText >= Math.max(1, Math.floor(Math.min(slides.length, 12) * 0.6));
    const legacyCompactLike =
      textObjects > 0 && noVisualObjects && mostlySingleTextSlides && hasTextPerSlide;
    if (legacyUnbounded || legacyCompactLike) return markAsCompact();
    return false;
  };

  const isLevitaLockedSong = () =>
    !isThemeEditor && !isCustom && isLevitaForcedSong();
  const isLevitaStyleLockedSong = () => false;

  const isLevitaTitleElement = (element, slideOverride = null) => {
    if (!element || element.type !== "text" || isThemeEditor || isCustom) return false;
    if (getPreviewTemplateName() === "slide") return false;
    const slide = slideOverride || getActiveSlide();
    if (!slide) return false;
    const slideIndex = state.slides.findIndex((item) => item.id === slide.id);
    if (slideIndex !== 0) return false;
    const role = String(
      element.textRole ||
        safe(safe(element.source).meta).textRole ||
        safe(safe(element.source).meta).themeRole ||
        ""
    ).toLowerCase();
    if (role.includes("title") || role.includes("band")) return true;
    if (!isLevitaStyleLockedSong()) return false;
    const textElements = (slide.elements || [])
      .filter((item) => item.type === "text")
      .sort((a, b) => (a.y || 0) - (b.y || 0));
    // Para louvores LEVITA em formato compacto com apenas 1 caixa de texto
    // (somente letra), nao bloqueamos esse unico texto como "titulo".
    if (textElements.length < 2) return false;
    const first = textElements[0];
    const second = textElements[1];
    const gap = (second.y || 0) - (first.y || 0);
    // Fallback: so trata o primeiro como titulo quando existe separacao clara.
    return element.id === first.id && gap >= 0.06;
  };

  const buildPlainTextFromBlocks = (blocks) => {
    if (!Array.isArray(blocks) || !blocks.length) return "";
    return blocks
      .map((para) => {
        const runs = Array.isArray(para.runs) ? para.runs : [];
        if (runs.length) {
          return runs
            .map((run) => (run.type === "break" ? "\n" : String(run.text || "")))
            .join("");
        }
        return String(para.text || "");
      })
      .join("\n");
  };

  const toCssFontFamily = (font) => {
    const raw = String(font || "").trim();
    if (!raw) return "";
    const escaped = raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    return `'${escaped}', sans-serif`;
  };

  const buildRichTextHtml = (blocks, fallbackText = "", scale = 1, options = {}) => {
    const safeOptions = options || {};
    const maxFontPx =
      Number.isFinite(Number(safeOptions.maxFontPx)) && Number(safeOptions.maxFontPx) > 0
        ? Number(safeOptions.maxFontPx)
        : 0;
    const minFontPx =
      Number.isFinite(Number(safeOptions.minFontPx)) && Number(safeOptions.minFontPx) > 0
        ? Number(safeOptions.minFontPx)
        : 0;
    if (!Array.isArray(blocks) || !blocks.length) {
      return escapeHtml(fallbackText);
    }
    const getNativeAppearance = (style, sizePt, styles) => {
      const effects = getRenderer()?.helpers?.nativeTextEffects?.(style, sizePt) || {};
      for (const [name, value] of Object.entries(effects)) styles.push(`${name}:${value}`);
      if (style.outline === undefined && style.shadow === undefined) return "";
      return ` data-pptx-effects="${escapeHtml(JSON.stringify({ outline: style.outline, shadow: style.shadow }))}"`;
    };
    return blocks
      .map((para) => {
        const align = resolveAlign(para.align);
        const baseSizePt = getParagraphBaseSize(para, 28);
        const lineHeight = resolveSpacingRatio(para.lineSpacing, baseSizePt) || 1.15;
        const spaceBefore = resolveSpacingRatio(para.spaceBefore, baseSizePt);
        const spaceAfter = resolveSpacingRatio(para.spaceAfter, baseSizePt);
        const paragraphStyle = [
          `text-align:${align}`,
          `line-height:${lineHeight}`
        ];
        if (spaceBefore) paragraphStyle.push(`padding-top:${spaceBefore}em`);
        if (spaceAfter) paragraphStyle.push(`padding-bottom:${spaceAfter}em`);

        const paraStyle = para && para.style ? para.style : {};
        const runs = Array.isArray(para.runs) ? para.runs : [];

        const content = runs.length
          ? runs
              .map((run) => {
                if (run.type === "break") return "<br>";

                // âœ… Para herdar estilo do parÃ¡grafo quando o run vem â€œsecoâ€
                const merged = { ...paraStyle, ...(run.style || {}) };

                const sizePt = typeof merged.sizePt === "number" ? merged.sizePt : baseSizePt;
                let sizePx = Math.max(1, sizePt * PT_TO_PX * scale);
                if (maxFontPx) sizePx = Math.min(sizePx, maxFontPx);
                if (minFontPx) sizePx = Math.max(sizePx, minFontPx);
                const styles = [`font-size:${sizePx}px`];
                if (merged.font) styles.push(`font-family:${toCssFontFamily(merged.font)}`);
                if (merged.bold) styles.push("font-weight:900");
                if (merged.italic) styles.push("font-style:italic");
                if (merged.underline) styles.push("text-decoration:underline");

                if (typeof merged.spacing === "number" && sizePt) {
                  const spacingEm = (merged.spacing / 100) / sizePt;
                  if (Number.isFinite(spacingEm) && spacingEm !== 0) {
                    styles.push(`letter-spacing:${spacingEm}em`);
                  }
                }

                const color = colorToCss(merged.color);
                if (color) styles.push(`color:${color}`);

                const safeText = escapeHtml(run.text || "");
                const appearance = getNativeAppearance(merged, sizePt, styles);
                return `<span style="${styles.join(";")}"${appearance}>${safeText}</span>`;
              })
              .join("")
          : (() => {
              // ParÃ¡grafo sem runs: aplica estilo do parÃ¡grafo no texto inteiro
              const merged = { ...paraStyle };
              const sizePt = typeof merged.sizePt === "number" ? merged.sizePt : baseSizePt;
              let sizePx = Math.max(1, sizePt * PT_TO_PX * scale);
              if (maxFontPx) sizePx = Math.min(sizePx, maxFontPx);
              if (minFontPx) sizePx = Math.max(sizePx, minFontPx);
              const styles = [`font-size:${sizePx}px`];
              if (merged.font) styles.push(`font-family:${toCssFontFamily(merged.font)}`);
              if (merged.bold) styles.push("font-weight:900");
              if (merged.italic) styles.push("font-style:italic");
              if (merged.underline) styles.push("text-decoration:underline");
              if (typeof merged.spacing === "number" && sizePt) {
                const spacingEm = (merged.spacing / 100) / sizePt;
                if (Number.isFinite(spacingEm) && spacingEm !== 0) {
                  styles.push(`letter-spacing:${spacingEm}em`);
                }
              }
              const color = colorToCss(merged.color);
              if (color) styles.push(`color:${color}`);
              const safeText = para.text ? escapeHtml(para.text) : "<br>";
              const appearance = getNativeAppearance(merged, sizePt, styles);
              return `<span style="${styles.join(";")}"${appearance}>${safeText}</span>`;
            })();

        return `<div style="${paragraphStyle.join(";")}">${content}</div>`;
      })
      .join("");
  };

  const captureInlineSelection = () => {
    if (!inlineEditorRef) return;
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!inlineEditorRef.contains(range.commonAncestorContainer)) return;
    const cloned = range.cloneRange();
    inlineSelectionRange = cloned;
    if (state.inlineEditElementId) {
      state.lastInlineElementId = state.inlineEditElementId;
    }
    if (!cloned.collapsed) {
      lastNonCollapsedRange = cloned;
      lastSelectionOffsets = rangeToOffsets(cloned, inlineEditorRef);
      lastSelectionText = String(cloned.toString() || "");
      lastSelectionElementId =
        state.inlineEditElementId || state.lastInlineElementId || state.selectedElementId || "";
      rememberInlineSelectionSnapshot(lastSelectionElementId, {
        text: lastSelectionText,
        offsets: lastSelectionOffsets
      });
    } else if (holdInlineSelection && lastNonCollapsedRange) {
      inlineSelectionRange = lastNonCollapsedRange;
    }
  };

  const ensureInlineSelectionListener = () => {
    if (hasInlineSelectionListener) return;
    listen(document, "selectionchange", () => {
      if (!inlineEditorRef) return;
      const selection = document.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (!inlineEditorRef.contains(range.commonAncestorContainer)) return;
      if (range.collapsed) return;
      inlineSelectionRange = range.cloneRange();
      lastNonCollapsedRange = range.cloneRange();
      lastSelectionOffsets = rangeToOffsets(range, inlineEditorRef);
      lastSelectionText = String(range.toString() || "");
      lastSelectionElementId =
        state.inlineEditElementId || state.lastInlineElementId || state.selectedElementId || "";
      rememberInlineSelectionSnapshot(lastSelectionElementId, {
        text: lastSelectionText,
        offsets: lastSelectionOffsets
      });
    });
    hasInlineSelectionListener = true;
  };

  const restoreInlineSelection = (preferExpanded = true) => {
    if (!inlineEditorRef) return false;
    const selection = document.getSelection();
    if (!selection) return false;
    const range =
      (preferExpanded && lastNonCollapsedRange) ||
      inlineSelectionRange ||
      null;
    let nextRange = range;
    if (!nextRange && lastSelectionOffsets) {
      nextRange = offsetsToRange(inlineEditorRef, lastSelectionOffsets);
    }
    if (!nextRange) return false;
    selection.removeAllRanges();
    selection.addRange(nextRange);
    return true;
  };

  const getInlineParagraphNodes = (root) => {
    if (!root) return [];
    const paragraphs = Array.from(root.children).filter(
      (node) =>
        node instanceof HTMLElement &&
        (node.tagName === "DIV" || node.tagName === "P")
    );
    return paragraphs.length ? paragraphs : [root];
  };

  const measureInlineNodeTextLength = (node) => {
    if (!node) return 0;
    if (node.nodeType === Node.TEXT_NODE) {
      return String(node.textContent || "").length;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return 0;
    }
    const element = node;
    if (element.tagName === "BR") {
      return 1;
    }
    let total = 0;
    element.childNodes.forEach((child) => {
      total += measureInlineNodeTextLength(child);
    });
    return total;
  };

  const collectInlineNodeText = (node) => {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      return String(node.textContent || "");
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return "";
    }
    const element = node;
    if (element.tagName === "BR") {
      return "\n";
    }
    return Array.from(element.childNodes)
      .map((child) => collectInlineNodeText(child))
      .join("");
  };

  const getInlineEditorPlainText = (root) => {
    const paragraphs = getInlineParagraphNodes(root);
    return paragraphs
      .map((paragraph) => collectInlineNodeText(paragraph))
      .join("\n");
  };

  const getInlineParagraphIndexForNode = (root, paragraphs, container) => {
    if (!container) return 0;
    if (paragraphs.length === 1) return 0;
    if (container === root) {
      return 0;
    }
    const index = paragraphs.findIndex(
      (paragraph) => paragraph === container || paragraph.contains(container)
    );
    return index >= 0 ? index : 0;
  };

  const getOffsetWithinInlineParagraph = (paragraph, container, offset) => {
    if (!paragraph) return 0;
    let total = 0;
    let found = false;
    const visit = (node) => {
      if (!node || found) return;
      if (node === container) {
        if (node.nodeType === Node.TEXT_NODE) {
          const length = String(node.textContent || "").length;
          total += Math.max(0, Math.min(Number(offset || 0), length));
          found = true;
          return;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          const children = Array.from(node.childNodes);
          const limit = Math.max(0, Math.min(Number(offset || 0), children.length));
          for (let i = 0; i < limit; i += 1) {
            total += measureInlineNodeTextLength(children[i]);
          }
          found = true;
          return;
        }
      }
      if (node.nodeType === Node.TEXT_NODE) {
        total += String(node.textContent || "").length;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        return;
      }
      const element = node;
      if (element.tagName === "BR") {
        total += 1;
        return;
      }
      element.childNodes.forEach((child) => visit(child));
    };
    visit(paragraph);
    return found ? total : measureInlineNodeTextLength(paragraph);
  };

  const rangeToOffsets = (range, root) => {
    if (!range || !root) return { start: 0, end: 0 };
    try {
      const paragraphs = getInlineParagraphNodes(root);
      const compute = (container, offset) => {
        if (container === root && paragraphs.length > 1) {
          const children = Array.from(root.childNodes);
          const limit = Math.max(0, Math.min(Number(offset || 0), children.length));
          let rootTotal = 0;
          for (let i = 0; i < limit; i += 1) {
            const child = children[i];
            const paragraphIndex = paragraphs.findIndex((paragraph) => paragraph === child);
            if (paragraphIndex >= 0) {
              rootTotal += measureInlineNodeTextLength(paragraphs[paragraphIndex]);
              if (paragraphIndex < paragraphs.length - 1) {
                rootTotal += 1;
              }
            } else {
              rootTotal += measureInlineNodeTextLength(child);
            }
          }
          return rootTotal;
        }
        const paragraphIndex = getInlineParagraphIndexForNode(root, paragraphs, container);
        let total = 0;
        for (let i = 0; i < paragraphIndex; i += 1) {
          total += measureInlineNodeTextLength(paragraphs[i]);
          if (i < paragraphs.length - 1) {
            total += 1;
          }
        }
        total += getOffsetWithinInlineParagraph(
          paragraphs[paragraphIndex] || root,
          container,
          offset
        );
        return total;
      };
      const start = compute(range.startContainer, range.startOffset);
      const end = compute(range.endContainer, range.endOffset);
      return { start: Math.max(0, start), end: Math.max(start, end) };
    } catch (error) {
      return { start: 0, end: 0 };
    }
  };

  const locateInlinePointAtOffset = (node, target, bias = "forward") => {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      const length = String(node.textContent || "").length;
      return {
        container: node,
        offset: Math.max(0, Math.min(target, length))
      };
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }
    const element = node;
    if (element.tagName === "BR") {
      const parent = element.parentNode;
      if (!parent) return null;
      const index = Array.from(parent.childNodes).indexOf(element);
      return {
        container: parent,
        offset: bias === "backward" ? index : index + 1
      };
    }
    const children = Array.from(element.childNodes);
    if (!children.length) {
      return { container: element, offset: 0 };
    }
    if (target <= 0) {
      return { container: element, offset: 0 };
    }
    let remaining = target;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const childLength = measureInlineNodeTextLength(child);
      if (remaining < childLength) {
        return locateInlinePointAtOffset(child, remaining, bias);
      }
      if (remaining === childLength) {
        if (child.nodeType === Node.TEXT_NODE) {
          return {
            container: child,
            offset: childLength
          };
        }
        if (
          child.nodeType === Node.ELEMENT_NODE &&
          child.tagName === "BR"
        ) {
          return locateInlinePointAtOffset(child, childLength, bias);
        }
        return bias === "backward"
          ? locateInlinePointAtOffset(child, childLength, bias)
          : { container: element, offset: i + 1 };
      }
      remaining -= childLength;
    }
    return { container: element, offset: children.length };
  };

  const offsetsToRange = (root, offsets) => {
    if (!offsets || !root) return null;
    const paragraphs = getInlineParagraphNodes(root);
    if (!paragraphs.length) return null;
    const totalLength = paragraphs.reduce((sum, paragraph, index) => {
      const paragraphLength = measureInlineNodeTextLength(paragraph);
      return sum + paragraphLength + (index < paragraphs.length - 1 ? 1 : 0);
    }, 0);
    const startTarget = Math.max(0, Math.min(offsets.start || 0, totalLength));
    const endTarget = Math.max(startTarget, Math.min(offsets.end || 0, totalLength));

    const resolvePoint = (absoluteOffset, bias) => {
      let remaining = absoluteOffset;
      for (let i = 0; i < paragraphs.length; i += 1) {
        const paragraph = paragraphs[i];
        const paragraphLength = measureInlineNodeTextLength(paragraph);
        if (remaining <= paragraphLength) {
          return locateInlinePointAtOffset(paragraph, remaining, bias);
        }
        remaining -= paragraphLength;
        if (i < paragraphs.length - 1) {
          if (remaining === 0) {
            return bias === "backward"
              ? locateInlinePointAtOffset(paragraph, paragraphLength, bias)
              : locateInlinePointAtOffset(paragraphs[i + 1], 0, bias);
          }
          remaining -= 1;
        }
      }
      const lastParagraph = paragraphs[paragraphs.length - 1];
      return locateInlinePointAtOffset(
        lastParagraph,
        measureInlineNodeTextLength(lastParagraph),
        "backward"
      );
    };

    const startPoint = resolvePoint(startTarget, "forward");
    const endPoint = resolvePoint(endTarget, "backward");
    if (!startPoint || !endPoint) return null;

    const range = document.createRange();
    range.setStart(startPoint.container, startPoint.offset);
    range.setEnd(endPoint.container, endPoint.offset);
    return range;
  };

  const restoreSelectionFromOffsets = (offsets) => {
    if (!inlineEditorRef || !offsets) return false;
    const selection = document.getSelection();
    if (!selection) return false;
    const range = offsetsToRange(inlineEditorRef, offsets);
    if (!range) return false;
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  };

  const getInlineCaretOffsets = () => {
    if (!inlineEditorRef) return null;
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!inlineEditorRef.contains(range.commonAncestorContainer)) return null;
    const offsets = rangeToOffsets(range, inlineEditorRef);
    if (!offsets) return null;
    return {
      start: Math.max(0, Number(offsets.start || 0)),
      end: Math.max(0, Number(offsets.end || 0))
    };
  };

  const getInlineSelectionStyleValue = (key) => {
    if (!inlineEditorRef) return null;
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!inlineEditorRef.contains(range.commonAncestorContainer)) return null;
    let node = range.startContainer;
    if (node && node.nodeType === Node.TEXT_NODE) {
      node = node.parentElement;
    }
    if (!node || !(node instanceof HTMLElement)) return null;
    const style = window.getComputedStyle(node);
    if (key === "bold") {
      const weight = String(style.fontWeight || "");
      const weightNum = parseInt(weight, 10);
      return weight === "bold" || weight === "700" || weight === "900" || weightNum >= 600;
    }
    if (key === "italic") {
      return style.fontStyle === "italic" || style.fontStyle === "oblique";
    }
    if (key === "underline") {
      return (style.textDecoration || "").includes("underline");
    }
    return null;
  };

  const getInlineSelectionColorValue = () => {
    if (!inlineEditorRef) return null;
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!inlineEditorRef.contains(range.commonAncestorContainer)) return null;
    let node = range.startContainer;
    if (node && node.nodeType === Node.TEXT_NODE) {
      node = node.parentElement;
    }
    if (!node || !(node instanceof HTMLElement)) return null;
    const info = parseCssColor(window.getComputedStyle(node).color || "");
    return info && info.hex ? info.hex : null;
  };

  const getInlineSelectionText = () => {
    if (!inlineEditorRef) return "";
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return "";
    const range = selection.getRangeAt(0);
    if (!inlineEditorRef.contains(range.commonAncestorContainer)) return "";
    return selection.toString() || "";
  };

  const normalizeWhitespaceWithMap = (text) => {
    const source = String(text || "");
    let normalized = "";
    const map = [];
    let inSpace = false;
    for (let i = 0; i < source.length; i += 1) {
      const ch = source[i];
      if (/\s/.test(ch)) {
        if (!inSpace) {
          normalized += " ";
          map.push(i);
          inSpace = true;
        }
        continue;
      }
      inSpace = false;
      normalized += ch;
      map.push(i);
    }
    return { normalized, map };
  };

  const findSelectionOffsetsByText = (fullText, selectionText, preferredOffsets = null) => {
    const haystack = String(fullText || "");
    const needle = String(selectionText || "");
    if (!haystack || !needle) return null;
    if (
      preferredOffsets &&
      Number.isFinite(preferredOffsets.start) &&
      Number.isFinite(preferredOffsets.end) &&
      preferredOffsets.end > preferredOffsets.start &&
      haystack.slice(preferredOffsets.start, preferredOffsets.end) === needle
    ) {
      return { start: preferredOffsets.start, end: preferredOffsets.end };
    }
    const starts = [];
    let idx = haystack.indexOf(needle);
    while (idx >= 0) {
      starts.push(idx);
      idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
    }
    if (starts.length) {
      let best = starts[0];
      if (preferredOffsets && Number.isFinite(preferredOffsets.start)) {
        let bestDist = Math.abs(starts[0] - preferredOffsets.start);
        for (let i = 1; i < starts.length; i += 1) {
          const dist = Math.abs(starts[i] - preferredOffsets.start);
          if (dist < bestDist) {
            bestDist = dist;
            best = starts[i];
          }
        }
      }
      return { start: best, end: best + needle.length };
    }
    const normalizedHaystack = normalizeWhitespaceWithMap(haystack);
    const normalizedNeedle = normalizeWhitespaceWithMap(needle);
    if (!normalizedNeedle.normalized) return null;
    const normStarts = [];
    let normIndex = normalizedHaystack.normalized.indexOf(normalizedNeedle.normalized);
    while (normIndex >= 0) {
      normStarts.push(normIndex);
      normIndex = normalizedHaystack.normalized.indexOf(
        normalizedNeedle.normalized,
        normIndex + Math.max(1, normalizedNeedle.normalized.length)
      );
    }
    if (!normStarts.length) return null;
    let bestNorm = normStarts[0];
    if (preferredOffsets && Number.isFinite(preferredOffsets.start)) {
      let bestDist = Math.abs(
        normalizedHaystack.map[bestNorm] - preferredOffsets.start
      );
      for (let i = 1; i < normStarts.length; i += 1) {
        const candidateStart = normalizedHaystack.map[normStarts[i]];
        const dist = Math.abs(candidateStart - preferredOffsets.start);
        if (dist < bestDist) {
          bestDist = dist;
          bestNorm = normStarts[i];
        }
      }
    }
    const startOrig = normalizedHaystack.map[bestNorm] ?? 0;
    const endNormIndex = bestNorm + normalizedNeedle.normalized.length - 1;
    const endOrig = (normalizedHaystack.map[endNormIndex] ?? startOrig) + 1;
    return { start: startOrig, end: Math.max(startOrig, endOrig) };
  };

  const getInlineSelectionInfo = () => {
    if (!inlineEditorRef) return { text: "", offsets: null };
    const selectionText = getInlineSelectionText();
    const fullText = getInlineEditorPlainText(inlineEditorRef) || "";
    if (String(selectionText || "").trim()) {
      const offsets = lastSelectionOffsets &&
        fullText.slice(lastSelectionOffsets.start, lastSelectionOffsets.end) === selectionText
        ? lastSelectionOffsets
        : findSelectionOffsetsByText(fullText, selectionText, lastSelectionOffsets);
      return { text: selectionText, offsets };
    }
    if (String(lastSelectionText || "").trim()) {
      const offsets = findSelectionOffsetsByText(
        fullText,
        lastSelectionText,
        lastSelectionOffsets
      );
      return { text: lastSelectionText, offsets };
    }
    if (
      lastSelectionOffsets &&
      Number.isFinite(lastSelectionOffsets.start) &&
      Number.isFinite(lastSelectionOffsets.end) &&
      lastSelectionOffsets.end > lastSelectionOffsets.start
    ) {
      const slice = fullText.slice(lastSelectionOffsets.start, lastSelectionOffsets.end);
      if (String(slice || "").trim()) {
        return { text: slice, offsets: lastSelectionOffsets };
      }
    }
    return { text: "", offsets: null };
  };

  const resolvePreferredSelectionInfo = (selectionInfo = null, fullTextOverride = null) => {
    const targetElementId =
      state.inlineEditElementId || state.lastInlineElementId || state.selectedElementId || "";
    const fullText =
      fullTextOverride !== null && fullTextOverride !== undefined
        ? String(fullTextOverride || "")
        : String(getInlineEditorPlainText(inlineEditorRef) || "");
    const rawSelectionInfo = selectionInfo && typeof selectionInfo === "object" ? selectionInfo : {};
    const rememberedSelection = getRememberedInlineSelectionSnapshot(targetElementId, fullText);
    const selectedText = String(
      rawSelectionInfo.text ||
      safe(rememberedSelection).text ||
      lastSelectionText ||
      ""
    );
    const preferredOffsets = hasSelectionOffsets(rawSelectionInfo.offsets)
      ? {
          start: Math.max(0, Number(rawSelectionInfo.offsets.start || 0)),
          end: Math.max(
            Number(rawSelectionInfo.offsets.start || 0),
            Number(rawSelectionInfo.offsets.end || 0)
          )
        }
      : hasSelectionOffsets(lastSelectionOffsets)
        ? {
            start: Math.max(0, Number(lastSelectionOffsets.start || 0)),
            end: Math.max(
              Number(lastSelectionOffsets.start || 0),
            Number(lastSelectionOffsets.end || 0)
          )
        }
        : hasSelectionOffsets(safe(rememberedSelection).offsets)
          ? {
              start: Math.max(0, Number(rememberedSelection.offsets.start || 0)),
              end: Math.max(
                Number(rememberedSelection.offsets.start || 0),
                Number(rememberedSelection.offsets.end || 0)
              )
            }
        : null;

    const requestedSelection =
      Boolean(String(selectedText || "").trim()) || Boolean(preferredOffsets);
    if (!requestedSelection) {
      return {
        text: "",
        offsets: null,
        requestedSelection: false
      };
    }

    let offsets = preferredOffsets;
    if (offsets && fullText.slice(offsets.start, offsets.end) !== selectedText) {
      offsets = null;
    }
    if (!offsets && selectedText) {
      offsets = findSelectionOffsetsByText(
        fullText,
        selectedText,
        preferredOffsets || lastSelectionOffsets
      );
    }
    return {
      text: selectedText,
      offsets: hasSelectionOffsets(offsets) ? offsets : null,
      requestedSelection: true
    };
  };

  const hasSelectionOffsets = (offsets) =>
    offsets &&
    Number.isFinite(offsets.start) &&
    Number.isFinite(offsets.end) &&
    offsets.end > offsets.start;

  const applyPatchToRunStyle = (style, patch) => {
    const next = { ...(style || {}) };
    if (Object.prototype.hasOwnProperty.call(patch, "color")) {
      next.color = patch.color ? buildColorFill(patch.color) : next.color;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "bold")) {
      next.bold = Boolean(patch.bold);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "italic")) {
      next.italic = Boolean(patch.italic);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "underline")) {
      next.underline = Boolean(patch.underline);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "font")) {
      next.font = patch.font || next.font || "Inter";
    }
    if (Object.prototype.hasOwnProperty.call(patch, "size")) {
      const sizeNum = Number(patch.size || 0);
      if (Number.isFinite(sizeNum) && sizeNum > 0) {
        next.sizePt = sizeNum / PT_TO_PX;
      }
    }
    return next;
  };

  const applyStyleToBlocksByOffsets = (blocks, offsets, patch) => {
    if (!Array.isArray(blocks) || !blocks.length) return null;
    if (!hasSelectionOffsets(offsets)) return null;
    let cursor = 0;
    const start = Math.max(0, offsets.start);
    const end = Math.max(start, offsets.end);
    const nextBlocks = blocks.map((block, blockIndex) => {
      const sourceRuns = Array.isArray(block.runs) && block.runs.length
        ? block.runs
        : [{ type: "text", text: String(block.text || ""), style: {} }];
      const nextRuns = [];
      sourceRuns.forEach((run) => {
        if (run.type === "break") {
          nextRuns.push({ type: "break" });
          cursor += 1;
          return;
        }
        const runText = String(run.text || "");
        const runLen = runText.length;
        const runStart = cursor;
        const runEnd = cursor + runLen;
        const baseStyle = run.style ? { ...run.style } : {};

        if (!runLen || end <= runStart || start >= runEnd) {
          nextRuns.push({ ...run, style: baseStyle });
          cursor = runEnd;
          return;
        }

        const localStart = Math.max(0, start - runStart);
        const localEnd = Math.max(localStart, Math.min(runLen, end - runStart));

        if (localStart > 0) {
          nextRuns.push({
            ...run,
            text: runText.slice(0, localStart),
            style: { ...baseStyle }
          });
        }
        const selectedText = runText.slice(localStart, localEnd);
        if (selectedText) {
          nextRuns.push({
            ...run,
            text: selectedText,
            style: applyPatchToRunStyle(baseStyle, patch)
          });
        }
        if (localEnd < runLen) {
          nextRuns.push({
            ...run,
            text: runText.slice(localEnd),
            style: { ...baseStyle }
          });
        }
        cursor = runEnd;
      });

      const paragraphText = nextRuns
        .map((run) => (run.type === "break" ? "\n" : String(run.text || "")))
        .join("");
      if (blockIndex < blocks.length - 1) {
        // buildPlainTextFromBlocks insere \n entre parágrafos.
        cursor += 1;
      }
      return {
        ...block,
        text: paragraphText,
        runs: nextRuns
      };
    });
    return nextBlocks;
  };

  const cloneRichTextBlocks = (blocks) =>
    Array.isArray(blocks)
      ? blocks.map((block) => ({
          ...block,
          style: block && block.style ? { ...block.style } : {},
          runs: Array.isArray(block.runs)
            ? block.runs.map((run) => ({
                ...run,
                style: run && run.style ? { ...run.style } : {}
              }))
            : []
        }))
      : [];

  const applyStyleToAllBlocks = (blocks, patch) => {
    if (!Array.isArray(blocks) || !blocks.length) return null;
    return blocks.map((block) => {
      const sourceRuns = Array.isArray(block.runs) && block.runs.length
        ? block.runs
        : [{ type: "text", text: String(block.text || ""), style: {} }];
      const nextRuns = sourceRuns.map((run) => {
        if (run.type === "break") {
          return { type: "break" };
        }
        return {
          ...run,
          text: String(run.text || ""),
          style: applyPatchToRunStyle(run.style || {}, patch)
        };
      });
      return {
        ...block,
        text: nextRuns
          .map((run) => (run.type === "break" ? "\n" : String(run.text || "")))
          .join(""),
        runs: nextRuns
      };
    });
  };

  const syncElementPatchToModel = (element, patch) => {
    if (!element || !patch) return;
    if (Object.prototype.hasOwnProperty.call(patch, "color")) {
      element.color = patch.color || element.color || "#ffffff";
    }
    if (Object.prototype.hasOwnProperty.call(patch, "bold")) {
      element.bold = Boolean(patch.bold);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "italic")) {
      element.italic = Boolean(patch.italic);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "underline")) {
      element.underline = Boolean(patch.underline);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "font")) {
      element.font = patch.font || element.font || "Inter";
    }
    if (Object.prototype.hasOwnProperty.call(patch, "size")) {
      const sizeNum = Number(patch.size || 0);
      if (Number.isFinite(sizeNum) && sizeNum > 0) {
        element.size = sizeNum;
      }
    }
  };

  const commitRichTextBlocksToElement = (element, blocks, selectionInfo = null) => {
    if (!element || element.type !== "text") return false;
    if (!Array.isArray(blocks) || !blocks.length) return false;

    element.richText = true;
    element.richTextBlocks = blocks;
    element.text = buildPlainTextFromBlocks(blocks);
    element.richTextHtml = "";
    element.__userModifiedStyle = true;
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
    }

    const slide = getActiveSlide();
    if (slide) {
      syncElementToSourceIfAllowed(element, slide, true);
    }

    const offsets = hasSelectionOffsets(safe(selectionInfo).offsets)
      ? {
          start: Math.max(0, selectionInfo.offsets.start),
          end: Math.max(selectionInfo.offsets.start, selectionInfo.offsets.end)
        }
      : null;
    const caretOffsets =
      !offsets &&
      safe(selectionInfo).caretOffsets &&
      Number.isFinite(selectionInfo.caretOffsets.start) &&
      Number.isFinite(selectionInfo.caretOffsets.end)
        ? {
            start: Math.max(0, Number(selectionInfo.caretOffsets.start || 0)),
            end: Math.max(0, Number(selectionInfo.caretOffsets.end || 0))
          }
        : null;

    if (offsets) {
      lastSelectionOffsets = offsets;
      lastSelectionText =
        String(safe(selectionInfo).text || "") ||
        element.text.slice(offsets.start, offsets.end);
      lastSelectionElementId = element.id;
      rememberInlineSelectionSnapshot(element.id, {
        text: lastSelectionText,
        offsets
      });
    }

    const isInlineEditing =
      inlineEditorRef &&
      (state.inlineEditElementId === element.id || state.lastInlineElementId === element.id);
    if (isInlineEditing) {
      const inlineScale = Number(inlineEditorRef.dataset?.effectiveScale || getInlineEditorScale());
      inlineEditorRef.innerHTML = buildRichTextHtml(
        element.richTextBlocks,
        element.text || "",
        inlineScale,
        null
      );
      inlineEditorRef.focus();
      if (offsets) {
        restoreSelectionFromOffsets(offsets);
        captureInlineSelection();
      } else if (caretOffsets) {
        restoreSelectionFromOffsets(caretOffsets);
      }
    }

    renderProperties();
    if (typeof syncLivePreview === "function") {
      syncLivePreview();
    }
    scheduleHistoryCapture();
    updateSongDraftStatus();
    return true;
  };

  const applyRichTextPatchToElement = (element, patch, selectionInfo = null) => {
    if (!element || element.type !== "text") return false;
    const isInlineEditing =
      inlineEditorRef &&
      (state.inlineEditElementId === element.id || state.lastInlineElementId === element.id);
    if (isInlineEditing) {
      syncRichTextFromEditor(true);
    }
    const baseBlocks =
      Array.isArray(element.richTextBlocks) && element.richTextBlocks.length
        ? cloneRichTextBlocks(element.richTextBlocks)
        : buildTextParagraphs(element);
    const fullText = buildPlainTextFromBlocks(baseBlocks);
    const rememberedSelection = getRememberedInlineSelectionSnapshot(element.id, fullText);
    const resolvedSelection = resolvePreferredSelectionInfo(
      selectionInfo || rememberedSelection,
      fullText
    );
    const selectedText = String(resolvedSelection.text || "");
    let offsets = hasSelectionOffsets(resolvedSelection.offsets)
      ? {
          start: Math.max(0, Number(resolvedSelection.offsets.start || 0)),
          end: Math.max(
            Number(resolvedSelection.offsets.start || 0),
            Number(resolvedSelection.offsets.end || 0)
          )
        }
      : null;
    if (!hasSelectionOffsets(offsets) && rememberedSelection) {
      const rememberedOffsets = normalizeSelectionOffsets(rememberedSelection.offsets);
      if (rememberedOffsets) {
        offsets = rememberedOffsets;
      }
    }
    if (resolvedSelection.requestedSelection && !hasSelectionOffsets(offsets)) {
      return false;
    }
    const caretOffsets = !hasSelectionOffsets(offsets) ? getInlineCaretOffsets() : null;

    const nextBlocks = hasSelectionOffsets(offsets)
      ? applyStyleToBlocksByOffsets(baseBlocks, offsets, patch)
      : applyStyleToAllBlocks(baseBlocks, patch);
    if (!Array.isArray(nextBlocks) || !nextBlocks.length) return false;

    if (!hasSelectionOffsets(offsets)) {
      syncElementPatchToModel(element, patch);
    }
    return commitRichTextBlocksToElement(
      element,
      nextBlocks,
      hasSelectionOffsets(offsets)
        ? {
            text: selectedText || fullText.slice(offsets.start, offsets.end),
            offsets
          }
        : { caretOffsets }
    );
  };

  const collectInlineStyleOverrides = (element, root) => {
    const overrides = {};
    let node = element;
    while (node && node instanceof HTMLElement) {
      const tag = node.tagName;
      if (!overrides.bold && (tag === "B" || tag === "STRONG")) overrides.bold = true;
      if (!overrides.italic && (tag === "I" || tag === "EM")) overrides.italic = true;
      if (!overrides.underline && tag === "U") overrides.underline = true;

      const dataColor =
        (node.dataset && (node.dataset.rtColor || node.dataset.color)) || null;
      const attrColor = node.getAttribute ? node.getAttribute("color") : null;
      const styleColor = node.style && node.style.color ? node.style.color : null;
      if (!overrides.color && (dataColor || styleColor || attrColor)) {
        overrides.color = dataColor || styleColor || attrColor;
      }
      if (!overrides.fontFamily && node.style && node.style.fontFamily) {
        overrides.fontFamily = node.style.fontFamily;
      }
      if (!overrides.fontSize && node.style && node.style.fontSize) {
        overrides.fontSize = node.style.fontSize;
      }
      if (!overrides.fontWeight && node.style && node.style.fontWeight) {
        overrides.fontWeight = node.style.fontWeight;
      }
      if (!overrides.fontStyle && node.style && node.style.fontStyle) {
        overrides.fontStyle = node.style.fontStyle;
      }
      if (!overrides.textDecoration && node.style && node.style.textDecoration) {
        overrides.textDecoration = node.style.textDecoration;
      }
      if (!overrides.letterSpacing && node.style && node.style.letterSpacing) {
        overrides.letterSpacing = node.style.letterSpacing;
      }
      if (node === root) break;
      node = node.parentElement;
    }
    return overrides;
  };

  const extractRunStyleFromElement = (element, fallback, scale = 1, overrides = null) => {
    if (!element) return safe(fallback);
    const style = window.getComputedStyle(element);

    const colorRaw =
      (overrides && overrides.color) ||
      style.color ||
      "";
    const colorInfo = parseCssColor(colorRaw);
    const finalColor = colorInfo
      ? buildColorFill(colorInfo.hex)
      : (safe(fallback).color || buildColorFill("#ffffff"));

    const fontFamilyRaw =
      (overrides && overrides.fontFamily) || style.fontFamily || "";
    const fontFamily = fontFamilyRaw
      ? fontFamilyRaw.split(",")[0].replace(/["']/g, "").trim()
      : "";

    const fontSizeRaw =
      (overrides && overrides.fontSize) || style.fontSize || "0";
    const fontSizePx = parseFloat(fontSizeRaw || "0");
    const sizePt = fontSizePx
      ? (fontSizePx / Math.max(0.0001, scale)) / PT_TO_PX
      : safe(fallback).sizePt || 28;

    const fontWeightRaw =
      (overrides && overrides.fontWeight) || style.fontWeight || "";
    const isBold =
      Boolean(overrides && overrides.bold) ||
      fontWeightRaw === "bold" ||
      fontWeightRaw === "700" ||
      fontWeightRaw === "900" ||
      parseInt(fontWeightRaw) >= 700;
    const fontStyleRaw =
      (overrides && overrides.fontStyle) || style.fontStyle || "";
    const isItalic =
      Boolean(overrides && overrides.italic) ||
      fontStyleRaw === "italic" ||
      fontStyleRaw === "oblique";
    const decorationRaw =
      (overrides && overrides.textDecoration) || style.textDecoration || "";
    const isUnderline =
      Boolean(overrides && overrides.underline) ||
      decorationRaw.includes("underline");

    const spacingRaw =
      (overrides && overrides.letterSpacing) || style.letterSpacing || "0";
    const spacingPx = parseFloat(spacingRaw || "0") / Math.max(0.0001, scale);
    const spacing =
      Number.isFinite(spacingPx) && spacingPx !== 0 && sizePt
        ? Math.round((spacingPx / PT_TO_PX) * 100)
        : undefined;

    return {
      sizePt,
      font: fontFamily || safe(fallback).font || "Inter",
      color: finalColor,
      bold: isBold,
      italic: isItalic,
      underline: isUnderline,
      spacing
    };
  };

  const parseRichTextBlocksFromHtml = (
    html,
    fallbackAlign,
    scale = 1,
    fallbackBlocks = null,
    fallbackElement = null
  ) => {
    const container = document.createElement("div");
    container.innerHTML = html || "";
    const paragraphs = [];
    let inlineParagraph = null;
    for (const node of Array.from(container.childNodes)) {
      if (["DIV", "P"].includes(node.nodeName)) {
        paragraphs.push(node);
        inlineParagraph = null;
      } else {
        if (!inlineParagraph) {
          inlineParagraph = document.createElement("div");
          paragraphs.push(inlineParagraph);
        }
        inlineParagraph.appendChild(node);
      }
    }
    if (!paragraphs.length) paragraphs.push(container);
    const previousBlocks = Array.isArray(fallbackBlocks)
      ? fallbackBlocks
      : (safe(fallbackElement).richTextBlocks || []);

    const elementBaseSize =
      typeof safe(fallbackElement).size === "number"
        ? safe(fallbackElement).size / PT_TO_PX
        : 28;
    const elementBaseStyle = {
      sizePt: elementBaseSize,
      font: safe(fallbackElement).font || "Inter",
      color: buildColorFill(safe(fallbackElement).color || "#ffffff"),
      bold: Boolean(safe(fallbackElement).bold) || undefined,
      italic: Boolean(safe(fallbackElement).italic) || undefined,
      underline: Boolean(safe(fallbackElement).underline) || undefined
    };

    const parseInlineStyle = (node, inherited) => {
      const next = { ...inherited };
      if (!(node instanceof HTMLElement)) return next;

      const appearance = node.dataset.pptxEffects;
      if (appearance) {
        try {
          const { outline, shadow } = JSON.parse(appearance);
          if (outline !== undefined) next.outline = outline;
          if (shadow !== undefined) next.shadow = shadow;
        } catch {
          // Browser paste can introduce markup without a valid source appearance.
        }
      }
      const tag = node.tagName;
      if (tag === "B" || tag === "STRONG") next.bold = true;
      if (tag === "I" || tag === "EM") next.italic = true;
      if (tag === "U") next.underline = true;

      const colorAttr = node.getAttribute("color");
      const colorRaw = node.style.color || colorAttr || "";
      const colorInfo = parseCssColor(colorRaw);
      if (colorInfo && colorInfo.hex) {
        next.color = buildColorFill(colorInfo.hex);
      }

      const fontFamilyRaw = node.style.fontFamily || "";
      if (fontFamilyRaw) {
        next.font = fontFamilyRaw.split(",")[0].replace(/["']/g, "").trim();
      }

      const fontSizeRaw = node.style.fontSize || "";
      const fontSizePx = parseFloat(fontSizeRaw || "0");
      if (fontSizePx) {
        next.sizePt = (fontSizePx / Math.max(0.0001, scale)) / PT_TO_PX;
      }

      const fontWeightRaw = node.style.fontWeight || "";
      if (fontWeightRaw) {
        next.bold =
          fontWeightRaw === "bold" ||
          fontWeightRaw === "700" ||
          fontWeightRaw === "900" ||
          parseInt(fontWeightRaw) >= 700;
      }

      const fontStyleRaw = node.style.fontStyle || "";
      if (fontStyleRaw) {
        next.italic = fontStyleRaw === "italic" || fontStyleRaw === "oblique";
      }

      const decorationRaw = node.style.textDecoration || "";
      if (decorationRaw.includes("underline")) {
        next.underline = true;
      }

      const spacingRaw = node.style.letterSpacing || "";
      const spacing = parseFloat(spacingRaw);
      if (Number.isFinite(spacing) && next.sizePt) {
        const spacingPt = spacingRaw.endsWith("em")
          ? spacing * next.sizePt
          : spacing / (Math.max(0.0001, scale) * PT_TO_PX);
        next.spacing = Math.round(spacingPt * 100);
      }

      return next;
    };

    const blocks = [];
    paragraphs.forEach((paraNode, index) => {
      if (!(paraNode instanceof HTMLElement)) return;
      const alignRaw = paraNode.style.textAlign || fallbackAlign || "left";
      const align = mapAlignToPpt(
        alignRaw === "right" ? "right" : alignRaw === "center" ? "center" : "left"
      );
      const runs = [];
      const walk = (node, style) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent || "";
          if (text) {
            runs.push({
              text,
              style: { ...style }
            });
          }
          return;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node;
          if (el.tagName === "BR") {
            runs.push({ type: "break" });
            return;
          }
          const nextStyle = parseInlineStyle(el, style);
          el.childNodes.forEach((child) => walk(child, nextStyle));
        }
      };

      paraNode.childNodes.forEach((child) => walk(child, parseInlineStyle(paraNode, elementBaseStyle)));
      // A browser placeholder keeps an empty paragraph editable. Its boundary already adds the newline.
      if (runs.length === 1 && runs[0].type === "break") runs.length = 0;
      const prev = previousBlocks[index] || {};
      blocks.push({
        text: paraNode.textContent || "",
        align,
        runs,
        lineSpacing: prev.lineSpacing || safe(fallbackElement).lineSpacing || null,
        spaceBefore: prev.spaceBefore || null,
        spaceAfter: prev.spaceAfter || safe(fallbackElement).paragraphSpacing || null,
        style: prev.style ? { ...prev.style } : {}
      });
    });
    return blocks;
  };

  const parseRichTextBlocksFromDom = (root, fallbackAlign, scale = 1, fallbackBlocks = null, fallbackElement = null) => {
    if (!root) return [];
    // Garante que pegamos o conteÃºdo mesmo se o navegador remover as divs de parÃ¡grafo
    const hasParagraphs = Array.from(root.childNodes).some(
      (n) => n.nodeName === "DIV" || n.nodeName === "P"
    );
    const paragraphs = hasParagraphs
      ? Array.from(root.children).filter((el) => ["DIV", "P"].includes(el.nodeName))
      : [root];
    
    const previousBlocks = Array.isArray(fallbackBlocks) ? fallbackBlocks : (safe(fallbackElement).richTextBlocks || []);
    const blocks = [];

    paragraphs.forEach((paraNode, index) => {
      if (!(paraNode instanceof HTMLElement)) return;
      const computed = window.getComputedStyle(paraNode);
      const textAlignRaw = String(computed.textAlign || "").toLowerCase();
      const fallbackAlignSafe = resolveAlign(fallbackAlign || safe(fallbackElement).align || "left");
      const normalizedAlign =
        textAlignRaw && textAlignRaw !== "start" && textAlignRaw !== "initial"
          ? (textAlignRaw === "right" ? "right" : textAlignRaw === "center" ? "center" : "left")
          : fallbackAlignSafe;
      const align = mapAlignToPpt(normalizedAlign);

      const runs = [];
      const baseStyle = extractRunStyleFromElement(paraNode, null, scale);
      const walker = document.createTreeWalker(paraNode, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);

      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.tagName === "BR") runs.push({ type: "break" });
          // REMOVIDO O CONTINUE: permite entrar no nÃ³ de texto do SPAN/B/I
        } else if (node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent;
          if (!text) continue;
          // O segredo: pega o estilo do pai direto (o SPAN de cor ou B de negrito)
          const parentEl = node.parentElement || paraNode;
          const overrides = collectInlineStyleOverrides(parentEl, paraNode);
          runs.push({
            text,
            style: extractRunStyleFromElement(parentEl, baseStyle, scale, overrides)
          });
        }
      }

      const prev = previousBlocks[index] || {};
      blocks.push({
        text: paraNode.textContent || "",
        align,
        runs,
        lineSpacing: prev.lineSpacing || safe(fallbackElement).lineSpacing || null,
        spaceAfter: prev.spaceAfter || safe(fallbackElement).paragraphSpacing || null,
        style: prev.style ? { ...prev.style } : {}
      });
    });
    return blocks;
  };

  // ============================================================================
  // Palco Virtual Unificado 1280x720 (True 100% WYSIWYG — Sem Dupla Renderização)
  // ============================================================================

  const getActivePreviewLayer = (root = canvasRef) => {
    if (!root) return null;
    return root.querySelector(".editor-preview-layer") || root;
  };

  const getActiveStageViewport = (root = canvasRef) => {
    const previewLayer = getActivePreviewLayer(root);
    if (!previewLayer) return root;
    const monitor = getMonitor();
    if (monitor && typeof monitor.getStageViewport === "function") {
      const vp = monitor.getStageViewport(previewLayer);
      if (vp instanceof HTMLElement) return vp;
    }
    return (
      previewLayer.querySelector(".louvor-stage__viewport") ||
      previewLayer.querySelector(".louvor-stage__canvas") ||
      previewLayer
    );
  };

  const getActiveStageScale = (stageViewport = null, rectOverride = null) => {
    const previewLayer = getActivePreviewLayer(canvasRef);
    const vp = stageViewport || getActiveStageViewport(canvasRef);
    const monitor = getMonitor();
    if (monitor && typeof monitor.getStageScale === "function" && previewLayer) {
      const monitorScale = Number(monitor.getStageScale(previewLayer));
      if (Number.isFinite(monitorScale) && monitorScale > 0.01) {
        return monitorScale;
      }
    }
    const interactionLayer = canvasRef ? canvasRef.querySelector(":scope > .editor-stage-interaction") : null;
    if (interactionLayer instanceof HTMLElement) {
      const interactionScale = parseFloat(interactionLayer.style.getPropertyValue("--stage-scale") || "");
      if (Number.isFinite(interactionScale) && interactionScale > 0.01) return interactionScale;
    }
    if (vp instanceof HTMLElement) {
      const inlineVar = parseFloat(vp.style.getPropertyValue("--stage-scale") || "");
      if (Number.isFinite(inlineVar) && inlineVar > 0.01) return inlineVar;
      const computedVar = parseFloat(window.getComputedStyle(vp).getPropertyValue("--stage-scale") || "");
      if (Number.isFinite(computedVar) && computedVar > 0.01) return computedVar;
      const rect = rectOverride || vp.getBoundingClientRect();
      const logicalW = vp.offsetWidth || 1280;
      if (rect && rect.width > 0 && logicalW > 0) {
        return rect.width / logicalW;
      }
    }
    return Number.isFinite(state.canvasScale) && state.canvasScale > 0.01 ? state.canvasScale : 1;
  };

  // Quando o overlay está montado dentro de .louvor-stage__viewport ou .editor-stage-interaction (1280x720 escalado),
  // o espaço de coordenadas interno já é 1:1 (1px virtual = 1px local).
  const getInlineEditorScale = () => {
    if (canvasRef && canvasRef.querySelector(":scope > .editor-stage-interaction")) {
      return 1;
    }
    const vp = getActiveStageViewport(canvasRef);
    if (vp && vp.classList && vp.classList.contains("louvor-stage__viewport")) {
      return 1;
    }
    return state.canvasScale || 1;
  };

  // Localiza o nó DOM real renderizado pelo monitor.render para um elemento do editor
  const findStageObjectNode = (stageRoot, element) => {
    if (!stageRoot || !element) return null;
    const candidates = [element.id, safe(element.source).id].filter(Boolean).map(String);
    for (const id of candidates) {
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(id)
        : id.replace(/"/g, '\\"');
      const found = stageRoot.querySelector(`[data-object-id="${escaped}"]`);
      if (found instanceof HTMLElement) return found;
    }
    if (element.type !== "text") return null;
    const role = String(element.textRole || element.themeRole || "").toLowerCase();
    if (role.includes("title") || role.includes("band")) {
      return stageRoot.querySelector('[data-object-id="levita_fallback_title"]');
    }
    if (role === "lyrics") return stageRoot.querySelector('[data-object-id="levita_fallback_lyrics"]');
    return null;
  };

  const syncInteractionLayerGeometry = (canvasEl = canvasRef) => {
    if (!canvasEl || dragState) return;
    const interactionLayer = canvasEl.querySelector(":scope > .editor-stage-interaction");
    if (!(interactionLayer instanceof HTMLElement)) return;
    const previewLayer = getActivePreviewLayer(canvasEl);
    const vp = getActiveStageViewport(canvasEl);
    const virtualW =
      Number(vp?.dataset?.virtualW) ||
      (vp instanceof HTMLElement && vp.offsetWidth > 0 ? vp.offsetWidth : 0) ||
      parseFloat(interactionLayer.style.getPropertyValue("--stage-virtual-w") || "") ||
      1280;
    const virtualH =
      Number(vp?.dataset?.virtualH) ||
      (vp instanceof HTMLElement && vp.offsetHeight > 0 ? vp.offsetHeight : 0) ||
      parseFloat(interactionLayer.style.getPropertyValue("--stage-virtual-h") || "") ||
      720;
    if (virtualW <= 0 || virtualH <= 0) return;

    const availW = previewLayer?.clientWidth || canvasEl.clientWidth || 0;
    const availH = previewLayer?.clientHeight || canvasEl.clientHeight || 0;
    const stageScale =
      availW > 0 && availH > 0
        ? Math.max(0.05, Math.min(availW / virtualW, availH / virtualH))
        : (Number.isFinite(state.canvasScale) && state.canvasScale > 0.05 ? state.canvasScale : 1);

    interactionLayer.style.setProperty("--stage-virtual-w", `${virtualW}px`);
    interactionLayer.style.setProperty("--stage-virtual-h", `${virtualH}px`);
    interactionLayer.style.setProperty("--stage-scale", String(stageScale));
    state.canvasScale = stageScale;

    const wrapper = canvasEl.parentElement;
    if (wrapper) {
      const nextRatio = `${virtualW} / ${virtualH}`;
      const numericRatio = String(Math.round((virtualW / virtualH) * 100000) / 100000);
      if (wrapper.style.aspectRatio !== nextRatio) {
        wrapper.style.aspectRatio = nextRatio;
      }
      wrapper.style.setProperty("--editor-stage-aspect", nextRatio);
      wrapper.style.setProperty("--editor-stage-ratio", numericRatio);
    }

    if (!vp || vp === previewLayer) return;
    const activeSlide = getActiveSlide();
    if (!activeSlide || !Array.isArray(activeSlide.elements)) return;

    // Phase 1: Batch all layout reads before any style writes to prevent reflow thrashing.
    const updates = [];
    for (let i = 0; i < activeSlide.elements.length; i += 1) {
      const element = activeSlide.elements[i];
      if (!element || !element.id) continue;
      const stageNode = findStageObjectNode(vp, element);
      if (!(stageNode instanceof HTMLElement)) continue;
      const w = stageNode.offsetWidth;
      const h = stageNode.offsetHeight;
      if (w <= 0 || h <= 0) continue;
      const overlayEl = interactionLayer.querySelector(
        `.editor-element[data-element-id="${escapeCssId(element.id)}"]`
      );
      if (!(overlayEl instanceof HTMLElement)) continue;
      updates.push({
        overlayEl,
        nx: stageNode.offsetLeft / virtualW,
        ny: stageNode.offsetTop / virtualH,
        nw: w / virtualW,
        nh: h / virtualH,
        isImage: element.type === "image",
        rot: Number(element.rotation || 0),
        stageTransform: stageNode.style.transform || "",
        stageTransformOrigin: stageNode.style.transformOrigin || "center center"
      });
    }

    // Phase 2: Batch all style writes.
    for (let i = 0; i < updates.length; i += 1) {
      const u = updates[i];
      const style = u.overlayEl.style;
      style.left = `${u.nx * 100}%`;
      style.top = `${u.ny * 100}%`;
      style.width = `${u.nw * 100}%`;
      style.height = `${u.nh * 100}%`;
      if (!u.isImage) {
        if (u.stageTransform) {
          style.transformOrigin = u.stageTransformOrigin;
          style.transform = u.stageTransform;
        } else if (u.rot) {
          style.transformOrigin = "center center";
          style.transform = `rotate(${u.rot}deg)`;
        } else {
          style.transform = "";
        }
      }
    }
  };

  const activateInlineEditor = (stageNode, element, point) => {
    if (!stageNode) return false;
    let rich = stageNode.querySelector(".louvor-text");
    if (!rich) {
      rich = document.createElement("div");
      rich.className = "louvor-text";
      stageNode.appendChild(rich);
      stageNode.style.display = "flex";
      stageNode.style.flexDirection = "column";
      stageNode.style.justifyContent = element.valign || "flex-start";
    }
    const scale = Math.max(0.1, Number(stageNode.dataset.fitScale || 1));
    rich.classList.add("editor-inline-rich");
    rich.contentEditable = "true";
    rich.spellcheck = false;
    rich.setAttribute("aria-label", "Letra do slide");
    rich.dataset.effectiveScale = String(scale);
    rich.style.fontFamily = toCssFontFamily(element.font || "Inter");
    rich.style.fontSize = String(resolveEditorFontSize(element.size, DEFAULT_EDITOR_FONT_SIZE) * scale) + "px";
    rich.style.lineHeight = "1.15";
    rich.style.color = resolveElementColor(element.color, "#ffffff");
    rich.style.textAlign = element.align || "left";
    rich.style.textTransform = element.uppercase ? "uppercase" : "none";
    rich.style.whiteSpace = element.wrap === "none" ? "pre" : "pre-wrap";
    rich.style.overflow = "auto";
    const blocks = element.richText ? element.richTextBlocks : buildTextParagraphs(element);
    rich.innerHTML = buildRichTextHtml(blocks, element.text || "", scale) || "<div><br></div>";
    lastSyncedInlineHtml = rich.innerHTML;
    inlineEditorRef = rich;
    ensureInlineSelectionListener();

    rich.addEventListener("input", () => {
      updateSongDraftStatus(true);
      syncRichTextFromEditor(false);
      renderProperties();
    });
    rich.addEventListener("keyup", captureInlineSelection);
    rich.addEventListener("mouseup", (event) => {
      captureInlineSelection();
      if (document.getSelection()?.toString().trim()) openColorPanel?.(event.clientX, event.clientY);
    });
    rich.addEventListener("keydown", (event) => {
      if (event.key === "Escape") commitInlineEditNow(true);
    });
    requestAnimationFrame(() => {
      if (inlineEditorRef !== rich) return;
      rich.focus();
      if (hasSelectionOffsets(lastSelectionOffsets)) {
        restoreSelectionFromOffsets(lastSelectionOffsets);
      } else {
        const range = point && document.caretRangeFromPoint?.(point.x, point.y);
        if (range && rich.contains(range.startContainer)) {
          const selection = document.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        } else {
          placeCaretAtEnd(rich);
        }
      }
      captureInlineSelection();
    });
    return true;
  };

  const renderCanvas = () => {
    if (!canvasRef) return;
    clearElementAnimationPreviewTimer();
    if (state.inlineEditElementId && inlineEditorRef) syncRichTextFromEditor(true);
    inlineEditorRef = null;
    inlineSelectionRange = null;
    lastNonCollapsedRange = null;
    clearInlineSelectionSnapshot();
    const slide = getActiveSlide();
    if (!slide) {
      canvasRef.innerHTML = "";
      return;
    }

    // 1. Garante IDs e propriedades válidas nos elementos antes de gerar o payload do monitor
    const orderedElements = [...slide.elements].sort((a, b) => {
      const zA = Number.isFinite(safe(a).z) ? a.z : 0;
      const zB = Number.isFinite(safe(b).z) ? b.z : 0;
      if (zA === zB) return 0;
      return zA - zB;
    });

    const sourceSlide = slide.sourceSlide || null;
    orderedElements.forEach((element, idx) => {
      if (!element.id) element.id = createId();
      syncElementAnimations(element, idx + 1);
      if (element.type === "text") {
        if (!element.richText && Array.isArray(element.richTextBlocks) && element.richTextBlocks.length) {
          element.richText = true;
        }
        if (isCompactSong()) {
          const slideIdx = Math.max(0, state.slides.findIndex((s) => s.id === slide.id));
          const isTitleEl = isLevitaTitleElement(element, slide);
          const themeDefaults = resolveLevitaThemeTextDefaults(
            slideIdx,
            state.slides.length,
            isTitleEl ? "title" : "lyrics"
          );
          const elementPlain = String(element.text || "").replace(/\u00a0/g, " ").trim();
          const blocksPlain = Array.isArray(element.richTextBlocks)
            ? String(buildPlainTextFromBlocks(element.richTextBlocks) || "").trim()
            : "";
          const explicitlyEmpty = state.sourceSong?.editedInLevita && element.source?.text?.text === "";
          if (!elementPlain && !blocksPlain && !explicitlyEmpty) {
            const fromSource =
              String(
                safe(element.source).plainText ||
                  safe(safe(element.source).text).text ||
                  safe(sourceSlide).plainText ||
                  safe(safe(sourceSlide).text).text ||
                  ""
              )
                .replace(/\u00a0/g, " ")
                .trim();
            const fallback =
              fromSource ||
              String(safe(state.sourceSong).lyrics || "")
                .replace(/\u00a0/g, " ")
                .trim();
            if (fallback) {
              element.text = fallback;
              element.richText = false;
              element.richTextBlocks = null;
              element.richTextHtml = "";
            }
          }
          if (!element.font) element.font = themeDefaults.font;
          element.size = resolveEditorFontSize(element.size, themeDefaults.size);
          if (!element.align) element.align = themeDefaults.align;
          if (!element.valign) element.valign = themeDefaults.valign;
          const resolvedColor = resolveElementColor(element.color, themeDefaults.color);
          if (!resolvedColor || resolvedColor.toLowerCase() === "#000000") {
            element.color = themeDefaults.color;
          }
        }
      }
    });

    // Modo de edição: palco sempre estático e com todos os textos/elementos visíveis
    const shouldAutoPlayCanvas = false;
    lastAnimatedCanvasKey = `${state.selectedSong?.key || ""}::${slide.id || ""}`;

    const payload = buildEditorProjectionPayload(slide, {
      target: "editor-canvas",
      animationIndex: undefined,
      editorAutoPlay: false
    });

    const wrapper = canvasRef.parentElement;
    const slideSize = getSlideSize(state.sourceSong, sourceSlide || slide);
    const renderer = getRenderer();
    const isLevitaRendered = payload?.mode === "levita" || payload?.mode === "levita+";
    const effectiveSizeSource = isLevitaRendered
      ? (payload?.themeMeta?.slideSize ||
         (Array.isArray(payload?.themeMeta?.louvorSlides) && payload.themeMeta.louvorSlides[0]?.slideSize) ||
         { cx: 1280, cy: 720, unit: "px" })
      : (payload?.slideSize || slideSize);
    const effectiveStageSlide = isLevitaRendered
      ? (Array.isArray(payload?.themeMeta?.louvorSlides) ? payload.themeMeta.louvorSlides[0] : null)
      : (payload?.slide || sourceSlide || slide);
    const canonicalSize = renderer?.resolveCanonicalSlideSize
      ? renderer.resolveCanonicalSlideSize(effectiveStageSlide, effectiveSizeSource)
      : normalizeSlideSize(effectiveSizeSource);
    const isEmu =
      safe(canonicalSize).unit === "emu" ||
      safe(canonicalSize).cx > 10000 ||
      safe(canonicalSize).cy > 10000;
    const slideWidthPx = safe(canonicalSize).cx
      ? isEmu
        ? Math.max(1, Math.round(720 * (canonicalSize.cx / canonicalSize.cy)))
        : Math.max(1, Math.round(canonicalSize.cx))
      : 1280;
    const slideHeightPx = safe(canonicalSize).cy
      ? isEmu
        ? 720
        : Math.max(1, Math.round(canonicalSize.cy))
      : 720;
    if (wrapper && slideWidthPx > 0 && slideHeightPx > 0) {
      const nextRatio = `${slideWidthPx} / ${slideHeightPx}`;
      const numericRatio = String(Math.round((slideWidthPx / slideHeightPx) * 100000) / 100000);
      wrapper.style.aspectRatio = nextRatio;
      wrapper.style.setProperty("--editor-stage-aspect", nextRatio);
      wrapper.style.setProperty("--editor-stage-ratio", numericRatio);
    }
    canvasRef.style.width = "100%";
    canvasRef.style.height = "100%";
    canvasRef.style.maxWidth = "100%";
    canvasRef.style.maxHeight = "100%";

    const needsDeferredScale = !canvasRef.clientWidth || !canvasRef.clientHeight;
    const fallbackScale =
      !needsDeferredScale
        ? Math.min(canvasRef.clientWidth / slideWidthPx, canvasRef.clientHeight / slideHeightPx)
        : 1;
    state.canvasScale = fallbackScale;

    // The editor renders the shared stage in its own document so the text box can be edited in place.
    let previewLayer = canvasRef.querySelector(":scope > .editor-preview-layer");
    if (!previewLayer) {
      canvasRef.innerHTML = "";
      previewLayer = document.createElement("div");
      previewLayer.className = "editor-preview-layer louvor-stage";
      previewLayer.style.pointerEvents = "none";
      canvasRef.appendChild(previewLayer);
    }

    let interactionLayer = canvasRef.querySelector(":scope > .editor-stage-interaction");
    if (!interactionLayer) {
      interactionLayer = document.createElement("div");
      interactionLayer.className = "editor-stage-interaction";
      canvasRef.appendChild(interactionLayer);
    }
    interactionLayer.innerHTML = "";
    const resolvedScale = Math.max(0.05, Number.isFinite(fallbackScale) ? fallbackScale : 1);
    interactionLayer.style.setProperty("--stage-virtual-w", `${slideWidthPx}px`);
    interactionLayer.style.setProperty("--stage-virtual-h", `${slideHeightPx}px`);
    interactionLayer.style.setProperty("--stage-scale", String(resolvedScale));
    if (typeof window.ResizeObserver === "function" && !canvasRef._levitaInteractionRO) {
      let interactionRoRaf = 0;
      const ro = new window.ResizeObserver(() => {
        if (interactionRoRaf) cancelAnimationFrame(interactionRoRaf);
        interactionRoRaf = requestAnimationFrame(() => {
          interactionRoRaf = 0;
          if (!canvasRef || !canvasRef.isConnected) return;
          syncInteractionLayerGeometry(canvasRef);
        });
      });
      ro.observe(canvasRef);
      canvasRef._levitaInteractionRO = ro;
      canvasRef._levitaInteractionRoCancel = () => {
        if (interactionRoRaf) {
          cancelAnimationFrame(interactionRoRaf);
          interactionRoRaf = 0;
        }
        ro.disconnect();
        delete canvasRef._levitaInteractionRO;
        delete canvasRef._levitaInteractionRoCancel;
      };
    }
    if (needsDeferredScale && typeof requestAnimationFrame === "function") {
      const targetLayer = interactionLayer;
      requestAnimationFrame(() => {
        if (!canvasRef || !canvasRef.isConnected || !targetLayer.isConnected) return;
        syncInteractionLayerGeometry(canvasRef);
      });
    }

    if (payload) {
      const options = {
        container: previewLayer,
        preview: true,
        staticPreview: !shouldAutoPlayCanvas,
        editorAutoPlay: shouldAutoPlayCanvas,
        disableAccessibilityOverlay: true,
        skipGlobalThemeLink: true
      };
      renderer?.renderProjection(payload, options);
      const activeText = orderedElements.find((element) => element.id === state.inlineEditElementId);
      if (activeText && !findStageObjectNode(getActiveStageViewport(canvasRef), activeText)) {
        renderer?.renderProjection({ ...payload, mode: "slide", template: "slide", assetBase: state.assetBase }, options);
      }
    }
    stageAnimStepState = { active: false, slideId: String(slide.id || ""), current: 0, max: 0 };
    updateEditorStepButtonLabel();

    // The overlay contains only controls for selecting, dragging and resizing stage objects.
    const stageViewport = getActiveStageViewport(canvasRef);
    state.canvasScale = resolvedScale;

    const overlay = document.createElement("div");
    overlay.className = "editor-overlay";
    overlay.style.pointerEvents = "auto";
    interactionLayer.appendChild(overlay);

    const guides = document.createElement("div");
    guides.className = "editor-guides";
    const guideX = document.createElement("div");
    guides.appendChild(guideX);
    const guideY = document.createElement("div");
    guides.appendChild(guideY);
    guideX.className = "editor-guide editor-guide--x";
    guideY.className = "editor-guide editor-guide--y";
    interactionLayer.appendChild(guides);
    guideXRef = guideX;
    guideYRef = guideY;

    // 4. Constrói apenas o chrome leve de interação (hitboxes transparentes, handles e contenteditable ativo)
    orderedElements.forEach((element) => {
      const stageNode = findStageObjectNode(stageViewport, element);

      const wrapper = document.createElement("div");
      wrapper.className = "editor-element";
      if (element.id === state.selectedElementId) {
        wrapper.classList.add("editor-element--selected");
      } else {
        wrapper.classList.add("editor-element--ghost");
      }
      wrapper.dataset.elementId = element.id;
      wrapper.dataset.elementType = element.type || "text";
      wrapper.style.left = `${element.x * 100}%`;
      wrapper.style.top = `${element.y * 100}%`;
      wrapper.style.width = `${element.w * 100}%`;
      wrapper.style.height = `${element.h * 100}%`;
      if (stageNode && (element.textRole === "marker" || /Brace$/.test(element.shape))) {
        const virtualWidth = parseFloat(stageViewport.style.width);
        const virtualHeight = parseFloat(stageViewport.style.height);
        if (virtualWidth && stageNode.style.left) {
          wrapper.style.left = (parseFloat(stageNode.style.left) * 100 / virtualWidth) + "%";
        }
        if (virtualHeight && stageNode.style.top && stageNode.style.height) {
          wrapper.style.top = (parseFloat(stageNode.style.top) * 100 / virtualHeight) + "%";
          wrapper.style.height = (parseFloat(stageNode.style.height) * 100 / virtualHeight) + "%";
        }
      }
      wrapper.style.zIndex = String(Number.isFinite(element.z) ? element.z : 0);
      const rotation = element.rotation || 0;
      if (rotation && element.type !== "image") {
        wrapper.style.transform = `rotate(${rotation}deg)`;
        wrapper.style.transformOrigin = "center center";
      }

      if (element.id === state.inlineEditElementId) activateInlineEditor(stageNode, element);

      if (element.type === "text" && !isThemeEditor && !isCustom) {
        const rawRole = String(
          element.textRole ||
            mapThemeRoleToTextRole(element.themeRole) ||
            (safe(element.source).role === "repeat" ? "marker" : "")
        ).toLowerCase();
        const roleMeta = rawRole.includes("title")
          ? { cls: "title", label: "TÍTULO" }
          : rawRole.includes("marker") || rawRole.includes("repeat")
            ? { cls: "marker", label: "MARCADOR" }
            : { cls: "lyrics", label: "LETRA" };
        const badge = document.createElement("span");
        const insideCls = Number(element.y || 0) < 0.06 ? " editor-role-badge--inside" : "";
        badge.className = `editor-role-badge editor-role-badge--${roleMeta.cls}${insideCls}`;
        badge.textContent = roleMeta.label;
        badge.setAttribute("aria-hidden", "true");
        wrapper.appendChild(badge);
      }

      ["nw", "n", "ne", "e", "se", "s", "sw", "w"].forEach((handle) => {
        const dot = document.createElement("span");
        dot.className = `editor-handle editor-handle--${handle}`;
        dot.dataset.handle = handle;
        wrapper.appendChild(dot);
      });

      overlay.appendChild(wrapper);
    });

    syncInteractionLayerGeometry(canvasRef);
  };

  const ELEMENT_TYPE_LABELS = {
    text: "Texto",
    image: "Imagem",
    shape: "Forma"
  };

  const renderLabels = () => {
    const slideLabel = getDom("slideLabel", "#editor-slide-label");
    const elementLabel = getDom("elementLabel", "#editor-element-label");
    const slideIndex = state.slides.findIndex((slide) => slide.id === state.activeSlideId);
    const totalSlides = state.slides.length;

    if (slideLabel) {
      slideLabel.textContent =
        slideIndex >= 0 ? `Slide ${slideIndex + 1} de ${totalSlides}` : "Sem slide";
    }
    if (elementLabel) {
      const element = getSelectedElement();
      const typeLabel = element
        ? element.timer
          ? "Relógio"
          : ELEMENT_TYPE_LABELS[String(element.type || "").toLowerCase()] || element.type
        : "";
      const rawRole = element && element.type === "text"
        ? String(
            element.textRole ||
              mapThemeRoleToTextRole(element.themeRole) ||
              (safe(element.source).role === "repeat" ? "marker" : "")
          ).toLowerCase()
        : "";
      const roleSuffix = !element || element.type !== "text"
        ? ""
        : rawRole.includes("title")
          ? " (Título)"
          : rawRole.includes("marker") || rawRole.includes("repeat")
            ? " (Marcador)"
            : " (Letra)";
      elementLabel.textContent = element
        ? `Elemento: ${typeLabel}${roleSuffix}`
        : (window.LevitaI18n?.t("editor.noElementSelected", "Nenhum elemento selecionado") ||
            "Nenhum elemento selecionado");
    }
  };

  // ============================================================================
  // Gerenciamento de Múltiplas Animações Ordenadas e Trajetórias (#20 e #22)
  // ============================================================================

  const ANIMATION_TYPE_LABELS = {
    none: "Nenhuma",
    fade: "Surgir suave",
    "fade-in": "Surgir (Fade)",
    "fade-out": "Sumir (Fade)",
    "slide-up": "Subir",
    "slide-down": "Descer",
    "slide-left": "Deslizar Esq.",
    "slide-right": "Deslizar Dir.",
    zoom: "Aproximar (Zoom)",
    "zoom-in": "Aproximar",
    "zoom-out": "Afastar",
    pop: "Saltar (Pop)",
    bounce: "Quicar",
    float: "Flutuar",
    pulse: "Pulsar",
    spin: "Girar",
    wipe: "Revelar (Wipe)",
    wave: "Onda / Senoidal",
    arc: "Arco",
    orbit: "Órbita",
    pendulum: "Pêndulo",
    path: "Trajetória Livre",
    "appear": "Aparecer",
    "disappear": "Desaparecer",
    "exit-fade": "Saída Suave",
    "exit-zoom": "Saída Zoom"
  };

  const getNextSlideAnimationOrder = (slide = getActiveSlide()) => {
    if (!slide || !Array.isArray(slide.elements)) return 1;
    let maxOrder = 0;
    slide.elements.forEach((el) => {
      const list = Array.isArray(safe(el).animations) ? el.animations : [];
      list.forEach((anim) => {
        const ord = Number(safe(anim).order || 0);
        if (Number.isFinite(ord) && ord > maxOrder) maxOrder = ord;
      });
    });
    return maxOrder + 1;
  };

  const getActiveElementAnimationStep = (element) => {
    if (!element) return normalizeElementAnimation("none", 1);
    const list = syncElementAnimations(element, 1);
    if (!list.length) {
      state.selectedAnimationIndex = 0;
      return normalizeElementAnimation("none", getNextSlideAnimationOrder());
    }
    const idx = clampNumber(
      Number.isFinite(Number(state.selectedAnimationIndex)) ? Number(state.selectedAnimationIndex) : 0,
      0,
      list.length - 1
    );
    state.selectedAnimationIndex = idx;
    return list[idx];
  };

  const renderElementAnimationsList = (element, disabled = false) => {
    const listEl = getDom("animList", "#editor-anim-list");
    if (!listEl) return;
    if (!element) {
      listEl.innerHTML = '<div class="text-xs text-slate-400 font-semibold py-1" style="font-size:0.75rem;">Selecione um elemento para configurar animações.</div>';
      return;
    }
    const list = syncElementAnimations(element, 1);
    if (!list.length) {
      listEl.innerHTML = '<div class="text-xs text-slate-400 font-semibold py-1" style="font-size:0.75rem;">Nenhuma animação ativa neste elemento.</div>';
      return;
    }
    const activeIdx = clampNumber(Number(state.selectedAnimationIndex) || 0, 0, list.length - 1);
    listEl.innerHTML = list
      .map((anim, idx) => {
        const isSelected = idx === activeIdx;
        const label = ANIMATION_TYPE_LABELS[anim.type] || anim.type;
        const triggerLabel =
          anim.trigger === "on-click"
            ? "Ao clicar"
            : anim.trigger === "after-previous"
              ? "Após ant."
              : anim.trigger === "with-previous"
                ? "Com ant."
                : "Ao entrar";
        const activeStyle = isSelected
          ? "border-color:#990000;background:#fef2f2;color:#7f1d1d;"
          : "border-color:#e2e8f0;background:#ffffff;color:#334155;";
        return `
          <div class="editor-anim-step flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg border text-xs cursor-pointer"
               style="${activeStyle}font-size:0.75rem;"
               data-anim-step-index="${idx}">
            <div class="flex items-center gap-1.5 min-w-0 flex-1">
              <span class="inline-flex items-center justify-center rounded px-1.5 py-0.5 font-black text-xs"
                    style="background:rgba(15,23,42,0.08);font-size:0.75rem;">#${anim.order || idx + 1}</span>
              <span class="font-bold truncate">${escapeHtml(label)}</span>
              <span class="text-xs text-slate-400" style="font-size:0.75rem;">(${escapeHtml(triggerLabel)} • ${anim.durationMs}ms)</span>
            </div>
            <div class="flex items-center gap-1">
              <button type="button" data-anim-step-action="up" data-anim-step-index="${idx}" ${disabled || idx === 0 ? "disabled" : ""}
                      class="px-1 py-0.5 rounded hover:bg-slate-100 text-slate-500" title="Subir ordem">↑</button>
              <button type="button" data-anim-step-action="down" data-anim-step-index="${idx}" ${disabled || idx === list.length - 1 ? "disabled" : ""}
                      class="px-1 py-0.5 rounded hover:bg-slate-100 text-slate-500" title="Descer ordem">↓</button>
              <button type="button" data-anim-step-action="remove" data-anim-step-index="${idx}" ${disabled ? "disabled" : ""}
                      class="px-1 py-0.5 rounded hover:bg-red-100 text-red-700 font-bold" title="Remover animação">&times;</button>
            </div>
          </div>
        `;
      })
      .join("");
  };

  const renderProperties = () => {
    const slide = getActiveSlide();
    const element = getSelectedElement();

    const transitionSelect = getDom("transitionSelect", "#editor-slide-transition, #editor-transition");
    if (transitionSelect) {
      transitionSelect.value = getTransitionType(safe(slide).transition);
    }
    const transitionDurationInput = getDom("transitionDuration", "#editor-transition-duration");
    if (transitionDurationInput) {
      const transSpec = normalizeSlideTransition(safe(slide).transition);
      transitionDurationInput.value = String(transSpec.durationMs || 350);
    }

    const songTitleInput = getDom("songTitle", "#editor-song-title");
    const songBpmInput = getDom("songBpm", "#editor-song-bpm");
    const fontSelect = getDom("fontSelect", "#editor-font");
    const sizeInput = getDom("fontSize", "#editor-font-size");
    const colorInput = getDom("colorInput", "#editor-color");
    const colorChip = getDom("colorChip", "#editor-color-chip");
    const colorGroup = getDom("colorGroup", "#editor-color-group");
    const boldToggle = getDom("boldToggle", "#editor-bold");
    const italicToggle = getDom("italicToggle", "#editor-italic");
    const uppercaseToggle = getDom("uppercaseToggle", "#editor-uppercase");
    const lineSpacingInput = getDom("lineSpacing", "#editor-line-spacing");
    const paragraphSpacingInput = getDom("paragraphSpacing", "#editor-paragraph-spacing");
    const rotationInput = getDom("rotation", "#editor-rotation");
    const zIndexInput = getDom("zIndex", "#editor-z-index");
    const alignSelect = getDom("alignSelect", "#editor-align");
    const valignSelect = getDom("valignSelect", "#editor-valign");
    const animationSelect = getDom("animationSelect", "#editor-animation");
    const animTriggerSelect = getDom("animTrigger", "#editor-anim-trigger");
    const animOrderInput = getDom("animOrder", "#editor-anim-order");
    const animDurationInput = getDom("animDuration", "#editor-anim-duration");
    const animDelayInput = getDom("animDelay", "#editor-anim-delay");
    const animLoopInput = getDom("animLoop", "#editor-anim-loop");
    const animAutoReverseInput = getDom("animAutoReverse", "#editor-anim-autoreverse");
    const animAmplitudeInput = getDom("animAmplitude", "#editor-anim-amplitude");
    const animCyclesInput = getDom("animCycles", "#editor-anim-cycles");
    const animPathInput = getDom("animPath", "#editor-anim-path");
    const animAddBtn = getDom("animAddBtn", "#editor-anim-add");
    const animPreviewBtn = getDom("animPreviewBtn", "#editor-preview-animation");
    const textRoleGroup = getDom("textRoleGroup", "#editor-text-role-group");
    const textRoleSelect = getDom("textRoleSelect", "#editor-text-role");
    const posX = getDom("posX", "#editor-pos-x");
    const posY = getDom("posY", "#editor-pos-y");
    const sizeW = getDom("sizeW", "#editor-size-w");
    const sizeH = getDom("sizeH", "#editor-size-h");
    const themeSelect = getDom("themeSelect", "#editor-theme");
    const timerControls = getDom("timerControls", "#timer-controls");
    const timerMode = getDom("timerMode", "#editor-timer-mode");
    const timerMinutes = getDom("timerMinutes", "#editor-timer-minutes");
    const timerSeconds = getDom("timerSeconds", "#editor-timer-seconds");

    const isText = element && element.type === "text";
    const levitaTitleLocked = false;
    const levitaLocked = isLevitaStyleLockedSong();
    const allowColor = element && (
      element.type === "text" ||
      (!levitaLocked && element.type === "shape")
    );
    const isInlineEditingCurrent =
      Boolean(inlineEditorRef) &&
      Boolean(isText) &&
      (state.inlineEditElementId === element?.id || state.lastInlineElementId === element?.id);
    const inlineSelectionStyle = isInlineEditingCurrent
      ? {
          bold: getInlineSelectionStyleValue("bold"),
          italic: getInlineSelectionStyleValue("italic"),
          underline: getInlineSelectionStyleValue("underline"),
          color: getInlineSelectionColorValue()
        }
      : null;
    const resolvedDisplayColor = !allowColor
      ? "#ffffff"
      : element && element.type === "shape" && isStrokeOnlyShapeName(element.shape)
        ? element.stroke || "#ffffff"
        : (safe(inlineSelectionStyle).color || element.color || "#ffffff");
    const allowTextRole = Boolean(isText);

    if (songTitleInput) {
      songTitleInput.disabled = !state.selectedSong;
      songTitleInput.value = safe(state.selectedSong).title || safe(state.sourceSong).title || "";
    }
    const finalStyleSelect = getDom("finalStyleSelect", "#editor-levita-plus-final");
    const finalPreviewButton = getDom("finalPreviewButton", "#editor-levita-plus-final-preview");
    if (finalStyleSelect) {
      finalStyleSelect.disabled = !state.selectedSong || !state.sourceSong;
      finalStyleSelect.value = window.LevitaPlusSteps?.getFinalStyle?.(state.sourceSong) || "special";
    }
    if (finalPreviewButton) finalPreviewButton.disabled = !state.sourceSong || !state.slides.length;
    if (songBpmInput) {
      const bpmSource =
        safe(state.sourceSong).bpm ??
        safe(state.selectedSong).bpm ??
        60;
      const bpm = normalizeSongBpm(bpmSource);
      songBpmInput.disabled = !state.selectedSong || isThemeEditor || isCustom;
      songBpmInput.value = String(bpm);
    }
    if (fontSelect) {
      fontSelect.disabled = !isText || levitaLocked;
      if (isText && element.font && ensureFontOption(element.font)) {
        updateFontList();
      }
      const normalizedFont = isText ? resolveEditorFontName(element.font) : "";
      fontSelect.value = isText ? (normalizedFont || state.fonts[0]) : state.fonts[0];
    }
    if (sizeInput) {
      sizeInput.disabled = !isText || levitaLocked;
      sizeInput.value = isText ? element.size : "";
    }
    if (colorGroup) {
      colorGroup.classList.toggle("hidden", !allowColor);
    }
    if (colorInput) {
      colorInput.disabled = !allowColor;
      colorInput.value = resolvedDisplayColor;
    }
    if (colorChip) {
      colorChip.style.background = resolvedDisplayColor;
    }
    if (boldToggle) {
      boldToggle.disabled = !isText || levitaTitleLocked || levitaLocked;
      boldToggle.classList.toggle(
        "is-active",
        typeof safe(inlineSelectionStyle).bold === "boolean"
          ? Boolean(inlineSelectionStyle.bold)
          : Boolean(safe(element).bold)
      );
    }
    if (italicToggle) {
      italicToggle.disabled = !isText || levitaTitleLocked || levitaLocked;
      italicToggle.classList.toggle(
        "is-active",
        typeof safe(inlineSelectionStyle).italic === "boolean"
          ? Boolean(inlineSelectionStyle.italic)
          : Boolean(safe(element).italic)
      );
    }
    if (uppercaseToggle) {
      uppercaseToggle.disabled = !isText || levitaLocked;
      uppercaseToggle.classList.toggle("is-active", Boolean(safe(element).uppercase));
    }
    if (lineSpacingInput) {
      const spacing =
        safe(element).lineSpacing ||
        (safe(element).richTextBlocks &&
          safe(element).richTextBlocks[0] &&
          safe(element).richTextBlocks[0].lineSpacing) ||
        null;
      lineSpacingInput.disabled = !isText || levitaLocked;
      lineSpacingInput.value = isText ? spacingToValue(spacing) : "";
    }
    if (paragraphSpacingInput) {
      const spacing =
        safe(element).paragraphSpacing ||
        (safe(element).richTextBlocks &&
          safe(element).richTextBlocks[0] &&
          safe(element).richTextBlocks[0].spaceAfter) ||
        null;
      paragraphSpacingInput.disabled = !isText || levitaLocked;
      paragraphSpacingInput.value = isText ? spacingToValue(spacing) : "";
    }
    if (rotationInput) {
      rotationInput.disabled = !element || levitaLocked;
      rotationInput.value = element ? Math.round(element.rotation || 0) : "";
    }
    if (zIndexInput) {
      zIndexInput.disabled = !element || levitaLocked;
      zIndexInput.value = element ? Math.round(element.z || 0) : "";
    }
    if (alignSelect) {
      alignSelect.disabled = !isText || levitaLocked;
      alignSelect.value = isText ? element.align : "center";
    }
    if (valignSelect) {
      valignSelect.disabled = !isText || levitaLocked;
      valignSelect.value = isText ? (element.valign || "flex-start") : "flex-start";
    }
    if (textRoleGroup) {
      textRoleGroup.classList.toggle("hidden", !allowTextRole);
    }
    if (textRoleSelect) {
      textRoleSelect.disabled = !allowTextRole;
      if (allowTextRole) {
        const currentRole =
          safe(element).textRole || mapThemeRoleToTextRole(safe(element).themeRole);
        textRoleSelect.value = currentRole || "";
      } else {
        textRoleSelect.value = "";
      }
    }

    // Sincroniza controles de animação (simples e múltiplas ordenadas / trajetórias)
    const activeAnim = getActiveElementAnimationStep(element);
    const hasAnimElement = Boolean(element && !levitaLocked);
    const hasActiveAnimStep = Boolean(hasAnimElement && activeAnim.type && activeAnim.type !== "none");
    if (animationSelect) {
      animationSelect.disabled = !hasAnimElement;
      if (cachedAnimOptionSelect !== animationSelect || !cachedAnimOptionValues) {
        cachedAnimOptionSelect = animationSelect;
        cachedAnimOptionValues = new Set(Array.from(animationSelect.options || []).map((opt) => opt.value));
      }
      const desiredType = activeAnim.type || "none";
      if (cachedAnimOptionValues.has(desiredType)) {
        animationSelect.value = desiredType;
      } else if (desiredType === "fade" && cachedAnimOptionValues.has("fade-in")) {
        animationSelect.value = "fade-in";
      } else if (desiredType === "zoom" && cachedAnimOptionValues.has("zoom-in")) {
        animationSelect.value = "zoom-in";
      } else {
        animationSelect.value = "none";
      }
    }
    if (animTriggerSelect) {
      animTriggerSelect.disabled = !hasActiveAnimStep;
      animTriggerSelect.value = activeAnim.trigger || "on-enter";
    }
    if (animOrderInput) {
      animOrderInput.disabled = !hasActiveAnimStep;
      animOrderInput.value = hasActiveAnimStep ? String(activeAnim.order || 1) : "";
    }
    if (animDurationInput) {
      animDurationInput.disabled = !hasActiveAnimStep;
      animDurationInput.value = hasActiveAnimStep ? String(activeAnim.durationMs || 500) : "500";
    }
    if (animDelayInput) {
      animDelayInput.disabled = !hasActiveAnimStep;
      animDelayInput.value = hasActiveAnimStep ? String(activeAnim.delayMs || 0) : "0";
    }
    if (animLoopInput) {
      animLoopInput.disabled = !hasActiveAnimStep;
      if (animLoopInput.type === "checkbox") {
        animLoopInput.checked = Boolean(activeAnim.loop);
      } else {
        animLoopInput.classList.toggle("is-active", Boolean(activeAnim.loop));
        animLoopInput.setAttribute("aria-pressed", activeAnim.loop ? "true" : "false");
      }
    }
    if (animAutoReverseInput) {
      animAutoReverseInput.disabled = !hasActiveAnimStep;
      if (animAutoReverseInput.type === "checkbox") {
        animAutoReverseInput.checked = Boolean(activeAnim.autoReverse);
      } else {
        animAutoReverseInput.classList.toggle("is-active", Boolean(activeAnim.autoReverse));
        animAutoReverseInput.setAttribute("aria-pressed", activeAnim.autoReverse ? "true" : "false");
      }
    }
    if (animAmplitudeInput) {
      animAmplitudeInput.disabled = !hasActiveAnimStep;
      animAmplitudeInput.value = String(activeAnim.amplitude ?? 40);
    }
    if (animCyclesInput) {
      animCyclesInput.disabled = !hasActiveAnimStep;
      animCyclesInput.value = String(activeAnim.cycles ?? 2);
    }
    if (animPathInput) {
      animPathInput.disabled = !hasActiveAnimStep;
      animPathInput.value = String(activeAnim.path || "");
    }
    if (animAddBtn) {
      animAddBtn.disabled = !hasAnimElement;
    }
    if (animPreviewBtn) {
      animPreviewBtn.disabled = !slide;
    }
    const animStepBtn = getDom("animStepBtn", "#editor-step-animation");
    const animSlideClickBtn = getDom("animSlideClickBtn", "#editor-anim-slide-click");
    const animSlideAutoBtn = getDom("animSlideAutoBtn", "#editor-anim-slide-auto");
    const hasAnySlideAnim = Boolean(
      slide &&
        Array.isArray(slide.elements) &&
        slide.elements.some((el) =>
          (Array.isArray(el.animations) ? el.animations : [el.animation]).some(
            (a) => getAnimationType(a) !== "none"
          )
        )
    );
    if (animStepBtn) animStepBtn.disabled = !slide || !hasAnySlideAnim;
    if (animSlideClickBtn) animSlideClickBtn.disabled = !slide || !hasAnySlideAnim || levitaLocked;
    if (animSlideAutoBtn) animSlideAutoBtn.disabled = !slide || !hasAnySlideAnim || levitaLocked;
    renderElementAnimationsList(element, !hasAnimElement);

    const deleteElementBtn = getDom("deleteElementBtn", "#editor-delete-element-btn");
    if (deleteElementBtn) {
      deleteElementBtn.disabled = !element || levitaLocked || levitaTitleLocked;
    }
    const openAnimPanelBtn = getDom("openAnimPanelBtn", "#editor-open-anim-panel");
    if (openAnimPanelBtn) {
      openAnimPanelBtn.disabled = !hasAnimElement;
    }

    if (themeSelect) {
      themeSelect.value = normalizeThemeId(state.customThemeId, DEFAULT_THEME_ID);
    }
    if (timerControls) {
      const hasTimer = Boolean(safe(element).timer);
      timerControls.classList.toggle("hidden", !hasTimer);
      if (hasTimer) {
        if (timerMode) timerMode.value = element.timer.mode || "clock";
        const totalSeconds = Number(element.timer.seconds || 0);
        if (timerMinutes) timerMinutes.value = Math.max(0, Math.floor(totalSeconds / 60));
        if (timerSeconds) timerSeconds.value = Math.max(0, totalSeconds % 60);
      }
    }
    if (posX) {
      posX.disabled = !element || levitaLocked;
      posX.value = element ? Math.round(element.x * 100) : "";
    }
    if (posY) {
      posY.disabled = !element || levitaLocked;
      posY.value = element ? Math.round(element.y * 100) : "";
    }
    if (sizeW) {
      sizeW.disabled = !element || levitaLocked;
      sizeW.value = element ? Math.round(element.w * 100) : "";
    }
    if (sizeH) {
      sizeH.disabled = !element || levitaLocked;
      sizeH.value = element ? Math.round(element.h * 100) : "";
    }
  };

  const updateHistoryButtons = () => {
    const undoBtn = getDom("undoBtn", "#editor-undo-btn");
    const redoBtn = getDom("redoBtn", "#editor-redo-btn");
    if (undoBtn) {
      undoBtn.disabled = historyState.undoStack.length === 0 && !historyState.hasPendingEdit;
    }
    if (redoBtn) redoBtn.disabled = historyState.redoStack.length === 0;
  };

  const makeLeanSlideSnapshot = (slide) => {
    if (!slide || typeof slide !== "object") {
      return { id: "", json: JSON.stringify(slide) };
    }
    const leanElements = Array.isArray(slide.elements)
      ? slide.elements.map((el) => {
          if (!el || typeof el !== "object") return el;
          const { source, ...rest } = el;
          return rest;
        })
      : slide.elements;
    return {
      id: String(slide.id || ""),
      json: JSON.stringify({ ...slide, elements: leanElements })
    };
  };

  // Structural-sharing snapshot: only re-serializes active/dirty slides and reuses
  // unchanged immutable slide snapshot objects across up to MAX_HISTORY_ENTRIES entries.
  const captureHistorySnapshot = ({ forceAll = false } = {}) => {
    const slides = Array.isArray(state.slides) ? state.slides : [];
    const prevEntry = historyState.currentEntry;
    const prevById = new Map();
    if (prevEntry && Array.isArray(prevEntry.slides)) {
      for (let i = 0; i < prevEntry.slides.length; i += 1) {
        const snap = prevEntry.slides[i];
        if (snap && snap.id) prevById.set(snap.id, snap);
      }
    }
    const activeId = String(state.activeSlideId || "");
    const nextSlides = new Array(slides.length);
    let slidesChanged = !prevEntry || prevEntry.slides.length !== slides.length;

    for (let i = 0; i < slides.length; i += 1) {
      const slide = slides[i];
      const slideId = String(slide?.id || "");
      const prevSnap = prevById.get(slideId) || null;
      const shouldCheck =
        forceAll ||
        !prevSnap ||
        slideId === activeId ||
        historyDirtySlideIds.has(slideId) ||
        historyState.structureDirty;
      if (!shouldCheck) {
        nextSlides[i] = prevSnap;
        if (prevEntry && prevEntry.slides[i] !== prevSnap) slidesChanged = true;
        continue;
      }
      const fresh = makeLeanSlideSnapshot(slide);
      if (prevSnap && prevSnap.json === fresh.json) {
        nextSlides[i] = prevSnap;
        if (prevEntry && prevEntry.slides[i] !== prevSnap) slidesChanged = true;
      } else {
        nextSlides[i] = fresh;
        slidesChanged = true;
      }
    }

    const entry = {
      slides: nextSlides,
      activeSlideId: activeId,
      selectedElementId: String(state.selectedElementId || "")
    };
    return { entry, slidesChanged };
  };

  const buildDraftExtrasJson = () => {
    const slides = Array.isArray(state.slides) ? state.slides : [];
    const slideExtras = new Array(slides.length);
    for (let i = 0; i < slides.length; i += 1) {
      const slide = slides[i];
      slideExtras[i] = {
        id: slide?.id || "",
        transition: slide?.transition || null,
        signGloss: slide?.signGloss ?? slide?.sourceSlide?.signGloss ?? ""
      };
    }
    const parts = [
      slideExtras,
      state.sourceSong?.title || state.selectedSong?.title || "",
      state.sourceSong?.bpm ?? state.selectedSong?.bpm ?? 60,
      state.sourceSong?.levitaPlus || null
    ];
    if (isCustom) {
      parts.push(state.customThemeId || state.sourceSong?.themeId || "");
    }
    return JSON.stringify(parts);
  };

  const readSongDraft = (entry = historyState.currentEntry || captureHistorySnapshot().entry) => ({
    slideSnaps: entry && Array.isArray(entry.slides) ? entry.slides : [],
    extrasJson: buildDraftExtrasJson()
  });

  const isDraftMatchingSaved = (draftEntry) => {
    if (!savedSongDraft) return true;
    if (buildDraftExtrasJson() !== savedSongDraft.extrasJson) return false;
    const savedSnaps = savedSongDraft.slideSnaps;
    const curSnaps = draftEntry && Array.isArray(draftEntry.slides) ? draftEntry.slides : [];
    if (curSnaps.length !== savedSnaps.length) return false;
    for (let i = 0; i < curSnaps.length; i += 1) {
      const a = curSnaps[i];
      const b = savedSnaps[i];
      if (a === b) continue;
      if (!a || !b || a.id !== b.id || a.json !== b.json) return false;
    }
    return true;
  };

  const updateSongDraftStatus = (hasPendingInput = false, entryOverride = null) => {
    const draftEntry =
      entryOverride ||
      (historyState.hasPendingEdit || historyState.structureDirty || historyDirtySlideIds.size
        ? captureHistorySnapshot().entry
        : historyState.currentEntry || captureHistorySnapshot().entry);
    const dirty =
      savedSongDraft !== null &&
      (themeOtherSectionDirty || hasPendingInput || !isDraftMatchingSaved(draftEntry));
    if (dirty === songDraftDirty) return;
    songDraftDirty = dirty;
    const status = getDom("draftStatus", "#editor-song-draft-status");
    if (status) status.hidden = !dirty;
    window.pywebview?.api?.set_louvor_editor_dirty?.(dirty)?.catch(() => {});
  };

  const resetHistoryBaseline = () => {
    if (historyState.timer) {
      clearTimeout(historyState.timer);
      historyState.timer = null;
    }
    historyDirtySlideIds.clear();
    historyState.structureDirty = false;
    historyState.hasPendingEdit = false;
    historyState.undoStack = [];
    historyState.redoStack = [];
    historyState.currentEntry = captureHistorySnapshot({ forceAll: true }).entry;
    updateHistoryButtons();
  };

  const commitHistorySnapshot = () => {
    if (historyState.isRestoring || !Array.isArray(state.slides) || !state.slides.length) return;
    const { entry, slidesChanged } = captureHistorySnapshot();
    historyDirtySlideIds.clear();
    historyState.structureDirty = false;
    historyState.hasPendingEdit = false;
    updateSongDraftStatus(
      Boolean(inlineEditorRef && inlineEditorRef.innerHTML !== lastSyncedInlineHtml),
      entry
    );
    if (!historyState.currentEntry) {
      historyState.currentEntry = entry;
      updateHistoryButtons();
      return;
    }
    if (!slidesChanged) {
      historyState.currentEntry = entry;
      updateHistoryButtons();
      return;
    }
    historyState.undoStack.push(historyState.currentEntry);
    if (historyState.undoStack.length > historyState.maxEntries) {
      historyState.undoStack.shift();
    }
    historyState.redoStack = [];
    historyState.currentEntry = entry;
    updateHistoryButtons();
  };

  const scheduleHistoryCapture = () => {
    if (historyState.isRestoring || dragState) return;
    historyState.hasPendingEdit = true;
    if (historyState.timer) clearTimeout(historyState.timer);
    historyState.timer = setTimeout(() => {
      historyState.timer = null;
      if (!historyState.isRestoring && !dragState) {
        commitHistorySnapshot();
      }
    }, HISTORY_CAPTURE_DEBOUNCE_MS);
    updateHistoryButtons();
  };

  const rehydrateRestoredSlide = (slide) => {
    if (slide?.sourceSlide && Array.isArray(slide.sourceSlide.objects) && Array.isArray(slide.elements)) {
      const objById = new Map();
      const objects = slide.sourceSlide.objects;
      for (let i = 0; i < objects.length; i += 1) {
        const o = objects[i];
        if (o && o.id) objById.set(String(o.id), o);
      }
      for (let i = 0; i < slide.elements.length; i += 1) {
        const el = slide.elements[i];
        if (el?.id && objById.has(String(el.id))) {
          el.source = objById.get(String(el.id));
        }
      }
    }
    return slide;
  };

  const applyHistorySnapshot = (targetEntry) => {
    if (!targetEntry || !Array.isArray(targetEntry.slides)) return;
    if (historyState.timer) {
      clearTimeout(historyState.timer);
      historyState.timer = null;
    }
    historyState.isRestoring = true;
    try {
      state.inlineEditElementId = "";
      inlineEditorRef = null;
      inlineSelectionRange = null;
      lastNonCollapsedRange = null;
      lastSelectionOffsets = null;
      lastSelectionElementId = "";
      lastSelectionText = "";
      clearInlineSelectionSnapshot();

      const prevEntry = historyState.currentEntry;
      const prevSnapById = new Map();
      const liveSlideById = new Map();
      if (prevEntry && Array.isArray(prevEntry.slides)) {
        for (let i = 0; i < prevEntry.slides.length; i += 1) {
          const snap = prevEntry.slides[i];
          if (snap && snap.id) prevSnapById.set(snap.id, snap);
        }
      }
      for (let i = 0; i < state.slides.length; i += 1) {
        const slide = state.slides[i];
        if (slide && slide.id) liveSlideById.set(String(slide.id), slide);
      }

      const prevOrder = state.slides.map((s) => String(s?.id || "")).join("|");
      const nextSlides = new Array(targetEntry.slides.length);
      for (let i = 0; i < targetEntry.slides.length; i += 1) {
        const snap = targetEntry.slides[i];
        const prevSnap = prevSnapById.get(snap.id);
        const liveSlide = liveSlideById.get(snap.id);
        if (prevSnap && prevSnap === snap && liveSlide) {
          nextSlides[i] = liveSlide;
        } else {
          const restored = rehydrateRestoredSlide(JSON.parse(snap.json));
          nextSlides[i] = restored;
          markThumbnailDirty(restored);
        }
      }

      state.slides = nextSlides;
      const nextOrder = state.slides.map((s) => String(s?.id || "")).join("|");
      if (prevOrder !== nextOrder) {
        lastSlidesStripSignature = "";
      }
      state.activeSlideId = targetEntry.activeSlideId || state.slides[0]?.id || "";
      state.selectedElementId = targetEntry.selectedElementId || "";
      if (state.sourceSong) {
        state.sourceSong.slides = state.slides.map((slide) => slide.sourceSlide || createSourceSlide());
        state.sourceSong.editedInLevita = true;
      }
      historyDirtySlideIds.clear();
      historyState.structureDirty = false;
      historyState.hasPendingEdit = false;
      historyState.currentEntry = targetEntry;
      render();
      updateSelectedSongSlideCount();
      updateSongDraftStatus(false, targetEntry);
    } finally {
      historyState.isRestoring = false;
      updateHistoryButtons();
    }
  };

  const flushPendingHistoryCapture = () => {
    if (historyState.timer) {
      clearTimeout(historyState.timer);
      historyState.timer = null;
      commitHistorySnapshot();
    } else if (historyState.hasPendingEdit || historyState.structureDirty || historyDirtySlideIds.size) {
      commitHistorySnapshot();
    }
  };

  const performUndo = () => {
    if (state.inlineEditElementId && inlineEditorRef) {
      commitInlineEditNow(true);
    }
    flushPendingHistoryCapture();
    if (!historyState.undoStack.length) return;
    const prevEntry = historyState.undoStack.pop();
    if (historyState.currentEntry) {
      historyState.redoStack.push(historyState.currentEntry);
      if (historyState.redoStack.length > historyState.maxEntries) {
        historyState.redoStack.shift();
      }
    }
    applyHistorySnapshot(prevEntry);
  };

  const performRedo = () => {
    if (state.inlineEditElementId && inlineEditorRef) {
      commitInlineEditNow(true);
    }
    flushPendingHistoryCapture();
    if (!historyState.redoStack.length) return;
    const nextEntry = historyState.redoStack.pop();
    if (historyState.currentEntry) {
      historyState.undoStack.push(historyState.currentEntry);
      if (historyState.undoStack.length > historyState.maxEntries) {
        historyState.undoStack.shift();
      }
    }
    applyHistorySnapshot(nextEntry);
  };

  const render = () => {
    renderSlides();
    try {
      renderCanvas();
    } catch (error) {
      console.warn("renderCanvas failed", error);
    }
    renderLabels();
    try {
      renderProperties();
    } catch (error) {
      console.warn("renderProperties failed", error);
    }
    if (state.activeSidebarTab === "accessibility") {
      try {
        renderEditorAccessibilityPanel();
        accessibilityPanelDirty = false;
      } catch (error) {
        console.warn("renderEditorAccessibilityPanel failed", error);
      }
    } else {
      accessibilityPanelDirty = true;
    }

    syncLivePreview();
    scheduleHistoryCapture();
  };

  const flushLivePreview = () => {
    if (livePreviewTimer) {
      clearTimeout(livePreviewTimer);
      livePreviewTimer = 0;
    }
    if (!window.__levitaAllowLivePreview) return;
    if (!window.pywebview?.api?.sync_preview_to_projection) return;

    const slide = getActiveSlide();
    if (!slide) return;

    const payload = buildEditorProjectionPayload(slide, {
      target: "editor-live",
      animationIndex: undefined
    });
    if (!payload) return;

    window.pywebview.api.sync_preview_to_projection(payload);
  };

  const syncLivePreview = () => {
    if (!window.__levitaAllowLivePreview) return;
    if (!window.pywebview?.api?.sync_preview_to_projection) return;
    if (livePreviewTimer) clearTimeout(livePreviewTimer);
    livePreviewTimer = setTimeout(() => {
      livePreviewTimer = 0;
      flushLivePreview();
    }, LIVE_PREVIEW_DEBOUNCE_MS);
  };

  const syncRichTextFromEditor = (immediate = false) => {
    clearTimeout(richSyncTimer);
    richSyncTimer = null;
    const slide = getActiveSlide();
    const targetId = state.inlineEditElementId || state.selectedElementId;
    const element = slide
      ? slide.elements.find((item) => item.id === targetId) || null
      : null;
    if (!slide || !element || element.type !== "text") return;
    const editor = inlineEditorRef;
    if (!editor) return;
    const apply = () => {
      richSyncTimer = null;
      if (inlineEditorRef !== editor || getActiveSlide() !== slide) return;
      const html = editor.innerHTML;
      if (html === lastSyncedInlineHtml) return;
      lastSyncedInlineHtml = html;
      element.richText = true;
      const inlineScale = Number(editor.dataset.effectiveScale || getInlineEditorScale());
      const blocks = parseRichTextBlocksFromHtml(
        html,
        element.align,
        inlineScale,
        element.richTextBlocks || [],
        element
      );
      element.richTextHtml = "";
      element.richTextBlocks = blocks;
      element.text = buildPlainTextFromBlocks(blocks);
      if (state.sourceSong) {
        state.sourceSong.editedInLevita = true;
      }
      syncElementToSourceIfAllowed(element, slide, true);
      if (slide.sourceSlide) slide.sourceSlide.plainText = buildPlainText(slide.sourceSlide);
      updateSongDraftStatus();
    };
    if (immediate) {
      apply();
      return;
    }
    richSyncTimer = setTimeout(apply, 180);
  };

  const commitInlineEditNow = (close = true) => {
    if (!state.inlineEditElementId || !inlineEditorRef) return false;
    const slide = getActiveSlide();
    if (!slide) return false;
    const prevSelected = state.selectedElementId;
    state.selectedElementId = state.inlineEditElementId;
    try {
      syncRichTextFromEditor(true);
    } finally {
      state.selectedElementId = prevSelected;
    }
    if (close) {
      state.inlineEditElementId = "";
      inlineEditorRef = null;
      inlineSelectionRange = null;
      lastNonCollapsedRange = null;
      lastSelectionOffsets = null;
      lastSelectionElementId = "";
      lastSelectionText = "";
      state.inlineEditHtml = "";
      clearInlineSelectionSnapshot();
      // Re-renderiza o palco unificado imediatamente para restaurar o nó [data-object-id] com fitTextToBounds
      renderCanvas();
      const thumbnail = rootRef?.querySelector(
        `[data-slide-id="${escapeCssId(slide.id)}"] .editor-slide-thumb__preview`
      );
      if (thumbnail?.firstElementChild) renderSlideThumbnail(thumbnail, slide);
      renderProperties();
      if (historyState.timer) {
        clearTimeout(historyState.timer);
        historyState.timer = null;
      }
      commitHistorySnapshot();
    }
    return true;
  };

  const updateFontList = () => {
    const select = getDom("fontSelect", "#editor-font");
    if (!select) return;
    select.innerHTML = state.fonts
      .map((font) => `<option value="${font}">${font}</option>`)
      .join("");
  };

  const selectSlide = (slideId) => {
    if (!slideId) return;
    commitInlineEditNow(true);
    state.activeSlideId = slideId;
    state.selectedElementId = "";
    state.inlineEditElementId = "";
    state.selectedAnimationIndex = 0;
    render();
    if (rootRef && typeof rootRef._levitaSyncOpenPreview === "function") {
      rootRef._levitaSyncOpenPreview();
    }
  };

  const selectElement = (elementId, selectionOnly = false) => {
    const nextId = elementId || "";
    if (state.inlineEditElementId && state.inlineEditElementId !== nextId) {
      commitInlineEditNow(true);
    }
    if (state.selectedElementId !== nextId) {
      state.selectedAnimationIndex = 0;
    }
    state.selectedElementId = nextId;
    if (!nextId) {
      state.inlineEditElementId = "";
      lastSelectionOffsets = null;
      lastSelectionElementId = "";
      lastSelectionText = "";
    }
    if (selectionOnly) {
      canvasRef.querySelectorAll(".editor-element").forEach((wrapper) => {
        const selected = wrapper.dataset.elementId === nextId;
        wrapper.classList.toggle("editor-element--selected", selected);
        wrapper.classList.toggle("editor-element--ghost", !selected);
      });
      renderLabels();
      renderProperties();
    } else {
      render();
    }
  };

  const addSlide = () => {
    const active = getActiveSlide();
    const inheritedBg =
      safe(active).background ||
      safe(safe(active).sourceSlide).background ||
      safe(state.slides[0]).background ||
      safe(safe(state.slides[0]).sourceSlide).background ||
      (!isThemeEditor && !isCustom ? { type: "solid", color: "#0b1f34", alpha: 1 } : null);
    const sourceSlide = createSourceSlide();
    if (inheritedBg) sourceSlide.background = clonePlain(inheritedBg);
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
      const sourceSlides = Array.isArray(state.sourceSong.slides)
        ? state.sourceSong.slides
        : [];
      sourceSlides.push(sourceSlide);
      state.sourceSong.slides = sourceSlides;
    }
    const slide = createSlide(sourceSlide);
    state.slides.push(slide);
    historyState.structureDirty = true;
    lastSlidesStripSignature = "";
    selectSlide(slide.id);
    updateSelectedSongSlideCount();
  };

  const duplicateSlide = () => {
    const slide = getActiveSlide();
    if (!slide) return;
    const sourceSong = state.sourceSong || {};
    const compactSong = isCompactSong(sourceSong);
    const forceLevitaSong =
      Boolean(sourceSong?.forceLevita) ||
      compactSong ||
      (Array.isArray(sourceSong?.tags) &&
        sourceSong.tags.some((tag) => String(tag || "").toUpperCase() === "LEVITA"));
    let sourceClone = null;
    if (compactSong && slide.sourceSlide && Array.isArray(slide.sourceSlide.objects) && slide.sourceSlide.objects.length) {
      (slide.elements || []).forEach((el) => syncElementToSourceIfAllowed(el, slide, true));
      sourceClone = clonePlain(slide.sourceSlide);
    } else if (!isThemeEditor && !isCustom && slide.sourceSlide && Array.isArray(slide.sourceSlide.objects) && slide.sourceSlide.objects.length) {
      sourceClone = clonePlain(slide.sourceSlide);
    } else {
      sourceClone = buildSourceSlideFromElements(
        slide,
        slide.sourceSlide || createSourceSlide(),
        state.slideSize
      );
    }
    if (Array.isArray(sourceClone.objects)) {
      sourceClone.objects = sourceClone.objects.map((obj) => (obj ? { ...obj, id: createId() } : obj));
    }
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
      const sourceSlides = Array.isArray(state.sourceSong.slides)
        ? state.sourceSong.slides
        : [];
      sourceSlides.push(sourceClone);
      state.sourceSong.slides = sourceSlides;
    }
    const slideFallbackText = String(
      safe(sourceClone).plainText || safe(safe(sourceClone).text).text || ""
    ).trim();
    const cloned = convertSourceSlideToEditor(sourceClone, state.slideSize, state.assetBase, {
      forceLevita: forceLevitaSong,
      slideIndex: Math.max(0, state.slides.length),
      songTitle: sourceSong?.title || "",
      songLyrics: sourceSong?.lyrics || "",
      slideFallbackText,
      preserveSource: compactSong,
      dedupeLines: !compactSong && !isThemeEditor && !isCustom,
      removeTitleFromLyrics: false,
      injectTitleElement: true
    });
    if (slide.themeRole && !cloned.themeRole) {
      cloned.themeRole = slide.themeRole;
    }
    state.slides.push(cloned);
    historyState.structureDirty = true;
    lastSlidesStripSignature = "";
    selectSlide(cloned.id);
    updateSelectedSongSlideCount();
  };

  const deleteSlide = async () => {
    const slideIndex = state.slides.findIndex((slide) => slide.id === state.activeSlideId);
    if (slideIndex < 0) return;
    if (state.slides.length <= 1) {
      showToast(
        window.LevitaI18n?.t("editor.cannotDeleteLastSlide", "Não é possível excluir o único slide.") ||
          "Não é possível excluir o único slide.",
        "info"
      );
      return;
    }
    const confirmed = await window.LevitaConfirmModal.confirm({
      title: "Excluir slide",
      message: "Tem certeza que deseja excluir este slide?",
      confirmLabel: "Excluir",
      cancelLabel: "Cancelar",
      danger: true
    });
    if (!confirmed) return;
    const currentIndex = state.slides.findIndex((slide) => slide.id === state.activeSlideId);
    if (currentIndex < 0 || state.slides.length <= 1) return;
    const removed = state.slides[currentIndex];
    state.slides.splice(currentIndex, 1);
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
    }
    if (safe(removed).sourceSlide && safe(state.sourceSong).slides) {
      const sourceIndex = state.sourceSong.slides.indexOf(removed.sourceSlide);
      if (sourceIndex >= 0) {
        state.sourceSong.slides.splice(sourceIndex, 1);
      }
    }
    const next = state.slides[currentIndex] || state.slides[currentIndex - 1];
    state.activeSlideId = next ? next.id : "";
    state.selectedElementId = "";
    historyState.structureDirty = true;
    lastSlidesStripSignature = "";
    render();
    updateSelectedSongSlideCount();
  };

  const updateSelectedSongSlideCount = () => {
    if (!state.selectedSong) return;
    const count = state.slides.length;
    state.selectedSong.slideCount = count;
    const key = state.selectedSong.key;
    if (key) {
      const entry = state.library.find((item) => item.key === key);
      if (entry) entry.slideCount = count;
    }
    renderLibrary((getDom("search", "#editor-search") || {}).value || "");
  };

  const addTextElement = () => {
    const slide = getActiveSlide();
    if (!slide) return;
    const element = createTextElement();
    attachElementToSlide(element, slide);
  };

  const addTimerElement = () => {
    const slide = getActiveSlide();
    if (!slide) return;
    const element = createTimerElement();
    element.x = 0.35;
    element.y = 0.05;
    element.w = 0.3;
    element.h = 0.12;
    attachElementToSlide(element, slide);
  };

  const addFreeRepeat = () => {
    const slide = getActiveSlide();
    if (!slide) return;
    const element = createShapeElement({
      shape: "rightBrace",
      color: "transparent",
      stroke: "#ffffff",
      strokeWidth: 4
    });
    element.x = 0.78;
    element.y = 0.18;
    element.w = 0.05;
    element.h = 0.28;
    const label = createTextElement();
    Object.assign(label, {
      text: "BIS",
      textRole: "marker",
      x: 0.84,
      y: element.y + element.h / 2 - 0.05,
      w: 0.14,
      h: 0.10,
      align: "left",
      valign: "center"
    });
    attachElementToSlide(element, slide);
    attachElementToSlide(label, slide);
  };

  const getRepeatData = (slide) => {
    const size = getSlideSize(state.sourceSong, slide.sourceSlide || slide);
    const source = buildSourceSlideFromElements(slide, slide.sourceSlide, size);
    const data = getRenderer().helpers.getLevitaSlideData(source, true);
    return { size, lines: data.lines || [], repeats: data.repeats || [] };
  };

  const applyRepeatRange = (slide, data, previous, range) => {
    if (!slide || slide !== getActiveSlide()) return;
    flushPendingHistoryCapture();
    const find = (id) => slide.elements.find(item => item.id === id);
    const source = slide.sourceSlide;
    if (!range && previous) {
      const ids = new Set([previous.markerId, previous.braceId].filter(Boolean));
      slide.elements = slide.elements.filter(el => !ids.has(el.id));
      if (source?.objects) source.objects = source.objects.filter(obj => !ids.has(String(obj.id)));
      state.selectedElementId = "";
    } else if (range) {
      const { lines, size } = data;
      const first = lines[range.start], last = lines[range.end];
      const top = Math.max(0, first.top / size.cy);
      const bottom = Math.min(1, (last.top + last.height) / size.cy);
      const brace = find(previous?.braceId) || createShapeElement({
        shape: "rightBrace", color: "transparent", stroke: "#ffeb80", strokeWidth: 3
      });
      const label = find(previous?.markerId) || createTextElement();
      if (!slide.elements.includes(brace)) {
        const lyrics = find(first.objectId);
        const right = Math.min(0.87, (lyrics?.x || 0) + (lyrics?.w || 0.86));
        Object.assign(brace, { x: right, w: 0.026 });
        Object.assign(label, {
          x: right + 0.028, w: 0.10, h: 0.085, align: "left", valign: "center",
          color: "#ffeb80", bold: true, font: "Inter", size: 32, wrap: "none"
        });
        // Reservar uma margem para o sinal sem alterar a largura do slide.
        for (const id of new Set(lines.slice(range.start, range.end + 1).map(line => line.objectId))) {
          const box = find(id);
          if (!box || box.w <= 0 || box.x >= right) continue;
          const inset = (box.x + box.w - right + 0.01) * 100 / box.w;
          box.padding = { ...box.padding, right: Math.max(box.padding?.right || 0, Math.min(35, inset)) };
        }
      }
      brace.y = top;
      brace.h = Math.max(0.025, bottom - top);
      label.y = Math.max(0, Math.min(1 - label.h, (top + bottom - label.h) / 2));
      label.textRole = "marker";
      label.repeatRange = { start: range.start, end: range.end, braceId: brace.id };
      if (range.count !== previous?.count) {
        label.text = range.count === 2 ? "BIS" : String(range.count) + "X";
        label.richText = false;
        label.richTextBlocks = null;
        label.richTextHtml = "";
      }
      for (const el of [brace, label]) {
        el.__userModifiedBounds = true;
        if (!slide.elements.includes(el)) {
          el.z = getNextZ(slide);
          slide.elements.push(el);
        }
        el.source = createSourceObjectFromElement(el, size, el.z);
      }
      state.selectedElementId = label.id;
    } else return;
    if (state.sourceSong) state.sourceSong.editedInLevita = true;
    slide.sourceSlide = buildSourceSlideFromElements(slide, source, data.size);
    slide.sourceSlide.editedInLevita = true;
    markSlideHistoryDirty(slide);
    markThumbnailDirty(slide);
    render();
    commitHistorySnapshot();
  };

  const addRepeatElement = () => {
    const slide = getActiveSlide();
    if (!slide) return;
    if (isThemeEditor || isCustom || !window.LevitaRepeatEditor) return addFreeRepeat();
    const selectedId = state.inlineEditElementId || state.selectedElementId;
    const selectedText = getInlineSelectionInfo().text.trim();
    commitInlineEditNow(true);
    const data = getRepeatData(slide);
    if (!data.lines.length) {
      showToast("Adicione a letra ao slide antes de marcar a repetição.", "warning");
      return;
    }
    let selection;
    if (selectedText && selectedId) {
      const lines = data.lines.filter(line => line.objectId === selectedId);
      const text = lines.map(line => line.text).join("\n");
      const offsets = findSelectionOffsetsByText(text, selectedText);
      if (offsets) {
        const base = data.lines.indexOf(lines[0]);
        selection = {
          start: base + text.slice(0, offsets.start).split("\n").length - 1,
          end: base + text.slice(0, offsets.end).trimEnd().split("\n").length - 1
        };
      }
    }
    window.LevitaRepeatEditor.open({
      ...data, selectedId, selection,
      apply: (previous, range) => applyRepeatRange(slide, data, previous, range)
    });
  };

  const deleteSelectedElement = () => {
    const slide = getActiveSlide();
    if (!slide || !state.selectedElementId) return;
    const index = slide.elements.findIndex((element) => element.id === state.selectedElementId);
    if (index < 0) return;
    const selected = slide.elements[index];
    if (!isThemeEditor && !isCustom && (selected.textRole === "marker" || /Brace$/.test(selected.shape))) {
      const data = getRepeatData(slide);
      const repeat = data.repeats.find(r => r.markerId === selected.id || r.braceId === selected.id);
      if (repeat) return applyRepeatRange(slide, data, repeat, null);
    }
    const [removed] = slide.elements.splice(index, 1);
    if (
      removed &&
      slide.sourceSlide &&
      Array.isArray(slide.sourceSlide.objects)
    ) {
      let sourceIdx = removed.source ? slide.sourceSlide.objects.indexOf(removed.source) : -1;
      if (sourceIdx < 0 && removed.id) {
        sourceIdx = slide.sourceSlide.objects.findIndex((obj) => obj && String(obj.id) === String(removed.id));
      }
      if (sourceIdx >= 0) {
        slide.sourceSlide.objects.splice(sourceIdx, 1);
      }
    }
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
    }
    state.selectedElementId = "";
    markSlideHistoryDirty(slide);
    markThumbnailDirty(slide);
    render();
  };

  const addShapeElement = (shapeType) => {
    const slide = getActiveSlide();
    if (!slide) return;
    const shape = String(shapeType || "rect");
    const element = createShapeElement({
      shape,
      color: "#ffffff",
      stroke: "",
      strokeWidth: shape === "line" ? 2 : 0
    });
    if (shape === "line") {
      element.w = 0.5;
      element.h = 0.02;
    } else if (shape === "ellipse") {
      element.w = 0.25;
      element.h = 0.25;
    }
    attachElementToSlide(element, slide);
  };

  const addImagesFromFiles = async (files, slide, x = 0.5, y = 0.5) => {
    if (!slide || isLevitaStyleLockedSong()) return;
    let added = 0;
    for (const file of files) {
      if (!String(file.type || "").startsWith("image/") || !state.slides.includes(slide)) continue;
      try {
        const src = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const picture = new Image();
        picture.src = src;
        await picture.decode();
        if (!state.slides.includes(slide)) return;
        const size = getSlideSize(state.sourceSong, slide.sourceSlide || slide);
        const aspect = (picture.naturalWidth / picture.naturalHeight) / (size.cx / size.cy);
        const element = createImageElement(src);
        element.h = Math.min(0.55, 0.55 / aspect);
        element.w = element.h * aspect;
        const offset = (added % 5) * 0.025;
        element.x = clampNumber(x - element.w / 2 + offset, 0, 1 - element.w);
        element.y = clampNumber(y - element.h / 2 + offset, 0, 1 - element.h);
        attachElementToSlide(element, slide);
        added += 1;
      } catch (error) {
        showToast("Não foi possível carregar esta imagem.", "error");
      }
    }
  };

  const cloneElement = (element) => {
    if (!element) return null;
    const copy = clonePlain(element);
    copy.id = createId();
    if (copy.source) copy.source.id = copy.id;
    return copy;
  };

  const syncSlideTimingFromElementAnimations = (element, slide) => {
    if (!element || !slide || !slide.sourceSlide) return;
    const source = element.source;
    const id = String(safe(source).id || element.id || "");
    if (!id) return;
    const list = syncElementAnimations(element, 1);
    const timing = slide.sourceSlide.timing || {};
    const animTargets = Array.isArray(timing.animations) ? timing.animations : [];
    const index = animTargets.findIndex((item) => (item && item.targetId === id) || item === id);
    const has = index !== -1;
    const isActive = list.length > 0;
    if (isActive && !has) {
      animTargets.push({ targetId: id });
    } else if (!isActive && has) {
      animTargets.splice(index, 1);
    }
    timing.animations = animTargets;
    slide.sourceSlide.timing = timing;
  };

  const updateActiveElementAnimationStep = (animPatch) => {
    const slide = getActiveSlide();
    const element = getSelectedElement();
    if (!element || !slide || isLevitaStyleLockedSong()) return;
    const list = syncElementAnimations(element, 1);
    const patchObj = typeof animPatch === "string" ? { type: animPatch } : { ...(animPatch || {}) };
    const requestedType = Object.prototype.hasOwnProperty.call(patchObj, "type")
      ? String(patchObj.type || "none").trim()
      : null;

    const hasManualTimingPatch =
      Object.prototype.hasOwnProperty.call(patchObj, "delayMs") ||
      Object.prototype.hasOwnProperty.call(patchObj, "trigger") ||
      Object.prototype.hasOwnProperty.call(patchObj, "order");

    if (requestedType === "none") {
      if (list.length > 0 && Object.prototype.hasOwnProperty.call(patchObj, "removeStepOnly")) {
        const idx = clampNumber(Number(state.selectedAnimationIndex) || 0, 0, list.length - 1);
        list.splice(idx, 1);
        element.animations = list;
        state.selectedAnimationIndex = Math.max(0, list.length - 1);
        syncElementAnimations(element, 1);
      } else {
        element.animations = [];
        element.animation = normalizeElementAnimation("none", 1);
        state.selectedAnimationIndex = 0;
      }
    } else if (!list.length) {
      const created = normalizeElementAnimation(
        {
          type: requestedType || "fade",
          order: getNextSlideAnimationOrder(slide),
          delayMode: "relative",
          ...patchObj
        },
        getNextSlideAnimationOrder(slide)
      );
      element.animations = [created];
      state.selectedAnimationIndex = 0;
      syncElementAnimations(element, 1);
    } else {
      const idx = clampNumber(Number(state.selectedAnimationIndex) || 0, 0, list.length - 1);
      const current = list[idx];
      const merged = normalizeElementAnimation(
        {
          ...current,
          ...patchObj,
          ...(requestedType && requestedType !== current.type ? { wipe: false, rotationDeg: null } : {}),
          ...(hasManualTimingPatch ? { delayMode: "relative", clickGroup: null } : {})
        },
        current.order || idx + 1
      );
      list[idx] = merged;
      element.animations = list;
      syncElementAnimations(element, 1);
    }

    markSlideHistoryDirty(slide);
    markThumbnailDirty(slide);
    if (state.sourceSong) {
      state.sourceSong.editedInLevita = true;
    }
    syncElementToSourceIfAllowed(element, slide, true);
    syncSlideTimingFromElementAnimations(element, slide);
    render();
  };

  const addElementAnimationStep = (defaultType = "wave") => {
    const slide = getActiveSlide();
    const element = getSelectedElement();
    if (!element || !slide || isLevitaStyleLockedSong()) return;
    const list = syncElementAnimations(element, 1);
    const nextOrder = getNextSlideAnimationOrder(slide);
    const newStep = normalizeElementAnimation(
      {
        type: list.length ? defaultType : "fade",
        trigger: list.length ? "after-previous" : "on-enter",
        order: nextOrder,
        delayMode: "relative"
      },
      nextOrder
    );
    list.push(newStep);
    element.animations = list;
    syncElementAnimations(element, 1);
    state.selectedAnimationIndex = element.animations.length - 1;
    if (state.sourceSong) state.sourceSong.editedInLevita = true;
    syncElementToSourceIfAllowed(element, slide, true);
    syncSlideTimingFromElementAnimations(element, slide);
    render();
    previewElementAnimation(newStep);
  };

  const removeElementAnimationStep = (index) => {
    const slide = getActiveSlide();
    const element = getSelectedElement();
    if (!element || !slide || isLevitaStyleLockedSong()) return;
    const list = syncElementAnimations(element, 1);
    if (index < 0 || index >= list.length) return;
    list.splice(index, 1);
    element.animations = list;
    syncElementAnimations(element, 1);
    state.selectedAnimationIndex = Math.max(0, Math.min(state.selectedAnimationIndex || 0, list.length - 1));
    syncElementToSourceIfAllowed(element, slide, true);
    syncSlideTimingFromElementAnimations(element, slide);
    render();
  };

  const moveElementAnimationStep = (index, direction) => {
    const slide = getActiveSlide();
    const element = getSelectedElement();
    if (!element || !slide || isLevitaStyleLockedSong()) return;
    const list = syncElementAnimations(element, 1);
    const targetIdx = index + direction;
    if (index < 0 || index >= list.length || targetIdx < 0 || targetIdx >= list.length) return;
    const itemA = list[index];
    const itemB = list[targetIdx];
    const orderA = itemA.order;
    itemA.order = itemB.order;
    itemB.order = orderA;
    list[index] = itemB;
    list[targetIdx] = itemA;
    element.animations = list;
    syncElementAnimations(element, 1);
    state.selectedAnimationIndex = targetIdx;
    syncElementToSourceIfAllowed(element, slide, true);
    render();
  };

  const updateSelectedElement = (patch) => {
    const slide = getActiveSlide();
    const element = getSelectedElement();
    if (!element || !slide) return;
    let nextPatch = { ...(patch || {}) };
    const applyToAllRuns = Boolean(nextPatch.__allRuns);
    delete nextPatch.__allRuns;

    if (isLevitaStyleLockedSong()) {
      if (element.type !== "text") return;
      const allowedKeys = new Set(["text", "color"]);
      nextPatch = Object.fromEntries(
        Object.entries(nextPatch).filter(([key]) => allowedKeys.has(key))
      );
      if (!Object.keys(nextPatch).length) return;
    }

    if (Object.prototype.hasOwnProperty.call(nextPatch, "animation")) {
      updateActiveElementAnimationStep(nextPatch.animation);
      delete nextPatch.animation;
      if (!Object.keys(nextPatch).length) return;
    }

    if (Object.prototype.hasOwnProperty.call(nextPatch, "textRole")) {
      const role = String(nextPatch.textRole || "");
      element.textRole = role;
      const mapped = mapTextRoleToThemeRole(role);
      if (mapped) element.themeRole = mapped;
      else if (role === "marker") element.themeRole = "";
      element.__userModifiedStyle = true;
      if (state.sourceSong) state.sourceSong.editedInLevita = true;
      delete nextPatch.textRole;
    }

    if (state.inlineEditElementId === element.id && inlineEditorRef) {
      element.richText = true;
      syncRichTextFromEditor(true);
    }

    const flattenKeys = ["text"];
    const shouldFlatten = flattenKeys.some((key) => Object.prototype.hasOwnProperty.call(nextPatch, key));
    if (shouldFlatten && !element.richText) {
      element.richText = false;
      element.richTextBlocks = null;
    }

    const isRich = !shouldFlatten && element.richText && Array.isArray(element.richTextBlocks);
    if (isRich) {
      const mutateBlocksAndRuns = (mutator) => {
        element.richTextBlocks = element.richTextBlocks.map((block) => ({
          ...block,
          style: mutator(block.style || {}),
          runs: Array.isArray(block.runs)
            ? block.runs.map((run) =>
                run && run.type === "break"
                  ? { type: "break" }
                  : { ...run, style: mutator(run.style || {}) }
              )
            : []
        }));
      };

      if (Object.prototype.hasOwnProperty.call(nextPatch, "font") && applyToAllRuns) {
        mutateBlocksAndRuns((style) => ({ ...style, font: nextPatch.font || element.font }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "size") && applyToAllRuns) {
        const sizePt = nextPatch.size ? nextPatch.size / PT_TO_PX : element.size / PT_TO_PX;
        mutateBlocksAndRuns((style) => ({ ...style, sizePt }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "color") && applyToAllRuns) {
        mutateBlocksAndRuns((style) => ({
          ...style,
          color: buildColorFill(nextPatch.color || element.color)
        }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "bold") && applyToAllRuns) {
        mutateBlocksAndRuns((style) => ({ ...style, bold: Boolean(nextPatch.bold) }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "italic") && applyToAllRuns) {
        mutateBlocksAndRuns((style) => ({ ...style, italic: Boolean(nextPatch.italic) }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "underline") && applyToAllRuns) {
        mutateBlocksAndRuns((style) => ({ ...style, underline: Boolean(nextPatch.underline) }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "lineSpacing")) {
        element.richTextBlocks = element.richTextBlocks.map((block) => ({
          ...block,
          lineSpacing: nextPatch.lineSpacing || block.lineSpacing || null
        }));
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "paragraphSpacing")) {
        element.richTextBlocks = element.richTextBlocks.map((block) => ({
          ...block,
          spaceAfter: nextPatch.paragraphSpacing || block.spaceAfter || null
        }));
      }

      const selectionOnlyKeys = applyToAllRuns
        ? new Set()
        : new Set(["font", "size", "color", "bold", "italic", "underline"]);
      Object.assign(
        element,
        Object.fromEntries(
          Object.entries(nextPatch).filter(([k]) => !selectionOnlyKeys.has(k))
        )
      );
    }

    if (
      !shouldFlatten &&
      Object.prototype.hasOwnProperty.call(nextPatch, "align") &&
      element.richText &&
      Array.isArray(element.richTextBlocks)
    ) {
      const nextAlign = mapAlignToPpt(nextPatch.align);
      element.richTextBlocks = element.richTextBlocks.map((block) => ({
        ...block,
        align: nextAlign
      }));
    }

    if (Object.prototype.hasOwnProperty.call(nextPatch, "color") && element.type === "shape") {
      if (isStrokeOnlyShapeName(safe(element).shape)) {
        nextPatch = { ...nextPatch, stroke: nextPatch.color };
        delete nextPatch.color;
      }
    }

    Object.assign(element, nextPatch);
    const styleKeys = [
      "font",
      "size",
      "color",
      "bold",
      "italic",
      "underline",
      "align",
      "valign",
      "uppercase",
      "lineSpacing",
      "paragraphSpacing",
      "stroke",
      "strokeWidth"
    ];
    if (styleKeys.some((key) => Object.prototype.hasOwnProperty.call(nextPatch, key))) {
      element.__userModifiedStyle = true;
      if (state.sourceSong) state.sourceSong.editedInLevita = true;
    }
    if (["x", "y", "w", "h", "rotation"].some((key) => Object.prototype.hasOwnProperty.call(nextPatch, key))) {
      element.__userModifiedBounds = true;
      if (state.sourceSong) state.sourceSong.editedInLevita = true;
    }
    if (Object.prototype.hasOwnProperty.call(nextPatch, "text") && state.sourceSong) {
      state.sourceSong.editedInLevita = true;
    }
    if (inlineEditorRef && state.inlineEditElementId === element.id) {
      if (Object.prototype.hasOwnProperty.call(nextPatch, "align")) {
        inlineEditorRef.style.textAlign = element.align || "left";
      }
      if (Object.prototype.hasOwnProperty.call(nextPatch, "valign")) {
        inlineEditorRef.style.justifyContent = element.valign || "flex-start";
      }
    }
    syncElementToSourceIfAllowed(element, slide, true);
    render();
  };

  let stageAnimStepState = { active: false, slideId: "", current: 0, max: 0 };

  const updateEditorStepButtonLabel = () => {
    const label = getDom("animStepLabel", "#editor-step-animation-label");
    if (!label) return;
    if (stageAnimStepState.active && stageAnimStepState.max > 0) {
      label.textContent = `Clique ${stageAnimStepState.current}/${stageAnimStepState.max}`;
      return;
    }
    const defaultLabel =
      (window.LevitaI18n && typeof window.LevitaI18n.t === "function"
        ? window.LevitaI18n.t("editor.stepAnimation", "Testar cliques")
        : "Testar cliques") || "Testar cliques";
    label.textContent = defaultLabel;
  };

  const renderEditorCanvasAnimated = (options = {}) => {
    const slide = getActiveSlide();
    if (!canvasRef || !slide) return null;
    const previewLayer = getActivePreviewLayer(canvasRef);
    const targetContainer = previewLayer || canvasRef;
    const monitor = getMonitor();
    const renderer = getRenderer();
    const payload = buildEditorProjectionPayload(slide, {
      target: "editor-canvas",
      animationIndex: options.animationIndex ?? 0,
      viewport:
        monitor && typeof monitor.buildViewport === "function"
          ? monitor.buildViewport(targetContainer)
          : null
    });
    if (!payload) return null;
    let effectivePayload = payload;
    if (options.previewElementId && options.previewAnimSpec && Array.isArray(safe(payload.slide).objects)) {
      const baseSpec = normalizeElementAnimation(options.previewAnimSpec, 1);
      const previewStep = options.forceTriggerOnEnter
        ? { ...baseSpec, trigger: "on-enter", delayMs: 0, loop: false }
        : baseSpec;
      const targetId = String(options.previewElementId);
      const nextObjects = payload.slide.objects.map((obj) => {
        if (String(safe(obj).id) !== targetId) {
          return { ...obj, animation: null, animations: [] };
        }
        return {
          ...obj,
          animation: previewStep,
          animations: [previewStep]
        };
      });
      const nextThemeMeta =
        payload.themeMeta && Array.isArray(payload.themeMeta.louvorSlides)
          ? {
              ...payload.themeMeta,
              louvorSlides: payload.themeMeta.louvorSlides.map((tSlide) => ({
                ...tSlide,
                objects: Array.isArray(tSlide?.objects)
                  ? tSlide.objects.map((obj) =>
                      String(safe(obj).id) === targetId
                        ? { ...obj, animation: previewStep, animations: [previewStep] }
                        : { ...obj, animation: null, animations: [] }
                    )
                  : tSlide?.objects
              }))
            }
          : payload.themeMeta;
      effectivePayload = {
        ...payload,
        themeMeta: nextThemeMeta,
        slide: {
          ...payload.slide,
          transition: null,
          timing: null,
          objects: nextObjects
        }
      };
    }
    if (renderer && typeof renderer.renderProjection === "function") {
      return renderer.renderProjection(effectivePayload, {
        container: targetContainer,
        preview: true,
        staticPreview: false,
        disableAccessibilityOverlay: true,
        skipGlobalThemeLink: true
      });
    }
    if (monitor && typeof monitor.render === "function") {
      return monitor.render({
        container: targetContainer,
        payload: effectivePayload,
        preview: true,
        staticPreview: false,
        disableAccessibilityOverlay: true,
        target: "editor-canvas"
      });
    }
    return null;
  };

  // Reproduz todas as animações do slide diretamente no palco unificado
  const replayStageAnimations = () => {
    if (!canvasRef) return;
    stageAnimStepState = { active: false, slideId: "", current: 0, max: 0 };
    updateEditorStepButtonLabel();
    const previewLayer = getActivePreviewLayer(canvasRef) || canvasRef;
    renderEditorCanvasAnimated({ animationIndex: 0 });
    const renderer = getRenderer();
    if (renderer && typeof renderer.replayAnimations === "function") {
      renderer.replayAnimations(previewLayer, { playAllClickSteps: true });
      return;
    }
    const monitor = getMonitor();
    if (monitor && typeof monitor.replayAnimations === "function") {
      monitor.replayAnimations(previewLayer, { playAllClickSteps: true });
      return;
    }
    renderCanvas();
  };

  const stepStageAnimations = () => {
    const slide = getActiveSlide();
    if (!canvasRef || !slide) return;
    const slideId = String(slide.id || "");
    const previewLayer = getActivePreviewLayer(canvasRef) || canvasRef;
    const monitor = getMonitor();
    const renderer = getRenderer();
    if (!stageAnimStepState.active || stageAnimStepState.slideId !== slideId) {
      const res = renderEditorCanvasAnimated({ animationIndex: 0 });
      const max = Math.max(0, Number(res?.animationController?.maxClickGroup || 0));
      stageAnimStepState = {
        active: max > 0,
        slideId,
        current: 0,
        max
      };
      updateEditorStepButtonLabel();
      if (max === 0 && typeof showToast === "function") {
        showToast("Este slide não possui animações 'Ao clicar'. Use 'Slide: Ao clicar' para testar por cliques.", "info");
      }
      return;
    }
    if (stageAnimStepState.current < stageAnimStepState.max) {
      if (renderer && typeof renderer.stepNextAnimation === "function") {
        renderer.stepNextAnimation(previewLayer);
      } else if (monitor && typeof monitor.stepNextAnimation === "function") {
        monitor.stepNextAnimation(previewLayer);
      }
      stageAnimStepState.current += 1;
      if (stageAnimStepState.current >= stageAnimStepState.max) {
        stageAnimStepState.active = false;
      }
      updateEditorStepButtonLabel();
    }
  };

  const applySlideAnimationTriggerMode = (targetTrigger) => {
    const slide = getActiveSlide();
    if (!slide || isLevitaStyleLockedSong()) return;
    const trigger = targetTrigger === "on-click" ? "on-click" : "after-previous";
    let changed = false;
    let nextOrder = 1;
    const ordered = [...(slide.elements || [])].sort((a, b) => {
      const aOrd = Number((a?.animations?.[0] || a?.animation)?.order || a?.z || 0);
      const bOrd = Number((b?.animations?.[0] || b?.animation)?.order || b?.z || 0);
      return aOrd - bOrd;
    });
    ordered.forEach((el) => {
      const list = syncElementAnimations(el, nextOrder);
      if (!list.length) return;
      el.animations = list.map((step) => {
        const updated = { ...step, trigger, delayMode: "relative", order: nextOrder };
        nextOrder += 1;
        return updated;
      });
      syncElementAnimations(el, 1);
      syncSlideTimingFromElementAnimations(el, slide);
      changed = true;
    });
    if (!changed) return;
    if (state.sourceSong) state.sourceSong.editedInLevita = true;
    markSlideHistoryDirty(slide);
    markThumbnailDirty(slide);
    scheduleHistoryCapture();
    updateSongDraftStatus();
    renderCanvas();
    renderProperties();
  };

  const cancelHoverAnimationPreview = () => {
    const wasHovering = isHoverPreviewingAnim;
    clearElementAnimationPreviewTimer();
    if (wasHovering) {
      renderCanvas();
    }
  };

  const previewElementAnimation = (animInput, { isHover = false } = {}) => {
    if (!canvasRef || !animInput) return;
    const element = getSelectedElement();
    if (!element) return;
    const activeStep = getActiveElementAnimationStep(element);
    const mergedInput =
      typeof animInput === "string"
        ? { ...activeStep, type: animInput }
        : { ...activeStep, ...animInput };
    const animSpec = normalizeElementAnimation(mergedInput, 1);
    if (!animSpec.type || animSpec.type === "none") {
      cancelHoverAnimationPreview();
      return;
    }
    clearElementAnimationPreviewTimer();
    isHoverPreviewingAnim = Boolean(isHover);

    const previewLayer = getActivePreviewLayer(canvasRef) || canvasRef;
    renderEditorCanvasAnimated({
      animationIndex: 0,
      previewElementId: element.id,
      previewAnimSpec: animSpec,
      forceTriggerOnEnter: true
    });
    const monitor = getMonitor();
    const renderer = getRenderer();
    if (!renderer && monitor && typeof monitor.replayAnimations === "function") {
      monitor.replayAnimations(previewLayer, { playAllClickSteps: true });
    }

    if (!isHover) {
      const settleMs = clampNumber((animSpec.durationMs || 500) + 260, 450, 4000);
      elementAnimPreviewTimer = setTimeout(() => {
        elementAnimPreviewTimer = null;
        isHoverPreviewingAnim = false;
        renderCanvas();
      }, settleMs);
    }
  };

  const updateElementGeometry = (patch) => {
    const slide = getActiveSlide();
    const element = getSelectedElement();
    if (!element || !slide) return;
    const next = { ...element, ...patch };
    const minW = 0.02;
    const minH = 0.02;
    const x = Math.max(0, Math.min(1, next.x));
    const y = Math.max(0, Math.min(1, next.y));
    const w = Math.max(minW, Math.min(1 - x, next.w));
    const h = Math.max(minH, Math.min(1 - y, next.h));
    element.x = x;
    element.y = y;
    element.w = w;
    element.h = h;
    element.__userModifiedBounds = true;
    if (state.sourceSong) state.sourceSong.editedInLevita = true;
    syncElementToSourceIfAllowed(element, slide, true);
    render();
  };

  const hideGuides = () => {
    if (guideXRef) guideXRef.classList.remove("is-visible");
    if (guideYRef) guideYRef.classList.remove("is-visible");
  };

  const showGuideX = (xPct) => {
    if (!guideXRef) return;
    guideXRef.style.left = `${xPct * 100}%`;
    guideXRef.classList.add("is-visible");
  };

  const showGuideY = (yPct) => {
    if (!guideYRef) return;
    guideYRef.style.top = `${yPct * 100}%`;
    guideYRef.classList.add("is-visible");
  };

  const placeCaretAtEnd = (element) => {
    if (!element) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  // ============================================================================
  // Arraste e Redimensionamento 60fps via rAF no Palco Virtual 1280x720
  // ============================================================================

  const syncGeometryInputsDuringDrag = (element) => {
    if (!rootRef || !element) return;
    const posX = getDom("posX", "#editor-pos-x");
    const posY = getDom("posY", "#editor-pos-y");
    const sizeW = getDom("sizeW", "#editor-size-w");
    const sizeH = getDom("sizeH", "#editor-size-h");
    if (posX) posX.value = String(Math.round(element.x * 100));
    if (posY) posY.value = String(Math.round(element.y * 100));
    if (sizeW) sizeW.value = String(Math.round(element.w * 100));
    if (sizeH) sizeH.value = String(Math.round(element.h * 100));
  };

  const applyDragFrame = () => {
    if (!dragState || !canvasRef) return;
    dragState.rafId = 0;
    const event = dragState.latestEvent;
    if (!event) return;
    const slide = getActiveSlide();
    if (slide?.id !== dragState.slideId) return;
    const element = slide.elements.find((item) => item.id === dragState.elementId);
    if (!element) return;

    const pointerX = event.clientX - dragState.startClientX;
    const pointerY = event.clientY - dragState.startClientY;
    if (!dragState.moved) {
      if (Math.hypot(pointerX, pointerY) < (event.pointerType === "touch" ? 6 : 3)) return;
      dragState.moved = true;
      // O tamanho efetivo pode vir do tema, diferente do tamanho armazenado.
      element.w = dragState.startW;
      element.h = dragState.startH;
    }
    const dx = pointerX / Math.max(1, dragState.rect.width);
    const dy = pointerY / Math.max(1, dragState.rect.height);
    const virtualW = dragState.virtualWidth;
    const virtualH = dragState.virtualHeight;

    let snapX = null;
    let snapY = null;

    if (dragState.type === "move") {
      const nextX = dragState.startX + dx;
      const nextY = dragState.startY + dy;
      element.x = Math.max(0, Math.min(1 - element.w, nextX));
      element.y = Math.max(0, Math.min(1 - element.h, nextY));

      const snapThreshold = 0.015;
      const centerX = element.x + element.w / 2;
      const centerY = element.y + element.h / 2;

      if (Math.abs(centerX - 0.5) < snapThreshold) {
        snapX = 0.5;
      }
      if (Math.abs(centerY - 0.5) < snapThreshold) {
        snapY = 0.5;
      }

      slide.elements.forEach((other) => {
        if (other.id === element.id) return;
        const otherCenterX = other.x + other.w / 2;
        const otherCenterY = other.y + other.h / 2;
        if (snapX === null && Math.abs(centerX - otherCenterX) < snapThreshold) {
          snapX = otherCenterX;
        }
        if (snapY === null && Math.abs(centerY - otherCenterY) < snapThreshold) {
          snapY = otherCenterY;
        }
      });

      if (snapX !== null) {
        element.x = Math.max(0, Math.min(1 - element.w, snapX - element.w / 2));
      }
      if (snapY !== null) {
        element.y = Math.max(0, Math.min(1 - element.h, snapY - element.h / 2));
      }
    } else if (dragState.type === "resize") {
      const minW = 0.02;
      const minH = 0.02;
      let x = dragState.startX;
      let y = dragState.startY;
      let w = dragState.startW;
      let h = dragState.startH;
      const handle = dragState.handle || "";

      if (handle.includes("e")) {
        w = Math.max(minW, Math.min(1 - dragState.startX, dragState.startW + dx));
      }
      if (handle.includes("s")) {
        h = Math.max(minH, Math.min(1 - dragState.startY, dragState.startH + dy));
      }
      if (handle.includes("w")) {
        const maxX = dragState.startX + dragState.startW - minW;
        x = Math.max(0, Math.min(maxX, dragState.startX + dx));
        w = dragState.startW + (dragState.startX - x);
      }
      if (handle.includes("n")) {
        const maxY = dragState.startY + dragState.startH - minH;
        y = Math.max(0, Math.min(maxY, dragState.startY + dy));
        h = dragState.startH + (dragState.startY - y);
      }

      element.x = x;
      element.y = y;
      element.w = Math.max(minW, Math.min(1 - x, w));
      element.h = Math.max(minH, Math.min(1 - y, h));
    }

    // Atualiza diretamente o hitbox do overlay e o nó [data-object-id] do palco sem reconstruir o DOM!
    if (dragState.overlayNode) {
      dragState.overlayNode.style.left = `${element.x * 100}%`;
      dragState.overlayNode.style.top = `${element.y * 100}%`;
      dragState.overlayNode.style.width = `${element.w * 100}%`;
      dragState.overlayNode.style.height = `${element.h * 100}%`;
    }
    if (dragState.stageNode) {
      dragState.stageNode.style.left = `${element.x * virtualW}px`;
      dragState.stageNode.style.top = `${element.y * virtualH}px`;
      dragState.stageNode.style.width = `${element.w * virtualW}px`;
      dragState.stageNode.style.height = `${element.h * virtualH}px`;
    }

    if (dragState.type === "move") {
      if (snapX !== null) showGuideX(snapX);
      else if (guideXRef) guideXRef.classList.remove("is-visible");
      if (snapY !== null) showGuideY(snapY);
      else if (guideYRef) guideYRef.classList.remove("is-visible");
    }

    syncGeometryInputsDuringDrag(element);
  };

  const handleWindowPointerMove = (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    dragState.latestEvent = event;
    if (dragState.rafId) return;
    dragState.rafId = requestAnimationFrame(applyDragFrame);
  };

  const handleWindowPointerUp = (event) => {
    const activeDrag = dragState;
    if (!activeDrag || (event?.pointerId != null && event.pointerId !== activeDrag.pointerId)) return;
    if (activeDrag && activeDrag.rafId) {
      cancelAnimationFrame(activeDrag.rafId);
      activeDrag.rafId = 0;
    }
    if (event?.type === "pointerup") {
      activeDrag.latestEvent = event;
      applyDragFrame();
    }
    pendingAnimPanel = null;
    dragState = null;
    hideGuides();
    window.removeEventListener("pointermove", handleWindowPointerMove);
    window.removeEventListener("pointerup", handleWindowPointerUp);
    window.removeEventListener("pointercancel", handleWindowPointerUp);
    window.removeEventListener("blur", handleWindowPointerUp);
    activeDrag.capture?.removeEventListener("lostpointercapture", handleWindowPointerUp);
    if (activeDrag.capture?.hasPointerCapture(activeDrag.pointerId)) {
      activeDrag.capture.releasePointerCapture(activeDrag.pointerId);
    }

    if (activeDrag.moved) {
      const slide = getActiveSlide();
      const element = slide?.id === activeDrag.slideId
        ? slide.elements.find((item) => item.id === activeDrag.elementId) : null;
      if (element && event?.type !== "pointerup") {
        Object.assign(element, activeDrag.originalBounds);
      } else if (element) {
        element.__userModifiedBounds = true;
        if (state.sourceSong) state.sourceSong.editedInLevita = true;
        syncElementToSourceIfAllowed(element, slide, true);
      }
      render();
    }
  };

  const startInlineEdit = (elementId, point = null) => {
    if (state.inlineEditElementId === elementId && inlineEditorRef) return;
    const slide = getActiveSlide();
    const element = safe(slide).elements.find((item) => item.id === elementId);
    if (!element || element.type !== "text") return;
    if (element.timer) return;
    state.selectedElementId = elementId;
    commitHistorySnapshot();
    restoreRichTextFromSource(element);
    state.inlineEditElementId = elementId;
    lastSelectionOffsets = null;
    lastSelectionElementId = "";
    inlineSelectionRange = null;
    lastNonCollapsedRange = null;
    lastSelectionText = "";
    holdInlineSelection = false;
    pendingAnimPanel = null;
    if (dragState) {
      handleWindowPointerUp();
    }
    const stageNode = findStageObjectNode(getActiveStageViewport(canvasRef), element);
    if (!activateInlineEditor(stageNode, element, point)) renderCanvas();
    renderProperties();
  };

  const handleCanvasPointerDown = (event) => {
    if (!canvasRef || dragState || !event.isPrimary || event.button !== 0) return;
    if (event.target.closest(".editor-inline-rich")) return;
    const handle = event.target.closest(".editor-handle");
    const target = event.target.closest(".editor-element");

    if (state.inlineEditElementId && inlineEditorRef) {
      commitInlineEditNow(true);
    }

    if (!target) {
      selectElement("", true);
      return;
    }
    const elementId = target.dataset.elementId;
    if (state.selectedElementId !== elementId) selectElement(elementId, true);
    const element = getSelectedElement();
    if (!element) return;
    if (isLevitaStyleLockedSong()) return;

    const stageViewport = getActiveStageViewport(canvasRef) || canvasRef;
    const interactionLayer = canvasRef.querySelector(":scope > .editor-stage-interaction");
    const rectTarget = interactionLayer instanceof HTMLElement ? interactionLayer : stageViewport;
    const rect = rectTarget.getBoundingClientRect();
    const stageScale = getActiveStageScale(stageViewport, rect);
    const cssVirtualW = interactionLayer instanceof HTMLElement
      ? parseFloat(interactionLayer.style.getPropertyValue("--stage-virtual-w") || "")
      : NaN;
    const cssVirtualH = interactionLayer instanceof HTMLElement
      ? parseFloat(interactionLayer.style.getPropertyValue("--stage-virtual-h") || "")
      : NaN;
    const virtualWidth =
      (Number.isFinite(cssVirtualW) && cssVirtualW > 0 ? cssVirtualW : 0) ||
      (interactionLayer instanceof HTMLElement && interactionLayer.offsetWidth > 0 ? interactionLayer.offsetWidth : 0) ||
      stageViewport.offsetWidth ||
      Math.round(rect.width / Math.max(0.01, stageScale)) ||
      1280;
    const virtualHeight =
      (Number.isFinite(cssVirtualH) && cssVirtualH > 0 ? cssVirtualH : 0) ||
      (interactionLayer instanceof HTMLElement && interactionLayer.offsetHeight > 0 ? interactionLayer.offsetHeight : 0) ||
      stageViewport.offsetHeight ||
      Math.round(rect.height / Math.max(0.01, stageScale)) ||
      720;
    const overlayNode = target;
    const stageNode = findStageObjectNode(stageViewport, element);

    const capture = overlayNode || canvasRef;
    if (event.isTrusted) capture.setPointerCapture(event.pointerId);
    capture.addEventListener("lostpointercapture", handleWindowPointerUp);
    const base = {
      capture,
      originalBounds: { x: element.x, y: element.y, w: element.w, h: element.h },
      startX: stageNode ? stageNode.offsetLeft / virtualWidth : element.x,
      startY: stageNode ? stageNode.offsetTop / virtualHeight : element.y,
      startW: stageNode ? stageNode.offsetWidth / virtualWidth : element.w,
      startH: stageNode ? stageNode.offsetHeight / virtualHeight : element.h,
      startClientX: event.clientX,
      startClientY: event.clientY,
      pointerId: event.pointerId,
      slideId: state.activeSlideId,
      virtualWidth,
      virtualHeight,
      overlayNode,
      stageNode,
      rafId: 0,
      latestEvent: null
    };

    if (handle) {
      dragState = {
        elementId,
        rect,
        type: "resize",
        handle: handle.dataset.handle || "",
        moved: false,
        ...base
      };
    } else {
      dragState = {
        elementId,
        rect,
        type: "move",
        moved: false,
        ...base
      };
    }

    window.addEventListener("pointermove", handleWindowPointerMove, { passive: true });
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerUp);
    window.addEventListener("blur", handleWindowPointerUp);
  };

  const handleCanvasDragOver = (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes("Files") || isLevitaStyleLockedSong()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleCanvasDrop = (event) => {
    const slide = getActiveSlide();
    if (!canvasRef || !slide || isLevitaStyleLockedSong()) return;
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.length) return;
    event.preventDefault();
    const interactionLayer = canvasRef.querySelector(":scope > .editor-stage-interaction");
    const dropTarget =
      interactionLayer instanceof HTMLElement
        ? interactionLayer
        : (getActiveStageViewport(canvasRef) || canvasRef);
    const rect = dropTarget.getBoundingClientRect();
    const x = clampNumber((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const y = clampNumber((event.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
    addImagesFromFiles(files, slide, x, y);
  };

  const handleEditorPaste = (event) => {
    const slide = getActiveSlide();
    if (!slide || isLevitaStyleLockedSong() ||
        document.querySelector(".levita-confirm-backdrop:not(.is-closing)")) return;
    const tag = event.target?.tagName;
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    const files = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith("image/"));
    if (!files.length) {
      for (const item of event.clipboardData?.items || []) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }
    if (files.length) {
      event.preventDefault();
      commitInlineEditNow(true);
      addImagesFromFiles(files, slide);
      return;
    }
    if (!copyBuffer || state.inlineEditElementId || event.target?.isContentEditable) return;
    event.preventDefault();
    const pasted = cloneElement(copyBuffer);
    pasted.z = null;
    pasted.x = Math.min(1 - pasted.w, (pasted.x || 0) + 0.02);
    pasted.y = Math.min(1 - pasted.h, (pasted.y || 0) + 0.02);
    attachElementToSlide(pasted, slide);
  };

  const handleCanvasDoubleClick = (event) => {
    if (event.target.closest(".editor-inline-rich")) return;
    const target = event.target.closest(".editor-element");
    if (!target) return;
    const elementId = target.dataset.elementId;
    const element = getActiveSlide()?.elements.find(item => item.id === elementId);
    if (!isCustom && !isThemeEditor && (element?.textRole === "marker" || /Brace$/.test(element?.shape))) {
      state.selectedElementId = elementId;
      addRepeatElement();
      return;
    }
    startInlineEdit(elementId, { x: event.clientX, y: event.clientY });
  };

  const handleGlobalKeyDown = (event) => {
    if (document.getElementById("repeat-editor")?.open) return;
    if (document.querySelector(".levita-confirm-backdrop:not(.is-closing)")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (!event.repeat && state.selectedSong && !state.loadFailed) saveSong();
      return;
    }
    const target = event.target;
    const tag = String(target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select" || Boolean(target?.isContentEditable)) return;
    if ((event.ctrlKey || event.metaKey) && !state.inlineEditElementId) {
      const lowerKey = String(event.key || "").toLowerCase();
      if (lowerKey === "z") {
        event.preventDefault();
        if (event.shiftKey) performRedo();
        else performUndo();
        return;
      }
      if (lowerKey === "y") {
        event.preventDefault();
        performRedo();
        return;
      }
    }
    if (!getActiveSlide()) return;
    if ((event.key === "Delete" || event.key === "Backspace") && state.selectedElementId && !state.inlineEditElementId) {
      const element = getSelectedElement();
      if (element && !isLevitaStyleLockedSong()) {
        event.preventDefault();
        deleteSelectedElement();
      }
      return;
    }
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.key.toLowerCase() === "c") {
      if (state.inlineEditElementId) return;
      const element = getSelectedElement();
      if (element) {
        copyBuffer = cloneElement(element);
      }
    }

  };

  const buildPlainText = (slide) => {
    const texts = [];
    const helpers = getRenderer()?.helpers;
    (safe(slide).objects || []).forEach((obj) => {
      if (helpers?.isLevitaRepeatObject(obj) || helpers?.isLevitaNavObject(obj)) return;
      const value = safe(safe(obj).text).text;
      if (value && String(value).trim()) {
        texts.push(String(value).trim());
      }
    });
    return texts.join("\n");
  };

  const prepareSourceSongForSave = () => {
    if (!state.sourceSong) return null;
    const payload = clonePlain(state.sourceSong);
    payload.bpm = normalizeSongBpm(payload.bpm ?? safe(state.selectedSong).bpm ?? 60);
    delete payload.assetBase;
    delete payload.collectionId;
    if (Array.isArray(payload.slides)) {
      payload.slides.forEach((slide) => {
        slide.plainText = buildPlainText(slide);
      });
    }
    return payload;
  };

  const exportJson = (payload) => {
    const data =
      payload ||
      prepareSourceSongForSave() || {
        title: safe(state.selectedSong).title || "Louvor editado",
        slides: state.slides
      };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "louvor.json";
    link.click();
    URL.revokeObjectURL(url);
  };

  const saveSong = async () => {
    commitInlineEditNow(true);
    if (isThemeEditor) {
      if (!state.selectedSong || !state.sourceSong) return false;
      const saveButton = rootRef?.querySelector("[data-action='export-json']");
      if (saveButton?.disabled) return false;
      if (saveButton) saveButton.disabled = true;
      stashThemeSection();
      const themeId = state.selectedSong.themeId || safe(state.sourceSong).themeId || "";
      const meta = state.themeMeta || {};
      const getColorFromRole = (slide, role, fallback) => {
        const element = safe(slide).elements
          ? slide.elements.find((el) => el.themeRole === role)
          : null;
        return element && element.color ? element.color : fallback;
      };
      const previewColors = {
        ...(meta.previewColors || {})
      };
      const bibleSlides = Array.isArray(meta.bibliaSlides) ? meta.bibliaSlides : [];
      if (bibleSlides.length) {
        const bibleEditor = convertSourceSlideToEditor(bibleSlides[0], state.slideSize, state.assetBase);
        previewColors.bgMid = getColorFromRole(bibleEditor, "bg", previewColors.bgMid || "#1e3a5f");
        previewColors.bandStart = getColorFromRole(bibleEditor, "band", previewColors.bandStart || "#7f0d0d");
        previewColors.bandText = getColorFromRole(bibleEditor, "bandText", previewColors.bandText || "#f8fafc");
        previewColors.text = getColorFromRole(bibleEditor, "text", previewColors.text || "#f8fafc");
        previewColors.bgStart = previewColors.bgMid;
        previewColors.bgEnd = previewColors.bgMid;
      }
      const slideSize = state.slideSize || { cx: 1280, cy: 720 };
      const louvorBgImage = pickThemeBackgroundImage(meta.louvorSlides || [], slideSize);
      const bibliaBgImage = pickThemeBackgroundImage(bibleSlides || [], slideSize);
      const payload = {
        id: themeId || meta.id || "tema",
        name: meta.name || state.selectedSong.title || "Tema",
        description: meta.description || "",
        preview: meta.preview || "",
        previewColors,
        louvorSlides: Array.isArray(meta.louvorSlides) ? meta.louvorSlides : [],
        bibliaSlides: Array.isArray(meta.bibliaSlides) ? meta.bibliaSlides : [],
        louvorBgImage,
        bibliaBgImage
      };
      const savedRevision = readSongDraft();
      try {
        const result = await invokeApi("save_template", payload);
        if (!result || result.status !== "ok") {
          throw new Error(result?.message || "save_template");
        }
        themeOtherSectionDirty = false;
        savedSongDraft = savedRevision;
        updateSongDraftStatus(Boolean(inlineEditorRef && inlineEditorRef.innerHTML !== lastSyncedInlineHtml));
        showToast("Tema salvo com sucesso.");
        return true;
      } catch (error) {
        showToast("Não foi possível salvar o tema. Tente novamente.", "error");
        return false;
      } finally {
        if (saveButton) saveButton.disabled = false;
      }
    }
    const payload = (() => {
      if (!state.sourceSong) return prepareSourceSongForSave();
      const isCompact = isCompactSong(state.sourceSong);
      const editedInLevita = Boolean(state.sourceSong.editedInLevita);
      // Shallow-clone envelope and only build/clone slides once (avoids doubling 1-2 MB decks in RAM).
      const base = { ...state.sourceSong };
      if (isCompact && editedInLevita) {
        base.editedInLevita = true;
        base.format = "compact-slide";
        delete base.compact;
        if (base.source && typeof base.source === "object") {
          base.source = {
            ...base.source,
            format: "compact-slide"
          };
        }
      } else if (isCompact) {
        const sourceMeta = safe(base.source);
        base.format = "compact";
        base.source = {
          ...(sourceMeta && typeof sourceMeta === "object" ? sourceMeta : {}),
          format: "compact"
        };
      }
      base.slideSize = normalizeSlideSize(base.slideSize || state.slideSize);
      base.bpm = normalizeSongBpm(base.bpm ?? safe(state.selectedSong).bpm ?? 60);
      const prevSlides = Array.isArray(state.sourceSong.slides) ? state.sourceSong.slides : [];
      base.slides = state.slides.map((slide, index) => {
        const baseSlide = slide.sourceSlide || prevSlides[index] || createSourceSlide();
        const slideSize = getSlideSize(state.sourceSong, baseSlide);
        if (isCompact && !editedInLevita && slide.sourceSlide) {
          // Atualiza o slide original em memoria e preserva objetos que nao estao no editor.
          (slide.elements || []).forEach((element) => {
            syncElementToSourceIfAllowed(element, slide, true);
          });
          const sourceClone = clonePlain(slide.sourceSlide);
          sourceClone.plainText = buildPlainText(sourceClone);
          if (slide.transition) {
            sourceClone.transition =
              slide.transition.type === "none" ? null : normalizeSlideTransition(slide.transition);
          }
          if (slide.signGloss !== undefined) {
            sourceClone.signGloss =
              typeof slide.signGloss === "object" && slide.signGloss !== null
                ? clonePlain(slide.signGloss)
                : String(slide.signGloss || "");
          }
          return sourceClone;
        }
        return buildSourceSlideFromElements(slide, baseSlide, slideSize);
      });
      delete base.assetBase;
      delete base.collectionId;
      if (isCustom) {
        base.themeId = normalizeThemeId(state.customThemeId || base.themeId, DEFAULT_THEME_ID);
      }
      return base;
    })();
    if (!payload || !state.selectedSong) {
      exportJson(payload);
      return Boolean(payload);
    }
    if (isCustom) {
      const file = state.selectedSong.file;
      const saveButton = rootRef.querySelector("[data-action='export-json']");
      if (saveButton?.disabled) return false;
      const status = rootRef.querySelector("#custom-editor-save-status");
      const report = (message, isError = false) => {
        if (!status || state.selectedSong?.file !== file) return;
        status.toggleAttribute("data-error", isError);
        status.textContent = message;
      };
      if (saveButton) saveButton.disabled = true;
      report("Salvando…");
      const savedRevision = readSongDraft();
      try {
        const result = await window.pywebview.api.save_custom_presentation(file, payload);
        if (result?.status !== "ok") throw new Error(result?.message || "save_custom_presentation");
        savedSongDraft = savedRevision;
        updateSongDraftStatus(Boolean(inlineEditorRef && inlineEditorRef.innerHTML !== lastSyncedInlineHtml));
        report("Apresentação salva");
        showToast("Apresentação salva com sucesso.");
        if (typeof BroadcastChannel === "function") {
          const channel = new BroadcastChannel("levita-custom-presentations");
          channel.postMessage({ file });
          channel.close();
        }
        return true;
      } catch {
        report("Não foi possível salvar. Tente novamente.", true);
        showToast("Não foi possível salvar a apresentação. Tente novamente.", "error");
        return false;
      } finally {
        if (saveButton) saveButton.disabled = false;
      }
    }
    if (window.pywebview && window.pywebview.api && window.pywebview.api.save_louvor_song) {
      const saveButton = rootRef.querySelector("[data-action='export-json']");
      if (saveButton?.disabled) return false;
      if (saveButton) saveButton.disabled = true;
      const savedRevision = readSongDraft();
      try {
        const result = await window.pywebview.api.save_louvor_song(
          state.selectedSong.collectionId,
          state.selectedSong.file,
          payload
        );
        if (result?.status !== "ok") throw new Error(result?.message || "save_louvor_song");
        savedSongDraft = savedRevision;
        updateSongDraftStatus(Boolean(inlineEditorRef && inlineEditorRef.innerHTML !== lastSyncedInlineHtml));
        showToast("Louvor salvo com sucesso.");
        return true;
      } catch {
        showToast("Não foi possível salvar o louvor. Tente novamente.", "error");
        return false;
      } finally {
        if (saveButton) saveButton.disabled = false;
      }
    }
    exportJson(payload);
    return true;
  };

  const CUSTOM_FONTS_STORAGE_KEY = "levitaCustomFonts";

  const registerCustomFontFace = (fontName, dataUrl) => {
    if (!fontName || !dataUrl) return;
    const safeId = `levita-custom-font-${String(fontName).replace(/[^\p{L}\p{N}_-]+/gu, "_")}`;
    if (!document.getElementById(safeId)) {
      const style = document.createElement("style");
      style.id = safeId;
      style.textContent = `
        @font-face {
          font-family: ${JSON.stringify(fontName)};
          src: url(${JSON.stringify(dataUrl)});
        }
      `;
      document.head.appendChild(style);
    }
    if (!state.fonts.includes(fontName)) {
      state.fonts.push(fontName);
    }
  };

  const loadPersistedCustomFonts = () => {
    try {
      const raw = localStorage.getItem(CUSTOM_FONTS_STORAGE_KEY);
      if (!raw) return;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return;
      list.forEach((entry) => {
        if (entry && entry.name && entry.dataUrl) {
          registerCustomFontFace(String(entry.name), String(entry.dataUrl));
        }
      });
    } catch (error) {
      // ignore storage errors
    }
  };

  const persistCustomFont = (fontName, dataUrl) => {
    try {
      const raw = localStorage.getItem(CUSTOM_FONTS_STORAGE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      const next = Array.isArray(list) ? list.filter((item) => item && item.name !== fontName) : [];
      next.push({ name: fontName, dataUrl });
      while (next.length > 8) next.shift();
      localStorage.setItem(CUSTOM_FONTS_STORAGE_KEY, JSON.stringify(next));
    } catch (error) {
      // ignore quota/storage errors
    }
  };

  const importFont = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const fontName = file.name.replace(/\.[^/.]+$/, "").trim();
      if (!fontName || !reader.result) return;
      registerCustomFontFace(fontName, reader.result);
      persistCustomFont(fontName, reader.result);
      updateFontList();
      renderProperties();
    };
    reader.readAsDataURL(file);
  };

  const normalizeText = (value) => {
    if (window.LevitaShared && typeof window.LevitaShared.normalizeText === "function") {
      return window.LevitaShared.normalizeText(value);
    }
    return String(value || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/ё/g, "е");
  };

  const normalizeQuery = (value) =>
    normalizeText(value)
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();

  const slugify = (value) =>
    normalizeText(value)
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "");

  const getEditorTrackMediaItems = (track) => {
    if (window.LevitaShared && typeof window.LevitaShared.getTrackMediaItems === "function") {
      return window.LevitaShared.getTrackMediaItems(track);
    }
    if (!track || typeof track !== "object") return [];
    if (Array.isArray(track.media) && track.media.length) {
      return track.media
        .filter((item) => item && item.url)
        .map((item) => ({
          url: String(item.url),
          type:
            item.type === "video" || /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(String(item.url))
              ? "video"
              : "gif",
          name: String(item.name || "")
        }));
    }
    const gifs = Array.isArray(track.gifs) ? track.gifs : [];
    return gifs.filter(Boolean).map((url) => ({
      url: String(url),
      type: /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i.test(String(url)) ? "video" : "gif",
      name: ""
    }));
  };

  const getAccessibilityTrackCount = (track) => {
    if (!track || typeof track !== "object") return 0;
    const mediaItems = getEditorTrackMediaItems(track);
    if (mediaItems.length) return mediaItems.length;
    return Number(track.mediaCount || track.gifCount || 0);
  };

  const getEditorAccessibilityBaseSettings = () => {
    const appState =
      window.LevitaApp && typeof window.LevitaApp.getAccessibilityState === "function"
        ? window.LevitaApp.getAccessibilityState()
        : null;
    const bpm = normalizeSongBpm(appState?.bpm ?? readStoredValue("levitaAccessibilityBpm", 60), 60);
    const maxRateRaw = Number(appState?.maxRate ?? readStoredValue("levitaAccessibilityMaxRate", 1.8));
    const maxRate = Number.isFinite(maxRateRaw) ? clampNumber(maxRateRaw, 1, 4) : 1.8;
    return {
      bpm,
      maxRate
    };
  };

  const setEditorAccessibilityStatus = (message, tone = "") => {
    state.accessibilityStatus = {
      message: String(message || ""),
      tone: String(tone || "")
    };
    const statusEl = getDom("accStatus", "#editor-accessibility-status");
    if (!statusEl) return;
    statusEl.textContent = state.accessibilityStatus.message;
    if (state.accessibilityStatus.tone) {
      statusEl.dataset.tone = state.accessibilityStatus.tone;
    } else {
      delete statusEl.dataset.tone;
    }
  };

  const getSongAccessibilityMeta = (song = state.sourceSong) => {
    const meta = safe(song).accessibility;
    return meta && typeof meta === "object" ? meta : {};
  };

  const findAccessibilityTrackByMeta = (song, tracks) => {
    if (!song || !Array.isArray(tracks) || !tracks.length) return null;
    const meta = getSongAccessibilityMeta(song);
    if (meta.disabled) return null;
    const preferredId = slugify(meta.trackId || meta.id || meta.slug || "");
    const preferredTitle = normalizeQuery(meta.trackTitle || meta.title || "");
    if (!preferredId && !preferredTitle) return null;
    return (
      tracks.find((track) => {
        const trackId = slugify(track.id || track.slug || track.title || "");
        const trackTitle = normalizeQuery(track.title || "");
        if (preferredId && trackId === preferredId) return true;
        if (preferredTitle && trackTitle === preferredTitle) return true;
        return false;
      }) || null
    );
  };

  const scoreEditorAccessibilityTrack = (track, songSlug, songTitle, slideCount) => {
    if (!track) return -1;
    const trackSlug = slugify(track.slug || track.id || track.title || "");
    const trackTitle = normalizeQuery(track.title || "");
    let score = 0;
    if (trackSlug && songSlug && trackSlug === songSlug) score += 1200;
    else if (trackSlug && songSlug && (trackSlug.includes(songSlug) || songSlug.includes(trackSlug))) score += 900;
    if (trackTitle && songTitle && trackTitle === songTitle) score += 900;
    else if (trackTitle && songTitle && (trackTitle.includes(songTitle) || songTitle.includes(trackTitle))) score += 700;
    const gifCount = getAccessibilityTrackCount(track);
    if (slideCount > 0 && gifCount > 0) {
      if (gifCount === slideCount) score += 500;
      else score += Math.max(0, 260 - Math.abs(gifCount - slideCount) * 30);
    }
    return score;
  };

  const isExactEditorAccessibilityTrackMatch = (track, songSlug, songTitle) => {
    if (!track) return false;
    const trackSlug = slugify(track.slug || track.id || track.title || "");
    const trackTitle = normalizeQuery(track.title || "");
    if (trackSlug && songSlug && trackSlug === songSlug) return true;
    if (trackTitle && songTitle && trackTitle === songTitle) return true;
    return false;
  };

  const resolveAccessibilityTrackForEditor = (song = state.sourceSong) => {
    const tracks = Array.isArray(state.accessibilityTracks) ? state.accessibilityTracks : [];
    if (!song || !tracks.length) {
      state.activeAccessibilityTrack = null;
      return null;
    }
    if (getSongAccessibilityMeta(song).disabled) {
      state.activeAccessibilityTrack = null;
      return null;
    }
    const explicitTrack = findAccessibilityTrackByMeta(song, tracks);
    if (explicitTrack) {
      state.activeAccessibilityTrack = explicitTrack;
      return explicitTrack;
    }

    const title = String(song.title || "").trim();
    const songSlug = slugify(title);
    const songTitle = normalizeQuery(title);
    const slideCount = Array.isArray(song.slides)
      ? song.slides.length
      : Math.max(0, Number(song.slideCount || state.slides.length || 0));
    const ranked = [...tracks]
      .map((track) => ({
        track,
        score: scoreEditorAccessibilityTrack(track, songSlug, songTitle, slideCount)
      }))
      .sort((a, b) => b.score - a.score);
    const exactMatches = ranked
      .filter((entry) => isExactEditorAccessibilityTrackMatch(entry.track, songSlug, songTitle))
      .sort((a, b) => {
        const aDiff = Math.abs(getAccessibilityTrackCount(a.track) - slideCount);
        const bDiff = Math.abs(getAccessibilityTrackCount(b.track) - slideCount);
        if (aDiff !== bDiff) return aDiff - bDiff;
        return b.score - a.score;
      });
    const selected = (exactMatches[0] && exactMatches[0].track) || ranked[0]?.track || null;
    state.activeAccessibilityTrack = selected;
    return selected;
  };

  const applySongAccessibilityMeta = (track) => {
    if (!state.sourceSong) return;
    if (!track) {
      state.sourceSong.accessibility = {
        disabled: true,
        trackId: "",
        trackTitle: ""
      };
      return;
    }
    state.sourceSong.accessibility = {
      disabled: false,
      trackId: String(track.id || track.slug || track.title || ""),
      trackTitle: String(track.title || "")
    };
  };

  const getEditorSignPackId = () => {
    const accState = window.LevitaApp?.getAccessibilityState?.();
    return String(accState?.signPackId || "bzs").trim() || "bzs";
  };

  const readSlideSignGloss = (slide, packId) => {
    const raw = slide?.signGloss ?? slide?.sourceSlide?.signGloss;
    if (raw && typeof raw === "object") {
      return String(raw[packId] || raw.default || "");
    }
    return String(raw || "");
  };

  const writeSlideSignGloss = (slide, packId, glossValue) => {
    if (!slide) return;
    const text = String(glossValue || "");
    const applyTarget = (target) => {
      if (!target || typeof target !== "object") return;
      if (target.signGloss && typeof target.signGloss === "object") {
        target.signGloss = { ...target.signGloss, [packId]: text };
      } else {
        target.signGloss = text;
      }
    };
    applyTarget(slide);
    applyTarget(slide.sourceSlide);
    markSlideHistoryDirty(slide);
  };

  const extractSlideTextForGloss = (slide) => {
    if (!slide) return "";
    const elements = Array.isArray(slide.elements) ? slide.elements : [];
    const fromElements = elements
      .filter((el) => el && el.type === "text")
      .map((el) => {
        const direct = String(el.text || "").trim();
        if (direct) return direct;
        if (Array.isArray(el.richTextBlocks) && el.richTextBlocks.length) {
          return String(buildPlainTextFromBlocks(el.richTextBlocks) || "").trim();
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
    if (fromElements) return fromElements;
    return String(slide.sourceSlide?.plainText || "").trim();
  };

  const renderEditorAccessibilityPanel = () => {
    const badge = getDom("accBadge", "#editor-accessibility-badge");
    const input = getDom("accTrackInput", "#editor-accessibility-track-name");
    const grid = getDom("accGrid", "#editor-accessibility-grid");
    const uploadBtn = getDom("accUpload", "#editor-accessibility-upload");
    const removeBtn = getDom("accRemove", "#editor-accessibility-remove");
    const packLabel = getDom("accPackLabel", "#editor-accessibility-pack-label");
    const glossTextarea = getDom("accGloss", "#editor-accessibility-gloss");
    const suggestGlossBtn = getDom("accSuggestGloss", "#editor-accessibility-suggest-gloss");
    const song = state.sourceSong;
    const track = resolveAccessibilityTrackForEditor(song);
    const canEdit = Boolean(song && state.selectedSong && !isThemeEditor && !isCustom);
    const activeSlide = getActiveSlide();
    const packId = getEditorSignPackId();

    if (packLabel) {
      packLabel.textContent = packId.toUpperCase() === "BZS" ? "Libras (BZS)" : packId.toUpperCase();
    }
    if (glossTextarea) {
      const canEditGloss = Boolean(canEdit && activeSlide);
      glossTextarea.disabled = !canEditGloss;
      const currentGloss = canEditGloss ? readSlideSignGloss(activeSlide, packId) : "";
      if (glossTextarea.value !== currentGloss) {
        glossTextarea.value = currentGloss;
      }
    }
    if (suggestGlossBtn) {
      suggestGlossBtn.disabled = !canEdit || !activeSlide;
    }
    const trackName =
      state.accessibilityTrackName ||
      track?.title ||
      getSongAccessibilityMeta(song).trackTitle ||
      safe(song).title ||
      "";

    if (input) {
      input.disabled = !canEdit || state.accessibilityBusy;
      if (input.value !== trackName) {
        input.value = trackName;
      }
    }

    const mediaItems = track ? getEditorTrackMediaItems(track) : [];
    const mediaCount = getAccessibilityTrackCount(track);

    if (badge) {
      badge.textContent = track
        ? `${mediaCount} ${mediaCount === 1 ? "mídia" : "mídias"}`
        : "Sem faixa";
      badge.classList.toggle("hidden", !canEdit);
    }

    if (uploadBtn) uploadBtn.disabled = !canEdit || state.accessibilityBusy;
    if (removeBtn) removeBtn.disabled = !canEdit || state.accessibilityBusy || !track;

    if (grid) {
      const gridKey = !canEdit
        ? "disabled"
        : track && mediaItems.length
          ? `${String(track.id || track.slug || track.title || "")}::${mediaItems
              .slice(0, 8)
              .map((item) => item.url)
              .join("|")}`
          : "empty";
      if (gridKey !== lastAccessibilityGridKey) {
        lastAccessibilityGridKey = gridKey;
        if (!canEdit) {
          grid.innerHTML = '<div class="editor-library-empty">Abra um louvor para editar a faixa de Libras</div>';
        } else if (track && mediaItems.length) {
          grid.innerHTML = mediaItems
            .slice(0, 8)
            .map((item) => {
              const safeUrl = escapeHtml(String(item.url || ""));
              if (item.type === "video") {
                return `<div class="editor-accessibility-item"><video src="${safeUrl}" muted playsinline loop preload="metadata" style="width:100%;height:100%;object-fit:cover;display:block;"></video></div>`;
              }
              return `<div class="editor-accessibility-item"><img src="${safeUrl}" alt="" loading="lazy" decoding="async" /></div>`;
            })
            .join("");
        } else {
          grid.innerHTML = '<div class="editor-library-empty">Nenhuma mídia associada a este louvor</div>';
        }
      }
    }

    if (!state.accessibilityStatus.message) {
      setEditorAccessibilityStatus(
        track
          ? "Preview usa uma mídia por slide e segue a ordem dos arquivos."
          : canEdit
            ? "Envie vídeos (MP4/WebM) ou GIFs para visualizar o apoio de Libras neste louvor."
            : "",
        ""
      );
    } else {
      setEditorAccessibilityStatus(
        state.accessibilityStatus.message,
        state.accessibilityStatus.tone
      );
    }
  };

  const loadEditorAccessibilityTracks = async () => {
    const app = window.LevitaApp;
    const api = safe(window.pywebview).api;
    try {
      let tracks = [];
      if (app && typeof app.listAccessibilityTracks === "function") {
        tracks = await app.listAccessibilityTracks();
      } else if (api && typeof api.list_accessibility_tracks === "function") {
        tracks = await api.list_accessibility_tracks();
      }
      state.accessibilityTracks = Array.isArray(tracks)
        ? tracks.filter(
            (track) =>
              track &&
              ((Array.isArray(track.media) && track.media.length > 0) ||
                (Array.isArray(track.gifs) && track.gifs.length > 0))
          )
        : [];
    } catch (error) {
      state.accessibilityTracks = [];
    }
    resolveAccessibilityTrackForEditor();
    renderEditorAccessibilityPanel();
    return state.accessibilityTracks;
  };

  const syncEditorAccessibilityTrack = () => {
    const track = resolveAccessibilityTrackForEditor();
    state.accessibilityTrackName =
      track?.title || getSongAccessibilityMeta().trackTitle || safe(state.sourceSong).title || "";
    renderEditorAccessibilityPanel();
    return track;
  };

  const saveEditorSongAccessibility = async () => {
    if (!state.selectedSong || !state.sourceSong || isThemeEditor || isCustom) return;
    try {
      await saveSong();
    } catch (error) {
      // ignore save fallback here; UI already keeps state in memory
    }
  };

  const handleAccessibilityTrackNameInput = (event) => {
    state.accessibilityTrackName = String(event?.target?.value || "");
  };

  const handleEditorAccessibilityUpload = async () => {
    if (!state.selectedSong || !state.sourceSong) {
      setEditorAccessibilityStatus("Selecione um louvor primeiro.", "error");
      return;
    }
    const api = safe(window.pywebview).api;
    const selectMediaFn =
      api && typeof api.select_accessibility_media === "function"
        ? api.select_accessibility_media.bind(api)
        : api && typeof api.select_accessibility_gifs === "function"
          ? api.select_accessibility_gifs.bind(api)
          : null;
    if (!api || !selectMediaFn || typeof api.save_accessibility_track !== "function") {
      setEditorAccessibilityStatus("API de mídia de acessibilidade indisponível.", "error");
      return;
    }
    state.accessibilityBusy = true;
    renderEditorAccessibilityPanel();
    setEditorAccessibilityStatus("Selecione os vídeos (MP4/WebM) ou GIFs...", "");
    try {
      const files = await selectMediaFn();
      if (!Array.isArray(files) || !files.length) {
        setEditorAccessibilityStatus("Nenhum arquivo selecionado.", "");
        return;
      }
      const trackName = String(state.accessibilityTrackName || state.sourceSong.title || "Faixa").trim();
      const result = await api.save_accessibility_track(trackName, files);
      if (!result || result.status !== "ok") {
        setEditorAccessibilityStatus(result?.message || "Falha ao salvar mídias.", "error");
        return;
      }
      await loadEditorAccessibilityTracks();
      const savedTrack =
        state.accessibilityTracks.find((track) => slugify(track.id || track.slug || track.title || "") === slugify(result.id || result.slug || result.title || "")) ||
        resolveAccessibilityTrackForEditor();
      if (savedTrack) {
        applySongAccessibilityMeta(savedTrack);
        state.accessibilityTrackName = savedTrack.title || trackName;
      }
      await saveEditorSongAccessibility();
      setEditorAccessibilityStatus("Mídias atualizadas para este louvor.", "success");
      render();
    } catch (error) {
      setEditorAccessibilityStatus("Erro ao salvar mídias.", "error");
    } finally {
      state.accessibilityBusy = false;
      renderEditorAccessibilityPanel();
    }
  };

  const handleEditorAccessibilityRemove = async () => {
    const track = resolveAccessibilityTrackForEditor();
    if (!track) {
      setEditorAccessibilityStatus("Nenhuma faixa para remover.", "");
      return;
    }
    const api = safe(window.pywebview).api;
    if (!api || typeof api.delete_accessibility_track !== "function") {
      setEditorAccessibilityStatus("API de mídia de acessibilidade indisponível.", "error");
      return;
    }
    const confirmed = await window.LevitaConfirmModal.confirm({
      title: "Remover mídias",
      message: "Remover as mídias desta faixa?",
      confirmLabel: "Remover",
      cancelLabel: "Cancelar",
      danger: true
    });
    if (!confirmed) return;
    state.accessibilityBusy = true;
    renderEditorAccessibilityPanel();
    try {
      const result = await api.delete_accessibility_track(track.title || track.id || "");
      if (!result || result.status !== "ok") {
        setEditorAccessibilityStatus(result?.message || "Falha ao remover mídias.", "error");
        return;
      }
      applySongAccessibilityMeta(null);
      state.accessibilityTrackName = state.sourceSong?.title || "";
      await loadEditorAccessibilityTracks();
      await saveEditorSongAccessibility();
      setEditorAccessibilityStatus("Faixa de acessibilidade removida.", "success");
      render();
    } catch (error) {
      setEditorAccessibilityStatus("Erro ao remover mídias.", "error");
    } finally {
      state.accessibilityBusy = false;
      renderEditorAccessibilityPanel();
    }
  };

  const coerceArray = (value) => {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed;
        if (parsed && Array.isArray(parsed.songs)) return parsed.songs;
      } catch (error) {
        return [];
      }
    }
    if (value && typeof value === "object") {
      if (Array.isArray(value.songs)) return value.songs;
      if (Array.isArray(value.items)) return value.items;
      if (Array.isArray(value.data)) return value.data;
    }
    return [];
  };

  const buildLibrary = (songs) => {
    lastLibraryQuerySig = "";
    lastActiveLibraryKey = "";
    state.library = songs.map((song) => {
      const collectionName = song.collectionName || "";
      const code = song.code ? String(song.code) : "";
      const title = song.title ? String(song.title) : "";
      return {
        ...song,
        collectionName,
        code,
        title,
        key: `${song.collectionId}::${song.file}`,
        _normTitle: normalizeText(title),
        _normCode: normalizeText(code),
        _normCollection: normalizeText(collectionName),
        search: normalizeText(`${title} ${code} ${collectionName}`)
      };
    });
  };

  const updateSongTitle = (rawTitle, renderList = false) => {
    if (!state.selectedSong || !state.sourceSong) return;
    const safeTitle =
      String(rawTitle || "").trim() ||
      (isThemeEditor ? "Novo Tema" : isCustom ? "Nova apresentação" : "Novo Louvor");
    const accessibilityMeta = getSongAccessibilityMeta(state.sourceSong);
    state.sourceSong.title = safeTitle;
    state.selectedSong.title = safeTitle;
    if (!accessibilityMeta.trackId && !accessibilityMeta.trackTitle) {
      state.accessibilityTrackName = safeTitle;
    }
    if (isThemeEditor && state.themeMeta) {
      state.themeMeta.name = safeTitle;
    }
    const key = state.selectedSong.key;
    if (key) {
      const entry = state.library.find((item) => item.key === key);
      if (entry) {
        entry.title = safeTitle;
        entry._normTitle = normalizeText(safeTitle);
        entry.search = normalizeText(`${safeTitle} ${entry.code || ""} ${entry.collectionName || ""}`);
        lastLibraryQuerySig = "";
      }
    }
    if (renderList) {
      renderLibrary((getDom("search", "#editor-search") || {}).value || "");
      if (!isCustom && !isThemeEditor) {
        lastSlidesStripSignature = "";
        renderSlides();
        renderCanvas();
      }
    }
    if (state.activeSidebarTab === "accessibility") renderEditorAccessibilityPanel();
    else accessibilityPanelDirty = true;
    updateSongDraftStatus();
  };

  const normalizeSongBpm = (value, fallback = 60) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(30, Math.min(240, Math.round(parsed)));
  };

  const updateSongBpm = (rawValue) => {
    if (!state.selectedSong || !state.sourceSong) return;
    if (isThemeEditor || isCustom) return;
    const bpm = normalizeSongBpm(rawValue, normalizeSongBpm(safe(state.sourceSong).bpm || 60));
    state.sourceSong.bpm = bpm;
    state.selectedSong.bpm = bpm;
    const key = state.selectedSong.key;
    if (key) {
      const entry = state.library.find((item) => item.key === key);
      if (entry) entry.bpm = bpm;
    }
    updateSongDraftStatus();
  };

  const loadLibrary = async () => {
    if (isThemeEditor) {
      try {
        const templates = await invokeApi("list_templates");
        const parsed = coerceArray(templates);
        if (parsed.length) {
          const items = parsed.map((theme) => ({
            collectionId: "temas",
            collectionName: "Temas",
            themeId: theme.id,
            description: theme.description || "",
            cssHref: theme.cssHref || "",
            key: `${theme.id}`,
            id: `${theme.id}`,
            title: theme.name || theme.id,
            code: "TEMA",
            file: `theme:${theme.id}`
          }));
          buildLibrary(items);
          renderLibrary("");
          return;
        }
      } catch (error) {
        // ignore
      }
      buildLibrary([]);
      renderLibrary("");
      return;
    }
    if (isCustom) {
      try {
        const items = await invokeApi("list_custom_presentations");
        const parsedItems = coerceArray(items);
        if (parsedItems.length) {
          const allSongs = parsedItems.map((item) => ({
            ...item,
            collectionId: "personalizado",
            collectionName: "Personalizado",
            code: "",
            file: item.file
          }));
          buildLibrary(allSongs);
          renderLibrary("");
          return;
        }
      } catch (error) {
        // ignore
      }
      buildLibrary([]);
      renderLibrary("");
      return;
    }

    try {
      const library = await invokeApi("list_louvor_library");
      const parsedLibrary = coerceArray(library);
      if (parsedLibrary.length) {
        buildLibrary(parsedLibrary);
        renderLibrary("");
        return;
      }
      const collections = await invokeApi("list_louvor_collections");
      const parsedCollections = coerceArray(collections);
      const allSongs = [];
      for (const collection of parsedCollections || []) {
        if (!safe(collection).id) continue;
        const songs = await invokeApi("list_louvor_songs", collection.id);
        const parsedSongs = coerceArray(songs);
        (parsedSongs || []).forEach((song) => {
          allSongs.push({
            ...song,
            collectionId: collection.id,
            collectionName: collection.name || collection.id
          });
        });
      }
      if (allSongs.length) {
        buildLibrary(allSongs);
        renderLibrary("");
        return;
      }
    } catch (error) {
      console.warn("loadLibrary falhou, usando sampleLibrary", error);
    }

    state.usingDemoFallback = true;
    buildLibrary(sampleLibrary);
    renderLibrary("");
  };

  const promptItemNameModal = ({
    title = "Novo item",
    message = "",
    placeholder = "Digite um nome...",
    confirmLabel = "Criar",
    cancelLabel = "Cancelar",
    validate = null
  } = {}) => {
    if (!document.body) return Promise.resolve(null);
    const previousFocus = document.activeElement;
    const backdrop = document.createElement("div");
    backdrop.className = "levita-confirm-backdrop";

    const dialog = document.createElement("div");
    dialog.className = "levita-confirm-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = -1;

    const header = document.createElement("div");
    header.className = "levita-confirm-header";

    const iconWrap = document.createElement("div");
    iconWrap.className = "levita-confirm-icon";
    iconWrap.setAttribute("aria-hidden", "true");
    iconWrap.innerHTML = '<i class="ph-bold ph-plus-circle"></i>';

    const textWrap = document.createElement("div");
    const titleEl = document.createElement("h3");
    titleEl.className = "levita-confirm-title";
    titleEl.textContent = String(title || "Novo item");

    const messageEl = document.createElement("p");
    messageEl.className = "levita-confirm-message";
    messageEl.textContent = String(message || "");
    textWrap.append(titleEl, messageEl);
    header.append(iconWrap, textWrap);

    const inputEl = document.createElement("input");
    inputEl.type = "text";
    inputEl.className = "input-clean w-full mt-3 text-sm";
    inputEl.placeholder = String(placeholder || "");
    inputEl.setAttribute("aria-label", String(title || "Nome"));

    const errorEl = document.createElement("p");
    errorEl.className = "text-xs font-semibold text-red-600 mt-1.5 hidden";

    const actions = document.createElement("div");
    actions.className = "levita-confirm-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "levita-confirm-btn levita-confirm-btn--cancel";
    cancelBtn.textContent = String(cancelLabel || "Cancelar");

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "levita-confirm-btn levita-confirm-btn--confirm";
    confirmBtn.textContent = String(confirmLabel || "Criar");

    actions.append(cancelBtn, confirmBtn);
    dialog.append(header, inputEl, errorEl, actions);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    return new Promise((resolve) => {
      let settled = false;
      let removed = false;

      const cleanupNode = () => {
        if (removed) return;
        removed = true;
        backdrop.removeEventListener("transitionend", cleanupNode);
        if (backdrop.parentNode) backdrop.remove();
        if (previousFocus && typeof previousFocus.focus === "function" && previousFocus.isConnected) {
          previousFocus.focus();
        }
      };

      const close = (value) => {
        if (settled) return;
        settled = true;
        document.removeEventListener("keydown", onKeydown, true);
        backdrop.removeEventListener("click", onBackdropClick);
        cancelBtn.removeEventListener("click", onCancel);
        confirmBtn.removeEventListener("click", onConfirm);
        inputEl.removeEventListener("input", onInput);
        backdrop.classList.remove("is-open");
        backdrop.classList.add("is-closing");
        backdrop.addEventListener("transitionend", cleanupNode, { once: true });
        window.setTimeout(cleanupNode, 220);
        resolve(value);
      };

      const onInput = () => {
        errorEl.classList.add("hidden");
        errorEl.textContent = "";
      };

      const onCancel = () => close(null);
      const onConfirm = () => {
        const value = String(inputEl.value || "").trim();
        if (!value) {
          errorEl.textContent = "Informe um nome válido.";
          errorEl.classList.remove("hidden");
          inputEl.focus();
          return;
        }
        if (typeof validate === "function") {
          const validationError = validate(value);
          if (validationError) {
            errorEl.textContent = String(validationError);
            errorEl.classList.remove("hidden");
            inputEl.focus();
            return;
          }
        }
        close(value);
      };
      const onBackdropClick = (event) => {
        if (event.target === backdrop) close(null);
      };
      const onKeydown = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close(null);
          return;
        }
        if (event.key === "Enter" && document.activeElement === inputEl) {
          event.preventDefault();
          onConfirm();
          return;
        }
        if (event.key === "Tab") {
          const focusables = [inputEl, cancelBtn, confirmBtn];
          const idx = focusables.indexOf(document.activeElement);
          if (event.shiftKey) {
            event.preventDefault();
            focusables[idx <= 0 ? focusables.length - 1 : idx - 1].focus();
          } else {
            event.preventDefault();
            focusables[idx === focusables.length - 1 ? 0 : idx + 1].focus();
          }
        }
      };

      document.addEventListener("keydown", onKeydown, true);
      backdrop.addEventListener("click", onBackdropClick);
      cancelBtn.addEventListener("click", onCancel);
      confirmBtn.addEventListener("click", onConfirm);
      inputEl.addEventListener("input", onInput);

      requestAnimationFrame(() => {
        backdrop.classList.add("is-open");
        inputEl.focus();
      });
    });
  };

  const toSafeThemeId = (value) =>
    normalizeText(value)
      .replace(/[^\p{L}\p{N}]+/gu, "_")
      .replace(/^_+|_+$/g, "") || "tema";

  const createNewSong = async () => {
    if (rootRef?.querySelector("[data-action='export-json']")?.disabled) {
      showToast("Aguarde o salvamento em andamento.", "info");
      return;
    }
    commitInlineEditNow(true);
    updateSongDraftStatus();
    if (songDraftDirty) {
      const discard = await window.LevitaConfirmModal.confirm({
        title: "Alterações não salvas",
        message: "Se criar um novo item agora, as alterações não salvas serão descartadas.",
        confirmLabel: "Descartar e continuar",
        cancelLabel: "Continuar editando",
        danger: true
      });
      if (!discard) return;
    }

    if (isThemeEditor) {
      const existingThemeIds = new Set(
        (state.library || [])
          .flatMap((item) => [
            toSafeThemeId(item?.themeId || item?.id || ""),
            toSafeThemeId(item?.title || "")
          ])
          .filter(Boolean)
      );
      const rawTitle = await promptItemNameModal({
        title: "Novo tema",
        message: "Informe o nome do novo tema de projeção:",
        placeholder: "Ex.: Vigília Jovem",
        confirmLabel: "Criar tema",
        validate: (val) => {
          const candidateId = toSafeThemeId(val);
          if (existingThemeIds.has(candidateId)) {
            return "Já existe um tema com esse nome/identificador. Escolha outro.";
          }
          return "";
        }
      });
      if (!rawTitle) return;
      const safeThemeId = toSafeThemeId(rawTitle);
      if (existingThemeIds.has(safeThemeId)) {
        showToast("Já existe um tema com esse identificador.", "error");
        return;
      }
      try {
        const result = await invokeApi("save_template", {
          id: safeThemeId,
          name: rawTitle,
          previewColors: {}
        });
        if (!result || result.status !== "ok") {
          showToast(result?.message || "Não foi possível criar o tema.", "error");
          return;
        }
        songDraftDirty = false;
        themeOtherSectionDirty = false;
        savedSongDraft = null;
        await loadLibrary();
        if (result.id) {
          const target = state.library.find((item) => item.themeId === result.id);
          if (target) {
            await loadSong(target);
          }
        }
        showToast("Tema criado com sucesso.");
      } catch (error) {
        showToast("Erro ao criar novo tema.", "error");
      }
      return;
    }
    if (isCustom) {
      const rawTitle = await promptItemNameModal({
        title: "Nova apresentação",
        message: "Informe o nome da nova apresentação personalizada:",
        placeholder: "Ex.: Culto de Domingo",
        confirmLabel: "Criar apresentação"
      });
      if (!rawTitle) return;
      try {
        const result = await invokeApi("create_custom_presentation", rawTitle);
        if (!result || result.status !== "ok") {
          showToast(result?.message || "Não foi possível criar a apresentação.", "error");
          return;
        }
        songDraftDirty = false;
        savedSongDraft = null;
        await loadLibrary();
        const target = state.library.find((item) => item.file === result.file);
        if (target) {
          await loadSong(target);
        }
        showToast("Apresentação criada com sucesso.");
      } catch (error) {
        showToast("Erro ao criar nova apresentação.", "error");
      }
      return;
    }
    if (!isCustom && !isThemeEditor && window.LevitaEditorStudio && typeof window.LevitaEditorStudio.openNewSongModal === "function") {
      await window.LevitaEditorStudio.openNewSongModal({ skipDirtyCheck: true });
      return;
    }
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.create_louvor_song) {
      showToast("API de criação de louvor indisponível.", "error");
      return;
    }
    const title = await promptItemNameModal({
      title: "Novo louvor",
      message: "Informe o título do novo louvor:",
      placeholder: "Ex.: Grandioso És Tu",
      confirmLabel: "Criar louvor"
    });
    if (!title) return;
    const collectionId = safe(state.selectedSong).collectionId || "";
    try {
      const result = await window.pywebview.api.create_louvor_song(collectionId, title);
      if (!result || result.status !== "ok") {
        showToast(result?.message || "Não foi possível criar o louvor.", "error");
        return;
      }
      songDraftDirty = false;
      savedSongDraft = null;
      await loadLibrary();
      const target = state.library.find(
        (item) => item.collectionId === result.collectionId && item.file === result.file
      );
      if (target) {
        await loadSong(target);
      }
      showToast("Louvor criado com sucesso.");
    } catch (error) {
      showToast("Erro ao criar novo louvor.", "error");
    }
  };

  const getPendingInitialFile = async () => {
    if (!window.pywebview || !window.pywebview.api) return "";
    if (typeof window.pywebview.api.get_pending_personalizado_file !== "function") return "";
    try {
      const value = await window.pywebview.api.get_pending_personalizado_file();
      return String(value || "");
    } catch (error) {
      return "";
    }
  };

  const openLouvorTarget = async (target) => {
    if (isCustom || isThemeEditor) return false;
    const raw = safe(target);
    const targetCollection = String(raw.collectionId || raw.collection || "").trim();
    const targetFile = String(raw.file || "").trim();
    if (!targetFile) return false;

    const match =
      (targetCollection &&
        state.library.find((item) => item.collectionId === targetCollection && item.file === targetFile)) ||
      state.library.find((item) => item.file === targetFile) ||
      (targetCollection
        ? {
            collectionId: targetCollection,
            collectionName: targetCollection,
            file: targetFile,
            key: `${targetCollection}::${targetFile}`
          }
        : null);
    if (!match) return false;

    if (await loadSong(match) === false) return false;

    const rawSlide =
      raw.slideIndex !== undefined && raw.slideIndex !== null && raw.slideIndex !== ""
        ? raw.slideIndex
        : raw.slide;
    const parsedSlide =
      rawSlide !== undefined && rawSlide !== null && rawSlide !== "" ? Number(rawSlide) : NaN;
    if (Number.isFinite(parsedSlide) && state.slides.length > 0) {
      const targetSlideIdx = Math.max(0, Math.min(state.slides.length - 1, Math.trunc(parsedSlide)));
      const targetSlide = state.slides[targetSlideIdx];
      if (targetSlide) {
        selectSlide(targetSlide.id);
        const activeThumb = safe(rootRef).querySelector(
          `#editor-slide-list [data-slide-id="${CSS.escape(targetSlide.id)}"]`
        );
        activeThumb?.scrollIntoView({ block: "nearest", inline: "center" });
      }
    }
    return true;
  };

  const tryLoadInitialFile = async () => {
    if (isCustom) {
      let file = initialFileParam;
      if (!file) {
        file = await getPendingInitialFile();
      }
      if (!file) return false;
      const match = state.library.find((item) => item.file === file) || {
        file,
        collectionId: "personalizado",
        key: `personalizado::${file}`
      };
      await loadSong(match);
      return true;
    }
    if (isThemeEditor) return false;

    if (initialFileParam) {
      return await openLouvorTarget({
        collection: initialCollectionParam,
        file: initialFileParam,
        slide: initialSlideParam
      });
    }
    const pending = await invokeApi("get_pending_louvor_target");
    if (pending && safe(pending).file) {
      return await openLouvorTarget(pending);
    }
    return false;
  };

  const loadThemeSong = async (song) => {
    if (!song) return;
    let themeId = song.themeId || song.id || song.key || "";
    const fileId = String(song.file || "");
    if (fileId.startsWith("theme:")) {
      themeId = fileId.split(":")[1] || themeId;
    }
    let themeMeta = null;
    if (themeId) {
      const payload = await invokeApi("load_template", themeId);
      if (payload && payload.theme) {
        themeMeta = payload.theme;
      }
    }
    themeMeta = themeMeta || {
      id: themeId || "tema",
      name: song.title || themeId || "Tema",
      previewColors: {}
    };
    state.themeMeta = themeMeta;
    state.themeSectionFilter = (state.themeSectionFilter || "louvor").toLowerCase();
    const themeCssHref = themeMeta.cssHref || song.cssHref || "";
    applyThemeCss(themeCssHref);
    updateThemeToggleUI();
    state.selectedSong = { ...song, themeId: themeMeta.id || themeId };
    state.sourceSong = {
      title: themeMeta.name || song.title || "Tema",
      themeId: themeMeta.id || themeId,
      themeSection: state.themeSectionFilter,
      slides: []
    };
    state.sourceSongIsCompact = false;
    state.assetBase = themeCssHref ? themeCssHref.replace(/\/[^/]+$/, "") : "";
    state.slideSize = { cx: 1280, cy: 720 };
    state.sourceSong.slideSize = state.slideSize;
    const storedSlides =
      state.themeSectionFilter === "biblia"
        ? safe(themeMeta).bibliaSlides
        : safe(themeMeta).louvorSlides;
    if (Array.isArray(storedSlides) && storedSlides.length) {
      state.sourceSong.slides = storedSlides;
      const converted = storedSlides.map((slide) =>
        convertSourceSlideToEditor(slide, state.slideSize, state.assetBase)
      );
      state.slides = converted;
      state.activeSlideId = converted[0]?.id || "";
    } else {
      const slides = buildThemeSlides(themeMeta, state.themeSectionFilter);
      state.slides = slides;
      state.activeSlideId = slides[0]?.id || "";
    }
    state.selectedElementId = "";
    state.inlineEditElementId = "";
    lastSlidesStripSignature = "";
    lastAnimatedCanvasKey = "";
    lastAccessibilityGridKey = "";
    accessibilityPanelDirty = true;
    dirtyThumbnailSlideIds.clear();
    historyDirtySlideIds.clear();
    themeOtherSectionDirty = false;
    render();
    resetHistoryBaseline();
    savedSongDraft = readSongDraft(historyState.currentEntry);
    updateSongDraftStatus();
    return true;
  };

  const normalizeLevitaSlideElements = (elements, slide, slideIndex, songTitle, options = {}) => {
    const preserveSource = Boolean(options.preserveSource);
    const dedupeLines = options.dedupeLines !== false;
    const removeTitleFromLyrics = Boolean(options.removeTitleFromLyrics);
    const injectTitleElement = options.injectTitleElement !== false;
    const totalSlides = Number(options.totalSlides || 0);
    const editedInLevita = Boolean(options.editedInLevita);
    const titleDefaults = resolveLevitaThemeTextDefaults(slideIndex, totalSlides, "title");
    const lyricsDefaults = resolveLevitaThemeTextDefaults(slideIndex, totalSlides, "lyrics");
    const cloneElement = (item) => {
      if (!item) return null;
      const cloned = clonePlain(item);
      if (preserveSource && item.source) {
        cloned.source = item.source;
      }
      return cloned;
    };
    const list = Array.isArray(elements) ? elements.filter(Boolean) : [];
    const images = list.filter((item) => item.type === "image");
    const repeatTexts = list.filter((item) => item.type === "text" && item.textRole === "marker");
    const texts = list
      .filter((item) => item.type === "text" && item.textRole !== "marker" && item.textRole !== "nav")
      .sort((a, b) => (a.y || 0) - (b.y || 0) || (a.x || 0) - (b.x || 0));
    const shapes = list.filter((item) => item.type === "shape");
    const braces = shapes.filter((item) => item.shape === "rightBrace");

    const normalized = [];
    const isGifImage = (item) => /\.gif(\?|$)/i.test(String(item?.image || item?.src || ""));
    const bg = images
      .filter((item) => !isGifImage(item) && (Number(item.w) || 0) * (Number(item.h) || 0) >= 0.65)
      .sort((a, b) => (Number(b.w) || 0) * (Number(b.h) || 0) - (Number(a.w) || 0) * (Number(a.h) || 0))[0] || null;
    if (bg) {
      const bgClone = cloneElement(bg) || clonePlain(bg);
      normalized.push({
        ...bgClone,
        x: 0,
        y: 0,
        w: 1,
        h: 1,
        z: 0
      });
    }

    const roleOf = (item) =>
      String(
        item.textRole ||
        safe(safe(item.source).meta).textRole ||
        safe(safe(item.source).meta).themeRole ||
        ""
      ).toLowerCase();

    const explicitTitle = texts.find((item) => {
      const role = roleOf(item);
      return role.includes("title") || role.includes("band");
    });
    const titleSource = explicitTitle || null;

    const titleTextFallback =
      String(songTitle || "").trim() ||
      String(safe(slide).title || safe(safe(slide).meta).title || "").trim();
    if (injectTitleElement && slideIndex === 0 && (titleSource || titleTextFallback)) {
      const title = titleSource ? cloneElement(titleSource) : createTextElement();
      const titleUserEdited = Boolean(
        titleSource &&
        (titleSource.__userModifiedStyle ||
          titleSource.__userModifiedBounds ||
          safe(safe(titleSource.source).meta).userEdited)
      );
      title.text = String((titleSource && titleSource.text) || titleTextFallback || "LOUVOR").trim();
      title.textRole = "title";
      if (!titleUserEdited) {
        title.align = titleDefaults.align;
        title.valign = titleDefaults.valign;
        title.bold = titleDefaults.bold;
        title.italic = titleDefaults.italic;
        title.color = titleDefaults.color;
        title.font = titleDefaults.font;
        title.size = titleDefaults.size;
        title.uppercase = titleDefaults.uppercase;
        title.x = titleDefaults.x;
        title.y = titleDefaults.y;
        title.w = titleDefaults.w;
        title.h = titleDefaults.h;
      } else {
        title.align = title.align || titleDefaults.align;
        title.valign = title.valign || titleDefaults.valign;
        title.color = resolveElementColor(title.color, titleDefaults.color);
        title.font = title.font || titleDefaults.font;
        title.size = resolveEditorFontSize(title.size, titleDefaults.size);
        title.x = Number.isFinite(title.x) ? title.x : titleDefaults.x;
        title.y = Number.isFinite(title.y) ? title.y : titleDefaults.y;
        title.w = Number.isFinite(title.w) ? title.w : titleDefaults.w;
        title.h = Number.isFinite(title.h) ? title.h : titleDefaults.h;
      }
      title.z = normalized.length;
      normalized.push(title);
    }

    const lyricSources = texts.filter((item) => {
      if (!titleSource) return true;
      return item.id !== titleSource.id;
    });
    const primaryLyricSource = lyricSources[0] || texts[0] || null;
    const stripLevitaCatalogPrefix = (value) =>
      String(value || "")
        .replace(/^[\s"'`´]+|[\s"'`´]+$/g, "")
        .replace(/^[a-z0-9./]{1,12}\s*[\u2013\-:]\s*/i, "")
        .trim();
    const normalizeLevitaCompareKey = (value) =>
      normalizeText(value)
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
    const normalizeLineKey = (value) =>
      normalizeLevitaCompareKey(value);
    const titleKey = normalizeLevitaCompareKey(
      stripLevitaCatalogPrefix((titleSource && titleSource.text) || titleTextFallback || "")
    );
    const isTitleEquivalentLine = (value) => {
      if (!titleKey) return false;
      const direct = normalizeLevitaCompareKey(value);
      if (direct && direct === titleKey) return true;
      const strippedRaw = stripLevitaCatalogPrefix(value);
      const stripped = normalizeLevitaCompareKey(strippedRaw);
      if (!stripped) return false;
      if (stripped === titleKey) return true;
      // Casos tipo "N/D - A ESPERANCA" no corpo da letra.
      return direct !== stripped && stripped.endsWith(` ${titleKey}`);
    };
    const buildRawChunk = (item) => {
      if (!item) return "";
      const sourceObj = safe(item.source);
      const plain = String(
        item.text ||
          sourceObj.plainText ||
          safe(safe(sourceObj).text).text ||
          ""
      ).trim();
      if (plain) return plain;
      if (Array.isArray(item.richTextBlocks) && item.richTextBlocks.length) {
        return buildPlainTextFromBlocks(item.richTextBlocks);
      }
      const sourceBlocks = extractRichTextBlocks(sourceObj);
      if (Array.isArray(sourceBlocks) && sourceBlocks.length) {
        return buildPlainTextFromBlocks(sourceBlocks);
      }
      return "";
    };
    const sourceChunks = lyricSources.length
      ? lyricSources.map((item) => buildRawChunk(item)).filter(Boolean)
      : [String(safe(slide).plainText || safe(safe(slide).text).text || "")];
    const seenLines = new Set();
    const dedupedLines = [];
    sourceChunks.forEach((chunk) => {
      String(chunk || "")
        .split(/\r?\n/)
        .forEach((line) => {
          const clean = String(line || "").replace(/\u00a0/g, " ").trim();
          if (!clean) return;
          const key = normalizeLineKey(clean);
          // So remove quando houver solicitacao explicita. Nao inferir titulo pela letra.
          if (removeTitleFromLyrics && slideIndex === 0 && isTitleEquivalentLine(clean)) return;
          if (dedupeLines) {
            if (seenLines.has(key)) return;
            seenLines.add(key);
          }
          dedupedLines.push(clean);
        });
    });
    if (!dedupedLines.length && sourceChunks.length) {
      sourceChunks.forEach((chunk) => {
        String(chunk || "")
          .split(/\r?\n/)
          .forEach((line) => {
            const clean = String(line || "").replace(/\u00a0/g, " ").trim();
            if (!clean) return;
            const key = normalizeLineKey(clean);
            if (dedupeLines) {
              if (seenLines.has(key)) return;
              seenLines.add(key);
            }
            dedupedLines.push(clean);
          });
      });
    }
    const buildLyricBlocks = () => {
      const blocks = [];
      const seen = new Set();
      const collectFrom = lyricSources.length ? lyricSources : texts;
      collectFrom.forEach((item) => {
        const sourceBlocks = Array.isArray(item.richTextBlocks) ? item.richTextBlocks : null;
        if (!sourceBlocks || !sourceBlocks.length) {
          const fallbackLine = String(item.text || "").trim();
          if (!fallbackLine) return;
          const key = normalizeLineKey(fallbackLine);
          if (removeTitleFromLyrics && slideIndex === 0 && isTitleEquivalentLine(fallbackLine)) return;
          if (dedupeLines) {
            if (seen.has(key)) return;
            seen.add(key);
          }
          blocks.push({
            align: item.align === "right" ? "r" : item.align === "center" ? "ctr" : "l",
            style: {
              font: item.font || lyricsDefaults.font,
              sizePt: Math.max(12, Number(item.size || lyricsDefaults.size) / PT_TO_PX),
              color: buildColorFill(item.color || lyricsDefaults.color),
              bold: Boolean(item.bold),
              italic: Boolean(item.italic)
            },
            text: fallbackLine,
            runs: [
              {
                type: "text",
                text: fallbackLine,
                style: {}
              }
            ]
          });
          return;
        }
        sourceBlocks.forEach((block) => {
          const lineText = String(
            (Array.isArray(block.runs) && block.runs.length
              ? block.runs
                  .map((run) => (run.type === "break" ? "\n" : String(run.text || "")))
                  .join("")
              : block.text) || ""
          ).trim();
          if (!lineText) return;
          const key = normalizeLineKey(lineText);
          if (removeTitleFromLyrics && slideIndex === 0 && isTitleEquivalentLine(lineText)) return;
          if (dedupeLines) {
            if (seen.has(key)) return;
            seen.add(key);
          }
          const blockStyle = {
            ...(block.style || {}),
            font: (block.style && block.style.font) || item.font || lyricsDefaults.font,
            sizePt:
              (block.style && Number.isFinite(Number(block.style.sizePt)) && Number(block.style.sizePt)) ||
              Math.max(12, Number(item.size || lyricsDefaults.size) / PT_TO_PX),
            color:
              (block.style && block.style.color) ||
              buildColorFill(item.color || lyricsDefaults.color),
            bold:
              block.style && Object.prototype.hasOwnProperty.call(block.style, "bold")
                ? Boolean(block.style.bold)
                : Boolean(item.bold),
            italic:
              block.style && Object.prototype.hasOwnProperty.call(block.style, "italic")
                ? Boolean(block.style.italic)
                : Boolean(item.italic)
          };
          const runs = Array.isArray(block.runs) && block.runs.length
            ? block.runs.map((run) => ({
                type: run.type || "text",
                text: run.text || "",
                style: run.style ? { ...run.style } : {}
              }))
            : [{ type: "text", text: lineText, style: {} }];
          blocks.push({
            align: block.align || "l",
            style: blockStyle,
            lineSpacing: block.lineSpacing || null,
            spaceBefore: block.spaceBefore || null,
            spaceAfter: block.spaceAfter || null,
            text: lineText,
            runs
          });
        });
      });
      return blocks;
    };

    let lyricsText = dedupedLines.join("\n").trim();
    const preserveEditedLyrics = editedInLevita && !removeTitleFromLyrics &&
      lyricSources.length === 1 && Array.isArray(primaryLyricSource?.richTextBlocks);
    const lyricBlocks = preserveEditedLyrics ? primaryLyricSource.richTextBlocks : buildLyricBlocks();
    if (!lyricsText) {
      lyricsText = buildPlainTextFromBlocks(lyricBlocks).trim();
    }
    if (!lyricsText) {
      lyricsText = String(
        safe(slide).plainText ||
          safe(safe(slide).text).text ||
          (primaryLyricSource ? primaryLyricSource.text : "") ||
          ""
      ).trim();
    }
    const lyrics = primaryLyricSource ? cloneElement(primaryLyricSource) : createTextElement();
    const lyricsUserEdited = Boolean(
      primaryLyricSource &&
      (preserveEditedLyrics ||
        primaryLyricSource.__userModifiedStyle ||
        primaryLyricSource.__userModifiedBounds ||
        safe(safe(primaryLyricSource.source).meta).userEdited)
    );
    if (primaryLyricSource && lyricsUserEdited) {
      lyrics.font = primaryLyricSource.font || lyricsDefaults.font;
      lyrics.size = resolveEditorFontSize(primaryLyricSource.size, lyricsDefaults.size);
      lyrics.color = primaryLyricSource.color || lyricsDefaults.color;
      lyrics.bold = Boolean(primaryLyricSource.bold);
      lyrics.italic = Boolean(primaryLyricSource.italic);
      lyrics.lineSpacing = primaryLyricSource.lineSpacing || null;
      lyrics.paragraphSpacing = primaryLyricSource.paragraphSpacing || null;
      lyrics.padding = primaryLyricSource.padding || lyrics.padding;
      lyrics.align = resolveAlign(primaryLyricSource.align || lyricsDefaults.align);
      lyrics.valign = primaryLyricSource.valign || lyricsDefaults.valign;
    } else {
      lyrics.font = lyricsDefaults.font;
      lyrics.size = lyricsDefaults.size;
      lyrics.color = lyricsDefaults.color;
      lyrics.bold = lyricsDefaults.bold;
      lyrics.italic = lyricsDefaults.italic;
      lyrics.align = lyricsDefaults.align;
      lyrics.valign = lyricsDefaults.valign;
      lyrics.uppercase = lyricsDefaults.uppercase;
      if (primaryLyricSource) {
        lyrics.lineSpacing = primaryLyricSource.lineSpacing || null;
        lyrics.paragraphSpacing = primaryLyricSource.paragraphSpacing || null;
        lyrics.padding = primaryLyricSource.padding || lyrics.padding;
      }
    }
    const resolveHexColor = (value) => String(hexFromColor(value) || "").trim().toLowerCase();
    const isTooDark = (value) => {
      const rgb = hexToRgb(resolveHexColor(value));
      if (!rgb) return false;
      // Luminancia relativa simples para evitar texto preto invisivel no tema levita.
      const luminance = (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
      return luminance < 0.22;
    };
    lyrics.text = lyricsText || " ";
    lyrics.textRole = "lyrics";
    if (!lyrics.align) lyrics.align = lyricsDefaults.align;
    if (!lyrics.valign) lyrics.valign = lyricsDefaults.valign;
    if (!lyrics.color || (!lyricsUserEdited && isTooDark(lyrics.color))) {
      lyrics.color = lyricsDefaults.color;
    }
    const useRichText = Array.isArray(lyricBlocks) && lyricBlocks.length > 0;
    lyrics.richText = useRichText;
    lyrics.richTextBlocks = useRichText
      ? normalizeRichTextColors(lyricBlocks, lyrics.color || lyricsDefaults.color)
      : null;
    if (Array.isArray(lyrics.richTextBlocks) && lyrics.richTextBlocks.length) {
      const blockFallbackColor = buildColorFill(lyrics.color || lyricsDefaults.color);
      lyrics.richTextBlocks = lyrics.richTextBlocks.map((block) => {
        const safeStyle = safe(block).style || {};
        const resolvedBlockColor = lyricsUserEdited
          ? (safeStyle.color || blockFallbackColor)
          : blockFallbackColor;
        const resolvedBlockFont = lyricsUserEdited ? (safeStyle.font || lyrics.font) : lyrics.font;
        const resolvedBlockSizePt = lyricsUserEdited
          ? (safeStyle.sizePt || lyrics.size / PT_TO_PX)
          : lyrics.size / PT_TO_PX;
        const runs = Array.isArray(block.runs) ? block.runs : [];
        return {
          ...block,
          align: lyricsUserEdited ? (block.align || mapAlignToPpt(lyrics.align)) : mapAlignToPpt(lyrics.align),
          style: {
            ...safeStyle,
            font: resolvedBlockFont,
            sizePt: resolvedBlockSizePt,
            color: resolvedBlockColor
          },
          runs: runs.map((run) => {
            if (run.type === "break") return { type: "break" };
            const runStyle = safe(run).style || {};
            return {
              ...run,
              style: {
                ...runStyle,
                font: lyricsUserEdited ? (runStyle.font || resolvedBlockFont) : resolvedBlockFont,
                sizePt: lyricsUserEdited ? (runStyle.sizePt || resolvedBlockSizePt) : resolvedBlockSizePt,
                color: lyricsUserEdited ? (runStyle.color || resolvedBlockColor) : (runStyle.color || resolvedBlockColor)
              }
            };
          })
        };
      });
    }
    lyrics.richTextHtml = "";
    if (useRichText) {
      lyrics.text = buildPlainTextFromBlocks(lyrics.richTextBlocks);
    }
    if (!lyricsUserEdited || !Number.isFinite(lyrics.x) || !Number.isFinite(lyrics.w) || lyrics.w <= 0) {
      lyrics.x = lyricsDefaults.x;
      lyrics.y = lyricsDefaults.y;
      lyrics.w = lyricsDefaults.w;
      lyrics.h = lyricsDefaults.h;
    }
    lyrics.z = normalized.length;
    normalized.push(lyrics);

    const extraImages = images.filter(
      (item) => !bg || (item !== bg && (!bg.id || item.id !== bg.id))
    );
    if (editedInLevita) {
      const extraTexts = lyricSources.filter((item) => !primaryLyricSource || item.id !== primaryLyricSource.id);
      [...extraImages, ...shapes, ...repeatTexts, ...extraTexts].forEach((extra) => {
        const clonedExtra = cloneElement(extra) || clonePlain(extra);
        clonedExtra.z = normalized.length;
        normalized.push(clonedExtra);
      });
    } else {
      [...extraImages, ...braces, ...repeatTexts].forEach((extra) => {
        const clonedExtra = cloneElement(extra) || clonePlain(extra);
        clonedExtra.z = normalized.length;
        normalized.push(clonedExtra);
      });
    }

    return normalized.map((item, index) => ({ ...item, z: index }));
  };

  const convertSourceSlideToEditor = (slide, slideSize, assetBase, options = {}) => {
    const hasValidSlideSize =
      slideSize &&
      Number(slideSize.cx) > 0 &&
      Number(slideSize.cy) > 0;
    let size = hasValidSlideSize ? slideSize : getSlideSize(state.sourceSong, slide);
    const elements = [];
    const objects = Array.isArray(slide.objects) ? slide.objects : [];
    const forceLevita = Boolean(options.forceLevita);
    const isTitleCard = forceLevita && getRenderer()?.helpers?.isLevitaTitleCard(slide);
    const titleObject = isTitleCard ? objects.find((object) => object?.type === "text") : null;
    const slideIndex = Number(options.slideIndex || 0);
    const totalSlides = Number(options.totalSlides || 0);
    const editedInLevita = Boolean(options.editedInLevita);
    if (
      forceLevita &&
      (!safe(size).cx || !safe(size).cy || Number(size.cx) <= 2 || Number(size.cy) <= 2)
    ) {
      size = { cx: 1280, cy: 720 };
    }
    const sizeIsEmu =
      safe(size).unit === "emu" ||
      Number(safe(size).cx) > 10000 ||
      Number(safe(size).cy) > 10000;
    const decodeStrokeWidth = (rawWidth, fallback = 2) => {
      const widthNum = Number(rawWidth || 0);
      if (!widthNum) return fallback;
      if (sizeIsEmu || widthNum > 100) {
        return Math.max(1, widthNum / EMU_PER_PT);
      }
      return Math.max(1, Math.round(widthNum));
    };
    const getFallbackBounds = (obj) => {
      if (!safe(size).cx || !safe(size).cy) return null;
      if (!forceLevita) return null;
      const meta = safe(obj).meta || {};
      const role = String(meta.textRole || meta.themeRole || "").toLowerCase();
      const isTitleLike = obj === titleObject || role.includes("title") || role.includes("band");
      if (obj.type === "image") {
        return { x: 0, y: 0, cx: size.cx, cy: size.cy, rot: 0 };
      }
      if (obj.type === "text") {
        const themeBounds = resolveLevitaThemeTextDefaults(slideIndex, totalSlides, isTitleLike ? "title" : "lyrics");
        return {
          x: Math.round(size.cx * themeBounds.x),
          y: Math.round(size.cy * themeBounds.y),
          cx: Math.round(size.cx * themeBounds.w),
          cy: Math.round(size.cy * themeBounds.h),
          rot: 0
        };
      }
      if (obj.type === "shape") {
        return {
          x: Math.round(size.cx * 0.1),
          y: Math.round(size.cy * 0.2),
          cx: Math.round(size.cx * 0.3),
          cy: Math.round(size.cy * 0.2),
          rot: 0
        };
      }
      return null;
    };
    objects.forEach((obj, objIndex) => {
      let bounds = safe(obj).bounds;
      if ((!bounds || !safe(size).cx || !safe(size).cy) && forceLevita) {
        bounds = getFallbackBounds(obj, objIndex);
      }
      if (!bounds || !safe(size).cx || !safe(size).cy) return;
      const parsedZ = Number(safe(obj).z);
      const objZ = Number.isFinite(parsedZ) ? parsedZ : elements.length;
      const meta = safe(obj).meta || {};
      const themeRole = meta.themeRole || safe(obj).themeRole || "";
      const helpers = getRenderer()?.helpers;
      let textRole = meta.textRole || meta.role || "";
      if (obj === titleObject) textRole = "title";
      else if (helpers?.isLevitaRepeatObject(obj)) textRole = "marker";
      else if (helpers?.isLevitaNavObject(obj)) textRole = "nav";
      const rel = {
        x: (bounds.x || 0) / size.cx,
        y: (bounds.y || 0) / size.cy,
        w: (bounds.cx || 0) / size.cx,
        h: (bounds.cy || 0) / size.cy
      };
      const shapeName = safe(safe(obj).shape).name || safe(safe(obj).shape).prst || "";
      const isRightBrace =
        shapeName === "rightBrace" ||
        (!shapeName && String(safe(obj).name || "").includes("Google Shape;6083"));
      const isBraceOrBracket =
        isRightBrace ||
        shapeName === "leftBrace" ||
        shapeName === "rightBracket" ||
        shapeName === "leftBracket";
      const hasObjVisibleText =
        Boolean(safe(meta).timer) ||
        Boolean(String(safe(safe(obj).text).text || safe(obj).plainText || "").trim()) ||
        (Array.isArray(safe(safe(obj).text).paragraphs) &&
          obj.text.paragraphs.some(
            (p) =>
              Boolean(String(safe(p).text || "").trim()) ||
              (Array.isArray(safe(p).runs) && p.runs.some((r) => Boolean(String(safe(r).text || "").trim())))
          ));
        if (obj.type === "image") {
          const anims = normalizeElementAnimationsList(obj.animations, obj.animation, objZ + 1);
          const rawImage = obj.image || obj.src || "";
          const resolvedSrc = resolveAsset(assetBase || state.assetBase, rawImage);
          elements.push({
            ...createImageElement(resolvedSrc),
            id: obj.id ? String(obj.id) : createId(),
            ...rel,
            rotation: bounds.rot || 0,
            flipH: Boolean(bounds.flipH),
            flipV: Boolean(bounds.flipV),
            ...(themeRole ? { themeRole } : {}),
            z: objZ,
            src: resolvedSrc,
            image: rawImage || resolvedSrc,
            animation: anims[0] || normalizeElementAnimation("none", objZ + 1),
            animations: anims,
            source: obj
          });
          return;
        }
      if (isBraceOrBracket) {
        const resolvedShapeName = isRightBrace ? "rightBrace" : shapeName;
        const anims = normalizeElementAnimationsList(obj.animations, obj.animation, objZ + 1);
        elements.push({
          ...createShapeElement({
            shape: resolvedShapeName,
            color: "transparent",
            stroke: hexFromColor(safe(obj.line).fill),
            strokeWidth: safe(obj.line).width ? decodeStrokeWidth(obj.line.width, 2) : 2,
            rotation: bounds.rot || 0,
            flipH: Boolean(bounds.flipH),
            flipV: Boolean(bounds.flipV)
          }),
          id: obj.id ? String(obj.id) : createId(),
          ...rel,
          z: objZ,
          ...(themeRole ? { themeRole } : {}),
          ...(meta.userEdited ? { __userModifiedStyle: true, __userModifiedBounds: true } : {}),
          animation: anims[0] || normalizeElementAnimation("none", objZ + 1),
          animations: anims,
          source: obj
        });
        return;
      }
      if (obj.type === "text" && (hasObjVisibleText || !shapeName || shapeName === "rect")) {
        const { style, align } = pickTextStyle(obj);
        const roleGuess = String(textRole || themeRole || "").toLowerCase();
        const themeDefaults = resolveLevitaThemeTextDefaults(
          slideIndex,
          totalSlides,
          roleGuess.includes("title") || roleGuess.includes("band") ? "title" : "lyrics"
        );
        const isObjUserEdited = Boolean(meta.userEdited || editedInLevita);
        const resolvedColor =
          forceLevita && !isObjUserEdited && !style.color
            ? themeDefaults.color
            : hexFromColor(style.color);
        const fontSize = style.sizePt
          ? style.sizePt * PT_TO_PX
          : (forceLevita ? themeDefaults.size : 32);
        const resolvedFont = resolveEditorFontName(style.font) || (forceLevita ? themeDefaults.font : "Inter");
        ensureFontOption(resolvedFont);
        const textBox = obj.textBox || null;
        const padding = buildTextPadding(textBox, bounds);
        const richTextBlocks = extractRichTextBlocks(obj);
        const rawText =
          String(safe(safe(obj).text).text || "") ||
          String(safe(obj).plainText || "") ||
          (Array.isArray(richTextBlocks) ? buildPlainTextFromBlocks(richTextBlocks) : "") ||
          "";
        if (forceLevita && !textRole) {
          textRole = "lyrics";
        }
        const firstParagraph = Array.isArray(safe(safe(obj).text).paragraphs) ? obj.text.paragraphs[0] : null;
        const timerMeta = safe(safe(obj).meta).timer;
        const uppercase = Boolean(meta.uppercase);
        const timer =
          timerMeta && typeof timerMeta === "object"
            ? {
                mode: timerMeta.mode || "clock",
                seconds: Number(timerMeta.seconds || 0)
              }
            : null;
        const textAnims = normalizeElementAnimationsList(obj.animations, obj.animation, objZ + 1);
        const nextElement = {
          ...createTextElement(),
          id: obj.id ? String(obj.id) : createId(),
          ...rel,
          text: rawText,
          font: resolvedFont,
          size: Math.round(fontSize),
          color: resolvedColor,
          align: style.color || firstParagraph?.align ? resolveAlign(align) : (forceLevita ? themeDefaults.align : resolveAlign(align)),
          bold: typeof style.bold === "boolean" ? Boolean(style.bold) : (forceLevita ? themeDefaults.bold : false),
          italic: Boolean(style.italic),
          uppercase,
          rotation: bounds.rot || 0,
          wrap: safe(textBox).wrap || "square",
          valign: resolveVerticalAlign(safe(textBox).anchor, forceLevita ? themeDefaults.valign : "flex-start"),
          padding,
          lineSpacing: safe(firstParagraph).lineSpacing || null,
          paragraphSpacing: safe(firstParagraph).spaceAfter || null,
          richText: Array.isArray(richTextBlocks) && richTextBlocks.length > 0,
          richTextBlocks: Array.isArray(richTextBlocks) && richTextBlocks.length ? richTextBlocks : null,
          timer,
          animation: textAnims[0] || normalizeElementAnimation("none", objZ + 1),
          animations: textAnims,
          z: objZ,
          ...(meta.userEdited ? { __userModifiedStyle: true, __userModifiedBounds: true } : {}),
          source: obj
        };
        if (
          forceLevita &&
          (!nextElement.color || nextElement.color.toLowerCase() === "#000000")
        ) {
          nextElement.color = themeDefaults.color;
        }
        if (forceLevita && !String(nextElement.text || "").trim() && nextElement.richTextBlocks) {
          nextElement.text = buildPlainTextFromBlocks(nextElement.richTextBlocks);
        }
        if (forceLevita && !nextElement.valign) {
          nextElement.valign = themeDefaults.valign;
        }
        if (themeRole) nextElement.themeRole = themeRole;
        if (textRole) nextElement.textRole = textRole;
        if (timer) applyTimerText(nextElement);
        elements.push(nextElement);
        return;
      }
      const fillColor = extractValidColor(obj.fill, "transparent");
      let strokeWidth = safe(obj.line).width ? decodeStrokeWidth(obj.line.width, 1) : 0;
      const hasStroke = strokeWidth > 0 && Boolean(safe(obj.line).fill);
      const strokeColor = hasStroke ? extractValidColor(safe(obj.line).fill, "transparent") : "transparent";
      if (strokeColor === "transparent") {
        strokeWidth = 0;
      }
      if (!hasObjVisibleText && fillColor === "transparent" && (strokeWidth === 0 || strokeColor === "transparent")) {
        return;
      }
      const shapeAnims = normalizeElementAnimationsList(obj.animations, obj.animation, objZ + 1);
      elements.push({
        ...createShapeElement({
          shape: shapeName || "rect",
          color: fillColor,
          stroke: strokeColor,
          strokeWidth,
          rotation: bounds.rot || 0,
          flipH: Boolean(bounds.flipH),
          flipV: Boolean(bounds.flipV)
        }),
        id: obj.id ? String(obj.id) : createId(),
        ...rel,
        z: objZ,
        ...(themeRole ? { themeRole } : {}),
        animation: shapeAnims[0] || normalizeElementAnimation("none", objZ + 1),
        animations: shapeAnims,
        source: obj
      });
    });

    const hasTextContent = elements.some((item) => {
      if (item.type !== "text") return false;
      const plain = String(item.text || "").trim();
      if (plain) return true;
      if (Array.isArray(item.richTextBlocks) && item.richTextBlocks.length) {
        return String(buildPlainTextFromBlocks(item.richTextBlocks) || "").trim().length > 0;
      }
      return false;
    });
    if (forceLevita && !hasTextContent) {
      const fallbackText = String(safe(slide).plainText || safe(safe(slide).text).text || "").trim();
      if (fallbackText) {
        const themeDefaults = resolveLevitaThemeTextDefaults(
          slideIndex,
          totalSlides,
          isTitleCard ? "title" : "lyrics"
        );
        const fallbackElement = createTextElement();
        fallbackElement.text = fallbackText;
        fallbackElement.font = themeDefaults.font;
        fallbackElement.size = themeDefaults.size;
        fallbackElement.color = themeDefaults.color;
        fallbackElement.bold = themeDefaults.bold;
        fallbackElement.italic = themeDefaults.italic;
        fallbackElement.align = themeDefaults.align;
        fallbackElement.valign = themeDefaults.valign;
        fallbackElement.uppercase = themeDefaults.uppercase;
        fallbackElement.x = themeDefaults.x;
        fallbackElement.y = themeDefaults.y;
        fallbackElement.w = themeDefaults.w;
        fallbackElement.h = themeDefaults.h;
        fallbackElement.textRole = isTitleCard ? "title" : "lyrics";
        fallbackElement.z = elements.length;
        elements.push(fallbackElement);
      }
    }

    let finalElements = elements;
    if (forceLevita && !isTitleCard) {
      const lyricsDefaults = resolveLevitaThemeTextDefaults(slideIndex, totalSlides, "lyrics");
      finalElements = normalizeLevitaSlideElements(
        elements,
        slide,
        slideIndex,
        options.songTitle || safe(state.sourceSong).title || "",
        {
          preserveSource: Boolean(options.preserveSource),
          dedupeLines: options.dedupeLines,
          removeTitleFromLyrics: options.removeTitleFromLyrics,
          injectTitleElement: options.injectTitleElement,
          totalSlides,
          editedInLevita
        }
      );
      const getElementPlain = (item) => {
        if (!item || item.type !== "text") return "";
        const direct = String(item.text || "").trim();
        if (direct) return direct;
        if (Array.isArray(item.richTextBlocks) && item.richTextBlocks.length) {
          return String(buildPlainTextFromBlocks(item.richTextBlocks) || "").trim();
        }
        return "";
      };
      const hasLyricsText = finalElements.some((item) => {
        if (item.type !== "text") return false;
        const role = String(item.textRole || "").toLowerCase();
        if (role && role !== "lyrics") return false;
        return Boolean(getElementPlain(item));
      });
      const hasClearedLyrics = editedInLevita && finalElements.some((item) =>
        item.type === "text" && item.textRole === "lyrics" && item.source?.text?.text === ""
      );
      if (!hasLyricsText && !hasClearedLyrics) {
        const rawCandidates = [
          safe(slide).plainText,
          safe(safe(slide).text).text,
          options.slideFallbackText,
          options.songLyrics
        ];
        elements.forEach((item) => {
          if (item.type !== "text" || item.textRole === "marker" || item.textRole === "nav") return;
          rawCandidates.push(item.text);
          if (Array.isArray(item.richTextBlocks) && item.richTextBlocks.length) {
            rawCandidates.push(buildPlainTextFromBlocks(item.richTextBlocks));
          }
        });
        const fallbackText = rawCandidates
          .map((value) => String(value || "").replace(/\u00a0/g, " ").trim())
          .find((value) => Boolean(value)) || "";
        if (fallbackText) {
          const existingLyrics = finalElements.find(
            (item) => item.type === "text" && String(item.textRole || "").toLowerCase() === "lyrics"
          );
          if (existingLyrics) {
            existingLyrics.text = fallbackText;
            existingLyrics.richText = false;
            existingLyrics.richTextBlocks = null;
            existingLyrics.richTextHtml = "";
            if (!existingLyrics.font) existingLyrics.font = lyricsDefaults.font;
            if (!existingLyrics.size) existingLyrics.size = lyricsDefaults.size;
            if (!existingLyrics.color) existingLyrics.color = lyricsDefaults.color;
            if (!existingLyrics.align) existingLyrics.align = lyricsDefaults.align;
            if (!existingLyrics.valign) existingLyrics.valign = lyricsDefaults.valign;
          } else {
            const fallbackLyrics = createTextElement();
            fallbackLyrics.textRole = "lyrics";
            fallbackLyrics.text = fallbackText;
            fallbackLyrics.font = lyricsDefaults.font;
            fallbackLyrics.size = lyricsDefaults.size;
            fallbackLyrics.color = lyricsDefaults.color;
            fallbackLyrics.bold = lyricsDefaults.bold;
            fallbackLyrics.italic = lyricsDefaults.italic;
            fallbackLyrics.align = lyricsDefaults.align;
            fallbackLyrics.valign = lyricsDefaults.valign;
            fallbackLyrics.x = lyricsDefaults.x;
            fallbackLyrics.y = lyricsDefaults.y;
            fallbackLyrics.w = lyricsDefaults.w;
            fallbackLyrics.h = lyricsDefaults.h;
            fallbackLyrics.z = finalElements.length;
            finalElements.push(fallbackLyrics);
          }
        }
      }
    }
    const editorSlide = createSlide(slide);
    editorSlide.elements = finalElements;
    if (slide && slide.themeRole) {
      editorSlide.themeRole = slide.themeRole;
    }
    if (slide && slide.signGloss !== undefined) {
      editorSlide.signGloss =
        typeof slide.signGloss === "object" && slide.signGloss !== null
          ? clonePlain(slide.signGloss)
          : String(slide.signGloss || "");
    }
    return editorSlide;
  };

  const convertSongToEditor = (song) => {
    const splitLyricsByStanza = (lyrics) =>
      String(lyrics || "")
        .replace(/\r/g, "")
        .split(/\n\s*\n+/)
        .map((block) => String(block || "").trim())
        .filter(Boolean);

    const getSourceTextRole = (obj) =>
      String(
        safe(safe(obj).meta).textRole ||
        safe(safe(obj).meta).role ||
        safe(safe(obj).meta).themeRole ||
        ""
      )
        .trim()
        .toLowerCase();

    const getSourceTextArea = (obj) => {
      const bounds = safe(obj).bounds || {};
      return Math.max(0, Number(bounds.cx || 0)) * Math.max(0, Number(bounds.cy || 0));
    };

    const pickSourceTextObject = (sourceSlide, preferredRole = "lyrics") => {
      const textObjects = (Array.isArray(safe(sourceSlide).objects) ? sourceSlide.objects : [])
        .filter((item) => item?.type === "text" &&
          !getRenderer()?.helpers?.isLevitaRepeatObject(item) &&
          !getRenderer()?.helpers?.isLevitaNavObject(item));
      if (!textObjects.length) return null;

      const preferred = String(preferredRole || "").trim().toLowerCase();
      if (preferred) {
        const exact = textObjects.find((item) => {
          const role = getSourceTextRole(item);
          if (!role) return false;
          if (preferred === "title") {
            return role.includes("title") || role.includes("band");
          }
          return role === preferred || role.includes(preferred);
        });
        if (exact) return exact;
      }

      if (preferred === "lyrics") {
        const nonTitle = textObjects
          .filter((item) => {
            const role = getSourceTextRole(item);
            return !role || (!role.includes("title") && !role.includes("band"));
          })
          .sort((a, b) => getSourceTextArea(b) - getSourceTextArea(a));
        if (nonTitle.length) return nonTitle[0];
      }

      return textObjects
        .slice()
        .sort((a, b) => getSourceTextArea(b) - getSourceTextArea(a))[0] || null;
    };

    const buildLevitaTextOnlySlides = (editorSlides, sourceSong) => {
      const slides = Array.isArray(editorSlides) ? editorSlides : [];
      const lyricsFallback = String(sourceSong?.lyrics || "")
        .replace(/\u00a0/g, " ")
        .trim();
      const stanzaPool = splitLyricsByStanza(lyricsFallback || "");
      const sourceSlides = Array.isArray(sourceSong?.slides) ? sourceSong.slides : [];
      const ensureText = (slide, sourceSlide, index) => {
        const lyricsDefaults = resolveLevitaThemeTextDefaults(index, slides.length, "lyrics");
        const titleDefaults = resolveLevitaThemeTextDefaults(index, slides.length, "title");
        const sourceTextObject = pickSourceTextObject(sourceSlide, "lyrics");
        const sourceBlocksRaw = extractRichTextBlocks(sourceTextObject || sourceSlide);
        const sourceBlocks =
          Array.isArray(sourceBlocksRaw) && sourceBlocksRaw.length ? sourceBlocksRaw : null;
        const sourcePlainFromBlocks = sourceBlocks ? buildPlainTextFromBlocks(sourceBlocks) : "";
        const fallbackText =
          [
            sourcePlainFromBlocks,
            safe(sourceSlide).plainText,
            safe(safe(sourceSlide).text).text,
            safe(safe(sourceTextObject).plainText),
            safe(safe(sourceTextObject).text).text,
            stanzaPool[Math.max(0, Number(index || 0))],
            stanzaPool[0],
            lyricsFallback,
            safe(sourceSong).lyrics
          ]
            .map((value) => String(value || "").replace(/\u00a0/g, " ").trim())
            .find((value) => Boolean(value)) || "";
        const baseElement =
          (Array.isArray(slide?.elements)
            ? slide.elements.find(
                (item) =>
                  item.type === "text" &&
                  String(item.textRole || "").toLowerCase() === "lyrics"
              )
            : null) || createTextElement();
        const isEdited = Boolean(
          sourceSong?.editedInLevita ||
          baseElement.__userModifiedStyle ||
          baseElement.__userModifiedBounds ||
          safe(safe(baseElement.source).meta).userEdited
        );
        const textElement = {
          ...baseElement,
          textRole: "lyrics",
          text: fallbackText || lyricsFallback || "",
          richText: isEdited ? Boolean(baseElement.richText) : false,
          richTextBlocks: isEdited ? baseElement.richTextBlocks : null,
          richTextHtml: isEdited ? (baseElement.richTextHtml || "") : "",
          font: isEdited ? (baseElement.font || lyricsDefaults.font) : lyricsDefaults.font,
          size: isEdited ? resolveEditorFontSize(baseElement.size, lyricsDefaults.size) : lyricsDefaults.size,
          color: isEdited ? resolveElementColor(baseElement.color, lyricsDefaults.color) : lyricsDefaults.color,
          bold: isEdited ? Boolean(baseElement.bold) : lyricsDefaults.bold,
          italic: isEdited ? Boolean(baseElement.italic) : lyricsDefaults.italic,
          align: isEdited ? (baseElement.align || lyricsDefaults.align) : lyricsDefaults.align,
          valign: isEdited ? (baseElement.valign || lyricsDefaults.valign) : lyricsDefaults.valign,
          x: isEdited && Number.isFinite(Number(baseElement.x)) ? baseElement.x : lyricsDefaults.x,
          y: isEdited && Number.isFinite(Number(baseElement.y)) ? baseElement.y : lyricsDefaults.y,
          w: isEdited && Number.isFinite(Number(baseElement.w)) && Number(baseElement.w) > 0 ? baseElement.w : lyricsDefaults.w,
          h: isEdited && Number.isFinite(Number(baseElement.h)) && Number(baseElement.h) > 0 ? baseElement.h : lyricsDefaults.h,
          z: 0
        };
        const titleElements = Array.isArray(slide?.elements)
          ? slide.elements
              .filter(
                (item) =>
                  item?.type === "text" &&
                  String(item.textRole || "").toLowerCase() === "title"
              )
              .map((item, itemIndex) => ({ ...item, z: itemIndex }))
          : [];
        if (!titleElements.length && Number(index || 0) === 0) {
          const titleText = String(sourceSong?.title || "").trim();
          if (titleText) {
            const titleElement = createTextElement();
            titleElement.textRole = "title";
            titleElement.text = titleText;
            titleElement.font = titleDefaults.font;
            titleElement.size = titleDefaults.size;
            titleElement.color = titleDefaults.color;
            titleElement.align = titleDefaults.align;
            titleElement.valign = titleDefaults.valign;
            titleElement.bold = titleDefaults.bold;
            titleElement.italic = titleDefaults.italic;
            titleElement.uppercase = titleDefaults.uppercase;
            titleElement.x = titleDefaults.x;
            titleElement.y = titleDefaults.y;
            titleElement.w = titleDefaults.w;
            titleElement.h = titleDefaults.h;
            titleElement.z = 0;
            titleElements.push(titleElement);
          }
        }
        textElement.z = titleElements.length;
        const isGifItem = (item) => /\.gif(\?|$)/i.test(String(item?.image || item?.src || ""));
        const isFullSlideBgImage = (item) =>
          item?.type === "image" &&
          !isGifItem(item) &&
          (item.themeRole === "bg" ||
            (item.x === 0 && item.y === 0 && item.w >= 0.99 && item.h >= 0.99 && item.z === 0));
        const extraElements = Array.isArray(slide?.elements)
          ? slide.elements.filter((item) => {
              if (!item) return false;
              if (item.id === baseElement.id) return false;
              if (item.type === "text" && String(item.textRole || "").toLowerCase() === "title") return false;
              if (item.textRole === "marker") return true;
              if (isEdited) return true;
              if (item.type === "image") return !isFullSlideBgImage(item);
              if (item.type === "shape") return true;
              return false;
            })
          : [];
        return { ...slide, elements: [...titleElements, textElement, ...extraElements] };
      };
      if (!slides.length) {
        const fallback = createSlide();
        return [ensureText(fallback, sourceSlides[0] || {}, 0)];
      }
      return slides.map((slide, index) => {
        const sourceSlide = sourceSlides[index] || {};
        return getRenderer()?.helpers?.hasPositionedRepeat(sourceSlide)
          ? slide : ensureText(slide, sourceSlide, index);
      });
    };

    const ensureForceLevitaSlideText = (
      editorSlide,
      sourceSlide,
      sourceSong,
      slideIndex,
      options = {}
    ) => {
      if (!editorSlide || !Array.isArray(editorSlide.elements)) return editorSlide;
      const preserveRichText = Boolean(options.preserveRichText);
      const totalSlides = Number(options.totalSlides || (Array.isArray(sourceSong?.slides) ? sourceSong.slides.length : 0));
      const editedInLevita = Boolean(options.editedInLevita || sourceSong?.editedInLevita);
      const lyricsDefaults = resolveLevitaThemeTextDefaults(slideIndex, totalSlides, "lyrics");
      const titleDefaults = resolveLevitaThemeTextDefaults(slideIndex, totalSlides, "title");
      const stanzaPool = splitLyricsByStanza(sourceSong?.lyrics || "");
      const sourceTextObject = pickSourceTextObject(sourceSlide, "lyrics");
      const sourceBlocksRaw = extractRichTextBlocks(sourceTextObject || sourceSlide);
      const sourceBlocks =
        Array.isArray(sourceBlocksRaw) && sourceBlocksRaw.length ? sourceBlocksRaw : null;
      const sourcePlainFromBlocks = sourceBlocks ? buildPlainTextFromBlocks(sourceBlocks) : "";
      const fallbackText =
        [
          sourcePlainFromBlocks,
          safe(sourceSlide).plainText,
          safe(safe(sourceSlide).text).text,
          safe(safe(sourceTextObject).plainText),
          safe(safe(sourceTextObject).text).text,
          stanzaPool[Math.max(0, Number(slideIndex || 0))],
          stanzaPool[0],
          safe(sourceSong).lyrics
        ]
          .map((value) => String(value || "").replace(/\u00a0/g, " ").trim())
          .find((value) => Boolean(value)) || "";

      const plainFromElement = (element) => {
        if (!element || element.type !== "text") return "";
        const direct = String(element.text || "").trim();
        if (direct) return direct;
        if (Array.isArray(element.richTextBlocks) && element.richTextBlocks.length) {
          return String(buildPlainTextFromBlocks(element.richTextBlocks) || "").trim();
        }
        return "";
      };

      let lyricsElement =
        editorSlide.elements.find(
          (item) => item.type === "text" && String(item.textRole || "").toLowerCase() === "lyrics"
        ) ||
        editorSlide.elements.find((item) => item.type === "text" &&
          item.textRole !== "marker" && item.textRole !== "nav") ||
        null;

      if (!lyricsElement && fallbackText) {
        lyricsElement = createTextElement();
        lyricsElement.textRole = "lyrics";
        lyricsElement.x = lyricsDefaults.x;
        lyricsElement.y = lyricsDefaults.y;
        lyricsElement.w = lyricsDefaults.w;
        lyricsElement.h = lyricsDefaults.h;
        lyricsElement.z = editorSlide.elements.length;
        editorSlide.elements.push(lyricsElement);
      }

      if (!lyricsElement) return editorSlide;

      if (!editedInLevita) {
        editorSlide.elements = (editorSlide.elements || []).filter((item) => {
          if (!item || item.type !== "text") return true;
          const role = String(item.textRole || "").toLowerCase();
          if (item.id === lyricsElement.id) return true;
          return role === "title" || role === "marker";
        });
      }

      const titleText =
        String(sourceSong?.title || "").trim() ||
        String(safe(sourceSlide).title || safe(safe(sourceSlide).meta).title || "").trim();
      const hasTitleElement = editorSlide.elements.some(
        (item) => item && item.type === "text" && String(item.textRole || "").toLowerCase() === "title"
      );
      if (Number(slideIndex || 0) === 0 && titleText && !hasTitleElement) {
        const titleElement = createTextElement();
        titleElement.textRole = "title";
        titleElement.text = titleText;
        titleElement.font = titleDefaults.font;
        titleElement.size = titleDefaults.size;
        titleElement.color = titleDefaults.color;
        titleElement.align = titleDefaults.align;
        titleElement.valign = titleDefaults.valign;
        titleElement.bold = titleDefaults.bold;
        titleElement.italic = titleDefaults.italic;
        titleElement.uppercase = titleDefaults.uppercase;
        titleElement.x = titleDefaults.x;
        titleElement.y = titleDefaults.y;
        titleElement.w = titleDefaults.w;
        titleElement.h = titleDefaults.h;
        titleElement.z = 1;
        editorSlide.elements.unshift(titleElement);
      }

      if (preserveRichText && sourceTextObject && !lyricsElement.source) {
        lyricsElement.source = sourceTextObject;
      }

      const hasClearedLyrics = editedInLevita && lyricsElement.source?.text?.text === "";
      if (!hasClearedLyrics && !plainFromElement(lyricsElement) && fallbackText) {
        lyricsElement.text = fallbackText;
      }

      const resolvedText = hasClearedLyrics ? "" : (
        plainFromElement(lyricsElement) ||
        fallbackText ||
        sourcePlainFromBlocks ||
        " "
      );
      if (preserveRichText) {
        if (
          !Array.isArray(lyricsElement.richTextBlocks) ||
          !lyricsElement.richTextBlocks.length
        ) {
          if (sourceBlocks && sourceBlocks.length) {
            lyricsElement.richTextBlocks = sourceBlocks;
          } else if (resolvedText) {
            const sizePt = (lyricsElement.size ? lyricsElement.size / PT_TO_PX : lyricsDefaults.sizePt);
            const color = lyricsElement.color
              ? buildColorFill(lyricsElement.color)
              : buildColorFill(lyricsDefaults.color);
            const align = mapAlignToPpt(lyricsElement.align || lyricsDefaults.align);
            lyricsElement.richTextBlocks = String(resolvedText)
              .split(/\r?\n/)
              .map((line) => ({
                text: line,
                align,
                runs: [
                  {
                    text: line,
                    style: {
                      sizePt,
                      font: lyricsElement.font || lyricsDefaults.font,
                      color
                    }
                  }
                ]
              }));
          }
        }
        if (Array.isArray(lyricsElement.richTextBlocks) && lyricsElement.richTextBlocks.length) {
          lyricsElement.richText = true;
          lyricsElement.text = buildPlainTextFromBlocks(lyricsElement.richTextBlocks) || resolvedText;
        } else {
          lyricsElement.text = resolvedText;
          lyricsElement.richText = false;
          lyricsElement.richTextBlocks = null;
          lyricsElement.richTextHtml = "";
        }
      } else {
        // Para slides LEVITA, edicao deve abrir com texto simples visivel.
        // A projecao continua usando o JSON original para estilos/runs.
        lyricsElement.text = resolvedText;
        lyricsElement.richText = false;
        lyricsElement.richTextBlocks = null;
        lyricsElement.richTextHtml = "";
      }

      if (!lyricsElement.font) lyricsElement.font = lyricsDefaults.font;
      lyricsElement.size = resolveEditorFontSize(lyricsElement.size, lyricsDefaults.size);
      const normalizedColor = String(hexFromColor(lyricsElement.color) || "").trim().toLowerCase();
      if (!normalizedColor || normalizedColor === "#000000") {
        lyricsElement.color = lyricsDefaults.color;
      }
      if (!lyricsElement.align) lyricsElement.align = lyricsDefaults.align;
      if (!lyricsElement.valign) lyricsElement.valign = lyricsDefaults.valign;
      if (!Number.isFinite(Number(lyricsElement.x))) lyricsElement.x = lyricsDefaults.x;
      if (!Number.isFinite(Number(lyricsElement.y))) lyricsElement.y = lyricsDefaults.y;
      if (!Number.isFinite(Number(lyricsElement.w)) || Number(lyricsElement.w) <= 0) lyricsElement.w = lyricsDefaults.w;
      if (!Number.isFinite(Number(lyricsElement.h)) || Number(lyricsElement.h) <= 0) lyricsElement.h = lyricsDefaults.h;
      return editorSlide;
    };

    const slides = [];
    const assetBase = song.assetBase || "";
    const slideSize = song.slideSize || null;
    const compactSong = isCompactSong(song);
    const editedInLevita = Boolean(song?.editedInLevita);
    const totalSongSlides = Array.isArray(song?.slides) ? song.slides.length : 0;
    const forceLevitaSong =
      Boolean(song?.forceLevita) ||
      compactSong ||
      (Array.isArray(song?.tags) &&
        song.tags.some((tag) => String(tag || "").toUpperCase() === "LEVITA"));
    (song.slides || []).forEach((slide, index) => {
      const slideFallbackText = String(
        safe(slide).plainText || safe(safe(slide).text).text || ""
      ).trim();
      const useLevitaLayout = forceLevitaSong && !getRenderer()?.helpers?.hasPositionedRepeat(slide);
      const converted = convertSourceSlideToEditor(slide, slideSize, assetBase, {
        forceLevita: useLevitaLayout,
        slideIndex: index,
        totalSlides: totalSongSlides,
        editedInLevita,
        songTitle: song?.title || "",
        songLyrics: song?.lyrics || "",
        slideFallbackText,
        preserveSource: compactSong,
        dedupeLines: !compactSong && !editedInLevita,
        removeTitleFromLyrics: false,
        injectTitleElement: true
      });
      slides.push(
        useLevitaLayout && !getRenderer()?.helpers?.isLevitaTitleCard(slide)
          ? ensureForceLevitaSlideText(converted, slide, song, index, {
              preserveRichText: compactSong || editedInLevita,
              totalSlides: totalSongSlides,
              editedInLevita
            })
          : converted
      );
    });
    if (forceLevitaSong) {
      if (compactSong || editedInLevita) {
        return slides;
      }
      return buildLevitaTextOnlySlides(slides, song);
    }
    if (!slides.length) {
      const fallback = createSlide();
      const text = createTextElement();
      text.text = String(song?.lyrics || song?.title || "");
      text.align = "left";
      text.x = 0.1;
      text.y = 0.26;
      text.w = 0.8;
      text.h = 0.56;
      fallback.elements = [text];
      slides.push(fallback);
    }
    return slides;
  };

  const loadSong = async (song) => {
    if (!song) return false;
    if (state.selectedSong && !state.loadFailed) {
      const isSame = isThemeEditor
        ? (song.themeId && state.selectedSong.themeId && song.themeId === state.selectedSong.themeId) ||
          (song.key && state.selectedSong.key && song.key === state.selectedSong.key)
        : isCustom
          ? (song.file && state.selectedSong.file && song.file === state.selectedSong.file)
          : (song.collectionId === state.selectedSong.collectionId && song.file === state.selectedSong.file);
      if (isSame) return true;
      if (rootRef?.querySelector("[data-action='export-json']")?.disabled) {
        showToast("Aguarde o salvamento em andamento.", "info");
        return false;
      }
      commitInlineEditNow(true);
      updateSongDraftStatus();
      if (songDraftDirty) {
        const message =
          "Se trocar de item agora, as alterações não salvas serão descartadas. Você pode continuar no editor e salvar.";
        const discard = await window.LevitaConfirmModal.confirm({
          title: "Alterações não salvas",
          message,
          confirmLabel: "Descartar e trocar",
          cancelLabel: "Continuar editando",
          danger: true
        });
        if (!discard) return false;
      }
    }
    const request = ++songLoadRequest;
    lastSlidesStripSignature = "";
    lastAnimatedCanvasKey = "";
    lastAccessibilityGridKey = "";
    accessibilityPanelDirty = true;
    dirtyThumbnailSlideIds.clear();
    historyDirtySlideIds.clear();
    
    // ✅ Evita perder richText ao trocar de louvor
    commitInlineEditNow(true);
    if (isThemeEditor) {
      state.sourceSongIsCompact = false;
      const ok = await loadThemeSong(song);
      renderLibrary((getDom("search", "#editor-search") || {}).value || "", { activeOnly: true });
      return Boolean(ok);
    }
    if (isCustom) {
      if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.load_custom_presentation) return false;
      try {
        const data = await window.pywebview.api.load_custom_presentation(song.file);
        if (request !== songLoadRequest) return false;
        if (!data || !Array.isArray(data.slides)) {
          showToast(`Erro ao carregar apresentação "${song.title || song.file}".`, "error");
          return false;
        }
        if (!data.title && !song.title && !data.slides.length) return false;
        song.title = data.title || song.title;
        state.loadFailed = false;
        state.selectedSong = song;
        state.sourceSong = data;
        const status = getDom("customSaveStatus", "#custom-editor-save-status");
        if (status) status.textContent = "";
        state.sourceSongIsCompact = isCompactSong(data);
        const songBpm = normalizeSongBpm(
          safe(data).bpm ?? safe(song).bpm ?? 60
        );
        state.sourceSong.bpm = songBpm;
        state.selectedSong.bpm = songBpm;
        state.assetBase = data.assetBase || "";
        state.slideSize = normalizeSlideSize(data.slideSize);
        state.sourceSong.slideSize = state.slideSize;
        state.customThemeId = normalizeThemeId(data.themeId, DEFAULT_THEME_ID);
        state.sourceSong.themeId = state.customThemeId;
        state.slides = convertSongToEditor(data);
        state.activeSlideId = (state.slides[0] ? state.slides[0].id : "");
        state.selectedElementId = "";
        state.usingDemoFallback = false;
        render();
        renderLibrary((getDom("search", "#editor-search") || {}).value || "", { activeOnly: true });
        resetHistoryBaseline();
        savedSongDraft = readSongDraft(historyState.currentEntry);
        updateSongDraftStatus();
        return true;
      } catch (error) {
        showToast(`Erro ao carregar apresentação "${song.title || song.file}".`, "error");
        return false;
      }
    }

    let data = null;
    if (window.pywebview && window.pywebview.api && window.pywebview.api.load_louvor_song) {
      try {
        data = await window.pywebview.api.load_louvor_song(song.collectionId, song.file);
      } catch (error) {
        data = null;
      }
    }
    if (!data || !Array.isArray(data.slides)) {
      data = await invokeApi("load_louvor_song", song.collectionId, song.file);
    }
    if (!data || !Array.isArray(data.slides)) {
      try {
        const base = song.collectionId ? `../louvores/${song.collectionId}/` : "../louvores/";
        const url = new URL(`${base}${song.file}`, window.location.href).href;
        const response = await fetch(url);
        if (response.ok) {
          const fetched = await response.json();
          if (fetched && Array.isArray(fetched.slides)) {
            fetched.assetBase = new URL(base, window.location.href).href;
            data = fetched;
          }
        }
      } catch (error) {
        // ignore
      }
    }
    if (request !== songLoadRequest) return;
    if (!data || !Array.isArray(data.slides)) {
      // Nunca substitui silenciosamente um louvor compacto não inflado por um slide em branco sem avisar o usuário
      if (data && data.compact && !Array.isArray(data.slides)) {
        console.error("Louvor em formato compacto não inflado: pywebview.api.load_louvor_song falhou.", song);
        showToast("Erro ao expandir louvor compacto: verifique a conexão com o backend.", "error");
        state.loadFailed = true;
        return;
      }
      if (song && song.collectionId === "demo" && song.lyrics) {
        data = {
          title: song.title || "Demo",
          code: song.code || "",
          lyrics: song.lyrics,
          forceLevita: true,
          slideSize: { cx: 1280, cy: 720 },
          slides: String(song.lyrics)
            .split(/\n\s*\n+/)
            .map((stanza) => ({
              plainText: stanza,
              objects: [
                {
                  id: createId(),
                  type: "text",
                  bounds: { x: 128, y: 173, cx: 1024, cy: 432, rot: 0 },
                  text: { text: stanza, paragraphs: [] },
                  meta: { textRole: "lyrics" }
                }
              ]
            }))
        };
      } else {
        console.error("Falha ao carregar louvor:", song);
        showToast(`Erro ao carregar louvor "${song.title || song.file}".`, "error");
        state.loadFailed = true;
        state.selectedSong = song;
        state.sourceSong = { title: song.title || "", slides: [] };
        state.sourceSongIsCompact = false;
        state.assetBase = "";
        state.slideSize = { cx: 1280, cy: 720 };
        state.sourceSong.slideSize = state.slideSize;
        const fallbackSlide = createSlide();
        state.slides = [fallbackSlide];
        state.activeSlideId = fallbackSlide.id;
        state.selectedElementId = "";
        await loadActiveProjectionTheme();
        await loadEditorAccessibilityTracks();
        syncEditorAccessibilityTrack();
        render();
        renderLibrary(((safe(rootRef).querySelector("#editor-search") || {}).value || ""));
        resetHistoryBaseline();
        savedSongDraft = null;
        updateSongDraftStatus();
        return;
      }
    }
    state.loadFailed = false;
    state.selectedSong = song;
    state.usingDemoFallback = song?.collectionId === "demo";
    state.sourceSong = data;
    state.sourceSongIsCompact = isCompactSong(data);
    const songBpm = normalizeSongBpm(
      safe(data).bpm ?? safe(song).bpm ?? 60
    );
    state.sourceSong.bpm = songBpm;
    state.selectedSong.bpm = songBpm;
    state.assetBase = data.assetBase || "";
    state.slideSize = normalizeSlideSize(data.slideSize);
    state.sourceSong.slideSize = state.slideSize;
    if (isCompactSong(data)) {
      data.forceLevita = true;
      const tags = Array.isArray(data.tags) ? data.tags.slice() : [];
      if (!tags.some((tag) => String(tag || "").toUpperCase() === "LEVITA")) {
        tags.push("LEVITA");
      }
      data.tags = tags;
    }
    await loadActiveProjectionTheme();
    if (request !== songLoadRequest) return;
    let convertedSlides = [];
    try {
      convertedSlides = convertSongToEditor(data);
    } catch (error) {
      console.warn("convertSongToEditor failed", error);
      convertedSlides = [];
    }
    if (!convertedSlides.length) {
      convertedSlides = [createSlide()];
    }
    state.slides = convertedSlides;
    state.activeSlideId = (state.slides[0] ? state.slides[0].id : "");
    state.selectedElementId = "";
    await loadEditorAccessibilityTracks();
    syncEditorAccessibilityTrack();
    render();
    renderLibrary((getDom("search", "#editor-search") || {}).value || "", { activeOnly: true });
    resetHistoryBaseline();
    savedSongDraft = readSongDraft(historyState.currentEntry);
    updateSongDraftStatus();
    return true;
  };

  window.__levitaEditorSelectSong = (data) => {
    if (!data) return;
    const collectionId = data.collectionId || data.collection || "";
    const file = data.file || "";
    if (!collectionId || !file) return;
    const song = {
      collectionId,
      collectionName: data.collectionName || collectionId,
      file,
      title: data.title || "",
      code: data.code || "",
      key: `${collectionId}::${file}`
    };
    loadSong(song);
  };

  const cleanupEditorResources = () => {
    clearElementAnimationPreviewTimer();
    if (resizeRaf) { cancelAnimationFrame(resizeRaf); resizeRaf = 0; }
    if (resizeWaitTimer) { clearTimeout(resizeWaitTimer); resizeWaitTimer = 0; }
    if (richSyncTimer) { clearTimeout(richSyncTimer); richSyncTimer = null; }
    if (activeThumbRefreshTimer) { clearTimeout(activeThumbRefreshTimer); activeThumbRefreshTimer = null; }
    if (historyState.timer) { clearTimeout(historyState.timer); historyState.timer = null; }
    if (bootFallbackTimer) { clearTimeout(bootFallbackTimer); bootFallbackTimer = 0; }
    if (colorPanelHideTimer) { clearTimeout(colorPanelHideTimer); colorPanelHideTimer = 0; }
    if (animPanelHideTimer) { clearTimeout(animPanelHideTimer); animPanelHideTimer = 0; }
    if (livePreviewTimer) { clearTimeout(livePreviewTimer); livePreviewTimer = 0; }
    if (hexInputDebounceTimer) { clearTimeout(hexInputDebounceTimer); hexInputDebounceTimer = 0; }
    if (wheelPickRaf) { cancelAnimationFrame(wheelPickRaf); wheelPickRaf = 0; }
    if (selectionBarFrame) { cancelAnimationFrame(selectionBarFrame); selectionBarFrame = 0; }
    if (colorLoupeFrame) { cancelAnimationFrame(colorLoupeFrame); colorLoupeFrame = 0; }
    if (dragState?.rafId) { cancelAnimationFrame(dragState.rafId); dragState.rafId = 0; }
    searchHandler?.cancel?.();
    runBackendLibrarySearch.cancel();
    canvasRef?._levitaInteractionRoCancel?.();
    if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null; }
    if (thumbnailObserver) { thumbnailObserver.disconnect(); thumbnailObserver = null; }
    _disconnectLibraryObserver();
    while (cleanupCallbacks.length) {
      const fn = cleanupCallbacks.pop();
      try { fn(); } catch { /* ignore */ }
    }
    if (selectionBarRef?.parentNode) { selectionBarRef.remove(); selectionBarRef = null; }
    if (colorLoupeRef?.parentNode) { colorLoupeRef.remove(); colorLoupeRef = null; }
    cssColorCache.clear();
  };

  const init = async () => {
    rootRef = document.getElementById("editor-root");
    cacheDomRefs();
    canvasRef = safe(rootRef).querySelector("#editor-canvas");

    const scheduleCanvasResize = () => {
      if (!canvasRef) return;
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        if (dragState) return;
        // No celular o teclado encolhe a tela ao abrir. Redesenhar agora recriaria a
        // caixa de edição da letra: ela perde o foco e o teclado fecha na hora.
        // Durante a edição o redimensionamento espera e é aplicado ao terminar.
        if (state.inlineEditElementId) {
          resizeRaf = 0;
          if (!resizeWaitTimer) {
            resizeWaitTimer = window.setTimeout(() => {
              resizeWaitTimer = 0;
              scheduleCanvasResize();
            }, 400);
          }
          return;
        }
        try {
          renderSlides();
          renderCanvas();
        } catch (error) {
          // ignore
        }
      });
    };

    if (canvasRef && canvasRef.parentElement && window.ResizeObserver) {
      if (!resizeObserver) {
        resizeObserver = new ResizeObserver(() => scheduleCanvasResize());
        resizeObserver.observe(canvasRef.parentElement);
      }
    }
    listen(window, "resize", scheduleCanvasResize, { passive: true });
    window.addEventListener("pagehide", cleanupEditorResources, { once: true });

    if (isThemeEditor && rootRef) {
      const toggleRow = rootRef.querySelector("#theme-section-toggle");
      if (toggleRow) {
        toggleRow.addEventListener("click", (event) => {
          const button = event.target.closest("[data-theme-section]");
          if (!button) return;
          const next = String(button.dataset.themeSection || "louvor").toLowerCase();
          if (next === state.themeSectionFilter) return;
          stashThemeSection();
          loadThemeSection(next);
        });
      }
      updateThemeToggleUI();
    }
    
    // âœ… Captura qualquer clique fora do editor inline (inclusive em sidebar/listas)
    // e salva o richText ANTES de qualquer handler mudar slide/seleÃ§Ã£o.
    const inlineCommitHandler = (event) => {
      if (!state.inlineEditElementId || !inlineEditorRef) return;
      const target = event.target;
      if (target && target.closest && target.closest(".editor-inline-rich")) return;

      const colorPanel = document.getElementById("editor-color-panel");
      const animPanel = document.getElementById("editor-animation-panel");
      const props = safe(rootRef).querySelector("#editor-properties");
      const ctxToolbar = safe(rootRef).querySelector("#editor-contextual-toolbar");

      // Não fecha quando a interação é com painéis ou barra contextual do próprio editor
      if (target?.closest?.(".editor-selection-bar")) return;
      if (colorPanel && colorPanel.contains(target)) return;
      if (animPanel && animPanel.contains(target)) return;
      if (props && props.contains(target)) return;
      if (ctxToolbar && ctxToolbar.contains(target)) return;

      commitInlineEditNow(true);
    };

    listen(document, "pointerdown", inlineCommitHandler, true);

    loadPersistedCustomFonts();
    updateFontList();
    await loadActiveProjectionTheme();
    await loadEditorAccessibilityTracks();
    // Carrega algo imediatamente (inclusive fallback) e tenta atualizar quando a API estiver pronta.
    await loadLibrary();
    const initialFileRequested = await tryLoadInitialFile();
    // Auto-seleciona o primeiro item da biblioteca se nenhum arquivo inicial foi aberto
    if (!initialFileRequested && !state.selectedSong && state.library.length > 0) {
      await loadSong(state.library[0]);
    }
    listen(window, "pywebviewready", () => {
      loadActiveProjectionTheme(true).then(() => {
        loadEditorAccessibilityTracks().then(() => {
          loadLibrary().then(async () => {
            const requested = await tryLoadInitialFile();
            if (requested) {
              state.usingDemoFallback = false;
            } else if ((state.usingDemoFallback || !state.selectedSong) && state.library.length > 0) {
              await loadSong(state.library[0]);
              if (state.library[0]?.collectionId !== "demo") {
                state.usingDemoFallback = false;
              }
            }
          });
        });
      });
    });

    // ============================================================================
    // Abas da Barra Lateral Esquerda Estilo Canva (library | elements | accessibility)
    // ============================================================================
    const sidebarTabs = Array.from(rootRef.querySelectorAll("[data-editor-sidebar-tab]"));
    const sidebarPanels = Array.from(rootRef.querySelectorAll("[data-editor-sidebar-panel]"));
    const setActiveSidebarTab = (tabName) => {
      if (!sidebarTabs.length || !sidebarPanels.length) return;
      closeColorPanel?.();
      closeAnimationPanel?.();
      const resolved = String(tabName || "library").trim().toLowerCase();
      state.activeSidebarTab = resolved;
      sidebarTabs.forEach((btn) => {
        const isTarget = String(btn.dataset.editorSidebarTab || "").toLowerCase() === resolved;
        btn.classList.toggle("is-active", isTarget);
        btn.classList.toggle("editor-sidebar-tab--active", isTarget);
        btn.setAttribute("aria-selected", isTarget ? "true" : "false");
      });
      sidebarPanels.forEach((panel) => {
        const isTarget = String(panel.dataset.editorSidebarPanel || "").toLowerCase() === resolved;
        panel.classList.toggle("hidden", !isTarget);
        panel.classList.toggle("is-active", isTarget);
        panel.setAttribute("aria-hidden", isTarget ? "false" : "true");
      });
      if (resolved === "accessibility" && accessibilityPanelDirty) {
        try {
          renderEditorAccessibilityPanel();
          accessibilityPanelDirty = false;
        } catch (error) {
          console.warn("renderEditorAccessibilityPanel failed", error);
        }
      }
    };
    if (sidebarTabs.length && sidebarPanels.length) {
      sidebarTabs.forEach((btn) => {
        btn.addEventListener("click", () => {
          const target = btn.dataset.editorSidebarTab || "library";
          setActiveSidebarTab(target);
        });
      });
      setActiveSidebarTab(state.activeSidebarTab || "library");
    }

    if (!state.slides.length) {
      const slide = createSlide();
      state.slides = [slide];
      state.activeSlideId = slide.id;
    }
    renderLibrary((getDom("search", "#editor-search") || {}).value || "");
    render();
    if (!historyState.currentEntry) {
      resetHistoryBaseline();
    }
    bootFallbackTimer = setTimeout(() => {
      bootFallbackTimer = 0;
      const list = getDom("library", "#editor-library");
      if (list && list.children.length === 0) {
        if (!state.library.length && !isCustom) {
          state.usingDemoFallback = true;
          buildLibrary(sampleLibrary);
        }
        renderLibrary((getDom("search", "#editor-search") || {}).value || "");
      } else if (list && !list.innerHTML.trim()) {
        renderLibrary((getDom("search", "#editor-search") || {}).value || "");
      }
    }, 300);

    const actionHandler = (event) => {
      const button = event.target.closest("[data-action]");
      if (!button) return;
      const action = button.dataset.action;
      if (action === "undo") {
        performUndo();
        return;
      }
      if (action === "redo") {
        performRedo();
        return;
      }
      if (isLevitaStyleLockedSong()) {
        const blocked = new Set([
          "add-text",
          "add-image",
          "add-timer",
          "add-repeat",
          "delete-element",
          "add-shape-rect",
          "add-shape-ellipse",
          "add-shape-line",
          "add-slide",
          "duplicate-slide",
          "delete-slide"
        ]);
        if (blocked.has(action)) return;
      }
      if (action === "add-text") addTextElement();
      if (action === "add-image") rootRef.querySelector("#editor-image-file").click();
      if (action === "add-timer") addTimerElement();
      if (action === "add-repeat") addRepeatElement();
      if (action === "delete-element") deleteSelectedElement();
      if (action === "add-shape-rect") addShapeElement("rect");
      if (action === "add-shape-ellipse") addShapeElement("ellipse");
      if (action === "add-shape-line") addShapeElement("line");
      if (action === "add-slide") addSlide();
      if (action === "duplicate-slide") duplicateSlide();
      if (action === "delete-slide") deleteSlide();
      if (action === "create-song") createNewSong();
      if (action === "export-json") {
        saveSong();
      }
    };

    rootRef.addEventListener("click", actionHandler);

    const slideList = rootRef.querySelector("#editor-slide-list");
    if (slideList) {
      window.LevitaShared.bindPointerSort(slideList, {
        item: '[data-slide-id][data-can-drag="true"]',
        grip: ".editor-slide-thumb__title",
        horizontal: true,
        onDrop: (from, to, after) => reorderSlides(from.dataset.slideId, to.dataset.slideId, after)
      });

      slideList.addEventListener("click", (event) => {
        const button = event.target.closest("[data-slide-id]");
        if (!button) return;
        selectSlide(button.dataset.slideId);
      });

      slideList.addEventListener("keydown", (event) => {
        if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        const button = event.target.closest('[data-slide-id][data-can-drag="true"]');
        if (!button) return;
        const after = event.key === "ArrowRight";
        const neighbor = after ? button.nextElementSibling : button.previousElementSibling;
        if (!neighbor || neighbor.dataset.canDrag !== "true") return;
        event.preventDefault();
        const id = button.dataset.slideId;
        reorderSlides(id, neighbor.dataset.slideId, after);
        slideList.querySelector(`[data-slide-id="${CSS.escape(id)}"]`)?.focus();
      });
    }

    if (canvasRef) {
      canvasRef.addEventListener("pointerdown", handleCanvasPointerDown);
      canvasRef.addEventListener("dblclick", handleCanvasDoubleClick);
      canvasRef.addEventListener("dragover", handleCanvasDragOver);
      canvasRef.addEventListener("drop", handleCanvasDrop);
    }

    const fontSelect = rootRef.querySelector("#editor-font");
    if (fontSelect) {
      fontSelect.addEventListener("pointerdown", () => {
        if (inlineEditorRef) {
          suppressInlineBlur = true;
          holdInlineSelection = true;
          captureInlineSelection();
        }
      });
      fontSelect.addEventListener("change", (event) => {
        const nextFont = event.target.value;
        const element = getSelectedElement();
        const isInlineEditing =
          Boolean(inlineEditorRef) &&
          element &&
          element.type === "text" &&
          (state.inlineEditElementId === element.id || state.lastInlineElementId === element.id);
        if (isInlineEditing) {
          const info = getInlineSelectionInfo();
          const hasSelection =
            hasSelectionOffsets(safe(info).offsets) || String(safe(info).text || "").trim().length > 0;
          const applied = hasSelection
            ? applyRichTextPatchToElement(element, { font: nextFont }, info)
            : applyRichTextPatchToElement(element, { font: nextFont });
          if (applied) return;
        }
        updateSelectedElement({ font: nextFont, __allRuns: true });
      });
    }

    const songTitleInput = rootRef.querySelector("#editor-song-title");
    if (songTitleInput) {
      songTitleInput.addEventListener("input", (event) => {
        updateSongTitle(event.target.value);
      });
      songTitleInput.addEventListener("blur", (event) => {
        updateSongTitle(event.target.value, true);
        if (isCustom) event.target.value = safe(state.selectedSong).title || "";
      });
    }

    const songBpmInput = rootRef.querySelector("#editor-song-bpm");
    if (songBpmInput) {
      songBpmInput.addEventListener("input", (event) => {
        updateSongBpm(event.target.value);
      });
      songBpmInput.addEventListener("blur", (event) => {
        updateSongBpm(event.target.value);
        event.target.value = String(
          normalizeSongBpm(event.target.value, normalizeSongBpm(safe(state.sourceSong).bpm || 60))
        );
      });
    }

    const accessibilityTrackInput = rootRef.querySelector("#editor-accessibility-track-name");
    if (accessibilityTrackInput) {
      accessibilityTrackInput.addEventListener("input", handleAccessibilityTrackNameInput);
    }

    const accessibilityUploadBtn = rootRef.querySelector("#editor-accessibility-upload");
    if (accessibilityUploadBtn) {
      accessibilityUploadBtn.addEventListener("click", handleEditorAccessibilityUpload);
    }

    const accessibilityRemoveBtn = rootRef.querySelector("#editor-accessibility-remove");
    if (accessibilityRemoveBtn) {
      accessibilityRemoveBtn.addEventListener("click", handleEditorAccessibilityRemove);
    }

    const accessibilityGlossInput = rootRef.querySelector("#editor-accessibility-gloss");
    if (accessibilityGlossInput) {
      accessibilityGlossInput.addEventListener("input", (event) => {
        const activeSlide = getActiveSlide();
        if (!activeSlide) return;
        const packId = getEditorSignPackId();
        writeSlideSignGloss(activeSlide, packId, event.target.value);
        scheduleHistoryCapture();
        updateSongDraftStatus();
      });
    }

    const accessibilitySuggestGlossBtn = rootRef.querySelector("#editor-accessibility-suggest-gloss");
    if (accessibilitySuggestGlossBtn) {
      accessibilitySuggestGlossBtn.addEventListener("click", async () => {
        const activeSlide = getActiveSlide();
        if (!activeSlide) return;
        const packId = getEditorSignPackId();
        const text = extractSlideTextForGloss(activeSlide);
        const initialGloss = accessibilityGlossInput?.value;
        let suggested = "";
        try {
          const tokens = await window.LevitaSignPackEngine?.suggestWorshipGloss(text, packId);
          suggested = tokens?.join(" ") || "";
        } catch {
          suggested = "";
        }
        if (getActiveSlide() !== activeSlide || accessibilityGlossInput?.value !== initialGloss) return;
        if (!suggested) {
          const fallback = "O pacote ainda não tem uma sequência completa para este trecho.";
          setEditorAccessibilityStatus(window.LevitaI18n?.t("louvores.glossNoCompleteSequence", fallback) || fallback);
          return;
        }
        setEditorAccessibilityStatus("");
        writeSlideSignGloss(activeSlide, packId, suggested);
        if (accessibilityGlossInput) {
          accessibilityGlossInput.value = suggested;
        }
        scheduleHistoryCapture();
        updateSongDraftStatus();
      });
    }

    const sizeInput = rootRef.querySelector("#editor-font-size");
    if (sizeInput) {
      sizeInput.addEventListener("pointerdown", () => {
        if (inlineEditorRef) {
          suppressInlineBlur = true;
          holdInlineSelection = true;
          captureInlineSelection();
        }
      });
      sizeInput.addEventListener("input", (event) => {
        const size = Number(event.target.value || 0);
        if (size <= 0) return;
        const element = getSelectedElement();
        const isInlineEditing =
          Boolean(inlineEditorRef) &&
          element &&
          element.type === "text" &&
          (state.inlineEditElementId === element.id || state.lastInlineElementId === element.id);
        if (isInlineEditing) {
          const info = getInlineSelectionInfo();
          const hasSelection =
            hasSelectionOffsets(safe(info).offsets) || String(safe(info).text || "").trim().length > 0;
          const applied = hasSelection
            ? applyRichTextPatchToElement(element, { size }, info)
            : applyRichTextPatchToElement(element, { size });
          if (applied) return;
        }
        updateSelectedElement({ size, __allRuns: true });
      });
    }

    const rotationInput = rootRef.querySelector("#editor-rotation");
    if (rotationInput) {
      rotationInput.addEventListener("input", (event) => {
        const rotation = Number(event.target.value || 0);
        updateSelectedElement({ rotation });
      });
    }

    const zIndexInput = rootRef.querySelector("#editor-z-index");
    if (zIndexInput) {
      zIndexInput.addEventListener("input", (event) => {
        const value = Number(event.target.value || 0);
        if (Number.isNaN(value)) return;
        const z = Math.max(0, Math.min(999, Math.round(value)));
        updateSelectedElement({ z });
      });
    }

    // ============================================================================
    // Roda de Cores Customizada (Anel Matiz HSV + Brilho/Saturação + 6 Swatches)
    // ============================================================================
    const colorInput = rootRef.querySelector("#editor-color");
    const colorButton = rootRef.querySelector("#editor-color-button");
    const colorPanel = document.getElementById("editor-color-panel");
    const colorWheel = safe(colorPanel).querySelector("[data-role='editor-color-wheel']");
    const colorSlider = safe(colorPanel).querySelector("[data-role='editor-color-lightness']");
    const colorHexInput = safe(colorPanel).querySelector("[data-role='editor-color-hex']");
    const colorClose = safe(colorPanel).querySelector("[data-action='close-editor-color']");
    const colorSwatches = colorPanel?.querySelectorAll("[data-color]") || [];
    let isPickingWheel = false;
    let wheelPointerId = null;
    let colorWheelState = { h: 0, s: 100, v: 100 };

    const colorTargetBadge = safe(colorPanel).querySelector("#editor-color-target-badge");
    const updateColorTargetBadge = (isSelection) => {
      if (!colorTargetBadge) return;
      const tr = (k, f) => (window.LevitaI18n && window.LevitaI18n.t(k, f)) || f;
      colorTargetBadge.textContent = isSelection
        ? tr("editor.colorTargetSelection", "Aplicando à seleção")
        : tr("editor.colorTargetElement", "Aplicando ao bloco inteiro");
      colorTargetBadge.classList.toggle("color-target-badge--selection", Boolean(isSelection));
    };

    // Lupa do toque: no celular o dedo cobre o ponto da roda (ou da barra de brilho).
    // Enquanto arrasta, uma bolha acima do dedo mostra ampliada a cor escolhida e o código.
    let syncColorLoupe = null;
    if (colorPanel) {
      const colorHexField = colorPanel.querySelector("[data-role='editor-color-hex']");
      let loupeSwatch = null;
      let loupeHex = null;
      let loupePointerId = null;
      const ensureLoupe = () => {
        if (colorLoupeRef) return colorLoupeRef;
        colorLoupeRef = document.createElement("span");
        colorLoupeRef.className = "color-wheel-loupe";
        colorLoupeRef.setAttribute("aria-hidden", "true");
        loupeSwatch = document.createElement("span");
        loupeSwatch.className = "color-wheel-loupe__swatch";
        loupeHex = document.createElement("span");
        loupeHex.className = "color-wheel-loupe__hex";
        colorLoupeRef.append(loupeSwatch, loupeHex);
        document.body.appendChild(colorLoupeRef);
        return colorLoupeRef;
      };
      syncColorLoupe = (hexOverride = "") => {
        if (loupePointerId === null || !colorLoupeRef) return;
        const hex = String(hexOverride || colorHexField?.value || "").trim() || "#FFFFFF";
        if (loupeSwatch) loupeSwatch.style.background = hex;
        if (loupeHex) loupeHex.textContent = hex.toUpperCase();
        colorLoupeRef.classList.add("is-visible");
      };
      const placeLoupe = (event) => {
        const el = ensureLoupe();
        const size = 76;
        const x = Math.min(window.innerWidth - size / 2 - 6, Math.max(size / 2 + 6, event.clientX));
        const above = event.clientY - size - 34;
        const y = above >= 6 ? above : event.clientY + 34;
        el.style.left = `${Math.round(x - size / 2)}px`;
        el.style.top = `${Math.round(y)}px`;
        if (colorLoupeFrame) cancelAnimationFrame(colorLoupeFrame);
        // Coalesce loupe redraw into the next animation frame after the wheel/slider applies the touch.
        colorLoupeFrame = requestAnimationFrame(() => {
          colorLoupeFrame = 0;
          syncColorLoupe?.();
        });
      };
      const hideLoupe = (event) => {
        if (loupePointerId === null) return;
        if (event && event.pointerId !== undefined && event.pointerId !== loupePointerId) return;
        loupePointerId = null;
        if (colorLoupeFrame) cancelAnimationFrame(colorLoupeFrame);
        colorLoupeFrame = 0;
        colorLoupeRef?.classList.remove("is-visible");
      };
      listen(colorPanel, "pointerdown", (event) => {
        if (event.pointerType === "mouse") return;
        if (!event.target?.closest?.(".color-wheel, .color-wheel-slider")) return;
        loupePointerId = event.pointerId;
        placeLoupe(event);
      }, true);
      listen(colorPanel, "pointermove", (event) => {
        if (loupePointerId === null || event.pointerId !== loupePointerId) return;
        placeLoupe(event);
      }, { capture: true, passive: true });
      listen(window, "pointerup", hideLoupe, true);
      listen(window, "pointercancel", hideLoupe, true);
    }

    // Preserva a seleção inline antes que qualquer clique no painel roube o foco
    if (colorPanel) {
      colorPanel.addEventListener("pointerdown", (event) => {
        const isInput = event.target && (event.target.tagName === "INPUT" || event.target.tagName === "TEXTAREA");
        if (inlineEditorRef) {
          const liveSel = document.getSelection();
          if (liveSel && liveSel.rangeCount > 0 && !liveSel.isCollapsed && inlineEditorRef.contains(liveSel.anchorNode)) {
            captureInlineSelection();
          }
          suppressInlineBlur = true;
          holdInlineSelection = true;
          if (!isInput) {
            event.preventDefault();
          }
        }
      });
    }

    // Cria indicador visual (bolinha) no anel de matiz para mostrar o ângulo selecionado
    let wheelThumb = colorWheel ? colorWheel.querySelector(".color-wheel__thumb") : null;
    if (colorWheel && !wheelThumb) {
      wheelThumb = document.createElement("span");
      wheelThumb.className = "color-wheel__thumb";
      wheelThumb.style.position = "absolute";
      wheelThumb.style.width = "14px";
      wheelThumb.style.height = "14px";
      wheelThumb.style.borderRadius = "999px";
      wheelThumb.style.border = "2px solid #ffffff";
      wheelThumb.style.boxShadow = "0 2px 6px rgba(15, 23, 42, 0.45)";
      wheelThumb.style.transform = "translate(-50%, -50%)";
      wheelThumb.style.pointerEvents = "none";
      colorWheel.style.position = colorWheel.style.position || "relative";
      colorWheel.appendChild(wheelThumb);
    }

    let cachedWheelRect = null;
    const updateWheelVisuals = (rectOverride = null) => {
      if (!colorWheel) return;
      const rect = rectOverride || cachedWheelRect || colorWheel.getBoundingClientRect();
      const size = rect.width || colorWheel.offsetWidth || 160;
      const outer = size / 2;
      const midRadius = outer * 0.725;
      const angleDeg = hueToWheelAngle(colorWheelState.h);
      const rad = ((angleDeg - 90) * Math.PI) / 180;
      if (wheelThumb) {
        wheelThumb.style.left = `${outer + Math.cos(rad) * midRadius}px`;
        wheelThumb.style.top = `${outer + Math.sin(rad) * midRadius}px`;
        wheelThumb.style.background = hsvToHex(colorWheelState.h, 100, 100);
      }
      if (colorSlider) {
        // Gradiente dinâmico do slider: branco -> matiz puro -> preto (0=branco, 50=puro, 100=preto)
        const pureHex = hsvToHex(colorWheelState.h, 100, 100);
        colorSlider.style.background = `linear-gradient(90deg, #ffffff 0%, ${pureHex} 50%, #000000 100%)`;
      }
    };

    // Slider único (0..100): 0 = branco (S=0,V=100), 50 = matiz puro (S=100,V=100), 100 = preto (S=100,V=0)
    const sliderValueToSv = (sliderVal) => {
      const val = clampNumber(Number(sliderVal) || 0, 0, 100);
      if (val <= 50) {
        return { s: (val / 50) * 100, v: 100 };
      }
      return { s: 100, v: ((100 - val) / 50) * 100 };
    };

    const svToSliderValue = (s, v) => {
      const safeS = clampNumber(Number.isFinite(Number(s)) ? Number(s) : 100, 0, 100);
      const safeV = clampNumber(Number.isFinite(Number(v)) ? Number(v) : 100, 0, 100);
      if (safeV >= 99.5) {
        return Math.round((safeS / 100) * 50);
      }
      return Math.round(50 + ((100 - safeV) / 100) * 50);
    };

    const syncColorStateFromHex = (value) => {
      if (!value) return;
      const hsv = hexToHsv(value, colorWheelState.h);
      colorWheelState = {
        h: Number.isFinite(hsv.h) ? hsv.h : colorWheelState.h,
        s: Number.isFinite(hsv.s) ? hsv.s : 100,
        v: Number.isFinite(hsv.v) ? hsv.v : 100
      };
      if (colorSlider && document.activeElement !== colorSlider) {
        colorSlider.value = String(svToSliderValue(colorWheelState.s, colorWheelState.v));
      }
      updateWheelVisuals();
    };

    const normalizeHexInput = (raw) => {
      const value = String(raw || "").trim();
      if (!value) return null;
      const withHash = value.startsWith("#") ? value : `#${value}`;
      if (/^#[0-9a-fA-F]{6}$/.test(withHash)) return withHash.toLowerCase();
      if (/^#[0-9a-fA-F]{3}$/.test(withHash)) {
        const r = withHash[1];
        const g = withHash[2];
        const b = withHash[3];
        return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
      }
      return null;
    };

    const applyColorValue = (value, options = {}) => {
      if (!value) return;
      if (options.preserveHsv) {
        updateWheelVisuals();
      } else {
        syncColorStateFromHex(value);
      }
      if (colorInput) colorInput.value = value;
      if (colorButton) {
        const chip = colorButton.querySelector(".color-trigger__chip");
        if (chip) chip.style.background = value;
      }
      updateColorPanelPreview(colorPanel, value);
      syncColorLoupe?.(value);

      let element = getSelectedElement();
      if (!element) {
        const slide = getActiveSlide();
        const inlineId = state.inlineEditElementId || state.lastInlineElementId;
        element = slide && inlineId ? slide.elements.find((item) => item.id === inlineId) : null;
      }
      if (!element) return;

      if (element.type === "text") {
        element.richText = true;
        const isInlineEditing =
          Boolean(inlineEditorRef) &&
          (state.inlineEditElementId === element.id || state.lastInlineElementId === element.id);
        if (isInlineEditing) {
          if (lastSelectionElementId && lastSelectionElementId !== element.id) {
            lastSelectionOffsets = null;
            lastSelectionText = "";
            clearInlineSelectionSnapshot();
          }
          lastSelectionElementId = element.id;

          const liveSelection = document.getSelection();
          if (
            liveSelection &&
            liveSelection.rangeCount > 0 &&
            !liveSelection.isCollapsed &&
            inlineEditorRef &&
            inlineEditorRef.contains(liveSelection.anchorNode)
          ) {
            const range = liveSelection.getRangeAt(0);
            const liveOffsets = rangeToOffsets(range, inlineEditorRef);
            if (hasSelectionOffsets(liveOffsets)) {
              lastSelectionOffsets = liveOffsets;
              lastSelectionText = String(range.toString() || "");
              lastNonCollapsedRange = range.cloneRange();
              inlineSelectionRange = range.cloneRange();
            }
          }

          const plainNow = getInlineEditorPlainText(inlineEditorRef) || element.text || "";
          const rememberedSelectionInfo =
            getRememberedInlineSelectionSnapshot(element.id, plainNow) || null;
          const currentSelectionInfo = getInlineSelectionInfo();

          let resolvedOffsets = null;
          let resolvedText = "";
          if (hasSelectionOffsets(lastSelectionOffsets)) {
            resolvedOffsets = { ...lastSelectionOffsets };
            resolvedText = String(lastSelectionText || plainNow.slice(resolvedOffsets.start, resolvedOffsets.end));
          } else if (hasSelectionOffsets(safe(currentSelectionInfo).offsets)) {
            resolvedOffsets = { ...currentSelectionInfo.offsets };
            resolvedText = String(currentSelectionInfo.text || "");
          } else if (hasSelectionOffsets(safe(rememberedSelectionInfo).offsets)) {
            resolvedOffsets = { ...rememberedSelectionInfo.offsets };
            resolvedText = String(rememberedSelectionInfo.text || "");
          }

          const hasSelection = hasSelectionOffsets(resolvedOffsets) || resolvedText.trim().length > 0;
          updateColorTargetBadge(hasSelection);

          if (!hasSelection) {
            applyRichTextPatchToElement(element, { color: value });
            if (typeof syncLivePreview === "function") syncLivePreview();
            return;
          }

          const preferredSelection = {
            text: resolvedText,
            offsets: resolvedOffsets
          };
          lastSelectionOffsets = resolvedOffsets ? { ...resolvedOffsets } : lastSelectionOffsets;
          lastSelectionText = resolvedText;
          rememberInlineSelectionSnapshot(element.id, preferredSelection);
          const applied = applyRichTextPatchToElement(
            element,
            { color: value },
            preferredSelection
          );
          if (resolvedOffsets) {
            lastSelectionOffsets = { ...resolvedOffsets };
            rememberInlineSelectionSnapshot(element.id, preferredSelection);
          }
          if (applied && typeof syncLivePreview === "function") {
            syncLivePreview();
          }
          return;
        }
        updateColorTargetBadge(false);
        updateSelectedElement({ color: value, __allRuns: true });
        return;
      }

      updateColorTargetBadge(false);
      if (element.type === "shape") {
        if (isStrokeOnlyShapeName(safe(element).shape)) {
          updateSelectedElement({ stroke: value });
        } else {
          updateSelectedElement({ color: value });
        }
        return;
      }

      updateSelectedElement({ color: value });
    };

    closeColorPanel = () => {
      if (!colorPanel) return;
      if (inlineEditorRef && state.inlineEditElementId) {
        syncRichTextFromEditor(true);
      }
      holdInlineSelection = false;
      state.forceInlineStyle = false;
      isPickingWheel = false;
      wheelPointerId = null;
      colorPanel.classList.remove("is-visible");
      colorPanel.setAttribute("aria-hidden", "true");
      if (colorPanelHideTimer) clearTimeout(colorPanelHideTimer);
      colorPanelHideTimer = window.setTimeout(() => {
        colorPanelHideTimer = 0;
        if (!colorPanel.classList.contains("is-visible")) {
          colorPanel.classList.add("hidden");
        }
      }, 180);
    };

    openColorPanel = (x, y) => {
      closeAnimationPanel?.();
      if (!colorPanel) return;
      const activeInlineId = state.inlineEditElementId || state.lastInlineElementId || "";
      if (lastSelectionElementId && activeInlineId && lastSelectionElementId !== activeInlineId) {
        lastSelectionOffsets = null;
        lastSelectionText = "";
        clearInlineSelectionSnapshot();
      }

      let capturedFresh = false;
      if (inlineEditorRef) {
        const selection = document.getSelection();
        if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
          const range = selection.getRangeAt(0);
          if (inlineEditorRef.contains(range.commonAncestorContainer)) {
            const offsets = rangeToOffsets(range, inlineEditorRef);
            if (hasSelectionOffsets(offsets)) {
              lastSelectionElementId = activeInlineId;
              lastSelectionOffsets = offsets;
              lastNonCollapsedRange = range.cloneRange();
              inlineSelectionRange = range.cloneRange();
              lastSelectionText = String(range.toString() || "");
              rememberInlineSelectionSnapshot(activeInlineId, {
                text: lastSelectionText,
                offsets: lastSelectionOffsets
              });
              capturedFresh = true;
            }
          }
        }
      }

      if (!capturedFresh && !inlineEditorRef) {
        lastSelectionOffsets = null;
        lastSelectionText = "";
        clearInlineSelectionSnapshot();
      } else if (!capturedFresh && activeInlineId && hasSelectionOffsets(lastSelectionOffsets)) {
        lastSelectionElementId = activeInlineId;
        rememberInlineSelectionSnapshot(activeInlineId, {
          text: lastSelectionText,
          offsets: lastSelectionOffsets
        });
      }

      const hasActivePartialSelection =
        Boolean(inlineEditorRef) && hasSelectionOffsets(lastSelectionOffsets);
      updateColorTargetBadge(hasActivePartialSelection);
      holdInlineSelection = true;
      state.forceInlineStyle = true;
      suppressInlineBlur = true;

      if (colorPanelHideTimer) { clearTimeout(colorPanelHideTimer); colorPanelHideTimer = 0; }
      colorPanel.classList.remove("hidden");
      cachedWheelRect = null;
      const panelRect = colorPanel.getBoundingClientRect();
      const panelWidth = Math.max(220, Math.round(panelRect.width || colorPanel.offsetWidth || 250));
      const panelHeight = Math.max(220, Math.round(panelRect.height || colorPanel.offsetHeight || 260));
      const margin = 12;

      let left = margin;
      let top = margin;
      const anchorX = Number(x);
      const anchorY = Number(y);
      const hasExplicitCoords = Number.isFinite(anchorX) && Number.isFinite(anchorY) && (anchorX > 0 || anchorY > 0);

      if (colorButton && !hasExplicitCoords) {
        const btnRect = colorButton.getBoundingClientRect();
        // Posiciona logo abaixo do botão de cor (ou acima se não couber na viewport)
        left = btnRect.left + btnRect.width / 2 - panelWidth / 2;
        top = btnRect.bottom + 8;
        if (top + panelHeight > window.innerHeight - margin) {
          top = btnRect.top - panelHeight - 8;
        }
      } else if (hasExplicitCoords) {
        const wheelEl = colorPanel.querySelector(".color-wheel");
        const wheelCenterX = wheelEl ? wheelEl.offsetLeft + wheelEl.offsetWidth / 2 : panelWidth / 2;
        const wheelCenterY = wheelEl ? wheelEl.offsetTop + wheelEl.offsetHeight / 2 : panelHeight / 2;
        left = anchorX - wheelCenterX;
        top = anchorY - wheelCenterY + 12;
      }

      left = clampNumber(Math.round(left), margin, Math.max(margin, window.innerWidth - panelWidth - margin));
      top = clampNumber(Math.round(top), margin, Math.max(margin, window.innerHeight - panelHeight - margin));

      colorPanel.classList.add("is-visible");
      colorPanel.setAttribute("aria-hidden", "false");
      colorPanel.style.left = `${left}px`;
      colorPanel.style.top = `${top}px`;
      colorPanel.style.right = "auto";
      colorPanel.style.bottom = "auto";

      let current = getSelectedElement();
      if (!current) {
        const slide = getActiveSlide();
        const inlineId = state.inlineEditElementId || state.lastInlineElementId;
        current = slide && inlineId
          ? slide.elements.find((item) => item.id === inlineId) || null
          : null;
      }
      const inlineColor =
        inlineEditorRef &&
        current &&
        current.type === "text" &&
        (state.inlineEditElementId === current.id || state.lastInlineElementId === current.id)
          ? getInlineSelectionColorValue()
          : null;
      const value =
        current && current.type === "shape" && isStrokeOnlyShapeName(current.shape)
          ? safe(current).stroke || "#ffffff"
          : inlineColor || safe(current).color || "#ffffff";
      updateColorPanelPreview(colorPanel, value);
      syncColorLoupe?.(value);
      syncColorStateFromHex(value);
    };

    if (colorButton) {
      colorButton.addEventListener("pointerdown", (event) => {
        if (inlineEditorRef) {
          suppressInlineBlur = true;
          holdInlineSelection = true;
          captureInlineSelection();
          event.preventDefault();
        }
      });
      colorButton.addEventListener("click", (event) => {
        if (colorPanel && colorPanel.classList.contains("is-visible")) {
          closeColorPanel();
          return;
        }
        // Usa 0,0 quando clicado no botão para ancorar exatamente ao lado do botão (nunca fora da tela)
        const isKeyboardClick = event.detail === 0;
        openColorPanel(isKeyboardClick ? 0 : 0, isKeyboardClick ? 0 : 0);
      });
    }

    if (colorClose) {
      colorClose.addEventListener("click", () => closeColorPanel());
    }

    if (colorSwatches) {
      colorSwatches.forEach((swatch) => {
        swatch.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (inlineEditorRef) {
            suppressInlineBlur = true;
            holdInlineSelection = true;
            captureInlineSelection();
          }
        });
        swatch.addEventListener("click", (event) => {
          event.stopPropagation();
          event.preventDefault();
          isPickingWheel = false;
          const value = event.currentTarget.dataset.color;
          if (value) applyColorValue(value);
        });
      });
    }

    const pickFromWheel = (event, requireRingBounds = false) => {
      if (!colorWheel) return false;
      const rect = cachedWheelRect || colorWheel.getBoundingClientRect();
      if (requireRingBounds) cachedWheelRect = rect;
      const outer = rect.width / 2;
      const inner = outer * 0.45;
      const cx = rect.left + outer;
      const cy = rect.top + (rect.height / 2);
      const dx = event.clientX - cx;
      const dy = event.clientY - cy;
      const distance = Math.sqrt(dx * dx + dy * dy);

      // No pointerdown exige clique dentro do anel; durante o arraste (setPointerCapture) acompanha o ângulo suavemente mesmo fora do anel
      if (requireRingBounds && (distance < inner * 0.85 || distance > outer * 1.15)) {
        return false;
      }

      // Ângulo horário a partir do topo (12h = 0°), alinhado com conic-gradient CSS
      const angleDeg = (Math.atan2(dy, dx) * (180 / Math.PI) + 90 + 360) % 360;
      const hue = wheelAngleToHue(angleDeg);

      // Se a cor estava em preto/branco puro, restaura saturação/valor para o usuário ver o matiz escolhido
      let nextS = colorWheelState.s;
      let nextV = colorWheelState.v;
      if (nextS < 10 || nextV < 10) {
        nextS = 100;
        nextV = 100;
        if (colorSlider) {
          colorSlider.value = "50";
        }
      }

      colorWheelState = {
        h: hue,
        s: nextS,
        v: nextV
      };

      const hex = hsvToHex(colorWheelState.h, colorWheelState.s, colorWheelState.v);
      applyColorValue(hex, { preserveHsv: true });
      return true;
    };

    if (colorWheel) {
      let pendingWheelEvent = null;
      colorWheel.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (inlineEditorRef) {
          suppressInlineBlur = true;
          holdInlineSelection = true;
          captureInlineSelection();
        }
        cachedWheelRect = colorWheel.getBoundingClientRect();
        const started = pickFromWheel(event, true);
        if (!started) {
          cachedWheelRect = null;
          return;
        }
        isPickingWheel = true;
        wheelPointerId = event.pointerId;
        if (typeof colorWheel.setPointerCapture === "function") {
          try {
            colorWheel.setPointerCapture(event.pointerId);
          } catch (error) {
            // ignore
          }
        }
      });

      colorWheel.addEventListener("pointermove", (event) => {
        if (!isPickingWheel) return;
        if (wheelPointerId !== null && event.pointerId !== wheelPointerId) return;
        pendingWheelEvent = { clientX: event.clientX, clientY: event.clientY };
        if (wheelPickRaf) return;
        wheelPickRaf = requestAnimationFrame(() => {
          wheelPickRaf = 0;
          if (!isPickingWheel || !pendingWheelEvent) return;
          const pt = pendingWheelEvent;
          pendingWheelEvent = null;
          pickFromWheel(pt, false);
        });
      }, { passive: true });

      const stopWheelPick = (event) => {
        if (!isPickingWheel) return;
        if (wheelPointerId !== null && event && event.pointerId !== undefined && event.pointerId !== wheelPointerId) {
          return;
        }
        if (wheelPickRaf) {
          cancelAnimationFrame(wheelPickRaf);
          wheelPickRaf = 0;
        }
        if (pendingWheelEvent) {
          const pt = pendingWheelEvent;
          pendingWheelEvent = null;
          pickFromWheel(pt, false);
        }
        isPickingWheel = false;
        cachedWheelRect = null;
        if (wheelPointerId !== null && typeof colorWheel.releasePointerCapture === "function") {
          try {
            colorWheel.releasePointerCapture(wheelPointerId);
          } catch (error) {
            // ignore
          }
        }
        wheelPointerId = null;
      };

      colorWheel.addEventListener("pointerup", stopWheelPick);
      colorWheel.addEventListener("pointercancel", stopWheelPick);
      listen(window, "pointerup", stopWheelPick);

      colorWheel.addEventListener("keydown", (event) => {
        let handled = false;
        if (event.key === "ArrowRight") {
          colorWheelState.h = (colorWheelState.h + 6) % 360;
          handled = true;
        } else if (event.key === "ArrowLeft") {
          colorWheelState.h = (colorWheelState.h + 354) % 360;
          handled = true;
        } else if (event.key === "ArrowUp") {
          const curSlider = svToSliderValue(colorWheelState.s, colorWheelState.v);
          const nextSV = sliderValueToSv(Math.max(0, curSlider - 4));
          colorWheelState.s = nextSV.s;
          colorWheelState.v = nextSV.v;
          if (colorSlider) colorSlider.value = String(Math.max(0, curSlider - 4));
          handled = true;
        } else if (event.key === "ArrowDown") {
          const curSlider = svToSliderValue(colorWheelState.s, colorWheelState.v);
          const nextSV = sliderValueToSv(Math.min(100, curSlider + 4));
          colorWheelState.s = nextSV.s;
          colorWheelState.v = nextSV.v;
          if (colorSlider) colorSlider.value = String(Math.min(100, curSlider + 4));
          handled = true;
        } else if (event.key === "Escape") {
          closeColorPanel();
          return;
        }
        if (handled) {
          event.preventDefault();
          const hex = hsvToHex(colorWheelState.h, colorWheelState.s, colorWheelState.v);
          applyColorValue(hex, { preserveHsv: true });
        }
      });
    }

    // Unified Projection Preview overlay inside Song Editor
    const previewToggleBtn = rootRef.querySelector("#editor-toggle-projection-preview");
    const previewOverlay = rootRef.querySelector("#editor-projection-preview");
    const previewOverlayRoot = rootRef.querySelector("#editor-projection-preview-root");
    const previewCloseBtn = rootRef.querySelector("#editor-projection-preview-close");
    const previewClickBar = rootRef.querySelector("#editor-preview-click-bar");
    const previewStepBtn = rootRef.querySelector("#editor-preview-step-btn");
    const previewStepLabel = rootRef.querySelector("#editor-preview-step-label");
    const previewReplayBtn = rootRef.querySelector("#editor-preview-replay-btn");
    const finalStyleSelect = rootRef.querySelector("#editor-levita-plus-final");
    const finalPreviewButton = rootRef.querySelector("#editor-levita-plus-final-preview");
    let showingFinalPreview = false;
    let overlayStepState = { current: 0, max: 0, total: 0 };

    const updateOverlayClickBar = () => {
      if (!previewClickBar) return;
      const showBar = overlayStepState.total > 0 || overlayStepState.max > 0;
      previewClickBar.classList.toggle("hidden", !showBar);
      if (previewStepBtn) {
        previewStepBtn.classList.toggle("hidden", overlayStepState.total <= 0);
      }
      if (previewStepLabel) {
        previewStepLabel.textContent = overlayStepState.max > 0
          ? `Clique ${overlayStepState.current}/${overlayStepState.max}`
          : "Avançar animação";
      }
    };

    const syncOverlayStepStateFromResult = (result) => {
      const ctrl = result?.animationController;
      overlayStepState = {
        current: 0,
        max: Math.max(0, Number(ctrl?.maxClickGroup || 0)),
        total: Math.max(0, Number(ctrl?.scheduledSteps?.length || 0))
      };
      updateOverlayClickBar();
    };

    const stepOverlayAnimationForward = () => {
      if (!previewOverlayRoot) return false;
      const playback = window.LevitaProjectionMonitor || window.LevitaProjectionRenderer;
      const step = playback?.stepNextAnimation?.(previewOverlayRoot);
      if (!step?.advanced) return false;
      overlayStepState.current = step.currentClickGroup;
      updateOverlayClickBar();
      return true;
    };

    const closeProjectionPreviewOverlay = () => {
      if (!previewOverlay) return;
      showingFinalPreview = false;
      overlayStepState = { current: 0, max: 0, total: 0 };
      updateOverlayClickBar();
      previewOverlay.classList.add("hidden");
      previewOverlay.setAttribute("aria-hidden", "true");
      if (previewToggleBtn) previewToggleBtn.classList.remove("is-active");
      if (previewOverlayRoot) {
        const monitor = window.LevitaProjectionMonitor;
        if (monitor && typeof monitor.clear === "function") {
          monitor.clear(previewOverlayRoot);
        } else {
          previewOverlayRoot.innerHTML = "";
        }
      }
    };

    const openProjectionPreviewOverlay = ({ previewFinal = false } = {}) => {
      if (!previewOverlay || !previewOverlayRoot) return;
      commitInlineEditNow(true);
      const slide = previewFinal ? state.slides.at(-1) : getActiveSlide();
      if (!slide) return;
      const payload = buildEditorProjectionPayload(slide, { previewFinal, animationIndex: 0 });
      if (!payload) return;
      showingFinalPreview = previewFinal;
      const monitor = window.LevitaProjectionMonitor;
      const renderer = window.LevitaProjectionRenderer;
      previewOverlay.classList.remove("hidden");
      previewOverlay.setAttribute("aria-hidden", "false");
      if (previewToggleBtn) previewToggleBtn.classList.add("is-active");
      previewOverlayRoot._levitaOnFrameRender = (result) => {
        syncOverlayStepStateFromResult(result);
      };
      let res = null;
      if (monitor && typeof monitor.render === "function") {
        res = monitor.render({
          container: previewOverlayRoot,
          payload,
          preview: true,
          disableAccessibilityOverlay: false,
          role: "preview",
          target: "editor-preview"
        });
      } else if (renderer && typeof renderer.renderProjection === "function") {
        res = renderer.renderProjection(payload, { container: previewOverlayRoot, preview: true });
      }
      syncOverlayStepStateFromResult(res);
    };
    if (rootRef) {
      rootRef._levitaSyncOpenPreview = () => {
        if (previewOverlay && !previewOverlay.classList.contains("hidden")) {
          openProjectionPreviewOverlay({ previewFinal: showingFinalPreview });
        }
      };
    }

    previewOverlayRoot?.addEventListener("click", () => {
      stepOverlayAnimationForward();
    });
    previewStepBtn?.addEventListener("click", (event) => {
      event.stopPropagation();
      stepOverlayAnimationForward();
    });
    previewReplayBtn?.addEventListener("click", (event) => {
      event.stopPropagation();
      openProjectionPreviewOverlay({ previewFinal: showingFinalPreview });
    });

    finalStyleSelect?.addEventListener("change", () => {
      if (!state.sourceSong) return;
      state.sourceSong.levitaPlus = {
        ...state.sourceSong.levitaPlus,
        finalStyle: finalStyleSelect.value === "lyrics" ? "lyrics" : "special"
      };
      updateSongDraftStatus();
    });
    finalPreviewButton?.addEventListener("click", () => openProjectionPreviewOverlay({ previewFinal: true }));

    if (previewToggleBtn) {
      previewToggleBtn.addEventListener("click", () => {
        if (previewOverlay && !previewOverlay.classList.contains("hidden")) {
          closeProjectionPreviewOverlay();
        } else {
          openProjectionPreviewOverlay();
        }
      });
    }
    if (previewCloseBtn) {
      previewCloseBtn.addEventListener("click", closeProjectionPreviewOverlay);
    }
    listen(document, "keydown", (event) => {
      if (!previewOverlay || previewOverlay.classList.contains("hidden")) return;
      const target = event.target;
      const tag = target && target.tagName ? target.tagName.toUpperCase() : "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      if (event.key === "Escape") {
        closeProjectionPreviewOverlay();
        return;
      }
      const nextKeys = ["ArrowRight", "ArrowDown", "PageDown", "d", "D", "s", "S", " "];
      const prevKeys = ["ArrowLeft", "ArrowUp", "PageUp", "a", "A", "w", "W"];
      if (nextKeys.includes(event.key)) {
        event.preventDefault();
        if (!stepOverlayAnimationForward()) {
          const currentIndex = state.slides.findIndex((slide) => slide.id === state.activeSlideId);
          const nextSlide = currentIndex >= 0 ? state.slides[currentIndex + 1] : null;
          if (nextSlide) selectSlide(nextSlide.id);
        }
      } else if (prevKeys.includes(event.key)) {
        event.preventDefault();
        const currentIndex = state.slides.findIndex((slide) => slide.id === state.activeSlideId);
        const prevSlide = currentIndex > 0 ? state.slides[currentIndex - 1] : null;
        if (prevSlide) selectSlide(prevSlide.id);
      }
    });

    if (colorInput) {
      colorInput.addEventListener("input", (event) => applyColorValue(event.target.value));
    }

    if (colorHexInput) {
      colorHexInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          const value = normalizeHexInput(event.target.value);
          if (value) applyColorValue(value);
        }
      });
      colorHexInput.addEventListener("blur", (event) => {
        const value = normalizeHexInput(event.target.value);
        if (value) applyColorValue(value);
      });
      colorHexInput.addEventListener("input", (event) => {
        if (hexInputDebounceTimer) clearTimeout(hexInputDebounceTimer);
        hexInputDebounceTimer = setTimeout(() => {
          hexInputDebounceTimer = 0;
          const value = normalizeHexInput(event.target.value);
          if (value) applyColorValue(value);
        }, 300);
      });
    }

    if (colorSlider) {
      let isSlidingColor = false;
      let sliderPointerId = null;

      const applySliderValue = (rawVal) => {
        let sliderValue = clampNumber(Number(rawVal), 0, 100);
        if (!Number.isFinite(sliderValue)) sliderValue = 50;
        if (Math.abs(sliderValue - 50) < 2.5) {
          sliderValue = 50;
          colorSlider.value = "50";
        }
        const { s, v } = sliderValueToSv(sliderValue);
        colorWheelState = {
          ...colorWheelState,
          s,
          v
        };
        const hex = hsvToHex(colorWheelState.h, colorWheelState.s, colorWheelState.v);
        applyColorValue(hex, { preserveHsv: true });
      };

      colorSlider.addEventListener("pointerdown", (event) => {
        if (inlineEditorRef) {
          suppressInlineBlur = true;
          holdInlineSelection = true;
          captureInlineSelection();
        }
        isSlidingColor = true;
        sliderPointerId = event.pointerId;
        if (typeof colorSlider.setPointerCapture === "function") {
          try {
            colorSlider.setPointerCapture(event.pointerId);
          } catch (error) {
            // ignore
          }
        }
      });

      colorSlider.addEventListener("input", (event) => {
        applySliderValue(event.target.value);
      });

      const stopSlider = (event) => {
        if (!isSlidingColor) return;
        if (sliderPointerId !== null && event && event.pointerId !== undefined && event.pointerId !== sliderPointerId) {
          return;
        }
        isSlidingColor = false;
        if (sliderPointerId !== null && typeof colorSlider.releasePointerCapture === "function") {
          try {
            colorSlider.releasePointerCapture(sliderPointerId);
          } catch (error) {
            // ignore
          }
        }
        sliderPointerId = null;
      };

      colorSlider.addEventListener("pointerup", stopSlider);
      colorSlider.addEventListener("pointercancel", stopSlider);
    }

    listen(document, "mousedown", (event) => {
      const isInsideColorPanel =
        colorPanel && colorPanel.contains(event.target);
      const isInsideAnimPanel =
        animationPanelRef && animationPanelRef.contains(event.target);
      // A barra de trecho selecionado (celular) também é o "botão de cor".
      const isInsideColorButton =
        (colorButton && colorButton.contains(event.target)) ||
        Boolean(event.target?.closest?.(".editor-selection-bar"));
      const openAnimBtn = safe(rootRef).querySelector("#editor-open-anim-panel");
      const isInsideOpenAnimButton =
        openAnimBtn && openAnimBtn.contains(event.target);
      const isInsideInline =
        inlineEditorRef && inlineEditorRef.contains(event.target);
      const editorProperties = safe(rootRef).querySelector("#editor-properties");
      const isInsideProperties = editorProperties && editorProperties.contains(event.target);
      const ctxToolbar = safe(rootRef).querySelector("#editor-contextual-toolbar");
      const isInsideCtxToolbar = ctxToolbar && ctxToolbar.contains(event.target);

      if (colorPanel && colorPanel.classList.contains("is-visible")) {
        if (!isInsideColorPanel && !isInsideColorButton) {
          closeColorPanel();
        }
      }
      if (animationPanelRef && animationPanelRef.classList.contains("is-visible")) {
        if (!isInsideAnimPanel && !isInsideOpenAnimButton) {
          closeAnimationPanel();
        }
      }
      if (
        inlineEditorRef &&
        !isInsideInline &&
        !isInsideColorPanel &&
        !isInsideColorButton &&
        !isInsideAnimPanel &&
        !isInsideProperties &&
        !isInsideCtxToolbar
      ) {
        commitInlineEditNow(true);
      }
    });

    const alignSelect = rootRef.querySelector("#editor-align");
    if (alignSelect) {
      alignSelect.addEventListener("change", (event) => {
        updateSelectedElement({ align: event.target.value });
      });
    }
    const valignSelect = rootRef.querySelector("#editor-valign");
    if (valignSelect) {
      valignSelect.addEventListener("change", (event) => {
        updateSelectedElement({ valign: event.target.value });
      });
    }
    const textRoleSelect = rootRef.querySelector("#editor-text-role");
    if (textRoleSelect) {
      textRoleSelect.addEventListener("change", (event) => {
        updateSelectedElement({ textRole: event.target.value });
      });
    }

    const triggerActiveStepPreview = () => {
      const step = getActiveElementAnimationStep(getSelectedElement());
      if (step && step.type && step.type !== "none") {
        previewElementAnimation(step);
      }
    };
    const animationSelect = rootRef.querySelector("#editor-animation");
    if (animationSelect) {
      animationSelect.addEventListener("change", (event) => {
        const nextType = event.target.value;
        updateActiveElementAnimationStep({ type: nextType });
        if (nextType && nextType !== "none") {
          previewElementAnimation(nextType);
        }
      });
    }
    const animTriggerSelect = rootRef.querySelector("#editor-anim-trigger");
    if (animTriggerSelect) {
      animTriggerSelect.addEventListener("change", (event) => {
        updateActiveElementAnimationStep({ trigger: event.target.value });
        triggerActiveStepPreview();
      });
    }
    const animOrderInput = rootRef.querySelector("#editor-anim-order");
    if (animOrderInput) {
      animOrderInput.addEventListener("input", (event) => {
        const order = Math.max(1, Math.round(Number(event.target.value || 1)));
        updateActiveElementAnimationStep({ order });
      });
    }
    const animDurationInput = rootRef.querySelector("#editor-anim-duration");
    if (animDurationInput) {
      animDurationInput.addEventListener("input", (event) => {
        const durationMs = clampNumber(Math.round(Number(event.target.value || 500)), 50, 20000);
        updateActiveElementAnimationStep({ durationMs });
      });
      animDurationInput.addEventListener("change", triggerActiveStepPreview);
    }
    const animDelayInput = rootRef.querySelector("#editor-anim-delay");
    if (animDelayInput) {
      animDelayInput.addEventListener("input", (event) => {
        const delayMs = clampNumber(Math.round(Number(event.target.value || 0)), 0, 20000);
        updateActiveElementAnimationStep({ delayMs });
      });
      animDelayInput.addEventListener("change", triggerActiveStepPreview);
    }
    const animLoopInput = rootRef.querySelector("#editor-anim-loop");
    if (animLoopInput) {
      const eventName = animLoopInput.type === "checkbox" ? "change" : "click";
      animLoopInput.addEventListener(eventName, () => {
        const nextLoop =
          animLoopInput.type === "checkbox"
            ? Boolean(animLoopInput.checked)
            : !Boolean(getActiveElementAnimationStep(getSelectedElement()).loop);
        updateActiveElementAnimationStep({ loop: nextLoop });
      });
    }
    const animAutoReverseInput = rootRef.querySelector("#editor-anim-autoreverse");
    if (animAutoReverseInput) {
      const eventName = animAutoReverseInput.type === "checkbox" ? "change" : "click";
      animAutoReverseInput.addEventListener(eventName, () => {
        const nextAuto =
          animAutoReverseInput.type === "checkbox"
            ? Boolean(animAutoReverseInput.checked)
            : !Boolean(getActiveElementAnimationStep(getSelectedElement()).autoReverse);
        updateActiveElementAnimationStep({ autoReverse: nextAuto });
      });
    }
    const animAmplitudeInput = rootRef.querySelector("#editor-anim-amplitude");
    if (animAmplitudeInput) {
      animAmplitudeInput.addEventListener("input", (event) => {
        const amplitude = clampNumber(Math.round(Number(event.target.value || 40)), 1, 600);
        updateActiveElementAnimationStep({ amplitude });
      });
      animAmplitudeInput.addEventListener("change", triggerActiveStepPreview);
    }
    const animCyclesInput = rootRef.querySelector("#editor-anim-cycles");
    if (animCyclesInput) {
      animCyclesInput.addEventListener("input", (event) => {
        const cycles = clampNumber(Number(event.target.value || 2), 0.25, 20);
        updateActiveElementAnimationStep({ cycles });
      });
      animCyclesInput.addEventListener("change", triggerActiveStepPreview);
    }
    const animPathInput = rootRef.querySelector("#editor-anim-path");
    if (animPathInput) {
      animPathInput.addEventListener("change", (event) => {
        updateActiveElementAnimationStep({ path: String(event.target.value || "").trim() });
        triggerActiveStepPreview();
      });
    }
    const animAddBtn = rootRef.querySelector("#editor-anim-add");
    if (animAddBtn) {
      animAddBtn.addEventListener("click", () => {
        addElementAnimationStep("wave");
      });
    }
    const animListEl = rootRef.querySelector("#editor-anim-list");
    if (animListEl) {
      animListEl.addEventListener("click", (event) => {
        const actionBtn = event.target.closest("[data-anim-step-action]");
        if (actionBtn) {
          event.stopPropagation();
          const idx = Number(actionBtn.dataset.animStepIndex || 0);
          const action = actionBtn.dataset.animStepAction;
          if (action === "remove") removeElementAnimationStep(idx);
          else if (action === "up") moveElementAnimationStep(idx, -1);
          else if (action === "down") moveElementAnimationStep(idx, 1);
          return;
        }
        const row = event.target.closest("[data-anim-step-index]");
        if (!row) return;
        state.selectedAnimationIndex = Number(row.dataset.animStepIndex || 0);
        renderProperties();
      });
    }
    const animPreviewBtn = rootRef.querySelector("#editor-preview-animation");
    if (animPreviewBtn) {
      animPreviewBtn.addEventListener("click", () => {
        replayStageAnimations();
      });
    }
    const animStepBtn = rootRef.querySelector("#editor-step-animation");
    if (animStepBtn) {
      animStepBtn.addEventListener("click", () => {
        stepStageAnimations();
      });
    }
    const animSlideClickBtn = rootRef.querySelector("#editor-anim-slide-click");
    if (animSlideClickBtn) {
      animSlideClickBtn.addEventListener("click", () => {
        applySlideAnimationTriggerMode("on-click");
      });
    }
    const animSlideAutoBtn = rootRef.querySelector("#editor-anim-slide-auto");
    if (animSlideAutoBtn) {
      animSlideAutoBtn.addEventListener("click", () => {
        applySlideAnimationTriggerMode("after-previous");
      });
    }
    const animationClear = rootRef.querySelector("#editor-animation-clear");
    if (animationClear) {
      animationClear.addEventListener("click", () => {
        const element = getSelectedElement();
        if (element) {
          element.animations = [];
          element.animation = normalizeElementAnimation("none", 1);
        }
        updateSelectedElement({ animation: "none" });
        syncAnimationPanelActiveState(getSelectedElement());
        closeAnimationPanel && closeAnimationPanel();
      });
    }

    animationPanelRef = document.getElementById("editor-animation-panel");
    const animationButtons = animationPanelRef?.querySelectorAll("[data-anim]") || [];
    const animClose = animationPanelRef?.querySelector("[data-action='close-editor-animation']");

    const syncAnimationPanelActiveState = (element = getSelectedElement()) => {
      if (!animationButtons || !animationButtons.length) return;
      const list = element ? syncElementAnimations(element, 1) : [];
      const currentAnimType = String(
        safe(list[0] || safe(element).animation).type || "none"
      ).toLowerCase();
      const effectiveType = list.length ? currentAnimType : "none";
      animationButtons.forEach((btn) => {
        const btnAnim = String(btn.dataset.anim || "").toLowerCase();
        const isMatch =
          btnAnim === effectiveType ||
          (effectiveType === "fade" && btnAnim === "fade-in") ||
          (effectiveType === "zoom" && btnAnim === "zoom-in");
        btn.classList.toggle("is-active", isMatch);
      });
    };

    closeAnimationPanel = () => {
      cancelHoverAnimationPreview();
      if (!animationPanelRef) return;
      animationPanelRef.classList.remove("is-visible");
      animationPanelRef.setAttribute("aria-hidden", "true");
      if (animPanelHideTimer) clearTimeout(animPanelHideTimer);
      animPanelHideTimer = window.setTimeout(() => {
        animPanelHideTimer = 0;
        if (!animationPanelRef.classList.contains("is-visible")) {
          animationPanelRef.classList.add("hidden");
        }
      }, 180);
    };

    openAnimationPanel = (x, y) => {
      closeColorPanel?.();
      if (!animationPanelRef) return;
      if (animPanelHideTimer) { clearTimeout(animPanelHideTimer); animPanelHideTimer = 0; }
      const element = getSelectedElement();
      syncAnimationPanelActiveState(element);
      animationPanelRef.classList.remove("hidden");
      animationPanelRef.classList.add("is-visible");
      animationPanelRef.setAttribute("aria-hidden", "false");

      const panelWidth = Math.max(240, animationPanelRef.offsetWidth || 336);
      const panelHeight = Math.max(200, animationPanelRef.offsetHeight || 340);
      const margin = 12;
      const anchorBtn = safe(rootRef).querySelector("#editor-open-anim-panel");

      let left = margin;
      let top = margin;
      if (anchorBtn) {
        const btnRect = anchorBtn.getBoundingClientRect();
        left = btnRect.left;
        top = btnRect.bottom + 8;
        if (top + panelHeight > window.innerHeight - margin) {
          top = btnRect.top - panelHeight - 8;
        }
      } else if (Number.isFinite(Number(x)) && Number.isFinite(Number(y))) {
        left = Number(x) - panelWidth / 2;
        top = Number(y);
      }

      left = clampNumber(
        Math.round(left),
        margin,
        Math.max(margin, window.innerWidth - panelWidth - margin)
      );
      top = clampNumber(
        Math.round(top),
        margin,
        Math.max(margin, window.innerHeight - panelHeight - margin)
      );
      animationPanelRef.style.left = `${left}px`;
      animationPanelRef.style.top = `${top}px`;
      animationPanelRef.style.right = "auto";
      animationPanelRef.style.bottom = "auto";
    };

    const openAnimPanelBtn = rootRef.querySelector("#editor-open-anim-panel");
    if (openAnimPanelBtn) {
      openAnimPanelBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!getSelectedElement()) return;
        if (animationPanelRef && animationPanelRef.classList.contains("is-visible")) {
          closeAnimationPanel();
          return;
        }
        openAnimationPanel();
      });
    }

    if (animClose) {
      animClose.addEventListener("click", () => closeAnimationPanel());
    }
    if (animationPanelRef) {
      animationPanelRef.addEventListener("mouseleave", () => {
        cancelHoverAnimationPreview();
      });
    }
    if (animationButtons) {
      animationButtons.forEach((button) => {
        button.addEventListener("click", (event) => {
          const btn = event.currentTarget;
          const rawValue = String(btn.dataset.anim || "none").toLowerCase();
          const nextValue = btn.classList.contains("is-active") && rawValue !== "none" ? "none" : rawValue;
          // Clear hover flag BEFORE closing panel so closeAnimationPanel doesn't wipe confirmation preview
          clearElementAnimationPreviewTimer();
          const element = getSelectedElement();
          if (nextValue === "none" && element) {
            element.animations = [];
            element.animation = normalizeElementAnimation("none", 1);
          }
          updateSelectedElement({ animation: nextValue });
          syncAnimationPanelActiveState(getSelectedElement());
          closeAnimationPanel();
          if (nextValue !== "none") {
            previewElementAnimation(nextValue, { isHover: false });
          }
        });
        button.addEventListener("mouseenter", (event) => {
          const value = String(event.currentTarget.dataset.anim || "").toLowerCase();
          if (value && value !== "none") {
            previewElementAnimation(value, { isHover: true });
          } else {
            cancelHoverAnimationPreview();
          }
        });
        button.addEventListener("mouseleave", () => {
          cancelHoverAnimationPreview();
        });
      });
    }
    const animQuickButtons = animationPanelRef?.querySelectorAll("[data-quick-action]") || [];
    animQuickButtons.forEach((button) => {
      button.addEventListener("click", (event) => {
        const action = event.currentTarget.dataset.quickAction;
        const rect = event.currentTarget.getBoundingClientRect();
        if (action === "color") {
          closeAnimationPanel?.();
          openColorPanel && openColorPanel(rect.left, rect.bottom + 8);
        } else if (action === "bold") {
          toggleInlineStyle("bold", "bold");
        } else if (action === "italic") {
          toggleInlineStyle("italic", "italic");
        } else if (action === "delete") {
          deleteSelectedElement();
          closeAnimationPanel();
        }
      });
    });

    // Celular: ao selecionar um trecho da letra aparece, logo acima dele, uma barra
    // com Cor, Negrito e Itálico. O botão "Cor" da lateral fica em outra aba e, no
    // caminho até ele, a seleção e o teclado se perdiam.
    const selectionBar = document.createElement("div");
    selectionBarRef = selectionBar;
    selectionBar.className = "editor-selection-bar";
    selectionBar.setAttribute("role", "toolbar");
    selectionBar.setAttribute("aria-label", "Formatar trecho");
    selectionBar.innerHTML =
      '<button type="button" data-sel="color"><i class="ph-bold ph-palette" aria-hidden="true"></i><span>Cor</span></button>' +
      '<button type="button" data-sel="bold" aria-label="Negrito"><i class="ph-bold ph-text-b" aria-hidden="true"></i></button>' +
      '<button type="button" data-sel="italic" aria-label="Itálico"><i class="ph-bold ph-text-italic" aria-hidden="true"></i></button>';
    document.body.appendChild(selectionBar);
    const coarsePointer = window.matchMedia ? window.matchMedia("(pointer: coarse)") : null;
    const hideSelectionBar = () => selectionBar.classList.remove("is-visible");
    const updateSelectionBar = () => {
      selectionBarFrame = 0;
      if (!coarsePointer?.matches || !inlineEditorRef) {
        hideSelectionBar();
        return;
      }
      const colorPanelOpen = document.getElementById("editor-color-panel")?.classList.contains("is-visible");
      const selection = document.getSelection();
      if (colorPanelOpen || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
        hideSelectionBar();
        return;
      }
      const range = selection.getRangeAt(0);
      if (!inlineEditorRef.contains(range.commonAncestorContainer)) {
        hideSelectionBar();
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) {
        hideSelectionBar();
        return;
      }
      const barWidth = selectionBar.offsetWidth || 176;
      const barHeight = selectionBar.offsetHeight || 46;
      const left = clampNumber(Math.round(rect.left + rect.width / 2 - barWidth / 2), 8, Math.max(8, window.innerWidth - barWidth - 8));
      let top = Math.round(rect.top - barHeight - 12);
      if (top < 8) top = Math.round(rect.bottom + 12);
      selectionBar.style.left = `${left}px`;
      selectionBar.style.top = `${top}px`;
      selectionBar.classList.add("is-visible");
    };
    listen(document, "selectionchange", () => {
      if (!selectionBarFrame) selectionBarFrame = requestAnimationFrame(updateSelectionBar);
    });
    selectionBar.addEventListener("pointerdown", (event) => {
      // Não tira o foco do texto: a seleção e o teclado continuam.
      event.preventDefault();
      suppressInlineBlur = true;
      holdInlineSelection = true;
      captureInlineSelection();
    });
    selectionBar.addEventListener("click", (event) => {
      const button = event.target.closest("[data-sel]");
      if (!button) return;
      const action = button.dataset.sel;
      if (action === "bold") {
        toggleInlineStyle("bold", "bold");
        return;
      }
      if (action === "italic") {
        toggleInlineStyle("italic", "italic");
        return;
      }
      const barRect = selectionBar.getBoundingClientRect();
      hideSelectionBar();
      if (typeof openColorPanel !== "function") return;
      openColorPanel(0, 0);
      const panel = document.getElementById("editor-color-panel");
      if (!panel) return;
      const panelRect = panel.getBoundingClientRect();
      const width = Math.round(panelRect.width || 264);
      const height = Math.round(panelRect.height || 300);
      // Abaixo da barra (sobre o resto do slide); se não couber, acima dela.
      let top = Math.round(barRect.bottom + 8);
      if (top + height > window.innerHeight - 8) top = Math.max(8, Math.round(barRect.top - height - 8));
      panel.style.left = `${Math.max(8, Math.round((window.innerWidth - width) / 2))}px`;
      panel.style.top = `${top}px`;
    });

    const boldToggle = rootRef.querySelector("#editor-bold");
    const italicToggle = rootRef.querySelector("#editor-italic");
    const uppercaseToggle = rootRef.querySelector("#editor-uppercase");
    const lineSpacingInput = rootRef.querySelector("#editor-line-spacing");
    const paragraphSpacingInput = rootRef.querySelector("#editor-paragraph-spacing");

    const toggleInlineStyle = (command, key) => {
      let element = getSelectedElement();
      if (!element) {
        const slide = getActiveSlide();
        const inlineId = state.inlineEditElementId || state.lastInlineElementId;
        element = slide && inlineId ? slide.elements.find((item) => item.id === inlineId) : null;
      }
      if (!element) return;
      if (isLevitaStyleLockedSong()) return;
      const isInlineEditing =
        Boolean(inlineEditorRef) &&
        (state.inlineEditElementId === element.id || state.lastInlineElementId === element.id);
      if (isInlineEditing) {
        restoreInlineSelection(true);
        captureInlineSelection();
        const currentSelectionInfo = getInlineSelectionInfo();
        const rememberedSelectionInfo =
          getRememberedInlineSelectionSnapshot(
            element.id,
            getInlineEditorPlainText(inlineEditorRef) || element.text || ""
          ) || null;
        const selectionInfo =
          (hasSelectionOffsets(safe(currentSelectionInfo).offsets) ||
            String(safe(currentSelectionInfo).text || "").trim())
            ? currentSelectionInfo
            : rememberedSelectionInfo || currentSelectionInfo;
        let nextValue = true;
        const currentInline = getInlineSelectionStyleValue(key);
        if (typeof currentInline === "boolean") {
          nextValue = !currentInline;
        }
        const hasSelection =
          hasSelectionOffsets(safe(selectionInfo).offsets) ||
          String(selectionInfo.text || "").trim().length > 0;
        const applied = hasSelection
          ? applyRichTextPatchToElement(element, { [key]: nextValue }, selectionInfo)
          : applyRichTextPatchToElement(element, { [key]: nextValue });
        if (applied) {
          if (typeof syncLivePreview === "function") {
            syncLivePreview();
          }
          return;
        }
        // Evita fallback para texto inteiro quando usuario estava editando um trecho.
        return;
      }
      updateSelectedElement({ [key]: !element[key], __allRuns: true });
    };

    const attachInlineSafeClick = (button, handler) => {
      if (!button) return;
      button.addEventListener("pointerdown", (event) => {
        if (inlineEditorRef) {
          suppressInlineBlur = true;
          holdInlineSelection = true;
          captureInlineSelection();
          event.preventDefault();
        }
      });
      button.addEventListener("click", (event) => {
        if (inlineEditorRef) {
          event.preventDefault();
          suppressInlineBlur = true;
          holdInlineSelection = true;
          restoreInlineSelection(true);
          captureInlineSelection();
        }
        handler(event);
      });
    };

    attachInlineSafeClick(boldToggle, () => toggleInlineStyle("bold", "bold"));
    attachInlineSafeClick(italicToggle, () => toggleInlineStyle("italic", "italic"));
    if (uppercaseToggle) {
      attachInlineSafeClick(uppercaseToggle, () => {
        const element = getSelectedElement();
        if (!element || element.type !== "text") return;
        updateSelectedElement({ uppercase: !Boolean(element.uppercase) });
      });
    }
    if (lineSpacingInput) {
      lineSpacingInput.addEventListener("input", (event) => {
        const spacing = valueToSpacing(event.target.value);
        updateSelectedElement({ lineSpacing: spacing });
      });
    }
    if (paragraphSpacingInput) {
      paragraphSpacingInput.addEventListener("input", (event) => {
        const spacing = valueToSpacing(event.target.value);
        updateSelectedElement({ paragraphSpacing: spacing });
      });
    }

    const themeSelect = rootRef.querySelector("#editor-theme");
    if (themeSelect) {
      themeSelect.addEventListener("change", (event) => {
        state.customThemeId = normalizeThemeId(event.target.value, DEFAULT_THEME_ID);
        if (state.sourceSong) {
          state.sourceSong.themeId = state.customThemeId;
        }
        updateSongDraftStatus();
      });
    }

    const timerMode = rootRef.querySelector("#editor-timer-mode");
    const timerMinutes = rootRef.querySelector("#editor-timer-minutes");
    const timerSeconds = rootRef.querySelector("#editor-timer-seconds");
    const updateTimer = () => {
      const element = getSelectedElement();
      if (!element || !element.timer) return;
      const mode = safe(timerMode).value || element.timer.mode || "clock";
      const minutes = Number(safe(timerMinutes).value || 0);
      const seconds = Number(safe(timerSeconds).value || 0);
      element.timer.mode = mode;
      element.timer.seconds = Math.max(0, minutes * 60 + seconds);
      applyTimerText(element);
      render();
    };
    if (timerMode) timerMode.addEventListener("change", updateTimer);
    if (timerMinutes) timerMinutes.addEventListener("input", updateTimer);
    if (timerSeconds) timerSeconds.addEventListener("input", updateTimer);

    const transitionSelect = rootRef.querySelector("#editor-slide-transition, #editor-transition");
    if (transitionSelect) {
      transitionSelect.addEventListener("change", (event) => {
        const slide = getActiveSlide();
        if (!slide) return;
        const durationInput = rootRef.querySelector("#editor-transition-duration");
        const durationMs = durationInput
          ? clampNumber(Math.round(Number(durationInput.value || 350)), 50, 5000)
          : (slide.transition && slide.transition.durationMs) || 350;
        const nextTransition = normalizeSlideTransition({ type: event.target.value, durationMs });
        slide.transition = nextTransition;
        if (slide.sourceSlide) {
          slide.sourceSlide.transition = nextTransition.type === "none" ? null : { ...nextTransition };
        }
        if (state.sourceSong) state.sourceSong.editedInLevita = true;
        markSlideHistoryDirty(slide);
        scheduleHistoryCapture();
        updateSongDraftStatus();
      });
    }
    const transitionDurationInput = rootRef.querySelector("#editor-transition-duration");
    if (transitionDurationInput) {
      transitionDurationInput.addEventListener("input", (event) => {
        const slide = getActiveSlide();
        if (!slide) return;
        const durationMs = clampNumber(Math.round(Number(event.target.value || 350)), 50, 5000);
        const nextTransition = normalizeSlideTransition({
          type: getTransitionType(slide.transition),
          durationMs
        });
        slide.transition = nextTransition;
        if (slide.sourceSlide && nextTransition.type !== "none") {
          slide.sourceSlide.transition = { ...nextTransition };
        }
        if (state.sourceSong) state.sourceSong.editedInLevita = true;
        markSlideHistoryDirty(slide);
        scheduleHistoryCapture();
        updateSongDraftStatus();
      });
    }

    const posX = rootRef.querySelector("#editor-pos-x");
    if (posX) {
      posX.addEventListener("input", (event) => {
        const value = Number(event.target.value || 0) / 100;
        updateElementGeometry({ x: value });
      });
    }
    const posY = rootRef.querySelector("#editor-pos-y");
    if (posY) {
      posY.addEventListener("input", (event) => {
        const value = Number(event.target.value || 0) / 100;
        updateElementGeometry({ y: value });
      });
    }
    const sizeW = rootRef.querySelector("#editor-size-w");
    if (sizeW) {
      sizeW.addEventListener("input", (event) => {
        const value = Number(event.target.value || 0) / 100;
        updateElementGeometry({ w: value });
      });
    }
    const sizeH = rootRef.querySelector("#editor-size-h");
    if (sizeH) {
      sizeH.addEventListener("input", (event) => {
        const value = Number(event.target.value || 0) / 100;
        updateElementGeometry({ h: value });
      });
    }

    const imageInput = rootRef.querySelector("#editor-image-file");
    if (imageInput) {
      imageInput.addEventListener("change", () => {
        addImagesFromFiles(Array.from(imageInput.files || []), getActiveSlide());
        imageInput.value = "";
      });
    }

    const fontButton = rootRef.querySelector("#editor-import-font");
    const fontInput = rootRef.querySelector("#editor-font-file");
    if (fontButton && fontInput) {
      fontButton.addEventListener("click", () => fontInput.click());
      fontInput.addEventListener("change", (event) => {
        const file = event.target && event.target.files ? event.target.files[0] : undefined;
        importFont(file);
        event.target.value = "";
      });
    }

    const searchInput = rootRef.querySelector("#editor-search");
    if (searchInput) {
      const doSearch = (value) => {
        if (!state.library.length) {
          loadLibrary().then(() => renderLibrary(value));
          return;
        }
        renderLibrary(value);
      };
      searchHandler = debounce((event) => {
        doSearch(event.target.value);
      }, 200);
      searchInput.addEventListener("input", searchHandler);
      searchInput.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        searchHandler.cancel();
        runBackendLibrarySearch.cancel();
        searchInput.value = "";
        renderLibrary("");
      });
    }

    const library = rootRef.querySelector("#editor-library");
    if (library) {
      libraryHandler = (event) => {
        const button = event.target.closest("[data-song-key]");
        if (!button) return;
        const key = button.dataset.songKey || "";
        let song = state.library.find((item) => item.key === key);
        if (!song) {
          const collectionId = button.dataset.collectionId || (key.split("::")[0] || "");
          const file = button.dataset.file || key.split("::").slice(1).join("::");
          const title = button.dataset.title || button.textContent?.trim() || "";
          const code = button.dataset.code || "";
          const collectionName = button.dataset.collectionName || collectionId;
          if (collectionId && file) {
            song = {
              collectionId,
              collectionName,
              file,
              title,
              code,
              key: `${collectionId}::${file}`
            };
          }
        }
        if (song) loadSong(song);
      };
      library.addEventListener("click", libraryHandler);
    }

    // Se a API j1 tiver enviado a biblioteca antes do DOMContentLoaded
    if (window.__levitaPrefetchedSongs && window.__levitaPrefetchedSongs.length) {
      buildLibrary(window.__levitaPrefetchedSongs);
      renderLibrary("");
    }

    const refreshProjectionPreviews = () => {
      lastSlidesStripSignature = "";
      lastAnimatedCanvasKey = "";
      renderSlides();
      renderCanvas();
      if (previewOverlay && !previewOverlay.classList.contains("hidden")) {
        openProjectionPreviewOverlay({ previewFinal: showingFinalPreview });
      }
    };
    listen(window, "levitaLouvorModeChanged", refreshProjectionPreviews);
    listen(window, "levitaTemplatesChanged", () => {
      if (isThemeEditor) return;
      loadActiveProjectionTheme(true).then(refreshProjectionPreviews);
    });
    listen(window, "storage", (event) => {
      if (isThemeEditor) return;
      if (event.key === "levitaProjectionTheme") {
        loadActiveProjectionTheme(true).then(refreshProjectionPreviews);
        return;
      }
      if (event.key === "levitaLouvorRenderMode") {
        refreshProjectionPreviews();
      }
    });
    // selectionchange ja tratado dentro do setup do painel de cores
    listen(document, "keydown", handleGlobalKeyDown);
    listen(document, "paste", handleEditorPaste);
    rootRef.dataset.editorReady = "true";
  };

  // Permite que o backend/aba Louvores abra diretamente um louvor+slide no editor
  window.addEventListener("levitaEditorOpenTarget", async (event) => {
    if (isCustom || isThemeEditor) return;
    const detail = safe(safe(event).detail);
    if (!detail.file) return;
    if (!state.library.length) {
      await loadLibrary();
    }
    const opened = await openLouvorTarget(detail);
    if (opened) state.usingDemoFallback = false;
  });

  // Permite que o backend/aba Personalizado abra diretamente uma apresentação na janela já aberta
  window.addEventListener("levitaPersonalizadoOpenTarget", async (event) => {
    if (!isCustom) return;
    const detail = safe(safe(event).detail);
    const targetFile = String(detail.file || "").trim();
    if (!targetFile) return;
    if (!state.library.length) {
      await loadLibrary();
    }
    const match = state.library.find((item) => item.file === targetFile) || {
      file: targetFile,
      collectionId: "personalizado",
      key: `personalizado::${targetFile}`
    };
    const opened = await loadSong(match);
    if (opened) {
      state.usingDemoFallback = false;
      window.pywebview?.api?.get_pending_personalizado_file?.().catch(() => {});
    }
  });

  let closeConfirmModalOpen = false;
  const confirmCloseEditorWindow = async () => {
    if (isThemeEditor && window.pywebview?.api?.close_theme_editor) {
      await window.pywebview.api.close_theme_editor().catch(() => {});
      return;
    }
    if (window.pywebview?.api?.confirm_close_louvor_editor) {
      await window.pywebview.api.confirm_close_louvor_editor().catch(() => {});
    }
    if (isCustom && typeof window.close === "function") {
      try {
        window.close();
      } catch {
        // ignore
      }
    }
  };

  window.addEventListener("levitaEditorRequestClose", async () => {
    if (closeConfirmModalOpen) return;
    if (rootRef?.querySelector("[data-action='export-json']")?.disabled) {
      showToast("Aguarde o salvamento em andamento.", "info");
      window.pywebview?.api?.cancel_close_louvor_editor?.().catch(() => {});
      return;
    }
    commitInlineEditNow(true);
    updateSongDraftStatus();
    if (!songDraftDirty) {
      await confirmCloseEditorWindow();
      return;
    }
    closeConfirmModalOpen = true;
    try {
      const message =
        "As alterações feitas serão perdidas se você fechar o editor sem salvar.";
      const discard = await window.LevitaConfirmModal.confirm({
        title: "Alterações não salvas",
        message,
        confirmLabel: "Descartar e fechar",
        cancelLabel: "Continuar editando",
        danger: true
      });
      if (discard) {
        await confirmCloseEditorWindow();
      } else {
        window.pywebview?.api?.cancel_close_louvor_editor?.().catch(() => {});
      }
    } finally {
      closeConfirmModalOpen = false;
    }
  });

  // Permite que o backend envie a biblioteca pronta via evento customizado
  window.addEventListener("levitaEditorLibrary", async (event) => {
    const payload = safe(safe(event).detail).songs;
    const parsed = coerceArray(payload);
    if (parsed.length) {
      buildLibrary(parsed);
      renderLibrary(((safe(rootRef).querySelector("#editor-search") || {}).value || ""));
      if (state.usingDemoFallback || !state.selectedSong || initialFileParam) {
        const requested = await tryLoadInitialFile();
        if (requested) {
          state.usingDemoFallback = false;
        } else if ((state.usingDemoFallback || !state.selectedSong) && state.library.length > 0) {
          await loadSong(state.library[0]);
          if (state.library[0]?.collectionId !== "demo") {
            state.usingDemoFallback = false;
          }
        }
      }
    }
  });

  // Permite que o backend injete antes do DOM carregar
  window.__levitaPrefetchLibrary = (songs) => {
    const parsed = coerceArray(songs);
    if (!parsed.length) return;
    window.__levitaPrefetchedSongs = parsed;
    buildLibrary(parsed);
    renderLibrary("");
  };

  const ensureInit = () => {
    if (window.__levitaEditorInit) return;
    window.__levitaEditorInit = true;
    if (window.LevitaI18n && typeof window.LevitaI18n.init === "function") {
      window.LevitaI18n.init().catch(() => {});
    }
    init();
  };

  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", ensureInit);
  } else {
    ensureInit();
  }

  const showToast = (message, type = 'success') => {
    const toast = document.createElement('div');
    toast.className = `levita-toast levita-toast--${type}`;
    toast.textContent = message;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('levita-toast--visible'));
    setTimeout(() => {
      toast.classList.remove('levita-toast--visible');
      setTimeout(() => toast.remove(), 300);
    }, 2000);
  };

  // Ponte enxuta para os modais guiados (editor_studio_helpers.js).
  window.LevitaEditorStudioBridge = {
    getState: () => {
      const sel = safe(state.selectedSong);
      const colId = String(sel.collectionId || "");
      const colSongs = colId ? (state.library || []).filter((s) => s.collectionId === colId) : [];
      return {
        hasSong: Boolean(state.selectedSong && state.slides.length),
        collectionId: colId,
        collectionName: String(sel.collectionName || colId),
        collectionSongCount: colSongs.length,
        title: String(sel.title || safe(state.sourceSong).title || ""),
      };
    },
    toast: (msg, type) => showToast(msg, type),
    confirmDiscardIfDirty: async () => {
      if (!songDraftDirty) return true;
      return window.LevitaConfirmModal.confirm({
        title: "Alterações não salvas",
        message: "Se criar um novo louvor agora, as alterações não salvas serão descartadas.",
        confirmLabel: "Descartar e continuar",
        cancelLabel: "Continuar editando",
        danger: true,
      });
    },
    applyBackground: (bg, scope = "song") => {
      if (!state.slides.length || !bg) return;
      flushPendingHistoryCapture();
      const targets = scope === "slide" ? [getActiveSlide()].filter(Boolean) : state.slides;
      targets.forEach((s) => {
        s.background = clonePlain(bg);
        if (!s.sourceSlide) s.sourceSlide = createSourceSlide();
        s.sourceSlide.background = clonePlain(bg);
        markThumbnailDirty(s);
        markSlideHistoryDirty(s);
      });
      if (state.sourceSong && isCompactSong(state.sourceSong)) {
        state.sourceSong.editedInLevita = true;
      }
      updateSongDraftStatus(true);
      render();
      commitHistorySnapshot();
    },
    batchApplyBackgroundToCollection: async (bg, label) => {
      const sel = safe(state.selectedSong);
      const colId = String(sel.collectionId || "");
      if (!colId || !bg) return;
      const items = (state.library || []).filter((s) => s.collectionId === colId && s.file);
      if (!items.length) return;
      if (songDraftDirty) {
        const saved = await saveSong();
        if (!saved) {
          showToast("Salve o louvor atual antes de aplicar na coleção inteira.", "error");
          return;
        }
      }
      let okCount = 0;
      let storedBg = clonePlain(bg);
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i];
        try {
          const song = await window.pywebview.api.load_louvor_song(colId, it.file);
          if (!song || !Array.isArray(song.slides)) continue;
          const nextSlides = song.slides.map((sl) => ({
            ...sl,
            background: clonePlain(storedBg),
            editedInLevita: true,
          }));
          const nextSource = safe(song.source) && typeof song.source === "object"
            ? { ...song.source, format: "compact-slide" }
            : song.source;
          const payload = {
            ...song,
            source: nextSource,
            slides: nextSlides,
            editedInLevita: true,
            format: "compact-slide",
          };
          delete payload.compact;
          delete payload.assetBase;
          delete payload.collectionId;
          const res = await window.pywebview.api.save_louvor_song(colId, it.file, payload);
          if (res && res.status === "ok") {
            okCount += 1;
            // Reutiliza o caminho salvo na primeira gravação (evita re-decodificar data URL a cada louvor).
            if (storedBg.type === "image" && String(storedBg.image || "").startsWith("data:")) {
              const reloaded = await window.pywebview.api.load_louvor_song(colId, it.file);
              const savedImg = reloaded?.slides?.[0]?.background?.image;
              if (savedImg && !String(savedImg).startsWith("data:")) {
                storedBg = { ...storedBg, image: savedImg };
              }
            }
          }
        } catch {
          // Segue para o próximo louvor sem interromper o lote.
        }
      }
      // Recarrega o louvor aberto para manter histórico, rascunho e miniaturas 100% sincronizados.
      if (state.selectedSong && state.selectedSong.collectionId === colId) {
        await loadSong(state.selectedSong);
      }
      showToast(`Fundo "${label}" aplicado em ${okCount} de ${items.length} louvor(es)!`);
    },
    applyQuickLyrics: (verses, mode = "replace") => {
      if (!Array.isArray(verses) || !verses.length) return;
      flushPendingHistoryCapture();
      const baseBg = safe(getActiveSlide()).background || { type: "solid", color: "#0b1f34", alpha: 1, customBg: true };
      const makeLyricSlide = (text) => {
        const sourceSlide = createSourceSlide();
        sourceSlide.background = clonePlain(baseBg);
        const slide = createSlide(sourceSlide);
        slide.background = clonePlain(baseBg);
        const el = createTextElement();
        Object.assign(el, {
          text,
          textRole: "lyrics",
          themeRole: "text",
          x: 0.08,
          y: 0.2,
          w: 0.84,
          h: 0.62,
          size: 42,
          bold: true,
          color: "#ffffff",
          align: "center",
          valign: "center",
        });
        slide.elements.push(el);
        return slide;
      };
      const newSlides = verses.map(makeLyricSlide);
      if (mode === "append") {
        state.slides.push(...newSlides);
      } else {
        state.slides = newSlides;
      }
      newSlides.forEach((s) => {
        markThumbnailDirty(s);
        markSlideHistoryDirty(s);
      });
      if (historyState) historyState.structureDirty = true;
      if (state.sourceSong && isCompactSong(state.sourceSong)) {
        state.sourceSong.editedInLevita = true;
      }
      state.activeSlideId = newSlides[0].id;
      state.selectedElementId = newSlides[0].elements[0]?.id || "";
      updateSongDraftStatus(true);
      render();
      commitHistorySnapshot();
    },
    createGuidedSong: async ({ title, verses = [], background }) => {
      if (!window.pywebview?.api?.create_louvor_song) {
        showToast("API de criação de louvor indisponível.", "error");
        return false;
      }
      const collectionId = safe(state.selectedSong).collectionId || "";
      const res = await window.pywebview.api.create_louvor_song(collectionId, title);
      if (!res || res.status !== "ok") {
        showToast(res?.message || "Não foi possível criar o louvor.", "error");
        return false;
      }
      const bg = clonePlain(background || { type: "solid", color: "#0b1f34", alpha: 1, customBg: true });
      const effectiveVerses = verses.length ? verses : ["Digite a letra aqui"];
      const slideSize = { cx: 1280, cy: 720 };
      const slides = effectiveVerses.map((text, idx) => {
        const sourceSlide = createSourceSlide();
        sourceSlide.background = clonePlain(bg);
        const objects = [];
        if (idx === 0) {
          const tEl = createTextElement();
          Object.assign(tEl, {
            text: title,
            textRole: "title",
            themeRole: "bandText",
            x: 0.08,
            y: 0.06,
            w: 0.84,
            h: 0.12,
            size: 30,
            bold: true,
            color: "#ffeea3",
            align: "center",
            valign: "center",
            z: 2,
          });
          objects.push(createSourceObjectFromElement(tEl, slideSize, 2));
        }
        const lEl = createTextElement();
        Object.assign(lEl, {
          text,
          textRole: "lyrics",
          themeRole: "text",
          x: 0.08,
          y: idx === 0 ? 0.22 : 0.18,
          w: 0.84,
          h: idx === 0 ? 0.64 : 0.68,
          size: 42,
          bold: true,
          color: "#ffffff",
          align: "center",
          valign: "center",
          z: 1,
        });
        objects.push(createSourceObjectFromElement(lEl, slideSize, 1));
        sourceSlide.objects = objects;
        sourceSlide.plainText = buildPlainText(sourceSlide);
        return sourceSlide;
      });
      const parsedId = /^songs\/(\d+)_/.exec(String(res.file || ""));
      const savePayload = {
        id: res.id || (parsedId ? parsedId[1] : undefined),
        title,
        code: null,
        bpm: 60,
        slideSize,
        format: "compact-slide",
        editedInLevita: true,
        slides,
      };
      const saveRes = await window.pywebview.api.save_louvor_song(res.collectionId, res.file, savePayload);
      if (!saveRes || saveRes.status !== "ok") {
        showToast(saveRes?.message || "Erro ao salvar o louvor criado.", "error");
        return false;
      }
      songDraftDirty = false;
      savedSongDraft = null;
      await loadLibrary();
      const target = state.library.find(
        (item) => item.collectionId === res.collectionId && item.file === res.file
      );
      if (target) await loadSong(target);
      showToast(`Louvor "${title}" criado com sucesso!`);
      return true;
    },
  };

  window.addEventListener("load", () => {
    if (!window.__levitaEditorInit) ensureInit();
    if (!state.library.length) {
      loadLibrary().then(() => renderLibrary(((safe(rootRef).querySelector("#editor-search") || {}).value || "")));
    }
  });
})();
