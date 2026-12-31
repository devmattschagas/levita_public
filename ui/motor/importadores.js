/*
 * Motor do Levita — importação de louvores e partituras.
 *
 *   PPTX → lido direto do ZIP/XML, sem depender de LibreOffice.
 *   PDF  → pdf.js, carregado sob demanda.
 *   ODP  → convertido via LibreOffice quando disponível no sistema.
 *   Partituras → MusicXML, MXL, ABC e PDF com letra/cifras.
 *
 * Carregado sob demanda (M.carregarImportadores) para não pesar a abertura.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const U = M.util;
  const fs = M.fs;
  const SCRIPT_SRC = (document.currentScript && document.currentScript.src) || new URL("motor/importadores.js", window.location.href).href;

  const yieldFrame = () => new Promise((resolve) => setTimeout(resolve, 0));
  const PY_FLOAT_HEX_RE = /^[+-]?0x/i;
  const PY_FLOAT_INF_RE = /^[+-]?(inf|infinity)$/i;
  const PY_INT_RE = /^[+-]?\d+$/;
  const PY_SPLITLINES_RE = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
  const WS_SPLIT_RE = /\s+/;
  const WS_COLLAPSE_RE = /\s+/g;
  const HEX6_8_RE = /^[0-9A-F]{6,8}$/;
  const DIGITS_ONLY_RE = /^\d+$/;
  const TRAIL_E_RE = /\s*[Ee]\s*$/;
  const FMLA_VAL_RE = /^val\s+(-?\d+)$/;
  const BOOL_TRUE_SET = new Set(["1", "true", "True"]);
  const BOOL_FALSE_SET = new Set(["0", "false", "False"]);
  const FONT_MAJOR_SET = new Set(["+mj-lt", "+mj-ea", "+mj-cs"]);
  const FONT_MINOR_SET = new Set(["+mn-lt", "+mn-ea", "+mn-cs"]);
  const PRESET_ADJ_SET = new Set(["leftBrace", "rightBrace", "bentConnector3", "curvedConnector3"]);
  const PH_TITLE_SET = new Set(["title", "ctrTitle", "subTitle"]);
  const PH_BODY_SET = new Set(["body", "obj"]);
  const TRANS_NONE_SET = new Set(["cut", "none"]);
  const TRANS_FADE_SET = new Set(["fade", "dissolve", "blinds", "checker"]);
  const TRANS_PUSH_SET = new Set(["push", "wipe", "cover", "pull", "uncover", "strips"]);
  const TRANS_ZOOM_SET = new Set(["zoom", "split", "newsflash", "plus", "wedge", "wheel", "circle", "diamond"]);
  const MAX_XML_PATH_CACHE = 256;
  const MAX_LAYOUT_CACHE = 64;
  const MAX_IMAGE_HASH_CACHE = 16384;

  // ---------------------------------------------------------------------------
  // Equivalentes de comportamentos do Python usados pelo original
  // ---------------------------------------------------------------------------
  const py = {
    // round() do Python: metade para o par.
    round(x) {
      if (!Number.isFinite(x)) return x;
      const frac = Math.abs(x % 1);
      if (frac === 0.5) return 2 * Math.round(x / 2);
      return Math.round(x);
    },
    int(x) {
      return Math.trunc(x);
    },
    float(raw) {
      if (raw === null || raw === undefined) return null;
      const t = String(raw).trim();
      if (!t || PY_FLOAT_HEX_RE.test(t)) return null;
      if (PY_FLOAT_INF_RE.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
      const n = Number(t.replace(/_/g, ""));
      return Number.isNaN(n) ? null : n;
    },
    intStr(raw) {
      if (raw === null || raw === undefined) return null;
      const t = String(raw).trim();
      return PY_INT_RE.test(t) ? Number.parseInt(t, 10) : null;
    },
    // Formatação "{x:g}" do Python.
    g(x) {
      if (Object.is(x, -0)) return "-0";
      if (x === 0) return "0";
      if (!Number.isFinite(x)) return x > 0 ? "inf" : x < 0 ? "-inf" : "nan";
      const [mant, expRaw] = x.toExponential(5).split("e");
      const exp = Number(expRaw);
      if (exp < -4 || exp >= 6) {
        const m = mant.includes(".") ? mant.replace(/0+$/, "").replace(/\.$/, "") : mant;
        return `${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
      }
      const fixed = x.toFixed(Math.max(0, 5 - exp));
      return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
    },
    splitlines(text) {
      const parts = String(text).split(PY_SPLITLINES_RE);
      if (parts.length && parts[parts.length - 1] === "") parts.pop();
      return parts;
    },
    words(text) {
      return String(text).split(WS_SPLIT_RE).filter(Boolean);
    },
    isTrue(v) {
      return BOOL_TRUE_SET.has(v);
    },
  };

  const DIGIT = "\\p{Nd}";
  const WB_START = "(?<![\\p{L}\\p{N}_])";
  const WB_END = "(?![\\p{L}\\p{N}_])";

  // ---------------------------------------------------------------------------
  // XML com a mesma navegação do ElementTree usado no original
  // ---------------------------------------------------------------------------
  const NS = {
    a: "http://schemas.openxmlformats.org/drawingml/2006/main",
    p: "http://schemas.openxmlformats.org/presentationml/2006/main",
    r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
  };
  const XMLNS = "http://www.w3.org/2000/xmlns/";

  function parseXml(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    const root = doc.documentElement;
    if (!root || root.getElementsByTagNameNS("http://www.mozilla.org/newlayout/xml/parsererror.xml", "parsererror").length || root.localName === "parsererror") {
      throw new Error("XML inválido");
    }
    if (doc.getElementsByTagName("parsererror").length) throw new Error("XML inválido");
    return root;
  }

  const kids = (el) => Array.from(el.children);
  const localName = (el) => el.localName;

  const XML_PATH_CACHE = new Map();

  function compileXmlPath(path) {
    let compiled = XML_PATH_CACHE.get(path);
    if (compiled) return compiled;
    const descendant = path.startsWith(".//");
    const rest = descendant ? path.slice(3) : path;
    const tokens = rest.split("/");
    const steps = new Array(tokens.length);
    for (let i = 0; i < tokens.length; i += 1) {
      const colon = tokens[i].indexOf(":");
      const pre = tokens[i].slice(0, colon);
      const local = tokens[i].slice(colon + 1);
      steps[i] = { ns: NS[pre], local };
    }
    compiled = { descendant, steps };
    if (XML_PATH_CACHE.size >= MAX_XML_PATH_CACHE) XML_PATH_CACHE.delete(XML_PATH_CACHE.keys().next().value);
    XML_PATH_CACHE.set(path, compiled);
    return compiled;
  }

  function findall(el, path) {
    if (!el) return [];
    const { descendant, steps } = compileXmlPath(path);
    let current = [el];
    for (let index = 0; index < steps.length; index += 1) {
      const { ns, local } = steps[index];
      const next = [];
      for (let n = 0; n < current.length; n += 1) {
        const node = current[n];
        if (index === 0 && descendant) {
          const found = node.getElementsByTagNameNS(ns, local);
          for (let f = 0; f < found.length; f += 1) next.push(found[f]);
        } else {
          const children = node.children;
          for (let c = 0; c < children.length; c += 1) {
            const child = children[c];
            if (child.namespaceURI === ns && child.localName === local) next.push(child);
          }
        }
      }
      current = next;
      if (!current.length) break;
    }
    return current;
  }

  // Busca em curto-circuito: retorna o primeiro nó sem percorrer a subárvore toda.
  function findStep(node, steps, index, descendant) {
    const { ns, local } = steps[index];
    const isLast = index === steps.length - 1;
    if (index === 0 && descendant) {
      const found = node.getElementsByTagNameNS(ns, local);
      if (isLast) return found.length ? found[0] : null;
      for (let f = 0; f < found.length; f += 1) {
        const hit = findStep(found[f], steps, index + 1, false);
        if (hit) return hit;
      }
      return null;
    }
    const children = node.children;
    for (let c = 0; c < children.length; c += 1) {
      const child = children[c];
      if (child.namespaceURI !== ns || child.localName !== local) continue;
      if (isLast) return child;
      const hit = findStep(child, steps, index + 1, false);
      if (hit) return hit;
    }
    return null;
  }

  const find = (el, path) => {
    if (!el) return null;
    const { descendant, steps } = compileXmlPath(path);
    return findStep(el, steps, 0, descendant);
  };
  const attr = (el, name) => (el && el.hasAttribute(name) ? el.getAttribute(name) : null);
  const attrNs = (el, ns, name) => (el && el.hasAttributeNS(ns, name) ? el.getAttributeNS(ns, name) : null);
  const relId = (el) => attrNs(el, NS.r, "embed");
  // .text do ElementTree: texto antes do primeiro filho.
  function etText(el) {
    if (!el) return null;
    let out = "";
    for (const node of el.childNodes) {
      if (node.nodeType === 1) break;
      if (node.nodeType === 3 || node.nodeType === 4) out += node.nodeValue;
    }
    return out || null;
  }
  // dict(el.attrib) do ElementTree.
  function attribDict(el) {
    const out = {};
    for (const a of el.attributes) {
      if (a.namespaceURI === XMLNS || a.name === "xmlns" || a.name.startsWith("xmlns:")) continue;
      out[a.namespaceURI ? `{${a.namespaceURI}}${a.localName}` : a.name] = a.value;
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // _common.py
  // ---------------------------------------------------------------------------
  const collectionSlug = (value) => U.safeSlug(value, { fallback: "colecao", maxLen: 48 });

  function collectionResultStatus(songCount, errors) {
    if (songCount <= 0) return ["error", errors.length ? "import_failed" : "no_songs_imported"];
    if (errors.length) return ["warning", "imported_with_errors"];
    return ["ok", "imported"];
  }

  function emitProgress(cb, current, total, label) {
    if (!cb) return;
    try {
      cb(current, total, label);
    } catch {
      // ignora
    }
  }

  const SHARED_LOUVOR_MEDIA_DIR = "louvores/_media";
  const OPTIMIZE_MAX_DIM = 1920;
  const OPTIMIZE_MIN_BYTES = 32 * 1024;
  const OPTIMIZE_PNG_QUALITY = 0.88;
  const OPTIMIZE_JPG_QUALITY = 0.84;
  const OPTIMIZE_MIN_RATIO = 0.9;

  async function optimizeImageBytesForWeb(bytes, suffix) {
    if (typeof document === "undefined" || typeof Blob !== "function" || typeof Image !== "function") {
      return null;
    }
    if (!bytes || bytes.length < OPTIMIZE_MIN_BYTES) return null;
    const mime = suffix === ".png" ? "image/png" : "image/jpeg";
    const quality = suffix === ".png" ? OPTIMIZE_PNG_QUALITY : OPTIMIZE_JPG_QUALITY;
    let objUrl = "";
    const canvas = document.createElement("canvas");
    try {
      const inBlob = new Blob([bytes], { type: mime });
      objUrl = URL.createObjectURL(inBlob);
      const img = new Image();
      img.decoding = "sync";
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("img_decode_failed"));
        img.src = objUrl;
      });
      const sw = img.naturalWidth;
      const sh = img.naturalHeight;
      if (!sw || !sh) return null;
      const scale = Math.min(1, OPTIMIZE_MAX_DIM / Math.max(sw, sh));
      const tw = Math.max(1, Math.round(sw * scale));
      const th = Math.max(1, Math.round(sh * scale));
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, tw, th);
      img.src = "";
      const outBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
      if (!outBlob || !outBlob.size || outBlob.size >= bytes.length * OPTIMIZE_MIN_RATIO) return null;
      const outBytes = new Uint8Array(await outBlob.arrayBuffer());
      const isWebp =
        outBytes.length >= 12 &&
        outBytes[0] === 0x52 && outBytes[1] === 0x49 && outBytes[2] === 0x46 && outBytes[3] === 0x46 &&
        outBytes[8] === 0x57 && outBytes[9] === 0x45 && outBytes[10] === 0x42 && outBytes[11] === 0x50;
      return isWebp ? { bytes: outBytes, ext: ".webp" } : null;
    } catch {
      return null;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (objUrl) URL.revokeObjectURL(objUrl);
    }
  }

  class ImageStore {
    constructor(imagesDir, { preserveImages = false } = {}) {
      this.preserveImages = preserveImages;
      // Pool compartilhado em louvores/_media/ evita duplicar arquivos idênticos
      // ao reimportar ou atualizar coletâneas.
      const normalized = String(imagesDir || "").replace(/\\/g, "/").replace(/^\/+/, "");
      this.useSharedPool = normalized.startsWith("louvores/");
      this.imagesDir = this.useSharedPool ? SHARED_LOUVOR_MEDIA_DIR : imagesDir;
      this.hashMap = new Map();
      this.rawHashMap = new Map();
      this.ready = fs.mkdir(this.imagesDir).catch(() => {});
    }

    async addImage(data, ext) {
      await this.ready;
      const rawDigest = U.sha1(data);
      // Consulta o cache pelo hash original ANTES de converter para WebP:
      // evita recodificar a mesma imagem milhares de vezes em PPTXs grandes.
      if (this.rawHashMap.has(rawDigest)) return this.rawHashMap.get(rawDigest);
      let outBytes = data;
      let suffix = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
      if (suffix === ".jpg") suffix = ".jpeg";
      if (!this.preserveImages && this.useSharedPool && (suffix === ".png" || suffix === ".jpeg")) {
        const optimized = await optimizeImageBytesForWeb(data, suffix);
        if (optimized) {
          outBytes = optimized.bytes;
          suffix = optimized.ext;
        }
      }
      const digest = outBytes === data ? rawDigest : U.sha1(outBytes);
      let rel = this.hashMap.get(digest);
      if (!rel) {
        const fileName = `${digest}${suffix}`;
        const target = fs.join(this.imagesDir, fileName);
        if (!this.useSharedPool || !(await fs.exists(target))) {
          await fs.writeBytes(target, outBytes);
        }
        rel = this.useSharedPool ? `/${SHARED_LOUVOR_MEDIA_DIR}/${fileName}` : `images/${fileName}`;
        if (this.hashMap.size >= MAX_IMAGE_HASH_CACHE) this.hashMap.delete(this.hashMap.keys().next().value);
        this.hashMap.set(digest, rel);
      }
      if (this.rawHashMap.size >= MAX_IMAGE_HASH_CACHE) this.rawHashMap.delete(this.rawHashMap.keys().next().value);
      this.rawHashMap.set(rawDigest, rel);
      return rel;
    }
  }

  async function writeSong(song, songsDir, conflictPolicy) {
    const baseSlug = collectionSlug(String(song.title || "louvor"));
    const songId = String(song.id || "0000");
    let fileName = `${songId}_${baseSlug}.json`;
    if ((await fs.exists(fs.join(songsDir, fileName))) && conflictPolicy !== "replace") {
      fileName = `${songId}_${baseSlug}_${U.utcTimestamp()}.json`;
    }
    const payload = M.songStorage.compactSlideSong(song);
    const err = await fs.writeJson(fs.join(songsDir, fileName), payload, { compact: true });
    if (err) throw new Error(err);
    return fileName;
  }

  async function hashBytes(bytes) {
    if (window.crypto && window.crypto.subtle) {
      try {
        const digest = await window.crypto.subtle.digest("SHA-1", bytes);
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      } catch {
        // sem contexto seguro: cai no cálculo próprio
      }
    }
    return U.sha1(bytes);
  }

  // ---------------------------------------------------------------------------
  // Texto: marcadores, títulos, índices (louvores.py)
  // ---------------------------------------------------------------------------
  const normalizeText = (value) => U.normalizeTextUnicode(value || "").toUpperCase();

  const ALNUM_CHAR_RE = /[\p{L}\p{N}]/u;
  const REPEAT_SUFFIX_RE = new RegExp(`^${DIGIT}{1,2}[XХ]$`, "u");
  const REPEAT_PREFIX_RE = new RegExp(`^[XХ]${DIGIT}{1,2}$`, "u");
  const NAV_BOX_RE = /^(?:INDICE|FIM|VOLTAR(?:\s+AO\s+INDICE)?)$/u;
  const END_LINE_RE = /^(?:VOLTAR\s+AO\s+)?INDICE$/u;
  const INDICE_WORD_RE = new RegExp(`${WB_START}INDICE${WB_END}`, "u");
  const AV_TOKEN_RE = new RegExp(`${WB_START}${DIGIT}{1,3}AV${WB_END}`, "u");
  const ASCII_LETTER_RE = /[A-Z]/g;
  const REPEAT_WORDS = new Set(["BIS", "БІС", "БИС", "ПОВТОР", "ПОВТ", "REPEAT", "REPETIR", "REPETE"]);

  function isNavBoxText(text) {
    if (!text) return false;
    const normalized = normalizeText(text).trim();
    if (!normalized) return false;
    return NAV_BOX_RE.test(normalized);
  }

  function detectRepeatMarker(text) {
    if (!text) return null;
    const raw = text.trim().toUpperCase().replace(/×/g, "X");
    if (!raw) return null;
    let cleaned = "";
    for (const ch of raw) if (ALNUM_CHAR_RE.test(ch)) cleaned += ch;
    if (!cleaned) return null;
    if (REPEAT_WORDS.has(cleaned)) return cleaned === "BIS" || cleaned === "БІС" || cleaned === "БИС" ? "BIS" : cleaned;
    const chars = Array.from(cleaned);
    if (chars.length <= 4) {
      if (REPEAT_SUFFIX_RE.test(cleaned)) return `${chars.slice(0, -1).join("")}X`;
      if (REPEAT_PREFIX_RE.test(cleaned)) return `${chars.slice(1).join("")}X`;
    }
    return null;
  }

  const NUM_TOKEN = new RegExp(`${WB_START}${DIGIT}{1,4}${WB_END}`, "gu");

  function isIndexSlide(text) {
    if (!text) return false;
    const normalized = normalizeText(text);
    const numbers = normalized.match(NUM_TOKEN) || [];
    const letters = normalized.match(ASCII_LETTER_RE) || [];
    if (numbers.length >= 20 && letters.length < 20) return true;
    if (normalized.includes("AVULSOS") && numbers.length >= 10) return true;
    if (normalized.includes("AVULSOS") && AV_TOKEN_RE.test(normalized)) return true;
    return false;
  }

  function isCoverSlide(text) {
    if (!text) return false;
    const normalized = normalizeText(text);
    return normalized.includes("EDICAO") && normalized.includes("LOUVORES");
  }

  function isEndSlide(text) {
    if (!text) return false;
    const normalized = normalizeText(text).trim();
    if (!normalized) return false;
    for (const rawLine of py.splitlines(text)) {
      const normLine = normalizeText(rawLine).trim();
      if (normLine && END_LINE_RE.test(normLine)) return true;
    }
    return py.words(normalized).length <= 4 && INDICE_WORD_RE.test(normalized);
  }

  function slideHasEndMarker(slide) {
    if (isEndSlide(String(slide.plainText || ""))) return true;
    for (const obj of slide.objects || []) {
      if (!U.isPlainObject(obj) || obj.role !== "nav") continue;
      if (isEndSlide(String((obj.text || {}).text || ""))) return true;
    }
    return false;
  }

  function isBumperSlide(text) {
    if (!text) return false;
    const normalized = normalizeText(text).trim();
    if (!normalized) return false;
    const words = py.words(normalized);
    if (words.length <= 10 && normalized.includes("MARANATA") && normalized.includes("SENHOR JESUS VEM")) return true;
    if (
      words.length <= 16 &&
      (normalized.includes("TEMPO DE RESTAURACAO") ||
        (normalized.includes("SEJAM BEM VINDOS") && normalized.includes("EVANGELIZACAO")))
    ) {
      return true;
    }
    return false;
  }

  function slideIsPostEndFragment(slide) {
    for (const obj of slide.objects || []) {
      if (!U.isPlainObject(obj)) continue;
      if (obj.role === "nav") {
        const navNorm = normalizeText(String((obj.text || {}).text || "")).trim();
        if (navNorm === "FIM") return true;
      }
    }
    return normalizeText(String(slide.plainText || "")).includes("REPETE O LOUVOR");
  }

  const TITLE_PATTERNS = [
    new RegExp(`^\\s*(${DIGIT}{1,4})\\s*[\\-–]\\s*([^\\n\\r]+)`, "u"),
    new RegExp(`^\\s*(${DIGIT}{1,4}[A-Z]{1,3})\\s*[\\-–]\\s*([^\\n\\r]+)`, "iu"),
  ];
  const TITLE_CONT_STOP = new RegExp(`^\\s*${DIGIT}{1,4}[A-Z]{0,3}\\s*[\\-–]\\s*`, "iu");

  function detectSongTitle(text, { multilineBox = false } = {}) {
    if (!text) return [null, null];
    const lines = py.splitlines(text);
    for (const pattern of TITLE_PATTERNS) {
      for (let idx = 0; idx < lines.length; idx += 1) {
        const match = pattern.exec(lines[idx]);
        if (!match) continue;
        const code = match[1].trim();
        const titlePart = match[2].trim();
        if (multilineBox) {
          const parts = [titlePart];
          for (const cont of lines.slice(idx + 1)) {
            const stripped = cont.trim();
            if (!stripped) continue;
            if (TITLE_CONT_STOP.test(stripped)) break;
            if (isNavBoxText(stripped) || detectRepeatMarker(stripped)) break;
            parts.push(stripped);
          }
          return [code, parts.join(" ").replace(/\s+/g, " ").trim()];
        }
        return [code, titlePart];
      }
    }
    return [null, null];
  }

  function extractSlideSongTitle(slide, slideCy = 6858000) {
    const effectiveCy = slideCy && slideCy > 0 ? slideCy : 6858000;
    for (const obj of slide.objects || []) {
      if (!U.isPlainObject(obj) || obj.type !== "text") continue;
      if (obj.role === "nav" || obj.role === "repeat") continue;
      const y = py.int(Number(((obj.bounds || {}).y) || 0));
      const objText = String((obj.text || {}).text || "");
      const isTopBox = y < effectiveCy * 0.22;
      const isTaggedTitle = String((obj.meta || {}).textRole || "").toLowerCase() === "title";
      const [code, title] = detectSongTitle(objText, { multilineBox: Boolean(isTopBox || isTaggedTitle) });
      if (title) return [code, title];
    }
    return detectSongTitle(String(slide.plainText || ""));
  }

  function isDifferentSong(slideCode, slideTitle, { songCode, songTitle }) {
    if (slideCode && songCode && slideCode.trim().toUpperCase() !== String(songCode).trim().toUpperCase()) return true;
    if (slideTitle && songTitle) {
      const a = normalizeText(slideTitle).trim();
      const b = normalizeText(songTitle).trim();
      if (a && b && a !== b && !b.includes(a) && !a.includes(b)) return true;
    }
    return false;
  }

  function fallbackTitle(text) {
    if (!text) return null;
    for (const line of py.splitlines(text)) {
      const clean = line.trim();
      if (clean) return clean;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Cores, estilos e geometria (DrawingML)
  // ---------------------------------------------------------------------------
  const PRESET_COLORS = {
    white: "FFFFFF", black: "000000", red: "FF0000", green: "00FF00", blue: "0000FF", yellow: "FFFF00",
    cyan: "00FFFF", magenta: "FF00FF", gray: "808080", grey: "808080", ltgray: "D3D3D3", dkgray: "A9A9A9",
  };
  const EMU_PER_PT = 12700;
  const WIPE_FILTER_DIRECTIONS = [
    ["wipe(up)", "slide-up"],
    ["wipe(down)", "slide-down"],
    ["wipe(left)", "slide-left"],
    ["wipe(right)", "slide-right"],
  ];

  function parsePctInt(raw, pctScale = 1000) {
    if (raw === null || raw === undefined) return null;
    let cleaned = String(raw).trim();
    if (!cleaned) return null;
    const isPct = cleaned.endsWith("%");
    if (isPct) cleaned = cleaned.slice(0, -1).trim();
    const value = py.float(cleaned);
    if (value === null || !Number.isFinite(value)) return null;
    if (isPct) return py.int(py.round(value * pctScale));
    return py.int(value);
  }

  const safeInt = (raw, fallback = 0, pctScale = 1000) => {
    const parsed = parsePctInt(raw, pctScale);
    return parsed !== null ? parsed : fallback;
  };

  async function readRels(zip, relsPath) {
    if (!zip.has(relsPath)) return {};
    const root = parseXml(await zip.text(relsPath));
    const rels = {};
    for (const rel of kids(root)) {
      rels[attr(rel, "Id") || ""] = {
        type: attr(rel, "Type") || "",
        target: attr(rel, "Target") || "",
        external: (attr(rel, "TargetMode") || "").toLowerCase() === "external",
      };
    }
    return rels;
  }

  function normpath(path) {
    const out = [];
    for (const part of path.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (out.length && out[out.length - 1] !== "..") out.pop();
        else out.push("..");
      } else out.push(part);
    }
    return (path.startsWith("/") ? "/" : "") + out.join("/");
  }

  function resolvePart(basePart, target) {
    const baseDir = basePart.includes("/") ? basePart.slice(0, basePart.lastIndexOf("/")) : "";
    const joined = target.startsWith("/") ? target : baseDir ? `${baseDir}/${target}` : target;
    let resolved = normpath(joined).replace(/^\/+/, "");
    if (!resolved.startsWith("ppt/")) resolved = `ppt/${resolved}`;
    return resolved;
  }

  async function getSlideOrder(zip, { strict = false } = {}) {
    const pres = parseXml(await zip.text("ppt/presentation.xml"));
    const ids = findall(pres, ".//p:sldId");
    const rels = await readRels(zip, "ppt/_rels/presentation.xml.rels");
    const order = [];
    for (const sld of ids) {
      const target = (rels[attrNs(sld, NS.r, "id")] || {}).target;
      const part = target && resolvePart("ppt/presentation.xml", target);
      if (strict && (!part || !zip.has(part))) throw new Error(`Slide ${order.length + 1} ausente ou sem referência no PowerPoint.`);
      if (part) order.push(part);
    }
    return order;
  }

  async function getSlideSize(zip) {
    const pres = parseXml(await zip.text("ppt/presentation.xml"));
    const size = find(pres, "p:sldSz");
    if (!size) return { cx: 0, cy: 0 };
    return { cx: safeInt(attr(size, "cx"), 0), cy: safeInt(attr(size, "cy"), 0) };
  }

  async function loadThemeColors(zip) {
    const themes = zip.names().filter((n) => n.startsWith("ppt/theme/theme") && n.endsWith(".xml"));
    if (!themes.length) return {};
    const root = parseXml(await zip.text(themes[0]));
    const colors = {};
    const fontScheme = find(root, ".//a:fontScheme");
    if (fontScheme) {
      for (const [roleTag, key] of [["majorFont", "_font_major"], ["minorFont", "_font_minor"]]) {
        const latin = find(fontScheme, `a:${roleTag}/a:latin`);
        const face = latin ? (attr(latin, "typeface") || "").trim() : "";
        if (face && !face.startsWith("+")) colors[key] = face;
      }
    }
    const scheme = find(root, ".//a:clrScheme");
    if (!scheme) return colors;
    for (const child of kids(scheme)) {
      const key = localName(child);
      const srgb = find(child, ".//a:srgbClr");
      if (srgb) {
        colors[key] = (attr(srgb, "val") || "").toUpperCase();
        continue;
      }
      const sysclr = find(child, ".//a:sysClr");
      if (sysclr) colors[key] = (attr(sysclr, "lastClr") || "").toUpperCase();
    }
    for (const [alias, target] of [["bg1", "lt1"], ["tx1", "dk1"], ["bg2", "lt2"], ["tx2", "dk2"]]) {
      if (!(alias in colors) && target in colors) colors[alias] = colors[target];
    }
    return colors;
  }

  function applyClrMap(base, node) {
    if (!node) return base;
    let clrMap = find(node, "p:clrMap");
    if (!clrMap) {
      const ovr = find(node, "p:clrMapOvr");
      if (ovr) clrMap = find(ovr, "a:overrideClrMapping");
    }
    if (!clrMap) return base;
    const updated = { ...base };
    for (const [key, target] of Object.entries(attribDict(clrMap))) {
      if (target in base) updated[key] = base[target];
    }
    return updated;
  }

  const clamp255 = (v) => Math.max(0, Math.min(255, v));
  function applyLum(value, lumMod, lumOff) {
    let base = value;
    if (lumMod !== null) base = py.int(base * (lumMod / 100000));
    if (lumOff !== null) base = py.int(base + 255 * (lumOff / 100000));
    return clamp255(base);
  }
  function applyTintShade(value, tint, shade) {
    let base = value;
    if (tint !== null) base = py.int(255 - (255 - base) * (tint / 100000));
    if (shade !== null) base = py.int(base * (shade / 100000));
    return clamp255(base);
  }

  const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, "0");

  function parseColor(elem, themeColors) {
    if (!elem) return null;
    const tag = localName(elem);
    let colorNode = tag === "srgbClr" ? elem : find(elem, ".//a:srgbClr");
    let scheme = null;
    let baseHex;
    if (colorNode) {
      baseHex = attr(colorNode, "val") || "";
    } else {
      const schemeNode = tag === "schemeClr" ? elem : find(elem, ".//a:schemeClr");
      if (schemeNode) {
        scheme = attr(schemeNode, "val");
        baseHex = themeColors[scheme || ""] || "";
        colorNode = schemeNode;
      } else {
        const prstNode = tag === "prstClr" ? elem : find(elem, ".//a:prstClr");
        if (prstNode) {
          baseHex = PRESET_COLORS[(attr(prstNode, "val") || "").toLowerCase()] || "";
          colorNode = prstNode;
        } else {
          const sysNode = tag === "sysClr" ? elem : find(elem, ".//a:sysClr");
          if (!sysNode) return null;
          baseHex = attr(sysNode, "lastClr") || "";
          colorNode = sysNode;
        }
      }
    }
    baseHex = (baseHex || "").trim().replace(/^#+/, "").toUpperCase();
    if (baseHex.length < 6 || !HEX6_8_RE.test(baseHex)) return null;
    let r = Number.parseInt(baseHex.slice(0, 2), 16);
    let g = Number.parseInt(baseHex.slice(2, 4), 16);
    let b = Number.parseInt(baseHex.slice(4, 6), 16);
    const val = (name) => {
      const node = find(colorNode, `.//a:${name}`);
      return node ? parsePctInt(attr(node, "val")) : null;
    };
    const mod = val("lumMod");
    const off = val("lumOff");
    const tint = val("tint");
    const shade = val("shade");
    r = applyTintShade(applyLum(r, mod, off), tint, shade);
    g = applyTintShade(applyLum(g, mod, off), tint, shade);
    b = applyTintShade(applyLum(b, mod, off), tint, shade);
    let alpha = 1.0;
    const alphaNode = find(colorNode, ".//a:alpha");
    if (alphaNode) {
      const parsed = parsePctInt(String(attr(alphaNode, "val") || "100000").trim());
      if (parsed !== null) alpha = Math.max(0, Math.min(1, parsed / 100000));
    }
    return { type: "solid", color: `#${hex2(r)}${hex2(g)}${hex2(b)}`, alpha, scheme };
  }

  function extractLine(spPr, themeColors) {
    if (!spPr) return null;
    const line = find(spPr, "a:ln");
    if (!line || find(line, "a:noFill")) return null;
    const fill = parseColor(line, themeColors);
    const width = safeInt(attr(line, "w"), fill ? 12700 : 0);
    if (!fill && !width) return null;
    return { width, fill };
  }

  function extractOuterShadow(owner, themeColors) {
    const shadow = owner ? find(owner, "a:effectLst/a:outerShdw") : null;
    if (!shadow) return null;
    const fill = parseColor(shadow, themeColors);
    if (!fill) return null;
    const distance = safeInt(attr(shadow, "dist"), 0);
    const angle = ((safeInt(attr(shadow, "dir"), 0) / 60000) * Math.PI) / 180;
    return {
      x: py.round(distance * Math.cos(angle)),
      y: py.round(distance * Math.sin(angle)),
      blur: safeInt(attr(shadow, "blurRad"), 0),
      fill,
    };
  }

  function parseRunStyle(rpr, themeColors) {
    if (!rpr) return {};
    const style = {};
    const size = attr(rpr, "sz");
    if (size) {
      const f = py.float(size);
      if (f !== null) style.sizePt = f / 100;
    }
    const bold = attr(rpr, "b");
    if (BOOL_TRUE_SET.has(bold)) style.bold = true;
    else if (BOOL_FALSE_SET.has(bold)) style.bold = false;
    const italic = attr(rpr, "i");
    if (BOOL_TRUE_SET.has(italic)) style.italic = true;
    else if (BOOL_FALSE_SET.has(italic)) style.italic = false;
    const underline = attr(rpr, "u");
    if (underline) style.underline = underline === "none" ? null : underline;
    const spacing = attr(rpr, "spc");
    if (spacing) {
      const v = py.intStr(spacing);
      if (v !== null) style.spacing = v;
    }
    const kern = attr(rpr, "kern");
    if (kern) {
      const v = py.intStr(kern);
      if (v !== null) style.kern = v;
    }
    const font = find(rpr, "a:latin");
    if (font && attr(font, "typeface")) {
      let typeface = (attr(font, "typeface") || "").trim();
      if (FONT_MAJOR_SET.has(typeface)) typeface = themeColors._font_major || "Calibri Light";
      else if (FONT_MINOR_SET.has(typeface)) typeface = themeColors._font_minor || "Calibri";
      style.font = typeface;
    }
    const fillNode = find(rpr, "a:solidFill") || find(rpr, "a:schemeClr") || find(rpr, "a:srgbClr");
    const fill = parseColor(fillNode, themeColors);
    if (fill) style.color = fill;
    if (find(rpr, "a:ln")) style.outline = extractLine(rpr, themeColors);
    if (find(rpr, "a:effectLst")) style.shadow = extractOuterShadow(rpr, themeColors);
    return style;
  }

  function parseLstStyle(lstStyle, themeColors) {
    const defaults = new Map();
    if (!lstStyle) return defaults;
    for (const child of kids(lstStyle)) {
      const tag = localName(child);
      if (tag.startsWith("lvl") && tag.endsWith("pPr")) {
        const level = py.intStr(tag[3]);
        if (level === null) continue;
        const entry = {};
        if (attr(child, "algn")) entry._align = attr(child, "algn");
        const defRpr = find(child, "a:defRPr");
        if (defRpr) Object.assign(entry, parseRunStyle(defRpr, themeColors));
        if (Object.keys(entry).length) defaults.set(level, entry);
      }
    }
    return defaults;
  }

  function mergeLevelStyles(...layers) {
    const merged = new Map();
    for (const layer of layers) {
      if (!layer || !layer.size) continue;
      for (const [level, style] of layer) {
        if (!merged.has(level)) merged.set(level, {});
        Object.assign(merged.get(level), style);
      }
    }
    return merged;
  }

  function parseSpacing(node) {
    if (!node) return null;
    const pct = find(node, "a:spcPct");
    if (pct) {
      const parsed = parsePctInt(attr(pct, "val"));
      if (parsed !== null) return { type: "pct", value: parsed };
    }
    const pts = find(node, "a:spcPts");
    if (pts) {
      const raw = attr(pts, "val");
      if (raw !== null) {
        const parsed = parsePctInt(raw, 1);
        if (parsed !== null) return { type: "pt", value: parsed };
      }
    }
    return null;
  }

  function setDefaults(target, source) {
    for (const [key, value] of Object.entries(source)) if (!(key in target)) target[key] = value;
  }

  function extractText(txBody, themeColors, inheritedLevels = null, shapeFontColor = null) {
    const paragraphs = [];
    const lines = [];
    const local = parseLstStyle(find(txBody, "a:lstStyle"), themeColors);
    const listDefaults = mergeLevelStyles(inheritedLevels, local);
    for (const p of findall(txBody, "a:p")) {
      const ppr = find(p, "a:pPr");
      const level = ppr ? safeInt(attr(ppr, "lvl"), 0) + 1 : 1;
      const levelDefault = { ...(listDefaults.get(level) || {}) };
      const inheritedAlign = "_align" in levelDefault ? levelDefault._align : null;
      delete levelDefault._align;
      const align = (ppr ? attr(ppr, "algn") : null) || inheritedAlign || "l";

      const paragraphStyle = {};
      if (shapeFontColor) paragraphStyle.color = shapeFontColor;
      Object.assign(paragraphStyle, levelDefault);
      if (ppr) {
        const defRpr = find(ppr, "a:defRPr");
        if (defRpr) Object.assign(paragraphStyle, parseRunStyle(defRpr, themeColors));
      }
      const hasRuns = Boolean(find(p, "a:r") || find(p, "a:fld"));
      if (!hasRuns) {
        const endRpr = find(p, "a:endParaRPr");
        if (endRpr) Object.assign(paragraphStyle, parseRunStyle(endRpr, themeColors));
      }
      if (!("sizePt" in paragraphStyle)) paragraphStyle.sizePt = 18.0;

      const lineSpacing = ppr ? parseSpacing(find(ppr, "a:lnSpc")) : null;
      const spaceBefore = ppr ? parseSpacing(find(ppr, "a:spcBef")) : null;
      const spaceAfter = ppr ? parseSpacing(find(ppr, "a:spcAft")) : null;
      const runs = [];
      const lineParts = [];
      for (const child of kids(p)) {
        const tag = localName(child);
        if (tag === "r" || tag === "fld") {
          const textNode = find(child, "a:t");
          const text = (textNode && etText(textNode)) || "";
          if (text) lineParts.push(text);
          const runStyle = parseRunStyle(find(child, "a:rPr"), themeColors);
          if (Object.keys(paragraphStyle).length) setDefaults(runStyle, paragraphStyle);
          if (runStyle.underline === null || runStyle.underline === undefined) delete runStyle.underline;
          runs.push({ text, style: runStyle });
        } else if (tag === "br") {
          lineParts.push("\n");
          runs.push({ text: "\n", type: "break" });
        }
      }
      const line = lineParts.join("").replace(/^\n+|\n+$/g, "");
      if (paragraphStyle.underline === null || paragraphStyle.underline === undefined) delete paragraphStyle.underline;
      const paragraph = { text: line, align, runs };
      if (Object.keys(paragraphStyle).length) paragraph.style = paragraphStyle;
      if (lineSpacing) paragraph.lineSpacing = lineSpacing;
      if (spaceBefore) paragraph.spaceBefore = spaceBefore;
      if (spaceAfter) paragraph.spaceAfter = spaceAfter;
      paragraphs.push(paragraph);
      if (line) lines.push(line);
    }
    return { text: lines.join("\n"), paragraphs };
  }

  function extractTextBox(txBody) {
    if (!txBody) return null;
    const bodyPr = find(txBody, "a:bodyPr");
    if (!bodyPr) return null;
    const readInt = (name, fallback) => {
      const raw = attr(bodyPr, name);
      if (raw === null) return fallback;
      const f = py.float(raw);
      return f === null || !Number.isFinite(f) ? fallback : py.int(f);
    };
    let autoFit = null;
    let fontScale = null;
    let lnSpcReduction = null;
    const normFit = find(bodyPr, "a:normAutofit");
    if (find(bodyPr, "a:spAutoFit")) autoFit = "shape";
    else if (normFit) {
      autoFit = "normal";
      if (attr(normFit, "fontScale")) {
        const v = parsePctInt(attr(normFit, "fontScale"));
        if (v !== null) fontScale = v / 100000;
      }
      if (attr(normFit, "lnSpcReduction")) {
        const v = parsePctInt(attr(normFit, "lnSpcReduction"));
        if (v !== null) lnSpcReduction = v / 100000;
      }
    } else if (find(bodyPr, "a:noAutofit")) autoFit = "none";
    const payload = {
      lIns: readInt("lIns", 91440),
      tIns: readInt("tIns", 45720),
      rIns: readInt("rIns", 91440),
      bIns: readInt("bIns", 45720),
      anchor: attr(bodyPr, "anchor"),
      wrap: attr(bodyPr, "wrap"),
      autoFit,
    };
    if (fontScale !== null) payload.fontScale = fontScale;
    if (lnSpcReduction !== null) payload.lnSpcReduction = lnSpcReduction;
    return payload;
  }

  function extractXfrm(xfrm) {
    if (!xfrm) return { x: 0, y: 0, cx: 0, cy: 0, rot: 0, flipH: false, flipV: false };
    const off = find(xfrm, "a:off");
    const ext = find(xfrm, "a:ext");
    return {
      x: off ? safeInt(attr(off, "x"), 0) : 0,
      y: off ? safeInt(attr(off, "y"), 0) : 0,
      cx: ext ? safeInt(attr(ext, "cx"), 0) : 0,
      cy: ext ? safeInt(attr(ext, "cy"), 0) : 0,
      rot: safeInt(attr(xfrm, "rot"), 0) / 60000,
      flipH: py.isTrue(attr(xfrm, "flipH")),
      flipV: py.isTrue(attr(xfrm, "flipV")),
    };
  }

  function extractGroupXfrm(group) {
    const xfrm = find(group, "p:grpSpPr/a:xfrm");
    if (!xfrm) {
      return { x: 0, y: 0, cx: 0, cy: 0, chx: 0, chy: 0, chcx: 0, chcy: 0, rot: 0, flipH: false, flipV: false };
    }
    const off = find(xfrm, "a:off");
    const ext = find(xfrm, "a:ext");
    const chOff = find(xfrm, "a:chOff");
    const chExt = find(xfrm, "a:chExt");
    return {
      x: off ? safeInt(attr(off, "x"), 0) : 0,
      y: off ? safeInt(attr(off, "y"), 0) : 0,
      cx: ext ? safeInt(attr(ext, "cx"), 0) : 0,
      cy: ext ? safeInt(attr(ext, "cy"), 0) : 0,
      chx: chOff ? safeInt(attr(chOff, "x"), 0) : 0,
      chy: chOff ? safeInt(attr(chOff, "y"), 0) : 0,
      chcx: chExt ? safeInt(attr(chExt, "cx"), 0) : 0,
      chcy: chExt ? safeInt(attr(chExt, "cy"), 0) : 0,
      rot: safeInt(attr(xfrm, "rot"), 0) / 60000,
      flipH: py.isTrue(attr(xfrm, "flipH")),
      flipV: py.isTrue(attr(xfrm, "flipV")),
    };
  }

  function applyGroupTransform(bounds, group) {
    if (!group) return bounds;
    const scaleX = group.chcx ? group.cx / group.chcx : 1;
    const scaleY = group.chcy ? group.cy / group.chcy : 1;
    let x = group.x + (bounds.x - group.chx) * scaleX;
    let y = group.y + (bounds.y - group.chy) * scaleY;
    const cx = bounds.cx * scaleX;
    const cy = bounds.cy * scaleY;
    const updated = { ...bounds };
    const flipH = Boolean(group.flipH);
    const flipV = Boolean(group.flipV);
    const rotation = group.rot || 0;
    if (flipH || flipV || rotation) {
      const centerX = group.x + group.cx / 2;
      const centerY = group.y + group.cy / 2;
      const dx = (x + cx / 2 - centerX) * (flipH ? -1 : 1);
      const dy = (y + cy / 2 - centerY) * (flipV ? -1 : 1);
      const angle = (rotation * Math.PI) / 180;
      x = py.round(centerX + dx * Math.cos(angle) - dy * Math.sin(angle) - cx / 2);
      y = py.round(centerY + dx * Math.sin(angle) + dy * Math.cos(angle) - cy / 2);
      updated.rot = rotation + (bounds.rot || 0) * (flipH !== flipV ? -1 : 1);
      updated.flipH = flipH !== Boolean(bounds.flipH);
      updated.flipV = flipV !== Boolean(bounds.flipV);
    }
    Object.assign(updated, { x: py.int(x), y: py.int(y), cx: py.int(cx), cy: py.int(cy) });
    return updated;
  }

  function composeGroupTransform(child, parent) {
    if (!parent) return child;
    const transformed = applyGroupTransform(child, parent);
    transformed.chx = child.chx ?? 0;
    transformed.chy = child.chy ?? 0;
    transformed.chcx = child.chcx ?? 0;
    transformed.chcy = child.chcy ?? 0;
    return transformed;
  }

  function extractGradient(gradient, themeColors) {
    const stops = [];
    for (const stop of findall(gradient, "a:gsLst/a:gs")) {
      const fill = parseColor(stop, themeColors);
      const position = parsePctInt(attr(stop, "pos"));
      if (fill && position !== null) stops.push({ ...fill, position: position / 1000 });
    }
    if (!stops.length) return null;
    stops.sort((a, b) => a.position - b.position);
    const linear = find(gradient, "a:lin");
    if (!linear || stops.length === 1) {
      const { position, ...rest } = stops[0];
      return rest;
    }
    return { type: "gradient", angle: 90 + safeInt(attr(linear, "ang"), 0) / 60000, stops };
  }

  function extractFill(spPr, themeColors) {
    if (!spPr) return null;
    const solid = find(spPr, "a:solidFill");
    if (solid) return parseColor(solid, themeColors);
    const grad = find(spPr, "a:gradFill");
    return grad ? extractGradient(grad, themeColors) : null;
  }

  function extractPictureEffects(blip, spPr) {
    const effects = {};
    const lum = find(blip, "a:lum");
    if (lum) {
      effects.brightness = (parsePctInt(attr(lum, "bright")) || 0) / 100000;
      effects.contrast = (parsePctInt(attr(lum, "contrast")) || 0) / 100000;
    }
    const softEdge = spPr ? find(spPr, "a:effectLst/a:softEdge") : null;
    if (softEdge) effects.softEdge = safeInt(attr(softEdge, "rad"), 0);
    const alpha = find(blip, "a:alphaModFix");
    if (alpha) {
      const scale = parsePctInt(attr(alpha, "amt"));
      if (scale !== null) effects.opacity = Math.max(0, Math.min(1, scale / 100000));
    }
    return effects;
  }

  // Troca de cor (a:clrChange): pixels com exatamente a cor de origem passam
  // para a cor de destino, como o original fazia com o Pillow.
  async function applyColorChange(data, before, after) {
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
    const bitmap = await createImageBitmap(new Blob([data]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close?.();
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = image.data;
    const hex = (c) => [1, 3, 5].map((i) => Number.parseInt(c.color.slice(i, i + 2), 16));
    const [fr, fg, fb] = hex(before);
    const [tr, tg, tb] = hex(after);
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] === fr && px[i + 1] === fg && px[i + 2] === fb) {
        px[i] = tr;
        px[i + 1] = tg;
        px[i + 2] = tb;
        px[i + 3] = py.round(px[i + 3] * after.alpha);
      }
    }
    ctx.putImageData(image, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function storePicture(ctx, part, blip, themeColors) {
    let data = await ctx.zip.read(part);
    let ext = fs.extname(part) || ".bin";
    // EMF/WMF: o original convertia para PNG só no Windows (.NET). O navegador
    // não desenha metarquivos; ficam como estão (mesmo comportamento fora do Windows).
    const change = find(blip, "a:clrChange");
    if (change) {
      const before = parseColor(find(change, "a:clrFrom"), themeColors);
      const afterColor = parseColor(find(change, "a:clrTo"), themeColors);
      if (before && afterColor && ![".gif", ".emf", ".wmf"].includes(ext)) {
        try {
          const converted = await applyColorChange(data, before, afterColor);
          if (converted) {
            data = converted;
            ext = ".png";
          }
        } catch {
          // imagem que o navegador não abre: mantém a original
        }
      }
    }
    return ctx.imageStore.addImage(data, ext);
  }

  function extractPictureCrop(blipFill) {
    const src = blipFill ? find(blipFill, "a:srcRect") : null;
    if (!src) return null;
    const out = {};
    for (const name of ["l", "t", "r", "b"]) out[name] = parsePctInt(attr(src, name)) || 0;
    return out;
  }

  const isHiddenNv = (nv) => Boolean(nv) && py.isTrue(attr(nv, "hidden"));

  async function extractPic(pic, rels, slidePart, ctx, themeColors, group, z) {
    const nv = find(pic, "p:nvPicPr/p:cNvPr");
    if (isHiddenNv(nv)) return null;
    const spPr = find(pic, "p:spPr");
    const blipFill = find(pic, "p:blipFill");
    const blip = blipFill ? find(blipFill, "a:blip") : null;
    if (!blip) return null;
    const id = relId(blip);
    const target = id ? (rels[id] || {}).target : null;
    if (!target) throw new Error("Imagem do slide sem referência.");
    const part = resolvePart(slidePart, target);
    if (!ctx.zip.has(part)) throw new Error("Imagem do slide ausente.");
    const imageRef = await storePicture(ctx, part, blip, themeColors);
    const xfrm = applyGroupTransform(extractXfrm(spPr ? find(spPr, "a:xfrm") : null), group);
    const effects = extractPictureEffects(blip, spPr);
    const shadow = extractOuterShadow(spPr, themeColors);
    const out = {
      id: nv ? attr(nv, "id") : null,
      name: nv ? attr(nv, "name") : null,
      type: "image",
      image: imageRef,
      crop: extractPictureCrop(blipFill),
    };
    if (Object.keys(effects).length) out.imageEffects = effects;
    if (shadow) out.shadow = shadow;
    out.bounds = xfrm;
    out.z = z;
    return out;
  }

  function extractCustomGeometry(spPr, xfrm) {
    const base = { type: "custom", name: "custom" };
    const cust = find(spPr, "a:custGeom");
    if (!cust) return base;
    const pathLst = find(cust, "a:pathLst");
    if (!pathLst) return base;
    const fallbackW = Number((xfrm || {}).cx || 100000) || 100000.0;
    const fallbackH = Number((xfrm || {}).cy || 100000) || 100000.0;
    const parsed = [];
    const g = py.g;
    const pt = (node) => [py.float(node ? attr(node, "x") : null), py.float(node ? attr(node, "y") : null)];
    for (const pathEl of findall(pathLst, "a:path")) {
      const pw = py.float(attr(pathEl, "w")) || fallbackW;
      const ph = py.float(attr(pathEl, "h")) || fallbackH;
      if (pw <= 0 || ph <= 0) continue;
      const cmds = [];
      let curX = 0;
      let curY = 0;
      let invalid = false;
      for (const child of kids(pathEl)) {
        const tag = localName(child);
        if (tag === "moveTo" || tag === "lnTo") {
          const [x, y] = pt(find(child, "a:pt"));
          if (x === null || y === null) {
            invalid = true;
            break;
          }
          curX = x;
          curY = y;
          cmds.push(`${tag === "moveTo" ? "M" : "L"}${g(x)} ${g(y)}`);
        } else if (tag === "cubicBezTo" || tag === "quadBezTo") {
          const pts = findall(child, "a:pt");
          const expected = tag === "cubicBezTo" ? 3 : 2;
          if (pts.length !== expected) {
            invalid = true;
            break;
          }
          const coords = [];
          for (const node of pts) {
            const [x, y] = pt(node);
            if (x === null || y === null) {
              invalid = true;
              break;
            }
            coords.push([x, y]);
          }
          if (invalid) break;
          [curX, curY] = coords[coords.length - 1];
          cmds.push(`${tag === "cubicBezTo" ? "C" : "Q"}${coords.map(([x, y]) => `${g(x)} ${g(y)}`).join(" ")}`);
        } else if (tag === "arcTo") {
          const wr = py.float(attr(child, "wR"));
          const hr = py.float(attr(child, "hR"));
          const st = py.float(attr(child, "stAng"));
          const sw = py.float(attr(child, "swAng"));
          if (wr === null || hr === null || st === null || sw === null || wr <= 0 || hr <= 0) {
            invalid = true;
            break;
          }
          const stRad = ((st / 60000.0) * Math.PI) / 180;
          const swDeg = sw / 60000.0;
          const enRad = ((st / 60000.0 + swDeg) * Math.PI) / 180;
          const cx = curX - wr * Math.cos(stRad);
          const cy = curY - hr * Math.sin(stRad);
          const nx = cx + wr * Math.cos(enRad);
          const ny = cy + hr * Math.sin(enRad);
          const largeArc = Math.abs(swDeg) > 180.0 ? 1 : 0;
          const sweep = swDeg >= 0 ? 1 : 0;
          curX = nx;
          curY = ny;
          cmds.push(`A${g(wr)} ${g(hr)} 0 ${largeArc} ${sweep} ${g(nx)} ${g(ny)}`);
        } else if (tag === "close") {
          cmds.push("Z");
        }
      }
      if (cmds.length && !invalid) parsed.push([pw, ph, cmds]);
    }
    if (!parsed.length) return base;
    const [refW, refH] = parsed[0];
    const same = parsed.every(([pw, ph]) => pw === refW && ph === refH);
    const use = same ? parsed : parsed.slice(0, 1);
    return { ...base, viewBox: `0 0 ${g(refW)} ${g(refH)}`, path: use.map(([, , cmds]) => cmds.join(" ")).join(" ") };
  }

  async function extractShape(sp, rels, slidePart, ctx, themeColors, group, z, placeholders = null, masterTxStyles = null) {
    const isConnector = localName(sp) === "cxnSp";
    const nv = find(sp, isConnector ? "p:nvCxnSpPr/p:cNvPr" : "p:nvSpPr/p:cNvPr");
    if (isHiddenNv(nv)) return null;
    const spPr = find(sp, "p:spPr");
    const txBody = find(sp, "p:txBody");
    const ph = find(sp, "p:nvSpPr/p:nvPr/p:ph");
    const phType = ph ? attr(ph, "type") || "obj" : null;
    const phIdx = ph ? attr(ph, "idx") : null;
    let phInfo = null;
    if (placeholders && placeholders.size && ph) {
      if (phIdx !== null) phInfo = placeholders.get(`idx:${phIdx}`) || null;
      if (!phInfo && phType) phInfo = placeholders.get(`type:${phType}`) || null;
    }
    const xfrmNode = spPr ? find(spPr, "a:xfrm") : null;
    let xfrm;
    if (xfrmNode) xfrm = extractXfrm(xfrmNode);
    else if (phInfo && phInfo.xfrm) xfrm = { ...phInfo.xfrm };
    else xfrm = extractXfrm(null);
    xfrm = applyGroupTransform(xfrm, group);
    if (isConnector) {
      xfrm.cx = Math.max(1, xfrm.cx);
      xfrm.cy = Math.max(1, xfrm.cy);
    }
    const hasText = Boolean(txBody && findall(txBody, ".//a:t").some((t) => (etText(t) || "").trim()));

    if (spPr && !hasText) {
      const blipFill = find(spPr, "a:blipFill");
      const blip = blipFill ? find(blipFill, "a:blip") : null;
      if (blip) {
        const id = relId(blip);
        const target = id ? (rels[id] || {}).target : null;
        if (!target) throw new Error("Imagem da forma sem referência.");
        const part = resolvePart(slidePart, target);
        if (!ctx.zip.has(part)) throw new Error("Imagem da forma ausente.");
        const imageRef = await storePicture(ctx, part, blip, themeColors);
        const effects = extractPictureEffects(blip, spPr);
        const shadow = extractOuterShadow(spPr, themeColors);
        const out = {
          id: nv ? attr(nv, "id") : null,
          name: nv ? attr(nv, "name") : null,
          type: "image",
          image: imageRef,
          crop: extractPictureCrop(blipFill),
        };
        if (Object.keys(effects).length) out.imageEffects = effects;
        if (shadow) out.shadow = shadow;
        out.bounds = xfrm;
        out.z = z;
        return out;
      }
    }

    let fill = extractFill(spPr, themeColors);
    let line = extractLine(spPr, themeColors);
    const spStyle = find(sp, "p:style");
    let shapeFontColor = null;
    if (spStyle) {
      if (fill === null && (!spPr || !find(spPr, "a:noFill"))) {
        const fillRef = find(spStyle, "a:fillRef");
        if (fillRef && (attr(fillRef, "idx") ?? "0") !== "0") fill = parseColor(fillRef, themeColors);
      }
      if (line === null && (!spPr || !find(spPr, "a:ln/a:noFill"))) {
        const lnRef = find(spStyle, "a:lnRef");
        if (lnRef && (attr(lnRef, "idx") ?? "0") !== "0") {
          const lnColor = parseColor(lnRef, themeColors);
          if (lnColor) line = { width: 12700, fill: lnColor };
        }
      }
      const fontRef = find(spStyle, "a:fontRef");
      if (fontRef) shapeFontColor = parseColor(fontRef, themeColors);
    }

    const shape = {
      id: nv ? attr(nv, "id") : null,
      name: nv ? attr(nv, "name") : null,
      type: hasText ? "text" : "shape",
      bounds: xfrm,
      fill,
      line,
      z,
    };
    const shadow = extractOuterShadow(spPr, themeColors);
    if (shadow) shape.shadow = shadow;

    if (spPr) {
      const prst = find(spPr, "a:prstGeom");
      if (prst && attr(prst, "prst")) {
        const preset = attr(prst, "prst");
        shape.shape = { type: "prst", name: preset };
        if (PRESET_ADJ_SET.has(preset)) {
          const adjustments = {};
          for (const guide of findall(prst, "a:avLst/a:gd")) {
            const name = attr(guide, "name");
            const value = FMLA_VAL_RE.exec(attr(guide, "fmla") || "");
            if ((name === "adj1" || name === "adj2") && value) adjustments[name] = Number.parseInt(value[1], 10);
          }
          shape.shape.adjustments = adjustments;
        }
      } else if (find(spPr, "a:custGeom")) {
        shape.shape = extractCustomGeometry(spPr, xfrm);
      }
    }

    if (hasText && txBody) {
      const textBox = extractTextBox(txBody);
      if (textBox) shape.textBox = textBox;
      let key = "otherStyle";
      if (PH_TITLE_SET.has(phType)) key = "titleStyle";
      else if (PH_BODY_SET.has(phType)) key = "bodyStyle";
      const inherited = mergeLevelStyles(
        masterTxStyles ? masterTxStyles[key] : null,
        phInfo ? phInfo.levels : null,
      );
      const defaultInk = { type: "solid", color: `#${themeColors.tx1 || "000000"}`, alpha: 1 };
      const text = extractText(txBody, themeColors, inherited, shapeFontColor || defaultInk);
      shape.text = text;
      const rawText = text.text || "";
      if (isNavBoxText(rawText)) shape.role = "nav";
      else {
        const marker = detectRepeatMarker(rawText);
        if (marker) {
          shape.role = "repeat";
          shape.repeat = marker;
          shape.meta = { textRole: "marker" };
        }
      }
    }
    return shape;
  }

  function extractTableShape(frame, themeColors, group, z) {
    const tbl = find(frame, ".//a:tbl");
    if (!tbl) return null;
    const nv = find(frame, "p:nvGraphicFramePr/p:cNvPr");
    if (isHiddenNv(nv)) return null;
    const xfrm = applyGroupTransform(extractXfrm(find(frame, "p:xfrm")), group);
    const paragraphs = [];
    const lines = [];
    for (const tr of findall(tbl, "a:tr")) {
      const rowCells = [];
      const rowRuns = [];
      for (const tc of findall(tr, "a:tc")) {
        const txBody = find(tc, "a:txBody");
        if (!txBody) continue;
        const cell = extractText(txBody, themeColors);
        const txt = (cell.text || "").trim();
        if (txt) {
          if (rowRuns.length) rowRuns.push({ text: "  |  ", style: { sizePt: 18.0 } });
          for (const p of cell.paragraphs || []) rowRuns.push(...(p.runs || []));
          rowCells.push(txt.replace(/\n/g, " "));
        }
      }
      const rowLine = rowCells.join("  |  ").trim();
      if (rowLine) {
        lines.push(rowLine);
        paragraphs.push({ text: rowLine, align: "l", runs: rowRuns.length ? rowRuns : [{ text: rowLine, style: { sizePt: 18.0 } }] });
      }
    }
    if (!lines.length) return null;
    return {
      id: nv ? attr(nv, "id") : null,
      name: nv ? attr(nv, "name") : null,
      type: "text",
      bounds: xfrm,
      fill: null,
      line: null,
      z,
      text: { text: lines.join("\n"), paragraphs },
    };
  }

  const TREE_TAGS = new Set(["sp", "pic", "grpSp", "cxnSp", "graphicFrame"]);

  async function extractSpTree(tree, rels, slidePart, ctx, themeColors, opts = {}) {
    const {
      group = null,
      zStart = 0,
      placeholders = null,
      masterTxStyles = null,
      skipPlaceholders = false,
      groupIds = [],
    } = opts;
    const objects = [];
    let z = zStart;
    for (const child of kids(tree)) {
      const tag = localName(child);
      if (tag === "sp" || tag === "cxnSp") {
        if (skipPlaceholders && find(child, "p:nvSpPr/p:nvPr/p:ph")) continue;
        const shape = await extractShape(child, rels, slidePart, ctx, themeColors, group, z, placeholders, masterTxStyles);
        if (shape) {
          if (groupIds.length) shape._groupIds = [...groupIds];
          objects.push(shape);
          z += 1;
        }
      } else if (tag === "pic") {
        if (skipPlaceholders && find(child, "p:nvPicPr/p:nvPr/p:ph")) continue;
        const pic = await extractPic(child, rels, slidePart, ctx, themeColors, group, z);
        if (pic) {
          if (groupIds.length) pic._groupIds = [...groupIds];
          objects.push(pic);
          z += 1;
        }
      } else if (tag === "grpSp") {
        const grpNv = find(child, "p:nvGrpSpPr/p:cNvPr");
        if (isHiddenNv(grpNv)) continue;
        const grpId = grpNv ? String(attr(grpNv, "id") || "") : "";
        const nextIds = grpId ? [...groupIds, grpId] : groupIds;
        const groupXfrm = composeGroupTransform(extractGroupXfrm(child), group);
        const [nested, nextZ] = await extractSpTree(child, rels, slidePart, ctx, themeColors, {
          group: groupXfrm,
          zStart: z,
          placeholders,
          masterTxStyles,
          skipPlaceholders,
          groupIds: nextIds,
        });
        z = nextZ;
        objects.push(...nested);
      } else if (tag === "graphicFrame") {
        const tbl = extractTableShape(child, themeColors, group, z);
        if (tbl) {
          if (groupIds.length) tbl._groupIds = [...groupIds];
          objects.push(tbl);
          z += 1;
        }
      } else if (tag === "AlternateContent") {
        let branch = find(child, "mc:Choice");
        if (!branch || !kids(branch).some((c) => TREE_TAGS.has(localName(c)))) branch = find(child, "mc:Fallback");
        if (branch) {
          const [nested, nextZ] = await extractSpTree(branch, rels, slidePart, ctx, themeColors, {
            group,
            zStart: z,
            placeholders,
            masterTxStyles,
            skipPlaceholders,
            groupIds,
          });
          z = nextZ;
          objects.push(...nested);
        }
      }
    }
    return [objects, z];
  }

  async function extractBackground(node, rels, basePart, ctx, themeColors) {
    if (!node) return null;
    const bg = find(node, "p:cSld/p:bg") || find(node, "p:bg");
    if (!bg) return null;
    const blip = find(bg, ".//a:blip");
    if (blip) {
      const id = relId(blip);
      const target = id ? (rels[id] || {}).target : null;
      if (!target) throw new Error("Fundo do slide sem referência.");
      const part = resolvePart(basePart, target);
      if (!ctx.zip.has(part)) throw new Error("Fundo do slide ausente.");
      const imageRef = await storePicture(ctx, part, blip, themeColors);
      const effects = extractPictureEffects(blip, null);
      const crop = extractPictureCrop(find(bg, ".//a:blipFill"));
      const out = { type: "image", image: imageRef };
      if (crop) out.crop = crop;
      if (Object.keys(effects).length) out.imageEffects = effects;
      return out;
    }
    const solid = find(bg, ".//a:solidFill");
    if (solid) return parseColor(solid, themeColors);
    const grad = find(bg, ".//a:gradFill");
    if (grad) return extractGradient(grad, themeColors);
    const bgRef = find(bg, "p:bgRef");
    if (bgRef) return parseColor(bgRef, themeColors);
    return null;
  }

  function extractTransition(slideRoot) {
    const transition = find(slideRoot, "p:transition");
    if (!transition) return null;
    const child = kids(transition)[0] || null;
    const spd = (attr(transition, "spd") || "med").toLowerCase();
    const durRaw = attr(transition, "dur");
    let durationMs = 350;
    if (durRaw && DIGITS_ONLY_RE.test(String(durRaw))) durationMs = Math.max(100, Math.min(5000, safeInt(durRaw, 350)));
    else if (spd === "fast") durationMs = 250;
    else if (spd === "slow") durationMs = 600;
    const tag = child ? localName(child).toLowerCase() : "fade";
    const direction = child ? (attr(child, "dir") || "").toLowerCase() : "";
    let type;
    if (TRANS_NONE_SET.has(tag)) type = "none";
    else if (TRANS_FADE_SET.has(tag)) type = "fade";
    else if (TRANS_PUSH_SET.has(tag)) {
      if (direction === "r") type = "slide-right";
      else if (direction === "u" || direction === "d") type = "slide-up";
      else type = "slide-left";
    } else if (TRANS_ZOOM_SET.has(tag)) type = "zoom";
    else type = "fade";
    return { type, durationMs };
  }

  function parsePptMs(raw, fallback) {
    if (raw === null || raw === undefined) return fallback;
    const text = String(raw).trim().toLowerCase();
    if (!text || text === "indefinite") return fallback;
    const f = py.float(text);
    if (f === null || !Number.isFinite(f)) return fallback;
    return Math.max(0, py.int(f));
  }

  function normalizeMotionPath(raw) {
    if (!raw) return "";
    let cleaned = String(raw).trim().replace(WS_COLLAPSE_RE, " ");
    cleaned = cleaned.replace(TRAIL_E_RE, "").trim();
    return cleaned;
  }

  function readCtnDelayMs(ctn) {
    const stCond = find(ctn, "p:stCondLst");
    if (!stCond) return 0;
    for (const cond of findall(stCond, "p:cond")) {
      const raw = attr(cond, "delay");
      if (raw === null || String(raw).trim().toLowerCase() === "indefinite") continue;
      return parsePptMs(raw, 0);
    }
    return 0;
  }

  const ANIMATION_BEHAVIORS = new Set(["animEffect", "animMotion", "animScale", "animRot", "anim", "animClr"]);

  function resolveEffectDurationMs(ctn, childList) {
    const durRaw = attr(ctn, "dur");
    if (durRaw && durRaw !== "indefinite") return parsePptMs(durRaw, 0);
    if (childList) {
      const durations = [];
      for (const behavior of kids(childList)) {
        if (ANIMATION_BEHAVIORS.has(localName(behavior))) {
          for (const inner of findall(behavior, "p:cBhvr/p:cTn")) {
            durations.push(readCtnDelayMs(inner) + parsePptMs(attr(inner, "dur"), 0));
          }
        }
      }
      if (durations.length) return Math.max(...durations);
      if (find(childList, "p:set")) return 0;
    }
    return 500;
  }

  function collectEffectCtns(timing) {
    const collected = [];
    const walkMainSequence = (ctn, childList) => {
      let clickGroup = 0;
      const mainId = attr(ctn, "id");
      for (const branch of kids(childList)) {
        const gate = find(branch, "p:cTn");
        if (!gate) continue;
        const conditions = findall(gate, "p:stCondLst/p:cond");
        const waitsForNext = conditions.some((c) => attr(c, "delay") === "indefinite");
        const isClickPar = attr(gate, "nodeType") === "clickPar" || waitsForNext;
        if (!isClickPar) {
          walk(branch, 0, null);
          continue;
        }
        const startsOnEnter = conditions.some((c) => {
          if (attr(c, "evt") !== "onBegin") return false;
          const target = find(c, "p:tn");
          return Boolean(target) && attr(target, "val") === mainId;
        });
        if (waitsForNext && !startsOnEnter) clickGroup += 1;
        walk(branch, 0, clickGroup);
      }
    };
    const walk = (node, inheritedDelay, clickGroup) => {
      for (const child of kids(node)) {
        if (localName(child) !== "cTn") {
          walk(child, inheritedDelay, clickGroup);
          continue;
        }
        const nodeType = (attr(child, "nodeType") || "").toLowerCase();
        const childList = find(child, "p:childTnLst");
        if (!childList || nodeType === "interactiveseq") continue;
        if (nodeType === "mainseq") {
          walkMainSequence(child, childList);
          continue;
        }
        const delay = nodeType === "tmroot" ? inheritedDelay : inheritedDelay + readCtnDelayMs(child);
        const isEffect =
          attr(child, "presetID") ||
          kids(childList).some((b) => ANIMATION_BEHAVIORS.has(localName(b)) || localName(b) === "set");
        if (isEffect && nodeType !== "tmroot") collected.push([child, delay, clickGroup]);
        else walk(childList, delay, clickGroup);
      }
    };
    const tnLst = find(timing, "p:tnLst");
    if (tnLst) walk(tnLst, 0, null);
    return collected;
  }

  const ZOOM_PRESETS = ["6", "16", "23", "25", "31", "47", "52", "53", "55"];

  function extractObjectAnimations(slideRoot) {
    const timing = find(slideRoot, "p:timing");
    if (!timing) return new Map();
    const result = new Map();
    let order = 0;
    for (const [ctn, delayMs, clickGroup] of collectEffectCtns(timing)) {
      const presetId = attr(ctn, "presetID");
      const presetClass = (attr(ctn, "presetClass") || "").toLowerCase();
      const presetSub = attr(ctn, "presetSubtype");
      const nodeType = (attr(ctn, "nodeType") || "").toLowerCase();
      const childList = find(ctn, "p:childTnLst");
      const spTgt = find(ctn, ".//p:spTgt");
      if (!spTgt || !attr(spTgt, "spid")) continue;
      const spid = String(attr(spTgt, "spid"));
      const motionNode = find(ctn, ".//p:animMotion");
      const motionPath = normalizeMotionPath(motionNode ? attr(motionNode, "path") : null);
      let category;
      if (motionNode || presetClass === "path") category = "motion";
      else if (presetClass === "emph") category = "emphasis";
      else if (presetClass === "exit") category = "exit";
      else category = "entrance";

      let type = "fade";
      const eff = find(ctn, ".//p:animEffect");
      const effFilter = eff ? (attr(eff, "filter") || "").toLowerCase() : "";
      const wipe = (WIPE_FILTER_DIRECTIONS.find(([key]) => effFilter.includes(key)) || [])[1] ?? null;
      if (motionNode && motionPath) type = "path";
      else if (wipe !== null) type = wipe;
      else if (presetId === "1" || (childList && kids(childList).every((b) => localName(b) === "set"))) {
        type = category === "exit" ? "disappear" : "appear";
      } else if (category === "exit") {
        type = ZOOM_PRESETS.includes(presetId) || find(ctn, ".//p:animScale") ? "exit-zoom" : "exit-fade";
      } else if (["3", "4", "10", "21"].includes(presetId)) type = "fade";
      else if (["2", "12", "17", "22"].includes(presetId)) {
        if (presetSub === "1") type = "slide-down";
        else if (presetSub === "8") type = "slide-right";
        else if (presetSub === "2") type = "slide-left";
        else type = "slide-up";
      } else if (["14", "42"].includes(presetId)) type = "float";
      else if (ZOOM_PRESETS.includes(presetId)) type = "zoom";
      else if (["26", "33"].includes(presetId)) type = category !== "emphasis" ? "bounce" : "pulse";
      else if (presetId === "8") type = "spin";
      else if (find(ctn, ".//p:animRot")) type = "spin";
      else if (find(ctn, ".//p:animScale")) type = "zoom";
      else if (eff && effFilter.includes("slide")) type = "slide-up";

      let trigger = "on-enter";
      if (nodeType === "clickeffect") trigger = "on-click";
      else if (nodeType === "witheffect") trigger = "with-previous";
      else if (nodeType === "aftereffect") trigger = "after-previous";

      let durationMs = resolveEffectDurationMs(ctn, childList);
      const speed = parsePctInt(attr(ctn, "spd")) || 100000;
      durationMs = py.round((durationMs * 100000) / Math.abs(speed));
      const repeat = attr(ctn, "repeatCount") ?? "";
      const repeatDuration = attr(ctn, "repeatDur") ?? "";
      const loop = repeat === "indefinite" || repeatDuration === "indefinite";
      const autoReverse = py.isTrue(attr(ctn, "autoRev"));
      const accelerate = parsePctInt(attr(ctn, "accel")) || 0;
      const decelerate = parsePctInt(attr(ctn, "decel")) || 0;

      order += 1;
      const entry = {
        id: `anim-${order}`,
        type,
        category,
        trigger,
        order,
        durationMs,
        delayMs,
        delayMode: clickGroup !== null ? "group" : "timeline",
        easing: accelerate ? (decelerate ? "ease-in-out" : "ease-in") : decelerate ? "ease-out" : "linear",
        loop,
        autoReverse,
      };
      if (clickGroup !== null) entry.clickGroup = clickGroup;
      if (repeat && repeat !== "indefinite") entry.repeatCount = Math.max(0.001, parsePptMs(repeat, 1000) / 1000);
      if (repeatDuration && repeatDuration !== "indefinite") entry.repeatDurationMs = parsePptMs(repeatDuration, durationMs);
      if (attr(ctn, "fill") === "remove") entry.rewind = true;
      if (wipe !== null) entry.wipe = true;
      const rotation = find(ctn, ".//p:animRot");
      if (rotation && attr(rotation, "by") !== null) entry.rotationDeg = safeInt(attr(rotation, "by"), 21600000) / 60000;
      const paragraph = find(spTgt, "p:txEl/p:pRg");
      if (paragraph) {
        const first = safeInt(attr(paragraph, "st"), -1);
        const last = safeInt(attr(paragraph, "end"), -1);
        if (first >= 0 && first <= last) entry.paragraphRange = [first, last];
      }
      if (motionPath) entry.path = motionPath;
      if (!result.has(spid)) result.set(spid, []);
      result.get(spid).push(entry);
    }
    return result;
  }

  function extractTiming(slideRoot) {
    const timing = find(slideRoot, "p:timing");
    if (!timing) return null;
    const hasClickEffect = findall(timing, ".//p:cTn").some((c) => (attr(c, "nodeType") || "").toLowerCase() === "clickeffect");
    const animations = [];
    for (const anim of findall(timing, ".//p:anim")) {
      const target = find(anim, ".//p:spTgt");
      const attrs = findall(anim, ".//p:attrName").map(etText).filter(Boolean);
      animations.push({ type: "anim", targetId: target ? attr(target, "spid") : null, attrs, params: attribDict(anim) });
    }
    for (const setNode of findall(timing, ".//p:set")) {
      const target = find(setNode, ".//p:spTgt");
      animations.push({ type: "set", targetId: target ? attr(target, "spid") : null, params: attribDict(setNode) });
    }
    return { hasClickEffect, animations };
  }

  function extractSlidePlainText(slideRoot) {
    const lines = [];
    for (const p of findall(slideRoot, ".//a:p")) {
      const line = findall(p, ".//a:t").map(etText).filter(Boolean).join("").trim();
      if (line) lines.push(line);
    }
    return lines.join("\n");
  }

  function collectPlaceholders(root, themeColors, base = null) {
    const placeholders = new Map(base || []);
    if (!root) return placeholders;
    const tree = find(root, "p:cSld/p:spTree");
    if (!tree) return placeholders;
    for (const sp of findall(tree, "p:sp")) {
      const ph = find(sp, "p:nvSpPr/p:nvPr/p:ph");
      if (!ph) continue;
      const phType = attr(ph, "type") || "obj";
      const phIdx = attr(ph, "idx");
      const spPr = find(sp, "p:spPr");
      const xfrmNode = spPr ? find(spPr, "a:xfrm") : null;
      const txBody = find(sp, "p:txBody");
      const levels = txBody ? parseLstStyle(find(txBody, "a:lstStyle"), themeColors) : new Map();
      const keys = [`type:${phType}`];
      if (phIdx !== null) keys.push(`idx:${phIdx}`);
      for (const key of keys) {
        const existing = placeholders.get(key) || {};
        placeholders.set(key, {
          xfrm: xfrmNode ? extractXfrm(xfrmNode) : existing.xfrm,
          levels: mergeLevelStyles(existing.levels, levels),
        });
      }
    }
    return placeholders;
  }

  function extractMasterTxStyles(masterRoot, themeColors) {
    if (!masterRoot) return {};
    const txStyles = find(masterRoot, "p:txStyles");
    if (!txStyles) return {};
    const result = {};
    for (const key of ["titleStyle", "bodyStyle", "otherStyle"]) {
      const node = find(txStyles, `p:${key}`);
      if (node) result[key] = parseLstStyle(node, themeColors);
    }
    return result;
  }

  async function loadCachedXmlPart(ctx, part, relsPath) {
    const cache = ctx.partCache || (ctx.partCache = new Map());
    const hit = cache.get(part);
    if (hit) return hit;
    const root = parseXml(await ctx.zip.text(part));
    const rels = await readRels(ctx.zip, relsPath);
    const entry = { root, rels };
    if (cache.size >= MAX_LAYOUT_CACHE) cache.delete(cache.keys().next().value);
    cache.set(part, entry);
    return entry;
  }

  async function parseSlide(ctx, slidePart, themeColors, slideCy = 6858000) {
    const { zip } = ctx;
    const slideRoot = parseXml(await zip.text(slidePart));
    if (slideRoot.localName !== "sld" || !find(slideRoot, "p:cSld/p:spTree")) throw new Error("Slide inválido.");
    const rels = await readRels(zip, `${slidePart.replace("ppt/slides/", "ppt/slides/_rels/")}.rels`);
    let layoutTarget = null;
    for (const rel of Object.values(rels)) {
      if ((rel.type || "").endsWith("/slideLayout")) {
        layoutTarget = rel.target;
        break;
      }
    }
    let layoutPart = "";
    let layoutRoot = null;
    let layoutRels = {};
    let masterPart = "";
    let masterRoot = null;
    let masterRels = {};
    if (layoutTarget) {
      layoutPart = resolvePart(slidePart, layoutTarget);
      if (zip.has(layoutPart)) {
        const layoutEntry = await loadCachedXmlPart(
          ctx,
          layoutPart,
          `${layoutPart.replace("ppt/slideLayouts/", "ppt/slideLayouts/_rels/")}.rels`,
        );
        layoutRoot = layoutEntry.root;
        layoutRels = layoutEntry.rels;
        let masterTarget = null;
        for (const rel of Object.values(layoutRels)) {
          if ((rel.type || "").endsWith("/slideMaster")) {
            masterTarget = rel.target;
            break;
          }
        }
        if (masterTarget) {
          masterPart = resolvePart(layoutPart, masterTarget);
          if (zip.has(masterPart)) {
            const masterEntry = await loadCachedXmlPart(
              ctx,
              masterPart,
              `${masterPart.replace("ppt/slideMasters/", "ppt/slideMasters/_rels/")}.rels`,
            );
            masterRoot = masterEntry.root;
            masterRels = masterEntry.rels;
          }
        }
      }
    }
    let colors = applyClrMap(themeColors, masterRoot);
    colors = applyClrMap(colors, layoutRoot);
    colors = applyClrMap(colors, slideRoot);

    const background =
      (await extractBackground(slideRoot, rels, slidePart, ctx, colors)) ||
      (await extractBackground(layoutRoot, layoutRels, layoutPart || slidePart, ctx, colors)) ||
      (await extractBackground(masterRoot, masterRels, masterPart || slidePart, ctx, colors)) || {
        type: "solid",
        color: `#${colors.bg1 || "FFFFFF"}`,
        alpha: 1,
      };

    const masterTxStyles = extractMasterTxStyles(masterRoot, colors);
    let placeholders = collectPlaceholders(masterRoot, colors);
    placeholders = collectPlaceholders(layoutRoot, colors, placeholders);

    const objects = [];
    let zCursor = 0;
    const showMasterOnLayout = !layoutRoot || (attr(layoutRoot, "showMasterSp") ?? "1") !== "0";
    const showMasterOnSlide = (attr(slideRoot, "showMasterSp") ?? "1") !== "0";
    if (masterRoot && showMasterOnLayout && showMasterOnSlide) {
      const tree = find(masterRoot, "p:cSld/p:spTree");
      if (tree) {
        const [objs, z] = await extractSpTree(tree, masterRels, masterPart, ctx, colors, { zStart: zCursor, skipPlaceholders: true });
        zCursor = z;
        objects.push(...objs);
      }
    }
    if (layoutRoot && showMasterOnSlide) {
      const tree = find(layoutRoot, "p:cSld/p:spTree");
      if (tree) {
        const [objs, z] = await extractSpTree(tree, layoutRels, layoutPart, ctx, colors, { zStart: zCursor, skipPlaceholders: true });
        zCursor = z;
        objects.push(...objs);
      }
    }
    const spTree = find(slideRoot, "p:cSld/p:spTree");
    let slideObjects = [];
    if (spTree) {
      const [objs, z] = await extractSpTree(spTree, rels, slidePart, ctx, colors, {
        zStart: zCursor,
        placeholders,
        masterTxStyles,
      });
      zCursor = z;
      slideObjects = objs;
      objects.push(...objs);
    }

    const animBySpid = extractObjectAnimations(slideRoot);
    const inherited = objects.length - (spTree ? slideObjects.length : 0);
    objects.forEach((obj, index) => {
      const groupIds = obj._groupIds || [];
      delete obj._groupIds;
      if (index < inherited) {
        obj.id = `layout_${index}_${obj.id || ""}`;
        return;
      }
      if (!animBySpid.size) return;
      const candidates = [];
      const spid = String(obj.id || "");
      if (spid) candidates.push(spid);
      for (const gid of groupIds) {
        const g = String(gid || "");
        if (g && !candidates.includes(g)) candidates.push(g);
      }
      const combined = [];
      for (const cid of candidates) if (animBySpid.has(cid)) combined.push(...animBySpid.get(cid).map((item) => ({ ...item })));
      if (combined.length) {
        combined.sort((a, b) => (py.int(a.order) || 0) - (py.int(b.order) || 0));
        obj.animations = combined;
        obj.animation = combined[0];
      }
    });

    const effectiveCy = slideCy && slideCy > 0 ? slideCy : 6858000;
    const textParts = [];
    let hasAnnotation = false;
    for (const obj of spTree ? slideObjects : []) {
      if (obj.type !== "text") continue;
      if (obj.role === "nav" || obj.role === "repeat") {
        hasAnnotation = true;
        continue;
      }
      const rawText = String((obj.text || {}).text || "").trim();
      if (!rawText) continue;
      const y = py.int(Number(((obj.bounds || {}).y) || 0));
      if (y < effectiveCy * 0.22) {
        const [tCode, tTitle] = detectSongTitle(rawText, { multilineBox: true });
        if (tCode || tTitle) {
          const meta = U.isPlainObject(obj.meta) ? obj.meta : {};
          meta.textRole = "title";
          obj.meta = meta;
        }
      }
      textParts.push(rawText);
    }
    let plainText = textParts.join("\n");
    if (!plainText && !hasAnnotation) plainText = extractSlidePlainText(slideRoot);

    return {
      name: slidePart.split("/").pop(),
      hidden: ["0", "false", "False"].includes(attr(slideRoot, "show")),
      background,
      transition: extractTransition(slideRoot),
      timing: extractTiming(slideRoot),
      objects,
      plainText,
    };
  }

  // ---------------------------------------------------------------------------
  // PPTX
  // ---------------------------------------------------------------------------
  async function readPptxPresentation(source, imagesDir) {
    const zip = M.zip.open(source.bytes);
    const order = await getSlideOrder(zip, { strict: true });
    if (!order.length) throw new Error("A apresentação não contém slides.");
    const size = await getSlideSize(zip);
    const colors = await loadThemeColors(zip);
    const ctx = { zip, imageStore: new ImageStore(imagesDir) };
    const slides = [];
    for (let i = 0; i < order.length; i += 1) {
      if (i > 0 && (i & 3) === 0) await yieldFrame();
      slides.push(await parseSlide(ctx, order[i], colors, size.cy));
    }
    return {
      title: fs.stem(source.name),
      source: { file: source.name, type: "pptx", hash: await hashBytes(source.bytes) },
      createdAt: U.utcNowIso(),
      slideSize: { unit: "emu", ...size },
      slides,
    };
  }

  function manifestEntry(song, fileName, slideCount) {
    return { id: song.id, title: song.title, code: song.code ?? null, file: `songs/${fileName}`, slideCount };
  }

  async function finishCollection(outputDir, manifest, warnings, errors) {
    if (await fs.writeJson(fs.join(outputDir, "collection.json"), manifest)) {
      errors.push("Não foi possível salvar o índice da coletânea.");
    }
    const [status, message] = collectionResultStatus(manifest.songs.length, errors);
    if (!manifest.songs.length && !errors.length) errors.push("Nenhum louvor válido foi encontrado no arquivo.");
    return {
      status,
      message,
      collection: { id: manifest.id, name: manifest.name, path: outputDir, songs: manifest.songs.length },
      warnings,
      errors,
    };
  }

  async function extractPptx(source, outputDir, conflictPolicy, sourceHash, mode, progress) {
    const warnings = [];
    const errors = [];
    const recordError = (context, error) => errors.push(`${context}: ${error?.message || "não foi possível processar o conteúdo."}`);
    let zip;
    try {
      zip = M.zip.open(source.bytes);
    } catch {
      errors.push("Arquivo PPTX inválido ou corrompido.");
      return { status: "error", message: "import_failed", collection: null, warnings, errors };
    }
    let order;
    let slideSize;
    let themeColors;
    try {
      order = await getSlideOrder(zip, { strict: true });
      slideSize = await getSlideSize(zip);
      themeColors = await loadThemeColors(zip);
    } catch (error) {
      errors.push(/^Slide \d+ ausente/.test(error.message) ? error.message : "A estrutura do arquivo PPTX é inválida ou está corrompida.");
      return { status: "error", message: "import_failed", collection: null, warnings, errors };
    }
    const total = order.length;
    emitProgress(progress, 0, total, "Lendo slides...");
    const songsDir = fs.join(outputDir, "songs");
    await fs.mkdir(songsDir);
    const ctx = { zip, imageStore: new ImageStore(fs.join(outputDir, "images"), { preserveImages: true }) };
    const stem = fs.stem(source.name);
    const manifest = {
      id: fs.basename(outputDir),
      name: stem,
      source: { file: source.name, type: "pptx", hash: sourceHash, importedAt: U.utcNowIso() },
      slideSize: { unit: "emu", ...slideSize },
      songs: [],
    };
    const slideCy = py.int(slideSize.cy || 6858000);
    const save = async (song) => {
      try {
        M.songStorage.preparePptxSong(song, manifest.slideSize, warnings);
        const fileName = await writeSong(song, songsDir, conflictPolicy);
        manifest.songs.push(manifestEntry(song, fileName, song.slides.length));
      } catch (error) {
        recordError(`Louvor ${song.id || ""} ao salvar`, error);
      }
    };

    if (mode === "arquivo") {
      const [stemCode, stemTitle] = detectSongTitle(stem);
      const song = {
        id: "0001",
        title: stemTitle || stem,
        code: stemCode,
        source: { file: source.name, type: "pptx", slides: [] },
        createdAt: U.utcNowIso(),
        slides: [],
      };
      let seenEnd = false;
      let detectedCode = null;
      let detectedTitle = null;
      for (let i = 0; i < order.length; i += 1) {
        if (i > 0 && (i & 3) === 0) await yieldFrame();
        emitProgress(progress, i + 1, total, `Slide ${i + 1} de ${total}`);
        let slide;
        try {
          slide = await parseSlide(ctx, order[i], themeColors, slideCy);
        } catch (error) {
          recordError(`Slide ${i + 1}`, error);
          continue;
        }
        const hidden = slide.hidden;
        delete slide.hidden;
        if (hidden) continue;
        const text = String(slide.plainText || "");
        const [code, title] = extractSlideSongTitle(slide, slideCy);
        if (song.slides.length) {
          if (isBumperSlide(text)) break;
          if (seenEnd) {
            if (isDifferentSong(code, title, { songCode: song.code || detectedCode, songTitle: stemTitle || detectedTitle })) break;
            if (slideIsPostEndFragment(slide)) break;
          }
        }
        if (!detectedTitle && title) {
          detectedCode = code;
          detectedTitle = title;
          if (!song.code && code) song.code = code;
          if (!stemTitle) song.title = title;
        }
        song.slides.push(slide);
        song.source.slides.push(slide.name);
        if (slideHasEndMarker(slide)) seenEnd = true;
      }
      if (song.slides.length) await save(song);
      return finishCollection(outputDir, manifest, warnings, errors);
    }

    // Algumas coletâneas mantêm o link de volta ao índice também nos slides
    // anteriores ao final. O índice indica os inícios reais de cada louvor.
    const starts = new Set();
    let current = null;
    let songIndex = 0;
    const newSong = (title, code) => {
      songIndex += 1;
      return {
        id: U.pad(songIndex, 4),
        title,
        code,
        source: { file: source.name, type: "pptx", slides: [] },
        createdAt: U.utcNowIso(),
        slides: [],
      };
    };
    for (let i = 0; i < order.length; i += 1) {
      if (i > 0 && (i & 3) === 0) await yieldFrame();
      emitProgress(progress, i + 1, total, `Slide ${i + 1} de ${total}`);
      let slide;
      let text;
      try {
        slide = await parseSlide(ctx, order[i], themeColors, slideCy);
        text = slide.plainText || "";
      } catch (error) {
        const label = current ? `louvor ${current.id} ${current.title}` : "louvor desconhecido";
        recordError(`Slide ${i + 1} (${label})`, error);
        continue;
      }
      const hidden = slide.hidden;
      delete slide.hidden;
      if (hidden) continue;
      if (isIndexSlide(text) || (!current && isCoverSlide(text))) {
        if (current && current.slides.length) await save(current);
        current = null;
        const part = order[i];
        const rels = await readRels(zip, part.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels");
        for (const rel of Object.values(rels)) {
          if (!rel.external && rel.type.endsWith("/slide") && rel.target) starts.add(resolvePart(part, rel.target));
        }
        continue;
      }
      if (current && starts.has(order[i])) {
        await save(current);
        current = null;
      }
      if (isBumperSlide(text) && current === null) continue;
      const [code, title] = extractSlideSongTitle(slide, slideCy);
      if (title) {
        const normalizedTitle = normalizeText(title);
        const sameCode = current && code && current.code && code.trim() === current.code;
        const sameTitle = current && current.title && normalizedTitle === normalizeText(current.title || "");
        if (current && current.slides.length && !(code && current.code ? sameCode : sameTitle)) {
          await save(current);
          current = null;
        }
        if (current === null) current = newSong(title, code);
      }
      if (current === null) current = newSong(fallbackTitle(text) || "Louvor", code);
      else if (current.ended) {
        // Preservar os identificadores e caminhos dos louvores seguintes
        // ao substituir uma biblioteca gravada pelo importador anterior.
        songIndex += 1;
        delete current.ended;
      }
      current.slides.push(slide);
      current.source.slides.push(slide.name);
      if (slideHasEndMarker(slide)) {
        current.ended = true;
        if (starts.size < 2) {
          await save(current);
          current = null;
        }
      }
    }
    if (current && current.slides.length) await save(current);
    return finishCollection(outputDir, manifest, warnings, errors);
  }

  // ---------------------------------------------------------------------------
  // PDF (pdf.js no lugar do PyMuPDF; mesma resolução: 180 dpi)
  // ---------------------------------------------------------------------------
  let pdfjsPromise = null;
  function loadPdfJs() {
    if (!pdfjsPromise) {
      const base = new URL("../vendor/pdfjs/", SCRIPT_SRC);
      // Os complementos vêm antes: o pdf.js 6 usa recursos que WebViews
      // antigos (Android com Chrome 113) não têm. O worker os carrega também.
      pdfjsPromise = import(new URL("levita-polyfills.mjs", base).href)
        .then(() => import(new URL("pdf.min.mjs", base).href))
        .then((lib) => {
          lib.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.levita.mjs", base).href;
          return lib;
        })
        .catch((err) => {
          pdfjsPromise = null;
          throw err;
        });
    }
    return pdfjsPromise;
  }

  // Texto da página na ordem de leitura, como page.get_text("text") do PyMuPDF.
  async function pdfPageText(page) {
    const content = await page.getTextContent();
    let out = "";
    for (const item of content.items) {
      if (typeof item.str !== "string") continue;
      out += item.str;
      if (item.hasEOL) out += "\n";
    }
    return out.endsWith("\n") || !out ? out : `${out}\n`;
  }

  async function extractPdf(source, outputDir, conflictPolicy, sourceHash, mode, progress, sourceType = "pdf", originalName = null) {
    const warnings = [];
    const errors = [];
    const songsDir = fs.join(outputDir, "songs");
    await fs.mkdir(songsDir);
    const imageStore = new ImageStore(fs.join(outputDir, "images"));
    const pages = [];
    let slideSize = { cx: 0, cy: 0 };
    let lib;
    try {
      lib = await loadPdfJs();
    } catch {
      errors.push("Extrator de PDF indisponível nesta instalação.");
      return { status: "error", message: "missing dependencies", collection: null, warnings, errors };
    }
    let doc;
    let loadingTask = null;
    try {
      const base = new URL("../vendor/pdfjs/", SCRIPT_SRC).href;
      loadingTask = lib.getDocument({
        data: source.bytes.slice(),
        cMapUrl: `${base}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${base}standard_fonts/`,
        wasmUrl: `${base}wasm/`,
        iccUrl: `${base}iccs/`,
      });
      doc = await loadingTask.promise;
    } catch {
      errors.push("Não foi possível abrir o arquivo PDF. Verifique se não está corrompido ou protegido.");
      return { status: "error", message: "import_failed", collection: null, warnings, errors };
    }
    try {
      const total = doc.numPages;
      emitProgress(progress, 0, total, "Lendo páginas...");
      for (let i = 1; i <= total; i += 1) {
        if (i > 1) await yieldFrame();
        emitProgress(progress, i, total, `Página ${i} de ${total}`);
        try {
          const page = await doc.getPage(i);
          const text = await pdfPageText(page);
          const viewport = page.getViewport({ scale: 180 / 72 });
          const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
          await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
          const blob = await canvas.convertToBlob({ type: "image/png" });
          const imageRef = await imageStore.addImage(new Uint8Array(await blob.arrayBuffer()), ".png");
          const base = page.getViewport({ scale: 1 });
          slideSize = { cx: py.int(base.width * EMU_PER_PT), cy: py.int(base.height * EMU_PER_PT) };
          pages.push({ image: imageRef, text });
          page.cleanup();
        } catch (error) {
          console.warn("[Levita] PDF página", i, error);
          errors.push(`Página ${i}: não foi possível extrair o conteúdo.`);
        }
      }
    } finally {
      // PDFDocumentProxy.destroy deixou de existir no pdf.js 6; a tarefa de carregamento libera tudo.
      Promise.resolve(loadingTask && loadingTask.destroy()).catch(() => {});
    }

    const displayName = originalName || source.name;
    const displayStem = fs.stem(displayName);
    const manifest = {
      id: fs.basename(outputDir),
      name: displayStem,
      source: { file: displayName, type: sourceType, hash: sourceHash, importedAt: U.utcNowIso() },
      slideSize: { unit: "emu", ...slideSize },
      songs: [],
    };
    const save = async (song) => {
      try {
        const fileName = await writeSong(song, songsDir, conflictPolicy);
        manifest.songs.push(manifestEntry(song, fileName, song.slides.length));
      } catch {
        errors.push(`Louvor ${song.id || ""}: não foi possível salvar.`);
      }
    };
    const pageSlide = (page, index) => ({
      name: `page_${index}`,
      background: { type: "image", image: page.image },
      objects: [],
      plainText: page.text,
    });

    if (mode === "arquivo") {
      const song = {
        id: "0001",
        title: displayStem,
        code: null,
        source: { file: displayName, type: sourceType, pages: [] },
        createdAt: U.utcNowIso(),
        slides: [],
      };
      pages.forEach((page, i) => {
        song.slides.push(pageSlide(page, i + 1));
        song.source.pages.push(i + 1);
      });
      if (song.slides.length) await save(song);
      return finishCollection(outputDir, manifest, warnings, errors);
    }

    let current = null;
    let songIndex = 0;
    const newSong = (title, code) => {
      songIndex += 1;
      return {
        id: U.pad(songIndex, 4),
        title,
        code,
        source: { file: displayName, type: sourceType, pages: [] },
        createdAt: U.utcNowIso(),
        slides: [],
      };
    };
    for (let i = 0; i < pages.length; i += 1) {
      const pageIndex = i + 1;
      const text = pages[i].text || "";
      if (isIndexSlide(text)) {
        if (current && current.slides.length) await save(current);
        current = null;
        continue;
      }
      if (isCoverSlide(text) && current === null) continue;
      const [code, title] = detectSongTitle(text);
      if (title) {
        const normalizedTitle = normalizeText(title);
        const sameCode = current && code && current.code && code.trim() === current.code;
        const sameTitle = current && current.title && normalizedTitle === normalizeText(current.title || "");
        if (current && current.slides.length && !(sameCode || sameTitle)) {
          await save(current);
          current = null;
        }
        if (current === null) current = newSong(title, code);
      }
      if (current === null) current = newSong(fallbackTitle(text) || `Pagina ${pageIndex}`, code);
      current.slides.push(pageSlide(pages[i], pageIndex));
      current.source.pages.push(pageIndex);
      if (isEndSlide(text)) {
        current.ended = true;
        await save(current);
        current = null;
      }
    }
    if (current && current.slides.length) await save(current);
    return finishCollection(outputDir, manifest, warnings, errors);
  }

  // ---------------------------------------------------------------------------
  // ODP: o original dependia do LibreOffice para converter em PDF.
  // A plataforma pode oferecer essa conversão (M.plataforma.convertOdpToPdf).
  // ---------------------------------------------------------------------------
  async function extractOdp(source, outputDir, conflictPolicy, sourceHash, mode, progress) {
    emitProgress(progress, 0, 1, "Convertendo ODP...");
    const convert = M.plataforma && M.plataforma.convertOdpToPdf;
    const pdf = typeof convert === "function" ? await convert(source).catch(() => null) : null;
    if (!pdf) {
      return {
        status: "error",
        message: "missing dependencies",
        collection: null,
        warnings: [],
        errors: ["A conversão de arquivos ODP requer o LibreOffice (soffice) instalado."],
      };
    }
    return extractPdf(
      { name: `${fs.stem(source.name)}.pdf`, bytes: pdf },
      outputDir,
      conflictPolicy,
      sourceHash,
      mode,
      progress,
      "odp",
      source.name,
    );
  }

  // ---------------------------------------------------------------------------
  // Formato compacto interno para slides de texto.
  const COMPACT_ADD_TITLE_SLIDE = false;

  // ---------------------------------------------------------------------------
  // Partituras (PDF com letra/cifras, MusicXML, MXL e ABC) -> slides editáveis
  // ---------------------------------------------------------------------------
  const MAX_PARTITURA_PAGES = 200;
  const MAX_PARTITURA_ITEMS = 50000;
  const MAX_PARTITURA_XML_BYTES = 16 * 1024 * 1024;
  const SHEET_PUA_RE = /[\uE000-\uF8FF]/;
  const SHEET_SMUFL_ELISION_RE = /[\uE550\uE551]+/g;
  const SHEET_LETTER_RE = /\p{L}/u;
  const SHEET_VOWEL_RE = /[aeiouáéíóúâêîôûãõàäëïöüаеёиоуыэюя]/iu;
  const SHEET_CHORD_RE =
    /^(?:[A-G](?:[#b♯♭¨]|sus|maj|min|dim|aug|add|m|M|‹|º|°|ø|\+)*\d*(?:\([^)]*\))?(?:\/[A-G][#b♯♭¨]?)?|(?:m|M|maj|min|dim|aug|sus|add)\d*(?:\([^)]*\))?|\d+(?:sus|maj|add)?\d*)$/;
  const SHEET_FINALE_CHORD_MOD_RE = /[¨‹ºø]/;
  const SHEET_SYMBOL_ONLY_RE = /^[\s°¢‹™∑&?\\/|\\[\]{}()<>+*×•·.,:;!¡¿"'`~^_=–—-]+$/;
  const SHEET_HYPHEN_ONLY_RE = /^[-–—]+$/;
  const SHEET_ELISION_ONLY_RE = /^[_\uE550\uE551]+$/;
  const SHEET_LYRIC_HOMOGRAPH_CHORDS = new Set(["em", "a", "e"]);
  const SHEET_MARKER_RE = /^(?:coro|refr[aã]o|final|fim|bis|ponte|estrofe\s*\d*|solo|tutti|uníssono|unissono|coda|1\.|2\.)$/i;
  const SHEET_TRAILING_REPEAT_RE = /^\(?\s*(?:bis|[2-9]\s*[x×]|cantar\s+[2-9]\s*[x×])\s*\)?[.!?]*$/i;
  const SHEET_META_LINE_RE =
    /^(?:https?:\/\/|www\.|©|\(c\)|arr(?:anjo)?\.?\s*(?:vocal|instrumental|coral|[:.])|let(?:ra)?\.?\s*(?:[:/.]|mus\b|e\s)|m[uú]s(?:ica)?\.?\s*[:.]|port\.\s|\(para vozes|p[aá]g(?:ina|\.)?\s*\d|q\s*=|♩\s*=|v\.s\.$|execu[cç][aã]o livre$|somente vozes$|vozes e sopros$|grupo de louvor\b|maanaim\b|adapta[cç][aã]o de\b|\d{1,2}\s*\/\s*\d{1,2}\s*\/\s*\d{2,4}$)/i;
  const SHEET_STAFF_ABBREV_RE =
    /^(?:pno\.?|c\.|s\.?a\.?t\.?b\.?|mp|mf|ff|fff|pp|ppp|cresc\.?|dim\.?|rall\.?|rit\.?|v\.s\.|ritard\.?)$/i;
  const SHEET_SCORE_LABEL_RE =
    /^(?:pno\.?|piano|c\.|soprano|contralto|tenor|s\.?a\.?t\.?b\.?|mp|mf|ff|fff|pp|ppp|cresc\.?|dim\.?|rall\.?|rit\.?|molto|v\.s\.|a\s+tempo|ritard\.?)$/i;
  const SHEET_NAV_TEXT_RE =
    /(?:\bd\.?\s*c\.?(?:\s+al\s+(?:fine|coda))?(?!\p{L})|\bd\.?\s*s\.?(?:\s+al\s+(?:fine|coda))?(?!\p{L})|\b(?:to|ao)\s+coda\b|\bcoda\b|\bsegno\b|\bfine\b|\b[12]\s*[ªa]\s*vez\b|[𝄆𝄇𝄋𝄌\uE040-\uE048]|\|:\s*|\s*:\|)/gi;
  const SHEET_VOLTA_LABEL_RE = /^[12]\.$/;
  const SHEET_AMBIGUOUS_PAIRS = new Set([
    "por que", "se nao", "a mar", "de mais", "em fim", "a final",
    "a gente", "em vao", "no entanto", "ao menos", "por tanto", "sobre tudo",
  ]);
  const SHEET_BPM_RE = /(?:♩|♪|q|h|bpm|tempo)\s*[:=]\s*(\d{2,3})/i;
  const SHEET_SUFFIX_RE =
    /\s*(?:[-–—]\s*(?:partitura|vocal|coral|soprano|contralto|tenor|baixo|letra|cifra|melodia|piano|órgão|orgao|grade|score|sheet)|\[[^\]]*\]|\([^)]*(?:revisad|site louvor|icm|coro|vozes)[^)]*\))\s*$/i;
  const SHEET_SLIDE_MAX_LINES = 4;
  const SHEET_SLIDE_MAX_CHARS = 180;

  function cleanPartituraTitle(raw) {
    let text = String(raw || "").replace(/\s+/g, " ").trim();
    for (let i = 0; i < 4; i += 1) {
      const next = text.replace(SHEET_SUFFIX_RE, "").trim();
      if (next === text) break;
      text = next;
    }
    return text.replace(/^[_\s-]+|[_\s-]+$/g, "").trim();
  }

  function extractPartituraBpm(itemsOrText) {
    if (typeof itemsOrText === "string") {
      const m = SHEET_BPM_RE.exec(itemsOrText);
      const v = m ? Number(m[1]) : 0;
      return v >= 40 && v <= 240 ? v : null;
    }
    for (let i = 0; i < itemsOrText.length; i += 1) {
      const it = itemsOrText[i];
      const s = String(it.str || "").trim();
      if (!s) continue;
      if (SHEET_BPM_RE.test(s)) {
        const bpm = extractPartituraBpm(s);
        if (bpm) return bpm;
      }
      if (/^(?:q|♩|h)$/i.test(s)) {
        for (let j = i + 1; j < Math.min(itemsOrText.length, i + 4); j += 1) {
          const next = String(itemsOrText[j].str || "").trim();
          const m = /^=\s*(\d{2,3})/.exec(next);
          if (m) {
            const v = Number(m[1]);
            if (v >= 40 && v <= 240) return v;
          }
        }
      }
    }
    return null;
  }

  function isLikelyChordToken(token) {
    const t = String(token || "").trim();
    if (!t) return false;
    if (t.length === 1 && /^[AEIOU]$/i.test(t)) return false;
    if (/^[A-G][b#¨♯♭mM‹º°ø\d(+]/.test(t) && SHEET_CHORD_RE.test(t)) return true;
    if (t.length <= 4 && /^[A-G]$/.test(t)) return true;
    if (/^(?:m7|m6|maj7|7sus4|sus4|dim|aug|\d+\/\d+)$/i.test(t)) return true;
    return false;
  }

  function isLikelyChordLine(tokens) {
    const parts = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const raw = String(tokens[i]?.str || tokens[i] || "").trim();
      if (!raw || SHEET_HYPHEN_ONLY_RE.test(raw) || SHEET_ELISION_ONLY_RE.test(raw)) continue;
      for (const piece of raw.split(/\s+/)) {
        if (piece) parts.push(piece);
      }
    }
    if (!parts.length) return false;
    let strongChords = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      if (SHEET_SCORE_LABEL_RE.test(p)) continue;
      if (!SHEET_CHORD_RE.test(p)) return false;
      const isHomograph = SHEET_LYRIC_HOMOGRAPH_CHORDS.has(p.toLowerCase());
      if (!isHomograph && (isLikelyChordToken(p) || p.length >= 2)) strongChords += 1;
    }
    // Linha inteira só com acordes (permite "A"/"E"/"Em"/"Am" apenas quando acompanhados de acordes claros).
    return strongChords >= 1 && (parts.length >= 2 || parts[0].length >= 2);
  }

  function detectHasMusicSymbols(items) {
    let finaleGlyphs = 0;
    let finaleChords = 0;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const s = String(it.str || "").trim();
      if (!s) continue;
      if (SHEET_PUA_RE.test(s)) return true;
      if (it.h >= 15 && /^[°¢∑&]$/.test(s)) finaleGlyphs += 1;
      if (SHEET_FINALE_CHORD_MOD_RE.test(s) && SHEET_CHORD_RE.test(s)) finaleChords += 1;
      if (finaleGlyphs >= 2 || finaleChords >= 3) return true;
    }
    return false;
  }

  function detectPartituraNavigationWarnings(items, hasMusicSymbols = false) {
    const found = new Set();
    let hasVolta1 = false;
    let hasVolta2 = false;
    for (let i = 0; i < items.length; i += 1) {
      const s = String(items[i]?.str || "").replace(/\s+/g, " ").trim();
      if (!s) continue;
      if (SHEET_VOLTA_LABEL_RE.test(s)) {
        // Considera casa de volta quando há música detectada OU quando "1."/"2." está isolado na linha (acima da pauta).
        const hasLineNeighbor =
          !hasMusicSymbols &&
          items.some(
            (other) =>
              other !== items[i] &&
              other.page === items[i].page &&
              Math.abs(other.y - items[i].y) <= Math.max(3, (items[i].h || 10) * 0.6) &&
              String(other.str || "").trim().length >= 3
          );
        if (hasMusicSymbols || !hasLineNeighbor) {
          if (s === "1.") hasVolta1 = true;
          if (s === "2.") hasVolta2 = true;
        }
        continue;
      }
      SHEET_NAV_TEXT_RE.lastIndex = 0;
      let m;
      while ((m = SHEET_NAV_TEXT_RE.exec(s)) !== null) {
        const tok = m[0].trim();
        if (/[\uE040-\uE044𝄆𝄇]|\|:|:\|/.test(tok)) found.add("ritornello (|: :|)");
        else if (tok === "\uE046" || /d\.?\s*c/i.test(tok)) found.add(tok === "\uE046" ? "D.C." : tok.replace(/\s+/g, " "));
        else if (tok === "\uE045" || /d\.?\s*s/i.test(tok)) found.add(tok === "\uE045" ? "D.S." : tok.replace(/\s+/g, " "));
        else if (/[\uE047𝄋]|segno/i.test(tok)) found.add("Segno");
        else if (/[\uE048𝄌]|coda/i.test(tok)) found.add("Coda");
        else found.add(tok);
      }
    }
    if (hasVolta1 && hasVolta2) found.add("casas 1./2.");
    else if (hasVolta2) found.add("casa 2.");
    const warnings = [];
    if (found.size) {
      warnings.push(
        `A partitura contém sinais de repetição/retorno (${[...found].join(", ")}). Confira a ordem e os finais dos slides antes da projeção.`
      );
    }
    return warnings;
  }

  function classifyLyricFontBucket(items, fontStyles = {}) {
    const buckets = new Map();
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const s = String(it.str || "").trim();
      if (!s) continue;
      const hKey = (Math.round(it.h * 2) / 2).toFixed(1);
      const key = `${it.fontName}|${hKey}`;
      let b = buckets.get(key);
      if (!b) {
        b = {
          key,
          fontName: it.fontName,
          fontFamily: String(fontStyles[it.fontName] || ""),
          h: Number(hKey),
          total: 0,
          pua: 0,
          symbolOnly: 0,
          chordLike: 0,
          digitOnly: 0,
          letterItems: 0,
          vowelItems: 0,
          hyphens: 0,
          lowercase: 0,
          punctuation: 0,
          chars: 0,
          pages: new Set(),
        };
        buckets.set(key, b);
      }
      b.total += 1;
      b.chars += s.length;
      b.pages.add(it.page);
      if (SHEET_PUA_RE.test(s)) b.pua += 1;
      if (SHEET_HYPHEN_ONLY_RE.test(s)) b.hyphens += 1;
      if (SHEET_SYMBOL_ONLY_RE.test(s)) b.symbolOnly += 1;
      if (/^\d+$/.test(s)) b.digitOnly += 1;
      if (isLikelyChordToken(s)) b.chordLike += 1;
      if (SHEET_LETTER_RE.test(s)) {
        b.letterItems += 1;
        if (SHEET_VOWEL_RE.test(s)) b.vowelItems += 1;
        if (/[a-záéíóúâêîôûãõçа-яё]/.test(s)) b.lowercase += 1;
      }
      if (/[,.;!?…]$/.test(s)) b.punctuation += 1;
    }

    const candidates = [];
    let best = null;
    let bestScore = -Infinity;
    for (const b of buckets.values()) {
      const n = Math.max(1, b.total);
      const puaRatio = b.pua / n;
      const digitRatio = b.digitOnly / n;
      const chordRatio = b.chordLike / n;
      const vowelRatio = b.letterItems ? b.vowelItems / b.letterItems : 0;
      const lowerRatio = b.letterItems ? b.lowercase / b.letterItems : 0;
      const symRatio = (b.symbolOnly - b.hyphens) / n;
      if (b.letterItems < 4) continue;
      if (puaRatio > 0.1 || digitRatio > 0.45 || symRatio > 0.45) continue;
      if (chordRatio > 0.55 && lowerRatio < 0.35) continue;
      if (vowelRatio < 0.45) continue;
      const avgChars = b.chars / n;
      let score = b.letterItems * 1.4 + b.lowercase * 1.8 + b.punctuation * 4 + b.hyphens * 1.2 + b.pages.size * 8;
      if (avgChars >= 1.5 && avgChars <= 40) score += 20;
      if (b.h >= 8 && b.h <= 14.5) score += 18;
      if (lowerRatio < 0.25) score -= 40;
      if (chordRatio > 0.35) score -= chordRatio * 80;
      if (b.h >= 16) score -= 45;
      candidates.push({ b, lowerRatio, chordRatio, score });
      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }
    if (!best) return null;
    // Unifica subconjuntos de fonte criados pelo pdf.js em páginas diferentes
    // (ex.: g_d2_f2, g_d2_f7 e g_d2_f13 com a mesma altura e família).
    const keys = new Set([best.key]);
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (c.b.key === best.key) continue;
      if (c.b.h !== best.h) continue;
      if (best.fontFamily && c.b.fontFamily && c.b.fontFamily !== best.fontFamily) continue;
      if (c.lowerRatio < 0.25 || c.chordRatio > 0.45) continue;
      keys.add(c.b.key);
    }
    return { ...best, keys };
  }

  function detectPartituraTitle(items, lyricBucket, fallbackName) {
    let best = null;
    let bestScore = -Infinity;
    let maxPage1Y = 0;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (it.page === 1 && it.y > maxPage1Y) maxPage1Y = it.y;
      if (it.page !== 1) continue;
      const s = String(it.str || "").replace(/\s+/g, " ").trim();
      if (!s || s.length < 3 || s.length > 90) continue;
      if (SHEET_PUA_RE.test(s) || SHEET_SYMBOL_ONLY_RE.test(s) || SHEET_META_LINE_RE.test(s)) continue;
      if (!SHEET_LETTER_RE.test(s) || /^\d+$/.test(s)) continue;
      if (lyricBucket && it.h <= lyricBucket.h * 1.25) continue;
      const score = it.h * 10 + (it.y > 620 ? 15 : 0) + (s.includes(" ") ? 10 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    // Em PDFs simples de letra (título na mesma altura do corpo), pega a primeira linha no topo.
    if (!best && maxPage1Y > 0) {
      const topCandidates = items
        .filter((it) => {
          if (it.page !== 1 || it.y < maxPage1Y * 0.85) return false;
          const s = String(it.str || "").replace(/\s+/g, " ").trim();
          return s.length >= 3 && s.length <= 80 && SHEET_LETTER_RE.test(s) && !SHEET_META_LINE_RE.test(s) && !SHEET_SYMBOL_ONLY_RE.test(s) && !SHEET_PUA_RE.test(s);
        })
        .sort((a, b) => b.y - a.y || a.x - b.x);
      if (topCandidates.length) best = topCandidates[0].str;
    }
    return cleanPartituraTitle(best || fallbackName) || "Louvor";
  }

  function joinSyllableLine(tokens, lineH) {
    if (!tokens.length) return { text: "", endsWithDash: false };
    const sorted = [...tokens].sort((a, b) => a.x - b.x);
    let out = "";
    let prev = null;
    let lastPiece = "";
    let lastPieceStart = -1;
    let pendingJoin = false;
    let pendingSpace = false;
    for (let i = 0; i < sorted.length; i += 1) {
      const cur = sorted[i];
      const raw = String(cur.str || "").trim();
      if (!raw || raw === "|" || raw === "/") continue;
      if (SHEET_HYPHEN_ONLY_RE.test(raw)) {
        // Hífen sobreposto dentro do último trecho anexado (ex.: "mais u ma" com "-" sob "u ma"):
        // fecha o espaço mais próximo da posição horizontal do hífen usando o recorte real de `out`.
        if (prev && !prev.isJoiner && lastPieceStart >= 0 && prev.w > lineH * 1.8 && cur.x < prev.x + prev.w - 1) {
          const slice = out.slice(lastPieceStart);
          const spaceIdxs = [];
          for (let sp = 0; sp < slice.length; sp += 1) {
            if (slice[sp] === " ") spaceIdxs.push(sp);
          }
          if (spaceIdxs.length) {
            const targetIdx = Math.max(0, Math.min(1, (cur.x - prev.x) / prev.w)) * slice.length;
            let bestSp = spaceIdxs[0];
            let bestDist = Infinity;
            for (const sp of spaceIdxs) {
              const d = Math.abs(sp - targetIdx);
              if (d < bestDist) {
                bestDist = d;
                bestSp = sp;
              }
            }
            const outIdx = lastPieceStart + bestSp;
            if (outIdx > lastPieceStart && out[outIdx] === " ") {
              out = out.slice(0, outIdx) + out.slice(outIdx + 1);
            }
          }
          continue;
        }
        if (out) pendingJoin = true;
        pendingSpace = false;
        prev = cur;
        continue;
      }
      if (SHEET_ELISION_ONLY_RE.test(raw)) {
        if (out) pendingSpace = true;
        pendingJoin = false;
        prev = cur;
        continue;
      }
      const startsDash = /^[-–—]/.test(raw);
      const endsDash = /[-–—]$/.test(raw);
      const piece = raw
        .replace(SHEET_SMUFL_ELISION_RE, " ")
        .replace(/^[-–—|]+|[-–—|]+$/g, "")
        .trim();
      if (!piece) {
        pendingJoin = true;
        prev = cur;
        continue;
      }
      if (!out) {
        lastPieceStart = 0;
        out = piece;
      } else if (pendingJoin || startsDash) {
        lastPieceStart = out.length;
        out += piece;
      } else if (pendingSpace) {
        lastPieceStart = out.length + 1;
        out += ` ${piece}`;
      } else {
        const gap = prev ? cur.x - (prev.x + prev.w) : 99;
        const isPunct = /^[,.;:!?…)]/.test(piece);
        if (isPunct || gap < Math.max(0.6, lineH * 0.12)) {
          lastPieceStart = out.length;
          out += piece;
        } else {
          lastPieceStart = out.length + 1;
          out += ` ${piece}`;
        }
      }
      lastPiece = piece;
      pendingJoin = endsDash;
      pendingSpace = false;
      prev = cur;
    }
    const text = out
      .replace(/([\p{L}])[\uE550\uE551_]+([\p{L}])/gu, "$1 $2")
      .replace(/[\uE550\uE551_]+/g, " ")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s+([,.;:!?…])/g, "$1")
      .replace(/([.!?…])(?=[A-ZÀ-ÝА-ЯЁ])/g, "$1 ")
      .replace(/\s{2,}/g, " ")
      .replace(/\s*[-–—]\s*$/g, "")
      .trim();
    return { text, endsWithDash: pendingJoin };
  }

  function extractLyricsFromPdfItems(items, fontStyles = {}) {
    const lyricBucket = classifyLyricFontBucket(items, fontStyles);
    if (!lyricBucket) return { lyricBucket: null, blocks: [], warnings: [] };
    const hasMusicSymbols = detectHasMusicSymbols(items);
    const warnings = detectPartituraNavigationWarnings(items, hasMusicSymbols);
    const lyricKeys = lyricBucket.keys || new Set([`${lyricBucket.fontName}|${lyricBucket.h.toFixed(1)}`]);

    const pages = new Map();
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const s = String(it.str || "").trim();
      if (!s) continue;
      const hKey = (Math.round(it.h * 2) / 2).toFixed(1);
      const isLyricFont = lyricKeys.has(`${it.fontName}|${hKey}`);
      const isJoiner = SHEET_HYPHEN_ONLY_RE.test(s) || SHEET_ELISION_ONLY_RE.test(s);
      if (!isLyricFont && !isJoiner) continue;
      let arr = pages.get(it.page);
      if (!arr) {
        arr = [];
        pages.set(it.page, arr);
      }
      arr.push({ ...it, isLyricFont, isJoiner });
    }

    const lineTol = Math.max(3.0, lyricBucket.h * 0.45);
    const rawLines = [];
    for (const [pageNum, pageItems] of [...pages.entries()].sort((a, b) => a[0] - b[0])) {
      // Cria as linhas só com tokens da fonte da letra; depois anexa hífens/elisões da mesma linha.
      // Não aplica SHEET_META_LINE_RE por token para não apagar palavras como "Arrependei-vos" ou "Música".
      const core = pageItems.filter((it) => it.isLyricFont && !it.isJoiner);
      const joiners = pageItems.filter((it) => it.isJoiner);
      core.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (let i = 0; i < core.length; i += 1) {
        const it = core[i];
        let line = null;
        for (let j = lines.length - 1; j >= 0; j -= 1) {
          if (Math.abs(lines[j].y - it.y) <= lineTol) {
            line = lines[j];
            break;
          }
          if (lines[j].y - it.y > lineTol * 2) break;
        }
        if (!line) {
          line = { page: pageNum, y: it.y, minX: it.x, maxX: it.x + it.w, tokens: [] };
          lines.push(line);
        }
        line.tokens.push(it);
        if (it.x < line.minX) line.minX = it.x;
        if (it.x + it.w > line.maxX) line.maxX = it.x + it.w;
      }
      for (let i = 0; i < joiners.length; i += 1) {
        const jItem = joiners[i];
        let bestLine = null;
        let bestDist = Infinity;
        for (let k = 0; k < lines.length; k += 1) {
          const line = lines[k];
          const dy = Math.abs(line.y - jItem.y);
          if (dy <= lineTol && jItem.x >= line.minX - 6 && jItem.x <= line.maxX + 20 && dy < bestDist) {
            bestDist = dy;
            bestLine = line;
          }
        }
        if (bestLine) bestLine.tokens.push(jItem);
      }
      lines.sort((a, b) => b.y - a.y);
      let prevNorm = "";
      let prevY = null;
      for (let i = 0; i < lines.length; i += 1) {
        if (hasMusicSymbols && isLikelyChordLine(lines[i].tokens)) continue;
        const filteredTokens = hasMusicSymbols
          ? lines[i].tokens.filter((tk) => {
              const raw = String(tk.str || "").trim();
              if (!raw || SHEET_HYPHEN_ONLY_RE.test(raw) || SHEET_ELISION_ONLY_RE.test(raw)) return true;
              if (SHEET_STAFF_ABBREV_RE.test(raw)) return false;
              const sub = raw.split(/\s+/).filter(Boolean);
              if (
                sub.length &&
                sub.every(
                  (p) =>
                    SHEET_STAFF_ABBREV_RE.test(p) ||
                    (!SHEET_LYRIC_HOMOGRAPH_CHORDS.has(p.toLowerCase()) &&
                      p.length >= 2 &&
                      isLikelyChordToken(p))
                )
              ) {
                return false;
              }
              return true;
            })
          : lines[i].tokens;
        const joined = joinSyllableLine(filteredTokens, lyricBucket.h);
        const text = joined.text;
        if (!text || text.length < 2) continue;
        if (SHEET_META_LINE_RE.test(text) || SHEET_SYMBOL_ONLY_RE.test(text) || /^\d+$/.test(text)) continue;
        if (hasMusicSymbols && SHEET_SCORE_LABEL_RE.test(text)) continue;
        if (hasMusicSymbols && isLikelyChordLine(text.split(/\s+/))) continue;
        const norm = normalizeText(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
        if (!norm) continue;
        const gap = prevY === null ? 0 : Math.abs(prevY - lines[i].y);
        // Colapsa apenas vozes simultâneas no mesmo sistema coral em partituras.
        if (hasMusicSymbols && norm === prevNorm && gap < lyricBucket.h * 6) continue;
        rawLines.push({ page: pageNum, y: lines[i].y, gap, text, endsWithDash: joined.endsWithDash });
        prevNorm = norm;
        prevY = lines[i].y;
      }
    }

    // Une palavras quebradas entre pautas (ex.: "cante ao Se-" + "nhor." -> "cante ao Senhor.").
    for (let i = 0; i < rawLines.length - 1; i += 1) {
      if (!rawLines[i].endsWithDash) continue;
      const next = rawLines[i + 1];
      const match = /^(\S+)\s*(.*)$/.exec(next.text);
      if (!match) continue;
      rawLines[i].text = `${rawLines[i].text}${match[1]}`;
      rawLines[i].endsWithDash = false;
      next.text = match[2].trim();
    }
    const cleanLines = rawLines.filter((l) => l.text);

    // Cura separações artificiais do pdf.js (ex.: "Se nhor", "Por que", "alcan çou")
    // usando exclusivamente o vocabulário inteiro já visto na própria música.
    const knownWords = new Set();
    const wordRe = /[\p{L}]{4,}/gu;
    for (let i = 0; i < cleanLines.length; i += 1) {
      const matches = cleanLines[i].text.match(wordRe);
      if (matches) {
        for (let m = 0; m < matches.length; m += 1) knownWords.add(matches[m].toLowerCase());
      }
    }
    if (knownWords.size) {
      for (let i = 0; i < cleanLines.length; i += 1) {
        const parts = cleanLines[i].text.split(/\s+/);
        const healed = [];
        let k = 0;
        while (k < parts.length) {
          let merged = false;
          for (let span = 3; span >= 2; span -= 1) {
            if (k + span > parts.length) continue;
            const rawSlice = parts.slice(k, k + span);
            // Não atravessa pontuação intermediária (ex.: "graça, Senhor" não pode virar "graçaSenhor").
            let hasInnerPunct = false;
            for (let s = 0; s < rawSlice.length - 1; s += 1) {
              if (/[,.;:!?…)]$/.test(rawSlice[s])) {
                hasInnerPunct = true;
                break;
              }
            }
            if (hasInnerPunct) continue;
            const last = rawSlice[rawSlice.length - 1];
            const punctMatch = /([,.;:!?…)]+)$/.exec(last);
            const suffix = punctMatch ? punctMatch[1] : "";
            const coreParts = rawSlice.map((p, idx) => (idx === rawSlice.length - 1 && suffix ? p.slice(0, -suffix.length) : p));
            if (coreParts.some((p) => !/^[\p{L}]+$/u.test(p))) continue;
            const joined = coreParts.join("");
            const pairNorm = normalizeText(coreParts.join(" ")).toLowerCase();
            if (SHEET_AMBIGUOUS_PAIRS.has(pairNorm)) continue;
            if (joined.length >= 4 && knownWords.has(joined.toLowerCase())) {
              healed.push(joined + suffix);
              k += span;
              merged = true;
              break;
            }
          }
          if (!merged) {
            healed.push(parts[k]);
            k += 1;
          }
        }
        cleanLines[i].text = healed.join(" ");
      }
    }

    // Em partituras com pautas longas, divide frases em pontos finais para caber bem na tela.
    const allLines = [];
    for (let i = 0; i < cleanLines.length; i += 1) {
      const l = cleanLines[i];
      if (hasMusicSymbols && l.text.length > 52) {
        const sentences = l.text.split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter(Boolean);
        for (let s = 0; s < sentences.length; s += 1) {
          allLines.push({ page: l.page, gap: s === 0 ? l.gap : 0, text: sentences[s] });
        }
      } else {
        allLines.push(l);
      }
    }

    const posGaps = allLines.map((l) => l.gap).filter((g) => g > lyricBucket.h * 0.8).sort((a, b) => a - b);
    const medianGap = posGaps.length ? posGaps[Math.floor(posGaps.length / 2)] : lyricBucket.h * 1.4;
    const blocks = [];
    let current = [];
    let currentChars = 0;
    const flush = () => {
      if (current.length) blocks.push(current.join("\n"));
      current = [];
      currentChars = 0;
    };
    for (let i = 0; i < allLines.length; i += 1) {
      const line = allLines[i];
      const trimmedLine = line.text.replace(/:$/, "").trim();
      const isTrailingRepeat = SHEET_TRAILING_REPEAT_RE.test(trimmedLine);
      if (isTrailingRepeat) {
        current.push(line.text);
        flush();
        continue;
      }
      const isMarker = SHEET_MARKER_RE.test(trimmedLine);
      const bigBreak = i > 0 && (line.page !== allLines[i - 1].page ? !hasMusicSymbols && current.length >= 2 : line.gap > medianGap * 1.45 && current.length >= 2);
      if (isMarker && current.length) flush();
      if (bigBreak || current.length >= SHEET_SLIDE_MAX_LINES || (currentChars + line.text.length > SHEET_SLIDE_MAX_CHARS && current.length >= 2)) {
        flush();
      }
      current.push(line.text);
      currentChars += line.text.length + 1;
    }
    flush();
    return { lyricBucket, blocks, warnings };
  }

  async function savePartituraSong(outputDir, { title, blocks, bpm, sourceName, sourceType, sourceHash, conflictPolicy, author = "", warnings = [], errors = [] }) {
    const cleanBlocks = blocks.map((b) => String(b || "").trim()).filter(Boolean);
    if (!cleanBlocks.length) {
      errors.push("Nenhuma letra foi encontrada na partitura.");
      return { status: "error", message: "no_songs_imported", collection: null, warnings, errors };
    }
    const songsDir = fs.join(outputDir, "songs");
    await fs.mkdir(songsDir);
    const safeTitle = cleanPartituraTitle(title) || cleanPartituraTitle(fs.stem(sourceName)) || "Louvor";
    const bufferSlides = cleanBlocks.map((block) => M.compactLyrics.rawBlockToBufferBlock(block));
    const song = {
      id: "0001",
      title: safeTitle,
      code: null,
      bpm: Number.isFinite(bpm) && bpm > 0 ? Math.round(bpm) : 60,
      source: { file: sourceName, type: sourceType, author: author || undefined },
      createdAt: U.utcNowIso(),
      forceLevita: true,
      tags: ["LEVITA", "PARTITURA"],
      compact: M.compactLyrics.buildCompactPayload(safeTitle, null, cleanBlocks, bufferSlides, null, null, COMPACT_ADD_TITLE_SLIDE),
    };
    const manifest = {
      id: fs.basename(outputDir),
      name: safeTitle,
      source: { file: sourceName, type: sourceType, hash: sourceHash, importedAt: U.utcNowIso() },
      slideSize: { unit: "text", cx: 0, cy: 0 },
      songs: [],
    };
    const fileName = await writeSong(song, songsDir, conflictPolicy);
    manifest.songs.push(manifestEntry(song, fileName, M.compactLyrics.compactSongSlideCount(song)));
    return finishCollection(outputDir, manifest, warnings, errors);
  }

  async function extractPartituraPdf(source, outputDir, conflictPolicy, sourceHash, progress) {
    const warnings = [];
    const errors = [];
    let lib;
    try {
      lib = await loadPdfJs();
    } catch {
      errors.push("Extrator de PDF indisponível nesta instalação.");
      return { status: "error", message: "missing dependencies", collection: null, warnings, errors };
    }
    let doc;
    let loadingTask = null;
    const items = [];
    const fontStyles = {};
    try {
      const base = new URL("../vendor/pdfjs/", SCRIPT_SRC).href;
      loadingTask = lib.getDocument({
        data: source.bytes.slice(),
        cMapUrl: `${base}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${base}standard_fonts/`,
        wasmUrl: `${base}wasm/`,
        iccUrl: `${base}iccs/`,
      });
      doc = await loadingTask.promise;
      const total = Math.min(doc.numPages, MAX_PARTITURA_PAGES);
      emitProgress(progress, 0, total, "Lendo partitura...");
      for (let p = 1; p <= total; p += 1) {
        if (p > 1) await yieldFrame();
        emitProgress(progress, p, total, `Lendo página ${p} de ${total}...`);
        const page = await doc.getPage(p);
        const tc = await page.getTextContent();
        if (tc.styles) {
          for (const [fk, st] of Object.entries(tc.styles)) {
            if (st && st.fontFamily && !fontStyles[fk]) fontStyles[fk] = String(st.fontFamily);
          }
        }
        for (let i = 0; i < tc.items.length && items.length < MAX_PARTITURA_ITEMS; i += 1) {
          const it = tc.items[i];
          if (!it || typeof it.str !== "string" || !it.str.trim()) continue;
          const tr = it.transform || [1, 0, 0, 12, 0, 0];
          items.push({
            str: it.str,
            x: Number(tr[4] || 0),
            y: Number(tr[5] || 0),
            w: Number(it.width || 0),
            h: Math.abs(Number(tr[3] || it.height || 10)),
            fontName: String(it.fontName || ""),
            page: p,
          });
        }
        page.cleanup();
      }
    } catch {
      errors.push("Não foi possível abrir o arquivo PDF. Verifique se não está corrompido ou protegido.");
      return { status: "error", message: "import_failed", collection: null, warnings, errors };
    } finally {
      Promise.resolve(loadingTask && loadingTask.destroy()).catch(() => {});
    }

    const { lyricBucket, blocks, warnings: navWarnings } = extractLyricsFromPdfItems(items, fontStyles);
    if (navWarnings && navWarnings.length) warnings.push(...navWarnings);
    if (!lyricBucket || !blocks.length) {
      // PDF escaneado (sem texto selecionável): importa páginas como imagem em vez de falhar.
      const fallback = await extractPdf(source, outputDir, conflictPolicy, sourceHash, "arquivo", progress, "pdf");
      fallback.warnings = [
        ...(fallback.warnings || []),
        "Este PDF parece ser escaneado (sem texto selecionável). Importado como páginas de imagem.",
      ];
      if (fallback.status === "ok") fallback.status = "warning";
      return fallback;
    }

    const title = detectPartituraTitle(items, lyricBucket, fs.stem(source.name));
    const bpm = extractPartituraBpm(items);
    return savePartituraSong(outputDir, {
      title,
      blocks,
      bpm,
      sourceName: source.name,
      sourceType: "partitura-pdf",
      sourceHash,
      conflictPolicy,
      warnings,
      errors,
    });
  }

  function groupLinesIntoBlocks(lines) {
    const blocks = [];
    let current = [];
    let chars = 0;
    const flush = () => {
      if (current.length) blocks.push(current.join("\n"));
      current = [];
      chars = 0;
    };
    for (let i = 0; i < lines.length; i += 1) {
      const line = String(lines[i] || "").trim();
      if (!line) {
        flush();
        continue;
      }
      if (SHEET_MARKER_RE.test(line.replace(/:$/, "").trim()) && current.length) flush();
      if (current.length >= SHEET_SLIDE_MAX_LINES || (chars + line.length > SHEET_SLIDE_MAX_CHARS && current.length >= 2)) {
        flush();
      }
      current.push(line);
      chars += line.length + 1;
    }
    flush();
    return blocks;
  }

  function endingMatchesPass(endingAttr, pass) {
    const tokens = String(endingAttr || "").split(/[\s,]+/).filter(Boolean);
    if (!tokens.length) return true;
    for (let i = 0; i < tokens.length; i += 1) {
      const range = /^(\d+)-(\d+)$/.exec(tokens[i]);
      if (range) {
        const lo = Number(range[1]);
        const hi = Number(range[2]);
        if (pass >= lo && pass <= hi) return true;
      } else if (tokens[i] === String(pass)) {
        return true;
      }
    }
    return false;
  }

  function unrollMusicXmlMeasures(measures) {
    const list = Array.from(measures || []);
    const order = [];
    const repeatCounts = new Map();
    const maxSteps = Math.min(5000, Math.max(500, list.length * 4));
    let repeatStart = 0;
    let pass = 1;
    let activeRepeat = false;
    let currentEnding = "";
    let idx = 0;
    let steps = 0;
    let truncated = false;
    while (idx >= 0 && idx < list.length) {
      if (steps >= maxSteps) {
        truncated = true;
        break;
      }
      steps += 1;
      const m = list[idx];
      const leftBar = m.querySelector('barline[location="left"]');
      // Em MusicXML, <barline> sem atributo location equivale a "right".
      const rightBar = m.querySelector('barline[location="right"], barline:not([location])');
      if (leftBar && leftBar.querySelector('repeat[direction="forward"]')) {
        if (repeatStart !== idx || !activeRepeat) {
          repeatStart = idx;
          pass = 1;
          activeRepeat = true;
        }
      }
      const endingStart = leftBar ? leftBar.querySelector('ending[type="start"]') : null;
      if (endingStart) {
        currentEnding = String(endingStart.getAttribute("number") || "").trim();
      }
      const skip = Boolean(currentEnding && !endingMatchesPass(currentEnding, pass));
      if (!skip) order.push(m);
      const endingStop = rightBar ? rightBar.querySelector('ending[type="stop"], ending[type="discontinue"]') : null;
      if (endingStop) {
        currentEnding = "";
        if (!activeRepeat) pass = 1;
      }
      const backward = rightBar ? rightBar.querySelector('repeat[direction="backward"]') : null;
      if (backward) {
        const times = Math.max(2, Math.min(6, Number(backward.getAttribute("times") || 2) || 2));
        const used = repeatCounts.get(idx) || 0;
        if (used < times - 1) {
          repeatCounts.set(idx, used + 1);
          pass += 1;
          activeRepeat = true;
          currentEnding = "";
          idx = repeatStart;
          continue;
        }
        // Encerrou a repetição: mantém `pass` para a casa 2./final imediata; zera ao sair dela ou no próximo forward.
        activeRepeat = false;
        repeatStart = idx + 1;
      }
      idx += 1;
    }
    return { order, truncated };
  }

  function extractMusicXmlData(xmlText, fallbackTitle) {
    if (xmlText.length > MAX_PARTITURA_XML_BYTES) {
      throw new Error("Arquivo MusicXML excede o limite permitido (16 MB).");
    }
    const xmlDoc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (xmlDoc.querySelector("parsererror")) {
      throw new Error("Arquivo MusicXML inválido.");
    }
    const textOf = (sel) => String(xmlDoc.querySelector(sel)?.textContent || "").replace(/\s+/g, " ").trim();
    const title = cleanPartituraTitle(textOf("work-title") || textOf("movement-title") || fallbackTitle);
    const author = textOf('creator[type="lyricist"]') || textOf('creator[type="composer"]');
    const soundEl = xmlDoc.querySelector("sound[tempo]");
    let tempoRaw = Number(soundEl?.getAttribute("tempo") || 0);
    if (!(tempoRaw >= 40 && tempoRaw <= 240)) {
      tempoRaw = Number(textOf("metronome > per-minute") || 0);
    }
    const bpm = Number.isFinite(tempoRaw) && tempoRaw >= 40 && tempoRaw <= 240 ? Math.round(tempoRaw) : null;

    // Seleciona a primeira parte que realmente possui letra (evita pegar piano/intro em grades corais).
    const parts = Array.from(xmlDoc.querySelectorAll("part"));
    const part = parts.find((p) => p.querySelector("note > lyric")) || parts[0] || null;
    const rawMeasures = part ? part.querySelectorAll("measure") : [];

    // Detecta saltos D.C./D.S./Coda/Fine que exigem conferência manual.
    const warnings = [];
    const navFound = new Set();
    if (xmlDoc.querySelector('sound[dacapo="yes"]')) navFound.add("D.C.");
    if (xmlDoc.querySelector("sound[dalsegno]")) navFound.add("D.S.");
    if (xmlDoc.querySelector("sound[tocoda], coda")) navFound.add("Coda");
    if (xmlDoc.querySelector("segno")) navFound.add("Segno");
    if (xmlDoc.querySelector('sound[fine="yes"]')) navFound.add("Fine");
    xmlDoc.querySelectorAll("direction words").forEach((el) => {
      const w = String(el.textContent || "").trim();
      SHEET_NAV_TEXT_RE.lastIndex = 0;
      if (SHEET_NAV_TEXT_RE.test(w)) navFound.add(w);
    });
    const unrolled = unrollMusicXmlMeasures(rawMeasures);
    if (unrolled.truncated) {
      warnings.push("A partitura MusicXML é muito longa e teve repetições limitadas por segurança. Confira os slides finais.");
    }
    if (navFound.size) {
      warnings.push(
        `A partitura MusicXML contém retornos/saltos (${[...navFound].join(", ")}). Confira a ordem dos slides antes da projeção.`
      );
    }

    const verses = new Map();
    const measures = unrolled.order;
    const partFirstLyricNote = Array.from(measures)
      .flatMap((ms) => Array.from(ms.querySelectorAll("note")))
      .find((n) => n.querySelector("lyric"));
    const partPrimaryVoice = String(partFirstLyricNote?.querySelector("voice")?.textContent || "").trim();
    for (let m = 0; m < measures.length; m += 1) {
      const notesWithLyric = Array.from(measures[m].querySelectorAll("note")).filter((n) => n.querySelector("lyric"));
      if (!notesWithLyric.length) continue;
      // Usa a voz principal da parte; se o compasso não tiver essa voz, cai para a primeira disponível.
      const hasPartVoice = partPrimaryVoice && notesWithLyric.some((n) => String(n.querySelector("voice")?.textContent || "").trim() === partPrimaryVoice);
      const primaryVoice = hasPartVoice ? partPrimaryVoice : String(notesWithLyric[0].querySelector("voice")?.textContent || "").trim();
      for (let nIdx = 0; nIdx < notesWithLyric.length; nIdx += 1) {
        const note = notesWithLyric[nIdx];
        const voice = String(note.querySelector("voice")?.textContent || "").trim();
        if (primaryVoice && voice && voice !== primaryVoice) continue;
        const lyrics = note.querySelectorAll("lyric");
        for (let i = 0; i < lyrics.length; i += 1) {
          const lyr = lyrics[i];
          const verseNum = String(lyr.getAttribute("number") || "1");
          const syllabicNodes = lyr.querySelectorAll("syllabic");
          const syllabic = String(syllabicNodes.length ? syllabicNodes[syllabicNodes.length - 1].textContent || "single" : "single").trim();
          const textNodes = Array.from(lyr.querySelectorAll("text"));
          const hasElision = Boolean(lyr.querySelector("elision"));
          const text = textNodes
            .map((tn) => String(tn.textContent || "").trim())
            .filter(Boolean)
            .join(hasElision ? " " : "");
          if (!text) continue;
          let v = verses.get(verseNum);
          if (!v) {
            v = { text: "", open: false };
            verses.set(verseNum, v);
          }
          if (!v.text) v.text = text;
          else if (v.open) v.text += text;
          else v.text += ` ${text}`;
          v.open = syllabic === "begin" || syllabic === "middle";
        }
      }
    }

    const blocks = [];
    const sortedVerses = [...verses.entries()].sort((a, b) => Number(a[0]) - Number(b[0]));
    for (let i = 0; i < sortedVerses.length; i += 1) {
      const raw = sortedVerses[i][1].text.replace(/\s+([,.;:!?…])/g, "$1").trim();
      if (!raw) continue;
      const sentences = raw.split(/(?<=[.!?;\n])\s+/).map((s) => s.trim()).filter(Boolean);
      const lines = sentences.length > 1 ? sentences : raw.split(/(?<=,)\s+/).map((s) => s.trim()).filter(Boolean);
      blocks.push(...groupLinesIntoBlocks(lines.length ? lines : [raw]));
    }
    return { title, author, bpm, blocks, warnings };
  }

  async function extractMusicXml(source, outputDir, conflictPolicy, sourceHash, progress) {
    emitProgress(progress, 0, 1, "Lendo partitura MusicXML...");
    try {
      const xmlText = new TextDecoder("utf-8").decode(source.bytes);
      const parsed = extractMusicXmlData(xmlText, fs.stem(source.name));
      return savePartituraSong(outputDir, {
        title: parsed.title,
        blocks: parsed.blocks,
        bpm: parsed.bpm,
        author: parsed.author,
        warnings: parsed.warnings || [],
        sourceName: source.name,
        sourceType: "musicxml",
        sourceHash,
        conflictPolicy,
      });
    } catch (error) {
      return {
        status: "error",
        message: "import_failed",
        collection: null,
        warnings: [],
        errors: [String(error?.message || "Não foi possível ler o arquivo MusicXML.")],
      };
    }
  }

  async function extractMxl(source, outputDir, conflictPolicy, sourceHash, progress) {
    emitProgress(progress, 0, 1, "Abrindo partitura MXL...");
    try {
      const zip = M.zip.open(source.bytes);
      let xmlEntry = "";
      if (zip.has("META-INF/container.xml")) {
        const containerText = await zip.text("META-INF/container.xml");
        const containerDoc = new DOMParser().parseFromString(containerText, "application/xml");
        let rawPath = String(containerDoc.querySelector("rootfile")?.getAttribute("full-path") || "").trim();
        try { rawPath = decodeURIComponent(rawPath); } catch {}
        xmlEntry = rawPath.replace(/^(?:\.\/|\/)+/, "");
      }
      if (!xmlEntry || !zip.has(xmlEntry)) {
        xmlEntry = zip.names().find((name) => /\.(?:musicxml|xml)$/i.test(name) && !name.startsWith("META-INF/")) || "";
      }
      if (!xmlEntry || !zip.has(xmlEntry)) throw new Error("Arquivo MXL sem partitura XML interna.");
      const xmlText = await zip.text(xmlEntry);
      if (!xmlText) throw new Error("Não foi possível extrair o XML do arquivo MXL.");
      const parsed = extractMusicXmlData(xmlText, fs.stem(source.name));
      return savePartituraSong(outputDir, {
        title: parsed.title,
        blocks: parsed.blocks,
        bpm: parsed.bpm,
        author: parsed.author,
        warnings: parsed.warnings || [],
        sourceName: source.name,
        sourceType: "mxl",
        sourceHash,
        conflictPolicy,
      });
    } catch (error) {
      return {
        status: "error",
        message: "import_failed",
        collection: null,
        warnings: [],
        errors: [String(error?.message || "Não foi possível ler o arquivo MXL.")],
      };
    }
  }

  function extractAbcData(text, fallbackTitle) {
    const rawLines = String(text || "").replace(/\r/g, "").split("\n");
    let title = "";
    let author = "";
    let bpm = null;
    const lyrics = [];
    const navFound = new Set();
    for (let i = 0; i < rawLines.length; i += 1) {
      const origTrim = rawLines[i].trim();
      if (!origTrim) {
        if (lyrics.length && lyrics[lyrics.length - 1] !== "") lyrics.push("");
        continue;
      }
      const line = origTrim.replace(/(?<!\\)%.*$/, "").trim();
      if (!line) continue;
      if (/^T:/i.test(line) && !title) title = line.slice(2).trim();
      else if (/^C:/i.test(line) && !author) author = line.slice(2).trim();
      else if (/^Q:/i.test(line) && !bpm) {
        const m = /=?\s*(\d{2,3})\s*$/.exec(line.slice(2));
        if (m) {
          const v = Number(m[1]);
          if (v >= 40 && v <= 240) bpm = v;
        }
      } else if (/^W:/.test(line)) {
        // W: maiúsculo = letra corrida (preserva hífens reais das palavras).
        const cleaned = line
          .slice(2)
          .replace(/\s{2,}/g, " ")
          .replace(/\s+([,.;:!?…])/g, "$1")
          .trim();
        if (cleaned) lyrics.push(cleaned);
      } else if (/^w:/.test(line)) {
        // w: minúsculo = sílabas alinhadas às notas.
        const cleaned = line
          .slice(2)
          .replace(/\|/g, " ")
          .replace(/~/g, " ")
          .replace(/[*_]+/g, " ")
          .replace(/([a-zA-ZÀ-ÿа-яА-ЯёЁ])-(?=[a-zA-ZÀ-ÿа-яА-ЯёЁ])/g, "$1")
          .replace(/\s*-\s*/g, "")
          .replace(/\s{2,}/g, " ")
          .replace(/\s+([,.;:!?…])/g, "$1")
          .trim();
        if (cleaned) lyrics.push(cleaned);
      } else if (!/^[A-Za-z]:/.test(line)) {
        if (/\|:|:\|/.test(line)) navFound.add("ritornello (|: :|)");
        if (/[|:\[]\s*[12](?=\s|\||$)/.test(line)) navFound.add("casas 1/2");
        SHEET_NAV_TEXT_RE.lastIndex = 0;
        const nm = SHEET_NAV_TEXT_RE.exec(line);
        if (nm) navFound.add(nm[0].trim());
      }
    }
    const warnings = navFound.size
      ? [`A partitura ABC contém sinais de repetição/retorno (${[...navFound].join(", ")}). Confira a ordem dos slides antes da projeção.`]
      : [];
    return {
      title: cleanPartituraTitle(title || fallbackTitle),
      author,
      bpm,
      blocks: groupLinesIntoBlocks(lyrics),
      warnings,
    };
  }

  async function extractAbc(source, outputDir, conflictPolicy, sourceHash, progress) {
    emitProgress(progress, 0, 1, "Lendo partitura ABC...");
    try {
      const text = new TextDecoder("utf-8").decode(source.bytes);
      const parsed = extractAbcData(text, fs.stem(source.name));
      return savePartituraSong(outputDir, {
        title: parsed.title,
        blocks: parsed.blocks,
        bpm: parsed.bpm,
        author: parsed.author,
        warnings: parsed.warnings || [],
        sourceName: source.name,
        sourceType: "abc",
        sourceHash,
        conflictPolicy,
      });
    } catch (error) {
      return {
        status: "error",
        message: "import_failed",
        collection: null,
        warnings: [],
        errors: [String(error?.message || "Não foi possível ler o arquivo ABC.")],
      };
    }
  }

  // ---------------------------------------------------------------------------
  // import_collection
  // ---------------------------------------------------------------------------
  async function findExistingCollection(outputRoot, sourceHash) {
    for (const item of await fs.list(outputRoot)) {
      if (!item.isDir || item.name.startsWith(".")) continue;
      const data = await fs.tryReadJson(fs.join(outputRoot, item.name, "collection.json"));
      if (!U.isPlainObject(data)) continue;
      const existing = String((U.isPlainObject(data.source) ? data.source.hash : "") || "");
      if (existing && existing === sourceHash) {
        return {
          id: data.id ?? item.name,
          name: data.name ?? item.name,
          path: fs.join(outputRoot, item.name),
          songs: Array.isArray(data.songs) ? data.songs.length : 0,
        };
      }
    }
    return null;
  }

  async function songJsonFiles(dir) {
    return (await fs.list(fs.join(dir, "songs"))).filter((f) => f.isFile && f.name.toLowerCase().endsWith(".json"));
  }

  async function isMatchingCollectionDir(dir, sourceName, sourceHash) {
    if (!(await fs.isDir(dir))) return false;
    const manifestPath = fs.join(dir, "collection.json");
    if (!(await fs.exists(manifestPath))) return !(await songJsonFiles(dir)).length;
    const data = await fs.tryReadJson(manifestPath);
    if (!U.isPlainObject(data)) return false;
    const src = U.isPlainObject(data.source) ? data.source : {};
    if (sourceHash && String(src.hash || "") === sourceHash) return true;
    if (sourceName && String(src.file || "").toLowerCase() === sourceName.toLowerCase()) return true;
    return false;
  }

  async function commitStagedCollection(stagingDir, targetDir) {
    // A reserva fica fora do staging: uma falha na restauração não pode
    // levar a limpeza automática a apagar a única cópia restante.
    const backup = fs.join(fs.dirname(targetDir), ".backup_" + U.uuidHex(12));
    const moves = [];
    async function move(from, to) {
      await fs.rename(from, to);
      moves.push([from, to]);
    }
    let restored = true;
    try {
      // Preservar arquivos do usuário e imagens antigas. O nome de cada
      // imagem importada já contém o hash de seu conteúdo.
      for (const image of await fs.list(fs.join(stagingDir, "images"))) {
        const to = fs.join(targetDir, "images", image.name);
        if (image.isFile && !(await fs.exists(to))) await move(fs.join(stagingDir, "images", image.name), to);
      }
      const songs = await songJsonFiles(stagingDir);
      if (!songs.length) throw new Error("Coletânea incompleta.");
      for (const file of await songJsonFiles(targetDir)) {
        await move(fs.join(targetDir, "songs", file.name), fs.join(backup, "songs", file.name));
      }
      for (const file of songs) {
        await move(fs.join(stagingDir, "songs", file.name), fs.join(targetDir, "songs", file.name));
      }
      const target = fs.join(targetDir, "collection.json");
      const staged = fs.join(stagingDir, "collection.json");
      if (await fs.isFile(target)) await move(target, fs.join(backup, "collection.json"));
      await move(staged, target);
    } catch (error) {
      for (const [from, to] of moves.reverse()) {
        try {
          await fs.rename(to, from);
        } catch {
          restored = false;
        }
      }
      if (!restored) throw new Error("Falha ao restaurar coletânea. Reserva em " + backup, { cause: error });
      throw error;
    } finally {
      if (restored) await fs.remove(backup, { recursive: true }).catch(() => {});
      fs.invalidate();
    }
  }

  async function importCollection(source, outputRoot, { conflictPolicy = "version", mode = "coletanea", progress = null } = {}) {
    if (!source || !source.bytes) {
      return { status: "error", message: "file not found", collection: null, warnings: [], errors: ["Arquivo de origem não encontrado."] };
    }
    await fs.mkdir(outputRoot);
    const sourceHash = await hashBytes(source.bytes);
    const existing = await findExistingCollection(outputRoot, sourceHash);
    if (existing && conflictPolicy !== "replace") {
      return { status: "ok", message: "already imported", collection: existing, warnings: [], errors: [] };
    }
    const baseSlug = collectionSlug(fs.stem(source.name));
    let collectionDir;
    let existedBefore;
    if (conflictPolicy === "replace" && existing && existing.path) {
      collectionDir = existing.path;
      existedBefore = await fs.exists(collectionDir);
    } else {
      collectionDir = fs.join(outputRoot, baseSlug);
      existedBefore = await fs.exists(collectionDir);
      if (existedBefore && !(conflictPolicy === "replace" && (await isMatchingCollectionDir(collectionDir, source.name, sourceHash)))) {
        collectionDir = fs.join(outputRoot, `${baseSlug}_${U.utcTimestamp()}`);
        existedBefore = await fs.exists(collectionDir);
      }
    }
    const ext = fs.extname(source.name);
    const useStaging = ext === ".pptx" || Boolean(existedBefore && conflictPolicy === "replace");
    const stagingParent = useStaging ? fs.join(outputRoot, `.staging_${U.uuidHex(8)}`) : null;
    const workingDir = useStaging ? fs.join(stagingParent, fs.basename(collectionDir)) : collectionDir;
    await fs.mkdir(workingDir);

    let result = null;
    try {
      if (ext === ".pptx") result = await extractPptx(source, workingDir, conflictPolicy, sourceHash, mode, progress);
      else if (ext === ".pdf" && mode === "partitura") result = await extractPartituraPdf(source, workingDir, conflictPolicy, sourceHash, progress);
      else if (ext === ".pdf") result = await extractPdf(source, workingDir, conflictPolicy, sourceHash, mode, progress);
      else if (ext === ".musicxml" || ext === ".xml") result = await extractMusicXml(source, workingDir, conflictPolicy, sourceHash, progress);
      else if (ext === ".mxl") result = await extractMxl(source, workingDir, conflictPolicy, sourceHash, progress);
      else if (ext === ".abc") result = await extractAbc(source, workingDir, conflictPolicy, sourceHash, progress);
      else if (ext === ".odp") result = await extractOdp(source, workingDir, conflictPolicy, sourceHash, mode, progress);
      else {
        result = {
          status: "error",
          message: "unsupported",
          collection: null,
          warnings: [],
          errors: [`Formato de arquivo não suportado: ${ext}. Use PPTX, ODP, PDF, MusicXML, MXL, ou ABC.`],
        };
      }
      if (useStaging && result) {
        const count = py.int(Number((result.collection || {}).songs || 0));
        if (result.errors?.length || result.status === "error" || !count) {
          const errors = result.errors?.length ? result.errors : ["Nenhum louvor válido foi encontrado."];
          return { ...result, status: "error", message: "import_failed", collection: null, errors };
        }
        if (existedBefore) await commitStagedCollection(workingDir, collectionDir);
        else await fs.rename(workingDir, collectionDir);
        result.collection.path = collectionDir;
        if (result.warnings?.length) result.status = "warning";
      }
    } finally {
      if (stagingParent) await fs.remove(stagingParent, { recursive: true }).catch(() => {});
      if (!useStaging && !existedBefore && (!result || (result.status === "error" && !(result.collection || {}).songs))) {
        const hasManifest = await fs.exists(fs.join(collectionDir, "collection.json"));
        const hasSongs = (await songJsonFiles(collectionDir)).length > 0;
        if (!hasManifest && !hasSongs) await fs.remove(collectionDir, { recursive: true }).catch(() => {});
      }
    }
    return result;
  }

  M.importadores = {
    importCollection,
    readPptxPresentation,
    // expostos para testes de equivalência
    _internos: {
      parseSlide,
      detectSongTitle,
      isIndexSlide,
      isEndSlide,
      detectRepeatMarker,
      extractLyricsFromPdfItems,
      detectPartituraTitle,
      extractPartituraBpm,
      extractMusicXmlData,
      extractAbcData,
      py,
    },
  };
})();
