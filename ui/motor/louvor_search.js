/*
 * Motor do Levita — índice de busca de louvores (porte otimizado de core/louvor_search.py).
 *
 * - Cache em disco compacto schemaVersion 6 (~4x menor que v4): sem duplicar
 *   `song`, `lyrics_head`, `lyrics_tail`, `words` nem metadados de coletânea.
 * - Reconstrução transparente se um índice v5 (ou anterior) estiver no disco.
 * - Índices em memória com posting lists `Uint32Array` ordenadas (palavras e
 *   primeiro caractere) + corpus concatenado para busca exata por trecho via
 *   `indexOf` nativo (79x mais rápido para construir que trigramas, ~1 MB de RAM,
 *   zero falsos negativos em "amo" -> "amor", cirílico e acentos).
 * - Cache LRU verdadeiro (384 consultas) invalidado em qualquer atualização.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const { normalizeTextUnicode, isPlainObject, orderedEntries, cmp, mapBounded } = M.util;
  const fs = M.fs;
  const fuzz = M.fuzz;

  const SCHEMA_VERSION = 6;
  const ASCII_ONLY_RE = /^[\x00-\x7f]*$/;
  const ASCII_NON_ALNUM_RE = /[^a-z0-9]+/g;
  const NON_ALNUM_RE = /[^\p{L}\p{N}]+/gu;
  const WS_SPLIT_RE = /\s+/;
  const DIGITS_ONLY_RE = /^\d+$/;
  const INDEX_CONCURRENCY = 16;
  const CHUNK_YIELD_BUDGET_MS = 24;
  const CORPUS_SEP = "\u0001";
  const FIELD_SEP = "\u0002";
  const SEP_STRIP_RE = /[\u0001\u0002]+/g;

  const normalizeQuery = (value) => normalizeTextUnicode(value).replace(WS_SPLIT_RE, " ").trim();

  function cleanAlnum(normalized) {
    return ASCII_ONLY_RE.test(normalized)
      ? normalized.replace(ASCII_NON_ALNUM_RE, " ").trim()
      : normalized.replace(NON_ALNUM_RE, " ").trim();
  }

  function tokenize(value) {
    const normalized = normalizeQuery(value);
    if (!normalized) return [];
    const cleaned = cleanAlnum(normalized);
    return cleaned ? cleaned.split(WS_SPLIT_RE) : [];
  }

  function addNormalizedTokens(set, normalized) {
    if (!normalized) return;
    const cleaned = cleanAlnum(normalized);
    if (!cleaned) return;
    const parts = cleaned.split(WS_SPLIT_RE);
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i]) set.add(parts[i]);
    }
  }

  function sequenceBonus(text, query) {
    if (!text || !query) return 0;
    const idx = text.indexOf(query);
    if (idx < 0) return 0;
    return 220 + Math.max(0, 120 - idx * 0.4);
  }

  function tokenOverlapScore(tokens, words) {
    if (!tokens.length || !words.size) return 0;
    let hits = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      if (words.has(tokens[i])) hits += 1;
    }
    if (!hits) return 0;
    return 110 * hits + (hits / Math.max(1, tokens.length)) * 120;
  }

  function extractPlainText(slides) {
    if (!Array.isArray(slides)) return "";
    const chunks = [];
    for (let i = 0; i < slides.length; i += 1) {
      const slide = slides[i];
      if (!isPlainObject(slide)) continue;
      const plain = String(slide.plainText || "").trim();
      if (plain) {
        chunks.push(plain);
        continue;
      }
      const objects = Array.isArray(slide.objects) ? slide.objects : [];
      for (let j = 0; j < objects.length; j += 1) {
        const obj = objects[j];
        if (!isPlainObject(obj) || !isPlainObject(obj.text)) continue;
        const text = String(obj.text.text || "").trim();
        if (text) chunks.push(text);
      }
    }
    return chunks.join("\n").trim();
  }

  function extractCompactLyricsText(payload) {
    const compact = payload.compact;
    if (!isPlainObject(compact)) return "";
    const raw = compact.rawSlides;
    if (isPlainObject(raw)) {
      return orderedEntries(raw)
        .map(([, text]) => String(text || "").trim())
        .filter(Boolean)
        .join("\n\n")
        .trim();
    }
    if (Array.isArray(raw)) {
      return raw.map((item) => String(item || "").trim()).filter(Boolean).join("\n\n").trim();
    }
    return String(payload.lyrics || "").trim();
  }

  function extractCompactSlideText(payload) {
    const compact = payload.compactSlides;
    if (!isPlainObject(compact) || !isPlainObject(compact.slides)) return "";
    return orderedEntries(compact.slides)
      .filter(([, slide]) => isPlainObject(slide))
      .map(([, slide]) => String(slide.plainText || "").trim())
      .filter(Boolean)
      .join("\n\n")
      .trim();
  }

  function buildIdAliases(songId, codeNorm) {
    const idNorm = normalizeQuery(String(songId ?? "").trim());
    const aliases = [];
    if (idNorm) {
      aliases.push(idNorm);
      if (DIGITS_ONLY_RE.test(idNorm)) {
        const unpadded = String(Number.parseInt(idNorm, 10));
        aliases.push(unpadded, unpadded.padStart(2, "0"), unpadded.padStart(3, "0"), unpadded.padStart(4, "0"));
      }
    }
    if (codeNorm && DIGITS_ONLY_RE.test(codeNorm)) {
      const unpadded = String(Number.parseInt(codeNorm, 10));
      aliases.push(unpadded, unpadded.padStart(2, "0"), unpadded.padStart(3, "0"), unpadded.padStart(4, "0"));
    }
    return aliases.length ? [...new Set(aliases)].join(" ") : "";
  }

  const buildIdTokenSet = (idStr) => {
    const set = new Set();
    if (!idStr) return set;
    const parts = idStr.split(WS_SPLIT_RE);
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i]) set.add(parts[i]);
    }
    return set;
  };

  function sameSlideSize(a, b) {
    if (!isPlainObject(a) && !isPlainObject(b)) return true;
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    return a.unit === b.unit && a.cx === b.cx && a.cy === b.cy;
  }

  function buildEntryFromFields(item, rawText, a11yTitle = "") {
    const titleNorm = normalizeQuery(item.title);
    const collectionNorm = normalizeQuery(item.collectionName);
    const codeNorm = normalizeQuery(item.code || "");
    const idAliases = buildIdAliases(item.id, codeNorm);
    const lyricsNorm = normalizeQuery(rawText);
    const words = new Set();
    addNormalizedTokens(words, idAliases);
    addNormalizedTokens(words, titleNorm);
    addNormalizedTokens(words, collectionNorm);
    addNormalizedTokens(words, codeNorm);
    addNormalizedTokens(words, lyricsNorm);
    if (a11yTitle) addNormalizedTokens(words, normalizeQuery(a11yTitle));
    const head = lyricsNorm ? (lyricsNorm.length > 240 ? lyricsNorm.slice(0, 240) : lyricsNorm) : "";
    const tail = lyricsNorm.length > 240 ? lyricsNorm.slice(-240) : "";
    return {
      song: item,
      id: idAliases,
      idTokens: buildIdTokenSet(idAliases),
      title: titleNorm,
      collection: collectionNorm,
      code: codeNorm,
      lyrics: lyricsNorm,
      lyrics_head: head,
      lyrics_tail: tail,
      a11y: a11yTitle || "",
      words,
    };
  }

  function addPostingSorted(map, key, docId) {
    let list = map.get(key);
    if (!list) {
      map.set(key, [docId]);
      return;
    }
    // docId cresce estritamente (0, 1, 2, ...), então checar o último evita Set.
    if (list[list.length - 1] !== docId) list.push(docId);
  }

  function packPostingMap(tempMap) {
    const packed = new Map();
    for (const [key, list] of tempMap) {
      packed.set(key, Uint32Array.from(list));
    }
    return packed;
  }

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

  const yieldToEventLoop = () => new Promise((resolve) => setTimeout(resolve, 0));

  const revisionKeyOf = (rev) => JSON.stringify(rev || []);
  const sameRevision = (a, b) => revisionKeyOf(a) === revisionKeyOf(b);

  function sameRanges(a, b) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
      const other = b.get(k);
      if (!other || other[0] !== v[0] || other[1] !== v[1]) return false;
    }
    return true;
  }

  class LouvorSearchIndex {
    constructor(louvoresDir = "louvores", { backgroundRefresh = false } = {}) {
      this.dir = louvoresDir;
      this.cachePath = fs.join(louvoresDir, ".louvor_search_index.json");
      this.revision = null;
      this.revisionKey = "[]";
      this.library = [];
      this.lyrics = [];
      this.entries = [];
      this.entryRanges = new Map();
      this.libraryRanges = new Map();
      this.inverted = new Map();
      this.firstChar = new Map();
      this.corpus = "";
      this.corpusOffsets = new Uint32Array(0);
      this.searchCache = new Map();
      this.searchCacheMax = 384;
      this.dirty = new Set();
      this.backgroundRefresh = backgroundRefresh;
      this.refreshStarted = false;
      this.refreshAll = false;
      this.lastRevisionCheckAt = 0;
      this.generation = 0;
      this.loading = null;
      this._seenStamp = new Uint32Array(0);
      this._seenGen = 0;
    }

    setRevision(revision) {
      this.revision = revision;
      this.revisionKey = revisionKeyOf(revision);
    }

    reset() {
      this.dirty.clear();
      this.entryRanges.clear();
      this.libraryRanges.clear();
      this.inverted.clear();
      this.firstChar.clear();
      this.corpus = "";
      this.corpusOffsets = new Uint32Array(0);
      this.searchCache.clear();
    }

    invalidate() {
      this.generation += 1;
      if (this.backgroundRefresh && this.revision !== null) {
        this.refreshAll = true;
        this.lastRevisionCheckAt = 0;
        this.scheduleRefresh();
        return;
      }
      this.setRevision(null);
      this.lastRevisionCheckAt = 0;
      this.reset();
    }

    invalidateCollection(name) {
      const clean = String(name || "").trim();
      if (!clean || !this.entries.length || this.revision === null) {
        this.invalidate();
        return;
      }
      this.generation += 1;
      this.dirty.add(clean);
      this.lastRevisionCheckAt = 0;
      this.searchCache.clear();
      if (this.backgroundRefresh) this.scheduleRefresh();
    }

    async loadCache(revision) {
      if (Array.isArray(revision) && !revision.length) return false;
      let payload;
      try {
        payload = await fs.readJson(this.cachePath, { useCache: false });
      } catch {
        return false;
      }
      if (!isPlainObject(payload) || payload.schemaVersion !== SCHEMA_VERSION) return false;
      const cachedRevision = Array.isArray(payload.revision) ? payload.revision : [];
      if (revision !== null && !sameRevision(cachedRevision, revision)) return false;
      if (!Array.isArray(payload.collections) || !Array.isArray(payload.songs)) return false;

      const collections = payload.collections.map((c) =>
        isPlainObject(c)
          ? {
            id: String(c.id || ""),
            name: String(c.name || ""),
            slideSize: isPlainObject(c.slideSize) ? c.slideSize : null,
          }
          : { id: "", name: "", slideSize: null },
      );

      const songs = payload.songs;
      const library = new Array(songs.length);
      const lyrics = new Array(songs.length);
      const entries = new Array(songs.length);
      let count = 0;
      let sliceStart = performance.now();

      for (let i = 0; i < songs.length; i += 1) {
        const row = songs[i];
        if (!Array.isArray(row) || row.length < 6) continue;
        const colIdx = row[5];
        const col = collections[colIdx] || { id: "", name: "", slideSize: null };
        const slideSizeOverride = row.length >= 7 && isPlainObject(row[6]) ? row[6] : null;
        const rawText = row.length >= 8 && typeof row[7] === "string" ? row[7] : "";
        const a11yTitle = row.length >= 9 && typeof row[8] === "string" ? row[8] : "";

        const item = {
          id: row[0],
          title: String(row[1] ?? ""),
          code: row[2] === null || row[2] === undefined || row[2] === "" ? null : String(row[2]),
          file: String(row[3] ?? ""),
          slideCount: Math.trunc(Number(row[4]) || 0),
          collectionId: col.id,
          collectionName: col.name,
          slideSize: slideSizeOverride || col.slideSize,
        };
        library[count] = item;
        lyrics[count] = { collectionId: col.id, file: item.file, text: rawText };
        entries[count] = buildEntryFromFields(item, rawText, a11yTitle);
        count += 1;

        if ((i & 127) === 127 && performance.now() - sliceStart >= CHUNK_YIELD_BUDGET_MS) {
          await yieldToEventLoop();
          sliceStart = performance.now();
        }
      }

      library.length = count;
      lyrics.length = count;
      entries.length = count;
      this.library = library;
      this.lyrics = lyrics;
      this.entries = entries;
      const entryRanges = isPlainObject(payload.ranges) ? payload.ranges : {};
      const libRanges = isPlainObject(payload.libRanges) ? payload.libRanges : entryRanges;
      this.entryRanges = new Map(Object.entries(entryRanges));
      this.libraryRanges = new Map(Object.entries(libRanges));
      this.rebuildIndices();
      if (revision === null) this.setRevision(cachedRevision);
      return Boolean(this.entries.length || this.library.length);
    }

    serializeCachePayload() {
      const collections = [];
      const colKeyToIdx = new Map();
      const songs = new Array(this.library.length);

      for (let i = 0; i < this.library.length; i += 1) {
        const item = this.library[i];
        const colId = String(item.collectionId || "");
        const colName = String(item.collectionName || "");
        const colKey = `${colId}\u0000${colName}`;
        let colIdx = colKeyToIdx.get(colKey);
        if (colIdx === undefined) {
          colIdx = collections.length;
          colKeyToIdx.set(colKey, colIdx);
          collections.push({
            id: colId,
            name: colName,
            slideSize: isPlainObject(item.slideSize) ? item.slideSize : null,
          });
        }
        const colSlideSize = collections[colIdx].slideSize;
        const sizeOverride = sameSlideSize(item.slideSize, colSlideSize) ? null : item.slideSize ?? null;
        const lyricRec = this.lyrics[i];
        const rawText = lyricRec && typeof lyricRec.text === "string" ? lyricRec.text : "";
        const entry = this.entries[i];
        const a11yTitle = entry && typeof entry.a11y === "string" ? entry.a11y : "";
        const row = [
          item.id,
          item.title,
          item.code,
          item.file,
          Math.trunc(Number(item.slideCount) || 0),
          colIdx,
        ];
        if (a11yTitle) row.push(sizeOverride, rawText, a11yTitle);
        else if (rawText) row.push(sizeOverride, rawText);
        else if (sizeOverride !== null) row.push(sizeOverride);
        songs[i] = row;
      }

      const payload = {
        schemaVersion: SCHEMA_VERSION,
        revision: this.revision,
        collections,
        ranges: Object.fromEntries(this.entryRanges),
        songs,
      };
      if (!sameRanges(this.entryRanges, this.libraryRanges)) {
        payload.libRanges = Object.fromEntries(this.libraryRanges);
      }
      return payload;
    }

    async saveCache() {
      if (this.revision === null) return;
      try {
        await fs.writeText(this.cachePath, JSON.stringify(this.serializeCachePayload()));
      } catch {
        // cache é opcional
      }
    }

    async computeRevision() {
      const dirs = (await fs.list(this.dir)).filter((item) => item.isDir && !item.name.startsWith(".") && item.name !== "_media");
      const signature = await mapBounded(dirs, 8, async (item) => {
        const base = fs.join(this.dir, item.name);
        const [manifest, songsDir] = await Promise.all([
          fs.stat(fs.join(base, "collection.json")),
          fs.stat(fs.join(base, "songs")),
        ]);
        let count = 0;
        if (songsDir && songsDir.isDir) {
          const items = await fs.list(fs.join(base, "songs"));
          for (let i = 0; i < items.length; i += 1) {
            if (items[i].isFile && items[i].name.toLowerCase().endsWith(".json")) count += 1;
          }
        }
        return [item.name, count, manifest ? manifest.mtime : 0, songsDir && songsDir.isDir ? songsDir.mtime : 0];
      });
      return signature;
    }

    static revisionDiff(oldRevision, newRevision) {
      const toMap = (rev) =>
        new Map(
          (rev || [])
            .filter((i) => Array.isArray(i) && i.length === 4)
            .map((i) => [String(i[0]), `${i[2]}|${i[3]}|${i[1]}`]),
        );
      const oldMap = toMap(oldRevision);
      const newMap = toMap(newRevision);
      const added = new Set([...newMap.keys()].filter((k) => !oldMap.has(k)));
      const removed = new Set([...oldMap.keys()].filter((k) => !newMap.has(k)));
      const changed = new Set([...oldMap.keys()].filter((k) => newMap.has(k) && oldMap.get(k) !== newMap.get(k)));
      return { added, removed, changed };
    }

    scheduleRefresh() {
      const now = performance.now() / 1000;
      if (this.refreshStarted || (this.lastRevisionCheckAt && now - this.lastRevisionCheckAt < 10)) return;
      this.refreshStarted = true;
      this.lastRevisionCheckAt = now;
      setTimeout(() => {
        this.refreshSnapshot().finally(() => {
          this.refreshStarted = false;
        });
      }, 400);
    }

    async refreshSnapshot() {
      const generation = this.generation;
      const oldRevision = this.revision || [];
      const force = this.refreshAll;
      const dirty = new Set(this.dirty);
      if (!(await fs.isDir(this.dir))) return;
      const revision = await this.computeRevision();
      const { added, removed, changed } = LouvorSearchIndex.revisionDiff(oldRevision, revision);
      const affected = new Set([...added, ...removed, ...changed, ...dirty]);
      if (!affected.size && !force) return;

      const replacement = new LouvorSearchIndex(this.dir);
      if (generation !== this.generation) return;
      if (!force) {
        replacement.library = [...this.library];
        replacement.lyrics = [...this.lyrics];
        replacement.entries = [...this.entries];
        replacement.libraryRanges = new Map(this.libraryRanges);
        replacement.entryRanges = new Map(this.entryRanges);
      }
      if (force) {
        let sliceStart = performance.now();
        for (let i = 0; i < revision.length; i += 1) {
          await replacement.indexCollection(revision[i][0]);
          if (performance.now() - sliceStart >= CHUNK_YIELD_BUDGET_MS) {
            await yieldToEventLoop();
            sliceStart = performance.now();
          }
        }
        replacement.rebuildIndices();
      } else {
        await replacement.rebuildCollections(affected);
      }
      replacement.setRevision(revision);
      if (generation !== this.generation) return;
      this.library = replacement.library;
      this.lyrics = replacement.lyrics;
      this.entries = replacement.entries;
      this.libraryRanges = replacement.libraryRanges;
      this.entryRanges = replacement.entryRanges;
      this.inverted = replacement.inverted;
      this.firstChar = replacement.firstChar;
      this.corpus = replacement.corpus;
      this.corpusOffsets = replacement.corpusOffsets;
      this.setRevision(revision);
      this.refreshAll = false;
      this.dirty.clear();
      this.searchCache.clear();
      await replacement.saveCache();
    }

    async ensureLoaded(force = false) {
      if (this.loading) return this.loading;
      this.loading = this.ensureLoadedInner(force).finally(() => {
        this.loading = null;
      });
      return this.loading;
    }

    async ensureLoadedInner(force) {
      if (this.backgroundRefresh && !force) {
        if (this.revision === null) await this.loadCache(null);
        if (this.revision !== null) {
          this.scheduleRefresh();
          return;
        }
      }
      if (force) {
        this.generation += 1;
        this.dirty.clear();
        await this.rebuild();
        return;
      }
      const previous = this.revision;
      let needsRebuild = false;
      const now = performance.now() / 1000;
      if (!(now - this.lastRevisionCheckAt < 0.75 && this.revision !== null)) {
        this.lastRevisionCheckAt = now;
        const revision = await this.computeRevision();
        if (!sameRevision(this.revision, revision)) {
          this.setRevision(revision);
          needsRebuild = true;
        }
      }
      const hasDirty = this.dirty.size > 0;
      if (this.entries.length && !needsRebuild && !hasDirty) return;
      const revision = this.revision !== null ? this.revision : await this.computeRevision();
      if (!revision || !revision.length) {
        this.setRevision(revision);
        this.entries = [];
        this.library = [];
        this.lyrics = [];
        this.reset();
        return;
      }
      if (this.entries.length && previous !== null && (!sameRevision(previous, revision) || hasDirty)) {
        const { added, removed, changed } = LouvorSearchIndex.revisionDiff(previous, revision);
        const affected = new Set([...added, ...removed, ...changed, ...this.dirty]);
        this.dirty.clear();
        if (affected.size) {
          await this.rebuildCollections(affected);
          this.setRevision(revision);
          await this.saveCache();
        } else {
          this.setRevision(revision);
        }
        return;
      }
      this.dirty.clear();
      if (await this.loadCache(revision)) {
        this.setRevision(revision);
        return;
      }
      await this.rebuild(revision);
    }

    async rebuild(knownRevision = null) {
      this.entries = [];
      this.library = [];
      this.lyrics = [];
      this.entryRanges.clear();
      this.libraryRanges.clear();
      const dirs = (await fs.list(this.dir)).filter((item) => item.isDir && !item.name.startsWith(".") && item.name !== "_media");
      // Em paralelo (4 coletâneas x 4 músicas = 16 leituras máx.), sem duplicar
      // o computeRevision nem bloquear a abertura da tela no fsync do cache.
      const batches = await mapBounded(dirs, 4, (item) =>
        this.readCollectionData(item.name, { songConcurrency: 4, includeRevision: !knownRevision }),
      );
      let sliceStart = performance.now();
      const computedRevision = knownRevision ? null : [];
      for (let i = 0; i < batches.length; i += 1) {
        const batch = batches[i];
        if (!batch) continue;
        if (computedRevision && batch.rev) computedRevision.push(batch.rev);
        this.appendCollectionBatch(batch);
        if (performance.now() - sliceStart >= CHUNK_YIELD_BUDGET_MS) {
          await yieldToEventLoop();
          sliceStart = performance.now();
        }
      }
      this.setRevision(knownRevision || computedRevision);
      this.rebuildIndices();
      void this.saveCache();
    }

    async readCollectionData(name, { songConcurrency = INDEX_CONCURRENCY, includeRevision = false } = {}) {
      const base = fs.join(this.dir, name);
      if (!(await fs.isDir(base))) return null;
      const manifestPath = fs.join(base, "collection.json");
      const songsDirPath = fs.join(base, "songs");
      const [manifestRaw, manifestStat, songsDirStat] = await Promise.all([
        fs.tryReadJson(manifestPath),
        includeRevision ? fs.stat(manifestPath) : Promise.resolve(null),
        includeRevision ? fs.stat(songsDirPath) : Promise.resolve(null),
      ]);
      const manifest = isPlainObject(manifestRaw) ? manifestRaw : null;
      const collectionId = String((manifest && manifest.id) || name);
      const collectionLabel = String((manifest && manifest.name) || name);
      const slideSize = manifest ? manifest.slideSize : undefined;
      let songs = [];
      let jsonSongCount = 0;
      if (manifest && Array.isArray(manifest.songs)) {
        songs = M.songStorage.collectionSongs(manifest).filter((s) => isPlainObject(s) && s.file);
      }
      if (!songs.length || includeRevision) {
        const items = await fs.list(songsDirPath);
        const fallbackSongs = [];
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (item.isFile && item.name.toLowerCase().endsWith(".json")) {
            jsonSongCount += 1;
            if (!songs.length) fallbackSongs.push({ file: `songs/${item.name}` });
          }
        }
        if (!songs.length) songs = fallbackSongs;
      }

      const loaded = await mapBounded(songs, songConcurrency, async (song) => {
        const songFile = String(song.file || "");
        if (!songFile) return null;
        const target = fs.resolveChild(base, songFile);
        if (!target) return null;
        const payload = await fs.tryReadJson(target, { useCache: false, skipStat: true });
        if (!isPlainObject(payload)) return null;
        try {
          const full = await M.songStorage.joinContinuation(base, song, payload);
          return { song, songFile, target, payload: full };
        } catch (error) {
          // Ainda listar a entrada. A abertura comunica a página ausente,
          // sem impedir que os demais louvores sejam encontrados.
          console.warn("Não foi possível indexar o final de " + songFile, error);
          return { song, songFile, target, payload };
        }
      });

      const items = [];
      const lyrics = [];
      const entries = [];
      for (let i = 0; i < loaded.length; i += 1) {
        const record = loaded[i];
        if (!record) continue;
        const { song, songFile, target, payload } = record;
        const slides = Array.isArray(payload.slides) ? payload.slides : [];
        const stemName = fs.stem(target);
        const title = String(song.title || payload.title || stemName);
        const codeRaw = "code" in song ? song.code : payload.code;
        const code = codeRaw !== undefined && codeRaw !== null ? String(codeRaw).trim() : "";
        let text = extractPlainText(slides);
        if (!text) text = extractCompactLyricsText(payload);
        if (!text) text = extractCompactSlideText(payload);

        const songId = "id" in song ? song.id : "id" in payload ? payload.id : stemName;
        const item = {
          id: songId,
          title,
          code: code || null,
          file: songFile,
          slideCount: Math.trunc(Number(song.slideCount) || slides.length || 0),
          collectionId,
          collectionName: collectionLabel,
          slideSize: isPlainObject(slideSize) ? slideSize : payload.slideSize ?? null,
        };
        const a11y = payload.accessibility;
        let a11yTitle = "";
        if (isPlainObject(a11y) && !a11y.disabled) a11yTitle = String(a11y.trackTitle || "").trim();

        items.push(item);
        lyrics.push({ collectionId, file: songFile, text });
        entries.push(buildEntryFromFields(item, text, a11yTitle));
      }
      const rev = includeRevision
        ? [name, jsonSongCount, manifestStat ? manifestStat.mtime : 0, songsDirStat && songsDirStat.isDir ? songsDirStat.mtime : 0]
        : null;
      return { name, items, lyrics, entries, rev };
    }

    appendCollectionBatch(batch) {
      if (!batch || !batch.items.length) return;
      const libStart = this.library.length;
      const entryStart = this.entries.length;
      for (let i = 0; i < batch.items.length; i += 1) {
        this.library.push(batch.items[i]);
        this.lyrics.push(batch.lyrics[i]);
        this.entries.push(batch.entries[i]);
      }
      if (this.library.length > libStart) this.libraryRanges.set(batch.name, [libStart, this.library.length]);
      if (this.entries.length > entryStart) this.entryRanges.set(batch.name, [entryStart, this.entries.length]);
    }

    async indexCollection(name) {
      const batch = await this.readCollectionData(name);
      this.appendCollectionBatch(batch);
    }

    removeCollectionData(name) {
      const entryRange = this.entryRanges.get(name);
      const libRange = this.libraryRanges.get(name);
      this.entryRanges.delete(name);
      this.libraryRanges.delete(name);
      if (entryRange) {
        const [start, end] = entryRange;
        if (start >= 0 && start < end && end <= this.entries.length) {
          const delta = end - start;
          this.entries.splice(start, delta);
          for (const [key, [s, e]] of this.entryRanges) {
            if (s > start) this.entryRanges.set(key, [s - delta, e - delta]);
          }
        }
      }
      if (libRange) {
        const [start, end] = libRange;
        if (start >= 0 && start < end && end <= this.library.length) {
          const delta = end - start;
          this.library.splice(start, delta);
          for (const [key, [s, e]] of this.libraryRanges) {
            if (s > start) this.libraryRanges.set(key, [s - delta, e - delta]);
          }
          if (end <= this.lyrics.length) this.lyrics.splice(start, delta);
        }
      }
    }

    async rebuildCollections(names) {
      const sorted = [...names].sort(cmp);
      let sliceStart = performance.now();
      for (let i = 0; i < sorted.length; i += 1) {
        this.removeCollectionData(sorted[i]);
        await this.indexCollection(sorted[i]);
        if (performance.now() - sliceStart >= CHUNK_YIELD_BUDGET_MS) {
          await yieldToEventLoop();
          sliceStart = performance.now();
        }
      }
      this.rebuildIndices();
    }

    rebuildIndices() {
      const count = this.entries.length;
      const invTemp = new Map();
      const firstTemp = new Map();
      const offsets = new Uint32Array(count);
      const chunks = new Array(count);
      let cursor = 0;

      for (let idx = 0; idx < count; idx += 1) {
        const entry = this.entries[idx];
        for (const word of entry.words) {
          addPostingSorted(invTemp, word, idx);
        }
        const meta = `${entry.id}\u0000${entry.title}\u0000${entry.code}\u0000${entry.collection}`;
        for (let i = 0; i < meta.length; i += 1) {
          const ch = meta.charCodeAt(i);
          if (ch !== 0) addPostingSorted(firstTemp, ch, idx);
        }
        // Corpus concatenado permite indexOf nativo SIMD sobre todos os louvores (~1 ms).
        const flat = `${entry.id}${FIELD_SEP}${entry.code}${FIELD_SEP}${entry.title}${FIELD_SEP}${entry.collection}${FIELD_SEP}${entry.lyrics}`;
        offsets[idx] = cursor;
        chunks[idx] = flat;
        cursor += flat.length + 1;
      }

      this.inverted = packPostingMap(invTemp);
      this.firstChar = packPostingMap(firstTemp);
      this.corpus = count ? chunks.join(CORPUS_SEP) : "";
      this.corpusOffsets = offsets;
      if (this._seenStamp.length < count) {
        this._seenStamp = new Uint32Array(Math.max(128, count));
        this._seenGen = 0;
      }
      this.searchCache.clear();
    }

    _nextSeenGen() {
      if (this._seenStamp.length < this.entries.length) {
        this._seenStamp = new Uint32Array(this.entries.length);
        this._seenGen = 0;
      }
      this._seenGen = (this._seenGen + 1) >>> 0;
      if (this._seenGen === 0) {
        this._seenStamp.fill(0);
        this._seenGen = 1;
      }
      return this._seenGen;
    }

    _collectCandidates(normalized, tokens, canFuzzy, firstCharCode) {
      const seen = this._seenStamp;
      const gen = this._nextSeenGen();
      const out = [];
      const addList = (list) => {
        if (!list) return;
        for (let i = 0; i < list.length; i += 1) {
          const docId = list[i];
          if (seen[docId] !== gen) {
            seen[docId] = gen;
            out.push(docId);
          }
        }
      };

      for (let i = 0; i < tokens.length; i += 1) {
        addList(this.inverted.get(tokens[i]));
      }
      if (normalized.length >= 3 && this.corpus) {
        const needle = normalized.replace(SEP_STRIP_RE, "");
        if (needle.length >= 3) {
          const corpus = this.corpus;
          const offsets = this.corpusOffsets;
          const total = offsets.length;
          let pos = corpus.indexOf(needle, 0);
          while (pos !== -1) {
            const docId = binarySearchFloor(offsets, pos);
            if (seen[docId] !== gen) {
              seen[docId] = gen;
              out.push(docId);
            }
            pos = docId + 1 < total ? corpus.indexOf(needle, offsets[docId + 1]) : -1;
          }
        }
      }
      if (!out.length && canFuzzy) {
        addList(this.firstChar.get(firstCharCode));
      }
      if (!out.length) {
        const maxCh = Math.min(2, normalized.length);
        for (let c = 0; c < maxCh; c += 1) {
          addList(this.firstChar.get(normalized.charCodeAt(c)));
        }
        if (!out.length) {
          for (let i = 0; i < this.entries.length; i += 1) out.push(i);
        }
      }
      return out;
    }

    async getLibrary() {
      await this.ensureLoaded();
      return this.library;
    }

    async getLyrics() {
      await this.ensureLoaded();
      return this.lyrics;
    }

    async search(query, limit = 80) {
      let limitSafe = Number.parseInt(limit ?? 80, 10);
      limitSafe = Number.isFinite(limitSafe) ? Math.max(1, Math.min(300, limitSafe)) : 80;
      await this.ensureLoaded();
      const normalized = normalizeQuery(query);
      if (!normalized) return (await this.getLibrary()).slice(0, limitSafe);

      const cacheKey = `${normalized}\u0000${this.revisionKey}`;
      const cached = this.searchCache.get(cacheKey);
      if (cached !== undefined) {
        this.searchCache.delete(cacheKey);
        this.searchCache.set(cacheKey, cached);
        return cached.slice(0, limitSafe);
      }

      const tokens = tokenize(normalized);
      const queryWords = tokens.join(" ");
      const queryLen = normalized.length;
      const canFuzzy = queryLen >= 4 && tokens.length <= 8;
      const firstChar = normalized[0];
      const firstCharCode = normalized.charCodeAt(0);
      const candidates = this._collectCandidates(normalized, tokens, canFuzzy, firstCharCode);

      const matcher = canFuzzy ? fuzz.createMatcher(normalized) : null;
      const scored = [];
      for (let i = 0; i < candidates.length; i += 1) {
        const entry = this.entries[candidates[i]];
        if (!entry) continue;
        const { title, lyrics, collection, code } = entry;
        const idStr = entry.id || "";
        const tokenScore = tokenOverlapScore(tokens, entry.words);
        const hasExactId = entry.idTokens ? entry.idTokens.has(normalized) : false;
        let hasExactPhrase =
          hasExactId || code.includes(normalized) || title.includes(normalized) || collection.includes(normalized);
        if (!hasExactPhrase && queryLen >= 3) hasExactPhrase = lyrics.includes(normalized);
        if (tokenScore <= 0 && !hasExactPhrase) {
          if (!canFuzzy) continue;
          if (
            !idStr.includes(firstChar) &&
            !title.includes(firstChar) &&
            !code.includes(firstChar) &&
            !collection.includes(firstChar)
          ) {
            continue;
          }
        }
        let score = tokenScore;
        if (hasExactId) score += 600;
        score += sequenceBonus(idStr, normalized) * 1.8;
        score += sequenceBonus(code, normalized) * 2.0;
        score += sequenceBonus(title, normalized) * 1.8;
        score += sequenceBonus(collection, normalized) * 1.3;
        if (hasExactPhrase || tokenScore > 0 || queryLen >= 5) score += sequenceBonus(lyrics, normalized) * 1.1;
        if (matcher) {
          const quick =
            title.includes(firstChar) ||
            code.includes(firstChar) ||
            collection.includes(firstChar) ||
            score >= 60;
          if (quick) {
            score += matcher.fuzzyScore(title) * 1.5;
            score += matcher.fuzzyScore(code) * 1.7;
            score += matcher.fuzzyScore(collection) * 1.1;
            if (lyrics && score >= 120) {
              score += matcher.fuzzyScore(entry.lyrics_head) * 0.8;
              if (entry.lyrics_tail) score += matcher.fuzzyScore(entry.lyrics_tail) * 0.5;
            }
          }
        }
        if (score <= 0) continue;
        // A vírgula ou um hífen no título não devem deixar uma ocorrência
        // parcial na letra de outro louvor à frente do título completo.
        const exactTitle = queryWords && cleanAlnum(title) === queryWords;
        scored.push([score, entry.song, hasExactId ? 2 : exactTitle ? 1 : 0]);
      }
      scored.sort(
        (a, b) =>
          b[2] - a[2] || b[0] - a[0] ||
          cmp(String(a[1].title || ""), String(b[1].title || "")) ||
          cmp(String(a[1].collectionName || ""), String(b[1].collectionName || "")) ||
          cmp(String(a[1].code || ""), String(b[1].code || "")),
      );
      const result = new Array(scored.length);
      for (let i = 0; i < scored.length; i += 1) result[i] = scored[i][1];
      if (this.searchCache.size >= this.searchCacheMax) this.searchCache.delete(this.searchCache.keys().next().value);
      this.searchCache.set(cacheKey, result);
      return result.slice(0, limitSafe);
    }
  }

  M.LouvorSearchIndex = LouvorSearchIndex;
  M.louvorSearch = { normalizeQuery, tokenize };
})();
