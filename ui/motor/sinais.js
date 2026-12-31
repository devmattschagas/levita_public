/*
 * Motor do Levita — pacotes de língua de sinais (porte de core/sign_pack_utils.py).
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const { isPlainObject, cmp } = M.util;
  const fs = M.fs;
  const hasOwn = Object.prototype.hasOwnProperty;

  const PACK_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const VIDEO_EXTS = new Set([".mp4", ".webm"]);
  const POSE_JOINTS = ["head", "neck", "lShoulder", "rShoulder", "lElbow", "rElbow", "lWrist", "rWrist"];
  const CLIP_PRIORITY = { ".mp4": 5, ".webm": 4, ".gif": 3, ".pose.json": 2, ".pose": 1 };
  const ALNUM = /[\p{L}\p{N}]/u;
  const MARK = /\p{M}/u;
  const NON_ALNUM_WORDS_RE = /[^\p{L}\p{N}]+/gu;
  const WS_SPLIT_RE = /\s+/;
  const WS_CHAR_RE = /\s/;
  const SAFE_NAME_RE = /^[A-Za-z0-9_-]{1,24}$/;
  const WIN_RESERVED_POSE_RE = /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[0-9])$/;
  const UTF8_ENCODER = new TextEncoder();

  // Cache LRU limitado de glossários compilados (evita reler/reordenar a cada sugestão).
  const GLOSSARY_CACHE_MAX = 8;
  const glossaryCache = new Map();

  function normalizePackId(value, fallback = "bzs") {
    const raw = String(value ?? "").trim().toLowerCase();
    return raw && PACK_ID_RE.test(raw) ? raw : fallback;
  }

  async function resolvePackDir(packsDir, packId) {
    const raw = String(packId ?? "").trim().toLowerCase();
    if (!raw || !PACK_ID_RE.test(raw)) return null;
    const dir = fs.join(packsDir, raw);
    return (await fs.isDir(dir)) ? dir : null;
  }

  function parseAssetFile(name) {
    const lower = name.toLowerCase();
    let ext;
    let stem;
    let type;
    if (lower.endsWith(".pose.json")) {
      ext = ".pose.json";
      stem = name.slice(0, -10);
      type = "pose";
    } else {
      ext = fs.extname(name);
      if (!hasOwn.call(CLIP_PRIORITY, ext)) return null;
      stem = fs.stem(name);
      type = VIDEO_EXTS.has(ext) ? "video" : ext === ".gif" ? "gif" : "pose";
    }
    const token = stem.trim().toUpperCase();
    if (!token) return null;
    return { token, type, priority: CLIP_PRIORITY[ext], name };
  }

  async function scanAssetDir(dir) {
    const files = (await fs.list(dir)).filter((f) => f.isFile);
    files.sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()));
    const chosen = new Map();
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const parsed = parseAssetFile(file.name);
      if (!parsed) continue;
      const current = chosen.get(parsed.token);
      if (current && current.priority >= parsed.priority) continue;
      chosen.set(parsed.token, {
        priority: parsed.priority,
        type: parsed.type,
        file,
        name: parsed.name,
      });
    }
    const entries = {};
    let clipCount = 0;
    let poseCount = 0;
    for (const [token, value] of chosen) {
      const fullPath = fs.join(dir, value.name);
      // Somente .json precisa de ?v=<mtime>; mídia usa URL direta sem await extra.
      const url = value.name.toLowerCase().endsWith(".json")
        ? await fs.url(fullPath, { info: value.file })
        : fs.rawUrl(fullPath);
      entries[token] = { type: value.type, url, name: value.name };
      if (value.type === "video" || value.type === "gif") clipCount += 1;
      else if (value.type === "pose") poseCount += 1;
    }
    return { entries, clipCount, poseCount };
  }

  async function readPackMeta(packDir) {
    const raw = await fs.tryReadJson(fs.join(packDir, "pack.json"));
    if (!isPlainObject(raw)) return null;
    const folder = fs.basename(packDir);
    const id = normalizePackId(raw.id || folder, folder.toLowerCase());
    const spoken = Array.isArray(raw.spokenLanguages)
      ? raw.spokenLanguages.map((i) => String(i).trim()).filter(Boolean)
      : [];
    return {
      id,
      name: String(raw.name || id).trim(),
      nativeName: String(raw.nativeName || raw.name || id).trim(),
      iso: String(raw.iso || id).trim().toLowerCase(),
      spokenLanguages: spoken,
      description: String(raw.description || "").trim(),
    };
  }

  async function readGlossary(packDir) {
    const fallback = { phrases: {}, synonyms: {}, stopwords: [] };
    const raw = await fs.tryReadJson(fs.join(packDir, "glossary.json"));
    if (!isPlainObject(raw)) return fallback;
    const phrases = {};
    if (isPlainObject(raw.phrases)) {
      for (const [key, value] of Object.entries(raw.phrases)) {
        const phraseKey = String(key || "").trim();
        if (!phraseKey) continue;
        let tokens = [];
        if (Array.isArray(value)) tokens = value.map((i) => String(i).trim().toUpperCase()).filter(Boolean);
        else if (typeof value === "string") tokens = value.split(WS_SPLIT_RE).map((t) => t.trim().toUpperCase()).filter(Boolean);
        if (tokens.length) phrases[phraseKey] = tokens;
      }
    }
    const readAliases = (field) => {
      const aliases = raw[field];
      if (!isPlainObject(aliases)) return {};
      const out = {};
      for (const [key, value] of Object.entries(aliases)) {
        const k = String(key || "").trim();
        const v = String(value || "").trim().toUpperCase();
        if (k && v) out[k] = v;
      }
      return out;
    };
    const stopwords = Array.isArray(raw.stopwords) ? raw.stopwords.map((i) => String(i).trim()).filter(Boolean) : [];
    return { phrases, synonyms: readAliases("synonyms"), wordForms: readAliases("wordForms"), stopwords };
  }

  function normalizeWords(text) {
    const normalized = M.util.normalizeTextUnicode(text).replace(NON_ALNUM_WORDS_RE, " ").trim();
    return normalized ? normalized.split(WS_SPLIT_RE) : [];
  }

  function compileGlossary(glossary) {
    const phraseByFirst = new Map();
    const wordsLen = (words) => words.reduce((sum, w) => sum + Array.from(w).length, 0);
    for (const [key, mapped] of Object.entries(glossary.phrases || {})) {
      const words = normalizeWords(key);
      if (!words.length || !Array.isArray(mapped) || !mapped.length) continue;
      const tokens = mapped.map((t) => String(t).trim().toUpperCase()).filter(Boolean);
      if (!tokens.length) continue;
      const first = words[0];
      let bucket = phraseByFirst.get(first);
      if (!bucket) phraseByFirst.set(first, (bucket = []));
      bucket.push([words, tokens]);
    }
    for (const bucket of phraseByFirst.values()) {
      bucket.sort((a, b) => b[0].length - a[0].length || wordsLen(b[0]) - wordsLen(a[0]));
    }
    const synonyms = new Map();
    for (const [key, value] of Object.entries(glossary.synonyms || {})) {
      const keyWords = normalizeWords(key);
      if (keyWords.length === 1) {
        const mapped = String(value).split(WS_SPLIT_RE).map((t) => t.trim().toUpperCase()).filter(Boolean);
        if (mapped.length) synonyms.set(keyWords[0], mapped);
      }
    }
    const stopwords = new Set();
    const rawStop = glossary.stopwords || [];
    for (let i = 0; i < rawStop.length; i += 1) {
      const ws = normalizeWords(rawStop[i]);
      for (let j = 0; j < ws.length; j += 1) stopwords.add(ws[j]);
    }
    return { phraseByFirst, synonyms, stopwords };
  }

  async function getCompiledGlossary(packDir) {
    const glossaryPath = fs.join(packDir, "glossary.json");
    const stat = await fs.stat(glossaryPath);
    const mtime = stat ? stat.mtime : -1;
    const cached = glossaryCache.get(packDir);
    if (cached && cached.mtime === mtime) {
      glossaryCache.delete(packDir);
      glossaryCache.set(packDir, cached);
      return cached.compiled;
    }
    const glossary = await readGlossary(packDir);
    const compiled = compileGlossary(glossary);
    if (glossaryCache.size >= GLOSSARY_CACHE_MAX) glossaryCache.delete(glossaryCache.keys().next().value);
    glossaryCache.set(packDir, { mtime, compiled });
    return compiled;
  }

  function normalizePoseToken(value) {
    if (typeof value !== "string" || value.length > 256) return "";
    let pieces = "";
    for (const ch of value.normalize("NFKC").toUpperCase()) {
      if (ALNUM.test(ch) || MARK.test(ch)) pieces += ch;
      else if (WS_CHAR_RE.test(ch) || ch === "_" || ch === "-") pieces += "_";
      else return "";
    }
    const token = pieces.split("_").filter(Boolean).join("_");
    if (!token || UTF8_ENCODER.encode(token).length > 180 || !ALNUM.test(Array.from(token)[0])) return "";
    if (WIN_RESERVED_POSE_RE.test(token)) return "";
    return token;
  }

  function cleanSignPose(raw, token) {
    const isNumber = (value, low, high) => typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;
    const isName = (value) => typeof value === "string" && SAFE_NAME_RE.test(value);
    const duration = raw.durationMs;
    const frames = raw.frames;
    if (!isNumber(duration, 300, 30000) || !Array.isArray(frames) || frames.length < 1 || frames.length > 64) return null;
    const cleanFrames = new Array(frames.length);
    let previous = -1;
    for (let i = 0; i < frames.length; i += 1) {
      const frame = frames[i];
      if (!isPlainObject(frame)) return null;
      const time = frame.t;
      if (!isNumber(time, 0, 1) || time <= previous) return null;
      previous = time;
      const clean = { t: time };
      for (let j = 0; j < POSE_JOINTS.length; j += 1) {
        const joint = POSE_JOINTS[j];
        const point = frame[joint];
        if (!Array.isArray(point) || point.length !== 2 || !isNumber(point[0], 0, 1) || !isNumber(point[1], 0, 1)) return null;
        clean[joint] = point;
      }
      for (const field of ["lHandShape", "rHandShape", "expression"]) {
        if (!isName(frame[field])) return null;
        clean[field] = frame[field];
      }
      for (const field of ["lHandAngle", "rHandAngle"]) {
        if (field in frame) {
          if (!isNumber(frame[field], -360, 360)) return null;
          clean[field] = frame[field];
        }
      }
      cleanFrames[i] = clean;
    }
    return { version: 1, token, durationMs: Math.round(duration), frames: cleanFrames };
  }

  async function saveSignPose(packsDir, packId, raw, editing = false) {
    const packDir = await resolvePackDir(packsDir, packId);
    if (!packDir || !(await readPackMeta(packDir))) return { status: "error", code: "pack" };
    if (!isPlainObject(raw)) return { status: "error", code: "pose" };
    const token = normalizePoseToken(raw.token);
    if (!token) return { status: "error", code: "token" };
    const pose = cleanSignPose(raw, token);
    if (!pose) return { status: "error", code: "pose" };
    const signsDir = fs.join(packDir, "signs");
    const { entries } = await scanAssetDir(signsDir);
    const existing = hasOwn.call(entries, token) ? entries[token] : null;
    if (existing && (!editing || existing.type !== "pose")) return { status: "error", code: "exists" };
    if (editing && !existing) return { status: "error", code: "missing" };
    const target = fs.join(signsDir, existing ? existing.name : `${token}.pose.json`);
    if (await fs.writeJson(target, pose)) return { status: "error", code: "write" };
    glossaryCache.delete(packDir);
    return { status: "ok", token };
  }

  async function listSignPacks(packsDir) {
    const folders = (await fs.list(packsDir)).filter((f) => f.isDir && PACK_ID_RE.test(f.name.toLowerCase()));
    folders.sort((a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()));
    const loaded = await M.util.mapBounded(folders, 4, async (folder) => {
      const dir = fs.join(packsDir, folder.name);
      const meta = await readPackMeta(dir);
      if (!meta) return null;
      const [glossary, signs, alphabet] = await Promise.all([
        readGlossary(dir),
        scanAssetDir(fs.join(dir, "signs")),
        scanAssetDir(fs.join(dir, "alphabet")),
      ]);
      return {
        ...meta,
        signCount: Object.keys(signs.entries).length,
        phraseCount: Object.keys(glossary.phrases).length,
        poseCount: signs.poseCount,
        clipCount: signs.clipCount,
        alphabetCount: Object.keys(alphabet.entries).length,
        baseUrl: fs.rawUrl(dir).replace(/\/?$/, "/"),
      };
    });
    return loaded.filter(Boolean);
  }

  async function loadSignPack(packsDir, packId) {
    const dir = await resolvePackDir(packsDir, packId);
    if (!dir) return { status: "error", code: "pack_not_found", message: "Pacote de sinais não encontrado." };
    const meta = await readPackMeta(dir);
    if (!meta) return { status: "error", code: "invalid_pack", message: "Pacote de sinais inválido." };
    const [glossary, signs, alphabet] = await Promise.all([
      readGlossary(dir),
      scanAssetDir(fs.join(dir, "signs")),
      scanAssetDir(fs.join(dir, "alphabet")),
    ]);
    return {
      status: "ok",
      pack: { ...meta, baseUrl: fs.rawUrl(dir).replace(/\/?$/, "/") },
      glossary,
      signs: signs.entries,
      alphabet: alphabet.entries,
    };
  }

  async function suggestGlossForText(packsDir, packId, text) {
    const dir = await resolvePackDir(packsDir, packId);
    if (!dir) {
      return { status: "error", code: "pack_not_found", message: "Pacote de sinais não encontrado.", packId: String(packId || ""), tokens: [], gloss: "" };
    }
    const meta = await readPackMeta(dir);
    if (!meta) {
      return { status: "error", code: "invalid_pack", message: "Pacote de sinais inválido.", packId: fs.basename(dir), tokens: [], gloss: "" };
    }
    const { phraseByFirst, synonyms, stopwords } = await getCompiledGlossary(dir);
    const words = normalizeWords(text);
    const tokens = [];
    let idx = 0;
    while (idx < words.length) {
      const word = words[idx];
      const bucket = phraseByFirst.get(word);
      let matched = false;
      if (bucket) {
        const remaining = words.length - idx;
        for (let b = 0; b < bucket.length; b += 1) {
          const [phraseWords, mapped] = bucket[b];
          const span = phraseWords.length;
          if (remaining < span) continue;
          let ok = true;
          for (let k = 1; k < span; k += 1) {
            if (words[idx + k] !== phraseWords[k]) {
              ok = false;
              break;
            }
          }
          if (ok) {
            for (let m = 0; m < mapped.length; m += 1) tokens.push(mapped[m]);
            idx += span;
            matched = true;
            break;
          }
        }
      }
      if (matched) continue;
      const syn = synonyms.get(word);
      if (syn) {
        for (let s = 0; s < syn.length; s += 1) tokens.push(syn[s]);
      } else if (!stopwords.has(word)) {
        tokens.push(word.toUpperCase());
      }
      idx += 1;
    }
    return { status: "ok", packId: String(meta.id), tokens, gloss: tokens.join(" ") };
  }

  M.sinais = { normalizePackId, listSignPacks, loadSignPack, saveSignPose, suggestGlossForText };
})();
