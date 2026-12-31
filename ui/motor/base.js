/*
 * Motor do Levita — base comum.
 *
 * O motor substitui o backend Python (pywebview + AppApi) por JavaScript que roda
 * dentro do próprio WebView. Este arquivo reúne utilidades equivalentes às de
 * core/file_utils.py: normalização Unicode (inclusive cirílico), slugs de nomes
 * de arquivo, datas, cópia de objetos e controle de concorrência limitada.
 */
(function () {
  "use strict";

  const M = (window.LevitaMotor = window.LevitaMotor || {});

  // ---------------------------------------------------------------------------
  // Constantes e caches LRU limitados (NASA Power of Ten: zero regex dinâmica,
  // memória limitada e proteção contra poluição de protótipo).
  // ---------------------------------------------------------------------------
  const UTF8_ENCODER = new TextEncoder();
  const hasOwn = Object.prototype.hasOwnProperty;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  const NORMALIZE_CACHE_MAX = 1024;
  const SLUG_CACHE_MAX = 512;
  const CACHEABLE_TEXT_MAX = 160;

  const normalizeCache = new Map();
  const slugifyCache = new Map();
  const safeSlugCache = new Map();

  const HEX_BYTES = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
  const HEX_CHARS = "0123456789abcdef";

  const ASCII_ONLY_RE = /^[\x00-\x7f]*$/;
  const COMBINING_GLOBAL_RE = /\p{Mn}+/gu;
  const CYRILLIC_ANY_RE = /[\u0400-\u052f]/;
  const NON_CYRILLIC_RUN_RE = /[^\u0400-\u052f]+/g;
  const CYRILLIC_YO_RE = /ё/g;
  const SLUG_NON_ALNUM_RE = /[^a-z0-9]+/g;
  const SLUG_TRIM_RE = /^_+|_+$/g;
  const SLUGIFY_ASCII_NON_ALNUM_RE = /[^a-zA-Z0-9]+/g;
  const ASCII_ALNUM_RE = /[a-z0-9]/;
  const DIGITS_ONLY_RE = /^\d+$/;
  const INT_ONLY_RE = /^\s*[-+]?\d+\s*$/;
  const AMP_RE = /&/g;
  const LT_RE = /</g;
  const GT_RE = />/g;
  const QUOT_RE = /"/g;
  const APOS_RE = /'/g;
  const HTML_ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g;

  const WINDOWS_RESERVED = new Set([
    "con", "prn", "aux", "nul",
    ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
    ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
  ]);

  const CYRILLIC_TRANSLIT = new Map([
    ["а", "a"], ["б", "b"], ["в", "v"], ["г", "g"], ["д", "d"], ["е", "e"], ["ё", "e"],
    ["ж", "zh"], ["з", "z"], ["и", "i"], ["й", "y"], ["к", "k"], ["л", "l"], ["м", "m"],
    ["н", "n"], ["о", "o"], ["п", "p"], ["р", "r"], ["с", "s"], ["т", "t"], ["у", "u"],
    ["ф", "f"], ["х", "kh"], ["ц", "ts"], ["ч", "ch"], ["ш", "sh"], ["щ", "shch"],
    ["ъ", ""], ["ы", "y"], ["ь", ""], ["э", "e"], ["ю", "yu"], ["я", "ya"],
    ["і", "i"], ["ї", "yi"], ["є", "ye"], ["ґ", "g"], ["ў", "u"],
  ]);

  // Entidades HTML5 mais usadas quando não há DOM (testes em Node).
  const NAMED_ENTITIES = new Map([
    ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"], ["nbsp", "\u00a0"],
    ["copy", "©"], ["reg", "®"], ["trade", "™"], ["hellip", "…"], ["mdash", "—"], ["ndash", "–"],
    ["lsquo", "‘"], ["rsquo", "’"], ["ldquo", "“"], ["rdquo", "”"], ["laquo", "«"], ["raquo", "»"],
    ["bull", "•"], ["middot", "·"], ["times", "×"], ["divide", "÷"], ["deg", "°"],
    ["aacute", "á"], ["Aacute", "Á"], ["agrave", "à"], ["Agrave", "À"], ["acirc", "â"], ["Acirc", "Â"],
    ["atilde", "ã"], ["Atilde", "Ã"], ["auml", "ä"], ["Auml", "Ä"],
    ["eacute", "é"], ["Eacute", "É"], ["egrave", "è"], ["Egrave", "È"], ["ecirc", "ê"], ["Ecirc", "Ê"],
    ["euml", "ë"], ["Euml", "Ë"],
    ["iacute", "í"], ["Iacute", "Í"], ["igrave", "ì"], ["Igrave", "Ì"], ["icirc", "î"], ["Icirc", "Î"],
    ["iuml", "ï"], ["Iuml", "Ï"],
    ["oacute", "ó"], ["Oacute", "Ó"], ["ograve", "ò"], ["Ograve", "Ò"], ["ocirc", "ô"], ["Ocirc", "Ô"],
    ["otilde", "õ"], ["Otilde", "Õ"], ["ouml", "ö"], ["Ouml", "Ö"],
    ["uacute", "ú"], ["Uacute", "Ú"], ["ugrave", "ù"], ["Ugrave", "Ù"], ["ucirc", "û"], ["Ucirc", "Û"],
    ["uuml", "ü"], ["Uuml", "Ü"],
    ["ccedil", "ç"], ["Ccedil", "Ç"], ["ntilde", "ñ"], ["Ntilde", "Ñ"],
    ["iexcl", "¡"], ["iquest", "¿"], ["ordf", "ª"], ["ordm", "º"],
  ]);

  // Mapeamento numérico HTML5 para 0x80–0x9F (equivalente ao html.unescape do Python).
  const HTML5_NUMERIC_QUIRKS = new Map([
    [0x80, 0x20ac], [0x82, 0x201a], [0x83, 0x0192], [0x84, 0x201e], [0x85, 0x2026],
    [0x86, 0x2020], [0x87, 0x2021], [0x88, 0x02c6], [0x89, 0x2030], [0x8a, 0x0160],
    [0x8b, 0x2039], [0x8c, 0x0152], [0x8e, 0x017d], [0x91, 0x2018], [0x92, 0x2019],
    [0x93, 0x201c], [0x94, 0x201d], [0x95, 0x2022], [0x96, 0x2013], [0x97, 0x2014],
    [0x98, 0x02dc], [0x99, 0x2122], [0x9a, 0x0161], [0x9b, 0x203a], [0x9c, 0x0153],
    [0x9e, 0x017e], [0x9f, 0x0178],
  ]);

  function lruGet(cache, key) {
    const value = cache.get(key);
    if (value === undefined) return undefined;
    cache.delete(key);
    cache.set(key, value);
    return value;
  }

  function lruSet(cache, key, value, max) {
    if (cache.has(key)) cache.delete(key);
    else if (cache.size >= max) cache.delete(cache.keys().next().value);
    cache.set(key, value);
  }

  // ---------------------------------------------------------------------------
  // SHA-1 / SHA-256 síncronos (usados em nomes de arquivo, como no original).
  // ---------------------------------------------------------------------------
  const utf8 = (text) => UTF8_ENCODER.encode(String(text));

  function wordsToHex(words, count) {
    let out = "";
    for (let i = 0; i < count; i += 1) {
      const w = words[i] >>> 0;
      out +=
        HEX_CHARS[(w >>> 28) & 15] + HEX_CHARS[(w >>> 24) & 15] +
        HEX_CHARS[(w >>> 20) & 15] + HEX_CHARS[(w >>> 16) & 15] +
        HEX_CHARS[(w >>> 12) & 15] + HEX_CHARS[(w >>> 8) & 15] +
        HEX_CHARS[(w >>> 4) & 15] + HEX_CHARS[w & 15];
    }
    return out;
  }

  function sha1(input) {
    const bytes = typeof input === "string" ? utf8(input) : input;
    const length = bytes.length;
    const blocks = ((length + 8) >> 6) + 1;
    const words = new Uint32Array(blocks * 16);
    for (let i = 0; i < length; i += 1) words[i >> 2] |= bytes[i] << (24 - ((i & 3) << 3));
    words[length >> 2] |= 0x80 << (24 - ((length & 3) << 3));
    words[blocks * 16 - 1] = length * 8;
    words[blocks * 16 - 2] = Math.floor((length * 8) / 0x100000000);
    let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
    const w = new Uint32Array(80);
    for (let block = 0; block < blocks; block += 1) {
      const base = block * 16;
      for (let t = 0; t < 16; t += 1) w[t] = words[base + t];
      for (let t = 16; t < 80; t += 1) {
        const x = w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16];
        w[t] = (x << 1) | (x >>> 31);
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let t = 0; t < 80; t += 1) {
        let f, k;
        if (t < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
        else if (t < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
        else if (t < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
        else { f = b ^ c ^ d; k = 0xca62c1d6; }
        const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[t]) >>> 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = temp;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
    }
    return wordsToHex([h0, h1, h2, h3, h4], 5);
  }

  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function sha256(input) {
    const bytes = typeof input === "string" ? utf8(input) : input;
    const length = bytes.length;
    const blocks = ((length + 8) >> 6) + 1;
    const words = new Uint32Array(blocks * 16);
    for (let i = 0; i < length; i += 1) words[i >> 2] |= bytes[i] << (24 - ((i & 3) << 3));
    words[length >> 2] |= 0x80 << (24 - ((length & 3) << 3));
    words[blocks * 16 - 1] = length * 8;
    words[blocks * 16 - 2] = Math.floor((length * 8) / 0x100000000);
    const h = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    const w = new Uint32Array(64);
    for (let block = 0; block < blocks; block += 1) {
      const base = block * 16;
      for (let t = 0; t < 16; t += 1) w[t] = words[base + t];
      for (let t = 16; t < 64; t += 1) {
        const w15 = w[t - 15];
        const w2 = w[t - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let t = 0; t < 64; t += 1) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (hh + S1 + ch + K256[t] + w[t]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
    return wordsToHex(h, 8);
  }

  // ---------------------------------------------------------------------------
  // Texto (equivalentes de core/file_utils.py) — caminho rápido ASCII + LRU
  // ---------------------------------------------------------------------------
  const isAscii = (text) => ASCII_ONLY_RE.test(text);

  const stripMarks = (text) => {
    const str = String(text ?? "");
    if (!str || ASCII_ONLY_RE.test(str)) return str;
    return str.normalize("NFD").replace(COMBINING_GLOBAL_RE, "");
  };

  function normalizeTextUnicode(value) {
    const raw = typeof value === "string" ? value : String(value ?? "");
    if (!raw) return "";
    const canCache = raw.length <= CACHEABLE_TEXT_MAX;
    if (canCache) {
      const hit = lruGet(normalizeCache, raw);
      if (hit !== undefined) return hit;
    }
    let result;
    if (ASCII_ONLY_RE.test(raw)) {
      result = raw.toLowerCase();
    } else {
      const text = raw.normalize("NFKC").toLowerCase().replace(CYRILLIC_YO_RE, "е");
      if (!CYRILLIC_ANY_RE.test(text)) {
        result = text.normalize("NFD").replace(COMBINING_GLOBAL_RE, "");
      } else {
        result = text.replace(NON_CYRILLIC_RUN_RE, (chunk) =>
          ASCII_ONLY_RE.test(chunk) ? chunk : chunk.normalize("NFD").replace(COMBINING_GLOBAL_RE, ""),
        );
      }
    }
    if (canCache) lruSet(normalizeCache, raw, result, NORMALIZE_CACHE_MAX);
    return result;
  }

  function safeSlug(value, fallback = "item", maxLen = 48) {
    const str = typeof value === "string" ? value : String(value ?? "");
    const raw = str.trim();
    if (!raw) return fallback;
    const canCache = raw.length <= CACHEABLE_TEXT_MAX;
    const cacheKey = canCache ? `${maxLen}\u0000${fallback}\u0000${raw}` : "";
    if (canCache) {
      const hit = lruGet(safeSlugCache, cacheKey);
      if (hit !== undefined) return hit;
    }
    const normalized = ASCII_ONLY_RE.test(raw) ? raw : raw.normalize("NFKC");
    const hasNonAscii = !ASCII_ONLY_RE.test(normalized);
    let joined = normalized.toLowerCase();
    const hadAsciiAlnum = ASCII_ALNUM_RE.test(joined);
    if (hasNonAscii && CYRILLIC_ANY_RE.test(joined)) {
      let translit = "";
      for (const ch of joined) {
        const mapped = CYRILLIC_TRANSLIT.get(ch);
        translit += mapped !== undefined ? mapped : ch;
      }
      joined = translit;
    }
    let slug = (hasNonAscii ? stripMarks(joined) : joined)
      .replace(SLUG_NON_ALNUM_RE, "_")
      .replace(SLUG_TRIM_RE, "");
    let needsHash = false;
    if (!slug) {
      slug = fallback;
      needsHash = true;
    } else if (hasNonAscii && !hadAsciiAlnum) {
      needsHash = true;
    }
    let truncated = false;
    if (slug.length > maxLen) {
      slug = slug.slice(0, maxLen).replace(SLUG_TRIM_RE, "");
      truncated = true;
    }
    if (needsHash || truncated) {
      const digest = sha1(normalized).slice(0, 8);
      const room = Math.max(8, maxLen - 9);
      slug = `${slug.slice(0, room).replace(SLUG_TRIM_RE, "")}_${digest}`;
    }
    if (WINDOWS_RESERVED.has(slug.toLowerCase())) slug = `_${slug}`;
    const finalSlug = slug || fallback;
    if (canCache) lruSet(safeSlugCache, cacheKey, finalSlug, SLUG_CACHE_MAX);
    return finalSlug;
  }

  function slugify(value) {
    const str = typeof value === "string" ? value : String(value ?? "");
    const raw = str.trim();
    if (!raw) return "apresentacao";
    const canCache = raw.length <= CACHEABLE_TEXT_MAX;
    if (canCache) {
      const hit = lruGet(slugifyCache, raw);
      if (hit !== undefined) return hit;
    }
    let result;
    if (ASCII_ONLY_RE.test(raw)) {
      const safe = raw.replace(SLUGIFY_ASCII_NON_ALNUM_RE, "_").replace(SLUG_TRIM_RE, "").toLowerCase();
      if (safe && !WINDOWS_RESERVED.has(safe)) result = safe.length > 64 ? safe.slice(0, 64) : safe;
    }
    if (result === undefined) result = safeSlug(raw, "apresentacao", 64);
    if (canCache) lruSet(slugifyCache, raw, result, SLUG_CACHE_MAX);
    return result;
  }

  // ---------------------------------------------------------------------------
  // Diversos
  // ---------------------------------------------------------------------------
  const isPlainObject = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

  const clone = (value) => {
    if (value === undefined || value === null || typeof value !== "object") return value;
    if (typeof structuredClone === "function") {
      try {
        return structuredClone(value);
      } catch {
        // fallback para JSON se houver propriedades não clonáveis
      }
    }
    return JSON.parse(JSON.stringify(value));
  };

  // Executa tarefas assíncronas com concorrência fixa (NASA Rule 3).
  async function mapBounded(items, concurrency, worker) {
    const list = Array.isArray(items) ? items : [];
    const total = list.length;
    if (!total) return [];
    const results = new Array(total);
    const limit = Math.max(1, Math.min(total, Math.trunc(concurrency) || 1));
    let cursor = 0;
    async function runWorker() {
      while (cursor < total) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(list[index], index);
      }
    }
    const runners = new Array(limit);
    for (let i = 0; i < limit; i += 1) runners[i] = runWorker();
    await Promise.all(runners);
    return results;
  }

  // Ordenação de chaves "1","2",…,"10" como no Python: números primeiro, depois texto.
  const orderedEntries = (raw) => {
    if (!isPlainObject(raw)) return [];
    const keys = Object.keys(raw);
    const items = [];
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (FORBIDDEN_KEYS.has(key) || !hasOwn.call(raw, key)) continue;
      items.push([String(key), raw[key]]);
    }
    return items.sort((a, b) => {
      const ad = DIGITS_ONLY_RE.test(a[0]);
      const bd = DIGITS_ONLY_RE.test(b[0]);
      if (ad && bd) return Number(a[0]) - Number(b[0]);
      if (ad) return -1;
      if (bd) return 1;
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });
  };

  const pad = (n, width = 2) => String(n).padStart(width, "0");

  const utcNowIso = () => {
    const now = new Date();
    return `${now.toISOString().slice(0, 19)}.${pad(now.getUTCMilliseconds(), 3)}000Z`;
  };

  const utcTimestamp = () => {
    const d = new Date();
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}_${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  };

  const uuidHex = (length = 12) => {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let out = "";
    const target = Math.max(0, Math.min(32, Math.trunc(length) || 0));
    for (let i = 0; out.length < target && i < 16; i += 1) out += HEX_BYTES[bytes[i]];
    return out.length > target ? out.slice(0, target) : out;
  };

  // Comparação de strings no estilo Python (por ponto de código).
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  const toInt = (value, fallback) => {
    const str = String(value ?? "");
    if (!INT_ONLY_RE.test(str)) return fallback;
    const parsed = Number.parseInt(str, 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  // Equivalente de html.escape / html.unescape do Python (puro JS, sem tocar DOM).
  const htmlEscape = (text) => {
    const str = String(text ?? "");
    if (!str) return "";
    return str
      .replace(AMP_RE, "&amp;")
      .replace(LT_RE, "&lt;")
      .replace(GT_RE, "&gt;")
      .replace(QUOT_RE, "&quot;")
      .replace(APOS_RE, "&#x27;");
  };

  const htmlUnescapeFallback = (value) =>
    value.replace(HTML_ENTITY_RE, (full, entity) => {
      if (entity.charCodeAt(0) === 35) {
        const isHex = entity.charCodeAt(1) === 120 || entity.charCodeAt(1) === 88;
        let code = isHex
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isInteger(code) || code < 0) return full;
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
        const quirk = HTML5_NUMERIC_QUIRKS.get(code);
        if (quirk !== undefined) code = quirk;
        return String.fromCodePoint(code);
      }
      const mapped = NAMED_ENTITIES.get(entity);
      return mapped !== undefined ? mapped : full;
    });

  // O html.unescape do Python conhece todas as entidades do HTML5 (&eacute;,
  // &ccedil;, &hellip;...). O <textarea> do WebView faz o mesmo e não executa nada.
  let unescapeArea = null;
  const htmlUnescape = (text) => {
    const value = typeof text === "string" ? text : String(text ?? "");
    if (!value || !value.includes("&")) return value;
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return htmlUnescapeFallback(value);
    }
    if (!unescapeArea) unescapeArea = document.createElement("textarea");
    if (!unescapeArea || !("innerHTML" in unescapeArea)) return htmlUnescapeFallback(value);
    unescapeArea.innerHTML = value;
    const decoded = unescapeArea.value;
    if (value.length > 4096) unescapeArea.innerHTML = "";
    return decoded;
  };

  M.util = {
    sha1,
    sha256,
    normalizeTextUnicode,
    safeSlug,
    slugify,
    stripMarks,
    isPlainObject,
    clone,
    mapBounded,
    orderedEntries,
    pad,
    utcNowIso,
    utcTimestamp,
    uuidHex,
    cmp,
    toInt,
    htmlEscape,
    htmlUnescape,
  };
})();
