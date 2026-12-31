/**
 * ============================================================================
 * Levita — Offline Sign-Language Pack Engine (CPU Canvas 2D + Gloss Queue)
 * ============================================================================
 * 100% offline, CPU-only (zero WebGL / zero shadowBlur), mobile-ready engine
 * that loads sign packs (`bzs`, `ase`, `ssp`, `rsl`, ...), converts slide/verse
 * text or custom gloss into an ordered queue of human clips (`video`/`gif`)
 * and 2D pose animations (`.pose.json`). A worship frame can show available
 * vocabulary alongside its lyrics when it has no complete sequence.
 * ============================================================================
 */
(() => {
  const POSE_CANVAS_SIZE = 640;
  const TARGET_FPS = 30;
  const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
  const DEFAULT_POSE_DURATION_MS = 950;
  const DEFAULT_GIF_DURATION_MS = 1200;
  const COARTICULATION_MS = 160;
  const MIN_POSE_DURATION_MS = 1050;
  const END_POSE_HOLD_MS = 240;
  const WRAP_PAUSE_MS = 280;

  const MAX_PACK_CACHE = 8;
  const MAX_POSE_CACHE = 128;
  const MAX_NORM_CACHE = 512;

  const packCache = new Map();
  const packInflight = new Map();
  const poseCache = new Map();
  const poseInflight = new Map();
  const normCache = new Map();
  const upperCache = new Map();
  const glossaryCache = new WeakMap();
  const signIndexCache = new WeakMap();
  const worshipGlossaryCache = new WeakMap();
  const activePlayers = new Set();
  let cacheRevision = 0;
  let packChannel = null;
  let packVisibilityBound = false;

  const lruGet = (cache, key) => {
    if (!cache.has(key)) return undefined;
    const value = cache.get(key);
    cache.delete(key);
    cache.set(key, value);
    return value;
  };

  const lruSet = (cache, key, value, maxSize) => {
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= maxSize) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(key, value);
  };

  const handlePackVisibility = () => {
    for (const refresh of activePlayers) {
      if (typeof refresh.onVisibility === "function") refresh.onVisibility();
    }
  };

  const registerActivePlayer = (refresh) => {
    activePlayers.add(refresh);
    if (!packVisibilityBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handlePackVisibility);
      packVisibilityBound = true;
    }
  };

  const unregisterActivePlayer = (refresh) => {
    activePlayers.delete(refresh);
    if (packVisibilityBound && activePlayers.size === 0 && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handlePackVisibility);
      packVisibilityBound = false;
    }
  };

  // Lazy BroadcastChannel so disabled sign language incurs zero idle IPC/listener overhead.
  const ensurePackChannel = () => {
    if (packChannel) return packChannel;
    if (typeof window !== "undefined" && typeof window.BroadcastChannel === "function") {
      try {
        packChannel = new window.BroadcastChannel("levita-sign-packs");
        packChannel.onmessage = () => invalidatePacks();
      } catch (err) {
        packChannel = null;
      }
    }
    return packChannel;
  };

  const invalidatePacks = () => {
    cacheRevision += 1;
    for (const cache of [packCache, packInflight, poseCache, poseInflight]) cache.clear();
    for (const refresh of activePlayers) refresh();
  };

  const notifyPackChanged = () => {
    invalidatePacks();
    ensurePackChannel()?.postMessage("saved");
  };

  const DEFAULT_POSE = {
    head: [0.5, 0.2],
    neck: [0.5, 0.31],
    lShoulder: [0.36, 0.37],
    rShoulder: [0.64, 0.37],
    lElbow: [0.31, 0.56],
    rElbow: [0.69, 0.56],
    lWrist: [0.35, 0.73],
    rWrist: [0.65, 0.73],
    lHandShape: "open",
    rHandShape: "open",
    expression: "neutral"
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const easeCubic = (alpha) => {
    const t = clamp(toNumber(alpha, 0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  const toPoint = (raw, fallback) => {
    if (Array.isArray(raw) && raw.length >= 2) {
      return {
        x: clamp(toNumber(raw[0], fallback[0]), 0, 1),
        y: clamp(toNumber(raw[1], fallback[1]), 0, 1),
        isArray: true
      };
    }
    if (raw && typeof raw === "object") {
      return {
        x: clamp(toNumber(raw.x, fallback[0]), 0, 1),
        y: clamp(toNumber(raw.y, fallback[1]), 0, 1),
        isArray: false
      };
    }
    return { x: fallback[0], y: fallback[1], isArray: true };
  };

  const formatPoint = (x, y, preferArray) => (preferArray ? [x, y] : { x, y });

  const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;
  const WORD_SPLIT_RE = /[\p{L}\p{N}\p{M}_]+/gu;
  const GLOSS_SPLIT_RE = /[\s,;]+/;
  const EDGE_PUNCT_RE = /^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu;
  const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/;
  const GIF_EXT_RE = /\.gif(?:[?#].*)?$/;
  const LEADING_CUE_RE = /^\s*\/?\s*[HM]\s*:\s*/iu;
  const LEADING_SLASH_RE = /^\s*\/\s*/;
  const MULTI_SPACE_RE = /[ \t]{2,}/g;
  const TRIE_ENTRY = Symbol("entry");

  const isPureAscii = (str) => {
    for (let i = 0; i < str.length; i += 1) {
      if (str.charCodeAt(i) >= 128) return false;
    }
    return true;
  };

  const normalizeText = (value) => {
    const input = String(value ?? "");
    const cached = lruGet(normCache, input);
    if (cached !== undefined) return cached;
    let out = "";
    if (isPureAscii(input)) {
      out = input.toLowerCase();
    } else {
      const raw = input.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
      for (const ch of raw) {
        const code = ch.codePointAt(0) || 0;
        if (code >= 0x0400 && code <= 0x052f) {
          out += ch;
        } else {
          out += ch.normalize("NFD").replace(COMBINING_MARKS_RE, "");
        }
      }
    }
    lruSet(normCache, input, out, MAX_NORM_CACHE);
    return out;
  };

  const stripLatinAccentsUpper = (ch) => {
    const raw = String(ch || "");
    if (!raw) return "";
    const cached = lruGet(upperCache, raw);
    if (cached !== undefined) return cached;
    let out = "";
    if (isPureAscii(raw)) {
      out = raw.toUpperCase();
    } else {
      const code = raw.codePointAt(0) || 0;
      if (code >= 0x0400 && code <= 0x052f) {
        out = raw.replace(/ё/gi, "Е").toUpperCase();
      } else {
        out = raw.normalize("NFD").replace(COMBINING_MARKS_RE, "").toUpperCase();
      }
    }
    lruSet(upperCache, raw, out, MAX_NORM_CACHE);
    return out;
  };

  const splitWords = (text) => text.match(WORD_SPLIT_RE) || [];
  const tokenizeWords = (value) => splitWords(normalizeText(value));

  // Voice cues belong to the arrangement, not to the lyrics or to the glossary.
  const VOICE_CUE = /\(\s*([HM](?:\s*[/+&]\s*[HM])*)\s*\)|\[\s*([HM](?:\s*[/+&]\s*[HM])*)\s*\]/giu;
  const REPEAT_CUE = /\(\s*(?:BIS|[1-9]\d?\s*[X×]|[X×]\s*[1-9]\d?)\s*\)\s*$/iu;
  const stripWorshipCues = (value) => String(value || "").split(/\r?\n/)
    .map((line) => line
      .replace(VOICE_CUE, " ")
      .replace(LEADING_CUE_RE, "")
      .replace(LEADING_SLASH_RE, "")
      .trim()
      .replace(REPEAT_CUE, "")
      .replace(MULTI_SPACE_RE, " ")
      .trim())
    .filter(Boolean)
    .join("\n");

  const parseCustomGloss = (customGloss) => {
    const rawList = Array.isArray(customGloss)
      ? customGloss
      : String(customGloss || "").split(GLOSS_SPLIT_RE);
    const tokens = [];
    for (const item of rawList) {
      const cleaned = String(item || "").normalize("NFC")
        .trim()
        .replace(EDGE_PUNCT_RE, "")
        .toUpperCase();
      if (cleaned) tokens.push(cleaned);
    }
    return tokens;
  };

  const normalizeGlossary = (glossary) => {
    const isObj = glossary && typeof glossary === "object";
    if (isObj) {
      const cached = glossaryCache.get(glossary);
      if (cached) return cached;
    }
    const src = isObj ? glossary : {};
    const phraseEntries = [];
    const phraseTrie = new Map();
    if (src.phrases && typeof src.phrases === "object") {
      for (const [phrase, mapped] of Object.entries(src.phrases)) {
        const phraseWords = tokenizeWords(phrase);
        if (!phraseWords.length) continue;
        const mappedTokens = parseCustomGloss(mapped);
        if (!mappedTokens.length) continue;
        phraseEntries.push({
          words: phraseWords,
          tokens: mappedTokens
        });
      }
      phraseEntries.sort(
        (a, b) =>
          b.words.length - a.words.length ||
          b.words.join(" ").length - a.words.join(" ").length
      );
      // Prefix trie turns per-word phrase lookup from O(total phrases) into O(max phrase length).
      for (let i = 0; i < phraseEntries.length; i += 1) {
        const entry = phraseEntries[i];
        let node = phraseTrie;
        for (let j = 0; j < entry.words.length; j += 1) {
          const w = entry.words[j];
          let next = node.get(w);
          if (!next) {
            next = new Map();
            node.set(w, next);
          }
          node = next;
        }
        if (!node[TRIE_ENTRY]) node[TRIE_ENTRY] = entry;
      }
    }

    const synonyms = new Map();
    if (src.synonyms && typeof src.synonyms === "object") {
      for (const [word, mapped] of Object.entries(src.synonyms)) {
        const normWord = tokenizeWords(word).join(" ");
        if (!normWord) continue;
        const mappedTokens = parseCustomGloss(mapped);
        if (mappedTokens.length) {
          synonyms.set(normWord, mappedTokens);
        }
      }
    }

    const stopwords = new Set();
    if (Array.isArray(src.stopwords)) {
      for (const sw of src.stopwords) {
        const normSw = tokenizeWords(sw).join(" ");
        if (normSw) stopwords.add(normSw);
      }
    }

    const compiled = { phraseEntries, phraseTrie, synonyms, stopwords };
    if (isObj) glossaryCache.set(glossary, compiled);
    return compiled;
  };

  /**
   * Converts slide text (or explicit custom gloss) into ordered uppercase sign tokens.
   */
  const buildGlossTokens = (text, customGloss = "", glossary = null) => {
    const explicitTokens = parseCustomGloss(customGloss);
    if (explicitTokens.length) {
      return explicitTokens;
    }

    const originalWords = splitWords(String(text || "").normalize("NFKC"));
    const words = originalWords.map(normalizeText);
    if (!words.length) return [];

    const { phraseTrie, synonyms, stopwords } = normalizeGlossary(glossary);
    const result = [];
    let index = 0;

    while (index < words.length) {
      let matchedPhrase = null;
      if (phraseTrie.size > 0) {
        let node = phraseTrie;
        for (let offset = 0; index + offset < words.length; offset += 1) {
          node = node.get(words[index + offset]);
          if (!node) break;
          if (node[TRIE_ENTRY]) matchedPhrase = node[TRIE_ENTRY];
        }
      }

      if (matchedPhrase) {
        for (const tok of matchedPhrase.tokens) {
          result.push(tok);
        }
        index += matchedPhrase.words.length;
        continue;
      }

      const word = words[index];
      if (synonyms.has(word)) {
        for (const tok of synonyms.get(word)) {
          result.push(tok);
        }
        index += 1;
        continue;
      }

      if (stopwords.has(word)) {
        index += 1;
        continue;
      }

      result.push(originalWords[index].toUpperCase());
      index += 1;
    }

    return result;
  };

  const normalizeStepType = (explicitType, url = "") => {
    const t = String(explicitType || "").toLowerCase().trim();
    if (t === "video" || t === "gif" || t === "pose") {
      return t;
    }
    const cleanUrl = String(url || "").toLowerCase();
    if (VIDEO_EXT_RE.test(cleanUrl)) return "video";
    if (GIF_EXT_RE.test(cleanUrl)) return "gif";
    return "pose";
  };

  const selectBestAssetEntry = (entry) => {
    if (!entry) return null;
    if (Array.isArray(entry)) {
      const rank = { video: 3, gif: 2, pose: 1 };
      let best = null;
      let bestScore = -1;
      for (const item of entry) {
        if (!item) continue;
        const type = normalizeStepType(item.type, item.url);
        const score = rank[type] || 0;
        if (score > bestScore) {
          bestScore = score;
          best = { ...item, type };
        }
      }
      return best;
    }
    if (typeof entry === "object") {
      if (entry.clip && entry.clip.url) {
        return {
          type: normalizeStepType(entry.clip.type, entry.clip.url),
          url: entry.clip.url,
          name: entry.clip.name || entry.name || ""
        };
      }
      if (entry.video && entry.video.url) {
        return { type: "video", url: entry.video.url, name: entry.video.name || entry.name || "" };
      }
      if (entry.gif && entry.gif.url) {
        return { type: "gif", url: entry.gif.url, name: entry.gif.name || entry.name || "" };
      }
      return {
        type: normalizeStepType(entry.type, entry.url),
        url: String(entry.url || ""),
        name: String(entry.name || ""),
        poseData: entry.poseData || entry.data || null
      };
    }
    return null;
  };

  const lookupMapEntry = (mapObj, key) => {
    if (!mapObj || typeof mapObj !== "object") return null;
    const rawKey = String(key || "").trim();
    if (!rawKey) return null;
    const idx = signIndexCache.get(mapObj);
    if (idx) {
      return idx.get(rawKey) || idx.get(rawKey.toUpperCase()) || idx.get(stripLatinAccentsUpper(rawKey.toUpperCase())) || null;
    }
    if (Object.prototype.hasOwnProperty.call(mapObj, rawKey)) {
      return mapObj[rawKey];
    }
    const upper = rawKey.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(mapObj, upper)) {
      return mapObj[upper];
    }
    const plainUpper = stripLatinAccentsUpper(upper);
    if (Object.prototype.hasOwnProperty.call(mapObj, plainUpper)) {
      return mapObj[plainUpper];
    }
    return null;
  };

  const buildSignIndex = (signs) => {
    const index = new Map();
    if (!signs || typeof signs !== "object") return index;
    const keys = Object.keys(signs);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const val = signs[k];
      index.set(k, val);
      const upper = k.toUpperCase();
      if (!index.has(upper)) index.set(upper, val);
      const plain = stripLatinAccentsUpper(upper);
      if (!index.has(plain)) index.set(plain, val);
    }
    signIndexCache.set(signs, index);
    return index;
  };

  /**
   * Authored sequences require every asset. Vocabulary playback skips gaps.
   */
  const buildPlaybackQueue = (tokens, packData = null, allowGaps = false) => {
    const tokenList = Array.isArray(tokens) ? tokens : parseCustomGloss(tokens);
    const signs = packData?.signs && typeof packData.signs === "object" ? packData.signs : {};
    const queue = [];

    for (const rawToken of tokenList) {
      const token = String(rawToken || "").trim().toUpperCase();
      if (!token) continue;

      const signAsset = selectBestAssetEntry(lookupMapEntry(signs, token));
      if (!signAsset || !(signAsset.url || signAsset.poseData)) {
        if (allowGaps) continue;
        return [];
      }
      queue.push({
        kind: "sign",
        token,
        type: signAsset.type,
        url: signAsset.url || "",
        poseData: signAsset.poseData || null
      });
    }

    return queue;
  };

  const getPhraseCandidates = (sourceText, slideGloss, glossary, signs, worship) => {
    if (slideGloss) {
      const authored = parseCustomGloss(worship ? stripWorshipCues(slideGloss) : slideGloss);
      if (!worship) return [authored];
      // Older editor suggestions could persist the raw cue as a standalone H or M.
      const cueLetters = new Set(Array.from(sourceText.matchAll(VOICE_CUE))
        .flatMap((match) => (match[1] || match[2]).toUpperCase().match(/[HM]/g)));
      for (const line of sourceText.split(/\r?\n/)) {
        const cue = line.match(/^\s*\/?\s*([HM])\s*:/iu);
        if (cue) cueLetters.add(cue[1].toUpperCase());
      }
      return [authored.filter((token) => !cueLetters.has(token) || lookupMapEntry(signs, token))];
    }

    const text = worship ? stripWorshipCues(sourceText) : sourceText;
    const originalWords = splitWords(text.normalize("NFKC"));
    const words = originalWords.map(normalizeText);
    if (!words.length) return [];
    const candidates = [[originalWords.join("_").toUpperCase()]];
    const { phraseEntries } = normalizeGlossary(glossary);
    const phrase = phraseEntries.find((entry) =>
      entry.words.length === words.length && entry.words.every((word, index) => word === words[index])
    );
    if (phrase) candidates.push(phrase.tokens);
    return candidates;
  };

  const POSE_JOINTS = [
    "head",
    "neck",
    "lShoulder",
    "rShoulder",
    "lElbow",
    "rElbow",
    "lWrist",
    "rWrist"
  ];
  const FINGER_LENGTHS = [0.87, 1.06, 0.93, 0.67];
  const FINGER_SPREADS = [-0.40, 0.04, 0.29, 0.52];

  // Reusable typed-array scratch buffers eliminate per-frame allocations at 30fps.
  const scratchFrame = {
    t: 0,
    head: [0.5, 0.2], neck: [0.5, 0.31],
    lShoulder: [0.36, 0.37], rShoulder: [0.64, 0.37],
    lElbow: [0.31, 0.56], rElbow: [0.69, 0.56],
    lWrist: [0.35, 0.73], rWrist: [0.65, 0.73],
    lHandShape: "open", rHandShape: "open",
    lHandAngle: undefined, rHandAngle: undefined,
    expression: "neutral"
  };
  const scratchCoords = new Float32Array(16);
  const scratchFramingCoords = new Float32Array(16);
  const scratchSample = { frameA: null, frameB: null, alpha: 0 };
  const scratchFraming = { x: 0.5, y: 0.5, zoom: 1 };
  const scratchPtA = { x: 0, y: 0 };
  const scratchPtB = { x: 0, y: 0 };

  const readPointInto = (target, raw, fallback) => {
    if (Array.isArray(raw) && raw.length >= 2) {
      target.x = clamp(toNumber(raw[0], fallback[0]), 0, 1);
      target.y = clamp(toNumber(raw[1], fallback[1]), 0, 1);
      return;
    }
    if (raw && typeof raw === "object") {
      target.x = clamp(toNumber(raw.x, fallback[0]), 0, 1);
      target.y = clamp(toNumber(raw.y, fallback[1]), 0, 1);
      return;
    }
    target.x = fallback[0];
    target.y = fallback[1];
  };

  const interpolatePoseInto = (out, frameA, frameB, alpha = 0) => {
    const a = frameA && typeof frameA === "object" ? frameA : DEFAULT_POSE;
    const b = frameB && typeof frameB === "object" ? frameB : a;
    const k = easeCubic(alpha);
    out.t = clamp(toNumber(a.t, 0) + (toNumber(b.t, 1) - toNumber(a.t, 0)) * k, 0, 1);
    out.lHandShape = String((k < 0.5 ? a.lHandShape : b.lHandShape) || "open");
    out.rHandShape = String((k < 0.5 ? a.rHandShape : b.rHandShape) || "open");
    out.expression = String((k < 0.5 ? a.expression : b.expression) || "neutral");

    if (Number.isFinite(a.lHandAngle) && Number.isFinite(b.lHandAngle)) {
      const delta = ((b.lHandAngle - a.lHandAngle) % 360 + 540) % 360 - 180;
      out.lHandAngle = a.lHandAngle + delta * k;
    } else {
      const angle = k < 0.5 ? a.lHandAngle : b.lHandAngle;
      out.lHandAngle = Number.isFinite(angle) ? angle : undefined;
    }
    if (Number.isFinite(a.rHandAngle) && Number.isFinite(b.rHandAngle)) {
      const delta = ((b.rHandAngle - a.rHandAngle) % 360 + 540) % 360 - 180;
      out.rHandAngle = a.rHandAngle + delta * k;
    } else {
      const angle = k < 0.5 ? a.rHandAngle : b.rHandAngle;
      out.rHandAngle = Number.isFinite(angle) ? angle : undefined;
    }

    for (let i = 0; i < 8; i += 1) {
      const joint = POSE_JOINTS[i];
      const def = DEFAULT_POSE[joint];
      readPointInto(scratchPtA, a[joint], def);
      readPointInto(scratchPtB, b[joint], [scratchPtA.x, scratchPtA.y]);
      const pair = out[joint];
      pair[0] = scratchPtA.x + (scratchPtB.x - scratchPtA.x) * k;
      pair[1] = scratchPtA.y + (scratchPtB.y - scratchPtA.y) * k;
    }
    return out;
  };

  const copyPoseInto = (target, src) => {
    target.t = src.t;
    target.lHandShape = src.lHandShape;
    target.rHandShape = src.rHandShape;
    target.lHandAngle = src.lHandAngle;
    target.rHandAngle = src.rHandAngle;
    target.expression = src.expression;
    for (let i = 0; i < 8; i += 1) {
      const joint = POSE_JOINTS[i];
      const s = src[joint];
      const d = target[joint];
      d[0] = s[0];
      d[1] = s[1];
    }
  };

  const createPoseBuffer = () => ({
    t: 0,
    head: [0.5, 0.2], neck: [0.5, 0.31],
    lShoulder: [0.36, 0.37], rShoulder: [0.64, 0.37],
    lElbow: [0.31, 0.56], rElbow: [0.69, 0.56],
    lWrist: [0.35, 0.73], rWrist: [0.65, 0.73],
    lHandShape: "open", rHandShape: "open",
    lHandAngle: undefined, rHandAngle: undefined,
    expression: "neutral"
  });

  const fillCanvasCoords = (coords, frame, ox, oy, scaleW, scaleH) => {
    for (let i = 0; i < 8; i += 1) {
      const joint = POSE_JOINTS[i];
      const pt = frame[joint];
      coords[i * 2] = ox + pt[0] * scaleW;
      coords[i * 2 + 1] = oy + pt[1] * scaleH;
    }
  };

  /**
   * Cubic-eased interpolation between two normalized pose frames.
   */
  const interpolatePoseFrames = (frameA, frameB, alpha = 0) => {
    const a = frameA && typeof frameA === "object" ? frameA : DEFAULT_POSE;
    const b = frameB && typeof frameB === "object" ? frameB : a;
    const k = easeCubic(alpha);

    const out = {
      t: clamp(toNumber(a.t, 0) + (toNumber(b.t, 1) - toNumber(a.t, 0)) * k, 0, 1),
      lHandShape: String((k < 0.5 ? a.lHandShape : b.lHandShape) || "open"),
      rHandShape: String((k < 0.5 ? a.rHandShape : b.rHandShape) || "open"),
      expression: String((k < 0.5 ? a.expression : b.expression) || "neutral")
    };

    for (const side of ["l", "r"]) {
      const key = `${side}HandAngle`;
      if (Number.isFinite(a[key]) && Number.isFinite(b[key])) {
        const delta = ((b[key] - a[key]) % 360 + 540) % 360 - 180;
        out[key] = a[key] + delta * k;
      } else {
        const angle = k < 0.5 ? a[key] : b[key];
        if (Number.isFinite(angle)) out[key] = angle;
      }
    }

    for (let i = 0; i < 8; i += 1) {
      const joint = POSE_JOINTS[i];
      const def = DEFAULT_POSE[joint];
      const pA = toPoint(a[joint], def);
      const pB = toPoint(b[joint], [pA.x, pA.y]);
      const x = pA.x + (pB.x - pA.x) * k;
      const y = pA.y + (pB.y - pA.y) * k;
      out[joint] = formatPoint(x, y, pA.isArray);
    }
    return out;
  };

  const toCanvasCoords = (point, fallback, ox, oy, scaleW, scaleH) => {
    const p = toPoint(point, fallback);
    return {
      x: ox + p.x * scaleW,
      y: oy + p.y * scaleH
    };
  };

  // Finger order runs from thumb side to little finger. A point always
  // extends the index finger beside the thumb, leaving the middle finger folded.
  const HAND_FINGERS = {
    open: ["spread", "spread", "spread", "spread"],
    flat: ["straight", "straight", "straight", "straight"],
    edge: ["side", "side", "side", "side"],
    rest: ["bent", "bent", "bent", "bent"],
    fist: [],
    point: ["straight"],
    d: ["straight", "tip"],
    victory: ["spread", "spread"],
    u: ["straight", "straight"],
    w: ["spread", "spread", "spread"],
    k: ["spread", "straight"],
    l: ["straight"],
    y: ["folded", "folded", "folded", "spread"],
    ily: ["straight", "folded", "folded", "spread"],
    claw: ["hook", "hook", "hook", "hook"],
    cup: ["bent", "bent", "bent", "bent"],
    heart: ["curve", "bent", "bent", "bent"],
    pinch: ["curve"],
    ok: ["curve", "spread", "spread", "spread"]
  };
  const HAND_ALIASES = {
    spread: "open", b: "flat", a: "fist", s: "fist", closed: "fist",
    index: "point", 1: "point", g: "point", v: "victory", 2: "victory",
    two: "u", r: "u", n: "u", h: "u", three: "w", w_hand: "w",
    shaka: "y", horns: "y", x: "pinch", hook: "claw",
    c: "cup", pray: "edge", prayer: "edge", f: "ok", love: "ily"
  };
  const HAND_SKIN = "#f6c496";
  const HAND_SHADE = "#dfa474";
  const HAND_OUTLINE = "#3a261b";
  const SIGNING_AREA = { x: 0.045, y: 0.1, width: 0.91, height: 0.97 };
  const HEAD_RADIUS = 0.113;

  const getHandRotationXY = (wx, wy, ex, ey, handAngle) => handAngle == null
    ? Math.atan2(wy - ey, wx - ex) + Math.PI / 2
    : handAngle * Math.PI / 180;

  const drawDigit2 = (ctx, x0, y0, x1, y1, width = 0.27) => {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = HAND_OUTLINE;
    ctx.lineWidth = width + 0.11;
    ctx.stroke();
    ctx.strokeStyle = HAND_SKIN;
    ctx.lineWidth = width;
    ctx.stroke();
  };

  const drawDigit3 = (ctx, x0, y0, x1, y1, x2, y2, width = 0.27) => {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = HAND_OUTLINE;
    ctx.lineWidth = width + 0.11;
    ctx.stroke();
    ctx.strokeStyle = HAND_SKIN;
    ctx.lineWidth = width;
    ctx.stroke();
  };

  const drawDigit4 = (ctx, x0, y0, x1, y1, x2, y2, x3, y3, width = 0.27) => {
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.strokeStyle = HAND_OUTLINE;
    ctx.lineWidth = width + 0.11;
    ctx.stroke();
    ctx.strokeStyle = HAND_SKIN;
    ctx.lineWidth = width;
    ctx.stroke();
  };

  const drawHandXY = (ctx, wx, wy, ex, ey, shape, side, unit, handAngle) => {
    const input = String(shape || "open").toLowerCase();
    const hand = HAND_ALIASES[input] || input;
    const fingers = HAND_FINGERS[hand];
    if (!Array.isArray(fingers)) return;
    const mirrored = side === "l" ? 1 : -1;
    const angle = getHandRotationXY(wx, wy, ex, ey, handAngle);
    const radius = unit * (hand === "rest" ? 0.062 : 0.084);
    const palmWidth = hand === "edge" ? 0.55 : 1;

    ctx.save();
    ctx.translate(wx, wy);
    ctx.rotate(angle);
    ctx.scale(mirrored * radius, radius);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Palm base + soft shading & palm crease
    ctx.fillStyle = HAND_SKIN;
    ctx.strokeStyle = HAND_OUTLINE;
    ctx.lineWidth = 0.10;
    ctx.beginPath();
    ctx.ellipse(0, -0.59, 0.62 * palmWidth, 0.70, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    if (palmWidth > 0.7) {
      ctx.strokeStyle = HAND_SHADE;
      ctx.lineWidth = 0.065;
      ctx.beginPath();
      ctx.moveTo(-0.34, -0.45);
      ctx.quadraticCurveTo(0.02, -0.62, 0.36, -0.54);
      ctx.stroke();
    }

    for (let i = 3; i >= 0; i -= 1) {
      const x = (-0.43 + 0.29 * i) * palmWidth;
      const y = i === 3 ? -1.02 : -1.13;
      const length = FINGER_LENGTHS[i];
      const state = fingers[i];
      if (state === "spread") {
        const spread = FINGER_SPREADS[i];
        drawDigit3(ctx, x, y, x + spread * 0.55, y - length * 0.53, x + spread, y - length);
      } else if (state === "straight" || state === "side") {
        drawDigit2(ctx, x, y, x - 0.02, y - length, state === "side" ? 0.19 : 0.26);
      } else if (state === "curve") {
        drawDigit4(ctx, x, y, x - 0.40, y - 0.50, x - 0.65, y - 0.37, x - 0.78, y - 0.10);
      } else if (state === "tip") {
        drawDigit3(ctx, x, y, x - 0.19, y - 0.18, x - 0.41, y + 0.02, 0.25);
      } else if (state === "bent" || state === "hook") {
        const bend = state === "hook" ? 0.48 : 0.26;
        drawDigit3(ctx, x, y, x + (i - 1.5) * 0.13, y - bend, x + (i - 1.5) * 0.18, y - bend + 0.17);
      } else {
        drawDigit2(ctx, x, y + 0.10, x, y + 0.43, 0.24);
      }
    }

    if (hand === "l" || hand === "ily" || hand === "open" || hand === "cup" || hand === "claw" || hand === "y") {
      drawDigit3(ctx, -0.36, -0.42, -0.75, -0.63, -1.03, -0.96, 0.31);
    } else if (hand === "pinch" || hand === "ok" || hand === "heart") {
      drawDigit3(ctx, -0.36, -0.36, -0.87, -0.60, -1.16, -1.04, 0.30);
    } else if (hand === "d") {
      drawDigit3(ctx, -0.36, -0.35, -0.82, -0.64, -0.55, -1.11, 0.29);
    } else if (hand === "k") {
      drawDigit3(ctx, -0.42, -0.36, -0.38, -0.72, -0.25, -1.35, 0.29);
    } else if (hand === "point" || hand === "fist" || hand === "victory" || hand === "u" || hand === "w") {
      drawDigit3(ctx, -0.42, -0.36, -0.28, -0.60, 0.09, -0.72, 0.31);
    } else {
      drawDigit3(ctx, -0.30 * palmWidth, -0.34, -0.65 * palmWidth, -0.66, -0.72 * palmWidth, -1.05, 0.25);
    }
    ctx.restore();
  };

  const getPoseFraming = (frames) => {
    let left = 1;
    let right = 0;
    let top = 1;
    let bottom = 0;
    const include = (x, y, padding = 0) => {
      left = Math.min(left, x - padding);
      right = Math.max(right, x + padding);
      top = Math.min(top, y - padding);
      bottom = Math.max(bottom, y + padding);
    };
    for (let index = 0; index < frames.length; index += 1) {
      const current = frames[index];
      const next = frames[index + 1] || current;
      for (let step = 0; step < 4; step += 1) {
        const frame = interpolatePoseInto(scratchFrame, current, next, step * 0.25);
        fillCanvasCoords(scratchFramingCoords, frame, SIGNING_AREA.x, SIGNING_AREA.y, SIGNING_AREA.width, SIGNING_AREA.height);
        include(scratchFramingCoords[0], scratchFramingCoords[1], HEAD_RADIUS * 1.12);
        // lElbow=4, rElbow=5, lWrist=6, rWrist=7
        const lEx = scratchFramingCoords[8], lEy = scratchFramingCoords[9];
        const lWx = scratchFramingCoords[12], lWy = scratchFramingCoords[13];
        const lAngle = getHandRotationXY(lWx, lWy, lEx, lEy, frame.lHandAngle);
        const lReach = frame.lHandShape === "rest" ? 0.095 : 0.19;
        include(lEx, lEy, 0.045);
        include(lWx, lWy, 0.065);
        include(lWx + Math.sin(lAngle) * lReach, lWy - Math.cos(lAngle) * lReach, 0.075);

        const rEx = scratchFramingCoords[10], rEy = scratchFramingCoords[11];
        const rWx = scratchFramingCoords[14], rWy = scratchFramingCoords[15];
        const rAngle = getHandRotationXY(rWx, rWy, rEx, rEy, frame.rHandAngle);
        const rReach = frame.rHandShape === "rest" ? 0.095 : 0.19;
        include(rEx, rEy, 0.045);
        include(rWx, rWy, 0.065);
        include(rWx + Math.sin(rAngle) * rReach, rWy - Math.cos(rAngle) * rReach, 0.075);
      }
    }
    const span = Math.max(0.65, right - left + 0.045, bottom - top + 0.045);
    return {
      x: (left + right) / 2,
      y: top - (span - (bottom - top)) * 0.35 + span / 2,
      zoom: 1 / span
    };
  };

  const drawFace = (ctx, hx, hy, headR, expression) => {
    const exp = String(expression || "neutral").toLowerCase();
    const eyeY = hy - headR * 0.05;
    const eyeDx = headR * 0.33;
    const eyeR = Math.max(1.4, headR * 0.088);

    // Subtle warm cheek blush on uplifting/warm signs
    if (exp === "smile" || exp === "joy" || exp === "love" || exp === "gratitude" || exp === "peace") {
      ctx.fillStyle = "rgba(228, 126, 108, 0.16)";
      ctx.beginPath();
      ctx.ellipse(hx - headR * 0.48, hy + headR * 0.16, headR * 0.14, headR * 0.085, 0, 0, Math.PI * 2);
      ctx.ellipse(hx + headR * 0.48, hy + headR * 0.16, headR * 0.14, headR * 0.085, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = "#261b14";
    ctx.fillStyle = "#1c2635";
    ctx.lineWidth = Math.max(1.2, headR * 0.072);
    ctx.lineCap = "round";

    // Eyes
    if (exp === "reverence" || exp === "peace" || exp === "prayer") {
      ctx.beginPath();
      ctx.arc(hx - eyeDx, eyeY, eyeR * 1.45, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx + eyeDx, eyeY, eyeR * 1.45, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
    } else if (exp === "love") {
      ctx.beginPath();
      ctx.arc(hx - eyeDx, eyeY + eyeR * 0.3, eyeR * 1.35, 1.15 * Math.PI, 1.85 * Math.PI);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx + eyeDx, eyeY + eyeR * 0.3, eyeR * 1.35, 1.15 * Math.PI, 1.85 * Math.PI);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(hx - eyeDx, eyeY, eyeR, 0, Math.PI * 2);
      ctx.arc(hx + eyeDx, eyeY, eyeR, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      const glintR = Math.max(0.6, eyeR * 0.34);
      ctx.beginPath();
      ctx.arc(hx - eyeDx - eyeR * 0.28, eyeY - eyeR * 0.28, glintR, 0, Math.PI * 2);
      ctx.arc(hx + eyeDx - eyeR * 0.28, eyeY - eyeR * 0.28, glintR, 0, Math.PI * 2);
      ctx.fill();
    }

    // Eyebrows (expressive non-manual marker for Libras)
    const isRaised = exp === "awe" || exp === "joy" || exp === "hope";
    const isWarm = exp === "smile" || exp === "love" || exp === "peace" || exp === "gratitude";
    const browY = eyeY - headR * (isRaised ? 0.27 : isWarm ? 0.23 : 0.20);
    const browLift = isRaised ? headR * 0.11 : isWarm ? headR * 0.07 : headR * 0.025;
    ctx.strokeStyle = "#1e2533";
    ctx.lineWidth = Math.max(1.2, headR * 0.068);
    ctx.beginPath();
    ctx.moveTo(hx - eyeDx - eyeR * 1.65, browY + headR * 0.02);
    ctx.quadraticCurveTo(hx - eyeDx, browY - browLift, hx - eyeDx + eyeR * 1.45, browY);
    ctx.moveTo(hx + eyeDx - eyeR * 1.45, browY);
    ctx.quadraticCurveTo(hx + eyeDx, browY - browLift, hx + eyeDx + eyeR * 1.65, browY + headR * 0.02);
    ctx.stroke();

    // Subtle nose bridge
    ctx.strokeStyle = "#d89c6c";
    ctx.lineWidth = Math.max(1, headR * 0.05);
    ctx.beginPath();
    ctx.moveTo(hx, eyeY + headR * 0.08);
    ctx.quadraticCurveTo(hx + headR * 0.06, hy + headR * 0.20, hx - headR * 0.02, hy + headR * 0.23);
    ctx.stroke();

    // Mouth
    const mouthY = hy + headR * 0.40;
    ctx.strokeStyle = "#3a261b";
    ctx.lineWidth = Math.max(1.2, headR * 0.07);
    ctx.beginPath();
    if (exp === "joy") {
      ctx.moveTo(hx - headR * 0.26, mouthY - headR * 0.03);
      ctx.quadraticCurveTo(hx, mouthY + headR * 0.26, hx + headR * 0.26, mouthY - headR * 0.03);
      ctx.closePath();
      ctx.fillStyle = "#8c3a3a";
      ctx.fill();
      ctx.stroke();
    } else if (exp === "smile" || exp === "love" || exp === "gratitude" || exp === "hope") {
      ctx.arc(hx, mouthY - headR * 0.08, headR * 0.28, 0.16 * Math.PI, 0.84 * Math.PI);
      ctx.stroke();
    } else if (exp === "peace" || exp === "reverence" || exp === "prayer") {
      ctx.arc(hx, mouthY - headR * 0.04, headR * 0.21, 0.22 * Math.PI, 0.78 * Math.PI);
      ctx.stroke();
    } else if (exp === "awe") {
      ctx.ellipse(hx, mouthY + headR * 0.04, headR * 0.13, headR * 0.17, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (exp === "solemn" || exp === "emphasis") {
      ctx.moveTo(hx - headR * 0.19, mouthY + headR * 0.04);
      ctx.quadraticCurveTo(hx, mouthY + headR * 0.07, hx + headR * 0.19, mouthY + headR * 0.04);
      ctx.stroke();
    } else {
      ctx.moveTo(hx - headR * 0.20, mouthY + headR * 0.03);
      ctx.quadraticCurveTo(hx, mouthY + headR * 0.08, hx + headR * 0.20, mouthY + headR * 0.03);
      ctx.stroke();
    }
  };

  const gradCacheByCtx = new WeakMap();

  const drawPoseBuffers = (ctx, width, height, frame, options = {}) => {
    const expression = String(options.expression || frame.expression || "neutral");

    ctx.save();
    ctx.clearRect(0, 0, width, height);

    if (options.background) {
      ctx.fillStyle = options.background;
    } else if (typeof ctx.createRadialGradient === "function") {
      let cached = gradCacheByCtx.get(ctx);
      if (!cached || cached.w !== width || cached.h !== height) {
        const grad = ctx.createRadialGradient(
          width * 0.5, height * 0.36, width * 0.05,
          width * 0.5, height * 0.45, width * 0.78
        );
        if (grad && typeof grad.addColorStop === "function") {
          grad.addColorStop(0, "#243c4f");
          grad.addColorStop(1, "#13212c");
          cached = { w: width, h: height, grad };
          gradCacheByCtx.set(ctx, cached);
        } else {
          cached = null;
        }
      }
      ctx.fillStyle = cached ? cached.grad : "#1b2e3d";
    } else {
      ctx.fillStyle = "#1b2e3d";
    }
    ctx.fillRect(0, 0, width, height);

    const unit = Math.min(width, height);
    const scaleW = unit * SIGNING_AREA.width;
    const scaleH = unit * SIGNING_AREA.height;
    const ox = (width - unit) * 0.5 + unit * SIGNING_AREA.x;
    const oy = (height - unit) * 0.5 + unit * SIGNING_AREA.y;
    if (options.framing) {
      const { x, y, zoom } = options.framing;
      ctx.translate(width / 2, height / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-unit * x, -unit * y);
    }

    fillCanvasCoords(scratchCoords, frame, ox, oy, scaleW, scaleH);
    const hx = scratchCoords[0], hy = scratchCoords[1];
    const nx = scratchCoords[2], ny = scratchCoords[3];
    const lSx = scratchCoords[4], lSy = scratchCoords[5];
    const rSx = scratchCoords[6], rSy = scratchCoords[7];
    const lEx = scratchCoords[8], lEy = scratchCoords[9];
    const rEx = scratchCoords[10], rEy = scratchCoords[11];
    const lWx = scratchCoords[12], lWy = scratchCoords[13];
    const rWx = scratchCoords[14], rWy = scratchCoords[15];

    // Subtle soft studio halo behind torso/head for readability
    ctx.fillStyle = "rgba(164, 210, 240, 0.055)";
    ctx.beginPath();
    ctx.ellipse(nx, ny + unit * 0.10, unit * 0.32, unit * 0.38, 0, 0, Math.PI * 2);
    ctx.fill();

    // Torso (dark charcoal interpreter attire for crisp hand contrast)
    const shoulderMidX = (lSx + rSx) * 0.5;
    const shoulderMidY = (lSy + rSy) * 0.5;
    const torsoH = unit * 0.52;
    const hipW = Math.abs(rSx - lSx) * 0.96;

    ctx.fillStyle = "#141e27";
    ctx.strokeStyle = "#263848";
    ctx.lineWidth = Math.max(1.5, unit * 0.01);
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(lSx - unit * 0.02, lSy + unit * 0.01);
    ctx.quadraticCurveTo(lSx + unit * 0.03, shoulderMidY - unit * 0.025, nx, ny);
    ctx.quadraticCurveTo(rSx - unit * 0.03, shoulderMidY - unit * 0.025, rSx + unit * 0.02, rSy + unit * 0.01);
    ctx.lineTo(shoulderMidX + hipW * 0.5, shoulderMidY + torsoH);
    ctx.lineTo(shoulderMidX - hipW * 0.5, shoulderMidY + torsoH);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Neck + subtle chin shadow
    ctx.strokeStyle = "#edb887";
    ctx.lineWidth = Math.max(4, unit * 0.058);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(hx, hy + unit * 0.03);
    ctx.lineTo(nx, ny + unit * 0.015);
    ctx.stroke();

    // Clean crew/V neckline cutout on interpreter shirt
    ctx.fillStyle = "#edb887";
    ctx.strokeStyle = "#243647";
    ctx.lineWidth = Math.max(1.2, unit * 0.008);
    ctx.beginPath();
    ctx.moveTo(nx - unit * 0.052, ny - unit * 0.004);
    ctx.quadraticCurveTo(nx, ny + unit * 0.068, nx + unit * 0.052, ny - unit * 0.004);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Subtle cast chin shadow on upper neck
    const headR = unit * HEAD_RADIUS;
    ctx.fillStyle = "#d69967";
    ctx.beginPath();
    ctx.ellipse(hx, hy + headR * 1.03, headR * 0.25, headR * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();

    // Back hair silhouette behind head
    ctx.fillStyle = "#1e2533";
    ctx.beginPath();
    ctx.ellipse(hx, hy - headR * 0.10, headR * 1.01, headR * 1.06, 0, Math.PI * 0.92, Math.PI * 2.08);
    ctx.fill();

    // Ears
    ctx.fillStyle = "#edb887";
    ctx.strokeStyle = "#4c3426";
    ctx.lineWidth = Math.max(1, unit * 0.006);
    for (let d = -1; d <= 1; d += 2) {
      ctx.beginPath();
      ctx.ellipse(hx + d * headR * 0.91, hy + headR * 0.05, headR * 0.15, headR * 0.25, d * 0.12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Head (gently oval proportion)
    ctx.fillStyle = HAND_SKIN;
    ctx.strokeStyle = "#4c3426";
    ctx.lineWidth = Math.max(1.4, unit * 0.008);
    ctx.beginPath();
    ctx.ellipse(hx, hy, headR * 0.94, headR * 1.04, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Layered top hair keeping forehead clear for expressions
    ctx.fillStyle = "#1e2533";
    ctx.beginPath();
    ctx.ellipse(hx, hy - headR * 0.22, headR * 0.99, headR * 0.94, 0, Math.PI * 1.04, Math.PI * 1.96);
    ctx.quadraticCurveTo(hx + headR * 0.30, hy - headR * 0.56, hx - headR * 0.18, hy - headR * 0.54);
    ctx.quadraticCurveTo(hx - headR * 0.65, hy - headR * 0.50, hx - headR * 0.95, hy - headR * 0.14);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#334155";
    ctx.lineWidth = Math.max(1, headR * 0.06);
    ctx.beginPath();
    ctx.arc(hx - headR * 0.08, hy - headR * 0.26, headR * 0.72, Math.PI * 1.25, Math.PI * 1.75);
    ctx.stroke();

    drawFace(ctx, hx, hy, headR, expression);

    const drawSleeve = (sx, sy, ex, ey, wx, wy) => {
      const cx = ex + (wx - ex) * 0.30;
      const cy = ey + (wy - ey) * 0.30;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.strokeStyle = "#0b1118";
      ctx.lineWidth = Math.max(6, unit * 0.080);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.lineTo(cx, cy);
      ctx.stroke();

      ctx.strokeStyle = "#16222d";
      ctx.lineWidth = Math.max(4.5, unit * 0.066);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.lineTo(cx, cy);
      ctx.stroke();

      ctx.strokeStyle = "#2b3e50";
      ctx.lineWidth = Math.max(2, unit * 0.014);
      ctx.beginPath();
      ctx.moveTo(cx - unit * 0.008, cy - unit * 0.004);
      ctx.lineTo(cx + unit * 0.008, cy + unit * 0.004);
      ctx.stroke();
    };

    const drawForearm = (ex, ey, wx, wy) => {
      const cx = ex + (wx - ex) * 0.30;
      const cy = ey + (wy - ey) * 0.30;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      ctx.strokeStyle = "#4c3426";
      ctx.lineWidth = Math.max(4, unit * 0.056);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(wx, wy);
      ctx.stroke();

      ctx.strokeStyle = "#f2bf90";
      ctx.lineWidth = Math.max(3, unit * 0.044);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(wx, wy);
      ctx.stroke();
    };

    drawSleeve(lSx, lSy, lEx, lEy, lWx, lWy);
    drawSleeve(rSx, rSy, rEx, rEy, rWx, rWy);

    // Draw lower/further wrist side first so crossed-chest signs layer naturally
    if (rWy <= lWy) {
      drawForearm(lEx, lEy, lWx, lWy);
      drawHandXY(ctx, lWx, lWy, lEx, lEy, frame.lHandShape, "l", unit, frame.lHandAngle);
      drawForearm(rEx, rEy, rWx, rWy);
      drawHandXY(ctx, rWx, rWy, rEx, rEy, frame.rHandShape, "r", unit, frame.rHandAngle);
    } else {
      drawForearm(rEx, rEy, rWx, rWy);
      drawHandXY(ctx, rWx, rWy, rEx, rEy, frame.rHandShape, "r", unit, frame.rHandAngle);
      drawForearm(lEx, lEy, lWx, lWy);
      drawHandXY(ctx, lWx, lWy, lEx, lEy, frame.lHandShape, "l", unit, frame.lHandAngle);
    }

    ctx.restore();
  };

  /**
   * Pure CPU Canvas 2D renderer for interpolated sign-language poses (zero shadowBlur / zero WebGL).
   */
  const renderPoseFrame = (ctx, width, height, frameA, frameB, alpha = 0, options = {}) => {
    if (!ctx || width <= 0 || height <= 0) return;
    interpolatePoseInto(scratchFrame, frameA, frameB, alpha);
    drawPoseBuffers(ctx, width, height, scratchFrame, options);
  };

  const getApi = () => {
    if (typeof window === "undefined") return null;
    if (window.pywebview && window.pywebview.api) return window.pywebview.api;
    try {
      if (window.parent && window.parent !== window && window.parent.pywebview?.api) {
        return window.parent.pywebview.api;
      }
    } catch (err) {
      // ignore cross-origin guard
    }
    return null;
  };

  const normalizePackPayload = (packId, raw, hasSignIndex = false) => {
    const data = raw && typeof raw === "object" ? raw : {};
    const signs = data.signs && typeof data.signs === "object" ? data.signs : {};
    buildSignIndex(signs);
    return {
      packId,
      hasSignIndex,
      pack: data.pack && typeof data.pack === "object" ? data.pack : { id: packId },
      glossary:
        data.glossary && typeof data.glossary === "object"
          ? data.glossary
          : { phrases: {}, synonyms: {}, stopwords: [] },
      signs
    };
  };

  const loadSignPack = async (packId) => {
    ensurePackChannel();
    const cleanId = String(packId || "").trim().toLowerCase();
    if (!cleanId) return normalizePackPayload("", {});
    const cached = lruGet(packCache, cleanId);
    if (cached) return cached;
    if (packInflight.has(cleanId)) return packInflight.get(cleanId);

    const revision = cacheRevision;
    const promise = (async () => {
      const api = getApi();
      if (api && typeof api.load_sign_pack === "function") {
        try {
          const res = await api.load_sign_pack(cleanId);
          if (res && res.status === "ok") {
            const normalized = normalizePackPayload(cleanId, res, true);
            if (revision === cacheRevision) lruSet(packCache, cleanId, normalized, MAX_PACK_CACHE);
            return normalized;
          }
        } catch (err) {
          // fallback to HTTP fetch below
        }
      }

      const encodedId = encodeURIComponent(cleanId);
      let packJson = { id: cleanId };
      let glossaryJson = { phrases: {}, synonyms: {}, stopwords: [] };

      if (typeof fetch === "function") {
        const [packRes, glossaryRes] = await Promise.all([
          fetch(`/acessibilidade/packs/${encodedId}/pack.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
          fetch(`/acessibilidade/packs/${encodedId}/glossary.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        ]);
        if (packRes) packJson = packRes;
        if (glossaryRes) glossaryJson = glossaryRes;
      }

      const normalized = normalizePackPayload(cleanId, {
        pack: packJson,
        glossary: glossaryJson,
        signs: packJson?.signs || {}
      });
      if (revision === cacheRevision) lruSet(packCache, cleanId, normalized, MAX_PACK_CACHE);
      return normalized;
    })().finally(() => {
      if (packInflight.get(cleanId) === promise) packInflight.delete(cleanId);
    });

    packInflight.set(cleanId, promise);
    return promise;
  };

  const loadPoseJson = async (url) => {
    const cleanUrl = String(url || "").trim();
    if (!cleanUrl) return null;
    const cached = lruGet(poseCache, cleanUrl);
    if (cached !== undefined) return cached;
    if (poseInflight.has(cleanUrl)) return poseInflight.get(cleanUrl);

    const revision = cacheRevision;
    const promise = (async () => {
      if (typeof fetch !== "function") return null;
      try {
        const resp = await fetch(cleanUrl);
        if (!resp.ok) {
          if (revision === cacheRevision) lruSet(poseCache, cleanUrl, null, MAX_POSE_CACHE);
          return null;
        }
        const data = await resp.json();
        if (revision === cacheRevision) lruSet(poseCache, cleanUrl, data, MAX_POSE_CACHE);
        return data;
      } catch (err) {
        return null;
      }
    })().finally(() => {
      if (poseInflight.get(cleanUrl) === promise) poseInflight.delete(cleanUrl);
    });

    poseInflight.set(cleanUrl, promise);
    return promise;
  };

  const probePackPosesForTokens = async (packId, tokens, packData) => {
    if (!packId || packData.hasSignIndex || typeof fetch !== "function") return;

    const encodedId = encodeURIComponent(packId);
    let mutated = false;
    await Promise.all(
      Array.from(new Set(tokens), async (token) => {
        if (lookupMapEntry(packData.signs, token) || token.length > 240) return;
        for (const key of new Set([token, stripLatinAccentsUpper(token)])) {
          const url = `/acessibilidade/packs/${encodedId}/signs/${encodeURIComponent(key)}.pose.json`;
          const poseData = await loadPoseJson(url);
          if (Array.isArray(poseData?.frames) && poseData.frames.length) {
            packData.signs[key] = { type: "pose", url, poseData };
            mutated = true;
            break;
          }
        }
      })
    );
    if (mutated) {
      buildSignIndex(packData.signs);
      worshipGlossaryCache.delete(packData);
    }
  };

  const prepareQueue = async (packId, tokens, pack, allowGaps = false) => {
    await probePackPosesForTokens(packId, tokens, pack);
    const queue = buildPlaybackQueue(tokens, pack, allowGaps);
    const loaded = await Promise.all(queue.map(async (step) => {
      if (step.type !== "pose") return Boolean(step.url);
      if (!step.poseData) step.poseData = await loadPoseJson(step.url);
      const frames = step.poseData?.frames;
      return Array.isArray(frames) && frames.length > 0 &&
        frames.every((frame) => frame && typeof frame === "object" && !Array.isArray(frame)) &&
        frames.some((frame) => frame.lWrist || frame.rWrist);
    }));
    return allowGaps ? queue.filter((step, index) => loaded[index]) : loaded.every(Boolean) ? queue : [];
  };

  const resolvePhraseQueue = async (packId, sourceText, slideGloss, worship) => {
    const pack = await loadSignPack(packId);
    for (const tokens of getPhraseCandidates(sourceText, slideGloss, pack.glossary, pack.signs, worship)) {
      const queue = await prepareQueue(packId, tokens, pack);
      if (queue.length) return queue;
    }
    return [];
  };

  const getWorshipGlossary = (pack) => {
    const cached = worshipGlossaryCache.get(pack);
    if (cached) return cached;
    const signTokens = Object.keys(pack.signs);
    const registeredWords = new Set(signTokens.map(normalizeText));
    const synonyms = Object.fromEntries(Object.entries(pack.glossary.wordForms || {})
      .filter(([word]) => !registeredWords.has(normalizeText(word))));
    const phrases = Object.fromEntries(Object.entries(pack.glossary.phrases || {})
      .map(([phrase, tokens]) => [tokenizeWords(phrase).join(" "), tokens]));
    for (const token of signTokens) {
      if (token.includes("_")) {
        phrases[tokenizeWords(token.replaceAll("_", " ")).join(" ")] = [token];
      }
    }
    const glossary = { ...pack.glossary, synonyms, phrases };
    worshipGlossaryCache.set(pack, glossary);
    return glossary;
  };

  const resolveWorshipVocabulary = async (packId, sourceText) => {
    const pack = await loadSignPack(packId);
    const glossary = getWorshipGlossary(pack);
    const tokens = buildGlossTokens(stripWorshipCues(sourceText), "", glossary)
      .filter((token) => Array.from(token).length > 1 && !["NAO", "NÃO", "SIM"].includes(token));
    return prepareQueue(packId, tokens, pack, true);
  };

  const suggestWorshipGloss = async (sourceText, packId) =>
    (await resolvePhraseQueue(packId, String(sourceText || ""), "", true)).map((step) => step.token);

  const poseMotionDuration = (duration, rate = 1) =>
    Math.max(MIN_POSE_DURATION_MS, Math.round(toNumber(duration, DEFAULT_POSE_DURATION_MS) / rate));

  const preparePoseFrames = (frames) => frames
    .map((frame, i) => ({ ...frame, t: toNumber(frame?.t, i / Math.max(1, frames.length - 1)) }))
    .sort((a, b) => a.t - b.t);

  const samplePoseTrackInto = (out, frames, progress) => {
    const maxT = frames[frames.length - 1].t;
    const minT = frames[0].t;
    const span = maxT > minT ? maxT - minT : 1;
    const targetT = minT + clamp(progress, 0, 1) * span;

    for (let i = 0; i < frames.length - 1; i += 1) {
      const curr = frames[i];
      const next = frames[i + 1];
      if (targetT <= next.t || i === frames.length - 2) {
        const segSpan = Math.max(1e-5, next.t - curr.t);
        out.frameA = curr;
        out.frameB = next;
        out.alpha = clamp((targetT - curr.t) / segSpan, 0, 1);
        return out;
      }
    }
    out.frameA = frames[frames.length - 1];
    out.frameB = frames[frames.length - 1];
    out.alpha = 0;
    return out;
  };

  const samplePoseTrack = (frames, progress) => {
    const res = samplePoseTrackInto(scratchSample, frames, progress);
    return { frameA: res.frameA, frameB: res.frameB, alpha: res.alpha };
  };

  /**
   * Player controller managing dynamic switching between `<video>`, `<img>`,
   * and CPU `<canvas>` poses on the same overlay frame.
   */
  const createSignPackPlayer = ({ frame, video, image, poseCanvas, glossEl } = {}) => {
    let generation = 0;
    let rafId = null;
    let stepTimer = null;
    let active = false;
    let paused = false;
    let queue = [];
    let queueIndex = 0;
    let lastRenderTimestamp = 0;
    let stepStartedAt = 0;
    let pausedElapsedMs = 0;
    let currentRate = 1;
    let showCaption = true;
    let lastSignature = "";
    let lastRestartToken = 0;
    let lastRenderedPose = null;
    const lastPoseBuf = createPoseBuffer();
    const curPoseBuf = createPoseBuffer();
    let lastFraming = null;
    const lastFramingBuf = { x: 0.5, y: 0.5, zoom: 1 };
    let poseTimeline = null;
    let sourceCaption = "";
    let textFallback = false;
    let lastParams = null;
    let externalPaused = false;
    const refresh = () => update(lastParams);
    refresh.onVisibility = () => {
      if (!active || externalPaused) return;
      if (typeof document !== "undefined" && document.hidden) {
        if (!paused) setPaused(true, true);
      } else if (paused) {
        setPaused(false, true);
      }
    };

    const interpolateFramingInto = (out, fA, fB, alpha) => {
      if (!fA) {
        out.x = fB.x; out.y = fB.y; out.zoom = fB.zoom;
        return out;
      }
      if (!fB) {
        out.x = fA.x; out.y = fA.y; out.zoom = fA.zoom;
        return out;
      }
      const k = easeCubic(alpha);
      out.x = fA.x + (fB.x - fA.x) * k;
      out.y = fA.y + (fB.y - fA.y) * k;
      out.zoom = fA.zoom + (fB.zoom - fA.zoom) * k;
      return out;
    };

    const nowMs = () =>
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();

    const clearTimers = () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
      if (stepTimer !== null) {
        clearTimeout(stepTimer);
        stepTimer = null;
      }
    };

    const updateGlossBar = (step = null) => {
      frame?.classList.toggle("accessibility-overlay__frame--text", textFallback);
      if (!glossEl) return;
      const caption = textFallback ? sourceCaption : showCaption ? step?.token.replaceAll("_", " ") : "";
      if (!caption) {
        glossEl.classList.add("hidden");
        glossEl.textContent = "";
        return;
      }
      glossEl.textContent = caption;
      if (textFallback) {
        const size = Math.min(10, 106 / Math.sqrt(glossEl.textContent.length));
        glossEl.style.setProperty("--pack-text-size", `${size}cqi`);
      }
      glossEl.classList.remove("hidden");
    };

    const hidePoseCanvas = () => {
      if (poseCanvas) poseCanvas.classList.add("hidden");
    };

    const hideVideo = () => {
      if (!video) return;
      video.onended = null;
      video.onerror = null;
      try {
        video.pause();
      } catch (err) {
        // ignore
      }
      video.classList.add("hidden");
    };

    const hideImage = () => {
      if (!image) return;
      image.onerror = null;
      image.classList.add("hidden");
    };

    const ensureCanvasSize = () => {
      if (!poseCanvas) return null;
      if (poseCanvas.width !== POSE_CANVAS_SIZE) poseCanvas.width = POSE_CANVAS_SIZE;
      if (poseCanvas.height !== POSE_CANVAS_SIZE) poseCanvas.height = POSE_CANVAS_SIZE;
      return poseCanvas.getContext("2d");
    };

    const advanceStep = () => {
      if (!active || !queue.length) return;
      clearTimers();
      const nextIndex = (queueIndex + 1) % queue.length;
      if (nextIndex === 0 && queue.length > 1) {
        stepTimer = setTimeout(() => {
          if (!active || paused) return;
          playStep(0, 0);
        }, WRAP_PAUSE_MS);
      } else {
        playStep(nextIndex, 0);
      }
    };

    const showTextFallback = () => {
      clearTimers();
      hideVideo();
      hideImage();
      hidePoseCanvas();
      queue = [];
      textFallback = true;
      lastRenderedPose = null;
      lastFraming = null;
      poseTimeline = null;
      updateGlossBar();
      frame?.classList.remove("accessibility-overlay__frame--error");
    };

    const runPoseLoop = (poseData, initialOffsetMs, resuming) => {
      const ctx = ensureCanvasSize();
      if (!ctx) return;

      poseCanvas.classList.remove("hidden");
      hideVideo();
      hideImage();

      if (!resuming || !poseTimeline) {
        const frames = preparePoseFrames(poseData.frames);
        poseTimeline = {
          frames,
          framing: getPoseFraming(frames),
          entryPose: lastRenderedPose,
          entryFraming: lastFraming,
          coartMs: lastRenderedPose ? clamp(Math.round(COARTICULATION_MS / currentRate), 90, 200) : 0,
          motionMs: poseMotionDuration(poseData.durationMs, currentRate)
        };
      }
      const { frames, framing, entryPose, entryFraming, coartMs, motionMs } = poseTimeline;
      const effectiveDurationMs = coartMs + motionMs + END_POSE_HOLD_MS;
      stepStartedAt = nowMs() - initialOffsetMs;
      lastRenderTimestamp = 0;

      const drawAtElapsed = (elapsed) => {
        if (coartMs > 0 && elapsed < coartMs) {
          const cAlpha = clamp(elapsed / coartMs, 0, 1);
          interpolatePoseInto(curPoseBuf, entryPose, frames[0], cAlpha);
          const curFraming = entryFraming
            ? interpolateFramingInto(scratchFraming, entryFraming, framing, cAlpha)
            : framing;
          drawPoseBuffers(ctx, POSE_CANVAS_SIZE, POSE_CANVAS_SIZE, curPoseBuf, {
            expression: poseData.expression,
            framing: curFraming
          });
          copyPoseInto(lastPoseBuf, curPoseBuf);
          lastRenderedPose = lastPoseBuf;
          lastFramingBuf.x = curFraming.x;
          lastFramingBuf.y = curFraming.y;
          lastFramingBuf.zoom = curFraming.zoom;
          lastFraming = lastFramingBuf;
          return;
        }
        const motionElapsed = Math.max(0, elapsed - coartMs);
        const progress = clamp(motionElapsed / motionMs, 0, 1);
        const sample = samplePoseTrackInto(scratchSample, frames, progress);
        interpolatePoseInto(curPoseBuf, sample.frameA, sample.frameB, sample.alpha);
        const savedHeadY = curPoseBuf.head[1];
        if (motionElapsed > motionMs && END_POSE_HOLD_MS > 0) {
          const holdProgress = clamp((motionElapsed - motionMs) / END_POSE_HOLD_MS, 0, 1);
          curPoseBuf.head[1] = clamp(savedHeadY + Math.sin(holdProgress * Math.PI) * 0.003, 0, 1);
        }
        drawPoseBuffers(ctx, POSE_CANVAS_SIZE, POSE_CANVAS_SIZE, curPoseBuf, {
          expression: poseData.expression,
          framing
        });
        curPoseBuf.head[1] = savedHeadY;
        copyPoseInto(lastPoseBuf, curPoseBuf);
        lastRenderedPose = lastPoseBuf;
        lastFramingBuf.x = framing.x;
        lastFramingBuf.y = framing.y;
        lastFramingBuf.zoom = framing.zoom;
        lastFraming = lastFramingBuf;
      };

      drawAtElapsed(initialOffsetMs);
      if (paused || (typeof document !== "undefined" && document.hidden)) return;

      const tick = (ts) => {
        if (!active || paused) return;
        const currentNow = nowMs();
        const elapsed = currentNow - stepStartedAt;

        if (!lastRenderTimestamp || ts - lastRenderTimestamp >= FRAME_INTERVAL_MS) {
          lastRenderTimestamp = ts;
          drawAtElapsed(elapsed);
        }

        if (elapsed >= effectiveDurationMs) {
          pausedElapsedMs = 0;
          advanceStep();
          return;
        }
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(tick);
        }
      };

      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(tick);
      } else {
        stepTimer = setTimeout(advanceStep, Math.max(100, effectiveDurationMs - initialOffsetMs));
      }
    };

    const playStep = (index, resumeOffsetMs = 0, resuming = false) => {
      if (!active || !queue.length) return;
      clearTimers();
      queueIndex = ((index % queue.length) + queue.length) % queue.length;
      const step = queue[queueIndex];
      const localGen = generation;
      pausedElapsedMs = resumeOffsetMs;
      stepStartedAt = nowMs() - resumeOffsetMs;

      updateGlossBar(step);
      frame?.classList.remove("accessibility-overlay__frame--error");
      const failStep = () => {
        if (active && localGen === generation && queue[queueIndex] === step) showTextFallback();
      };

      if (step.type === "video" && video && step.url) {
        hidePoseCanvas();
        hideImage();
        lastRenderedPose = null;
        lastFraming = null;
        video.classList.remove("hidden");
        video.loop = queue.length === 1;
        video.muted = true;
        video.playsInline = true;
        video.autoplay = !paused;

        if (video.dataset.srcBase !== step.url) {
          video.dataset.srcBase = step.url;
          video.src = step.url;
          video.load();
        } else if (!resuming) {
          try {
            video.currentTime = 0;
          } catch (err) {
            // ignore seek race
          }
        }
        try {
          video.playbackRate = currentRate;
        } catch (err) {
          // ignore
        }

        video.onended = () => {
          if (!active || paused || localGen !== generation || queue.length <= 1) return;
          advanceStep();
        };
        video.onerror = failStep;

        if (paused) {
          video.pause();
        } else {
          if (video.ended && resuming) {
            video.onended();
          } else {
            const p = video.play();
            if (p && typeof p.catch === "function") p.catch((error) => {
              if (error?.name !== "AbortError") failStep();
            });
          }
        }
        return;
      }

      if (step.type === "gif" && image && step.url) {
        hidePoseCanvas();
        hideVideo();
        lastRenderedPose = null;
        lastFraming = null;
        image.classList.remove("hidden", "accessibility-overlay__gif--hidden");
        image.dataset.srcBase = step.url;
        image.onerror = failStep;
        image.src = step.url;

        const durationMs = Math.max(400, Math.round(DEFAULT_GIF_DURATION_MS / currentRate));
        stepStartedAt = nowMs() - resumeOffsetMs;
        if (!paused) {
          stepTimer = setTimeout(() => {
            pausedElapsedMs = 0;
            advanceStep();
          }, Math.max(80, durationMs - resumeOffsetMs));
        }
        return;
      }

      if (step.poseData) {
        runPoseLoop(step.poseData, resumeOffsetMs, resuming);
      } else {
        failStep();
      }
    };

    const setPaused = (nextPaused, fromVisibility = false) => {
      if (!fromVisibility) externalPaused = Boolean(nextPaused);
      const boolPaused = Boolean(nextPaused) || (typeof document !== "undefined" && document.hidden);
      if (paused === boolPaused) return;
      paused = boolPaused;
      if (!active || !queue.length) return;

      const step = queue[queueIndex];
      if (paused) {
        pausedElapsedMs = Math.max(0, nowMs() - stepStartedAt);
        clearTimers();
        if (step?.type === "video" && video) {
          try {
            video.pause();
          } catch (err) {
            // ignore
          }
        }
      } else {
        playStep(queueIndex, pausedElapsedMs, true);
      }
    };

    const stop = () => {
      generation += 1;
      active = false;
      unregisterActivePlayer(refresh);
      lastParams = null;
      externalPaused = false;
      clearTimers();
      queue = [];
      queueIndex = 0;
      pausedElapsedMs = 0;
      lastSignature = "";
      lastRenderedPose = null;
      lastFraming = null;
      poseTimeline = null;
      textFallback = false;
      sourceCaption = "";
      hidePoseCanvas();
      hideVideo();
      hideImage();
      updateGlossBar();
    };

    const update = async (params = {}) => {
      if (!params) return;
      lastParams = params;
      ensurePackChannel();
      registerActivePlayer(refresh);
      const packId = String(params.packId || "bzs").trim().toLowerCase();
      const sourceText = String(params.sourceText || "");
      const slideGloss = String(params.slideGloss || "").trim();
      const worship = params.context === "louvor";
      const syncKey = String(params.syncKey || "");
      const baseBpm = Math.max(30, toNumber(params.bpm, 60));
      const songBpm = Math.max(30, toNumber(params.songBpm, baseBpm));
      const maxRate = clamp(toNumber(params.maxRate, 1.8), 1, 4);
      currentRate = clamp(songBpm / baseBpm, 0.6, maxRate);
      showCaption = params.showGlossCaption !== false;

      const restartToken = toNumber(params.restartToken, 0);
      const restartRequested = restartToken > 0 && restartToken !== lastRestartToken;
      lastRestartToken = restartToken;

      const signature = JSON.stringify([packId, syncKey, sourceText, slideGloss, worship, cacheRevision]);
      const contentChanged = signature !== lastSignature || !active;

      if (!contentChanged && !restartRequested) {
        setPaused(Boolean(params.paused));
        updateGlossBar(queue[queueIndex] || null);
        return;
      }

      paused = Boolean(params.paused);
      pausedElapsedMs = 0;
      lastSignature = signature;
      const myGen = ++generation;
      active = true;
      clearTimers();
      queue = [];
      lastRenderedPose = null;
      lastFraming = null;
      poseTimeline = null;
      textFallback = false;
      sourceCaption = worship ? stripWorshipCues(sourceText) : sourceText.trim();
      hideVideo();
      hideImage();
      hidePoseCanvas();
      updateGlossBar();

      let nextQueue = await resolvePhraseQueue(packId, sourceText, slideGloss, worship);
      if (!nextQueue.length && worship && myGen === generation) {
        nextQueue = await resolveWorshipVocabulary(packId, sourceText);
      }
      if (!active || myGen !== generation) return;

      queue = nextQueue;
      queueIndex = 0;
      if (!queue.length) {
        showTextFallback();
        return;
      }

      playStep(0, 0);
    };

    return {
      update,
      setPaused,
      stop,
      isActive: () => active
    };
  };

  const api = {
    POSE_CANVAS_SIZE,
    TARGET_FPS,
    COARTICULATION_MS,
    DEFAULT_POSE,
    SIGNING_AREA,
    handShapes: Object.keys(HAND_FINGERS),
    buildGlossTokens,
    buildPlaybackQueue,
    stripWorshipCues,
    suggestWorshipGloss,
    interpolatePoseFrames,
    getPoseFraming,
    preparePoseFrames,
    samplePoseTrack,
    poseMotionDuration,
    renderPoseFrame,
    loadSignPack,
    loadPoseJson,
    notifyPackChanged,
    createSignPackPlayer
  };

  if (typeof window !== "undefined") {
    window.LevitaSignPackEngine = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
