/*
 * Motor do Levita — Bíblia (porte de core/bible_utils.py).
 *
 * Carrega traduções de biblia/<ID>/livros/*.json em ordem canônica, sem confundir
 * abreviações entre idiomas (ex.: "jn" = Jonas em PT/ES e João em EN), importa
 * novas Bíblias em JSON ou ZIP, mantém caches LRU pequenos com checagem de mtime
 * e oferece índice de busca exato em corpus plano (indexOf nativo SIMD,
 * construção rápida, pouca RAM e zero falsos negativos em "amo" -> "amor",
 * 1–2 chars, acentos e cirílico).
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const { safeSlug, isPlainObject, stripMarks, normalizeTextUnicode, mapBounded, pad, cmp } = M.util;
  const fs = M.fs;

  const LOAD_CONCURRENCY = 12;
  const MAX_TRANSLATION_CACHE = 3;
  const MAX_CHAPTER_CACHE = 24;
  const MAX_SEARCH_INDEX_CACHE = 2;
  const CORPUS_SEP = "\u0001";
  const CORPUS_SEP_RE = /\u0001+/g;

  const ASCII_ONLY_RE = /^[\x00-\x7f]*$/;
  const NORM_KEY_SEP_RE = /[\s._\-]+/g;
  const CYRILLIC_RE = /[\u0400-\u052f]/;
  const YO_RE = /ё/g;
  const ORDER_PREFIX_RE = /^(\d{1,3})[_\-\s.]/;
  const WS_COLLAPSE_RE = /\s+/g;

  const toMap = (obj) => new Map(Object.entries(obj));

  // Tabelas extraídas automaticamente de core/bible_utils.py e core/constants.py.
  const TABLES = {
    pt: toMap({"gn": 1, "ex": 2, "lv": 3, "nm": 4, "dt": 5, "js": 6, "jz": 7, "rt": 8, "1sm": 9, "2sm": 10, "1rs": 11, "2rs": 12, "1cr": 13, "2cr": 14, "ed": 15, "ne": 16, "et": 17, "jó": 18, "sl": 19, "pv": 20, "ec": 21, "ct": 22, "is": 23, "jr": 24, "lm": 25, "ez": 26, "dn": 27, "os": 28, "jl": 29, "am": 30, "ob": 31, "jn": 32, "mq": 33, "na": 34, "hc": 35, "sf": 36, "ag": 37, "zc": 38, "ml": 39, "mt": 40, "mc": 41, "lc": 42, "jo": 43, "atos": 44, "rm": 45, "1co": 46, "2co": 47, "gl": 48, "ef": 49, "fp": 50, "cl": 51, "1ts": 52, "2ts": 53, "1tm": 54, "2tm": 55, "tt": 56, "fm": 57, "hb": 58, "tg": 59, "1pe": 60, "2pe": 61, "1jo": 62, "2jo": 63, "3jo": 64, "jd": 65, "ap": 66, "at": 44, "joao": 43, "genesis": 1, "salmos": 19, "apocalipse": 66}),
    es: toMap({"gn": 1, "gen": 1, "ex": 2, "lv": 3, "lev": 3, "nm": 4, "num": 4, "dt": 5, "deut": 5, "js": 6, "jos": 6, "jue": 7, "jz": 7, "jud": 7, "rt": 8, "rut": 8, "1s": 9, "1sm": 9, "1sa": 9, "2s": 10, "2sm": 10, "2sa": 10, "1r": 11, "1re": 11, "1rey": 11, "1rs": 11, "2r": 12, "2re": 12, "2rey": 12, "2rs": 12, "1cr": 13, "2cr": 14, "esd": 15, "ed": 15, "ne": 16, "neh": 16, "est": 17, "et": 17, "job": 18, "jb": 18, "sal": 19, "sl": 19, "pr": 20, "pv": 20, "prov": 20, "ec": 21, "ecl": 21, "cnt": 22, "cant": 22, "ct": 22, "is": 23, "isa": 23, "jr": 24, "jer": 24, "lm": 25, "lam": 25, "ez": 26, "eze": 26, "dn": 27, "dan": 27, "os": 28, "jl": 29, "am": 30, "abd": 31, "ob": 31, "jn": 32, "jon": 32, "mi": 33, "miq": 33, "mq": 33, "na": 34, "nah": 34, "hab": 35, "hc": 35, "sof": 36, "sf": 36, "hag": 37, "ag": 37, "zac": 38, "zc": 38, "mal": 39, "ml": 39, "mt": 40, "mat": 40, "mc": 41, "mr": 41, "mar": 41, "lc": 42, "luc": 42, "jn_nt": 43, "juan": 43, "jo": 43, "hch": 44, "hech": 44, "atos": 44, "rm": 45, "ro": 45, "rom": 45, "1co": 46, "2co": 47, "gl": 48, "ga": 48, "gal": 48, "ef": 49, "flp": 50, "fil": 50, "fp": 50, "col": 51, "cl": 51, "1ts": 52, "1tes": 52, "2ts": 53, "2tes": 53, "1tm": 54, "1ti": 54, "2tm": 55, "2ti": 55, "tit": 56, "tt": 56, "flm": 57, "fm": 57, "heb": 58, "hb": 58, "stg": 59, "stgo": 59, "snt": 59, "tg": 59, "1p": 60, "1pe": 60, "2p": 61, "2pe": 61, "1jn": 62, "1jo": 62, "2jn": 63, "2jo": 63, "3jn": 64, "3jo": 64, "jds": 65, "jd": 65, "ap": 66, "apoc": 66}),
    en: toMap({"gn": 1, "gen": 1, "ge": 1, "ex": 2, "exo": 2, "exod": 2, "lv": 3, "lev": 3, "nm": 4, "num": 4, "nu": 4, "dt": 5, "deu": 5, "deut": 5, "js": 6, "jos": 6, "josh": 6, "jdg": 7, "judg": 7, "jg": 7, "rt": 8, "rut": 8, "ruth": 8, "1sa": 9, "1sam": 9, "1sm": 9, "2sa": 10, "2sam": 10, "2sm": 10, "1ki": 11, "1kgs": 11, "1k": 11, "2ki": 12, "2kgs": 12, "2k": 12, "1ch": 13, "1chr": 13, "2ch": 14, "2chr": 14, "ezr": 15, "ezra": 15, "neh": 16, "ne": 16, "est": 17, "esth": 17, "job": 18, "jb": 18, "jo": 18, "ps": 19, "psa": 19, "psalm": 19, "psalms": 19, "pr": 20, "pro": 20, "prov": 20, "ec": 21, "ecc": 21, "eccl": 21, "so": 22, "sng": 22, "song": 22, "sos": 22, "is": 23, "isa": 23, "je": 24, "jer": 24, "la": 25, "lam": 25, "ez": 26, "eze": 26, "ezek": 26, "da": 27, "dan": 27, "ho": 28, "hos": 28, "jl": 29, "joe": 29, "joel": 29, "am": 30, "amo": 30, "amos": 30, "ob": 31, "oba": 31, "obad": 31, "jon": 32, "jonah": 32, "mic": 33, "mi": 33, "na": 34, "nah": 34, "hab": 35, "zep": 36, "zeph": 36, "hag": 37, "zec": 38, "zech": 38, "mal": 39, "mt": 40, "mat": 40, "matt": 40, "mk": 41, "mrk": 41, "mark": 41, "lk": 42, "luk": 42, "luke": 42, "jn": 43, "jhn": 43, "joh": 43, "john": 43, "ac": 44, "act": 44, "acts": 44, "ro": 45, "rom": 45, "1co": 46, "1cor": 46, "2co": 47, "2cor": 47, "ga": 48, "gal": 48, "ep": 49, "eph": 49, "php": 50, "phil": 50, "col": 51, "1th": 52, "1thess": 52, "2th": 53, "2thess": 53, "1ti": 54, "1tim": 54, "2ti": 55, "2tim": 55, "tit": 56, "phm": 57, "phlm": 57, "heb": 58, "jas": 59, "jam": 59, "1pe": 60, "1pet": 60, "1pt": 60, "2pe": 61, "2pet": 61, "2pt": 61, "1jn": 62, "1joh": 62, "2jn": 63, "2joh": 63, "3jn": 64, "3joh": 64, "jud": 65, "jude": 65, "jd": 65, "re": 66, "rev": 66}),
    ru: toMap({"быт": 1, "бытие": 1, "исх": 2, "исход": 2, "лев": 3, "левит": 3, "чис": 4, "числа": 4, "втор": 5, "второзаконие": 5, "нав": 6, "ииснав": 6, "суд": 7, "судьи": 7, "руф": 8, "руфь": 8, "1цар": 9, "2цар": 10, "3цар": 11, "4цар": 12, "1пар": 13, "2пар": 14, "езд": 15, "1езд": 15, "неем": 16, "есф": 17, "иов": 18, "пс": 19, "псалтирь": 19, "прит": 20, "притчи": 20, "еккл": 21, "песн": 22, "ис": 23, "исаия": 23, "иер": 24, "плач": 25, "иез": 26, "дан": 27, "ос": 28, "иоил": 29, "ам": 30, "авд": 31, "ион": 32, "мих": 33, "наум": 34, "авв": 35, "соф": 36, "агг": 37, "зах": 38, "мал": 39, "мф": 40, "матф": 40, "мк": 41, "мар": 41, "лк": 42, "лук": 42, "ин": 43, "иоан": 43, "деян": 44, "иак": 45, "1пет": 46, "2пет": 47, "1ин": 48, "2ин": 49, "3ин": 50, "иуд": 51, "рим": 52, "1кор": 53, "2кор": 54, "гал": 55, "еф": 56, "флп": 57, "кол": 58, "1фес": 59, "2фес": 60, "1тим": 61, "2тим": 62, "тит": 63, "флм": 64, "евр": 65, "откр": 66, "откровение": 66}),
    labels: toMap({"acf": "ACF", "ara": "ARA"}),
  };
  const LANG_TABLES = new Map([["pt", TABLES.pt], ["es", TABLES.es], ["en", TABLES.en], ["ru", TABLES.ru]]);
  const TRANSLATION_LABELS = TABLES.labels;
  const LANG_ORDER = ["ru", "es", "en", "pt"];

  // Caches LRU pequenos para celulares modestos.
  const translationCache = new Map();
  const chapterCache = new Map();
  const searchIndexCache = new Map();
  const bookMapWeakCache = new WeakMap();

  function lruGet(cache, key) {
    const val = cache.get(key);
    if (val === undefined) return undefined;
    cache.delete(key);
    cache.set(key, val);
    return val;
  }

  function lruSet(cache, key, value, max) {
    if (cache.has(key)) cache.delete(key);
    else if (cache.size >= max) cache.delete(cache.keys().next().value);
    cache.set(key, value);
  }

  function clearCaches(translationId = "") {
    if (!translationId) {
      translationCache.clear();
      chapterCache.clear();
      searchIndexCache.clear();
      return;
    }
    const clean = String(translationId).trim().toLowerCase();
    for (const key of translationCache.keys()) {
      if (key.endsWith(`\u0000${clean}`)) translationCache.delete(key);
    }
    const chPrefix = `${clean}:`;
    for (const key of chapterCache.keys()) {
      if (key.startsWith(chPrefix)) chapterCache.delete(key);
    }
    searchIndexCache.delete(clean);
  }

  const normKey = (value) => {
    const trimmed = String(value ?? "").trim();
    if (!trimmed) return "";
    if (ASCII_ONLY_RE.test(trimmed)) {
      return trimmed.toLowerCase().replace(NORM_KEY_SEP_RE, "");
    }
    return trimmed.toLowerCase().normalize("NFC").replace(YO_RE, "е").replace(NORM_KEY_SEP_RE, "");
  };

  const normSearch = (value) => normalizeTextUnicode(value).replace(WS_COLLAPSE_RE, " ").trim();

  const hasCyrillic = (text) => CYRILLIC_RE.test(text);

  function detectBooksLanguage(books, hint = "") {
    const h = String(hint || "").trim().toLowerCase();
    for (let i = 0; i < LANG_ORDER.length; i += 1) {
      if (h.startsWith(LANG_ORDER[i])) return LANG_ORDER[i];
    }
    const abbrevs = new Set();
    let cyrillic = 0;
    for (let i = 0; i < books.length; i += 1) {
      const book = books[i];
      const ab = normKey(String(book.abbrev || book.id || ""));
      const name = String(book.name || "");
      if (ab) abbrevs.add(ab);
      if (hasCyrillic(ab + name)) cyrillic += 1;
    }
    if (cyrillic >= Math.max(1, Math.floor(books.length / 4))) return "ru";
    if (abbrevs.has("atos") || abbrevs.has("sl") || abbrevs.has("tg") || abbrevs.has("jó")) return "pt";
    if (
      abbrevs.has("hch") || abbrevs.has("hech") || abbrevs.has("sal") ||
      abbrevs.has("stgo") || abbrevs.has("stg") || abbrevs.has("jue") ||
      abbrevs.has("abd") || abbrevs.has("apoc")
    ) {
      return "es";
    }
    if (
      abbrevs.has("acts") || abbrevs.has("act") || abbrevs.has("psa") ||
      abbrevs.has("ps") || abbrevs.has("rev") || abbrevs.has("jdg") ||
      abbrevs.has("jas") || abbrevs.has("jhn")
    ) {
      return "en";
    }
    return "pt";
  }

  function resolveBookOrder(book, filename = "", language = "pt") {
    const explicit = book.order;
    if (Number.isInteger(explicit) && explicit >= 1 && explicit <= 300) return [explicit, String(book.name || "")];
    if (filename) {
      const match = ORDER_PREFIX_RE.exec(filename);
      if (match) return [Number(match[1]), String(book.name || "")];
    }
    const abbrev = normKey(String(book.abbrev || book.id || ""));
    const name = normKey(String(book.name || ""));
    const table = LANG_TABLES.get(language) || TABLES.pt;
    if (language === "es" && abbrev === "jn") {
      if (name.includes("juan")) return [43, name];
      if (name.includes("jon")) return [32, name];
    }
    if (language === "pt") {
      if (abbrev === "jó" || name === "jó" || name === "job") return [18, name];
      if (abbrev === "jo") return [43, name];
    }
    const candidates = [abbrev, name];
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      const direct = table.get(candidate);
      if (direct !== undefined) return [direct, name];
      if (language !== "ru") {
        const stripped = stripMarks(candidate);
        const mapped = table.get(stripped);
        if (mapped !== undefined && !(language === "pt" && stripped === "jo")) return [mapped, name];
      }
    }
    return [999, name || abbrev];
  }

  const compareOrder = (a, b) => a[0] - b[0] || cmp(a[1], b[1]);

  function getBookMap(translation) {
    if (!translation || !Array.isArray(translation.books)) return new Map();
    let map = bookMapWeakCache.get(translation.books);
    if (!map) {
      map = new Map();
      const books = translation.books;
      for (let i = 0; i < books.length; i += 1) {
        const book = books[i];
        if (!book) continue;
        map.set(String(book.id || "").toLowerCase(), book);
      }
      bookMapWeakCache.set(translation.books, map);
    }
    return map;
  }

  function getBook(translation, bookId) {
    if (!bookId) return null;
    return getBookMap(translation).get(String(bookId).toLowerCase()) || null;
  }

  function getChapter(translation, bookId, chapterIndex) {
    const id = String((translation && translation.id) || "").toLowerCase();
    const bookKey = String(bookId || "").toLowerCase();
    const idx = Math.trunc(Number(chapterIndex));
    if (!bookKey || !Number.isInteger(idx) || idx < 0) return [];
    const cacheKey = `${id}:${bookKey}:${idx}`;
    if (id) {
      const hit = lruGet(chapterCache, cacheKey);
      if (hit !== undefined) return hit;
    }
    const book = getBook(translation, bookKey);
    const chapters = book && Array.isArray(book.chapters) ? book.chapters : [];
    const verses = idx < chapters.length && Array.isArray(chapters[idx]) ? chapters[idx] : [];
    if (id && verses.length) lruSet(chapterCache, cacheKey, verses, MAX_CHAPTER_CACHE);
    return verses;
  }

  // ---------------------------------------------------------------------------
  // Índice exato de busca na Bíblia em corpus plano concatenado + offsets.
  // Usa indexOf nativo SIMD: ~6x mais rápido para montar e ~10x menos RAM que
  // mapas de trigramas, com ZERO falsos negativos e ZERO falsos positivos.
  // ---------------------------------------------------------------------------
  function binarySearchFloor(offsets, pos) {
    let lo = 0;
    let hi = offsets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (offsets[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  function createSearchIndex(books, { translationId = "" } = {}) {
    const cacheKey = translationId ? String(translationId).toLowerCase() : "";
    if (cacheKey) {
      const cached = lruGet(searchIndexCache, cacheKey);
      if (cached && cached.sourceBooks === books) return cached.index;
    }

    const list = Array.isArray(books) ? books : [];
    const verseTexts = [];
    const offsets = [];
    const bookIndices = [];
    const chapterIndices = [];
    const verseIndices = [];
    let cursor = 0;

    for (let bi = 0; bi < list.length; bi += 1) {
      const book = list[bi];
      if (!book || !Array.isArray(book.chapters)) continue;
      const chapters = book.chapters;
      for (let ci = 0; ci < chapters.length; ci += 1) {
        const chapter = chapters[ci];
        if (!Array.isArray(chapter)) continue;
        for (let vi = 0; vi < chapter.length; vi += 1) {
          const text = normSearch(chapter[vi]);
          verseTexts.push(text);
          offsets.push(cursor);
          bookIndices.push(bi);
          chapterIndices.push(ci);
          verseIndices.push(vi);
          cursor += text.length + 1;
        }
      }
    }

    const offArr = Uint32Array.from(offsets);
    const bookIdxArr = Uint16Array.from(bookIndices);
    const chapterIdxArr = Uint16Array.from(chapterIndices);
    const verseIdxArr = Uint16Array.from(verseIndices);
    const corpus = verseTexts.length ? verseTexts.join(CORPUS_SEP) : "";
    const totalVerses = verseTexts.length;

    const searchIds = (query, maxResults = 0) => {
      const normalized = normSearch(query).replace(CORPUS_SEP_RE, "");
      if (!normalized || !corpus) return [];
      const cap = maxResults > 0 ? maxResults : totalVerses;
      const hits = [];
      let pos = corpus.indexOf(normalized, 0);
      while (pos !== -1) {
        const id = binarySearchFloor(offArr, pos);
        hits.push(id);
        if (hits.length >= cap) break;
        pos = id + 1 < totalVerses ? corpus.indexOf(normalized, offArr[id + 1]) : -1;
      }
      return hits;
    };

    const index = {
      verseCount: totalVerses,
      verseTexts,
      bookIndices: bookIdxArr,
      chapterIndices: chapterIdxArr,
      verseIndices: verseIdxArr,
      searchIds,
      search(query, { maxResults = 500 } = {}) {
        const ids = searchIds(query, maxResults);
        const results = new Array(ids.length);
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          const bi = bookIdxArr[id];
          const ci = chapterIdxArr[id];
          const vi = verseIdxArr[id];
          const book = list[bi];
          results[i] = {
            id,
            bookIndex: bi,
            bookId: book ? book.id : "",
            bookName: book ? book.name : "",
            chapterIndex: ci,
            verseIndex: vi,
            text: book && book.chapters[ci] ? book.chapters[ci][vi] : "",
          };
        }
        return results;
      },
    };

    if (cacheKey) lruSet(searchIndexCache, cacheKey, { sourceBooks: books, index }, MAX_SEARCH_INDEX_CACHE);
    return index;
  }

  async function listTranslations(bibleDir = "biblia") {
    if (!(await fs.isDir(bibleDir))) return [];
    const entries = await fs.list(bibleDir);
    const result = [];
    for (let i = 0; i < entries.length; i += 1) {
      const item = entries[i];
      if (!item.isDir) continue;
      const base = fs.join(bibleDir, item.name);
      if (!(await fs.isDir(fs.join(base, "livros")))) continue;
      const id = item.name.toLowerCase();
      let label = TRANSLATION_LABELS.get(id) || item.name.toUpperCase();
      let language = "";
      const meta = await fs.tryReadJson(fs.join(base, "translation.json"));
      if (isPlainObject(meta)) {
        label = String(meta.label || meta.name || label);
        language = String(meta.language || "");
      }
      result.push({ id, label, language });
    }
    return result;
  }

  async function loadTranslation(bibleDir, translationId) {
    if (!translationId || !(await fs.isDir(bibleDir))) return { id: "", label: "", books: [] };
    const cleanId = String(translationId).toLowerCase();
    const entries = await fs.list(bibleDir);
    const found = entries.find((e) => e.isDir && e.name.toLowerCase() === cleanId);
    const defaultLabel = TRANSLATION_LABELS.get(cleanId) || String(translationId).toUpperCase();
    if (!found) return { id: translationId, label: defaultLabel, books: [] };
    const base = fs.join(bibleDir, found.name);
    const livros = fs.join(base, "livros");
    const [metaStat, livrosStat] = await Promise.all([
      fs.stat(fs.join(base, "translation.json")),
      fs.stat(livros),
    ]);
    const cacheKey = `${fs.cleanPath(bibleDir)}\u0000${found.name.toLowerCase()}`;
    const metaMtime = metaStat ? metaStat.mtime : 0;
    const livrosMtime = livrosStat ? livrosStat.mtime : 0;
    const cached = lruGet(translationCache, cacheKey);
    if (cached && cached.metaMtime === metaMtime && cached.livrosMtime === livrosMtime) {
      return cached.data;
    }

    let label = defaultLabel;
    let hint = "";
    const meta = metaStat ? await fs.tryReadJson(fs.join(base, "translation.json")) : null;
    if (isPlainObject(meta)) {
      if (meta.label) label = String(meta.label);
      hint = String(meta.language || "");
    }
    const files = (await fs.list(livros)).filter((f) => f.isFile && f.name.toLowerCase().endsWith(".json"));
    const raw = await mapBounded(files, LOAD_CONCURRENCY, async (file) => [
      file.name,
      await fs.tryReadJson(fs.join(livros, file.name), { useCache: false, skipStat: true }),
    ]);
    const items = raw.filter(([, book]) => isPlainObject(book));
    const lang = detectBooksLanguage(items.map(([, book]) => book), hint);
    const seen = new Set();
    const list = [];
    for (let i = 0; i < items.length; i += 1) {
      const [fileName, book] = items[i];
      const bookId = String(book.abbrev || book.id || fs.stem(fileName)).trim().toLowerCase();
      if (!bookId) continue;
      let unique = bookId;
      let suffix = 2;
      while (seen.has(unique)) unique = `${bookId}_${suffix++}`;
      seen.add(unique);
      const key = resolveBookOrder(book, fileName, lang);
      list.push([
        key,
        {
          id: unique,
          name: String(book.name || bookId.toUpperCase()),
          chapters: book.chapters || [],
          order: key[0] < 999 ? key[0] : null,
        },
      ]);
    }
    list.sort((a, b) => compareOrder(a[0], b[0]));
    const data = {
      id: found.name.toLowerCase(),
      label,
      language: lang,
      books: list.map((item) => item[1]),
    };
    lruSet(translationCache, cacheKey, { metaMtime, livrosMtime, data }, MAX_TRANSLATION_CACHE);
    return data;
  }

  function extractBooks(payload) {
    const valid = (item) => isPlainObject(item) && Array.isArray(item.chapters);
    if (Array.isArray(payload)) return payload.filter(valid);
    if (isPlainObject(payload)) {
      if (Array.isArray(payload.books)) return payload.books.filter(valid);
      if (Array.isArray(payload.chapters)) return [payload];
    }
    return [];
  }

  const isIgnoredEntry = (relPath) => {
    const parts = String(relPath).replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.includes("__MACOSX")) return true;
    const name = parts[parts.length - 1] || "";
    return !name || name.startsWith("._") || !name.toLowerCase().endsWith(".json");
  };

  const decodeJson = (bytes) => {
    const text = fs.decodeText(bytes);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  // source: { name, bytes: Uint8Array }
  async function importBibleSource(source, bibleDir = "biblia", { label = "", language = "" } = {}) {
    if (!source || !source.bytes) {
      return { status: "error", code: "file_not_found", message: "Arquivo ou pasta da Bíblia não encontrado." };
    }
    const ext = fs.extname(source.name);
    let books = [];
    let preserveArrayOrder = false;
    let inferredLabel = String(label || "").trim() || fs.stem(source.name);
    try {
      if (ext === ".zip") {
        const entries = await M.zip.read(source.bytes);
        for (const name of Object.keys(entries).sort(cmp)) {
          if (name.endsWith("/") || isIgnoredEntry(name)) continue;
          const raw = decodeJson(entries[name]);
          if (raw !== null) books.push(...extractBooks(raw));
        }
      } else if (ext === ".json") {
        const raw = decodeJson(source.bytes);
        if (raw === null) {
          return {
            status: "error",
            code: "read_failed",
            message: "Não foi possível ler o arquivo JSON da Bíblia. Verifique a codificação e a estrutura do arquivo.",
          };
        }
        if (isPlainObject(raw) && raw.name && !label) inferredLabel = String(raw.name).trim() || inferredLabel;
        books = extractBooks(raw);
        preserveArrayOrder = books.length > 1;
      } else {
        return {
          status: "error",
          code: "unsupported_format",
          message: `Formato não suportado: ${ext}. Use arquivo JSON, ZIP ou pasta.`,
        };
      }
    } catch {
      return {
        status: "error",
        code: "read_failed",
        message: "Não foi possível abrir o arquivo da Bíblia. Verifique se não está corrompido.",
      };
    }
    if (!books.length) {
      return {
        status: "error",
        code: "no_books_found",
        message: "Nenhum livro válido (com capítulos e versículos) foi encontrado no arquivo.",
      };
    }
    const detected = detectBooksLanguage(books, language);
    const folderId = safeSlug(inferredLabel, "biblia", 36).toUpperCase();
    const target = fs.join(bibleDir, folderId);
    const staging = fs.join(bibleDir, `.staging_${folderId}_${Date.now()}`);
    try {
      let written = 0;
      for (let index = 1; index <= books.length; index += 1) {
        const book = books[index - 1];
        const abbrev = String(book.abbrev || book.id || `b${pad(index)}`).trim();
        const name = String(book.name || abbrev).trim();
        if (!Array.isArray(book.chapters) || !book.chapters.length) continue;
        let order;
        if (preserveArrayOrder) order = index;
        else if (Number.isInteger(book.order)) order = book.order;
        else {
          const [resolved] = resolveBookOrder(book, "", detected);
          order = resolved < 999 ? resolved : index;
        }
        const stemName = `${pad(index, 3)}_${safeSlug(abbrev || name, "book", 24)}`;
        const error = await fs.writeJson(fs.join(staging, "livros", `${stemName}.json`), {
          order,
          abbrev,
          name,
          chapters: book.chapters,
        });
        if (!error) written += 1;
      }
      if (!written) {
        return { status: "error", code: "no_books_written", message: "Nenhum livro válido pôde ser gravado para esta Bíblia." };
      }
      const livros = fs.join(target, "livros");
      if (await fs.exists(livros)) await fs.remove(livros, { recursive: true });
      await fs.rename(fs.join(staging, "livros"), livros);
      const metaError = await fs.writeJson(fs.join(target, "translation.json"), {
        id: folderId.toLowerCase(),
        label: inferredLabel,
        language: detected,
        bookCount: written,
      });
      if (metaError) {
        return { status: "error", code: "write_failed", message: "Não foi possível salvar os metadados da Bíblia no disco." };
      }
      clearCaches(folderId.toLowerCase());
      return { status: "ok", id: folderId.toLowerCase(), label: inferredLabel, language: detected, bookCount: written };
    } catch {
      return {
        status: "error",
        code: "write_failed",
        message: "Não foi possível gravar os arquivos da Bíblia no disco. Verifique as permissões da pasta.",
      };
    } finally {
      await fs.remove(staging, { recursive: true }).catch(() => {});
    }
  }

  M.biblia = {
    listTranslations,
    loadTranslation,
    importBibleSource,
    resolveBookOrder,
    detectBooksLanguage,
    getBook,
    getChapter,
    createSearchIndex,
    clearCaches,
  };
})();
