(() => {
  const MAX_BOOK_TEXT_CACHE = 16;
  const MAX_SEARCH_CACHE = 24;
  const SEARCH_CHUNK_VERSES = 3000;

  const bibleState = {
    translations: [],
    translationId: "",
    books: [],
    booksById: {},
    bookOrder: [],
    bookFilter: "",
    bookTextCache: new Map(),
    searchBooks: [],
    chapterSearchEntries: [],
    verseSearchEntries: [],
    searchIndexReady: false,
    searchResults: {
      books: [],
      chapters: [],
      verses: [],
      firstAction: null
    },
    activeBookId: "",
    activeChapterIndex: null,
    activeVerseIndex: null,
    reading: null,
    projectionFrozen: false,
    previewFallbackActive: false,
    sessionLoaded: false,
    restoringSession: false,
    slideSyncKey: "",
    slideStartedAtMs: 0,
    accessibility: {
      enabled: false,
      bpm: 60,
      maxRate: 1.8
    },
    accessibilityTracks: [],
    activeAccessibilityTrack: null,
    accessibilityControl: {
      paused: false,
      pauseToken: 0,
      restartToken: 0
    }
  };

  let rootRef = null;
  let cleanupTasks = [];
  let pywebviewHandler = null;
  let freezeUnsubscribe = null;
  let freezeHandler = null;
  let templateUnsubscribe = null;
  let templateHandler = null;
  let appRef = null;
  let saveSessionTimer = null;
  let accessibilityUnsubscribe = null;
  let accessibilityTracksHandler = null;
  let searchInputTimer = null;
  let searchIndexStartTimer = null;
  let searchScanTimer = null;
  let activeSearchToken = 0;
  let previewResizeFrame = 0;
  let previewResizeKey = "";
  let searchIndexGeneration = 0;
  let cancelWindowZoom = null;
  let lastVerseListKey = "";
  let lastActiveVerseEl = null;
  const projection = window.LevitaProjectionSession;
  const ownsProjection = () => projection.owns("biblia");
  const bibleSearchCache = new Map();
  const headerDomCache = new Map();

  const cancelSearchScan = () => {
    activeSearchToken += 1;
    if (searchScanTimer) {
      clearTimeout(searchScanTimer);
      searchScanTimer = null;
    }
  };

  const getApi = () =>
    window.pywebview &&
    window.pywebview.api
      ? window.pywebview.api
      : null;

  const addListener = (target, event, handler, options) => {
    if (!target) return;
    target.addEventListener(event, handler, options);
    cleanupTasks.push(() => target.removeEventListener(event, handler, options));
  };

  const CACHED_HEADER_SELECTORS = new Set([
    "#bible-path",
    "#bible-translation",
    "#bible-search",
    "#view-books"
  ]);

  const getElement = (selector, scope) => {
    if (!scope && CACHED_HEADER_SELECTORS.has(selector)) {
      const cached = headerDomCache.get(selector);
      if (cached && cached.isConnected) return cached;
      const found = rootRef ? rootRef.querySelector(selector) : null;
      if (found) headerDomCache.set(selector, found);
      else headerDomCache.delete(selector);
      return found;
    }
    const root = scope || rootRef;
    return root ? root.querySelector(selector) : null;
  };

  const cancelPreviewResizeFrame = () => {
    if (!previewResizeFrame) return;
    window.cancelAnimationFrame(previewResizeFrame);
    previewResizeFrame = 0;
  };

  // O redimensionamento agora é tratado via CSS (--stage-scale) no ProjectionMonitor,
  // evitando reconstruir o DOM da prévia a cada frame de hover da sidebar.
  const scheduleBiblePreviewRefresh = () => {
    cancelPreviewResizeFrame();
  };

  const resolveBibleScope = (scope) => {
    if (scope) return scope;
    const liveScope = rootRef ? rootRef.querySelector("#view-books") : null;
    if (liveScope && liveScope.querySelector("#bible-projection-container")) {
      return liveScope;
    }
    return null;
  };

  const safe = (value) => (value == null ? {} : value);

  const clampIndex = (value, max) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return 0;
    const intValue = Math.trunc(parsed);
    if (intValue < 0) return 0;
    if (!Number.isFinite(max) || max < 0) return intValue;
    return Math.min(max, intValue);
  };

  const getRenderer = () => window.LevitaProjectionRenderer;
  const getMonitor = () => window.LevitaProjectionMonitor;

  const normalizeAccessibilityState = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const bpmRaw = Number(source.bpm ?? 60);
    const maxRateRaw = Number(source.maxRate ?? 1.8);
    const modeRaw = String(source.mode || "hybrid").toLowerCase();
    const posRaw = String(source.position || "bottom-right").toLowerCase();
    const sizeRaw = String(source.size || "medium").toLowerCase();
    const shapeRaw = String(source.shape || "rounded").toLowerCase();
    return {
      enabled: Boolean(source.enabled),
      mode: ["hybrid", "track", "camera", "pack"].includes(modeRaw) ? modeRaw : "hybrid",
      position: ["bottom-right", "bottom-left", "top-right", "top-left"].includes(posRaw) ? posRaw : "bottom-right",
      size: ["small", "medium", "large"].includes(sizeRaw) ? sizeRaw : "medium",
      shape: ["rounded", "circle"].includes(shapeRaw) ? shapeRaw : "rounded",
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

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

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

  const DEFAULT_BIBLE_THEME_ID = "eventos_especiais";
  let pendingThemeFetch = false;
  let defaultBibleThemeMeta = null;
  let pendingDefaultBibleThemeFetch = false;

  const hasBibleThemeContent = (theme) =>
    Boolean(
      theme &&
      ((Array.isArray(theme.bibliaSlides) && theme.bibliaSlides.length > 0) ||
        String(theme.bibliaBgImage || "").trim())
    );

  const ensureDefaultBibleThemeMeta = () => {
    if (defaultBibleThemeMeta) return defaultBibleThemeMeta;
    if (
      pendingDefaultBibleThemeFetch ||
      !window.pywebview ||
      !window.pywebview.api ||
      typeof window.pywebview.api.load_template !== "function"
    ) {
      return null;
    }
    pendingDefaultBibleThemeFetch = true;
    Promise.resolve(window.pywebview.api.load_template(DEFAULT_BIBLE_THEME_ID))
      .then((payload) => {
        pendingDefaultBibleThemeFetch = false;
        if (payload && payload.theme && hasBibleThemeContent(payload.theme)) {
          defaultBibleThemeMeta = payload.theme;
          if (rootRef) {
            requestAnimationFrame(() => {
              if (rootRef) updateBibleReader();
            });
          }
        }
      })
      .catch(() => {
        pendingDefaultBibleThemeFetch = false;
      });
    return null;
  };

  const resolveBibleThemeContext = () => {
    const activeThemeMeta = getThemeMeta();
    const rawThemeHref = getThemeHref();
    if (activeThemeMeta && !hasBibleThemeContent(activeThemeMeta)) {
      const fallbackThemeMeta = ensureDefaultBibleThemeMeta();
      const themeHref = fallbackThemeMeta?.cssHref || "";
      const assetBase =
        fallbackThemeMeta?.basePath ||
        fallbackThemeMeta?.assetBase ||
        (themeHref ? themeHref.replace(/\/[^/]+$/, "") : "");
      return { themeMeta: fallbackThemeMeta, themeHref, assetBase };
    }
    const assetBase =
      activeThemeMeta?.basePath ||
      activeThemeMeta?.assetBase ||
      (rawThemeHref ? rawThemeHref.replace(/\/[^/]+$/, "") : "");
    return { themeMeta: activeThemeMeta, themeHref: rawThemeHref, assetBase };
  };

  const getThemeMeta = () => {
    let theme = null;
    if (window.LevitaApp && typeof window.LevitaApp.getThemeMeta === "function") {
      theme = window.LevitaApp.getThemeMeta();
    }
    if (!theme) {
      try {
        const rawCached = localStorage.getItem("levitaThemeMeta");
        if (rawCached && /#706100|#706600/i.test(rawCached)) {
          localStorage.removeItem("levitaThemeMeta");
        } else {
          theme = readStoredJson("levitaThemeMeta", null);
        }
      } catch (error) {
        theme = readStoredJson("levitaThemeMeta", null);
      }
    }
    if (
      !theme &&
      !pendingThemeFetch &&
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.load_template === "function"
    ) {
      pendingThemeFetch = true;
      const themeId =
        (window.LevitaApp && typeof window.LevitaApp.getSelectedThemeId === "function"
          ? window.LevitaApp.getSelectedThemeId()
          : "") ||
        getStoredValue("levitaProjectionTheme") ||
        "eventos_especiais";
      Promise.resolve(window.pywebview.api.load_template(themeId))
        .then((payload) => {
          pendingThemeFetch = false;
          if (payload && payload.theme) {
            try {
              localStorage.setItem(
                "levitaThemeMeta",
                JSON.stringify(Object.assign({}, payload.theme, { _cacheVersion: 3 }))
              );
            } catch (error) {
              // ignore
            }
            requestAnimationFrame(() => updateBibleReader());
          }
        })
        .catch(() => {
          pendingThemeFetch = false;
        });
    }
    return theme;
  };

  const inferSlideSizeFromObjects = (slide) => {
    const objects = Array.isArray(safe(slide).objects) ? slide.objects : [];
    let maxX = 0;
    let maxY = 0;
    objects.forEach((obj) => {
      const bounds = safe(obj).bounds || {};
      const right = Number(bounds.x || 0) + Number(bounds.cx || 0);
      const bottom = Number(bounds.y || 0) + Number(bounds.cy || 0);
      if (Number.isFinite(right) && right > maxX) maxX = right;
      if (Number.isFinite(bottom) && bottom > maxY) maxY = bottom;
    });
    if (maxX > 0 && maxY > 0) {
      return { cx: maxX, cy: maxY };
    }
    return null;
  };

  const getThemeBibleSlideSize = (themeMeta) => {
    const fallback = { cx: 1280, cy: 720 };
    if (!themeMeta) return fallback;
    const slides = Array.isArray(themeMeta.bibliaSlides) ? themeMeta.bibliaSlides : [];
    const firstSlide = slides[0] || null;
    const direct =
      (themeMeta.slideSize && Number(themeMeta.slideSize.cx) > 0 && Number(themeMeta.slideSize.cy) > 0
        ? themeMeta.slideSize
        : null) ||
      (safe(firstSlide).slideSize &&
      Number(firstSlide.slideSize.cx) > 0 &&
      Number(firstSlide.slideSize.cy) > 0
        ? firstSlide.slideSize
        : null);
    if (direct) {
      const normalizedDirect = {
        ...direct,
        cx: Number(direct.cx),
        cy: Number(direct.cy)
      };
      const inferred = inferSlideSizeFromObjects(firstSlide);
      if (inferred) {
        const isDirectEmu = normalizedDirect.cx > 10000 || normalizedDirect.cy > 10000;
        const isInferredEmu = inferred.cx > 10000 || inferred.cy > 10000;
        const isDirectPx = normalizedDirect.cx <= 5000 && normalizedDirect.cy <= 5000;
        const isInferredPx = inferred.cx <= 5000 && inferred.cy <= 5000;

        // Corrige mismatch clássico de unidade (EMU x px) que deixa texto fora da tela.
        if ((isDirectEmu && isInferredPx) || (isDirectPx && isInferredEmu)) {
          return inferred;
        }
      }
      return normalizedDirect;
    }
    const inferred = inferSlideSizeFromObjects(firstSlide);
    return inferred || fallback;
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

  const buildTokenList = (value) =>
    normalizeQuery(value)
      .replace(/[^\p{L}\p{N} ]/gu, " ")
      .split(" ")
      .map((token) => token.trim())
      .filter(Boolean);

  const sequenceBonus = (text, query) => {
    if (!text || !query) return 0;
    const index = text.indexOf(query);
    if (index < 0) return 0;
    return 220 + Math.max(0, 120 - index * 0.45);
  };

  const tokenOverlapScore = (tokens, wordSet) => {
    if (!tokens.length || !(wordSet instanceof Set) || !wordSet.size) return 0;
    let hits = 0;
    tokens.forEach((token) => {
      if (wordSet.has(token)) hits += 1;
    });
    if (!hits) return 0;
    return hits * 140 + (hits / Math.max(1, tokens.length)) * 120;
  };

  const buildSearchPreview = (text, limit = 220) => {
    const safeText = String(text || "").replace(/\s+/g, " ").trim();
    if (safeText.length <= limit) return safeText;
    const cut = safeText.lastIndexOf(" ", limit);
    if (cut > Math.floor(limit * 0.55)) {
      return `${safeText.slice(0, cut).trim()}...`;
    }
    return `${safeText.slice(0, limit).trim()}...`;
  };

  const slugify = (value) =>
    normalizeText(value)
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "");

  const scoreAccessibilityTrack = (track, searchText) => {
    if (!track || !searchText) return -1;
    const title = normalizeQuery(track.title || "");
    const slug = slugify(track.slug || track.id || "");
    const searchSlug = slugify(searchText);
    let score = 0;
    if (title && normalizeQuery(searchText) === title) score += 1200;
    if (title && normalizeQuery(searchText).includes(title)) score += 900;
    if (title && title.includes(normalizeQuery(searchText))) score += 720;
    if (slug && searchSlug && slug === searchSlug) score += 900;
    if (slug && searchSlug && (slug.includes(searchSlug) || searchSlug.includes(slug))) score += 700;
    const gifCount = Number(track.gifCount || (Array.isArray(track.gifs) ? track.gifs.length : 0) || 0);
    score += Math.min(240, gifCount * 12);
    return score;
  };

  const resolveAccessibilityTrackForBible = () => {
    bibleState.activeAccessibilityTrack = null;
    if (!bibleState.accessibility.enabled) return null;
    const tracks = bibleState.accessibilityTracks;
    if (!Array.isArray(tracks) || !tracks.length) {
      return null;
    }
    const { reference, verseText, bookName } = getBibleDisplayData();
    const searchText = normalizeQuery(`${reference || ""} ${bookName || ""} ${verseText || ""}`);
    let bestTrack = tracks[0] || null;
    let bestScore = -Infinity;
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      const score = scoreAccessibilityTrack(track, searchText);
      if (score > bestScore) {
        bestScore = score;
        bestTrack = track;
      }
    }
    bibleState.activeAccessibilityTrack = bestTrack;
    return bestTrack;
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
      bibleState.accessibilityTracks = [];
      bibleState.activeAccessibilityTrack = null;
      return;
    }
    try {
      const tracks = await app.listAccessibilityTracks();
      bibleState.accessibilityTracks = Array.isArray(tracks)
        ? tracks.filter(hasTrackMedia)
        : [];
    } catch (error) {
      bibleState.accessibilityTracks = [];
    }
    resolveAccessibilityTrackForBible();
  };

  const getBookSearchText = (book) => {
    if (!book) return "";
    const cached = bibleState.bookTextCache.get(book.id);
    if (cached !== undefined) {
      bibleState.bookTextCache.delete(book.id);
      bibleState.bookTextCache.set(book.id, cached);
      return cached;
    }
    const chapters = Array.isArray(book.chapters) ? book.chapters : [];
    const parts = [];
    for (let c = 0; c < chapters.length; c += 1) {
      const chapter = chapters[c];
      if (!Array.isArray(chapter)) continue;
      for (let v = 0; v < chapter.length; v += 1) {
        const verse = chapter[v];
        if (verse) parts.push(String(verse));
      }
    }
    const normalized = normalizeQuery(parts.join(" "));
    bibleState.bookTextCache.set(book.id, normalized);
    if (bibleState.bookTextCache.size > MAX_BOOK_TEXT_CACHE) {
      const oldestKey = bibleState.bookTextCache.keys().next().value;
      if (oldestKey !== undefined) bibleState.bookTextCache.delete(oldestKey);
    }
    return normalized;
  };

  // Compact search entries avoid allocating ~31k Set objects and eager preview strings.
  const buildBibleSearchEntries = async (books, generation) => {
    const searchBooks = [];
    const chapterEntries = [];
    const verseEntries = [];
    const list = Array.isArray(books) ? books : [];
    for (let b = 0; b < list.length; b += 1) {
      const book = list[b];
      if (!book || !Array.isArray(book.chapters)) continue;
      const bookId = String(book.id || "").toLowerCase();
      const bookName = String(book.name || bookId.toUpperCase());
      const bookCode = getBookCode(bookId);
      const bookIdx = searchBooks.length;
      searchBooks.push({
        id: bookId,
        name: bookName,
        code: bookCode,
        metaTokens: new Set(buildTokenList(`${bookName} ${bookCode}`))
      });
      const chapters = book.chapters;
      for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex += 1) {
        if (generation !== searchIndexGeneration) return;
        const chapter = chapters[chapterIndex];
        if (!Array.isArray(chapter)) continue;
        const chapterNumber = chapterIndex + 1;
        const chapterRefNorm = normalizeQuery(`${bookName} ${chapterNumber}`);
        const chapterParts = [];
        for (let verseIndex = 0; verseIndex < chapter.length; verseIndex += 1) {
          const verseNumber = verseIndex + 1;
          const verseText = String(chapter[verseIndex] || "").trim();
          if (verseText) chapterParts.push(verseText);
          verseEntries.push({
            bookIdx,
            chapterIndex,
            chapterNumber,
            verseIndex,
            verseNumber,
            text: normalizeQuery(verseText)
          });
        }
        chapterEntries.push({
          bookIdx,
          chapterIndex,
          chapterNumber,
          refNorm: chapterRefNorm,
          text: normalizeQuery(chapterParts.join(" "))
        });
        if (chapterIndex % 8 === 7) await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    if (generation !== searchIndexGeneration) return;
    bibleState.searchBooks = searchBooks;
    bibleState.chapterSearchEntries = chapterEntries;
    bibleState.verseSearchEntries = verseEntries;
    bibleState.searchIndexReady = true;
    bibleSearchCache.clear();
    if (getElement("#view-books #books-grid") && normalizeQuery(bibleState.bookFilter)) renderBookGrid();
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

  const hammingDistance = (a, b, maxDistance = 2) => {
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

  const scoreBookMatch = (book, query) => {
    if (!book || !query) return 0;
    const name = normalizeQuery(book.name);
    const id = normalizeQuery(book.id);
    if (name === query || id === query) return 1;
    if (name.includes(query) || id.includes(query)) return 0.9;
    const code = normalizeQuery(getBookCode(book.id));
    if (query.length <= 4 && code) {
      if (code === query) return 0.95;
      if (code.includes(query)) return 0.85;
      if (code.length === query.length) {
        const dist = hammingDistance(code, query, 2);
        if (dist <= 2) return 1 - dist / code.length;
      }
    }
    const best = diceCoefficient(name, query);
    return best >= 0.72 ? best : 0;
  };

  const findBestBookId = (query) => {
    if (!query) return "";
    const scored = bibleState.bookOrder
      .map((bookId) => {
        const book = bibleState.booksById[bookId];
        return { bookId, score: scoreBookMatch(book, query) };
      })
      .filter((item) => item.score >= 0.35)
      .sort((a, b) => b.score - a.score);
    return scored[0]?.bookId || "";
  };

  const RANGE_PATTERN = /^(.+?)\s+(\d+)\s*:\s*(\d+)\s*[-–—]\s*(\d+)$/;

  const resolveRange = (query) => {
    const match = normalizeQuery(query).match(RANGE_PATTERN);
    if (!match) return null;
    const bookId = findBestBookId(match[1]);
    const book = bibleState.booksById[bookId];
    if (!book || scoreBookMatch(book, match[1]) < 0.85) return null;
    const items = [{ bookId, chapter: Number(match[2]) - 1, start: Number(match[3]) - 1, end: Number(match[4]) - 1 }];
    const pages = window.LevitaBiblePassages?.paginate(bibleState.booksById, items);
    return pages?.length ? { pages, items, position: 0, translation: bibleState.translationId } : null;
  };

  const openRange = (query) => {
    const reading = resolveRange(query);
    if (!reading) return showBibleToast("Confira o livro, o capítulo e o intervalo de versículos.", "warning");
    displayPassage(reading);
  };

  const parseReferenceQuery = (query) => {
    const normalized = normalizeQuery(query);
    if (!normalized) return null;
    const colonMatch = normalized.match(/^(.+?)\s+(\d+)\s*:\s*(\d+)$/);
    if (colonMatch) {
      return {
        bookQuery: colonMatch[1].trim(),
        chapter: Number(colonMatch[2]),
        verse: Number(colonMatch[3])
      };
    }
    const spacedMatch = normalized.match(/^(.+?)\s+(\d+)(?:\s+(\d+))?$/);
    if (!spacedMatch) return null;
    const bookQuery = spacedMatch[1].trim();
    const chapter = Number(spacedMatch[2]);
    const verse = spacedMatch[3] ? Number(spacedMatch[3]) : null;
    if (!bookQuery || Number.isNaN(chapter)) return null;
    return { bookQuery, chapter, verse };
  };

  const getReferenceTarget = (referenceQuery) => {
    if (!referenceQuery) return null;
    const bookId = findBestBookId(referenceQuery.bookQuery);
    const book = bibleState.booksById[bookId];
    if (!book) return null;
    const maxChapterIndex = Math.max(0, (Array.isArray(book.chapters) ? book.chapters.length : 1) - 1);
    const chapterIndex = clampIndex((referenceQuery.chapter || 1) - 1, maxChapterIndex);
    const verses = Array.isArray(book.chapters) ? book.chapters[chapterIndex] || [] : [];
    let verseIndex = null;
    if (referenceQuery.verse != null) {
      verseIndex = clampIndex(referenceQuery.verse - 1, Math.max(0, verses.length - 1));
    }
    return {
      bookId,
      book,
      chapterIndex,
      chapterNumber: chapterIndex + 1,
      verseIndex
    };
  };

  const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

  const isWordChar = (ch) => {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    if (code < 128) {
      return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    }
    return WORD_CHAR_RE.test(ch);
  };

  // Whole-token boundary check avoids allocating a Set/regex array per matching verse.
  const hasWholeToken = (text, tk) => {
    if (!tk || !text) return false;
    const tLen = tk.length;
    let from = 0;
    while (from <= text.length - tLen) {
      const idx = text.indexOf(tk, from);
      if (idx < 0) return false;
      const beforeOk = idx === 0 || !isWordChar(text[idx - 1]);
      const afterOk = idx + tLen >= text.length || !isWordChar(text[idx + tLen]);
      if (beforeOk && afterOk) return true;
      from = idx + 1;
    }
    return false;
  };

  const computeOverlapForText = (tokens, text, bookMeta, chapterNumStr, verseNumStr) => {
    if (!tokens.length) return 0;
    let hits = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      const tk = tokens[i];
      if (
        bookMeta.metaTokens.has(tk) ||
        tk === chapterNumStr ||
        (verseNumStr && tk === verseNumStr) ||
        hasWholeToken(text, tk)
      ) {
        hits += 1;
      }
    }
    if (!hits) return 0;
    return hits * 140 + (hits / Math.max(1, tokens.length)) * 120;
  };

  // Every whole token in buildTokenList(text) is a contiguous substring of text,
  // so this necessary-condition filter guarantees zero false negatives (e.g. "amo" -> "amor").
  const hasAnyTokenSubstring = (tokens, text, bookMeta, chapterNumStr, verseNumStr) => {
    for (let i = 0; i < tokens.length; i += 1) {
      const tk = tokens[i];
      if (
        text.indexOf(tk) >= 0 ||
        bookMeta.metaTokens.has(tk) ||
        tk === chapterNumStr ||
        (verseNumStr && tk === verseNumStr)
      ) {
        return true;
      }
    }
    return false;
  };

  const scoreChapterSearchEntry = (entry, query, tokens, looksReference, referenceQuery, referenceTarget) => {
    if (!entry || !query) return 0;
    const bookMeta = bibleState.searchBooks[entry.bookIdx];
    if (!bookMeta) return 0;
    const isRefChapter =
      Boolean(referenceTarget) &&
      bookMeta.id === referenceTarget.bookId &&
      entry.chapterIndex === referenceTarget.chapterIndex;
    const textIdx = entry.text.indexOf(query);
    const chapterNumStr = String(entry.chapterNumber);
    const refIdx = looksReference ? entry.refNorm.indexOf(query) : -1;
    if (
      textIdx < 0 &&
      refIdx < 0 &&
      !isRefChapter &&
      !hasAnyTokenSubstring(tokens, entry.text, bookMeta, chapterNumStr, "")
    ) {
      return 0;
    }
    let score = 0;
    if (looksReference && refIdx >= 0) {
      score += (220 + Math.max(0, 120 - refIdx * 0.45)) * 2.1;
    }
    if (textIdx >= 0) {
      score += (220 + Math.max(0, 120 - textIdx * 0.45)) * 0.5;
    }
    score += computeOverlapForText(tokens, entry.text, bookMeta, chapterNumStr, "");
    if (isRefChapter) {
      score += referenceQuery?.verse != null ? 20500 : 23800;
    }
    if (entry.refNorm === query) score += 6000;
    if (!looksReference && textIdx >= 0) score += 4200 + query.length;
    return score;
  };

  const scoreVerseSearchEntry = (entry, chapterRefNorm, query, tokens, looksReference, referenceQuery, referenceTarget) => {
    if (!entry || !query) return 0;
    const bookMeta = bibleState.searchBooks[entry.bookIdx];
    if (!bookMeta) return 0;
    const isRefBook = Boolean(referenceTarget && bookMeta.id === referenceTarget.bookId);
    const textIdx = entry.text.indexOf(query);
    const chapterNumStr = String(entry.chapterNumber);
    const verseNumStr = String(entry.verseNumber);
    let refNorm = "";
    let refIdx = -1;
    let chIdx = -1;
    if (looksReference) {
      chIdx = chapterRefNorm.indexOf(query);
      refNorm = `${chapterRefNorm}:${verseNumStr}`;
      refIdx = refNorm.indexOf(query);
    }
    if (
      textIdx < 0 &&
      refIdx < 0 &&
      chIdx < 0 &&
      !isRefBook &&
      !hasAnyTokenSubstring(tokens, entry.text, bookMeta, chapterNumStr, verseNumStr)
    ) {
      return 0;
    }
    let score = 0;
    if (looksReference) {
      if (refIdx >= 0) score += (220 + Math.max(0, 120 - refIdx * 0.45)) * 2.7;
      if (chIdx >= 0) score += (220 + Math.max(0, 120 - chIdx * 0.45)) * 1.4;
    }
    if (textIdx >= 0) {
      score += (220 + Math.max(0, 120 - textIdx * 0.45)) * 1.35;
      score += 9800 + query.length * 8;
    }
    score += computeOverlapForText(tokens, entry.text, bookMeta, chapterNumStr, verseNumStr);
    if (isRefBook) {
      if (entry.chapterIndex === referenceTarget.chapterIndex) {
        score += referenceQuery?.verse != null ? 11500 : 7800;
      }
      if (
        referenceTarget.verseIndex != null &&
        entry.chapterIndex === referenceTarget.chapterIndex &&
        entry.verseIndex === referenceTarget.verseIndex
      ) {
        score += 26500;
      }
    }
    if (looksReference && refNorm === query) score += 7000;
    return score;
  };

  const materializeChapterHit = (entry, score) => {
    const bookMeta = bibleState.searchBooks[entry.bookIdx];
    const book = bookMeta ? bibleState.booksById[bookMeta.id] : null;
    const rawVerses = book?.chapters?.[entry.chapterIndex];
    const preview = Array.isArray(rawVerses) ? buildSearchPreview(rawVerses.join(" "), 240) : "";
    return {
      key: `${bookMeta.id}:${entry.chapterNumber}`,
      type: "chapter",
      bookId: bookMeta.id,
      bookName: bookMeta.name,
      chapterIndex: entry.chapterIndex,
      chapterNumber: entry.chapterNumber,
      reference: `${bookMeta.name} ${entry.chapterNumber}`,
      preview,
      score
    };
  };

  const materializeVerseHit = (entry, score) => {
    const bookMeta = bibleState.searchBooks[entry.bookIdx];
    const book = bookMeta ? bibleState.booksById[bookMeta.id] : null;
    const rawText = String(book?.chapters?.[entry.chapterIndex]?.[entry.verseIndex] || "").trim();
    return {
      key: `${bookMeta.id}:${entry.chapterNumber}:${entry.verseNumber}`,
      type: "verse",
      bookId: bookMeta.id,
      bookName: bookMeta.name,
      chapterIndex: entry.chapterIndex,
      chapterNumber: entry.chapterNumber,
      verseIndex: entry.verseIndex,
      verseNumber: entry.verseNumber,
      reference: `${bookMeta.name} ${entry.chapterNumber}:${entry.verseNumber}`,
      preview: buildSearchPreview(rawText, 220),
      score
    };
  };

  const pushTopK = (top, item, limit) => {
    if (top.length < limit) {
      top.push(item);
      if (top.length === limit) top.sort((a, b) => b.score - a.score);
      return;
    }
    if (item.score <= top[top.length - 1].score) return;
    let i = top.length - 1;
    while (i > 0 && top[i - 1].score < item.score) {
      top[i] = top[i - 1];
      i -= 1;
    }
    top[i] = item;
  };

  const buildBibleSearchContext = (query) => {
    const normalized = normalizeQuery(query);
    if (!normalized) return null;
    const tokens = buildTokenList(normalized);
    const referenceQuery = parseReferenceQuery(normalized);
    const referenceTarget = getReferenceTarget(referenceQuery);
    const looksReference = Boolean(referenceQuery) || /[:\d]/.test(normalized);
    const books = bibleState.bookOrder
      .map((bookId) => {
        const book = bibleState.booksById[bookId];
        if (!book) return null;
        let score = scoreBookMatch(book, normalized) * 16000;
        if (referenceTarget && bookId === referenceTarget.bookId) {
          score += referenceQuery?.verse != null ? 15500 : 13200;
        }
        if (!looksReference) {
          score += sequenceBonus(getBookSearchText(book), normalized) * 0.45;
        }
        if (score <= 0) return null;
        return {
          type: "book",
          key: `book:${bookId}`,
          bookId,
          chapterIndex: referenceTarget && bookId === referenceTarget.bookId ? referenceTarget.chapterIndex : null,
          verseIndex: referenceTarget && bookId === referenceTarget.bookId ? referenceTarget.verseIndex : null,
          score,
          book
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .slice(0, looksReference ? 8 : 12);

    const chapterLimit = looksReference ? 12 : 8;
    const chapterTop = [];
    const chEntries = bibleState.chapterSearchEntries;
    const chRefByKey = new Map();
    for (let i = 0; i < chEntries.length; i += 1) {
      const entry = chEntries[i];
      if (looksReference) chRefByKey.set(`${entry.bookIdx}:${entry.chapterIndex}`, entry.refNorm);
      const score = scoreChapterSearchEntry(entry, normalized, tokens, looksReference, referenceQuery, referenceTarget);
      if (score > 0) pushTopK(chapterTop, { entry, score }, chapterLimit);
    }
    if (chapterTop.length < chapterLimit) chapterTop.sort((a, b) => b.score - a.score);

    return {
      normalized,
      tokens,
      referenceQuery,
      referenceTarget,
      looksReference,
      books,
      chapters: chapterTop.map((item) => materializeChapterHit(item.entry, item.score)),
      chRefByKey,
      verseLimit: looksReference ? 18 : 36
    };
  };

  const finalizeBibleSearch = (ctx, verseTop) => {
    if (verseTop.length < ctx.verseLimit) verseTop.sort((a, b) => b.score - a.score);
    const verses = verseTop.map((item) => materializeVerseHit(item.entry, item.score));
    const firstAction = ctx.referenceQuery
      ? verses[0] || ctx.chapters[0] || ctx.books[0] || null
      : verses[0] || ctx.books[0] || ctx.chapters[0] || null;
    const results = {
      books: ctx.books,
      chapters: ctx.chapters,
      verses,
      firstAction
    };
    if (bibleState.searchIndexReady) {
      if (bibleSearchCache.has(ctx.normalized)) bibleSearchCache.delete(ctx.normalized);
      bibleSearchCache.set(ctx.normalized, results);
      if (bibleSearchCache.size > MAX_SEARCH_CACHE) {
        const oldestKey = bibleSearchCache.keys().next().value;
        if (oldestKey !== undefined) bibleSearchCache.delete(oldestKey);
      }
    }
    return results;
  };

  const applyBibleSelection = ({ bookId, chapterIndex = null, verseIndex = null } = {}, trigger) => {
    if (!bookId) return;
    bibleState.reading = null;
    bibleState.activeBookId = String(bookId).toLowerCase();
    if (chapterIndex == null) {
      bibleState.activeChapterIndex = null;
      bibleState.activeVerseIndex = null;
      triggerWindowZoom(trigger, "chapters");
      scheduleBibleSessionSave();
      return;
    }
    bibleState.activeChapterIndex = Number(chapterIndex);
    if (verseIndex == null) {
      bibleState.activeVerseIndex = null;
      triggerWindowZoom(trigger, "verses");
      scheduleBibleSessionSave();
      return;
    }
    bibleState.activeVerseIndex = Number(verseIndex);
    triggerWindowZoom(trigger, "reader");
    scheduleBibleSessionSave();
  };

  const restoreSelectionView = () => {
    if (bibleState.activeBookId && bibleState.activeChapterIndex !== null && bibleState.activeVerseIndex !== null) {
      setView("reader");
      return;
    }
    if (bibleState.activeBookId && bibleState.activeChapterIndex !== null) {
      setView("verses");
      return;
    }
    if (bibleState.activeBookId) {
      setView("chapters");
      return;
    }
    setView("books");
  };

  const paintBibleSearchResults = (grid, results, normalized, referenceQuery) => {
    if (!grid || !grid.isConnected) return;
    bibleState.searchResults = results;
    const isExactBookOnly =
      !referenceQuery &&
      results.books.some((item) => scoreBookMatch(item.book, normalized) >= 0.95);

    const wrapper = document.createElement("div");
    wrapper.className = "bible-search-results";

    const buildSection = (eyebrow, count, containerClass, itemsFrag) => {
      const section = document.createElement("section");
      section.className = "bible-search-section";
      const header = document.createElement("div");
      header.className = "bible-search-section__header";
      const eye = document.createElement("span");
      eye.className = "bible-search-section__eyebrow";
      eye.textContent = eyebrow;
      const cnt = document.createElement("span");
      cnt.className = "bible-search-section__count";
      cnt.textContent = String(count);
      header.append(eye, cnt);
      const body = document.createElement("div");
      body.className = containerClass;
      body.appendChild(itemsFrag);
      section.append(header, body);
      return section;
    };

    let booksSection = null;
    if (results.books.length) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < results.books.length; i += 1) {
        const item = results.books[i];
        const book = item.book;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "bible-card aspect-[3/4] rounded-2xl flex flex-col items-center justify-center relative overflow-hidden shadow-sm cursor-pointer group";
        btn.dataset.action = "open-search-book";
        btn.dataset.bookId = book.id;
        if (item.chapterIndex != null) btn.dataset.chapterIndex = String(item.chapterIndex);
        if (item.verseIndex != null) btn.dataset.verseIndex = String(item.verseIndex);
        btn.innerHTML = `<div class="absolute top-0 left-0 w-full h-1.5 bg-brand-crimson"></div><span class="book-code-bg font-black text-slate-100 group-hover:text-brand-crimson/10 transition-all select-none">${escapeHtml(getBookCode(book.id))}</span><i class="ph-fill ph-book-open text-slate-300 group-hover:text-brand-crimson transition-all relative z-10"></i><h3 class="mt-4 font-black text-slate-600 uppercase tracking-tighter group-hover:text-brand-crimson transition-colors z-10">${escapeHtml(book.name)}</h3>`;
        frag.appendChild(btn);
      }
      booksSection = buildSection("Livros", results.books.length, "bible-grid bible-search-grid", frag);
    }

    let chaptersSection = null;
    if (results.chapters.length) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < results.chapters.length; i += 1) {
        const entry = results.chapters[i];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "bible-search-hit";
        btn.dataset.action = "open-search-chapter";
        btn.dataset.bookId = entry.bookId;
        btn.dataset.chapterIndex = String(entry.chapterIndex);
        const ref = document.createElement("span");
        ref.className = "bible-search-hit__reference";
        ref.textContent = entry.reference;
        const txt = document.createElement("span");
        txt.className = "bible-search-hit__text";
        txt.textContent = entry.preview || "";
        btn.append(ref, txt);
        frag.appendChild(btn);
      }
      chaptersSection = buildSection("Capítulos", results.chapters.length, "bible-search-list", frag);
    }

    let versesSection = null;
    if (results.verses.length) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < results.verses.length; i += 1) {
        const entry = results.verses[i];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "bible-search-hit";
        btn.dataset.action = "open-search-verse";
        btn.dataset.bookId = entry.bookId;
        btn.dataset.chapterIndex = String(entry.chapterIndex);
        btn.dataset.verseIndex = String(entry.verseIndex);
        const ref = document.createElement("span");
        ref.className = "bible-search-hit__reference";
        ref.textContent = entry.reference;
        const txt = document.createElement("span");
        txt.className = "bible-search-hit__text";
        txt.textContent = entry.preview || "";
        btn.append(ref, txt);
        frag.appendChild(btn);
      }
      versesSection = buildSection("Versículos", results.verses.length, "bible-search-list", frag);
    }

    const ordered = (!isExactBookOnly && versesSection
      ? [versesSection, chaptersSection, booksSection]
      : [booksSection, chaptersSection, versesSection]
    ).filter(Boolean);

    grid.textContent = "";
    if (!ordered.length) {
      const empty = document.createElement("div");
      empty.className = "bible-search-empty";
      empty.textContent = "Nenhum resultado encontrado para a busca atual";
      grid.appendChild(empty);
      return;
    }
    for (let i = 0; i < ordered.length; i += 1) {
      wrapper.appendChild(ordered[i]);
    }
    grid.appendChild(wrapper);
  };

  // Chunked exact-substring scan yields to keep typing responsive on weak phones.
  const renderBibleSearchResults = (grid, query) => {
    cancelSearchScan();
    const token = activeSearchToken;
    const normalized = normalizeQuery(query);
    if (!normalized) return;

    if (RANGE_PATTERN.test(normalized)) {
      const reading = resolveRange(query);
      const result = document.createElement("button");
      result.type = "button";
      result.className = "bible-search-hit";
      result.disabled = !reading;
      result.dataset.action = "open-search-range";
      result.dataset.query = query;
      result.textContent = reading ? "Abrir " + query + " · " + getVersePreview(reading.pages[0].verseText)
        : "Confira o livro, o capítulo e o intervalo de versículos.";
      grid.replaceChildren(result);
      return;
    }
    if (bibleState.searchIndexReady && bibleSearchCache.has(normalized)) {
      const cached = bibleSearchCache.get(normalized);
      bibleSearchCache.delete(normalized);
      bibleSearchCache.set(normalized, cached);
      paintBibleSearchResults(grid, cached, normalized, parseReferenceQuery(normalized));
      return;
    }

    const ctx = buildBibleSearchContext(normalized);
    if (!ctx) return;
    const verses = bibleState.verseSearchEntries;
    const verseTop = [];
    let cursor = 0;

    const runChunk = () => {
      searchScanTimer = null;
      if (token !== activeSearchToken || !grid.isConnected) return;
      const start = performance.now();
      while (cursor < verses.length) {
        const end = Math.min(verses.length, cursor + SEARCH_CHUNK_VERSES);
        for (let i = cursor; i < end; i += 1) {
          const entry = verses[i];
          const chRefNorm = ctx.looksReference
            ? ctx.chRefByKey.get(`${entry.bookIdx}:${entry.chapterIndex}`) || ""
            : "";
          const score = scoreVerseSearchEntry(
            entry,
            chRefNorm,
            ctx.normalized,
            ctx.tokens,
            ctx.looksReference,
            ctx.referenceQuery,
            ctx.referenceTarget
          );
          if (score > 0) pushTopK(verseTop, { entry, score }, ctx.verseLimit);
        }
        cursor = end;
        if (cursor < verses.length && performance.now() - start >= 10) {
          searchScanTimer = setTimeout(runChunk, 0);
          return;
        }
      }
      const results = finalizeBibleSearch(ctx, verseTop);
      paintBibleSearchResults(grid, results, ctx.normalized, ctx.referenceQuery);
    };

    runChunk();
  };

  const getBookCode = (bookId) => {
    const upper = String(bookId || "").toUpperCase();
    if (upper.length <= 2) return upper;
    if (/^\d/.test(upper)) return upper;
    return upper.slice(0, 2);
  };

  const buildBibleIndex = (books) => {
    const booksById = {};
    const bookOrder = [];
    books.forEach((book) => {
      const bookId = String(book?.id || book?.abbrev || "").toLowerCase();
      if (!bookId) return;
      booksById[bookId] = {
        id: bookId,
        name: String(book?.name || bookId.toUpperCase()),
        chapters: Array.isArray(book?.chapters) ? book.chapters : []
      };
      bookOrder.push(bookId);
    });
    return { booksById, bookOrder };
  };

  const getActiveBook = () => {
    if (!bibleState.activeBookId) return null;
    return bibleState.booksById[bibleState.activeBookId] || null;
  };

  const getActiveChapter = () => {
    const book = getActiveBook();
    if (!book || bibleState.activeChapterIndex === null) return [];
    return book.chapters?.[bibleState.activeChapterIndex] || [];
  };

  const getThemeHref = () => {
    const link = document.getElementById("template-theme-link");
    return link ? link.getAttribute("href") || "" : "";
  };

  const getBibleDisplayData = () => {
    const reading = bibleState.reading;
    if (reading) return reading.pages[reading.position];
    let reference = "";
    let verseText = "";
    const book = getActiveBook();
    if (book && bibleState.activeChapterIndex !== null) {
      const chapterNumber = bibleState.activeChapterIndex + 1;
      const verses = Array.isArray(book.chapters)
        ? book.chapters[bibleState.activeChapterIndex] || []
        : [];
      const verseIndex =
        bibleState.activeVerseIndex !== null
          ? bibleState.activeVerseIndex
          : verses.length
            ? 0
            : null;
      const verseNumber = verseIndex !== null ? verseIndex + 1 : null;
      verseText = verseIndex !== null ? String(verses[verseIndex] || "") : "";
      reference = verseNumber ? `${book.name} ${chapterNumber}:${verseNumber}` : `${book.name} ${chapterNumber}`;
    }
    return { reference, verseText, bookName: book?.name || "" };
  };

  const isReaderViewActive = () => {
    const viewBooks = getElement("#view-books");
    if (!viewBooks) return false;
    return Boolean(viewBooks.querySelector("#bible-projection-container"));
  };

  const getBibleSessionPayload = () => ({
    translationId: String(bibleState.translationId || "").toLowerCase(),
    bookId: String(bibleState.activeBookId || "").toLowerCase(),
    chapterIndex: clampIndex(bibleState.activeChapterIndex ?? 0, Number.POSITIVE_INFINITY),
    verseIndex: clampIndex(bibleState.activeVerseIndex ?? 0, Number.POSITIVE_INFINITY),
    hasSelection: Boolean(
      isReaderViewActive() &&
      bibleState.activeBookId &&
        bibleState.activeChapterIndex !== null &&
        bibleState.activeVerseIndex !== null
    )
  });

  const saveBibleSessionState = async () => {
    if (bibleState.restoringSession) return;
    const api = getApi();
    if (!api || typeof api.save_ui_session_state !== "function") return;
    try {
      await api.save_ui_session_state({
        bibleState: getBibleSessionPayload()
      });
      bibleState.sessionLoaded = true;
    } catch (error) {
      // ignore persistence failures
    }
  };

  const scheduleBibleSessionSave = () => {
    if (bibleState.restoringSession) return;
    if (saveSessionTimer) {
      clearTimeout(saveSessionTimer);
    }
    saveSessionTimer = setTimeout(() => {
      saveSessionTimer = null;
      saveBibleSessionState();
    }, 180);
  };

  const readBibleSessionState = async () => {
    const api = getApi();
    if (!api || typeof api.get_ui_session_state !== "function") return null;
    try {
      const payload = await api.get_ui_session_state();
      const bibleSession = payload?.bibleState;
      if (!bibleSession || typeof bibleSession !== "object") return null;
      return {
        translationId: String(bibleSession.translationId || "").toLowerCase(),
        bookId: String(bibleSession.bookId || "").toLowerCase(),
        chapterIndex: clampIndex(bibleSession.chapterIndex ?? 0, Number.POSITIVE_INFINITY),
        verseIndex: clampIndex(bibleSession.verseIndex ?? 0, Number.POSITIVE_INFINITY),
        hasSelection: Boolean(bibleSession.hasSelection)
      };
    } catch (error) {
      return null;
    }
  };

  const buildBibleProjectionPayload = (options = {}) => {
    const forceBibleFallback = Boolean(options.forceBibleFallback);
    const { reference, verseText, bookName } = getBibleDisplayData();
    const chapterVerses = getActiveChapter();
    const fallbackVerse =
      !verseText && Array.isArray(chapterVerses) && chapterVerses.length
        ? String(chapterVerses[0] || "")
        : "";
    const displayVerse = verseText || fallbackVerse;
    const displayReference = reference || (bookName ? bookName : "Ref");
    const { themeMeta, themeHref, assetBase } = resolveBibleThemeContext();
    const slideSize = getThemeBibleSlideSize(themeMeta);
    const verseIndex = clampIndex(
      bibleState.activeVerseIndex ?? 0,
      Math.max(0, chapterVerses.length - 1)
    );
    const chapterIndex = clampIndex(
      bibleState.activeChapterIndex ?? 0,
      Number.POSITIVE_INFINITY
    );
    const syncKey = [
      String(bibleState.translationId || ""),
      String(bibleState.activeBookId || ""),
      String(chapterIndex),
      String(verseIndex),
      bibleState.reading ? String(bibleState.reading.position) + ":" + displayReference + ":" + displayVerse : ""
    ].join("::");
    if (syncKey !== bibleState.slideSyncKey) {
      bibleState.slideSyncKey = syncKey;
      bibleState.slideStartedAtMs = Date.now();
    }

    const accessibilityTrack = resolveAccessibilityTrackForBible();
    const accMode = String(bibleState.accessibility.mode || "hybrid").toLowerCase();
    const accWantsCamera = accMode === "camera" || accMode === "hybrid";
    const accWantsPack = accMode === "pack" || accMode === "hybrid";
    const signPackId = String(bibleState.accessibility.signPackId || "bzs").trim() || "bzs";
    const showGlossCaption = bibleState.accessibility.showGlossCaption !== false;
    const accActive =
      bibleState.accessibility.enabled &&
      (Boolean(accessibilityTrack) || accWantsCamera || (accWantsPack && Boolean(signPackId)));
    const accessibilityPayload = accActive
      ? {
          enabled: true,
          context: "bible",
          mode: accMode,
          position: bibleState.accessibility.position || "bottom-right",
          size: bibleState.accessibility.size || "medium",
          shape: bibleState.accessibility.shape || "rounded",
          cameraDeviceId: bibleState.accessibility.cameraDeviceId || "",
          cameraMirror: bibleState.accessibility.cameraMirror !== false,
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
          bpm: Number(bibleState.accessibility.bpm || 60),
          songBpm: Number(bibleState.accessibility.bpm || 60),
          maxRate: Number(bibleState.accessibility.maxRate || 1.8),
          signPackId,
          showGlossCaption,
          sourceText: String(displayVerse || ""),
          advanceMode: "per-slide",
          slideIndex: bibleState.reading?.position ?? verseIndex,
          slideCount: bibleState.reading?.pages.length ?? chapterVerses.length,
          slideSyncKey: syncKey,
          slideStartedAtMs: Number(bibleState.slideStartedAtMs || Date.now()),
          paused: Boolean(bibleState.accessibilityControl.paused),
          pauseToken: Number(bibleState.accessibilityControl.pauseToken || 0),
          restartToken: Number(bibleState.accessibilityControl.restartToken || 0),
          controls: {
            paused: Boolean(bibleState.accessibilityControl.paused),
            pauseToken: Number(bibleState.accessibilityControl.pauseToken || 0),
            restartToken: Number(bibleState.accessibilityControl.restartToken || 0)
          }
        }
      : { enabled: false };

    return {
      mode: "bible",
      template: "bible",
      slide: { type: "bible" },
      reference: displayReference,
      text: displayVerse,
      forceBibleFallback,
      themeMeta,
      themeHref,
      assetBase,
      slideSize,
      accessibility: accessibilityPayload
    };
  };

  const updateFreezeButton = (frozen, scope = null) => {
    const target = resolveBibleScope(scope);
    const button = target ? getElement("[data-action='toggle-freeze']", target) : null;
    if (button) {
      button.classList.toggle("freeze-active", Boolean(frozen));
    }
  };

  const isBibleSignPlaybackAvailable = () => {
    const accMode = String(bibleState.accessibility.mode || "hybrid").toLowerCase();
    const accWantsPack = (accMode === "pack" || accMode === "hybrid") && Boolean(bibleState.accessibility.signPackId);
    return Boolean(bibleState.accessibility.enabled && (bibleState.activeAccessibilityTrack || accWantsPack));
  };

  const updateBibleAccessibilityButtons = (scope = null) => {
    const target = resolveBibleScope(scope);
    if (!target) return;
    const controlsWrap = getElement(".bible-accessibility-controls", target);
    const pauseBtn = getElement("[data-action='toggle-bible-gif-pause']", target);
    const restartBtn = getElement("[data-action='restart-bible-gif']", target);
    const enabled = isBibleSignPlaybackAvailable();
    if (controlsWrap) {
      controlsWrap.classList.toggle("hidden", !enabled);
      controlsWrap.setAttribute("aria-hidden", enabled ? "false" : "true");
    }
    if (pauseBtn) {
      pauseBtn.disabled = !enabled;
      pauseBtn.classList.toggle("is-paused", Boolean(bibleState.accessibilityControl.paused));
      const pauseLabel = bibleState.accessibilityControl.paused
        ? "Retomar mídia de acessibilidade"
        : "Pausar mídia de acessibilidade";
      pauseBtn.setAttribute("aria-label", pauseLabel);
      pauseBtn.setAttribute("title", pauseLabel);
      pauseBtn.innerHTML = bibleState.accessibilityControl.paused
        ? '<i class="ph-bold ph-play text-base"></i>'
        : '<i class="ph-bold ph-pause text-base"></i>';
    }
    if (restartBtn) {
      restartBtn.disabled = !enabled;
      const restartLabel = "Reiniciar mídia de acessibilidade";
      restartBtn.setAttribute("aria-label", restartLabel);
      restartBtn.setAttribute("title", restartLabel);
    }
  };

  const renderProjectionStatus = (active) => {
    const badge = rootRef?.querySelector("#view-books #bible-live-badge");
    if (badge) badge.style.opacity = active ? "1" : "0";
  };

  const setProjectionFrozen = (frozen) => {
    const wasFrozen = Boolean(bibleState.projectionFrozen);
    const nextFrozen = Boolean(frozen);
    bibleState.projectionFrozen = nextFrozen;
    updateFreezeButton(bibleState.projectionFrozen);
    if (wasFrozen && !nextFrozen) {
      if (ownsProjection()) {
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

  const sendProjectionUpdate = () => {
    if (!ownsProjection() || !isReaderViewActive() || !getBibleDisplayData().verseText || bibleState.restoringSession) return;
    if (bibleState.projectionFrozen) return;
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.update_projection) return;
    const payload = buildBibleProjectionPayload();
    window.pywebview.api.update_projection(payload);
  };

  const getVersePreview = (text, limit = 64) => {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return "";
    if (clean.length <= limit) return clean;
    return `${clean.slice(0, limit - 3)}...`;
  };

  // O ajuste de texto da Bíblia é feito pelo ProjectionRenderer unificado (palco virtual 1280x720)
  const fitBibleText = () => {};

  const updateBreadcrumbs = () => {
    const path = getElement("#bible-path");
    if (!path) return;

    const tr = (key, fallback) =>
      (window.LevitaI18n && typeof window.LevitaI18n.t === "function" && window.LevitaI18n.t(key, fallback)) || fallback;
    const libraryLabel = escapeHtml(tr("biblia.library", "Biblioteca"));
    const book = getActiveBook();
    const hasChapter = bibleState.activeChapterIndex !== null;

    let html = `<button type="button" class="bible-path__item${!book ? " bible-path__item--current" : ""}" data-action="open-books">${libraryLabel}</button>`;
    if (book) {
      html += ` <span class="bible-path__sep" aria-hidden="true"><i class="ph-bold ph-caret-right"></i></span> <button type="button" class="bible-path__item${!hasChapter ? " bible-path__item--current" : ""}" data-action="open-chapters" data-book-id="${escapeHtml(book.id)}">${escapeHtml(book.name)}</button>`;
    }
    if (hasChapter) {
      const chapterNumber = bibleState.activeChapterIndex + 1;
      html += ` <span class="bible-path__sep" aria-hidden="true"><i class="ph-bold ph-caret-right"></i></span> <button type="button" class="bible-path__item bible-path__item--current" data-action="open-verses" data-chapter-index="${chapterNumber - 1}">Cap\u00edtulo ${chapterNumber}</button>`;
      html += ` <span class="bible-path__nav"><button type="button" class="bible-path__nav-btn" data-action="prev-chapter" title="Cap\u00edtulo anterior" aria-label="Cap\u00edtulo anterior"><i class="ph-bold ph-caret-left"></i></button><button type="button" class="bible-path__nav-btn" data-action="next-chapter" title="Pr\u00f3ximo cap\u00edtulo" aria-label="Pr\u00f3ximo cap\u00edtulo"><i class="ph-bold ph-caret-right"></i></button></span>`;
    }
    path.innerHTML = html;
  };

  const updateBibleReader = (scope, options = {}) => {
    const syncProjection = options?.syncProjection !== false;
    const target = resolveBibleScope(scope);
    if (!target) {
      if (syncProjection && ownsProjection()) {
        sendProjectionUpdate();
      }
      return;
    }

    const titleEl = getElement(".target-title", target);
    const referenceEl = getElement("#bible-reference", target);
    const verseTextEl = getElement("#bible-verse-text", target);
    const previewHost = getElement(".bible-screen", target);
    const getLivePreviewNode = () =>
      previewHost ? previewHost.querySelector(".bible-screen__live") : null;
    const legacyFrame = previewHost ? previewHost.querySelector(".bible-screen__frame") : null;
    if (previewHost) {
      previewResizeKey = `${Math.round(previewHost.clientWidth || 0)}x${Math.round(previewHost.clientHeight || 0)}`;
    }

    const payload = buildBibleProjectionPayload({ forceBibleFallback: false });
    const displayVerse = String(payload.text || "");
    const displayReference = String(payload.reference || "Ref");
    previewHost?.setLyrics?.(displayVerse);
    if (titleEl) titleEl.textContent = displayReference || "Ref";
    const controls = target.querySelector(".passage-controls");
    const reading = bibleState.reading;
    if (controls) {
      controls.hidden = !reading;
      if (reading) {
        const { position, pages, items, name } = reading;
        const page = pages[position];
        controls.querySelector("span").textContent = (name ? name + " · trecho " + (page.index + 1) + "/" + items.length : "Trecho")
          + " · tela " + (position + 1) + "/" + pages.length;
        controls.querySelector("[data-action=passage-prev]").disabled = position === 0;
        controls.querySelector("[data-action=passage-next]").disabled = position === pages.length - 1;
      }
    }

    const renderer = getRenderer();
    const monitor = getMonitor();
    const ensureLivePreviewNode = () => {
      if (!previewHost) return null;
      let live = getLivePreviewNode();
      if (!live) {
        live = document.createElement("div");
        live.className = "bible-screen__live";
        previewHost.appendChild(live);
      }
      return live;
    };
    const canRenderTemplate =
      ((monitor && typeof monitor.render === "function") ||
        (renderer && typeof renderer.renderProjection === "function")) &&
      previewHost;

    const renderLegacyPreviewState = () => {
      bibleState.previewFallbackActive = true;
      const live = getLivePreviewNode();
      if (live && monitor && typeof monitor.clear === "function") {
        monitor.clear(live);
      } else if (live) {
        live.innerHTML = "";
      }
      if (live) {
        live.classList.add("hidden");
        live.style.visibility = "";
      }
      if (previewHost) previewHost.classList.remove("bible-screen--template");
      if (legacyFrame) legacyFrame.style.display = "";
      if (referenceEl) {
        referenceEl.style.display = "";
        referenceEl.textContent = displayReference;
      }
      if (verseTextEl) {
        verseTextEl.style.display = "";
        verseTextEl.textContent = displayVerse ? `"${displayVerse}"` : "";
      }
    };

    if (canRenderTemplate) {
      const live = ensureLivePreviewNode();
      if (!live) {
        renderLegacyPreviewState();
      } else {
        live.classList.remove("hidden");
        live.style.visibility = "";
        if (legacyFrame) legacyFrame.style.display = "none";
        if (referenceEl) referenceEl.style.display = "none";
        if (verseTextEl) verseTextEl.style.display = "none";
        if (previewHost) previewHost.classList.add("bible-screen--template");

        try {
          if (monitor && typeof monitor.render === "function") {
            monitor.render({
              container: live,
              payload,
              preview: true,
              cover: false,
              skipGlobalThemeLink: true,
              disableAccessibilityOverlay: false,
              target: "bible-preview"
            });
          } else {
            renderer.renderProjection(payload, {
              container: live,
              preview: true,
              cover: false,
              skipGlobalThemeLink: true,
              disableAccessibilityOverlay: false
            });
          }
          bibleState.previewFallbackActive = false;
        } catch (error) {
          console.warn("bible template preview failed", error);
          renderLegacyPreviewState();
        }
      }
    } else {
      renderLegacyPreviewState();
    }
    updateBibleAccessibilityButtons(target);
    if (syncProjection) {
      sendProjectionUpdate();
    }
  };

  const renderVerseList = (scope, options = {}) => {
    const target = resolveBibleScope(scope);
    const verseList = getElement("#verses-list", target);
    if (!verseList) return;

    const verses = getActiveChapter();
    if (!verses.length) {
      lastVerseListKey = "";
      lastActiveVerseEl = null;
      verseList.innerHTML =
        "<div class=\"p-4 text-xs font-bold text-slate-400 uppercase tracking-widest\">Selecione um capítulo</div>";
      return;
    }

    if (bibleState.reading) {
      const { pages, position } = bibleState.reading;
      lastVerseListKey = "";
      lastActiveVerseEl = null;
      verseList.replaceChildren(...pages.map((page, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "verse-item" + (i === position ? " verse-item-active" : "");
        btn.dataset.action = "passage-page";
        btn.dataset.position = String(i);
        btn.textContent = page.reference + " · " + getVersePreview(page.verseText);
        if (i === position) btn.setAttribute("aria-current", "step");
        return btn;
      }));
      verseList.children[position]?.scrollIntoView?.({ block: "nearest" });
      return;
    }

    const chapterKey = `${bibleState.translationId}::${bibleState.activeBookId}::${bibleState.activeChapterIndex}`;
    if (
      lastVerseListKey === chapterKey &&
      verseList.dataset.chapterKey === chapterKey &&
      verseList.children.length === verses.length
    ) {
      // O(1) active verse toggle without rebuilding up to 176 verse DOM buttons.
      const nextEl =
        bibleState.activeVerseIndex !== null ? verseList.children[bibleState.activeVerseIndex] || null : null;
      if (lastActiveVerseEl && lastActiveVerseEl !== nextEl) {
        lastActiveVerseEl.classList.remove("verse-item-active");
      }
      if (nextEl) {
        nextEl.classList.add("verse-item-active");
        const scrollBlock = options?.scrollBlock || "nearest";
        nextEl.scrollIntoView?.({ behavior: "auto", block: scrollBlock, inline: "nearest" });
      }
      lastActiveVerseEl = nextEl;
      return;
    }

    lastVerseListKey = chapterKey;
    verseList.dataset.chapterKey = chapterKey;
    lastActiveVerseEl = null;
    verseList.textContent = "";
    const frag = document.createDocumentFragment();
    for (let index = 0; index < verses.length; index += 1) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = bibleState.activeVerseIndex === index;
      btn.className = isActive ? "verse-item verse-item-active" : "verse-item";
      btn.dataset.action = "select-verse";
      btn.dataset.verseIndex = String(index);
      const numSpan = document.createElement("span");
      numSpan.className = "font-black mr-2";
      numSpan.textContent = `${index + 1}.`;
      btn.append(numSpan, document.createTextNode(getVersePreview(verses[index])));
      frag.appendChild(btn);
      if (isActive) lastActiveVerseEl = btn;
    }
    verseList.appendChild(frag);

    if (lastActiveVerseEl && typeof lastActiveVerseEl.scrollIntoView === "function") {
      const activeItem = lastActiveVerseEl;
      const scrollBlock = options?.scrollBlock || "nearest";
      requestAnimationFrame(() => {
        if (activeItem.isConnected) {
          activeItem.scrollIntoView({ behavior: "auto", block: scrollBlock, inline: "nearest" });
        }
      });
    }
  };

  const renderNumberGrid = (grid, count, actionName, dataAttr, emptyLabel) => {
    if (!grid) return;
    if (!count) {
      grid.innerHTML = `<div class="col-span-full text-xs font-bold text-slate-400 uppercase tracking-widest">${emptyLabel}</div>`;
      return;
    }
    grid.textContent = "";
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i += 1) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.action = actionName;
      btn.dataset[dataAttr] = String(i);
      btn.className =
        "h-16 bg-white border border-slate-200 rounded-xl font-black text-slate-600 hover:border-brand-crimson hover:text-brand-crimson transition-all text-xl cursor-pointer chapter-card";
      btn.textContent = String(i + 1);
      frag.appendChild(btn);
    }
    grid.appendChild(frag);
  };

  const renderChaptersGrid = (scope) => {
    const book = getActiveBook();
    renderNumberGrid(
      getElement("#chapters-grid", scope || rootRef),
      book?.chapters?.length || 0,
      "open-chapter",
      "chapterIndex",
      "Sem capítulos"
    );
  };

  const renderVersesGrid = (scope) => {
    renderNumberGrid(
      getElement("#verses-grid", scope || rootRef),
      getActiveChapter().length,
      "open-verse",
      "verseIndex",
      "Sem versículos"
    );
  };

  const renderBookGrid = () => {
    cancelWindowZoom?.();
    const viewBooks = getElement("#view-books");
    if (!viewBooks) return;

    viewBooks.innerHTML = "<div id=\"books-grid\" class=\"bible-grid\"></div>";

    projection.refresh();
    const grid = getElement("#books-grid", viewBooks);
    if (!grid) return;

    const filterValue = normalizeQuery(bibleState.bookFilter);
    if (filterValue) {
      grid.className = "bible-search-shell";
      renderBibleSearchResults(grid, filterValue);
      return;
    }
    grid.className = "bible-grid";

    const scored = bibleState.bookOrder
      .map((bookId) => {
        const book = bibleState.booksById[bookId];
        if (!book) return null;
        if (!filterValue) return { bookId, score: 1 };
        const score = scoreBookMatch(book, filterValue);
        return { bookId, score };
      })
      .filter((item) => item && item.score > 0);
    let filteredBooks = filterValue
      ? scored.sort((a, b) => b.score - a.score).map((item) => item.bookId)
      : scored.map((item) => item.bookId);

    if (filterValue && !filteredBooks.length) {
      filteredBooks = bibleState.bookOrder.filter((bookId) => {
        const book = bibleState.booksById[bookId];
        if (!book) return false;
        const text = getBookSearchText(book);
        return text.includes(filterValue);
      });
    }

    if (!filteredBooks.length) {
      grid.innerHTML =
        "<div class=\"col-span-full text-xs font-bold text-slate-400 uppercase tracking-widest\">Nenhum livro encontrado</div>";
      return;
    }

    grid.textContent = "";
    const frag = document.createDocumentFragment();
    for (let i = 0; i < filteredBooks.length; i += 1) {
      const book = bibleState.booksById[filteredBooks[i]];
      if (!book) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bible-card aspect-[3/4] rounded-2xl flex flex-col items-center justify-center relative overflow-hidden shadow-sm cursor-pointer group";
      btn.dataset.action = "open-book";
      btn.dataset.bookId = book.id;
      btn.innerHTML = `<div class="absolute top-0 left-0 w-full h-1.5 bg-brand-crimson"></div><span class="book-code-bg font-black text-slate-100 group-hover:text-brand-crimson/10 transition-all select-none">${escapeHtml(getBookCode(book.id))}</span><i class="ph-fill ph-book-open text-slate-300 group-hover:text-brand-crimson transition-all relative z-10"></i><h3 class="mt-4 font-black text-slate-600 uppercase tracking-tighter group-hover:text-brand-crimson transition-colors z-10">${escapeHtml(book.name)}</h3>`;
      frag.appendChild(btn);
    }
    grid.appendChild(frag);
  };

  const setViewContainerMode = (mode) => {
    const view = getElement("#view-books");
    if (!view) return;
    if (mode === "reader") {
      view.style.padding = "0";
      view.style.overflow = "hidden";
    } else {
      view.style.padding = "";
      view.style.overflowY = "auto";
      view.style.overflowX = "hidden";
    }
    view.scrollTop = 0;
  };

  const setView = (nextType, options = {}) => {
    const viewBooks = getElement("#view-books");
    if (!viewBooks) return;
    if (nextType === "books") {
      setViewContainerMode("books");
      renderBookGrid();
      projection.refresh();
      updateBreadcrumbs();
      return;
    }
    const template = getElement(`#content-${nextType}`);
    if (!template) return;
    cancelWindowZoom?.();
    cancelSearchScan();
    const prevLive = viewBooks.querySelector(".bible-screen__live");
    if (prevLive) getMonitor()?.clear?.(prevLive);
    lastVerseListKey = "";
    lastActiveVerseEl = null;
    setViewContainerMode(nextType);
    viewBooks.innerHTML = template.innerHTML;
    projection.refresh();
    window.LevitaTouch.attach(viewBooks.querySelector(".bible-screen"), moveBibleVerse, "Versos");
    if (nextType === "chapters") {
      const book = getActiveBook();
      const title = getElement(".target-title", viewBooks);
      if (title) title.innerText = book ? book.name : "LIVRO";
      renderChaptersGrid(viewBooks);
    } else if (nextType === "verses") {
      const chapterNumber =
        bibleState.activeChapterIndex !== null ? bibleState.activeChapterIndex + 1 : 0;
      const title = getElement(".target-title", viewBooks);
      if (title) title.innerText = `CAPÍTULO ${chapterNumber}`;
      renderVersesGrid(viewBooks);
    } else if (nextType === "reader") {
      updateBibleReader(viewBooks, options);
      renderVerseList(viewBooks, { scrollBlock: "center" });
      updateFreezeButton(bibleState.projectionFrozen, viewBooks);
      updateBibleAccessibilityButtons(viewBooks);
    }
    updateBreadcrumbs();
  };

  const resetBible = () => {
    bibleState.reading = null;
    if (searchInputTimer) {
      clearTimeout(searchInputTimer);
      searchInputTimer = null;
    }
    bibleState.activeBookId = "";
    bibleState.activeChapterIndex = null;
    bibleState.activeVerseIndex = null;
    bibleState.bookFilter = "";
    bibleState.searchResults = {
      books: [],
      chapters: [],
      verses: [],
      firstAction: null
    };
    const searchInput = getElement("#bible-search");
    if (searchInput) searchInput.value = "";
    setView("books");
    scheduleBibleSessionSave();
  };

  const selectBibleVerse = (verseIndex) => {
    bibleState.reading = null;
    const index = Number(verseIndex);
    if (Number.isNaN(index)) return;
    bibleState.activeVerseIndex = index;
    updateBibleReader();
    renderVerseList();
    scheduleBibleSessionSave();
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

  const displayPassage = (reading, position = reading.position) => {
    const page = reading.pages[position];
    if (!page) return;
    if (searchInputTimer) clearTimeout(searchInputTimer);
    searchInputTimer = null;
    bibleState.bookFilter = "";
    const input = getElement("#bible-search");
    input.value = "";
    input.blur();
    bibleState.reading = reading;
    reading.position = position;
    bibleState.activeBookId = page.bookId;
    bibleState.activeChapterIndex = page.chapter;
    bibleState.activeVerseIndex = page.start;
    if (isReaderViewActive()) {
      updateBibleReader();
      renderVerseList();
      updateBreadcrumbs();
    } else setView("reader");
    scheduleBibleSessionSave();
  };

  const moveBibleVerse = (direction) => {
    if (bibleState.reading) {
      displayPassage(bibleState.reading, bibleState.reading.position + direction);
      return;
    }
    if (bibleState.activeChapterIndex === null) return;
    const verses = getActiveChapter();
    if (!verses.length) return;
    if (bibleState.activeVerseIndex === null) return;
    const current = Number(bibleState.activeVerseIndex);
    if (Number.isNaN(current)) return;
    const nextIndex = Math.max(0, Math.min(verses.length - 1, current + direction));
    if (nextIndex === current) return;
    bibleState.activeVerseIndex = nextIndex;
    updateBibleReader();
    renderVerseList();
    scheduleBibleSessionSave();
  };

  const moveChapter = (direction) => {
    const book = getActiveBook();
    if (!book) return;
    const total = Array.isArray(book.chapters) ? book.chapters.length : 0;
    if (!total) return;
    const current = Number(bibleState.activeChapterIndex ?? 0);
    const nextIndex = Math.max(0, Math.min(total - 1, current + direction));
    if (nextIndex === current) return;
    bibleState.activeChapterIndex = nextIndex;
    bibleState.activeVerseIndex = 0;
    setView("reader");
    scheduleBibleSessionSave();
  };

  const showTapHint = (host, direction) => {
    if (!host) return;
    if (window.LevitaStageNavHint?.show) {
      window.LevitaStageNavHint.show(host, direction);
      return;
    }
    const sideClass = direction > 0 ? "levita-stage-nav-hint--next" : "levita-stage-nav-hint--prev";
    host.querySelectorAll(`.levita-stage-nav-hint.${sideClass}`).forEach((el) => el.remove());
    const hint = document.createElement("div");
    hint.className = `levita-stage-nav-hint ${sideClass}`;
    hint.innerHTML = `<i class="ph-bold ${direction > 0 ? "ph-caret-right" : "ph-caret-left"}"></i>`;
    host.appendChild(hint);
    hint.addEventListener(
      "animationend",
      () => {
        hint.remove();
      },
      { once: true }
    );
  };

  const renderTranslations = (translations) => {
    const select = getElement("#bible-translation");
    if (!select) return;
    if (!translations.length) {
      select.innerHTML = "<option value=\"\">---</option>";
      return;
    }
    select.innerHTML = translations
      .map((translation) => {
        const id = escapeHtml(translation?.id || "");
        const label = escapeHtml(translation?.label || translation?.id || "");
        return `<option value=\"${id}\">${label}</option>`;
      })
      .join("");
    if (bibleState.translationId) {
      select.value = bibleState.translationId;
    }
  };

  const applyBibleSessionState = (session) => {
    if (!session || typeof session !== "object") return false;
    if (!session.hasSelection) {
      bibleState.activeBookId = "";
      bibleState.activeChapterIndex = null;
      bibleState.activeVerseIndex = null;
      return false;
    }
    const requestedBookId = String(session.bookId || "").toLowerCase();
    if (!requestedBookId || !bibleState.booksById[requestedBookId]) {
      bibleState.activeBookId = "";
      bibleState.activeChapterIndex = null;
      bibleState.activeVerseIndex = null;
      return false;
    }

    const book = bibleState.booksById[requestedBookId];
    const chapterCount = Array.isArray(book?.chapters) ? book.chapters.length : 0;
    if (!chapterCount) {
      bibleState.activeBookId = requestedBookId;
      bibleState.activeChapterIndex = 0;
      bibleState.activeVerseIndex = 0;
      return true;
    }

    const chapterIndex = clampIndex(session.chapterIndex, chapterCount - 1);
    const chapter = Array.isArray(book.chapters) ? book.chapters[chapterIndex] || [] : [];
    const verseCount = Array.isArray(chapter) ? chapter.length : 0;
    const verseIndex = clampIndex(session.verseIndex, Math.max(0, verseCount - 1));

    bibleState.activeBookId = requestedBookId;
    bibleState.activeChapterIndex = chapterIndex;
    bibleState.activeVerseIndex = verseIndex;
    return true;
  };

  const applyBibleSelectionPreserved = (selection) => {
    if (!selection || !selection.bookId) return false;
    const requestedBookId = String(selection.bookId).toLowerCase();
    const book = bibleState.booksById[requestedBookId];
    if (!book) return false;
    bibleState.activeBookId = requestedBookId;
    const chapterCount = Array.isArray(book.chapters) ? book.chapters.length : 0;
    if (selection.chapterIndex === null || selection.chapterIndex === undefined || !chapterCount) {
      bibleState.activeChapterIndex = null;
      bibleState.activeVerseIndex = null;
      return true;
    }
    const chapterIndex = clampIndex(selection.chapterIndex, chapterCount - 1);
    bibleState.activeChapterIndex = chapterIndex;
    const verses = Array.isArray(book.chapters[chapterIndex]) ? book.chapters[chapterIndex] : [];
    if (selection.verseIndex === null || selection.verseIndex === undefined || !verses.length) {
      bibleState.activeVerseIndex = null;
      return true;
    }
    bibleState.activeVerseIndex = clampIndex(selection.verseIndex, Math.max(0, verses.length - 1));
    return true;
  };

  const loadTranslation = async (translationId, options = {}) => {
    if (!window.pywebview || !window.pywebview.api) return;
    const generation = ++searchIndexGeneration;
    try {
      const payload = await window.pywebview.api.load_translation(translationId);
      if (generation !== searchIndexGeneration) return;
      const books = Array.isArray(payload?.books) ? payload.books : [];
      const { booksById, bookOrder } = buildBibleIndex(books);
      bibleState.books = books;
      bibleState.booksById = booksById;
      bibleState.bookOrder = bookOrder;
      bibleState.bookTextCache.clear();
      bibleSearchCache.clear();
      bibleState.searchBooks = [];
      bibleState.chapterSearchEntries = [];
      bibleState.verseSearchEntries = [];
      bibleState.searchIndexReady = false;
      if (searchIndexStartTimer) clearTimeout(searchIndexStartTimer);
      searchIndexStartTimer = setTimeout(() => {
        searchIndexStartTimer = null;
        buildBibleSearchEntries(books, generation);
      }, 0);
      bibleState.searchResults = {
        books: [],
        chapters: [],
        verses: [],
        firstAction: null
      };
      bibleState.translationId = payload?.id || translationId;
      const passageButton = getElement("#bible-passages");
      if (passageButton) passageButton.disabled = !books.length || !window.LevitaBiblePassages;
      if (bibleState.reading && bibleState.reading.translation !== bibleState.translationId) bibleState.reading = null;
      if (bibleState.reading && options.sessionState) {
        displayPassage(bibleState.reading);
        return;
      }

      const restored = Boolean(
        (options?.sessionState && applyBibleSessionState(options.sessionState)) ||
          (options?.preserveSelection &&
            applyBibleSelectionPreserved(options.preserveSelection))
      );
      if (!restored) {
        bibleState.activeBookId = "";
        bibleState.activeChapterIndex = null;
        bibleState.activeVerseIndex = null;
      }

      renderBookGrid();
      updateBreadcrumbs();
      if (restored) {
        restoreSelectionView();
      } else {
        setView("books");
      }
      scheduleBibleSessionSave();
    } catch (error) {
      console.error("Falha ao carregar Biblia.", error);
    }
  };

  const initBible = async () => {
    if (!window.pywebview || !window.pywebview.api) return;
    try {
      bibleState.restoringSession = true;
      const sessionState = await readBibleSessionState();
      const translations = await window.pywebview.api.list_translations();
      bibleState.translations = Array.isArray(translations) ? translations : [];
      const defaultId = bibleState.translations[0]?.id || "";
      const requestedTranslationId = String(sessionState?.translationId || "").toLowerCase();
      const availableTranslations = new Set(
        bibleState.translations.map((item) => String(item?.id || "").toLowerCase())
      );
      const selectedTranslationId = availableTranslations.has(requestedTranslationId)
        ? requestedTranslationId
        : defaultId;
      bibleState.translationId = selectedTranslationId;
      renderTranslations(bibleState.translations);
      if (selectedTranslationId) {
        await loadTranslation(selectedTranslationId, { sessionState });
      } else {
        renderBookGrid();
      }
      bibleState.sessionLoaded = true;
      bibleState.restoringSession = false;
      scheduleBibleSessionSave();
    } catch (error) {
      bibleState.restoringSession = false;
      console.error("Falha ao iniciar Biblia.", error);
    }
  };

  const animateBiblePassage = (panel, origin, onComplete) => {
    const bibleAnimEnabled = window.LevitaSystemParameters?.getCurrent?.()?.bibleAnimations !== false;
    if (!bibleAnimEnabled) {
      onComplete?.();
      return null;
    }
    const bounds = panel?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height || typeof panel?.animate !== "function") {
      onComplete?.();
      return null;
    }
    const resolvedOrigin =
      origin && origin.width > 0 && origin.height > 0
        ? origin
        : {
            left: bounds.left + bounds.width / 2 - 40,
            top: bounds.top + bounds.height / 2 - 40,
            width: 80,
            height: 80
          };
    const cx = Math.max(bounds.left, Math.min(bounds.right, resolvedOrigin.left + resolvedOrigin.width / 2));
    const cy = Math.max(bounds.top, Math.min(bounds.bottom, resolvedOrigin.top + resolvedOrigin.height / 2));
    const localX = cx - bounds.left;
    const localY = cy - bounds.top;

    const baseSize = 96;
    const baseRadius = baseSize / 2;
    const maxRadius = Math.hypot(
      Math.max(localX, bounds.width - localX),
      Math.max(localY, bounds.height - localY)
    ) + 40;
    const startScale = Math.max(0.25, (Math.min(resolvedOrigin.width, resolvedOrigin.height) * 0.55) / baseSize);
    const targetScale = Math.min(6, Math.max(1.8, (maxRadius / baseRadius) * 1.05));

    const overlay = document.createElement("div");
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.cssText = [
      "position: fixed",
      `left: ${bounds.left}px`,
      `top: ${bounds.top}px`,
      `width: ${bounds.width}px`,
      `height: ${bounds.height}px`,
      "overflow: hidden",
      "pointer-events: none",
      "z-index: 9999",
      "contain: layout paint style"
    ].join(";");
    document.body.appendChild(overlay);

    const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
    const ringConfigs = [
      {
        border: "3px solid rgba(153, 27, 27, 0.72)",
        background: "rgba(153, 27, 27, 0.05)",
        duration: 380,
        delay: 0
      },
      {
        border: "2.5px solid rgba(217, 119, 6, 0.60)",
        background: "transparent",
        duration: 440,
        delay: 45
      }
    ];

    const animations = [];

    ringConfigs.forEach((cfg) => {
      const ring = document.createElement("div");
      ring.style.cssText = [
        "position: absolute",
        `left: ${localX}px`,
        `top: ${localY}px`,
        `width: ${baseSize}px`,
        `height: ${baseSize}px`,
        "border-radius: 50%",
        "box-sizing: border-box",
        `background: ${cfg.background}`,
        `border: ${cfg.border}`,
        "pointer-events: none"
      ].join(";");
      overlay.appendChild(ring);

      const anim = ring.animate([
        { transform: `translate(-50%, -50%) scale(${startScale.toFixed(3)})`, opacity: 0.9 },
        { transform: `translate(-50%, -50%) scale(${targetScale.toFixed(3)})`, opacity: 0 }
      ], {
        duration: cfg.duration,
        delay: cfg.delay,
        easing,
        fill: "both"
      });
      animations.push(anim);
    });

    const panelAnim = panel.animate([
      { opacity: 0.15, transform: "scale(0.975)" },
      { opacity: 1, transform: "scale(1)" }
    ], {
      duration: 280,
      easing,
      fill: "none"
    });
    animations.push(panelAnim);

    let finished = false;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      animations.forEach((a) => {
        try {
          a.cancel();
        } catch (_) {}
      });
      overlay.remove();
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(doneTimer);
      clearTimeout(cleanupTimer);
      onComplete?.();
    };

    const doneTimer = setTimeout(finish, 300);
    const cleanupTimer = setTimeout(() => {
      finish();
      cleanup();
    }, 520);

    return () => {
      clearTimeout(doneTimer);
      clearTimeout(cleanupTimer);
      cleanup();
    };
  };

  const triggerWindowZoom = (cardElement, nextType) => {
    if (!cardElement || !rootRef) {
      setView(nextType);
      return;
    }
    const origin = cardElement.getBoundingClientRect();
    setView(nextType, { syncProjection: false });
    cancelWindowZoom = animateBiblePassage(getElement("#view-books"), origin, () => {
      cancelWindowZoom = null;
      if (nextType === "reader") sendProjectionUpdate();
    });
  };

  const showBibleToast = (message, type = "success") => {
    if (!message || !document.body) return;
    const resolvedType =
      type === true ? "error" : type === false ? "success" : String(type || "success");
    document.querySelectorAll(".levita-toast").forEach((el) => el.remove());
    const toast = document.createElement("div");
    toast.setAttribute("role", "status");
    toast.className = `levita-toast${
      resolvedType === "error"
        ? " levita-toast--error"
        : resolvedType === "warning"
          ? " levita-toast--warning"
          : ""
    }`;
    toast.textContent = String(message);
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("levita-toast--visible"));
    setTimeout(() => {
      toast.classList.remove("levita-toast--visible");
      setTimeout(() => toast.remove(), 320);
    }, 3000);
  };

  const handleClick = async (event) => {
    const action = event.target.closest("[data-action]");
    if (!action) {
      return;
    }

    const actionType = action.dataset.action;
    if (actionType === "passage-prev" || actionType === "passage-next") {
      moveBibleVerse(actionType === "passage-next" ? 1 : -1);
      return;
    }
    if (actionType === "passage-page" && bibleState.reading) {
      displayPassage(bibleState.reading, Number(action.dataset.position));
      return;
    }
    if (actionType === "passage-stop") {
      bibleState.reading = null;
      setView("reader");
      scheduleBibleSessionSave();
      return;
    }
    if (actionType === "open-search-range") {
      openRange(action.dataset.query);
      return;
    }
    if (actionType.startsWith("open-") || actionType === "prev-chapter" || actionType === "next-chapter") {
      bibleState.reading = null;
    }
    if (actionType === "open-books") {
      resetBible();
      return;
    }

    if (actionType === "open-chapters") {
      const bookId = action.dataset.bookId || bibleState.activeBookId;
      if (!bookId) return;
      bibleState.activeBookId = String(bookId).toLowerCase();
      bibleState.activeChapterIndex = null;
      bibleState.activeVerseIndex = null;
      setView("chapters");
      scheduleBibleSessionSave();
      return;
    }

    if (actionType === "open-verses") {
      const index = Number(action.dataset.chapterIndex ?? bibleState.activeChapterIndex ?? 0);
      if (Number.isNaN(index)) return;
      bibleState.activeChapterIndex = index;
      bibleState.activeVerseIndex = null;
      setView("verses");
      scheduleBibleSessionSave();
      return;
    }

    if (actionType === "next-chapter") {
      moveChapter(1);
      return;
    }

    if (actionType === "prev-chapter") {
      moveChapter(-1);
      return;
    }

    if (actionType === "open-book") {
      const bookId = action.dataset.bookId;
      if (!bookId) return;
      bibleState.activeBookId = String(bookId).toLowerCase();
      bibleState.activeChapterIndex = null;
      bibleState.activeVerseIndex = null;
      triggerWindowZoom(action, "chapters");
      scheduleBibleSessionSave();
      return;
    }

    if (actionType === "open-search-book") {
      const bookId = action.dataset.bookId;
      if (!bookId) return;
      const rawChapterIndex = action.dataset.chapterIndex;
      const rawVerseIndex = action.dataset.verseIndex;
      const chapterIndex =
        rawChapterIndex == null || rawChapterIndex === "" ? null : Number(rawChapterIndex);
      const verseIndex =
        rawVerseIndex == null || rawVerseIndex === "" ? null : Number(rawVerseIndex);
      applyBibleSelection({
        bookId,
        chapterIndex: Number.isNaN(chapterIndex) ? null : chapterIndex,
        verseIndex: Number.isNaN(verseIndex) ? null : verseIndex
      }, action);
      return;
    }

    if (actionType === "open-search-chapter") {
      const bookId = action.dataset.bookId;
      const chapterIndex = Number(action.dataset.chapterIndex);
      if (!bookId || Number.isNaN(chapterIndex)) return;
      applyBibleSelection({ bookId, chapterIndex, verseIndex: null }, action);
      return;
    }

    if (actionType === "open-search-verse") {
      const bookId = action.dataset.bookId;
      const chapterIndex = Number(action.dataset.chapterIndex);
      const verseIndex = Number(action.dataset.verseIndex);
      if (!bookId || Number.isNaN(chapterIndex) || Number.isNaN(verseIndex)) return;
      applyBibleSelection({ bookId, chapterIndex, verseIndex }, action);
      return;
    }

    if (actionType === "open-chapter") {
      const index = Number(action.dataset.chapterIndex);
      if (Number.isNaN(index)) return;
      bibleState.activeChapterIndex = index;
      bibleState.activeVerseIndex = null;
      triggerWindowZoom(action, "verses");
      scheduleBibleSessionSave();
      return;
    }

    if (actionType === "open-verse") {
      const index = Number(action.dataset.verseIndex);
      if (Number.isNaN(index)) return;
      bibleState.activeVerseIndex = index;
      triggerWindowZoom(action, "reader");
      scheduleBibleSessionSave();
      return;
    }

    if (actionType === "select-verse") {
      const index = Number(action.dataset.verseIndex);
      if (Number.isNaN(index)) return;
      selectBibleVerse(index);
      return;
    }

    if (actionType === "toggle-bible-project") {
      projection.toggle();
      return;
    }

    if (actionType === "toggle-bible-gif-pause") {
      if (!isBibleSignPlaybackAvailable()) return;
      bibleState.accessibilityControl.paused = !bibleState.accessibilityControl.paused;
      bibleState.accessibilityControl.pauseToken += 1;
      updateBibleAccessibilityButtons();
      sendProjectionUpdate();
      return;
    }

    if (actionType === "restart-bible-gif") {
      if (!isBibleSignPlaybackAvailable()) return;
      bibleState.accessibilityControl.paused = false;
      bibleState.accessibilityControl.restartToken += 1;
      updateBibleAccessibilityButtons();
      sendProjectionUpdate();
      return;
    }

    if (actionType === "toggle-freeze") {
      const nextFrozen = !bibleState.projectionFrozen;
      emitProjectionFrozen(nextFrozen);
      return;
    }

    if (actionType === "reset-bible") {
      resetBible();
    }
  };

  const handlePointerDown = (event) => {
    if (!event || !event.target || event.button !== 0) return;
    if (isInputFocused()) return;
    const container = event.target.closest("#bible-projection-container");
    if (!container) return;
    if (event.target.closest("button, a, input, select, textarea, [data-action]")) return;
    const hintHost =
      event.target.closest(".bible-screen") ||
      container.querySelector(".bible-screen") ||
      container;
    const rect = hintHost.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const direction = x >= rect.width / 2 ? 1 : -1;
    showTapHint(hintHost, direction);
    moveBibleVerse(direction);
  };

  const handleInput = (event) => {
    const target = event.target;
    if (!target) return;
    if (target.id === "bible-search") {
      const value = target.value || "";
      bibleState.bookFilter = value;
      if (searchInputTimer) {
        clearTimeout(searchInputTimer);
      }
      searchInputTimer = setTimeout(() => {
        searchInputTimer = null;
        if (normalizeQuery(value)) {
          setViewContainerMode("books");
          renderBookGrid();
          updateBreadcrumbs();
          return;
        }
        bibleState.searchResults = {
          books: [],
          chapters: [],
          verses: [],
          firstAction: null
        };
        restoreSelectionView();
        updateBreadcrumbs();
      }, 90);
    }
  };

  const handleChange = (event) => {
    const target = event.target;
    if (!target) return;
    if (target.id === "bible-translation") {
      bibleState.reading = null;
      const value = target.value || "";
      if (value) {
        const preserveSelection = bibleState.activeBookId
          ? {
              bookId: bibleState.activeBookId,
              chapterIndex: bibleState.activeChapterIndex,
              verseIndex: bibleState.activeVerseIndex
            }
          : null;
        loadTranslation(value, { preserveSelection });
      }
    }
  };

  const handleResize = () => {
    fitBibleText();
    scheduleBiblePreviewRefresh();
  };

  const handleSearchKeyDown = (event) => {
    if (!event || event.key !== "Enter") return;
    const query = normalizeQuery(event.target.value);
    if (RANGE_PATTERN.test(query)) {
      event.preventDefault();
      openRange(query);
      return;
    }
    const direct = parseReferenceQuery(query);
    if (direct) {
      const resolved = getReferenceTarget(direct);
      event.preventDefault();
      if (!resolved || resolved.chapterNumber !== direct.chapter ||
          (direct.verse != null && resolved.verseIndex + 1 !== direct.verse)) {
        return showBibleToast("Confira a referência bíblica.", "warning");
      }
      clearTimeout(searchInputTimer);
      searchInputTimer = null;
      event.target.value = "";
      event.target.blur();
      bibleState.bookFilter = "";
      applyBibleSelection(resolved);
      return;
    }
    const target = bibleState.searchResults?.firstAction;
    if (!target) return;
    event.preventDefault();
    if (target.type === "book") {
      applyBibleSelection({
        bookId: target.bookId,
        chapterIndex: target.chapterIndex,
        verseIndex: target.verseIndex
      });
      return;
    }
    if (target.type === "chapter") {
      applyBibleSelection({
        bookId: target.bookId,
        chapterIndex: target.chapterIndex,
        verseIndex: null
      });
      return;
    }
    applyBibleSelection({
      bookId: target.bookId,
      chapterIndex: target.chapterIndex,
      verseIndex: target.verseIndex
    });
  };

  const init = ({ root, app, entryOrigin }) => {
    rootRef = root;
    appRef = app || window.LevitaApp || null;
    cleanupTasks = [];
    headerDomCache.clear();
    lastVerseListKey = "";
    lastActiveVerseEl = null;
    if (appRef && typeof appRef.ensureBibleTemplate === "function") {
      Promise.resolve(appRef.ensureBibleTemplate()).then(() => {
        if (rootRef && isReaderViewActive()) updateBibleReader(null, { syncProjection: false });
      }).catch(() => {});
    }

    if (appRef && typeof appRef.getAccessibilityState === "function") {
      bibleState.accessibility = normalizeAccessibilityState(appRef.getAccessibilityState());
    } else {
      bibleState.accessibility = normalizeAccessibilityState({
        enabled: getStoredValue("levitaAccessibilityEnabled") === "1",
        mode: getStoredValue("levitaAccessibilityMode") || "hybrid",
        bpm: getStoredValue("levitaAccessibilityBpm") || 60,
        maxRate: getStoredValue("levitaAccessibilityMaxRate") || 1.8,
        signPackId: getStoredValue("levitaAccessibilitySignPack") || "bzs",
        showGlossCaption: getStoredValue("levitaAccessibilityGlossCaption") !== "0"
      });
    }
    bibleState.accessibilityControl = {
      paused: false,
      pauseToken: 0,
      restartToken: 0
    };

    window.LevitaBiblePassages?.create({
      root: rootRef, state: bibleState, play: displayPassage,
      live: () => ownsProjection() && !bibleState.projectionFrozen
    });
    addListener(rootRef, "click", handleClick);
    addListener(rootRef, "pointerdown", handlePointerDown);
    addListener(rootRef, "input", handleInput);
    addListener(rootRef, "change", handleChange);
    addListener(window, "resize", handleResize);
    cleanupTasks.push(() => {
      previewResizeKey = "";
      cancelPreviewResizeFrame();
    });
    const searchInput = getElement("#bible-search");
    if (searchInput) {
      addListener(searchInput, "keydown", handleSearchKeyDown);
    }

    addListener(document, "keydown", (event) => {
      if (!isReaderViewActive()) return;
      if (document.querySelector(".levita-confirm-backdrop, #levita-onboarding, dialog[open]")) return;
      if (isInputFocused() || event.ctrlKey || event.metaKey || event.altKey) return;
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
        moveBibleVerse(1);
        showTapHint(getElement(".bible-screen"), 1);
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
        moveBibleVerse(-1);
        showTapHint(getElement(".bible-screen"), -1);
      }
    });

    if (window.pywebview && window.pywebview.api) {
      initBible();
    } else {
      pywebviewHandler = () => initBible();
      window.addEventListener("pywebviewready", pywebviewHandler);
      cleanupTasks.push(() => window.removeEventListener("pywebviewready", pywebviewHandler));
    }

    renderBookGrid();
    updateBreadcrumbs();
    setViewContainerMode("books");
    loadAccessibilityTracks().then(() => {
      updateBibleAccessibilityButtons();
      sendProjectionUpdate();
    });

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
      id: "biblia",
      button: () => rootRef?.querySelector("#view-books [data-action='toggle-bible-project']"),
      render: renderProjectionStatus,
      ready: () => isReaderViewActive() && Boolean(getBibleDisplayData().verseText),
      theme: () => resolveBibleThemeContext().themeHref,
      toast: showBibleToast,
      send: sendProjectionUpdate
    });

    if (appRef && typeof appRef.onTemplatesChanged === "function") {
      templateUnsubscribe = appRef.onTemplatesChanged(() => {
        requestAnimationFrame(() => updateBibleReader());
      });
    } else {
      templateHandler = () => {
        requestAnimationFrame(() => updateBibleReader());
      };
      window.addEventListener("levitaTemplatesChanged", templateHandler);
    }

      if (appRef && typeof appRef.onAccessibilityChanged === "function") {
        accessibilityUnsubscribe = appRef.onAccessibilityChanged((value) => {
          const wasEnabled = bibleState.accessibility.enabled;
          bibleState.accessibility = normalizeAccessibilityState(value);
          resolveAccessibilityTrackForBible();
          updateBibleAccessibilityButtons();
          if (wasEnabled !== bibleState.accessibility.enabled) updateBibleReader();
          else sendProjectionUpdate();
        });
      }

      accessibilityTracksHandler = (event) => {
        const tracks = event?.detail?.tracks;
        if (Array.isArray(tracks)) {
          bibleState.accessibilityTracks = tracks.filter(hasTrackMedia);
          resolveAccessibilityTrackForBible();
          updateBibleAccessibilityButtons();
          sendProjectionUpdate();
          return;
        }
        loadAccessibilityTracks();
      };
      window.addEventListener("levitaAccessibilityTracksChanged", accessibilityTracksHandler);

      const quickImportBtn = getElement("#bible-import-quick");
      if (quickImportBtn) {
        const label = quickImportBtn.querySelector("span");
        const tr = (key, fallback) => window.LevitaI18n?.t(key, fallback) || fallback;
        const setLabel = (key, fallback) => {
          label.dataset.i18n = key;
          label.textContent = tr(key, fallback);
        };

        addListener(quickImportBtn, "click", async () => {
          const api = getApi();
          if (!api || typeof api.select_bible_file !== "function" || typeof api.import_bible !== "function") {
            showBibleToast(tr("biblia.importBibleDesktopOnly", "Importação disponível apenas no aplicativo desktop."), true);
            return;
          }
          const errorMessage = tr("biblia.importBibleError", "Não foi possível importar o arquivo da Bíblia.");
          quickImportBtn.disabled = true;
          try {
            const selected = await api.select_bible_file();
            if (!selected) return;

            quickImportBtn.setAttribute("aria-busy", "true");
            setLabel("biblia.importBibleProgress", "Importando…");
            const res = await api.import_bible(selected, "", "");
            if (res?.status !== "ok" || !res.id || !res.bookCount) {
              showBibleToast(res?.message || errorMessage, true);
              return;
            }

            const translations = await api.list_translations();
            if (quickImportBtn.isConnected) {
              const importedId = String(res.id).toLowerCase();
              bibleState.translations = Array.isArray(translations) ? translations : [];
              bibleState.translationId = importedId;
              renderTranslations(bibleState.translations);
              if (bibleState.bookFilter) resetBible();
              await loadTranslation(importedId);
            }
            const successMessage = tr("biblia.importBibleSuccess", "Bíblia importada com sucesso!");
            showBibleToast(`${successMessage} ${res.label || res.id}`);
          } catch (error) {
            console.error("Falha na importação da Bíblia.", error);
            showBibleToast(errorMessage, true);
          } finally {
            quickImportBtn.disabled = false;
            quickImportBtn.removeAttribute("aria-busy");
            setLabel("biblia.importBible", "Importar Bíblia");
          }
        });
      }
  };

  const cleanup = () => {
    if (saveSessionTimer) saveBibleSessionState();
    searchIndexGeneration += 1;
    cancelSearchScan();
    cancelWindowZoom?.();
    if (searchIndexStartTimer) {
      clearTimeout(searchIndexStartTimer);
      searchIndexStartTimer = null;
    }
    if (saveSessionTimer) {
      clearTimeout(saveSessionTimer);
      saveSessionTimer = null;
    }
    if (searchInputTimer) {
      clearTimeout(searchInputTimer);
      searchInputTimer = null;
    }
    const livePreview = rootRef?.querySelector?.(".bible-screen__live");
    if (livePreview) getMonitor()?.clear?.(livePreview);
    cleanupTasks.forEach((task) => task());
    cleanupTasks = [];
    headerDomCache.clear();
    lastVerseListKey = "";
    lastActiveVerseEl = null;
    pywebviewHandler = null;
    defaultBibleThemeMeta = null;
    appRef = null;
    rootRef = null;
    if (freezeUnsubscribe) {
      freezeUnsubscribe();
      freezeUnsubscribe = null;
    }
    if (freezeHandler) {
      window.removeEventListener("levitaProjectionFreezeChanged", freezeHandler);
      freezeHandler = null;
    }
    if (templateUnsubscribe) {
      templateUnsubscribe();
      templateUnsubscribe = null;
    }
    if (templateHandler) {
      window.removeEventListener("levitaTemplatesChanged", templateHandler);
      templateHandler = null;
    }
    if (accessibilityUnsubscribe) {
      accessibilityUnsubscribe();
      accessibilityUnsubscribe = null;
    }
    if (accessibilityTracksHandler) {
      window.removeEventListener("levitaAccessibilityTracksChanged", accessibilityTracksHandler);
      accessibilityTracksHandler = null;
    }
  };

  window.LevitaPages = window.LevitaPages || {};
  window.LevitaPages.biblia = { init, cleanup };
})();
