(() => {
  const sampleLibrary = [
    {
      collectionId: "demo",
      collectionName: "Demo",
      id: "001",
      title: "Aclame ao Senhor",
      code: "001",
      file: "songs/001_aclame_ao_senhor.json",
      slideCount: 8
    },
    {
      collectionId: "demo",
      collectionName: "Demo",
      id: "002",
      title: "Maranata o Senhor Jesus Vem",
      code: "002",
      file: "songs/002_maranata.json",
      slideCount: 6
    },
    {
      collectionId: "demo",
      collectionName: "Demo",
      id: "003",
      title: "Vem, Senhor, e Reina",
      code: "003",
      file: "songs/003_vem_senhor.json",
      slideCount: 7
    },
    {
      collectionId: "demo",
      collectionName: "Demo",
      id: "004",
      title: "Jesus e o Caminho",
      code: "004",
      file: "songs/004_jesus_caminho.json",
      slideCount: 5
    },
    {
      collectionId: "demo",
      collectionName: "Demo",
      id: "005",
      title: "Salmo 23",
      code: "005",
      file: "songs/005_salmo_23.json",
      slideCount: 4
    }
  ];

  const MAX_SONG_CACHE = 16;
  const SEARCH_RENDER_CHUNK = 25;

  const state = {
    library: [],
    libraryByKey: {},
    filteredLibrary: [],
    queue: [],
    activeQueueIndex: 0,
    activeSlideIndex: 0,
    activeSong: null,
    songCache: new Map(),
    songWarmups: {},
    slideSize: null,
    assetBase: "",
    renderMode: "slide",
    projectionFrozen: false,
    animationOrder: [],
    animationIndex: 0,
    animationFinished: false,
    animationMaxSteps: 0,
    animationUsesController: false,
    animationMap: {},
    animClickMode: "auto",
    searchInLyrics: true,
    lyricsIndexLoaded: false,
    lyricsIndexLoading: false,
    lyricsIndexPromise: null,
    lyricsByKey: {},
    searchToken: 0,
    searchQuery: "",
    searchInProgress: false,
    slideSyncKey: "",
    slideStartedAtMs: 0,
    levitaPlusMediaPlanIndex: 0,
    levitaPlusMediaStartedAtMs: 0,
    levitaPlusMediaSyncKey: "",
    levitaPlusMediaSrc: "",
    levitaPlusStepIndex: 0,
    levitaPlusStepCount: 1,
    levitaPlusCurrentPhrase: "",
    levitaPlusSessionKey: "",
    levitaPlusStepKey: "",
    levitaPlusShowIntroTitle: false,
    levitaPlusIntroConsumedBySession: {},
    currentProjectionPayload: null,
    accessibility: {
      enabled: false,
      bpm: 60,
      maxRate: 1.8
    },
    accessibilityTracks: [],
    activeAccessibilityTrack: null,
    accessibilityWarning: "",
    libraryEmptyReal: false,
    quickSignShown: false
  };

  let rootRef = null;
  let keydownHandler = null;
  let searchHandler = null;
  let searchBtnHandler = null;
  let searchDocKeyHandler = null;
  let searchDocPointerHandler = null;
  let actionHandler = null;
  let searchKeyHandler = null;
  let searchDebounceTimer = null;
  let backendSearchTimer = null;
  let songWarmupTimer = null;
  let lyricsIndexTimer = null;
  let livePreviewHandler = null;
  let slidePointerHandler = null;
  let slideWheelHandler = null;
  let slideListWheelHandler = null;
  let slidePointerTarget = null;
  let resizeHandler = null;
  let previewHostObserver = null;
  let previewResizeRaf = 0;
  let searchResultsScrollHandler = null;
  let searchResultsEl = null;
  let searchRenderedCount = 0;
  let animClickToggleHandler = null;
  let animStepBadgeHandler = null;
  let quickSignBtnHandler = null;
  let queueKeydownHandler = null;
  let louvorModeUnsubscribe = null;
  let louvorModeHandler = null;
  let templateUnsubscribe = null;
  let templateHandler = null;
  let themeLinkHandler = null;
  let freezeUnsubscribe = null;
  let freezeHandler = null;
  let appRef = null;
  let louvorUpdatedHandler = null;
  let louvorLibraryUpdatedHandler = null;
  let accessibilityUnsubscribe = null;
  let accessibilityTracksHandler = null;
  let quickSignTracksHandler = null;
  let pywebviewReadyHandler = null;
  let projectionUpdateTimer = null;
  let louvorReader = null;
  let levitaPlusMediaEngine = null;
  let levitaPlusMediaRefreshFrame = 0;
  let levitaPlusLoadPromise = null;
  let queuedProjectionPayload = null;
  let lastProjectionPushAtMs = 0;
  let lastProjectionPayloadKey = "";
  const projection = window.LevitaProjectionSession;
  const ownsProjection = () => projection.owns("louvores");
  let lastQueueSignature = "";
  let lastActiveQueueRow = null;
  let lastActiveQueueIndex = -1;
  let lastStripSongRef = null;
  let lastStripSlideCount = -1;
  let lastActiveSlideThumbIdx = -1;
  let lastActiveSlideThumbEl = null;
  let slidePreviewLayoutKey = "";
  let cachedThemeMeta = null;
  let cachedThemeMetaAtMs = 0;
  const levitaPlusPhraseCache = new WeakMap();
  const readerRevisionCache = new WeakMap();
  const domCache = new Map();

  const getCachedSong = (key) => {
    if (!key || !state.songCache.has(key)) return null;
    const hit = state.songCache.get(key);
    state.songCache.delete(key);
    state.songCache.set(key, hit);
    return hit;
  };

  const setCachedSong = (key, song) => {
    if (!key || !song) return;
    if (state.songCache.has(key)) state.songCache.delete(key);
    state.songCache.set(key, song);
    const activeKey = state.queue[state.activeQueueIndex]?.key || "";
    let scanned = 0;
    const limit = state.songCache.size;
    while (state.songCache.size > MAX_SONG_CACHE && scanned < limit) {
      scanned += 1;
      const oldestKey = state.songCache.keys().next().value;
      if (!oldestKey) break;
      if (oldestKey === activeKey) {
        const activeVal = state.songCache.get(oldestKey);
        state.songCache.delete(oldestKey);
        state.songCache.set(oldestKey, activeVal);
        continue;
      }
      state.songCache.delete(oldestKey);
    }
  };

  const deleteCachedSong = (key) => {
    if (key) state.songCache.delete(key);
  };

  const clearSongCache = () => {
    state.songCache.clear();
  };

  const ensureLevitaPlusAssets = () => {
    if (window.LevitaPlusSteps && window.LevitaPlusMediaEngine) {
      return Promise.resolve(true);
    }
    const loader = appRef?.ensureLevitaPlus || window.LevitaApp?.ensureLevitaPlus;
    if (typeof loader !== "function") {
      return Promise.resolve(Boolean(window.LevitaPlusSteps));
    }
    if (levitaPlusLoadPromise) return levitaPlusLoadPromise;
    levitaPlusLoadPromise = Promise.resolve(loader.call(appRef || window.LevitaApp))
      .then(() => {
        levitaPlusLoadPromise = null;
        if (rootRef && getEffectiveRenderMode() === "levita+") {
          updateDisplay();
        }
        return Boolean(window.LevitaPlusSteps);
      })
      .catch(() => {
        levitaPlusLoadPromise = null;
        return false;
      });
    return levitaPlusLoadPromise;
  };
  const PROJECTION_UPDATE_INTERVAL_MS = 34;
  const THEME_META_CACHE_MS = 500;
  const LEVITA_PLUS_VIDEO_EXT = /\.(mp4|webm|ogg|mov|m4v)(?:[?#].*)?$/i;
  const LEVITA_PLUS_GIF_EXT = /\.gif(?:[?#].*)?$/i;
  const LEVITA_PLUS_IMAGE_EXT = /\.(gif|png|jpe?g|webp|bmp|avif|svg)(?:[?#].*)?$/i;
  const FALLBACK_LEVITA_PLUS_CATEGORY_RULES = [
    {
      id: "time",
      phrase: ["tempo", "hora", "relogio", "tiempo", "время", "time"],
      media: ["clock", "time", "hora"]
    },
    {
      id: "sea",
      phrase: ["mar", "agua", "ondas", "rio", "море", "вода", "sea"],
      media: ["sea", "coast", "beach", "ocean", "water", "onda", "mar"]
    },
    {
      id: "mountain",
      phrase: ["monte", "montanha", "rocha", "гора", "скала", "mountain"],
      media: ["mountain", "range", "montanha", "rock"]
    },
    {
      id: "sky",
      phrase: ["ceu", "gloria", "nuvem", "sol", "luz", "cielo", "небо", "слава", "sky"],
      media: ["sky", "cloud", "sun", "sunset", "blue", "timelapse", "nuvem", "ceu"]
    }
  ];
  const getLevitaPlusMediaCategoryRules = () =>
    (window.LevitaPlusMediaEngine && window.LevitaPlusMediaEngine.CATEGORY_RULES) ||
    FALLBACK_LEVITA_PLUS_CATEGORY_RULES;

  const padNumber = (value) => String(value).padStart(2, "0");
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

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
    normalizeText(value).replace(/\s+/g, " ").trim();

  const splitTokens = (value) =>
    String(value || "")
      .split(" ")
      .map((token) => token.trim())
      .filter(Boolean);

  const buildTokenList = (value) =>
    splitTokens(
      String(value || "")
        .replace(/[^\p{L}\p{N} ]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
    );

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const hashString = (value) => {
    const text = String(value || "");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash +=
        (hash << 1) +
        (hash << 4) +
        (hash << 7) +
        (hash << 8) +
        (hash << 24);
    }
    return hash >>> 0;
  };

  const isLevitaPlusVideoFile = (src) => LEVITA_PLUS_VIDEO_EXT.test(String(src || ""));
  const isLevitaPlusGifFile = (src) => LEVITA_PLUS_GIF_EXT.test(String(src || ""));
  const isLevitaPlusImageFile = (src) => LEVITA_PLUS_IMAGE_EXT.test(String(src || ""));

  const resolveLevitaPlusMediaType = (src, explicitType = "") => {
    const rawType = normalizeText(explicitType);
    if (rawType === "video" || rawType === "movie") return "video";
    if (rawType === "gif") return "gif";
    if (
      rawType === "image" ||
      rawType === "imagem" ||
      rawType === "img" ||
      rawType === "photo" ||
      rawType === "foto"
    ) {
      return isLevitaPlusGifFile(src) ? "gif" : "image";
    }
    if (isLevitaPlusVideoFile(src)) return "video";
    if (isLevitaPlusGifFile(src)) return "gif";
    if (isLevitaPlusImageFile(src)) return "image";
    return "image";
  };

  const normalizeLevitaPlusMediaEntry = (entry) => {
    if (!entry) return null;
    if (typeof entry === "string") {
      return {
        src: entry,
        type: resolveLevitaPlusMediaType(entry),
        tags: []
      };
    }
    if (typeof entry === "object" && entry.src) {
      return {
        ...entry,
        src: String(entry.src || ""),
        type: resolveLevitaPlusMediaType(entry.src, entry.type),
        tags: Array.isArray(entry.tags) ? entry.tags : []
      };
    }
    return null;
  };

  const buildLevitaPlusMediaPool = (song, slide = null) => {
    const raw = [
      ...(Array.isArray(song?.levitaPlus?.media) ? song.levitaPlus.media : []),
      ...(Array.isArray(song?.media) ? song.media : []),
      ...(Array.isArray(song?.globalMedia) ? song.globalMedia : [])
    ];
    if (!raw.length && slide?.background?.image) {
      raw.push({ src: slide.background.image, type: "image" });
    }

    const seen = new Set();
    return raw
      .map((entry) => normalizeLevitaPlusMediaEntry(entry))
      .filter((entry) => {
        const src = String(entry?.src || "").trim();
        if (!src || seen.has(src)) return false;
        seen.add(src);
        return true;
      })
      .map((entry) => ({
        ...entry,
        src: String(entry.src || "").trim(),
        tags: Array.isArray(entry.tags) ? entry.tags.map((tag) => normalizeText(tag)) : []
      }));
  };

  const inferLevitaPlusMediaCategory = (value) => {
    const words = new Set(normalizeText(value).match(/[\p{L}\p{N}]+/gu) || []);
    const rules = getLevitaPlusMediaCategoryRules();
    let best = { id: "generic", score: 0 };
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      let score = 0;
      for (let j = 0; j < rule.phrase.length; j += 1) {
        if (words.has(normalizeText(rule.phrase[j]))) score += 2;
      }
      if (score > best.score) {
        best = { id: rule.id, score };
      }
    }
    return best.id;
  };

  const scoreLevitaPlusMediaCandidate = (media, category) => {
    const src = String(media?.src || "");
    const words = new Set(normalizeText(src).match(/[\p{L}\p{N}]+/gu) || []);
    const rule = getLevitaPlusMediaCategoryRules().find((item) => item.id === category);
    if (!rule) return 0;
    if (media.tags.includes(category)) return 2;
    return rule.media.some((token) => words.has(normalizeText(token))) ? 1 : 0;
  };

  const buildLevitaPlusPhraseKey = (phrase) => String(phrase || "")
    .normalize("NFC")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .join("\n")
    .toUpperCase();

  const buildLevitaPlusMediaPlan = ({ song, pool, phrase, frameId, recentPrimary = [] }) => {
    if (!pool.length) return null;

    const category = inferLevitaPlusMediaCategory(phrase);
    const seed = `${song?.title || ""}::${song?.code || ""}::${frameId}::${category}::${phrase}`;
    const recent = new Map(recentPrimary.map((src, index) => [src, recentPrimary.length - index]));
    const typeRank = { video: 2, gif: 1, image: 0 };
    const items = pool
      .map((media) => ({
        media,
        relevance: scoreLevitaPlusMediaCandidate(media, category),
        recent: recent.get(media.src) || 0,
        variety: hashString(`${seed}::${media.src}`)
      }))
      .sort((a, b) =>
        b.relevance - a.relevance ||
        typeRank[b.media.type] - typeRank[a.media.type] ||
        a.recent - b.recent ||
        b.variety - a.variety
      )
      .map(({ media }, index) => ({
        ...media,
        planIndex: index,
        role: index === 0 ? "primary" : "backup"
      }));

    return {
      key: `${song?.title || "louvor"}::${frameId}::${category}::${String(items[0]?.src || "")}`,
      category,
      poolSize: pool.length,
      items
    };
  };

  const normalizeLevitaPlusMediaSnapshot = (snapshot) => {
    if (!snapshot || typeof snapshot !== "object") return null;
    const planKey = String(snapshot.planKey || "").trim();
    const syncKey = String(snapshot.syncKey || "").trim();
    const index = Math.max(0, Number(snapshot.index || 0));
    const startedAtMs = Math.max(0, Number(snapshot.startedAtMs || 0));
    const src = String(snapshot?.item?.src || snapshot?.item?.resolvedSrc || "").trim();
    if (!planKey && !syncKey && !src) return null;
    return {
      planKey,
      syncKey: syncKey || `${planKey}::${index}::${startedAtMs}`,
      index,
      startedAtMs,
      src
    };
  };

  const applyLevitaPlusMediaSnapshot = (snapshot, options = {}) => {
    const normalized = normalizeLevitaPlusMediaSnapshot(snapshot);
    if (!normalized) {
      const changed =
        state.levitaPlusMediaPlanIndex !== 0 ||
        state.levitaPlusMediaStartedAtMs !== 0 ||
        state.levitaPlusMediaSyncKey !== "" ||
        state.levitaPlusMediaSrc !== "";
      state.levitaPlusMediaPlanIndex = 0;
      state.levitaPlusMediaStartedAtMs = 0;
      state.levitaPlusMediaSyncKey = "";
      state.levitaPlusMediaSrc = "";
      return changed;
    }
    const changed =
      state.levitaPlusMediaPlanIndex !== normalized.index ||
      state.levitaPlusMediaStartedAtMs !== normalized.startedAtMs ||
      state.levitaPlusMediaSyncKey !== normalized.syncKey ||
      state.levitaPlusMediaSrc !== normalized.src;
    state.levitaPlusMediaPlanIndex = normalized.index;
    state.levitaPlusMediaStartedAtMs = normalized.startedAtMs;
    state.levitaPlusMediaSyncKey = normalized.syncKey;
    state.levitaPlusMediaSrc = normalized.src;
    return changed;
  };

  const refreshLevitaPlusMediaView = () => {
    if (getEffectiveRenderMode() !== "levita+") return;
    if (!state.activeSong) return;
    const slides = Array.isArray(state.activeSong.slides) ? state.activeSong.slides : [];
    const currentSlide = slides[state.activeSlideIndex] || null;
    if (!currentSlide) return;

    const slidePreview = getElement("#slide-preview");
    const queueKey = state.queue[state.activeQueueIndex]?.key || "";
    const effectiveMode = getEffectiveRenderMode();
    const currentPointer = buildReaderPointer(
      state.activeSlideIndex,
      Number(state.levitaPlusStepIndex || 0)
    );
    const currentFrame = getReaderFrameForSelection(
      state.activeSong,
      currentPointer.slideIndex,
      currentPointer.stepIndex,
      effectiveMode,
      true
    );
    const previewViewport = slidePreview ? measureViewport(slidePreview) : { width: 0, height: 0 };
    const mediaSyncCacheKey = String(state.levitaPlusMediaSyncKey || "media-sync:none");
    const previewPayload =
      currentFrame && slidePreview
        ? ensureLouvorReader()?.getPayload({
            key: queueKey,
            song: state.activeSong,
            revision: buildReaderRevision(state.activeSong, effectiveMode),
            context: {
              mode: effectiveMode,
              cacheKey: `${effectiveMode}::preview::${previewViewport.width}x${previewViewport.height}::${state.slideSyncKey || ""}::${mediaSyncCacheKey}`
            },
            target: "preview",
            viewport: previewViewport,
            pointer: currentPointer,
            immediate: true
          })
        : null;

    if (slidePreview) {
      const payloadForPreview =
        previewPayload ||
        buildProjectionPayload(currentSlide, null, {
          mode: effectiveMode,
          levitaPlusStep: currentFrame?.levitaPlusStep || getCurrentLevitaPlusStep(currentSlide),
          mediaPlan: currentFrame?.mediaPlan || null
        });
      if (payloadForPreview) {
        state.currentProjectionPayload = payloadForPreview;
        renderLevitaPlusSlide(currentSlide, payloadForPreview);
      }
    }
    sendProjectionUpdate();
  };

  const scheduleLevitaPlusMediaRefresh = () => {
    if (levitaPlusMediaRefreshFrame) {
      cancelAnimationFrame(levitaPlusMediaRefreshFrame);
    }
    levitaPlusMediaRefreshFrame = requestAnimationFrame(() => {
      levitaPlusMediaRefreshFrame = 0;
      refreshLevitaPlusMediaView();
    });
  };

  const ensureLevitaPlusMediaEngine = () => {
    if (levitaPlusMediaEngine) return levitaPlusMediaEngine;
    const factory = window.LevitaPlusMediaEngine;
    if (!factory || typeof factory.create !== "function") return null;
    levitaPlusMediaEngine = factory.create({
      onChange: (snapshot) => {
        const changed = applyLevitaPlusMediaSnapshot(snapshot);
        if (!changed) return;
        scheduleLevitaPlusMediaRefresh();
      },
      preloadAhead: 2,
      maxCache: 5
    });
    return levitaPlusMediaEngine;
  };

  const stopLevitaPlusMediaEngine = () => {
    if (levitaPlusMediaEngine && typeof levitaPlusMediaEngine.stop === "function") {
      levitaPlusMediaEngine.stop();
    }
    applyLevitaPlusMediaSnapshot(null);
  };

  const syncLevitaPlusMediaEngineWithFrame = (frame) => {
    const mode = getEffectiveRenderMode();
    if (mode !== "levita+") {
      stopLevitaPlusMediaEngine();
      return;
    }
    const engine = ensureLevitaPlusMediaEngine();
    const plan = frame?.mediaPlan || null;
    if (!engine || !plan || !Array.isArray(plan.items) || !plan.items.length) {
      stopLevitaPlusMediaEngine();
      return;
    }
    const snapshot = engine.setPlan({
      plan,
      planKey: String(plan.key || ""),
      songKey: String(state.queue[state.activeQueueIndex]?.key || state.activeSong?.title || ""),
      slideKey: String(plan.key || frame.id),
      assetBase: String(state.assetBase || ""),
      avoidCurrent: true
    });
    applyLevitaPlusMediaSnapshot(snapshot);
  };

  const readStoredJson = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch (error) {
      return fallback;
    }
  };

  const writeStoredJson = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      // ignore
    }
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
      localStorage.setItem(key, String(value || ""));
    } catch (error) {
      // ignore
    }
  };

  const readStoredBoolean = (key) => {
    try {
      const value = localStorage.getItem(key);
      return value === "1" || value === "true";
    } catch (error) {
      return false;
    }
  };


  const normalizeAccessibilityState = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const bpmRaw = Number(source.bpm ?? 60);
    const maxRateRaw = Number(source.maxRate ?? 1.8);
    return {
      enabled: Boolean(source.enabled),
      mode: ["hybrid", "track", "camera", "pack"].includes(String(source.mode || "hybrid").toLowerCase())
        ? String(source.mode || "hybrid").toLowerCase()
        : "hybrid",
      position: ["bottom-right", "bottom-left", "top-right", "top-left"].includes(String(source.position || "bottom-right").toLowerCase())
        ? String(source.position || "bottom-right").toLowerCase()
        : "bottom-right",
      size: ["small", "medium", "large"].includes(String(source.size || "medium").toLowerCase())
        ? String(source.size || "medium").toLowerCase()
        : "medium",
      shape: ["rounded", "circle"].includes(String(source.shape || "rounded").toLowerCase())
        ? String(source.shape || "rounded").toLowerCase()
        : "rounded",
      cameraDeviceId: String(source.cameraDeviceId || ""),
      cameraMirror: source.cameraMirror !== false,
      bpm: Number.isFinite(bpmRaw) ? Math.max(30, Math.min(240, Math.round(bpmRaw))) : 60,
      maxRate: Number.isFinite(maxRateRaw)
        ? Math.max(1, Math.min(4, Math.round(maxRateRaw * 100) / 100))
        : 1.8,
      signPackId: String(source.signPackId || "bzs").trim() || "bzs",
      showGlossCaption: source.showGlossCaption !== false
    };
  };

  const slugify = (value) =>
    normalizeText(value)
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "");

  const getSongBpm = (song) => {
    const candidates = [
      song?.bpm,
      song?.tempo,
      song?.rhythm?.bpm,
      song?.meta?.bpm,
      song?.settings?.bpm
    ];
    for (const candidate of candidates) {
      const value = Number(candidate);
      if (Number.isFinite(value) && value >= 30 && value <= 240) {
        return Math.round(value);
      }
    }
    return state.accessibility.bpm || 60;
  };

  const updateAccessibilityWarning = () => {
    const warningEl = getElement("#louvor-accessibility-warning");
    if (!warningEl) return;
    const message = String(state.accessibilityWarning || "");
    if (!message) {
      warningEl.classList.add("hidden");
      warningEl.textContent = "";
      return;
    }
    warningEl.classList.remove("hidden");
    warningEl.textContent = message;
  };

  const scoreTrackMatch = (track, songSlug, songTitle, slideCount) => {
    if (!track) return -1;
    const trackSlug = slugify(track.slug || track.id || track.title || "");
    const trackTitle = normalizeQuery(track.title || "");
    let score = 0;
    if (trackSlug && songSlug && trackSlug === songSlug) score += 1200;
    else if (trackSlug && songSlug && (trackSlug.includes(songSlug) || songSlug.includes(trackSlug))) score += 900;
    if (trackTitle && songTitle && trackTitle === songTitle) score += 900;
    else if (trackTitle && songTitle && (trackTitle.includes(songTitle) || songTitle.includes(trackTitle))) score += 700;
    const gifCount = Number(track.gifCount || (Array.isArray(track.gifs) ? track.gifs.length : 0) || 0);
    if (slideCount > 0 && gifCount > 0) {
      if (gifCount === slideCount) score += 500;
      else score += Math.max(0, 260 - Math.abs(gifCount - slideCount) * 30);
    }
    return score;
  };

  const isExactTrackTitleMatch = (track, songSlug, songTitle) => {
    if (!track) return false;
    const trackSlug = slugify(track.slug || track.id || track.title || "");
    const trackTitle = normalizeQuery(track.title || "");
    if (trackSlug && songSlug && trackSlug === songSlug) return true;
    if (trackTitle && songTitle && trackTitle === songTitle) return true;
    return false;
  };

  const findExplicitAccessibilityTrack = (song, tracks) => {
    if (!song || !Array.isArray(tracks) || !tracks.length) return null;
    const accessibilityMeta =
      song?.accessibility && typeof song.accessibility === "object"
        ? song.accessibility
        : {};
    if (accessibilityMeta.disabled) return null;
    const preferredId = slugify(
      accessibilityMeta.trackId || accessibilityMeta.id || accessibilityMeta.slug || ""
    );
    const preferredTitle = normalizeQuery(
      accessibilityMeta.trackTitle || accessibilityMeta.title || ""
    );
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

  const resolveAccessibilityTrackForSong = () => {
    state.activeAccessibilityTrack = null;
    state.accessibilityWarning = "";
    if (!state.accessibility.enabled) {
      updateAccessibilityWarning();
      return null;
    }
    if (!state.activeSong || !Array.isArray(state.accessibilityTracks) || !state.accessibilityTracks.length) {
      updateAccessibilityWarning();
      return null;
    }
    const title = String(state.activeSong.title || "").trim();
    const songSlug = slugify(title);
    const normalizedTitle = normalizeQuery(title);
    const slideCount = Array.isArray(state.activeSong.slides)
      ? state.activeSong.slides.length
      : Number(state.activeSong.slideCount || 0);
    const accessibilityMeta =
      state.activeSong?.accessibility && typeof state.activeSong.accessibility === "object"
        ? state.activeSong.accessibility
        : {};
    if (accessibilityMeta.disabled) {
      updateAccessibilityWarning();
      return null;
    }
    const explicitTrack = findExplicitAccessibilityTrack(state.activeSong, state.accessibilityTracks);
    if (explicitTrack) {
      state.activeAccessibilityTrack = explicitTrack;
      state.accessibilityWarning = "";
      updateAccessibilityWarning();
      return explicitTrack;
    }
    const tracks = state.accessibilityTracks;
    let bestOverall = null;
    let bestOverallScore = -Infinity;
    let bestExact = null;
    let bestExactDiff = Infinity;
    let bestExactScore = -Infinity;
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      const score = scoreTrackMatch(track, songSlug, normalizedTitle, slideCount);
      if (score > bestOverallScore) {
        bestOverallScore = score;
        bestOverall = track;
      }
      if (isExactTrackTitleMatch(track, songSlug, normalizedTitle)) {
        const count = Number(
          track.mediaCount ||
            track.gifCount ||
            (Array.isArray(track.media) ? track.media.length : 0) ||
            (Array.isArray(track.gifs) ? track.gifs.length : 0) ||
            0
        );
        const diff = slideCount > 0 ? Math.abs(count - slideCount) : 0;
        if (diff < bestExactDiff || (diff === bestExactDiff && score > bestExactScore)) {
          bestExactDiff = diff;
          bestExactScore = score;
          bestExact = track;
        }
      }
    }
    const chosen = bestExact || bestOverall;
    if (!chosen) {
      state.accessibilityWarning = "Acessibilidade: nenhuma mídia encontrada";
      updateAccessibilityWarning();
      return null;
    }
    state.activeAccessibilityTrack = chosen;
    const gifCount = Number(
      chosen.mediaCount ||
        chosen.gifCount ||
        (Array.isArray(chosen.media) ? chosen.media.length : 0) ||
        (Array.isArray(chosen.gifs) ? chosen.gifs.length : 0) ||
        0
    );
    const exactMatch = isExactTrackTitleMatch(chosen, songSlug, normalizedTitle);
    if (slideCount > 0 && gifCount > 0 && gifCount !== slideCount) {
      state.accessibilityWarning = `Acessibilidade: ${gifCount} mídia(s) para ${slideCount} slide(s)`;
    } else if (!exactMatch) {
      state.accessibilityWarning = `Acessibilidade: faixa aproximada (${chosen.title || chosen.id || "sem título"})`;
    } else {
      state.accessibilityWarning = "";
    }
    updateAccessibilityWarning();
    return chosen;
  };

  const hasTrackMedia = (track) =>
    Boolean(
      track &&
      ((Array.isArray(track.media) && track.media.length > 0) ||
        (Array.isArray(track.gifs) && track.gifs.length > 0))
    );

  const loadAccessibilityTracks = async () => {
    const app = appRef || window.LevitaApp;
    if (!app || typeof app.listAccessibilityTracks !== "function") {
      state.accessibilityTracks = [];
      resolveAccessibilityTrackForSong();
      return;
    }
    try {
      const tracks = await app.listAccessibilityTracks();
      state.accessibilityTracks = Array.isArray(tracks)
        ? tracks.filter(hasTrackMedia)
        : [];
    } catch (error) {
      state.accessibilityTracks = [];
    }
    resolveAccessibilityTrackForSong();
  };

  const CACHED_DOM_SELECTORS = new Set([
    "#louvor-search",
    "#louvor-search-btn",
    "#louvor-search-results",
    "#louvor-title",
    "#louvor-count",
    "#slide-preview",
    "#louvor-preview-frame",
    "#next-preview",
    "#louvor-queue",
    "#queue-clear",
    "#louvor-slide-list",
    "#btn-project",
    "#louvor-edit-current-btn",
    "#louvor-quick-sign-toggle",
    "#louvor-anim-step-badge",
    "#louvor-anim-step-label",
    "#louvor-accessibility-warning",
    "#projection-container",
    "#live-badge",
    "[data-action='toggle-freeze']"
  ]);

  const getElement = (selector) => {
    if (!rootRef) return null;
    if (CACHED_DOM_SELECTORS.has(selector)) {
      const cached = domCache.get(selector);
      if (cached && cached.isConnected) return cached;
      const found = rootRef.querySelector(selector);
      if (found) domCache.set(selector, found);
      else domCache.delete(selector);
      return found;
    }
    return rootRef.querySelector(selector);
  };

  const buildSongKey = (song) => `${song.collectionId}::${song.file}`;

  /**
   * Extrai aliases numéricos do ID, código ou nome do arquivo do louvor (ex.: "0001", "001", "1")
   * para permitir busca instantânea por número da coletânea.
   */
  const extractSongNumberAliases = (song) => {
    const aliases = new Set();
    const candidates = [song?.id, song?.code, song?.file];
    candidates.forEach((raw) => {
      const str = String(raw || "").trim();
      if (!str || str.toUpperCase() === "N/D") return;
      const match = str.match(/(?:^|\/)(\d{1,5})(?:_|\.|$)/) || str.match(/^(\d{1,5})$/);
      if (match && match[1]) {
        const digits = match[1];
        const stripped = digits.replace(/^0+/, "") || "0";
        aliases.add(digits);
        aliases.add(stripped);
        aliases.add(stripped.padStart(3, "0"));
        aliases.add(stripped.padStart(4, "0"));
      }
    });
    return Array.from(aliases);
  };

  const resolveDisplayCode = (song) => {
    const rawCode = song?.code ? String(song.code).trim() : "";
    if (rawCode && rawCode.toUpperCase() !== "N/D") return rawCode;
    const rawId = song?.id ? String(song.id).trim() : "";
    if (rawId && /^\d+$/.test(rawId)) return rawId;
    const fileMatch = String(song?.file || "").match(/(?:^|\/)(\d{3,4})_/);
    if (fileMatch) return fileMatch[1];
    return rawCode !== "N/D" ? rawCode : "";
  };

  const buildLibrary = (songs) => {
    // Compute tokenized entries lazily on search to avoid ~4k Set allocations at boot.
    state.library = songs.map((song) => {
      const collectionName = song.collectionName || "";
      const code = resolveDisplayCode(song);
      const title = song.title ? String(song.title) : "";
      const numberAliases = extractSongNumberAliases(song);
      const aliasText = numberAliases.join(" ");
      return {
        ...song,
        collectionName,
        code,
        title,
        numberAliases,
        search: normalizeText(
          `${title} ${code} ${aliasText} ${collectionName} ${song.collectionId || ""}`
        ),
        titleEntry: null,
        collectionEntry: null,
        codeEntry: null
      };
    });
    const byKey = Object.create(null);
    for (let i = 0; i < state.library.length; i += 1) {
      const item = state.library[i];
      byKey[buildSongKey(item)] = item;
    }
    state.libraryByKey = byKey;
    renderLibraryList();
    const currentQuery = getElement("#louvor-search")?.value || "";
    if (currentQuery.trim()) {
      renderSearchResults(currentQuery);
    }
  };

  const buildLyricsEntry = (text) => {
    const normalized = normalizeQuery(text);
    if (!normalized) return null;
    const compact = normalized.replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
    const tokens = buildTokenList(compact);
    const words = tokens.filter((token) => token.length >= 3);
    const unique = Array.from(new Set(words));
    return {
      text: normalized,
      compact,
      tokens,
      words: unique,
      wordSet: new Set(unique)
    };
  };

  // A busca em letras completas agora é delegada ao backend (`search_louvor_library`),
  // eliminando a transferência IPC de ~905 KB e a tokenização síncrona de 1.327 letras no foco.
  const loadLyricsIndex = async () => {
    state.lyricsIndexLoaded = false;
  };

  const hammingDistance = (a, b, maxDistance = 2) => {
    if (a === b) return 0;
    if (a.length !== b.length) return maxDistance + 1;
    let dist = 0;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        dist += 1;
        if (dist > maxDistance) return dist;
      }
    }
    return dist;
  };

  const scoreFuzzyToken = (token, entry) => {
    if (!entry) return 0;
    if (entry.wordSet.has(token)) return 1;
    if (token.length < 3) return 0;
    let best = 0;
    for (const word of entry.words) {
      if (word.length === token.length) {
        const distance = hammingDistance(token, word, 2);
        if (distance > 2) continue;
        const score = 1 - distance / Math.max(token.length, word.length);
        if (score > best) best = score;
        if (best >= 0.9) break;
        continue;
      }
      if (Math.abs(word.length - token.length) <= 2) {
        const score = diceCoefficient(token, word);
        if (score > best && score >= 0.78) {
          best = score;
        }
      }
    }
    return best;
  };

  const buildBigrams = (value) => {
    const str = String(value || "");
    if (str.length < 2) return [];
    const grams = [];
    for (let i = 0; i < str.length - 1; i += 1) {
      grams.push(str.slice(i, i + 2));
    }
    return grams;
  };

  const diceCoefficient = (a, b) => {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const aBigrams = buildBigrams(a);
    const bBigrams = buildBigrams(b);
    if (!aBigrams.length || !bBigrams.length) return 0;
    const bCounts = new Map();
    bBigrams.forEach((gram) => {
      bCounts.set(gram, (bCounts.get(gram) || 0) + 1);
    });
    let matches = 0;
    aBigrams.forEach((gram) => {
      const count = bCounts.get(gram) || 0;
      if (count > 0) {
        matches += 1;
        bCounts.set(gram, count - 1);
      }
    });
    return (2 * matches) / (aBigrams.length + bBigrams.length);
  };

  const scorePhraseMatch = (query, entry) => {
    if (!entry) return 0;
    const text = entry.compact || entry.text || "";
    const normalized = normalizeQuery(query).replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
    if (!normalized || !text) return 0;
    if (text.includes(normalized)) return 1;
    if (normalized.length < 4) return 0;
    const windowSize = Math.min(Math.max(normalized.length, 24), 180);
    const step = Math.max(1, Math.floor(windowSize / 6));
    let best = 0;
    for (let i = 0; i < text.length; i += step) {
      const slice = text.slice(i, i + windowSize);
      if (slice.length < 4) break;
      const score = diceCoefficient(normalized, slice);
      if (score > best) best = score;
      if (best >= 0.94) break;
    }
    return best;
  };

  const minHammingMatch = (tokens, entry) => {
    if (!tokens.length) return null;
    if (!entry || !Array.isArray(entry.words)) return null;
    let best = null;
    tokens.forEach((token) => {
      const maxDistance = token.length <= 4 ? 1 : 2;
      entry.words.forEach((word) => {
        if (word.length !== token.length) return;
        const distance = hammingDistance(token, word, maxDistance);
        if (distance > maxDistance) return;
        if (best === null || distance < best) best = distance;
      });
    });
    return best;
  };

  const containsTokenSequence = (haystack, needle) => {
    return indexOfTokenSequence(haystack, needle) >= 0;
  };

  const indexOfTokenSequence = (haystack, needle) => {
    if (!Array.isArray(haystack) || !Array.isArray(needle) || !needle.length) return -1;
    if (needle.length === 1) return haystack.indexOf(needle[0]);
    if (haystack.length < needle.length) return -1;
    for (let i = 0; i <= haystack.length - needle.length; i += 1) {
      let matches = true;
      for (let j = 0; j < needle.length; j += 1) {
        if (haystack[i + j] !== needle[j]) {
          matches = false;
          break;
        }
      }
      if (matches) return i;
    }
    return -1;
  };

  const scoreSongMatch = (song, query, tokens) => {
    const entry = state.lyricsByKey[buildSongKey(song)];
    if (!song.titleEntry) song.titleEntry = buildLyricsEntry(song.title || "");
    if (!song.collectionEntry) song.collectionEntry = buildLyricsEntry(song.collectionName || "");
    if (!song.codeEntry) {
      const aliasText = Array.isArray(song.numberAliases) ? song.numberAliases.join(" ") : "";
      song.codeEntry = buildLyricsEntry(`${song.code || ""} ${aliasText}`);
    }
    const titleEntry = song.titleEntry;
    const collectionEntry = song.collectionEntry;
    const codeEntry = song.codeEntry;
    const matchTokens = tokens.filter((token) => token.length >= 3);
    const titleText = titleEntry?.text || normalizeQuery(song.title || "");
    const lyricsText = entry?.text || "";
    const codeText = normalizeQuery(song.code || "");
    const collectionText = normalizeQuery(song.collectionName || "");
    const positionBonus = (text) => {
      if (!text || !query) return 0;
      const idx = text.indexOf(query);
      if (idx < 0) return 0;
      return Math.max(0, 240 - idx);
    };
    const numericTokens = tokens.filter((token) => /^\d+$/.test(token));

    if (codeText) {
      const aliases = Array.isArray(song.numberAliases) ? song.numberAliases : [];
      if (codeText === query || aliases.includes(query)) return 14500 + positionBonus(codeText);
      if (numericTokens.length && aliases.includes(numericTokens[0])) {
        return 14200 + positionBonus(codeText);
      }
      if (codeText.includes(query)) return 13500 + positionBonus(codeText);
      if (numericTokens.length && codeText.includes(numericTokens[0])) {
        return 13300 + positionBonus(codeText);
      }
    }

    if (collectionText) {
      if (collectionText === query) return 10800 + positionBonus(collectionText);
      if (collectionText.includes(query)) return 10400 + positionBonus(collectionText);
    }

    if (tokens.length > 1) {
      if (titleEntry?.tokens) {
        const seqIndex = indexOfTokenSequence(titleEntry.tokens, tokens);
        if (seqIndex >= 0) {
          return 13000 + tokens.length * 10 + Math.max(0, 60 - seqIndex);
        }
      }
      if (entry?.tokens) {
        const seqIndex = indexOfTokenSequence(entry.tokens, tokens);
        if (seqIndex >= 0) {
          return 12500 + tokens.length * 10 + Math.max(0, 60 - seqIndex);
        }
      }
      if (collectionEntry?.tokens) {
        const seqIndex = indexOfTokenSequence(collectionEntry.tokens, tokens);
        if (seqIndex >= 0) {
          return 11800 + tokens.length * 10 + Math.max(0, 60 - seqIndex);
        }
      }
    }
    if (titleText && titleText.includes(query)) {
      return 12000 + query.length + positionBonus(titleText);
    }
    if (lyricsText && lyricsText.includes(query)) {
      return 11500 + query.length + positionBonus(lyricsText);
    }
    if (collectionText && collectionText.includes(query)) {
      return 10800 + query.length + positionBonus(collectionText);
    }
    const exactTitle = titleEntry?.wordSet
      ? matchTokens.filter((token) => titleEntry.wordSet.has(token)).length
      : 0;
    if (exactTitle) {
      return 11000 + exactTitle;
    }

    const exactLyrics = entry?.wordSet ? matchTokens.filter((token) => entry.wordSet.has(token)).length : 0;
    if (exactLyrics) {
      return 10000 + exactLyrics;
    }

    const minTitleDistance = minHammingMatch(matchTokens, titleEntry);
    const minLyricsDistance = minHammingMatch(matchTokens, entry);
    const minCollectionDistance = minHammingMatch(matchTokens, collectionEntry);
    const minCodeDistance = minHammingMatch(tokens, codeEntry);
    const minDistance =
      minTitleDistance === null
        ? minLyricsDistance
        : minLyricsDistance === null
          ? minTitleDistance
          : Math.min(minTitleDistance, minLyricsDistance);
    const minDistanceWithCollection =
      minDistance === null
        ? minCollectionDistance
        : minCollectionDistance === null
          ? minDistance
          : Math.min(minDistance, minCollectionDistance);
    const minDistanceAll =
      minDistanceWithCollection === null
        ? minCodeDistance
        : minCodeDistance === null
          ? minDistanceWithCollection
          : Math.min(minDistanceWithCollection, minCodeDistance);
    if (minDistanceAll !== null) {
      return 9000 - minDistanceAll;
    }

    const phraseScore = scorePhraseMatch(query, entry);
    if (phraseScore >= 0.75) {
      return 7000 + Math.round(phraseScore * 100);
    }
    return 0;
  };

  const loadLibrary = async () => {
    if (window.pywebview && window.pywebview.api && window.pywebview.api.list_louvor_library) {
      try {
        const allSongs = await window.pywebview.api.list_louvor_library();
        if (Array.isArray(allSongs)) {
          state.libraryEmptyReal = allSongs.length === 0;
          buildLibrary(allSongs);
          return;
        }
      } catch (error) {
        state.libraryEmptyReal = false;
      }
    }

    state.libraryEmptyReal = false;
    buildLibrary(sampleLibrary);
  };

  const cacheSongPayload = (key, item, song) => {
    if (!key || !song || !Array.isArray(song.slides)) return null;
    const keyParts = String(key).split("::");
    const merged = {
      ...song,
      collectionId: song.collectionId || item?.collectionId || keyParts[0] || "",
      file: song.file || item?.file || keyParts.slice(1).join("::") || "",
      title: song.title || item?.title || "Louvor",
      slideCount: song.slides.length
    };
    merged.slideSize = resolveSlideSize(merged.slides, merged.slideSize || item?.slideSize || null);
    setCachedSong(key, merged);
    const effectiveMode = getEffectiveRenderMode(merged);
    primeReaderSong(key, merged, effectiveMode, 2);
    return merged;
  };

  const prewarmSongKey = async (key) => {
    if (!key || getCachedSong(key) || state.songWarmups[key]) return;
    const item = state.libraryByKey[key];
    if (!item) return;
    if (!window.pywebview?.api?.load_louvor_song) return;
    state.songWarmups[key] = true;
    try {
      const song = await window.pywebview.api.load_louvor_song(item.collectionId, item.file);
      if (song && Array.isArray(song.slides)) {
        const merged = cacheSongPayload(key, item, song);
        if (merged && getEffectiveRenderMode(merged) === "slide") {
          preloadSongImages(merged, 0, 2, true);
        }
      }
    } catch (error) {
      // ignore
    } finally {
      delete state.songWarmups[key];
    }
  };

  /**
   * Pré-aquece apenas os 2 principais resultados com debounce de 250ms para não competir com a digitação.
   */
  const scheduleSongWarmup = (keys) => {
    if (songWarmupTimer) {
      clearTimeout(songWarmupTimer);
    }
    const uniqueKeys = Array.from(
      new Set((keys || []).filter((key) => key && !getCachedSong(key) && !state.songWarmups[key]))
    ).slice(0, 2);
    if (!uniqueKeys.length) return;
    songWarmupTimer = setTimeout(() => {
      songWarmupTimer = null;
      uniqueKeys.forEach((key) => {
        prewarmSongKey(key);
      });
    }, 250);
  };

  const runSearchBackend = async (query, token) => {
    if (
      !window.pywebview ||
      !window.pywebview.api ||
      typeof window.pywebview.api.search_louvor_library !== "function"
    ) {
      return false;
    }
    try {
      const payload = await window.pywebview.api.search_louvor_library(query, 80);
      if (token !== state.searchToken) return true;
      const mapped = [];
      const seenKeys = new Set();
      (payload || []).forEach((song) => {
        const key = `${song?.collectionId || ""}::${song?.file || ""}`;
        if (!key || seenKeys.has(key)) return;
        const local = state.libraryByKey[key];
        if (local) {
          seenKeys.add(key);
          mapped.push(local);
        } else if (song?.collectionId && song?.file) {
          const code = resolveDisplayCode(song);
          const numberAliases = extractSongNumberAliases(song);
          const aliasText = numberAliases.join(" ");
          const enriched = {
            ...song,
            code,
            numberAliases,
            collectionId: song.collectionId,
            collectionName: song.collectionName || song.collectionId,
            search: normalizeText(
              `${song.title || ""} ${code} ${aliasText} ${song.collectionName || ""} ${song.collectionId || ""}`
            ),
            titleEntry: buildLyricsEntry(song.title || ""),
            collectionEntry: buildLyricsEntry(song.collectionName || ""),
            codeEntry: buildLyricsEntry(`${code} ${aliasText}`)
          };
          state.libraryByKey[key] = enriched;
          seenKeys.add(key);
          mapped.push(enriched);
        }
      });
      // Preserva resultados locais válidos (ex.: correspondência por número/código) se o backend retornar vazio
      if (mapped.length > 0) {
        state.filteredLibrary.forEach((localSong) => {
          const localKey = buildSongKey(localSong);
          if (!seenKeys.has(localKey) && mapped.length < 80) {
            seenKeys.add(localKey);
            mapped.push(localSong);
          }
        });
        state.filteredLibrary = mapped;
      }
      state.searchInProgress = false;
      renderSearchResultsList(query, false);
      return true;
    } catch (error) {
      if (token === state.searchToken) {
        state.searchInProgress = false;
        renderSearchResultsList(query, false);
      }
      return false;
    }
  };

  const getRenderer = () => window.LevitaProjectionRenderer;
  const getMonitor = () => window.LevitaProjectionMonitor;

  const renderThroughMonitor = (container, payload, options = {}) => {
    if (!container) return null;
    const previewPayload =
      payload && typeof payload === "object"
        ? {
            ...payload,
            lightweightPreview: true,
            reader: {
              ...(payload.reader && typeof payload.reader === "object" ? payload.reader : {}),
              lightweightPreview: true
            }
          }
        : payload;
    const monitor = getMonitor();
    if (monitor && typeof monitor.render === "function") {
      return monitor.render({
        container,
        payload: previewPayload,
        preview: true,
        lightweightPreview: true,
        disableAccessibilityOverlay: Boolean(options.disableAccessibilityOverlay),
        target: String(options.target || "louvores-preview")
      });
    }
    const renderer = getRenderer();
    if (!renderer || typeof renderer.renderProjection !== "function") {
      container.innerHTML = "";
      return null;
    }
    return renderer.renderProjection(previewPayload, {
      container,
      preview: true,
      lightweightPreview: true,
      disableAccessibilityOverlay: Boolean(options.disableAccessibilityOverlay)
    });
  };

  const formatSlideText = (text) => {
    const renderer = getRenderer();
    if (renderer?.helpers?.formatSlideText) {
      return renderer.helpers.formatSlideText(text);
    }
    if (!text) return "";
    return escapeHtml(text).replace(/\n+/g, "<br />");
  };

  const getSlideSize = () => {
    if (state.activeSong?.slideSize?.cx && state.activeSong?.slideSize?.cy) {
      return state.activeSong.slideSize;
    }
    return state.slideSize;
  };

  const inferSlideSizeFromSlide = (slide) => {
    const objects = Array.isArray(slide?.objects) ? slide.objects : [];
    let maxX = 0;
    let maxY = 0;
    objects.forEach((obj) => {
      const bounds = obj?.bounds || {};
      const right = (bounds.x || 0) + (bounds.cx || 0);
      const bottom = (bounds.y || 0) + (bounds.cy || 0);
      if (right > maxX) maxX = right;
      if (bottom > maxY) maxY = bottom;
    });
    if (!maxX || !maxY) return null;
    return { cx: maxX, cy: maxY, unit: slide?.slideSize?.unit };
  };

  const resolveSlideSize = (slides, fallback) => {
    if (fallback?.cx && fallback?.cy) return fallback;
    let maxCx = 0;
    let maxCy = 0;
    let unit = "";
    (slides || []).forEach((slide) => {
      const candidate = slide?.slideSize || inferSlideSizeFromSlide(slide);
      if (!candidate?.cx || !candidate?.cy) return;
      if (candidate.cx > maxCx) maxCx = candidate.cx;
      if (candidate.cy > maxCy) maxCy = candidate.cy;
      if (!unit && candidate.unit) unit = candidate.unit;
    });
    if (!maxCx || !maxCy) return null;
    return { cx: maxCx, cy: maxCy, unit };
  };

  /**
   * Mantém a proporção canônica do palco (16:9 por padrão ou `slideSize` no modo `slide`)
   * para todos os modos (`slide`, `levita` e `levita+`).
   */
  const syncSlidePreviewSize = () => {
    const slidePreview = getElement("#slide-preview");
    if (!slidePreview) return;
    const effectiveMode = getEffectiveRenderMode();
    const rawSize = effectiveMode === "slide" ? getSlideSize() : { cx: 1280, cy: 720 };
    const size =
      rawSize?.cx > 0 && rawSize?.cy > 0 && rawSize?.unit !== "text"
        ? rawSize
        : { cx: 1280, cy: 720 };
    const host = slidePreview.parentElement;
    if (!host) {
      if (slidePreviewLayoutKey !== "fill") {
        slidePreview.style.width = "100%";
        slidePreview.style.height = "100%";
        slidePreviewLayoutKey = "fill";
      }
      return;
    }
    const rect = host.getBoundingClientRect();
    const hostStyle = window.getComputedStyle(host);
    const padX =
      (parseFloat(hostStyle.paddingLeft) || 0) +
      (parseFloat(hostStyle.paddingRight) || 0);
    const padY =
      (parseFloat(hostStyle.paddingTop) || 0) +
      (parseFloat(hostStyle.paddingBottom) || 0);
    const availableWidth = Math.max(1, rect.width - padX);
    const availableHeight = Math.max(1, rect.height - padY);
    const sizeKey = [
      effectiveMode,
      Math.round(availableWidth),
      Math.round(availableHeight),
      Math.round(size.cx),
      Math.round(size.cy)
    ].join(":");
    if (sizeKey === slidePreviewLayoutKey) {
      return;
    }
    slidePreviewLayoutKey = sizeKey;
    const slideRatio = size.cx / size.cy;
    const hostRatio = availableWidth / availableHeight;
    let width = availableWidth;
    let height = availableHeight;
    if (slideRatio > hostRatio) {
      height = availableWidth / slideRatio;
    } else {
      width = availableHeight * slideRatio;
    }
    slidePreview.style.width = `${width}px`;
    slidePreview.style.height = `${height}px`;
    // O celular usa a proporção do slide para a caixa do palco (touch.css).
    host.style.setProperty("--levita-slide-ratio", `${Math.round(size.cx)} / ${Math.round(size.cy)}`);
  };

  const normalizeLouvorMode = (value) => {
    if (value === "levita") return "levita";
    if (value === "levita+") return "levita+";
    return "slide";
  };

  const hasLevitaTag = (song) => {
    if (!song) return false;
    if (song.forceLevita) return true;
    const tags = Array.isArray(song.tags) ? song.tags : [];
    return tags.some((tag) => String(tag || "").toUpperCase() === "LEVITA");
  };

  const getEffectiveRenderMode = (song = state.activeSong) => {
    if (state.renderMode === "levita+") return "levita+";
    if (hasLevitaTag(song)) return "levita";
    return state.renderMode || "slide";
  };

  const getStoredLouvorMode = () => {
    try {
      return localStorage.getItem("levitaLouvorRenderMode") || "slide";
    } catch (error) {
      return "slide";
    }
  };


  const getLevitaSlideData = (slide) => {
    const renderer = getRenderer();
    if (renderer?.helpers?.getLevitaSlideData) {
      return renderer.helpers.getLevitaSlideData(slide);
    }
    return { text: slide?.plainText || "", marker: "" };
  };

  const LEVITA_PLUS_STEPS_VERSION = "v8";
  const getFinalStyle = (song) => {
    const mod = window.LevitaPlusSteps;
    if (mod && typeof mod.getFinalStyle === "function") return mod.getFinalStyle(song);
    return song?.levitaPlus?.finalStyle === "lyrics" ? "lyrics" : "special";
  };
  const buildLevitaPlusSteps = (text, options = {}) => {
    const mod = window.LevitaPlusSteps;
    if (mod && typeof mod.build === "function") return mod.build(text, options);
    ensureLevitaPlusAssets();
    const fallback = String(text || "").trim();
    return fallback ? [{ text: fallback, special: false, isFinal: false, finalWord: "" }] : [];
  };

  const scheduleLyricsIndexLoad = () => {
    if (!state.searchInLyrics) return;
    if (state.lyricsIndexLoaded || state.lyricsIndexLoading) return;
    if (lyricsIndexTimer) {
      clearTimeout(lyricsIndexTimer);
    }
    lyricsIndexTimer = setTimeout(() => {
      loadLyricsIndex().then(() => {
        if (state.searchQuery) {
          renderSearchResults(state.searchQuery);
        }
      });
    }, 350);
  };

  const shouldIncludeLevitaPlusIntro = (slide) => {
    const slides = Array.isArray(state.activeSong?.slides) ? state.activeSong.slides : [];
    if (!slides.length || !slide) return false;
    const index = slides.indexOf(slide);
    return index === 0;
  };

  const getLevitaPlusPhrases = (slide) => {
    if (!slide) return [];
    const includeIntro = shouldIncludeLevitaPlusIntro(slide);
    const phraseCacheKey = [
      LEVITA_PLUS_STEPS_VERSION,
      String(state.activeSong?.title || ""),
      String(state.activeSong?.code || ""),
      getFinalStyle(state.activeSong),
      includeIntro ? "1" : "0"
    ].join("::");
    const cached = levitaPlusPhraseCache.get(slide);
    if (cached && cached.key === phraseCacheKey && Array.isArray(cached.phrases)) {
      return cached.phrases;
    }
    const data = getLevitaSlideData(slide);
    const source = String(data?.text || "");
    const slides = Array.isArray(state.activeSong?.slides) ? state.activeSong.slides : [];
    const slideIndex = slides.indexOf(slide);
    const isLastSlide = slideIndex >= 0 && slideIndex === slides.length - 1;
    const phrases = buildLevitaPlusSteps(source, {
      repeats: data.repeats,
      songTitle: state.activeSong?.title || "",
      songCode: state.activeSong?.code || "",
      includeIntro,
      finalStyle: getFinalStyle(state.activeSong),
      isLastSlide
    });
    levitaPlusPhraseCache.set(slide, { key: phraseCacheKey, phrases });
    return phrases;
  };

  const getCurrentLevitaPlusStep = (slide = null) => {
    const targetSlide = slide || (state.activeSong?.slides || [])[state.activeSlideIndex] || null;
    const phrases = getLevitaPlusPhrases(targetSlide);
    const count = Math.max(1, phrases.length);
    const index = Math.max(0, Math.min(count - 1, Number(state.levitaPlusStepIndex || 0)));
    const current = phrases[index] || phrases[0] || { text: "", special: false, isFinal: false, finalWord: "" };
    return {
      index,
      count,
      phrase: String(current.text || ""),
      special: Boolean(current.special),
      isIntro: Boolean(current.isIntro),
      isFinal: Boolean(current.isFinal),
      finalWord: String(current.finalWord || "")
    };
  };

  let themeRevision = 0;
  const buildReaderRevision = (song, mode) => {
    if (!song || typeof song !== "object") return `reader-v2::${mode || "slide"}::empty`;
    const safeMode = String(mode || "slide");
    const animMode = safeMode === "slide" ? String(state.animClickMode || "auto") : "auto";
    const slideLen = Array.isArray(song.slides) ? song.slides.length : 0;
    const finalStyle = getFinalStyle(song);
    const theme = safeMode === "slide" ? "" : themeRevision;
    const cacheKey = `${safeMode}|${theme}|${animMode}|${slideLen}|${finalStyle}|${song.title || ""}|${song.code || ""}`;
    const cached = readerRevisionCache.get(song);
    if (cached && cached.key === cacheKey) return cached.value;
    const mediaHash =
      safeMode === "levita+"
        ? String(
            hashString(
              buildLevitaPlusMediaPool(song)
                .map((entry) => `${entry.type}:${entry.src}`)
                .join("|")
            )
          )
        : "0";
    const value = [
      "reader-v2",
      LEVITA_PLUS_STEPS_VERSION,
      safeMode,
      theme,
      animMode,
      String(song.title || ""),
      String(song.code || ""),
      String(slideLen),
      finalStyle,
      mediaHash
    ].join("::");
    readerRevisionCache.set(song, { key: cacheKey, value });
    return value;
  };

  const buildReaderPointer = (slideIndex = 0, stepIndex = 0) => ({
    slideIndex: Math.max(0, Number(slideIndex || 0)),
    stepIndex: Math.max(0, Number(stepIndex || 0))
  });

  const measureViewport = (container) => {
    const rect = container?.getBoundingClientRect?.();
    return {
      width: Math.max(1, Math.round(rect?.width || container?.clientWidth || 0 || 1)),
      height: Math.max(1, Math.round(rect?.height || container?.clientHeight || 0 || 1))
    };
  };

  const compileSongFramesForReader = ({ song, context }) => {
    const mode = String(context?.mode || "slide");
    const slides = Array.isArray(song?.slides) ? song.slides : [];
    const frames = [];
    const catalog = mode === "levita+" ? buildLevitaPlusMediaPool(song) : [];
    const recentPrimaryMedia = [];
    let previousPhraseKey = null;
    let mediaPlan = null;

    slides.forEach((slide, slideIndex) => {
      if (mode === "levita+") {
        const data = getLevitaSlideData(slide);
        const source = String(data?.text || "");
        const pool = catalog.length ? catalog : buildLevitaPlusMediaPool(song, slide);
        const phrases = buildLevitaPlusSteps(source, {
          repeats: data.repeats,
          songTitle: song?.title || "",
          songCode: song?.code || "",
          includeIntro: slideIndex === 0,
          finalStyle: getFinalStyle(song),
          isLastSlide: slideIndex === slides.length - 1
        });
        const safePhrases = phrases.length
          ? phrases
          : [{ text: source || "", special: false, isIntro: false, isFinal: false, finalWord: "" }];
        safePhrases.forEach((step, stepIndex) => {
          const frameId = `${slideIndex}:${stepIndex}`;
          const phrase = String(step?.text || "");
          const visiblePhrase = phrase || source || String(song?.title || "Louvor");
          const phraseKey = buildLevitaPlusPhraseKey(visiblePhrase);
          if (phraseKey !== previousPhraseKey || (!mediaPlan && pool.length)) {
            previousPhraseKey = phraseKey;
            mediaPlan = buildLevitaPlusMediaPlan({
              song,
              pool,
              phrase: visiblePhrase,
              frameId,
              recentPrimary: recentPrimaryMedia
            });
            const primarySrc = mediaPlan?.items[0]?.src;
            if (primarySrc) {
              const previousIndex = recentPrimaryMedia.indexOf(primarySrc);
              if (previousIndex >= 0) recentPrimaryMedia.splice(previousIndex, 1);
              recentPrimaryMedia.unshift(primarySrc);
              recentPrimaryMedia.splice(4);
            }
          }
          frames.push({
            id: frameId,
            slideIndex,
            stepIndex,
            stepCount: safePhrases.length,
            mode,
            slide,
            mediaPlan,
            previewText: phrase,
            levitaPlusStep: {
              index: stepIndex,
              count: safePhrases.length,
              phrase,
              special: Boolean(step?.special),
              isIntro: Boolean(step?.isIntro),
              isFinal: Boolean(step?.isFinal),
              finalWord: String(step?.finalWord || "")
            }
          });
        });
        return;
      }

      const levitaData = mode === "levita" ? getLevitaSlideData(slide) : null;
      frames.push({
        id: `${slideIndex}:0`,
        slideIndex,
        stepIndex: 0,
        stepCount: 1,
        mode,
        slide,
        mediaPlan: null,
        previewText:
          mode === "levita"
            ? String(levitaData?.text || "")
            : String(slide?.plainText || ""),
        levitaPlusStep: null
      });
    });

    return {
      mode,
      frames,
      meta: {
        slideCount: slides.length
      }
    };
  };

  const collectSlideImageSources = (slide, preloadBase, seen, limit, includeCustomBase = false) => {
    if (!slide || seen.size >= limit) return;
    const bg = slide.background;
    if (bg?.type === "image" && bg.image) {
      const bgSrc = String(bg.image).trim();
      if (bgSrc && !bgSrc.startsWith("data:")) seen.add(bgSrc);
      if (seen.size >= limit) return;
    }
    const objects = Array.isArray(slide.objects) ? slide.objects : [];
    for (let i = 0; i < objects.length && seen.size < limit; i += 1) {
      const obj = objects[i];
      if (!obj || obj.type !== "image") continue;
      const role = String(obj?.meta?.themeRole || obj?.themeRole || "").toLowerCase().trim();
      if (role === "bg" || role === "band") continue;
      const rawSrc = String(obj.image || obj.src || "").trim();
      if (!rawSrc || rawSrc.startsWith("data:")) continue;
      const isAbsolute = /^(?:levita:|https?:|file:|blob:)/i.test(rawSrc);
      if (
        !includeCustomBase &&
        obj.mediaAssetBase &&
        preloadBase &&
        obj.mediaAssetBase !== preloadBase &&
        !isAbsolute
      ) {
        continue;
      }
      seen.add(rawSrc);
    }
  };

  const buildNearestSlideOrder = (slideCount, slideIndex, includeCurrent = false) => {
    const order = [];
    if (slideCount <= 0) return order;
    const start = Math.max(0, Math.min(slideCount - 1, Number(slideIndex || 0)));
    if (includeCurrent) order.push(start);
    if (start + 1 < slideCount) order.push(start + 1);
    if (start - 1 >= 0) order.push(start - 1);
    for (let i = start + 2; i < slideCount; i += 1) order.push(i);
    for (let i = 0; i < start - 1; i += 1) order.push(i);
    return order;
  };

  const collectUpcomingBackgrounds = (slideIndex, song = state.activeSong) => {
    const slides = Array.isArray(song?.slides) ? song.slides : [];
    if (slides.length <= 1) return [];
    const preloadBase = song?.assetBase || state.assetBase || "";
    const order = buildNearestSlideOrder(slides.length, slideIndex, false);
    const seen = new Set();
    for (let i = 0; i < order.length && seen.size < 12; i += 1) {
      collectSlideImageSources(slides[order[i]], preloadBase, seen, 12, false);
    }
    return [...seen];
  };

  const preloadSongImages = (song, slideIndex = 0, limit = 8, includeCurrent = false) => {
    if (!song || !Array.isArray(song.slides) || !song.slides.length) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const renderer = getRenderer();
    if (!renderer || typeof renderer.preloadImage !== "function" || typeof renderer.resolveAsset !== "function") {
      return;
    }
    const preloadBase = song.assetBase || state.assetBase || "";
    const order = buildNearestSlideOrder(song.slides.length, slideIndex, includeCurrent);
    const seen = new Set();
    for (let i = 0; i < order.length && seen.size < limit; i += 1) {
      collectSlideImageSources(song.slides[order[i]], preloadBase, seen, limit, false);
    }
    seen.forEach((src) => {
      const resolved = renderer.resolveAsset(preloadBase, src);
      if (resolved) renderer.preloadImage(resolved);
    });
  };

  const stripHeavyTimingXml = (rawSlide) => {
    if (!rawSlide || typeof rawSlide !== "object") return rawSlide;
    if (!rawSlide.timing || typeof rawSlide.timing !== "object" || !("timingXml" in rawSlide.timing)) {
      return rawSlide;
    }
    const { timingXml, ...restTiming } = rawSlide.timing;
    if (
      restTiming.hasClickEffect === undefined &&
      typeof timingXml === "string" &&
      /\bnodeType=["']clickEffect["']/i.test(timingXml)
    ) {
      restTiming.hasClickEffect = true;
    }
    return {
      ...rawSlide,
      timing: restTiming
    };
  };

  const buildProjectionPayloadFromFrame = (frame, animationIndex = null, options = {}) => {
    const opts = options && typeof options === "object" ? options : {};
    const slide = stripHeavyTimingXml(frame?.slide || opts.slide || null);
    const rawMode = String(frame?.mode || opts.mode || getEffectiveRenderMode());
    const mode = slide?.background?.customBg ? "slide" : rawMode;
    const slideIndex = Math.max(0, Number(frame?.slideIndex || opts.slideIndex || 0));
    const step =
      mode === "levita+"
        ? frame?.levitaPlusStep || opts.levitaPlusStep || getCurrentLevitaPlusStep(slide)
        : { index: 0, count: 1, phrase: "", special: false, isIntro: false, isFinal: false, finalWord: "" };
    const themeMeta = getThemeMeta();
    const themeHref = getThemeHref();
    const themeAssetBase =
      themeMeta?.basePath ||
      themeMeta?.assetBase ||
      (themeHref ? themeHref.replace(/\/[^/]+$/, "") : "");
    const useThemeAssets = mode === "levita" || mode === "levita+";
    const accessibilityTrack = resolveAccessibilityTrackForSong();
    const slideCount = state.activeSong?.slides ? state.activeSong.slides.length : 0;
    const songBpm = getSongBpm(state.activeSong);
    const accMode = String(state.accessibility.mode || "hybrid").toLowerCase();
    const accWantsCamera = accMode === "camera" || accMode === "hybrid";
    const accWantsPack = accMode === "pack" || accMode === "hybrid";
    const signPackId = String(state.accessibility.signPackId || "bzs").trim() || "bzs";
    const showGlossCaption = state.accessibility.showGlossCaption !== false;
    const extractSlideSourceText = (targetSlide) => {
      if (!targetSlide || typeof targetSlide !== "object") return "";
      const plain = String(targetSlide.plainText || "").trim();
      if (plain) return plain;
      const objects = Array.isArray(targetSlide.objects) ? targetSlide.objects : [];
      return objects
        .filter((obj) => obj && obj.type === "text")
        .map((obj) => String(obj?.text?.text || obj?.plainText || "").trim())
        .filter(Boolean)
        .join("\n");
    };
    const isTitleCard = Boolean(getRenderer()?.helpers?.isLevitaTitleCard?.(slide));
    const usesLevitaLyrics = mode === "levita" || mode === "levita+";
    const wholeSlideText = isTitleCard
      ? String(state.activeSong?.title || extractSlideSourceText(slide))
      : String((usesLevitaLyrics && getLevitaSlideData(slide)?.text) || extractSlideSourceText(slide));
    const sourceText = mode === "levita+"
      ? String(step.isIntro ? state.activeSong?.title || step.phrase || "" : step.phrase || "")
      : wholeSlideText;
    const stripCues = window.LevitaSignPackEngine?.stripWorshipCues || ((text) => text.trim());
    const projectsEntireSlide = mode !== "levita+" || (!step.isIntro &&
      (Number(step.count || 1) <= 1 || stripCues(sourceText) === stripCues(wholeSlideText)));
    const rawSignGloss = projectsEntireSlide ? slide?.signGloss : "";
    const slideGloss =
      rawSignGloss && typeof rawSignGloss === "object"
        ? String(rawSignGloss[signPackId] || rawSignGloss.default || "").trim()
        : String(rawSignGloss || "").trim();
    const accActive =
      state.accessibility.enabled &&
      (Boolean(accessibilityTrack) || accWantsCamera || (accWantsPack && Boolean(signPackId)));
    const accessibilityPayload = accActive
      ? {
          enabled: true,
          context: "louvor",
          mode: accMode,
          position: state.accessibility.position || "bottom-right",
          size: state.accessibility.size || "medium",
          shape: state.accessibility.shape || "rounded",
          cameraDeviceId: state.accessibility.cameraDeviceId || "",
          cameraMirror: state.accessibility.cameraMirror !== false,
          trackId: accessibilityTrack?.id || accessibilityTrack?.slug || accessibilityTrack?.title || "",
          trackTitle: accessibilityTrack?.title || "",
          media: Array.isArray(accessibilityTrack?.media) ? accessibilityTrack.media : [],
          gifs: Array.isArray(accessibilityTrack?.gifs) ? accessibilityTrack.gifs : [],
          gifCount: Number(
            accessibilityTrack?.mediaCount ||
              accessibilityTrack?.gifCount ||
              (Array.isArray(accessibilityTrack?.gifs) ? accessibilityTrack.gifs.length : 0) ||
              0
          ),
          bpm: Number(state.accessibility.bpm || 60),
          songBpm,
          maxRate: Number(state.accessibility.maxRate || 1.8),
          signPackId,
          showGlossCaption,
          sourceText,
          slideGloss,
          advanceMode: "per-slide",
          slideIndex,
          slideCount: Number(slideCount || 0),
          slideSyncKey: String(state.slideSyncKey || ""),
          stepSyncKey: mode === "levita+" ? String(state.levitaPlusStepKey || "") : String(state.slideSyncKey || ""),
          slideStartedAtMs: Number(state.slideStartedAtMs || 0)
        }
      : { enabled: false };

    return {
      mode,
      template: mode,
      slideIndex,
      showTitle: slideIndex === 0,
      totalSlides: slideCount,
      forceClickAnimations: mode === "slide" && state.animClickMode === "click",
      animationSessionId: mode === "slide" && state.slideSyncKey
        ? `louvores:${state.slideSyncKey}:${state.slideStartedAtMs}`
        : "",
      animationFinished: mode === "slide" && state.animationFinished,
      animationIndex:
        Number.isFinite(animationIndex) ? animationIndex : Number(state.animationIndex || 0),
      slide,
      // Fundos dos próximos slides deste louvor: a projeção os deixa decodificados
      // antes, para a troca não passar por uma tela preta.
      preloadImages: mode === "slide" ? collectUpcomingBackgrounds(slideIndex) : [],
      assetBase: useThemeAssets && themeAssetBase ? themeAssetBase : state.assetBase,
      mediaAssetBase: state.assetBase || "",
      slideSize: getSlideSize(),
      song: {
        title: state.activeSong?.title || "",
        code: state.activeSong?.code || ""
      },
      themeMeta,
      levitaPlus: state.activeSong?.levitaPlus || null,
      media: state.activeSong?.media || null,
      globalMedia: state.activeSong?.globalMedia || null,
      themeHref,
      reader: {
        frameId: String(frame?.id || `${slideIndex}:0`),
        target: String(opts.target || ""),
        viewport: opts.viewport || null
      },
      levitaPlusSync: {
        slideKey: state.slideSyncKey || "",
        slideStartedAtMs: Number(state.slideStartedAtMs || 0),
        mediaStartedAtMs: Number(state.levitaPlusMediaStartedAtMs || state.slideStartedAtMs || 0),
        mediaPlanIndex: Number(state.levitaPlusMediaPlanIndex || 0),
        mediaSyncKey: String(state.levitaPlusMediaSyncKey || ""),
        mediaSrc: String(state.levitaPlusMediaSrc || ""),
        mediaDriven: true,
        stepIndex: Number(step.index || 0),
        stepCount: Number(step.count || 1),
        sessionKey: String(state.levitaPlusSessionKey || ""),
        stepKey: String(state.levitaPlusStepKey || ""),
        phrase: String(step.phrase || ""),
        special: Boolean(step.special),
        box: step.isIntro || step.special || step.isFinal ? "center" : "caption",
        isIntro: Boolean(step.isIntro),
        isFinal: Boolean(step.isFinal),
        finalWord: String(step.finalWord || ""),
        mediaPlan: frame?.mediaPlan || opts.mediaPlan || null
      },
      accessibility: accessibilityPayload
    };
  };

  const buildBlankProjectionPayload = (options = {}) => {
    const mode = normalizeLouvorMode(options?.mode || state.renderMode || "slide");
    const themeMeta = getThemeMeta();
    const themeHref = getThemeHref();
    const themeAssetBase =
      themeMeta?.basePath ||
      themeMeta?.assetBase ||
      (themeHref ? themeHref.replace(/\/[^/]+$/, "") : "");
    return {
      mode,
      template: mode,
      slideIndex: 0,
      showTitle: false,
      totalSlides: 0,
      animationIndex: 0,
      slide: {
        name: "blank",
        plainText: "",
        objects: [],
        timing: { animations: [] }
      },
      assetBase: mode === "levita" || mode === "levita+" ? themeAssetBase : "",
      mediaAssetBase: state.assetBase || "",
      slideSize: getSlideSize() || { cx: 1280, cy: 720, unit: "px" },
      song: { title: "", code: "" },
      themeMeta,
      levitaPlus: null,
      media: null,
      globalMedia: null,
      themeHref,
      reader: {
        blank: true,
        target: String(options?.target || ""),
        viewport: options?.viewport || null
      },
      levitaPlusSync: {
        slideKey: "blank",
        slideStartedAtMs: 0,
        mediaStartedAtMs: 0,
        mediaPlanIndex: 0,
        mediaSyncKey: "",
        mediaSrc: "",
        mediaDriven: true,
        stepIndex: 0,
        stepCount: 1,
        sessionKey: "blank",
        stepKey: "blank",
        phrase: "",
        special: false,
        box: "caption",
        isIntro: false,
        isFinal: false,
        finalWord: "",
        mediaPlan: null
      },
      accessibility: { enabled: false }
    };
  };

  const ensureLouvorReader = () => {
    if (louvorReader) return louvorReader;
    const factory = window.LevitaLouvorReader;
    if (!factory || typeof factory.createReader !== "function") return null;
    louvorReader = factory.createReader({
      maxSongs: 14,
      maxPayloadEntries: 32,
      compileSong: ({ song, context }) => compileSongFramesForReader({ song, context }),
      normalizePayload: ({ frame, target, viewport, context }) =>
        buildProjectionPayloadFromFrame(frame, null, {
          target,
          viewport,
          mode: context?.mode || frame?.mode || getEffectiveRenderMode(),
          levitaPlusStep: frame?.levitaPlusStep || null
        })
    });
    return louvorReader;
  };

  const primeReaderSong = (key, song, mode, priority = 0) => {
    const reader = ensureLouvorReader();
    if (!reader || !key || !song) return;
    reader.primeSong({
      key,
      song,
      revision: buildReaderRevision(song, mode),
      context: { mode },
      priority
    });
  };

  const getReaderFrameForSelection = (song, slideIndex, stepIndex, mode, immediate = true) => {
    const reader = ensureLouvorReader();
    const queueKey = state.queue[state.activeQueueIndex]?.key || "";
    if (!reader || !queueKey || !song) return null;
    return reader.getFrame({
      key: queueKey,
      song,
      revision: buildReaderRevision(song, mode),
      context: { mode },
      pointer: buildReaderPointer(slideIndex, stepIndex),
      immediate
    });
  };

  const warmReaderAroundPointer = (song, mode, pointer, container = null) => {
    const reader = ensureLouvorReader();
    const queueKey = state.queue[state.activeQueueIndex]?.key || "";
    if (!reader || !queueKey || !song) return;
    const viewport = measureViewport(container || getElement("#slide-preview"));
    const pointers = [
      buildReaderPointer(pointer?.slideIndex, pointer?.stepIndex),
      buildReaderPointer(pointer?.slideIndex, pointer?.stepIndex + 1)
    ];
    const previousFrame = reader.getFrameAtOffset({
      key: queueKey,
      song,
      revision: buildReaderRevision(song, mode),
      context: { mode },
      pointer,
      offset: -1,
      immediate: true
    });
    const nextFrame = reader.getFrameAtOffset({
      key: queueKey,
      song,
      revision: buildReaderRevision(song, mode),
      context: { mode },
      pointer,
      offset: 1,
      immediate: true
    });
    if (previousFrame) pointers.push(buildReaderPointer(previousFrame.slideIndex, previousFrame.stepIndex));
    if (nextFrame) pointers.push(buildReaderPointer(nextFrame.slideIndex, nextFrame.stepIndex));
    reader.warmPayloads({
      key: queueKey,
      song,
      revision: buildReaderRevision(song, mode),
      context: {
        mode,
        cacheKey: `${mode}::preview::${viewport.width}x${viewport.height}::${state.slideSyncKey || ""}`
      },
      target: "preview",
      viewport,
      pointers,
      immediate: true
    });
  };

  const buildAccessibilityPayloadForSlide = (slide, slideIndex, mode, step) => {
    const accessibilityTrack = resolveAccessibilityTrackForSong();
    const slideCount = state.activeSong?.slides ? state.activeSong.slides.length : 0;
    const songBpm = getSongBpm(state.activeSong);
    const accMode = String(state.accessibility.mode || "hybrid").toLowerCase();
    const accWantsCamera = accMode === "camera" || accMode === "hybrid";
    const accWantsPack = accMode === "pack" || accMode === "hybrid";
    const signPackId = String(state.accessibility.signPackId || "bzs").trim() || "bzs";
    const showGlossCaption = state.accessibility.showGlossCaption !== false;
    const accActive =
      state.accessibility.enabled &&
      (Boolean(accessibilityTrack) || accWantsCamera || (accWantsPack && Boolean(signPackId)));
    if (!accActive) return { enabled: false };
    const extractSlideSourceText = (targetSlide) => {
      if (!targetSlide || typeof targetSlide !== "object") return "";
      const plain = String(targetSlide.plainText || "").trim();
      if (plain) return plain;
      const objects = Array.isArray(targetSlide.objects) ? targetSlide.objects : [];
      return objects
        .filter((obj) => obj && obj.type === "text")
        .map((obj) => String(obj?.text?.text || obj?.plainText || "").trim())
        .filter(Boolean)
        .join("\n");
    };
    const isTitleCard = Boolean(getRenderer()?.helpers?.isLevitaTitleCard?.(slide));
    const usesLevitaLyrics = mode === "levita" || mode === "levita+";
    const wholeSlideText = isTitleCard
      ? String(state.activeSong?.title || extractSlideSourceText(slide))
      : String((usesLevitaLyrics && getLevitaSlideData(slide)?.text) || extractSlideSourceText(slide));
    const sourceText = mode === "levita+"
      ? String(step.isIntro ? state.activeSong?.title || step.phrase || "" : step.phrase || "")
      : wholeSlideText;
    const stripCues = window.LevitaSignPackEngine?.stripWorshipCues || ((text) => text.trim());
    const projectsEntireSlide = mode !== "levita+" || (!step.isIntro &&
      (Number(step.count || 1) <= 1 || stripCues(sourceText) === stripCues(wholeSlideText)));
    const rawSignGloss = projectsEntireSlide ? slide?.signGloss : "";
    const slideGloss =
      rawSignGloss && typeof rawSignGloss === "object"
        ? String(rawSignGloss[signPackId] || rawSignGloss.default || "").trim()
        : String(rawSignGloss || "").trim();
    return {
      enabled: true,
      context: "louvor",
      mode: accMode,
      position: state.accessibility.position || "bottom-right",
      size: state.accessibility.size || "medium",
      shape: state.accessibility.shape || "rounded",
      cameraDeviceId: state.accessibility.cameraDeviceId || "",
      cameraMirror: state.accessibility.cameraMirror !== false,
      trackId: accessibilityTrack?.id || accessibilityTrack?.slug || accessibilityTrack?.title || "",
      trackTitle: accessibilityTrack?.title || "",
      media: Array.isArray(accessibilityTrack?.media) ? accessibilityTrack.media : [],
      gifs: Array.isArray(accessibilityTrack?.gifs) ? accessibilityTrack.gifs : [],
      gifCount: Number(
        accessibilityTrack?.mediaCount ||
          accessibilityTrack?.gifCount ||
          (Array.isArray(accessibilityTrack?.gifs) ? accessibilityTrack.gifs.length : 0) ||
          0
      ),
      bpm: Number(state.accessibility.bpm || 60),
      songBpm,
      maxRate: Number(state.accessibility.maxRate || 1.8),
      signPackId,
      showGlossCaption,
      sourceText,
      slideGloss,
      advanceMode: "per-slide",
      slideIndex,
      slideCount: Number(slideCount || 0),
      slideSyncKey: String(state.slideSyncKey || ""),
      stepSyncKey: mode === "levita+" ? String(state.levitaPlusStepKey || "") : String(state.slideSyncKey || ""),
      slideStartedAtMs: Number(state.slideStartedAtMs || 0)
    };
  };

  const renderLevitaSlide = (slide, payloadOverride = null) => {
    const container = getElement("#slide-preview");
    if (!container) return;
    const previewPayload = payloadOverride
      ? {
          ...payloadOverride,
          accessibility: buildAccessibilityPayloadForSlide(
            slide,
            Number(state.activeSlideIndex || 0),
            "levita",
            { isIntro: false, count: 1, phrase: "" }
          )
        }
      : buildProjectionPayload(slide);
    renderThroughMonitor(container, previewPayload, {
      disableAccessibilityOverlay: false,
      target: "louvores-preview"
    });
  };

  const renderLevitaPlusSlide = (slide, payloadOverride = null) => {
    const container = getElement("#slide-preview");
    if (!container) return;
    const step = payloadOverride?.levitaPlusSync || getCurrentLevitaPlusStep(slide);
    const previewPayload = payloadOverride
      ? {
          ...payloadOverride,
          accessibility: buildAccessibilityPayloadForSlide(
            slide,
            Number(state.activeSlideIndex || 0),
            "levita+",
            step
          )
        }
      : buildProjectionPayload(slide);
    renderThroughMonitor(container, previewPayload, {
      disableAccessibilityOverlay: false,
      target: "louvores-preview"
    });
  };

  const getThemeHref = () => {
    const link = document.getElementById("template-theme-link");
    return link ? link.getAttribute("href") || "" : "";
  };

  const invalidateThemeCache = () => {
    cachedThemeMeta = null;
    cachedThemeMetaAtMs = 0;
  };

  const getThemeMeta = () => {
    const now = Date.now();
    if (cachedThemeMeta && now - cachedThemeMetaAtMs <= THEME_META_CACHE_MS) {
      return cachedThemeMeta;
    }
    let themeMeta = null;
    if (window.LevitaApp && typeof window.LevitaApp.getThemeMeta === "function") {
      themeMeta = window.LevitaApp.getThemeMeta();
    }
    if (!themeMeta) {
      themeMeta = readStoredJson("levitaThemeMeta", null);
    }
    cachedThemeMeta = themeMeta;
    cachedThemeMetaAtMs = now;
    return cachedThemeMeta;
  };

  const refreshThemeRendering = () => {
    invalidateThemeCache();
    themeRevision++;
    clearPendingProjectionUpdate();
    lastProjectionPayloadKey = "";
    ensureLouvorReader()?.getBlankPayload({
      key: "louvor-theme-blank",
      revision: `${state.renderMode}::${getThemeHref() || ""}`,
      target: "preview",
      viewport: { width: 1280, height: 720 },
      build: () => buildBlankProjectionPayload({ mode: state.renderMode, target: "preview" })
    });
    // O controle pode estar em segundo plano atrás da janela de saída.
    // Não depender de um frame da prévia para enviar a mudança de tema.
    syncSlidePreviewSize();
    updateDisplay();
  };

  const showLouvorToast = (message, type = "info") => {
    if (!message || !document.body) return;
    document.querySelectorAll(".levita-toast").forEach((el) => el.remove());
    const toast = document.createElement("div");
    toast.setAttribute("role", "status");
    toast.className = `levita-toast${
      type === "error"
        ? " levita-toast--error"
        : type === "warning"
          ? " levita-toast--warning"
          : ""
    }`;
    toast.textContent = String(message);
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("levita-toast--visible"));
    window.setTimeout(() => {
      toast.classList.remove("levita-toast--visible");
      window.setTimeout(() => toast.remove(), 320);
    }, 3200);
  };

  const updateFreezeButton = (frozen) => {
    const button = getElement("[data-action='toggle-freeze']");
    if (button) {
      button.classList.toggle("freeze-active", Boolean(frozen));
    }
  };

  const setProjectionFrozen = (frozen) => {
    const wasFrozen = Boolean(state.projectionFrozen);
    const nextFrozen = Boolean(frozen);
    state.projectionFrozen = nextFrozen;
    if (state.projectionFrozen) {
      clearPendingProjectionUpdate();
    }
    updateFreezeButton(state.projectionFrozen);
    if (wasFrozen && !nextFrozen) {
      if (ownsProjection()) {
        lastProjectionPayloadKey = "";
        sendProjectionUpdate();
      }
    }
  };

  const emitProjectionFrozen = (frozen) => {
    if (appRef && typeof appRef.setProjectionFrozen === "function") {
      appRef.setProjectionFrozen(frozen);
      return;
    }
    try {
      localStorage.setItem("levitaProjectionFrozen", frozen ? "1" : "0");
    } catch (error) {
      // ignore
    }
    setProjectionFrozen(frozen);
    window.dispatchEvent(
      new CustomEvent("levitaProjectionFreezeChanged", { detail: { frozen } })
    );
  };

  const renderProjectionStatus = (active) => {
    rootRef?.classList.toggle("projecting", active);
    if (!active) {
      clearPendingProjectionUpdate();
      lastProjectionPayloadKey = "";
      lastProjectionPushAtMs = 0;
    }
  };

  const buildProjectionPayload = (slide, animationIndex = null, options = null) => {
    const opts = options && typeof options === "object" ? options : {};
    const mode = opts.mode || getEffectiveRenderMode();
    const levitaPlusStep = mode === "levita+" ? opts.levitaPlusStep || getCurrentLevitaPlusStep(slide) : null;
    const frameId = `${state.activeSlideIndex || 0}:${levitaPlusStep?.index || 0}`;
    const frame = {
      id: frameId,
      mode,
      slide,
      slideIndex: Number(state.activeSlideIndex || 0),
      stepIndex: levitaPlusStep?.index || 0,
      stepCount: levitaPlusStep?.count || 1,
      mediaPlan:
        levitaPlusStep
          ? opts.mediaPlan ||
            buildLevitaPlusMediaPlan({
              song: state.activeSong,
              pool: buildLevitaPlusMediaPool(state.activeSong, slide),
              phrase: levitaPlusStep.phrase || String(state.activeSong?.title || "Louvor"),
              frameId
            })
          : null,
      levitaPlusStep
    };
    return buildProjectionPayloadFromFrame(frame, animationIndex, opts);
  };

  const getProjectionPayloadKey = (payload) => {
    if (!payload || typeof payload !== "object") return "";
    const slide = payload.slide || {};
    const levitaPlusSync = payload.levitaPlusSync || {};
    const accessibility = payload.accessibility || {};
    const readerMeta = payload.reader || {};
    const objects = Array.isArray(slide.objects) ? slide.objects : [];
    const plainText = String(slide.plainText || "");
    const objectFingerprint = objects
      .slice(0, 6)
      .map((obj) => {
        const text =
          String(obj?.text?.text || obj?.plainText || obj?.name || "").replace(/\s+/g, " ").trim();
        return `${obj?.id || ""}:${obj?.type || ""}:${obj?.z || 0}:${text.slice(0, 28)}`;
      })
      .join("|");
    return [
      String(payload.mode || ""),
      String(payload.themeHref || ""),
      String(payload.themeMeta?.id || ""),
      String(payload.slideIndex || 0),
      String(payload.totalSlides || 0),
      payload.forceClickAnimations ? "1" : "0",
      String(payload.animationIndex || 0),
      payload.animationFinished ? "1" : "0",
      String(payload.animationSessionId || ""),
      payload.showTitle ? "1" : "0",
      String(payload.song?.title || ""),
      String(payload.song?.code || ""),
      String(levitaPlusSync.slideKey || ""),
      String(levitaPlusSync.stepIndex || 0),
      String(levitaPlusSync.stepCount || 0),
      levitaPlusSync.special ? "1" : "0",
      levitaPlusSync.isIntro ? "1" : "0",
      levitaPlusSync.isFinal ? "1" : "0",
      String(levitaPlusSync.phrase || ""),
      String(levitaPlusSync.finalWord || ""),
      String(levitaPlusSync.mediaPlan?.key || ""),
      String(levitaPlusSync.mediaPlan?.items?.[0]?.src || ""),
      String(levitaPlusSync.mediaPlanIndex || 0),
      String(levitaPlusSync.mediaStartedAtMs || 0),
      String(levitaPlusSync.mediaSyncKey || ""),
      String(readerMeta.frameId || ""),
      readerMeta.blank ? "1" : "0",
      String(slide.name || ""),
      String(plainText.length),
      String(objects.length),
      objectFingerprint,
      accessibility.enabled ? "1" : "0",
      String(accessibility.trackId || ""),
      String(accessibility.slideSyncKey || "")
    ].join("::");
  };

  const clearPendingProjectionUpdate = () => {
    if (projectionUpdateTimer) {
      clearTimeout(projectionUpdateTimer);
      projectionUpdateTimer = null;
    }
    queuedProjectionPayload = null;
  };

  const flushProjectionUpdate = () => {
    if (!ownsProjection() || state.projectionFrozen) {
      clearPendingProjectionUpdate();
      return;
    }
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.update_projection) {
      clearPendingProjectionUpdate();
      return;
    }
    const payload = queuedProjectionPayload;
    projectionUpdateTimer = null;
    queuedProjectionPayload = null;
    if (!payload) return;
    const payloadKey = getProjectionPayloadKey(payload);
    if (payloadKey && payloadKey === lastProjectionPayloadKey) {
      lastProjectionPushAtMs = Date.now();
      return;
    }
    lastProjectionPayloadKey = payloadKey;
    lastProjectionPushAtMs = Date.now();
    window.pywebview.api.update_projection(payload);
  };

  const sendProjectionUpdate = (payloadOverride = null) => {
    if (!ownsProjection()) return;
    if (state.projectionFrozen) return;
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.update_projection) return;
    if (payloadOverride) {
      queuedProjectionPayload = payloadOverride;
    } else if (!state.activeSong) {
      queuedProjectionPayload = buildBlankProjectionPayload({ mode: state.renderMode, target: "projection" });
    } else {
      const slides = state.activeSong.slides || [];
      const slide = slides[state.activeSlideIndex] || null;
      if (!slide) return;
      const effectiveMode = getEffectiveRenderMode();
      const queueKey = state.queue[state.activeQueueIndex]?.key || "";
      const pointer = buildReaderPointer(
        state.activeSlideIndex,
        effectiveMode === "levita+" ? state.levitaPlusStepIndex : 0
      );
      const currentFrame = getReaderFrameForSelection(
        state.activeSong,
        pointer.slideIndex,
        pointer.stepIndex,
        effectiveMode,
        true
      );
      const projectionViewport = {
        width: Math.max(1, Number(getSlideSize()?.cx || 1280)),
        height: Math.max(1, Number(getSlideSize()?.cy || 720))
      };
      const mediaSyncCacheKey =
        effectiveMode === "levita+"
          ? String(state.levitaPlusMediaSyncKey || "media-sync:none")
          : "media-sync:off";
      const animCacheKey = `anim:${Number(state.animationIndex || 0)}:${state.animationFinished}`;
      queuedProjectionPayload =
        ensureLouvorReader()?.getPayload({
          key: queueKey,
          song: state.activeSong,
          revision: buildReaderRevision(state.activeSong, effectiveMode),
          context: {
            mode: effectiveMode,
            cacheKey: `${effectiveMode}::projection::${projectionViewport.width}x${projectionViewport.height}::${state.slideSyncKey || ""}::${mediaSyncCacheKey}::${animCacheKey}::${state.accessibility.enabled}`
          },
          target: "projection",
          viewport: projectionViewport,
          pointer,
          immediate: true
        }) ||
        buildProjectionPayload(slide, null, {
          mode: effectiveMode,
          levitaPlusStep: effectiveMode === "levita+" ? currentFrame?.levitaPlusStep || null : null,
          mediaPlan: effectiveMode === "levita+" ? currentFrame?.mediaPlan || null : null
        });
    }
    const elapsed = Date.now() - lastProjectionPushAtMs;
    if (!projectionUpdateTimer && elapsed >= PROJECTION_UPDATE_INTERVAL_MS) {
      flushProjectionUpdate();
      return;
    }
    if (!projectionUpdateTimer) {
      const waitMs = Math.max(0, PROJECTION_UPDATE_INTERVAL_MS - elapsed);
      projectionUpdateTimer = setTimeout(flushProjectionUpdate, waitMs);
    }
  };

  const updateAnimationStepBadge = () => {
    const badge = getElement("#louvor-anim-step-badge");
    const label = getElement("#louvor-anim-step-label");
    if (!badge) return;
    const total = Number(state.animationMaxSteps || 0);
    const current = Math.max(0, Math.min(total, Number(state.animationIndex || 0)));
    const show = Boolean(state.activeSong && total > 0 && getEffectiveRenderMode() === "slide");
    badge.classList.toggle("hidden", !show);
    if (label && show) {
      const prefix =
        (window.LevitaI18n && typeof window.LevitaI18n.t === "function"
          ? window.LevitaI18n.t("louvores.animClickStep", "Clique")
          : "Clique") || "Clique";
      label.textContent = `${prefix} ${current}/${total}`;
    }
  };

  const renderSlide = (slide, payloadOverride = null) => {
    const container = getElement("#slide-preview");
    if (!container) return;

    state.animationOrder = [];
    state.animationIndex = 0;
    state.animationFinished = false;
    state.animationMaxSteps = 0;
    state.animationUsesController = false;
    state.animationMap = {};
    updateAnimationStepBadge();

    const previewPayload = payloadOverride
      ? {
          ...payloadOverride,
          animationIndex: 0,
          animationFinished: false,
          accessibility: buildAccessibilityPayloadForSlide(
            slide,
            Number(state.activeSlideIndex || 0),
            "slide",
            { isIntro: false, count: 1, phrase: "" }
          )
        }
      : buildProjectionPayload(slide);
    container._levitaOnFrameRender = (res) => {
      const ctrl = res?.animationController;
      if (ctrl) {
        state.animationUsesController = true;
        state.animationMaxSteps = Math.max(0, Number(ctrl.maxClickGroup || 0));
        state.animationIndex = Math.max(
          0,
          Math.min(state.animationMaxSteps, Number(previewPayload?.animationIndex || 0))
        );
        updateAnimationStepBadge();
      }
    };
    const result = renderThroughMonitor(container, previewPayload, {
      disableAccessibilityOverlay: false,
      target: "louvores-preview"
    });

    const controller = result?.animationController;
    if (controller) {
      state.animationUsesController = true;
      state.animationMaxSteps = Math.max(0, Number(controller.maxClickGroup || 0));
      state.animationIndex = Math.max(
        0,
        Math.min(state.animationMaxSteps, Number(previewPayload?.animationIndex || 0))
      );
      updateAnimationStepBadge();
      return;
    }

    const layersById = result?.layersById || {};
    Object.keys(layersById).forEach((id) => {
      state.animationMap[id] = layersById[id];
    });

    const hasLegacyClickTiming =
      (getEffectiveRenderMode() === "slide" && state.animClickMode === "click") ||
      Boolean(slide?.timing?.hasClickEffect) ||
      (typeof slide?.timing?.timingXml === "string" &&
        /\bnodeType=["']clickEffect["']/i.test(slide.timing.timingXml));

    const animationTargets = hasLegacyClickTiming
      ? (slide?.timing?.animations || [])
          .map((anim) => anim?.targetId)
          .filter((id) => id && state.animationMap[String(id)])
      : [];

    const unique = [];
    const seen = new Set();
    animationTargets.forEach((id) => {
      const key = String(id);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(key);
      }
    });
    state.animationOrder = unique;
    state.animationMaxSteps = unique.length;

    if (state.animationOrder.length) {
      state.animationOrder.forEach((id) => {
        (state.animationMap[id] || []).forEach((el) => {
          el.style.transition = "none";
          el.classList.add("louvor-anim-hidden");
        });
      });
    }
    updateAnimationStepBadge();

    if (slide?.transition?.type === "fade") {
      const canvas = container.querySelector(".louvor-stage__canvas");
      if (canvas) {
        canvas.classList.add("louvor-transition-fade");
        canvas.addEventListener(
          "animationend",
          () => {
            canvas.classList.remove("louvor-transition-fade");
          },
          { once: true }
        );
      }
    }
  };

  const stepAnimationForward = () => {
    if (state.animationUsesController) {
      const container = getElement("#slide-preview");
      const playback = getMonitor() || getRenderer();
      const step = container && playback?.stepNextAnimation?.(container);
      if (!step?.advanced) return false;
      state.animationIndex = step.currentClickGroup;
      state.animationFinished = step.finished;
      updateAnimationStepBadge();
      return true;
    }
    if (!state.animationOrder.length) return false;
    if (state.animationIndex >= state.animationOrder.length) return false;
    const id = state.animationOrder[state.animationIndex];
    const elements = state.animationMap[id] || [];
    elements.forEach((el) => el.classList.remove("louvor-anim-hidden"));
    state.animationIndex += 1;
    updateAnimationStepBadge();
    return true;
  };

  const stepAnimationBackward = () => {
    if (state.animationUsesController) {
      if (state.animationIndex <= 0) return false;
      state.animationIndex -= 1;
      state.animationFinished = false;
      const container = getElement("#slide-preview");
      const slides = state.activeSong?.slides || [];
      const slide = slides[state.activeSlideIndex] || null;
      if (container && slide) {
        const payload = buildProjectionPayload(slide, state.animationIndex);
        renderThroughMonitor(container, payload, {
          disableAccessibilityOverlay: false,
          target: "louvores-preview"
        });
      }
      updateAnimationStepBadge();
      return true;
    }
    if (!state.animationOrder.length) return false;
    if (state.animationIndex <= 0) return false;
    state.animationIndex -= 1;
    const id = state.animationOrder[state.animationIndex];
    const elements = state.animationMap[id] || [];
    elements.forEach((el) => el.classList.add("louvor-anim-hidden"));
    updateAnimationStepBadge();
    return true;
  };

  const setQueueRowActive = (row, isActive) => {
    if (!row) return;
    row.classList.toggle("bg-slate-50", isActive);
    const numberEl = row.children[1];
    const titleEl = row.children[2];
    if (numberEl) {
      numberEl.classList.toggle("text-slate-300", !isActive);
      numberEl.classList.toggle("text-brand-crimson", isActive);
    }
    if (titleEl) {
      titleEl.classList.toggle("text-slate-900", isActive);
    }
  };

  const renderQueue = () => {
    const queueList = getElement("#louvor-queue");
    const clearButton = getElement("#queue-clear");
    if (clearButton) {
      clearButton.disabled = !state.queue.length;
    }
    if (!queueList) return;

    if (!state.queue.length) {
      lastQueueSignature = "";
      lastActiveQueueRow = null;
      lastActiveQueueIndex = -1;
      if (state.libraryEmptyReal && !state.library.length) {
        queueList.innerHTML =
          "<div class=\"px-4 py-6 text-center flex flex-col items-center gap-2\"><p class=\"text-xs font-bold text-slate-500 uppercase tracking-widest\">Nenhum louvor importado</p><p class=\"text-xs text-slate-400\">Importe seus hinários ou arquivos de slides para montar a fila do culto.</p><button type=\"button\" data-action=\"open-import-louvores\" class=\"mt-1 px-3 py-1.5 rounded-lg bg-brand-crimson text-white text-xs font-black uppercase tracking-wider\">Importar louvores</button></div>";
      } else {
        queueList.innerHTML = "<div class=\"px-4 py-6 text-xs font-bold text-slate-400 uppercase tracking-widest\">Fila vazia</div>";
      }
      return;
    }

    const sigParts = new Array(state.queue.length);
    for (let i = 0; i < state.queue.length; i += 1) {
      const k = state.queue[i].key;
      sigParts[i] = `${k}:${state.libraryByKey[k]?.title || ""}`;
    }
    const nextSig = sigParts.join("\u0001");
    if (
      nextSig === lastQueueSignature &&
      queueList.dataset.queueSig === nextSig &&
      queueList.children.length === state.queue.length
    ) {
      // O(1) active row highlight update preserves drag-to-reorder DOM without full rebuild.
      const nextRow = queueList.children[state.activeQueueIndex] || null;
      if (lastActiveQueueRow && lastActiveQueueRow !== nextRow) {
        setQueueRowActive(lastActiveQueueRow, false);
      }
      if (nextRow) setQueueRowActive(nextRow, true);
      lastActiveQueueRow = nextRow;
      lastActiveQueueIndex = state.activeQueueIndex;
      return;
    }

    lastQueueSignature = nextSig;
    queueList.dataset.queueSig = nextSig;
    lastActiveQueueRow = null;
    lastActiveQueueIndex = state.activeQueueIndex;
    queueList.textContent = "";
    const frag = document.createDocumentFragment();
    for (let index = 0; index < state.queue.length; index += 1) {
      const entry = state.queue[index];
      const item = state.libraryByKey[entry.key];
      const title = item?.title || "Louvor";
      const number = padNumber(index + 1);
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = "select-queue";
      button.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
      button.dataset.index = String(index);
      button.draggable = false;
      button.className = "queue-sort-row px-4 py-3 border-b border-slate-50 flex items-center gap-3 hover:bg-slate-50 group text-left w-full bg-transparent border-0 appearance-none";

      const grip = document.createElement("i");
      grip.className = "queue-sort-grip ph-bold ph-dots-six-vertical";
      grip.setAttribute("aria-hidden", "true");

      const numberEl = document.createElement("span");
      numberEl.className = "text-xs font-black text-slate-300 group-hover:text-brand-crimson w-8";
      numberEl.textContent = number;

      const titleEl = document.createElement("span");
      titleEl.className = "text-sm font-bold text-slate-800 flex-1";
      titleEl.textContent = title;

      const removeEl = document.createElement("span");
      removeEl.className = "w-8 h-8 rounded-lg inline-flex items-center justify-center text-base font-black text-slate-400 hover:bg-red-100 hover:text-red-700 transition-colors shrink-0";
      removeEl.textContent = "×";
      removeEl.dataset.action = "remove-queue";
      removeEl.dataset.sortExclude = "";
      removeEl.dataset.index = String(index);

      button.append(grip, numberEl, titleEl, removeEl);
      if (index === state.activeQueueIndex) {
        setQueueRowActive(button, true);
        lastActiveQueueRow = button;
      }
      frag.appendChild(button);
    }
    queueList.appendChild(frag);
  };

  const buildSearchResultRow = (song) => {
    const key = buildSongKey(song);
    const row = document.createElement("div");
    row.className = "px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer";
    row.dataset.action = "add-queue";
    row.dataset.key = key;
    const textCol = document.createElement("div");
    textCol.className = "flex flex-col text-left min-w-0";
    const titleEl = document.createElement("span");
    titleEl.className = "text-sm font-bold text-slate-700 truncate";
    titleEl.textContent = song.title || "Louvor";
    const subEl = document.createElement("span");
    subEl.className = "text-sm font-bold uppercase tracking-widest text-slate-400 mt-0.5";
    const code = song.code ? String(song.code) : "";
    const collection = song.collectionName || "";
    subEl.textContent = [code, collection].filter(Boolean).join(" • ");
    textCol.append(titleEl, subEl);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "text-sm font-black text-brand-crimson uppercase tracking-widest shrink-0";
    btn.dataset.action = "add-queue";
    btn.dataset.key = key;
    btn.textContent = "Adicionar";
    row.append(textCol, btn);
    return row;
  };

  const appendSearchResultsChunk = (results) => {
    if (!results) return;
    const total = state.filteredLibrary.length;
    if (searchRenderedCount >= total) return;
    const nextEnd = Math.min(total, searchRenderedCount + SEARCH_RENDER_CHUNK);
    const frag = document.createDocumentFragment();
    for (let i = searchRenderedCount; i < nextEnd; i += 1) {
      frag.appendChild(buildSearchResultRow(state.filteredLibrary[i]));
    }
    const loaderRow = results.querySelector("[data-search-loading]");
    if (loaderRow) results.insertBefore(frag, loaderRow);
    else results.appendChild(frag);
    searchRenderedCount = nextEnd;
  };

  const renderSearchResultsList = (query, loading = false) => {
    const results = getElement("#louvor-search-results");
    if (!results) return;
    if (!query) {
      results.classList.add("hidden");
      results.textContent = "";
      searchRenderedCount = 0;
      return;
    }

    if (!state.filteredLibrary.length) {
      results.classList.remove("hidden");
      searchRenderedCount = 0;
      if (loading) {
        results.innerHTML =
          "<div class=\"px-4 py-3 text-xs font-bold text-slate-400 uppercase tracking-widest\">Buscando...</div>";
      } else if (state.libraryEmptyReal && !state.library.length) {
        results.innerHTML =
          "<div class=\"px-4 py-3 flex items-center justify-between gap-3\"><span class=\"text-xs font-bold text-slate-500\">Nenhum louvor importado na biblioteca.</span><button type=\"button\" data-action=\"open-import-louvores\" class=\"text-xs font-black text-brand-crimson uppercase tracking-wider shrink-0\">Importar louvores</button></div>";
      } else {
        results.innerHTML =
          "<div class=\"px-4 py-3 text-xs font-bold text-slate-400 uppercase tracking-widest\">Nenhum resultado</div>";
      }
      return;
    }

    results.classList.remove("hidden");
    results.textContent = "";
    searchRenderedCount = 0;
    appendSearchResultsChunk(results);
    if (loading) {
      const loadingEl = document.createElement("div");
      loadingEl.dataset.searchLoading = "1";
      loadingEl.className = "px-4 py-2 text-sm font-bold text-slate-400 uppercase tracking-widest";
      loadingEl.textContent = "Refinando na letra...";
      results.appendChild(loadingEl);
    }
    scheduleSongWarmup(state.filteredLibrary.slice(0, 2).map((song) => buildSongKey(song)));
  };

  const renderLibraryList = () => {
    const container = getElement("#editor-library");
    if (!container) return;
    container.innerHTML = state.library
      .map((song) => {
        const key = buildSongKey(song);
        return `
          <button
            type="button"
            class="editor-library-item"
            data-action="add-queue"
            data-key="${escapeHtml(key)}"
          >
            <div class="editor-library-item__icon">
              <i class="ph-bold ph-music-note"></i>
            </div>
            <div class="flex-1 text-left">
              <div class="text-sm font-bold text-slate-700">${escapeHtml(song.title || "Sem título")}</div>
              <div class="text-sm font-bold uppercase tracking-widest text-slate-400">${escapeHtml(song.collectionName || "")}</div>
            </div>
            <span class="text-sm font-black text-brand-crimson uppercase tracking-widest">Adicionar</span>
          </button>
        `;
      })
      .join("");
  };

  /**
   * Filtro local instantâneo sobre título, código, número (ID) e coletânea em memória (< 2ms),
   * complementado pela busca completa em letras via backend com debounce de 120ms.
   */
  const filterLocalLibraryInstant = (query, limit = 30) => {
    const tokens = buildTokenList(query);
    const ranked = [];
    for (let i = 0; i < state.library.length; i += 1) {
      const song = state.library[i];
      if (!song) continue;
      let score = 0;
      const aliases = Array.isArray(song.numberAliases) ? song.numberAliases : [];
      if (aliases.includes(query)) {
        score = 15000;
      } else if (song.search && song.search.includes(query)) {
        score = scoreSongMatch(song, query, tokens) || 9500;
      } else if (tokens.length > 0 && tokens.every((tk) => song.search && song.search.includes(tk))) {
        score = scoreSongMatch(song, query, tokens) || 8500;
      }
      if (score > 0) {
        ranked.push({ song, score });
      }
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked.slice(0, limit).map((entry) => entry.song);
  };

  const renderSearchResults = (query) => {
    if (backendSearchTimer) {
      clearTimeout(backendSearchTimer);
      backendSearchTimer = null;
    }
    const normalized = normalizeQuery(query);
    state.searchQuery = normalized;
    state.searchToken += 1;
    if (!normalized) {
      state.filteredLibrary = [];
      state.searchInProgress = false;
      renderSearchResultsList("");
      return;
    }

    const activeToken = state.searchToken;
    state.filteredLibrary = filterLocalLibraryInstant(normalized, 30);
    const hasBackendSearch = Boolean(
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.search_louvor_library === "function"
    );
    state.searchInProgress = hasBackendSearch;
    renderSearchResultsList(normalized, hasBackendSearch);

    if (hasBackendSearch) {
      backendSearchTimer = setTimeout(() => {
        backendSearchTimer = null;
        if (activeToken !== state.searchToken) return;
        runSearchBackend(normalized, activeToken);
      }, 120);
    }
  };

  const scheduleSearch = (query) => {
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    // Resposta local imediata para título/código/número, com busca de letra completa em 120ms
    renderSearchResults(query);
  };

  const hideSearchResultsDropdown = () => {
    const results = getElement("#louvor-search-results");
    if (results) {
      results.classList.add("hidden");
    }
  };

  const closeSearchResults = () => {
    const louvorSearch = getElement("#louvor-search");
    if (louvorSearch) {
      louvorSearch.value = "";
    }
    renderSearchResults("");
  };

  const persistQueue = () => {
    writeStoredJson(
      "levitaLouvorQueue",
      state.queue.map((entry) => ({ key: entry.key }))
    );
    writeStoredJson("levitaLouvorQueueIndex", state.activeQueueIndex);
  };

  const loadQueue = () => {
    const stored = readStoredJson("levitaLouvorQueue", []);
    const storedIndex = Number(readStoredJson("levitaLouvorQueueIndex", 0));
    if (Array.isArray(stored)) {
      state.queue = stored
        .map((item) => ({ key: item?.key }))
        .filter((item) => item?.key);
    }
    state.activeQueueIndex = Number.isNaN(storedIndex) ? 0 : storedIndex;
    scheduleSongWarmup(state.queue.map((item) => item?.key));
  };

  const getQueueItem = (index) => state.queue[index] || null;

  const reorderQueue = (fromIndex, toIndex) => {
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex) || fromIndex === toIndex) return;
    if (fromIndex < 0 || toIndex < 0) return;
    if (fromIndex >= state.queue.length || toIndex >= state.queue.length) return;
    const prevActiveKey = state.queue[state.activeQueueIndex]?.key || "";
    const [moved] = state.queue.splice(fromIndex, 1);
    state.queue.splice(toIndex, 0, moved);
    if (state.activeQueueIndex === fromIndex) {
      state.activeQueueIndex = toIndex;
    } else if (
      state.activeQueueIndex >= Math.min(fromIndex, toIndex) &&
      state.activeQueueIndex <= Math.max(fromIndex, toIndex)
    ) {
      state.activeQueueIndex += fromIndex < toIndex ? -1 : 1;
    }
    persistQueue();
    renderQueue();
    const nextActiveItem = state.queue[state.activeQueueIndex];
    const nextActiveKey = nextActiveItem?.key || "";
    if (nextActiveItem && (!state.activeSong || nextActiveKey !== prevActiveKey)) {
      loadSong(nextActiveItem);
    }
  };

  let lastSlideStripKey = "";

  const renderLouvorSlideStrip = () => {
    const slideList = getElement("#louvor-slide-list");
    if (!slideList) return;

    const slides = Array.isArray(state.activeSong?.slides) ? state.activeSong.slides : [];
    if (!slides.length) {
      lastSlideStripKey = "";
      lastStripSongRef = null;
      lastStripSlideCount = -1;
      lastActiveSlideThumbIdx = -1;
      lastActiveSlideThumbEl = null;
      delete slideList.dataset.slideStripKey;
      slideList.textContent = "";
      return;
    }

    const currentIndex = Math.max(0, Number(state.activeSlideIndex || 0));
    const isSameRenderedSong =
      lastStripSongRef === state.activeSong &&
      lastStripSlideCount === slides.length &&
      lastSlideStripKey &&
      slideList.dataset.slideStripKey === lastSlideStripKey &&
      slideList.children.length === slides.length;

    if (isSameRenderedSong) {
      // O(1) active thumb toggle without iterating every thumbnail node.
      const nextEl = slideList.children[currentIndex] || null;
      if (lastActiveSlideThumbEl && lastActiveSlideThumbEl !== nextEl) {
        lastActiveSlideThumbEl.classList.remove("louvor-slide-thumb--active");
        lastActiveSlideThumbEl.setAttribute("aria-current", "false");
      }
      if (nextEl) {
        nextEl.classList.add("louvor-slide-thumb--active");
        nextEl.setAttribute("aria-current", "true");
        nextEl.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
      }
      lastActiveSlideThumbIdx = currentIndex;
      lastActiveSlideThumbEl = nextEl;
      return;
    }

    const songKey = String(state.activeSong?.id || state.activeSong?.file || state.activeSong?.title || "");
    const stripKey = `${songKey}::${slides.length}::${String(slides[0]?.plainText || "").slice(0, 32)}`;
    lastSlideStripKey = stripKey;
    lastStripSongRef = state.activeSong;
    lastStripSlideCount = slides.length;
    lastActiveSlideThumbIdx = currentIndex;
    lastActiveSlideThumbEl = null;
    slideList.dataset.slideStripKey = stripKey;
    slideList.textContent = "";
    const frag = document.createDocumentFragment();
    for (let idx = 0; idx < slides.length; idx += 1) {
      const slide = slides[idx];
      const isActive = idx === currentIndex;
      const isLast = idx === slides.length - 1;
      const num = padNumber(idx + 1);
      const rawSnippet = String(slide?.plainText || slide?.text || "").trim();
      const snippet = rawSnippet.replace(/\s+/g, " ").slice(0, 75) || `Slide ${num}`;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = isActive ? "louvor-slide-thumb louvor-slide-thumb--active" : "louvor-slide-thumb";
      btn.dataset.action = "select-slide";
      btn.dataset.slideIndex = String(idx);
      btn.setAttribute("aria-label", `Slide ${num}`);
      btn.setAttribute("aria-current", isActive ? "true" : "false");

      const header = document.createElement("div");
      header.className = "louvor-slide-thumb__header";
      const numSpan = document.createElement("span");
      numSpan.className = "louvor-slide-thumb__num";
      numSpan.textContent = num;
      header.appendChild(numSpan);
      if (isLast) {
        const endSpan = document.createElement("span");
        endSpan.className = "louvor-slide-thumb__end";
        endSpan.innerHTML = '<i class="ph-bold ph-flag-checkered"></i> FIM';
        header.appendChild(endSpan);
      }

      const textDiv = document.createElement("div");
      textDiv.className = "louvor-slide-thumb__text";
      textDiv.textContent = snippet;

      btn.append(header, textDiv);
      frag.appendChild(btn);
      if (isActive) lastActiveSlideThumbEl = btn;
    }
    slideList.appendChild(frag);
    if (lastActiveSlideThumbEl) {
      lastActiveSlideThumbEl.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
    }
  };

  const updateDisplay = () => {
    const louvorTitle = getElement("#louvor-title");
    const louvorCount = getElement("#louvor-count");
    const slidePreview = getElement("#slide-preview");
    const nextPreview = getElement("#next-preview");
    const editCurrentBtn = getElement("#louvor-edit-current-btn");
    if (editCurrentBtn) {
      editCurrentBtn.disabled = !state.activeSong;
    }

    state.animationOrder = [];
    state.animationIndex = 0;
    state.animationFinished = false;
    state.animationMaxSteps = 0;
    state.animationUsesController = false;
    state.animationMap = {};
    updateAnimationStepBadge();

    syncSlidePreviewSize();

    if (!state.activeSong) {
      stopLevitaPlusMediaEngine();
      state.activeAccessibilityTrack = null;
      state.accessibilityWarning = "";
      state.currentProjectionPayload = null;
      state.levitaPlusSessionKey = "";
      state.levitaPlusStepKey = "";
      state.levitaPlusShowIntroTitle = false;
      clearPendingProjectionUpdate();
      lastProjectionPayloadKey = "";
      updateAccessibilityWarning();
      if (louvorTitle) {
        louvorTitle.textContent =
          state.libraryEmptyReal && !state.library.length
            ? "Nenhum louvor importado"
            : "Sem louvor";
      }
      getElement("#louvor-preview-frame")?.setLyrics?.("");
      if (louvorCount) louvorCount.textContent = "00 / 00";
      if (slidePreview) {
        if (state.libraryEmptyReal && !state.library.length) {
          const monitor = getMonitor();
          if (monitor && typeof monitor.clear === "function") monitor.clear(slidePreview);
          slidePreview.innerHTML =
            "<div class=\"h-full w-full flex flex-col items-center justify-center p-6 text-center bg-slate-900/95 text-white gap-3\">" +
            "<i class=\"ph-bold ph-music-notes-plus text-4xl text-brand-crimson\"></i>" +
            "<h3 class=\"text-lg font-black uppercase tracking-wide\">Biblioteca de louvores vazia</h3>" +
            "<p class=\"text-sm text-slate-300 max-w-md\">Importe hinários ou arquivos (.pptx, .odp, .pdf, .musicxml, .mxl, .abc) para pesquisar, montar a fila e projetar no culto.</p>" +
            "<button type=\"button\" data-action=\"open-import-louvores\" class=\"mt-1 px-5 py-2.5 rounded-xl bg-brand-crimson text-white text-xs font-black uppercase tracking-widest hover:opacity-90\">Importar louvores</button>" +
            "</div>";
        } else {
          const reader = ensureLouvorReader();
          const viewport = measureViewport(slidePreview);
          const blankPayload = reader
            ? reader.getBlankPayload({
                key: "louvor-theme-blank",
                revision: `${normalizeLouvorMode(state.renderMode)}::${getThemeHref() || ""}`,
                target: "preview",
                viewport,
                build: () => buildBlankProjectionPayload({ mode: state.renderMode, target: "preview", viewport })
              })
            : buildBlankProjectionPayload({ mode: state.renderMode, target: "preview", viewport });
          if (blankPayload) {
            renderThroughMonitor(slidePreview, blankPayload, {
              disableAccessibilityOverlay: true,
              target: "louvores-preview"
            });
          } else {
            slidePreview.innerHTML = "";
          }
        }
      }
      if (nextPreview) nextPreview.innerHTML = "";
      renderLouvorSlideStrip();
      sendProjectionUpdate();
      return;
    }

    const slides = state.activeSong.slides || [];
    const slideCount = slides.length || state.activeSong.slideCount || 0;
    const currentIndex = Math.min(state.activeSlideIndex, Math.max(slideCount - 1, 0));
    const currentSlide = slides[currentIndex];
    const nextSlide = slides[currentIndex + 1];
    const effectiveMode = getEffectiveRenderMode();
    getElement("#louvor-anim-click-toggle")?.classList.toggle("hidden", effectiveMode !== "slide");
    const queueKey = state.queue[state.activeQueueIndex]?.key || "";
    if (queueKey) {
      primeReaderSong(queueKey, state.activeSong, effectiveMode, 5);
    }

    let levitaPlusStep = { index: 0, count: 1, phrase: "", isFinal: false, finalWord: "" };
    let levitaPlusSessionKey = "";
    let levitaPlusStepKey = "";
    let currentFrame = null;
    if (effectiveMode === "levita+") {
      currentFrame = getReaderFrameForSelection(
        state.activeSong,
        currentIndex,
        state.levitaPlusStepIndex,
        effectiveMode,
        true
      );
      levitaPlusStep =
        currentFrame?.levitaPlusStep || getCurrentLevitaPlusStep(currentSlide);
      state.levitaPlusStepIndex = levitaPlusStep.index;
      state.levitaPlusStepCount = levitaPlusStep.count;
      state.levitaPlusCurrentPhrase = levitaPlusStep.phrase;
      levitaPlusSessionKey = `${queueKey}::${state.activeSong?.title || ""}`;
      levitaPlusStepKey = `${levitaPlusSessionKey}::${currentIndex}::${levitaPlusStep.index}`;
    } else {
      state.levitaPlusStepIndex = 0;
      state.levitaPlusStepCount = 1;
      state.levitaPlusCurrentPhrase = "";
      levitaPlusSessionKey = "";
      levitaPlusStepKey = "";
    }
    state.levitaPlusSessionKey = levitaPlusSessionKey;
    state.levitaPlusStepKey = levitaPlusStepKey;
    state.levitaPlusShowIntroTitle = false;

    const nextSyncKey =
      effectiveMode === "levita+"
        ? `${queueKey}::${currentIndex}::${levitaPlusStep.index}`
        : `${queueKey}::${currentIndex}`;
    if (state.slideSyncKey !== nextSyncKey) {
      state.slideSyncKey = nextSyncKey;
      state.slideStartedAtMs = Date.now();
    } else if (!Number.isFinite(state.slideStartedAtMs) || state.slideStartedAtMs <= 0) {
      state.slideStartedAtMs = Date.now();
    }

    if (louvorTitle) louvorTitle.textContent = state.activeSong.title || "Louvor";
    resolveAccessibilityTrackForSong();
    if (louvorCount) {
      const progress = effectiveMode === "levita+" ? ` · ${levitaPlusStep.index + 1}/${levitaPlusStep.count}` : "";
      louvorCount.textContent = `${padNumber(currentIndex + 1)} / ${padNumber(slideCount)}${progress}`;
    }

    const currentPointer = buildReaderPointer(
      currentIndex,
      effectiveMode === "levita+" ? levitaPlusStep.index : 0
    );
    if (!currentFrame) {
      currentFrame = getReaderFrameForSelection(
        state.activeSong,
        currentPointer.slideIndex,
        currentPointer.stepIndex,
        effectiveMode,
        true
      );
    }
    if (effectiveMode === "levita+") {
      syncLevitaPlusMediaEngineWithFrame(currentFrame);
    } else {
      stopLevitaPlusMediaEngine();
    }
    const previewViewport = slidePreview ? measureViewport(slidePreview) : { width: 0, height: 0 };
    const mediaSyncCacheKey =
      effectiveMode === "levita+"
        ? String(state.levitaPlusMediaSyncKey || "media-sync:none")
        : "media-sync:off";
    const currentPayload =
      currentFrame && slidePreview
        ? ensureLouvorReader()?.getPayload({
            key: queueKey,
            song: state.activeSong,
            revision: buildReaderRevision(state.activeSong, effectiveMode),
            context: {
              mode: effectiveMode,
              cacheKey: `${effectiveMode}::preview::${previewViewport.width}x${previewViewport.height}::${state.slideSyncKey || ""}::${mediaSyncCacheKey}`
            },
            target: "preview",
            viewport: previewViewport,
            pointer: currentPointer,
            immediate: true
          })
        : null;

    if (slidePreview) {
      if (currentSlide) {
        const payloadForPreview =
          currentPayload ||
          buildProjectionPayload(currentSlide, null, {
            mode: effectiveMode,
            levitaPlusStep: effectiveMode === "levita+" ? levitaPlusStep : null,
            mediaPlan: effectiveMode === "levita+" ? currentFrame?.mediaPlan || null : null
          });
        state.currentProjectionPayload = payloadForPreview;
        if (effectiveMode === "levita") {
          renderLevitaSlide(currentSlide, payloadForPreview);
        } else if (effectiveMode === "levita+") {
          renderLevitaPlusSlide(currentSlide, payloadForPreview);
        } else {
          renderSlide(currentSlide, payloadForPreview);
          preloadSongImages(state.activeSong, currentIndex, 8, false);
        }
        warmReaderAroundPointer(state.activeSong, effectiveMode, currentPointer, slidePreview);
      } else {
        state.currentProjectionPayload = null;
        if (state.songLoadError) {
          slidePreview.innerHTML = `<div class="h-full w-full flex flex-col items-center justify-center p-6 text-center"><span class="text-sm font-black uppercase tracking-widest text-red-400">Erro ao carregar louvor</span><span class="text-xs font-semibold text-slate-300 mt-2">${escapeHtml(
            state.songLoadError
          )}</span></div>`;
        } else {
          slidePreview.innerHTML = formatSlideText("");
        }
      }
    }
    const readingText = String(currentFrame?.previewText || currentSlide?.plainText || "").trim();
    const readingParagraphs = effectiveMode === "levita"
      ? getLevitaSlideData(currentSlide).richParagraphs
      : effectiveMode === "slide" && currentSlide?.objects?.flatMap(obj =>
          obj?.type === "text" && obj.role !== "nav" && obj.meta?.textRole !== "decoration"
            ? obj.text?.paragraphs || [] : []);
    getElement("#louvor-preview-frame")?.setLyrics?.(readingText, readingParagraphs, state.activeSong?.format === "compact");
    if (nextPreview) {
      const reader = ensureLouvorReader();
      const nextFrame = reader
        ? reader.getFrameAtOffset({
            key: queueKey,
            song: state.activeSong,
            revision: buildReaderRevision(state.activeSong, effectiveMode),
            context: { mode: effectiveMode },
            pointer: currentPointer,
            offset: 1,
            immediate: true
          })
        : null;
      let nextRawText = "";
      if (effectiveMode === "levita") {
        nextRawText = String(nextFrame?.previewText || "");
        nextPreview.style.textAlign = "left";
      } else if (effectiveMode === "levita+") {
        nextRawText = nextFrame?.id === currentFrame?.id ? "" : String(nextFrame?.previewText || "");
        nextPreview.style.textAlign = "center";
      } else {
        nextRawText = String(nextFrame?.previewText || nextSlide?.plainText || "");
        nextPreview.style.textAlign = "center";
      }

      const isFinalSlide =
        slideCount > 0 &&
        currentIndex >= slideCount - 1 &&
        (effectiveMode !== "levita+" || levitaPlusStep.index >= levitaPlusStep.count - 1);

      if (slideCount > 0 && !nextRawText.trim() && isFinalSlide) {
        nextPreview.innerHTML = `<span class="next-preview-end"><i class="ph-bold ph-flag-checkered"></i> FIM</span>`;
      } else {
        nextPreview.innerHTML = formatSlideText(nextRawText);
      }
    }

    renderLouvorSlideStrip();
    sendProjectionUpdate();
  };

  let loadRevision = 0;
  const loadSong = async (queueItem) => {
    const revision = ++loadRevision;
    state.songLoadError = "";
    if (!queueItem) {
      state.activeSong = null;
      state.levitaPlusStepIndex = 0;
      state.levitaPlusStepCount = 1;
      state.levitaPlusCurrentPhrase = "";
      updateDisplay();
      return;
    }
    const item = state.libraryByKey[queueItem.key];
    if (!item) {
      state.activeSong = null;
      state.levitaPlusStepIndex = 0;
      state.levitaPlusStepCount = 1;
      state.levitaPlusCurrentPhrase = "";
      updateDisplay();
      return;
    }

    const scheduleNextQueuedSongWarmup = () => {
      const nextItem = state.queue[state.activeQueueIndex + 1];
      if (nextItem?.key && !getCachedSong(nextItem.key) && !state.songWarmups[nextItem.key]) {
        scheduleSongWarmup([nextItem.key]);
      }
    };

    const cacheKey = queueItem.key;
    const cached = getCachedSong(cacheKey);
    if (cached) {
      if (!cached.slideSize) {
        cached.slideSize = resolveSlideSize(cached.slides || [], item.slideSize || null);
      }
      state.activeSong = cached;
      state.assetBase = cached.assetBase || "";
      state.slideSize = cached.slideSize || item.slideSize || null;
      state.levitaPlusStepIndex = 0;
      state.levitaPlusStepCount = 1;
      state.levitaPlusCurrentPhrase = "";
      updateDisplay();
      scheduleNextQueuedSongWarmup();
      return;
    }

    if (window.pywebview && window.pywebview.api && window.pywebview.api.load_louvor_song) {
      try {
        const song = await window.pywebview.api.load_louvor_song(item.collectionId, item.file);
        if (revision !== loadRevision) return;
        if (song && Array.isArray(song.slides) && song.slides.length > 0) {
          const merged = cacheSongPayload(cacheKey, item, song);
          state.activeSong = merged;
          state.assetBase = merged.assetBase || "";
          state.slideSize = merged.slideSize || item.slideSize || null;
          state.levitaPlusStepIndex = 0;
          state.levitaPlusStepCount = 1;
          state.levitaPlusCurrentPhrase = "";
          updateDisplay();
          scheduleNextQueuedSongWarmup();
          return;
        }
        state.songLoadError = "O louvor selecionado não possui slides válidos.";
      } catch (error) {
        if (revision !== loadRevision) return;
        console.error("[LevitaLouvores] Falha ao carregar louvor:", item.collectionId, item.file, error);
        state.songLoadError =
          error?.message || "Falha ao carregar os slides deste louvor no servidor local.";
      }
    }

    state.activeSong = {
      title: item.title,
      slideCount: item.slideCount || 0,
      slides: []
    };
    state.assetBase = item.assetBase || "";
    state.slideSize = item.slideSize || null;
    state.levitaPlusStepIndex = 0;
    state.levitaPlusStepCount = 1;
    state.levitaPlusCurrentPhrase = "";
    updateDisplay();
  };

  const handleLouvorUpdated = async (event) => {
    const detail = event?.detail || {};
    const collectionId = detail.collectionId;
    const file = detail.file;
    if (!collectionId || !file) return;
    const key = `${collectionId}::${file}`;
    deleteCachedSong(key);
    ensureLouvorReader()?.invalidateSong(key);
    // Salvar só a posição da chave não altera o texto da letra.
    // Invalidar também a deduplicação de envios com texto idêntico.
    lastProjectionPayloadKey = "";
    if (!state.libraryByKey[key]) {
      await loadLibrary();
    }
    if (state.queue[state.activeQueueIndex]?.key === key) {
      const prevSlideIndex = state.activeSlideIndex;
      const selected = state.queue[state.activeQueueIndex];
      await loadSong(selected);
      if (selected !== state.queue[state.activeQueueIndex]) return;
      state.activeSlideIndex = Math.max(
        0,
        Math.min(prevSlideIndex, Math.max(0, (state.activeSong?.slides?.length || 1) - 1))
      );
      updateDisplay();
      return;
    }
    updateDisplay();
  };

  const selectQueueIndex = (index) => {
    const bounded = Math.max(0, Math.min(index, state.queue.length - 1));
    state.activeQueueIndex = bounded;
    state.activeSlideIndex = 0;
    state.levitaPlusStepIndex = 0;
    state.levitaPlusStepCount = 1;
    state.levitaPlusCurrentPhrase = "";
    state.slideSyncKey = "";
    state.slideStartedAtMs = 0;
    persistQueue();
    renderQueue();
    loadSong(getQueueItem(bounded));
  };

  const addToQueue = (key) => {
    if (!key || !state.libraryByKey[key]) return;
    state.queue.push({ key });
    persistQueue();
    renderQueue();
    scheduleSongWarmup([key]);
    if (state.queue.length === 1) {
      selectQueueIndex(0);
    }
  };

  const removeFromQueue = (index) => {
    if (index < 0 || index >= state.queue.length) return;
    state.queue.splice(index, 1);
    if (state.activeQueueIndex >= state.queue.length) {
      state.activeQueueIndex = Math.max(state.queue.length - 1, 0);
    }
    persistQueue();
    renderQueue();
    loadSong(getQueueItem(state.activeQueueIndex));
  };

  const clearQueue = async () => {
    if (!state.queue.length) return;
    const confirmed = window.LevitaConfirmModal?.confirm
      ? await window.LevitaConfirmModal.confirm({
          title: "Limpar fila",
          message: "Tem certeza que deseja remover todos os louvores da fila?",
          confirmLabel: "Limpar",
          cancelLabel: "Cancelar",
          danger: true,
        })
      : false;
    if (!confirmed) return;
    loadRevision++;
    state.queue = [];
    state.activeQueueIndex = 0;
    state.activeSlideIndex = 0;
    state.levitaPlusStepIndex = 0;
    state.levitaPlusStepCount = 1;
    state.levitaPlusCurrentPhrase = "";
    state.slideSyncKey = "";
    state.slideStartedAtMs = 0;
    persistQueue();
    renderQueue();
    state.activeSong = null;
    updateDisplay();
  };

  const moveQueueSelection = (direction) => {
    if (!state.queue.length) return;
    selectQueueIndex(state.activeQueueIndex + direction);
  };

  const moveSlide = (direction) => {
    if (!state.activeSong) return;
    const effectiveMode = getEffectiveRenderMode();
    if (effectiveMode === "levita+") {
      const queueKey = state.queue[state.activeQueueIndex]?.key || "";
      const reader = ensureLouvorReader();
      const nextFrame = reader
        ? reader.getFrameAtOffset({
            key: queueKey,
            song: state.activeSong,
            revision: buildReaderRevision(state.activeSong, effectiveMode),
            context: { mode: effectiveMode },
            pointer: buildReaderPointer(state.activeSlideIndex, state.levitaPlusStepIndex),
            offset: direction > 0 ? 1 : -1,
            immediate: true
          })
        : null;
      if (!nextFrame) return;
      state.activeSlideIndex = Math.max(0, Number(nextFrame.slideIndex || 0));
      state.levitaPlusStepIndex = Math.max(0, Number(nextFrame.stepIndex || 0));
      state.slideSyncKey = "";
      updateDisplay();
      return;
    }

    if (effectiveMode !== "levita+") {
      if (direction > 0 && stepAnimationForward()) {
        sendProjectionUpdate();
        return;
      }
      if (direction < 0 && stepAnimationBackward()) {
        sendProjectionUpdate();
        return;
      }
    }
    const slides = state.activeSong.slides || [];
    const maxIndex = Math.max(slides.length - 1, 0);
    const nextIndex = Math.min(maxIndex, Math.max(0, state.activeSlideIndex + direction));
    state.activeSlideIndex = nextIndex;
    state.levitaPlusStepIndex = 0;
    state.levitaPlusStepCount = 1;
    state.levitaPlusCurrentPhrase = "";
    state.slideSyncKey = "";
    updateDisplay();
  };

  const showLouvorTapHint = (container, direction) => {
    if (!container) return;
    if (window.LevitaStageNavHint?.show) {
      window.LevitaStageNavHint.show(container, direction);
      return;
    }
    const sideClass = direction > 0 ? "levita-stage-nav-hint--next" : "levita-stage-nav-hint--prev";
    container.querySelectorAll(`.levita-stage-nav-hint.${sideClass}`).forEach((el) => el.remove());
    const hint = document.createElement("div");
    hint.className = `levita-stage-nav-hint ${sideClass}`;
    hint.innerHTML = `<i class="ph-bold ${direction > 0 ? "ph-caret-right" : "ph-caret-left"}"></i>`;
    container.appendChild(hint);
    hint.addEventListener(
      "animationend",
      () => {
        hint.remove();
      },
      { once: true }
    );
  };

  const isInputFocused = () => {
    const active = document.activeElement;
    if (!active) return false;
    return (
      active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "SELECT" ||
      Boolean(active.isContentEditable)
    );
  };

  const handleProjectionToggle = projection.toggle;

  let mountRevision = 0;
  const init = async ({ root, app }) => {
    const mount = ++mountRevision;
    rootRef = root;
    appRef = app || window.LevitaApp || null;
    if (appRef && typeof appRef.getAccessibilityState === "function") {
      state.accessibility = normalizeAccessibilityState(appRef.getAccessibilityState());
    } else {
      state.accessibility = normalizeAccessibilityState({
        enabled: getStoredValue("levitaAccessibilityEnabled") === "1",
        mode: getStoredValue("levitaAccessibilityMode") || "hybrid",
        bpm: getStoredValue("levitaAccessibilityBpm") || 60,
        maxRate: getStoredValue("levitaAccessibilityMaxRate") || 1.8,
        signPackId: getStoredValue("levitaAccessibilitySignPack") || "bzs",
        showGlossCaption: getStoredValue("levitaAccessibilityGlossCaption") !== "0"
      });
    }
    state.renderMode = normalizeLouvorMode(
      app && typeof app.getLouvorRenderMode === "function"
        ? app.getLouvorRenderMode()
        : getStoredLouvorMode()
    );
    ensureLouvorReader()?.getBlankPayload({
      key: "louvor-theme-blank",
      revision: `${state.renderMode}::${getThemeHref() || ""}`,
      target: "preview",
      viewport: { width: 1280, height: 720 },
      build: () => buildBlankProjectionPayload({ mode: state.renderMode, target: "preview" })
    });

    state.quickSignShown = Boolean(state.accessibility?.enabled);

    const syncQuickSignBtnUI = () => {
      const quickBtn = getElement("#louvor-quick-sign-toggle");
      if (!quickBtn) return;
      const active = Boolean(state.accessibility?.enabled);
      if (active) state.quickSignShown = true;
      const visible = Boolean(active || state.quickSignShown);
      quickBtn.classList.toggle("hidden", !visible);
      quickBtn.style.display = visible ? "" : "none";
      quickBtn.classList.toggle("bg-brand-crimson", active);
      quickBtn.classList.toggle("text-white", active);
      quickBtn.classList.toggle("border-brand-crimson", active);
      quickBtn.classList.toggle("bg-white", !active);
      quickBtn.classList.toggle("text-slate-600", !active);
      quickBtn.setAttribute("aria-pressed", active ? "true" : "false");
    };

      if (appRef && typeof appRef.onAccessibilityChanged === "function") {
        accessibilityUnsubscribe = appRef.onAccessibilityChanged((value) => {
          const wasEnabled = state.accessibility.enabled;
          state.accessibility = normalizeAccessibilityState(value);
          syncQuickSignBtnUI();
          resolveAccessibilityTrackForSong();
          if (wasEnabled !== state.accessibility.enabled && state.activeSong) updateDisplay();
          else sendProjectionUpdate();
        });
      }

      accessibilityTracksHandler = (event) => {
        const tracks = event?.detail?.tracks;
        if (Array.isArray(tracks)) {
          state.accessibilityTracks = tracks.filter(hasTrackMedia);
          resolveAccessibilityTrackForSong();
          sendProjectionUpdate();
          return;
        }
        loadAccessibilityTracks();
      };
      window.addEventListener("levitaAccessibilityTracksChanged", accessibilityTracksHandler);

    if (app && typeof app.onLouvorRenderModeChanged === "function") {
      louvorModeUnsubscribe = app.onLouvorRenderModeChanged((mode) => {
        state.renderMode = normalizeLouvorMode(mode);
        ensureLouvorReader()?.getBlankPayload({
          key: "louvor-theme-blank",
          revision: `${state.renderMode}::${getThemeHref() || ""}`,
          target: "preview",
          viewport: { width: 1280, height: 720 },
          build: () => buildBlankProjectionPayload({ mode: state.renderMode, target: "preview" })
        });
        updateDisplay();
      });
    } else {
      louvorModeHandler = (event) => {
        const mode = event?.detail?.mode;
        state.renderMode = normalizeLouvorMode(mode);
        ensureLouvorReader()?.getBlankPayload({
          key: "louvor-theme-blank",
          revision: `${state.renderMode}::${getThemeHref() || ""}`,
          target: "preview",
          viewport: { width: 1280, height: 720 },
          build: () => buildBlankProjectionPayload({ mode: state.renderMode, target: "preview" })
        });
        updateDisplay();
      };
      window.addEventListener("levitaLouvorModeChanged", louvorModeHandler);
    }

    const louvorSearch = getElement("#louvor-search");
    const louvorSearchBtn = getElement("#louvor-search-btn");
    if (louvorSearch) {
      searchHandler = (event) => {
        const value = event.target.value || "";
        scheduleSearch(value);
      };
      louvorSearch.addEventListener("input", searchHandler);
      louvorSearch.addEventListener("focus", scheduleLyricsIndexLoad);

      searchKeyHandler = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          hideSearchResultsDropdown();
          louvorSearch.blur();
          return;
        }
        if (event.key === "Enter" && state.filteredLibrary.length) {
          const first = state.filteredLibrary[0];
          addToQueue(buildSongKey(first));
          louvorSearch.value = "";
          renderSearchResults("");
        }
      };
      louvorSearch.addEventListener("keydown", searchKeyHandler);
    }
    if (louvorSearchBtn) {
      searchBtnHandler = () => {
        if (louvorSearch) {
          louvorSearch.focus();
          const val = louvorSearch.value || "";
          if (val.trim()) {
            renderSearchResults(val);
          } else if (state.libraryEmptyReal && !state.library.length) {
            state.filteredLibrary = [];
            renderSearchResultsList(" ", false);
          }
        }
      };
      louvorSearchBtn.addEventListener("click", searchBtnHandler);
    }
    searchDocKeyHandler = (event) => {
      if (event.key === "Escape") {
        const results = getElement("#louvor-search-results");
        if (results && !results.classList.contains("hidden")) {
          hideSearchResultsDropdown();
        }
      }
    };
    document.addEventListener("keydown", searchDocKeyHandler);
    const resultsEl = getElement("#louvor-search-results");
    if (resultsEl) {
      searchResultsEl = resultsEl;
      searchResultsScrollHandler = () => {
        if (searchRenderedCount >= state.filteredLibrary.length) return;
        if (resultsEl.scrollTop + resultsEl.clientHeight >= resultsEl.scrollHeight - 120) {
          appendSearchResultsChunk(resultsEl);
        }
      };
      resultsEl.addEventListener("scroll", searchResultsScrollHandler, { passive: true });
    }
    searchDocPointerHandler = (event) => {
      const results = getElement("#louvor-search-results");
      if (!results || results.classList.contains("hidden")) return;
      if (
        event.target.closest("#louvor-search-results") ||
        event.target.closest("#louvor-search") ||
        event.target.closest("#louvor-search-btn")
      ) {
        return;
      }
      hideSearchResultsDropdown();
    };
    document.addEventListener("pointerdown", searchDocPointerHandler);

    state.searchInLyrics = true;

    const projectButton = getElement("#btn-project");
    if (projectButton) {
      projectButton.addEventListener("click", handleProjectionToggle);
    }

    const slidePreview = getElement("#slide-preview");
    const slideFrame = getElement("#louvor-preview-frame") || slidePreview;
    window.LevitaTouch.attach(slideFrame, moveSlide, "Fila");
    slidePointerTarget = slideFrame;
    if (slideFrame) {
      slidePointerHandler = (event) => {
        if (!event || event.button !== 0) return;
        if (event.target.closest("button, a, input, select, textarea, [data-action]")) return;
        const rect = slideFrame.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const direction = x >= rect.width / 2 ? 1 : -1;
        showLouvorTapHint(slideFrame, direction);
        moveSlide(direction);
      };
      slideWheelHandler = (event) => {
        if (!event) return;
        if (Math.abs(event.deltaY) < 5) return;
        event.preventDefault();
        moveSlide(event.deltaY > 0 ? 1 : -1);
      };
      slideFrame.addEventListener("pointerdown", slidePointerHandler);
      slideFrame.addEventListener("wheel", slideWheelHandler, { passive: false });
    }

    const slideList = getElement("#louvor-slide-list");
    if (slideList) {
      slideListWheelHandler = (event) => {
        if (!event) return;
        if (Math.abs(event.deltaY) < 2 && Math.abs(event.deltaX) < 2) return;
        event.preventDefault();
        slideList.scrollLeft += (event.deltaY || event.deltaX);
      };
      slideList.addEventListener("wheel", slideListWheelHandler, { passive: false });
    }

    actionHandler = async (event) => {
      const actionButton = event.target.closest("[data-action]");
      if (!actionButton) return;
      const action = actionButton.dataset.action;

      if (action === "select-slide") {
        const slideIdx = Number(actionButton.dataset.slideIndex);
        if (!Number.isNaN(slideIdx) && slideIdx >= 0) {
          state.activeSlideIndex = slideIdx;
          state.levitaPlusStepIndex = 0;
          updateDisplay();
        }
        return;
      }
      if (action === "open-import-louvores") {
        if (window.pywebview?.api?.open_import_louvores) {
          window.pywebview.api.open_import_louvores();
        } else if (appRef && typeof appRef.openPage === "function") {
          appRef.openPage("configuracoes");
        }
        return;
      }
      if (action === "edit-current-slide") {
        if (!state.activeSong) return;
        const queueItem = getQueueItem(state.activeQueueIndex);
        const libItem = queueItem?.key ? state.libraryByKey[queueItem.key] : null;
        const keyParts = String(queueItem?.key || "").split("::");
        const collectionId =
          state.activeSong?.collectionId ||
          libItem?.collectionId ||
          queueItem?.collectionId ||
          keyParts[0] ||
          "";
        const file =
          state.activeSong?.file ||
          libItem?.file ||
          queueItem?.file ||
          keyParts.slice(1).join("::") ||
          "";
        if (!collectionId || !file) return;
        const slideIndex = Math.max(0, Number(state.activeSlideIndex || 0));
        window.pywebview?.api?.open_louvor_editor?.(collectionId, file, slideIndex);
        return;
      }
      if (action === "toggle-freeze") {
        const nextFrozen = !state.projectionFrozen;
        emitProjectionFrozen(nextFrozen);
        return;
      }
      if (action === "add-queue") {
        const key = actionButton.dataset.key;
        if (key) {
          addToQueue(key);
          closeSearchResults();
        }
      }
      if (action === "select-queue") {
        const index = Number(actionButton.dataset.index);
        if (!Number.isNaN(index)) selectQueueIndex(index);
      }
      if (action === "remove-queue") {
        const index = Number(actionButton.dataset.index);
        if (!Number.isNaN(index)) removeFromQueue(index);
      }
    };
    rootRef.addEventListener("click", actionHandler);

    const queueList = getElement("#louvor-queue");
    if (queueList) {
      window.LevitaShared.bindPointerSort(queueList, {
        item: ".queue-sort-row",
        grip: ".queue-sort-grip",
        onDrop: (source, target, after) => {
          const from = Number(source.dataset.index);
          const slot = Number(target.dataset.index) + Number(after);
          reorderQueue(from, slot > from ? slot - 1 : slot);
        }
      });
      queueKeydownHandler = (event) => {
        if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        const row = event.target.closest(".queue-sort-row");
        if (!row) return;
        event.preventDefault();
        const from = Number(row.dataset.index);
        const to = from + (event.key === "ArrowUp" ? -1 : 1);
        reorderQueue(from, to);
        queueList.children[to]?.focus();
      };
      queueList.addEventListener("keydown", queueKeydownHandler);
    }

    const clearButton = getElement("#queue-clear");
    if (clearButton) {
      clearButton.addEventListener("click", clearQueue);
    }

    keydownHandler = (event) => {
      if (document.querySelector(".levita-confirm-backdrop, #levita-onboarding, dialog[open]")) return;
      if (isInputFocused() || event.ctrlKey || event.metaKey) return;
      if (event.altKey) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          moveQueueSelection(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          moveQueueSelection(-1);
        }
        return;
      }

      const isSpaceOnButton = event.key === " " && document.activeElement?.tagName === "BUTTON";
      if (
        event.key === "ArrowRight" ||
        event.key === "ArrowDown" ||
        event.key === "PageDown" ||
        event.key === "d" ||
        event.key === "D" ||
        event.key === "s" ||
        event.key === "S" ||
        (event.key === " " && !isSpaceOnButton)
      ) {
        event.preventDefault();
        moveSlide(1);
        showLouvorTapHint(getElement("#louvor-preview-frame") || getElement("#slide-preview"), 1);
        return;
      }

      if (
        event.key === "ArrowLeft" ||
        event.key === "ArrowUp" ||
        event.key === "PageUp" ||
        event.key === "a" ||
        event.key === "A" ||
        event.key === "w" ||
        event.key === "W"
      ) {
        event.preventDefault();
        moveSlide(-1);
        showLouvorTapHint(getElement("#louvor-preview-frame") || getElement("#slide-preview"), -1);
      }
    };
    document.addEventListener("keydown", keydownHandler);

    const schedulePreviewSizeSync = () => {
      if (previewResizeRaf) return;
      previewResizeRaf = requestAnimationFrame(() => {
        previewResizeRaf = 0;
        if (rootRef) syncSlidePreviewSize();
      });
    };
    resizeHandler = schedulePreviewSizeSync;
    // A caixa do palco também muda sem a janela mudar (celular: barra que dobra,
    // fila aberta, troca entre letra e slide); sem isto o slide ficava do tamanho antigo.
    const previewHost = getElement("#slide-preview")?.parentElement;
    if (previewHost && typeof ResizeObserver === "function") {
      previewHostObserver?.disconnect();
      previewHostObserver = new ResizeObserver(schedulePreviewSizeSync);
      previewHostObserver.observe(previewHost);
    }
    window.addEventListener("resize", resizeHandler, { passive: true });

    const apiReady =
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.list_louvor_collections === "function";

    const previousKey = getQueueItem(state.activeQueueIndex)?.key;
    await Promise.all([loadLibrary(), loadAccessibilityTracks()]);
    if (mount !== mountRevision) return;
    loadQueue();
    renderQueue();
    if (previousKey && previousKey === getQueueItem(state.activeQueueIndex)?.key && state.activeSong) {
      updateDisplay();
    } else {
      selectQueueIndex(state.queue.length ? state.activeQueueIndex : 0);
    }

    if (!apiReady) {
      pywebviewReadyHandler = async () => {
        await Promise.all([loadLibrary(), loadAccessibilityTracks()]);
        if (mount !== mountRevision) return;
        renderQueue();
        selectQueueIndex(state.queue.length ? state.activeQueueIndex : 0);
      };
      window.addEventListener("pywebviewready", pywebviewReadyHandler);
    }

    if (appRef && typeof appRef.onProjectionFreezeChanged === "function") {
      freezeUnsubscribe = appRef.onProjectionFreezeChanged((frozen) => {
        setProjectionFrozen(frozen);
      });
    } else {
      freezeHandler = (event) => {
        setProjectionFrozen(Boolean(event?.detail?.frozen));
      };
      window.addEventListener("levitaProjectionFreezeChanged", freezeHandler);
    }

    const initialFrozen =
      appRef && typeof appRef.getProjectionFrozen === "function"
        ? appRef.getProjectionFrozen()
        : readStoredBoolean("levitaProjectionFrozen");
    setProjectionFrozen(initialFrozen);
    projection.attach({
      id: "louvores",
      button: () => rootRef?.querySelector("#btn-project"),
      render: renderProjectionStatus,
      ready: () => Boolean(state.activeSong?.slides?.length),
      theme: getThemeHref,
      toast: showLouvorToast,
      send: sendProjectionUpdate
    });

    if (appRef && typeof appRef.onTemplatesChanged === "function") {
      templateUnsubscribe = appRef.onTemplatesChanged(() => {
        refreshThemeRendering();
      });
    } else {
      templateHandler = () => {
        refreshThemeRendering();
      };
      window.addEventListener("levitaTemplatesChanged", templateHandler);
    }

    const themeLink = document.getElementById("template-theme-link");
    if (themeLink) {
      themeLinkHandler = () => {
        refreshThemeRendering();
      };
      themeLink.addEventListener("load", themeLinkHandler);
    }

    if (appRef && typeof appRef.refreshTemplates === "function") {
      try {
        const maybePromise = appRef.refreshTemplates(true);
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
      } catch (error) {
        // ignore
      }
    }

    const animClickToggleBtn = getElement("#louvor-anim-click-toggle");
    const syncAnimClickBtn = () => {
      if (!animClickToggleBtn) return;
      const isClick = state.animClickMode === "click";
      animClickToggleBtn.classList.toggle("bg-brand-crimson", isClick);
      animClickToggleBtn.classList.toggle("text-white", isClick);
      animClickToggleBtn.classList.toggle("border-brand-crimson", isClick);
      animClickToggleBtn.classList.toggle("bg-white", !isClick);
      animClickToggleBtn.classList.toggle("text-slate-600", !isClick);
      animClickToggleBtn.setAttribute("aria-pressed", isClick ? "true" : "false");
    };
    // Sem o botão "Por clique": as animações seguem sempre o próprio PowerPoint
    // (automática, ao clicar, com a anterior, depois da anterior).
    state.animClickMode = "auto";
    syncAnimClickBtn();
    if (animClickToggleBtn) {
      animClickToggleHandler = () => {
        state.animClickMode = state.animClickMode === "click" ? "auto" : "click";
        setStoredValue("levitaLouvorAnimClickMode", state.animClickMode);
        syncAnimClickBtn();
        updateDisplay();
      };
      animClickToggleBtn.addEventListener("click", animClickToggleHandler);
    }
    const animStepBadge = getElement("#louvor-anim-step-badge");
    if (animStepBadge) {
      animStepBadgeHandler = () => {
        moveSlide(1);
      };
      animStepBadge.addEventListener("click", animStepBadgeHandler);
    }

    const quickSignBtn = getElement("#louvor-quick-sign-toggle");
    const syncQuickSignBtn = () => {
      syncQuickSignBtnUI();
    };
    syncQuickSignBtn();
    if (quickSignBtn) {
      quickSignBtnHandler = () => {
        state.quickSignShown = true;
        const nextEnabled = !Boolean(state.accessibility?.enabled);
        if (appRef && typeof appRef.setAccessibilityState === "function") {
          appRef.setAccessibilityState({ ...state.accessibility, enabled: nextEnabled });
        } else {
          state.accessibility = normalizeAccessibilityState({ ...state.accessibility, enabled: nextEnabled });
          updateDisplay();
        }
        syncQuickSignBtn();
      };
      quickSignBtn.addEventListener("click", quickSignBtnHandler);
    }
    quickSignTracksHandler = syncQuickSignBtn;
    window.addEventListener("levitaAccessibilityTracksChanged", quickSignTracksHandler);

    refreshThemeRendering();

    louvorUpdatedHandler = (event) => {
      handleLouvorUpdated(event);
    };
    window.addEventListener("levitaLouvorUpdated", louvorUpdatedHandler);

    louvorLibraryUpdatedHandler = async () => {
      clearSongCache();
      await loadLibrary();
      renderQueue();
      if (state.queue.length && !state.activeSong) {
        selectQueueIndex(state.activeQueueIndex);
      } else {
        updateDisplay();
      }
    };
    window.addEventListener("levitaLouvorLibraryUpdated", louvorLibraryUpdatedHandler);

    livePreviewHandler = (event) => {
      const payload = event?.detail;
      if (!payload?.song || !payload?.slide) return;
      const key = `${payload.song.collectionId || ""}::${payload.song.file || ""}`;
      if (!key || state.queue[state.activeQueueIndex]?.key !== key) return;
      state.currentProjectionPayload = payload;
      const slidePreview = getElement("#slide-preview");
      if (!slidePreview) return;
      const effectiveMode = getEffectiveRenderMode();
      if (effectiveMode === "levita") {
        renderLevitaSlide(payload.slide, payload);
      } else if (effectiveMode === "levita+") {
        renderLevitaPlusSlide(payload.slide, payload);
      } else {
        renderSlide(payload.slide, payload);
      }
    };
    window.addEventListener("levitaLouvorLivePreview", livePreviewHandler);
  };

  const cleanup = () => {
    mountRevision++;
    loadRevision++;
    if (!rootRef) return;
    const louvorSearch = getElement("#louvor-search");
    const louvorSearchBtn = getElement("#louvor-search-btn");
    const projectButton = getElement("#btn-project");
    const clearButton = getElement("#queue-clear");
    const slidePreview = getElement("#slide-preview");

    if (louvorSearch && searchHandler) louvorSearch.removeEventListener("input", searchHandler);
    if (louvorSearch && searchKeyHandler) louvorSearch.removeEventListener("keydown", searchKeyHandler);
    if (louvorSearch) louvorSearch.removeEventListener("focus", scheduleLyricsIndexLoad);
    if (louvorSearchBtn && searchBtnHandler) {
      louvorSearchBtn.removeEventListener("click", searchBtnHandler);
      searchBtnHandler = null;
    }
    if (searchDocKeyHandler) {
      document.removeEventListener("keydown", searchDocKeyHandler);
      searchDocKeyHandler = null;
    }
    if (searchDocPointerHandler) {
      document.removeEventListener("pointerdown", searchDocPointerHandler);
      searchDocPointerHandler = null;
    }
    if (projectButton) projectButton.removeEventListener("click", handleProjectionToggle);
    if (clearButton) clearButton.removeEventListener("click", clearQueue);
    if (slidePointerTarget && slidePointerHandler) {
      slidePointerTarget.removeEventListener("pointerdown", slidePointerHandler);
    }
    if (slidePointerTarget && slideWheelHandler) {
      slidePointerTarget.removeEventListener("wheel", slideWheelHandler);
    }
    slidePointerTarget = null;
    const slideList = getElement("#louvor-slide-list");
    if (slideList && slideListWheelHandler) {
      slideList.removeEventListener("wheel", slideListWheelHandler);
      slideListWheelHandler = null;
    }
    if (actionHandler) rootRef.removeEventListener("click", actionHandler);
    if (keydownHandler) document.removeEventListener("keydown", keydownHandler);
    if (louvorModeUnsubscribe) {
      louvorModeUnsubscribe();
      louvorModeUnsubscribe = null;
    }
    if (louvorModeHandler) {
      window.removeEventListener("levitaLouvorModeChanged", louvorModeHandler);
      louvorModeHandler = null;
    }
    if (templateUnsubscribe) {
      templateUnsubscribe();
      templateUnsubscribe = null;
    }
    if (templateHandler) {
      window.removeEventListener("levitaTemplatesChanged", templateHandler);
      templateHandler = null;
    }
    const themeLink = document.getElementById("template-theme-link");
    if (themeLink && themeLinkHandler) {
      themeLink.removeEventListener("load", themeLinkHandler);
      themeLinkHandler = null;
    }
    if (freezeUnsubscribe) {
      freezeUnsubscribe();
      freezeUnsubscribe = null;
    }
    if (freezeHandler) {
      window.removeEventListener("levitaProjectionFreezeChanged", freezeHandler);
      freezeHandler = null;
    }
    if (resizeHandler) {
      window.removeEventListener("resize", resizeHandler);
      resizeHandler = null;
      previewHostObserver?.disconnect();
      previewHostObserver = null;
    }
    if (louvorUpdatedHandler) {
      window.removeEventListener("levitaLouvorUpdated", louvorUpdatedHandler);
      louvorUpdatedHandler = null;
    }
    if (louvorLibraryUpdatedHandler) {
      window.removeEventListener("levitaLouvorLibraryUpdated", louvorLibraryUpdatedHandler);
      louvorLibraryUpdatedHandler = null;
    }
    if (livePreviewHandler) {
      window.removeEventListener("levitaLouvorLivePreview", livePreviewHandler);
      livePreviewHandler = null;
    }
      if (accessibilityUnsubscribe) {
        accessibilityUnsubscribe();
        accessibilityUnsubscribe = null;
      }
      if (accessibilityTracksHandler) {
        window.removeEventListener("levitaAccessibilityTracksChanged", accessibilityTracksHandler);
        accessibilityTracksHandler = null;
      }
      if (quickSignTracksHandler) {
        window.removeEventListener("levitaAccessibilityTracksChanged", quickSignTracksHandler);
        quickSignTracksHandler = null;
      }
      if (pywebviewReadyHandler) {
        window.removeEventListener("pywebviewready", pywebviewReadyHandler);
        pywebviewReadyHandler = null;
      }
    if (searchResultsEl && searchResultsScrollHandler) {
      searchResultsEl.removeEventListener("scroll", searchResultsScrollHandler);
      searchResultsScrollHandler = null;
      searchResultsEl = null;
    }
    const queueList = getElement("#louvor-queue");
    if (queueList && queueKeydownHandler) {
      queueList.removeEventListener("keydown", queueKeydownHandler);
      queueKeydownHandler = null;
    }
    const animClickToggleBtn = getElement("#louvor-anim-click-toggle");
    if (animClickToggleBtn && animClickToggleHandler) {
      animClickToggleBtn.removeEventListener("click", animClickToggleHandler);
      animClickToggleHandler = null;
    }
    const animStepBadge = getElement("#louvor-anim-step-badge");
    if (animStepBadge && animStepBadgeHandler) {
      animStepBadge.removeEventListener("click", animStepBadgeHandler);
      animStepBadgeHandler = null;
    }
    const quickSignBtn = getElement("#louvor-quick-sign-toggle");
    if (quickSignBtn && quickSignBtnHandler) {
      quickSignBtn.removeEventListener("click", quickSignBtnHandler);
      quickSignBtnHandler = null;
    }
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (backendSearchTimer) {
      clearTimeout(backendSearchTimer);
      backendSearchTimer = null;
    }
    if (songWarmupTimer) {
      clearTimeout(songWarmupTimer);
      songWarmupTimer = null;
    }
    if (lyricsIndexTimer) {
      clearTimeout(lyricsIndexTimer);
      lyricsIndexTimer = null;
    }
    if (previewResizeRaf) {
      cancelAnimationFrame(previewResizeRaf);
      previewResizeRaf = 0;
    }
    if (slidePreview) getMonitor()?.clear?.(slidePreview);
    clearPendingProjectionUpdate();
    lastProjectionPayloadKey = "";
    lastProjectionPushAtMs = 0;
    lastQueueSignature = "";
    lastActiveQueueRow = null;
    lastActiveQueueIndex = -1;
    lastSlideStripKey = "";
    lastStripSongRef = null;
    lastStripSlideCount = -1;
    lastActiveSlideThumbIdx = -1;
    lastActiveSlideThumbEl = null;
    slidePreviewLayoutKey = "";
    searchRenderedCount = 0;
    state.currentProjectionPayload = null;
    domCache.clear();
    if (louvorReader && typeof louvorReader.destroy === "function") {
      louvorReader.destroy();
    }
    louvorReader = null;
    if (levitaPlusMediaEngine && typeof levitaPlusMediaEngine.destroy === "function") {
      levitaPlusMediaEngine.destroy();
    }
    levitaPlusMediaEngine = null;
    if (levitaPlusMediaRefreshFrame) {
      cancelAnimationFrame(levitaPlusMediaRefreshFrame);
      levitaPlusMediaRefreshFrame = 0;
    }
    rootRef.classList.remove("projecting");
    appRef = null;
    rootRef = null;
  };

  window.LevitaPages = window.LevitaPages || {};
  window.LevitaPages.louvores = { init, cleanup };
})();



