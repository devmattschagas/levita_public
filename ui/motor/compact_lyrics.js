/*
 * Motor do Levita — formato compacto interno de letras em slides.
 *
 * Regras de destaque suportadas nos slides de texto:
 *   - "/" "\" "*" quebram a linha e destacam o trecho em itálico amarelo.
 *   - "(" mantém o caractere e destaca o resto da linha em itálico amarelo.
 *   - Linhas de "coro" e "cantar + número" ficam em amarelo.
 *   - Tags de cor inline são preservadas na renderização.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const { clone, isPlainObject, orderedEntries, htmlEscape, htmlUnescape } = M.util;
  const clonePlain = (M.songStorage && M.songStorage.clonePlain) || clone;
  const hasOwn = Object.prototype.hasOwnProperty;

  // \b do Python entende letras Unicode; em JS usamos lookarounds equivalentes.
  const W = "[\\p{L}\\p{N}_]";
  const B_START = `(?<!${W})`;
  const B_END = `(?!${W})`;

  const HIGHLIGHT_PREFIXES = ["/", "(", "\\", "*"];
  const HIGHLIGHT_PATTERNS = [
    new RegExp(`^\\s*\\d+\\s*[xX]${B_END}`, "u"),
    new RegExp(`^\\s*cantar${B_END}.*${B_START}\\d+\\s*[xX]${B_END}`, "iu"),
  ];
  const CHORUS_PATTERN = new RegExp(`^\\s*(?:coro|estribillo|refr[aã]o|припев|chorus)${B_END}`, "iu");
  const CANTAR_WITH_NUMBER = new RegExp(
    `^\\s*(?:cantar|repetir|repete|повтор${W}*|repeat)${B_END}.*${B_START}\\d+${B_END}`,
    "iu",
  );
  const HIGHLIGHT_TAG_RE = /^\s*(?:\[yellow\]|\{yellow\}|<yellow>|\[amarelo\]|\{amarelo\}|<amarelo>)\s*/iu;
  // O prefixo de cor \\cRRGGBB pode vir depois de um espaço ou iniciar a linha.
  const BREAK_MARKER_RE = /(?:^|\s)(?!\\\\c[0-9a-f]{6})[/\\*]\s*/iu;
  const COLOR_NAMES = "amarelo|yellow|branco|white|preto|black|vermelho|red|azul|blue|verde|green";
  const INLINE_TAG_TRIGGER_RE = /[[{<§\\]/;
  const COLOR_PATTERNS_BY_CHAR = {
    "[": [
      [/^\[(?:color|cor)\s*[:=]\s*#?([0-9A-Fa-f]{6})\]/i, "hex"],
      [new RegExp(`^\\[(${COLOR_NAMES})\\]`, "i"), "name"],
    ],
    "{": [
      [/^\{(?:color|cor)\s*[:=]\s*#?([0-9A-Fa-f]{6})\}/i, "hex"],
      [new RegExp(`^\\{(${COLOR_NAMES})\\}`, "i"), "name"],
    ],
    "<": [
      [/^<(?:color|cor)\s*[:=]\s*#?([0-9A-Fa-f]{6})>/i, "hex"],
      [new RegExp(`^<(${COLOR_NAMES})>`, "i"), "name"],
    ],
    "§": [[/^§([0-9A-Fa-f]{6})/, "hex"]],
    "\\": [[/^\\\\c([0-9A-Fa-f]{6})/i, "hex"]],
  };
  const BUFFER_TAG_RE = /<(\/?)(amarelo|yellow|i|b|u|cor|color)(?:\s*[:=]\s*([^>]+))?>/gi;
  const HEX6_RE = /^#[0-9A-F]{6}$/;
  const LEADING_WS_RE = /^\s+/;
  const BLANK_LINE_SPLIT_RE = /\n\s*\n+/;
  const WS_SPLIT_RE = /\s+/;
  const CR_LF_RE = /\r\n?/g;
  const EXPLICIT_ROLES = new Set(["lyrics", "text", "body", "verse"]);
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const COMPACT_SKIP_KEYS = new Set(["lyrics", "slides", "assetBase", "collectionId"]);
  const COMPACT_ORDERED_KEYS = [
    "id", "title", "code", "format", "createdAt", "updatedAt", "source",
    "meta", "bpm", "slideSize", "forceLevita", "tags",
  ];
  const COLOR_TAG_NAMES = new Set(["amarelo", "yellow", "cor", "color"]);
  const NAMED_COLORS = {
    amarelo: "#FFFF00",
    yellow: "#FFFF00",
    branco: "#FFFFFF",
    white: "#FFFFFF",
    preto: "#000000",
    black: "#000000",
    vermelho: "#FF0000",
    red: "#FF0000",
    azul: "#0000FF",
    blue: "#0000FF",
    verde: "#00FF00",
    green: "#00FF00",
  };
  const MAX_EQ_DEPTH = 16;

  const solid = (color, alpha = 1.0) => {
    let c = String(color).trim();
    if (!c.startsWith("#")) c = `#${c}`;
    return { type: "solid", color: c.toUpperCase(), alpha: Number(alpha), scheme: null };
  };
  const YELLOW = () => solid("#FFFF00", 1.0);

  // Igualdade estrutural direta sem JSON.stringify/sortKeys (zero alocação).
  function sameStyle(a, b, depth = 0) {
    if (a === b) return true;
    if (depth > MAX_EQ_DEPTH || typeof a !== typeof b || a === null || b === null) return false;
    if (typeof a !== "object") return false;
    const aArr = Array.isArray(a);
    if (aArr !== Array.isArray(b)) return false;
    if (aArr) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (!sameStyle(a[i], b[i], depth + 1)) return false;
      }
      return true;
    }
    let countA = 0;
    for (const key in a) {
      if (!hasOwn.call(a, key)) continue;
      countA += 1;
      if (!hasOwn.call(b, key) || !sameStyle(a[key], b[key], depth + 1)) return false;
    }
    let countB = 0;
    for (const key in b) {
      if (hasOwn.call(b, key)) countB += 1;
    }
    return countA === countB;
  }

  function isHighlightLine(line) {
    const stripped = String(line || "").replace(LEADING_WS_RE, "");
    if (!stripped) return false;
    const first = stripped[0];
    if (first === "/" || first === "(" || first === "\\" || first === "*") return true;
    if (CHORUS_PATTERN.test(stripped) || CANTAR_WITH_NUMBER.test(stripped)) return true;
    for (let i = 0; i < HIGHLIGHT_PATTERNS.length; i += 1) {
      if (HIGHLIGHT_PATTERNS[i].test(stripped)) return true;
    }
    return HIGHLIGHT_TAG_RE.test(stripped);
  }

  function extractColorTagAt(source, index) {
    const patterns = COLOR_PATTERNS_BY_CHAR[source[index]];
    if (!patterns) return null;
    const fragment = source.slice(index);
    for (let i = 0; i < patterns.length; i += 1) {
      const [pattern, type] = patterns[i];
      const match = pattern.exec(fragment);
      if (!match) continue;
      let color;
      if (type === "hex") color = solid(match[1], 1.0);
      else {
        const value = NAMED_COLORS[String(match[1] || "").trim().toLowerCase()];
        if (!value) continue;
        color = solid(value, 1.0);
      }
      return [match[0].length, color];
    }
    return null;
  }

  function parseInlineRuns(text, baseStyle) {
    const source = text ?? "";
    if (!source) return [];
    // Caminho rápido: maioria das linhas não tem tags de cor embutidas.
    if (!INLINE_TAG_TRIGGER_RE.test(source)) {
      return [{ text: source, style: { ...baseStyle } }];
    }
    let current = { ...baseStyle };
    const runs = [];
    let index = 0;
    let runStart = 0;
    const len = source.length;
    while (index < len) {
      const ch = source[index];
      if (ch === "[" || ch === "{" || ch === "<" || ch === "§" || ch === "\\") {
        const info = extractColorTagAt(source, index);
        if (info) {
          if (index > runStart) runs.push({ text: source.slice(runStart, index), style: { ...current } });
          current = { ...current, color: info[1] };
          index += info[0];
          runStart = index;
          continue;
        }
      }
      index += 1;
    }
    if (len > runStart) runs.push({ text: source.slice(runStart), style: { ...current } });
    return runs;
  }

  function splitMarkerLines(line) {
    if (line === null || line === undefined) return [];
    const str = String(line);
    const chunks = str.split(BREAK_MARKER_RE);
    if (chunks.length <= 1) {
      const text = str.trim();
      return text ? [[text, {}]] : [];
    }
    const result = [];
    const first = chunks[0].trim();
    if (first) result.push([first, {}]);
    for (let i = 1; i < chunks.length; i += 1) {
      const text = chunks[i].trim();
      if (text) result.push([text, { italic: true, color: YELLOW() }]);
    }
    return result;
  }

  function computeLineStyle(text) {
    const style = {};
    const raw = String(text || "");
    const stripped = raw.replace(HIGHLIGHT_TAG_RE, "").trim();
    if (!stripped) return style;
    if (CHORUS_PATTERN.test(stripped) || HIGHLIGHT_TAG_RE.test(raw)) style.color = YELLOW();
    if (CANTAR_WITH_NUMBER.test(stripped)) {
      style.color = YELLOW();
      style.italic = true;
    }
    for (let i = 0; i < HIGHLIGHT_PATTERNS.length; i += 1) {
      if (HIGHLIGHT_PATTERNS[i].test(stripped)) {
        style.color = YELLOW();
        style.italic = true;
        break;
      }
    }
    return style;
  }

  function buildRunsForLine(text, baseStyle) {
    const line = String(text || "").replace(HIGHLIGHT_TAG_RE, "").trim();
    if (!line) return [];
    const markerIndex = line.indexOf("(");
    if (markerIndex < 0) return parseInlineRuns(line, baseStyle);
    const runs = [];
    if (markerIndex > 0) {
      const prefixRuns = parseInlineRuns(line.slice(0, markerIndex), baseStyle);
      for (let i = 0; i < prefixRuns.length; i += 1) runs.push(prefixRuns[i]);
    }
    const suffixStyle = { ...baseStyle, italic: true, color: YELLOW() };
    const suffixRuns = parseInlineRuns(line.slice(markerIndex), suffixStyle);
    for (let i = 0; i < suffixRuns.length; i += 1) runs.push(suffixRuns[i]);
    return runs;
  }

  const normalizeMultiline = (text) => {
    const str = String(text || "");
    return str.includes("\r") ? str.replace(CR_LF_RE, "\n") : str;
  };

  function splitLyricsBlocks(lyrics) {
    const normalized = normalizeMultiline(lyrics).trim();
    const parts = normalized.split(BLANK_LINE_SPLIT_RE);
    const blocks = [];
    for (let i = 0; i < parts.length; i += 1) {
      const trimmed = parts[i].trim();
      if (trimmed) blocks.push(trimmed);
    }
    if (!blocks.length && normalized) return [normalized];
    return blocks;
  }

  function mergeAdjacentRuns(runs) {
    const merged = [];
    for (let i = 0; i < runs.length; i += 1) {
      const run = runs[i];
      const text = typeof run.text === "string" ? run.text : String(run.text || "");
      if (!text) continue;
      const style = run.style || {};
      const last = merged.length ? merged[merged.length - 1] : null;
      if (last && sameStyle(last.style, style)) {
        last.text += text;
        continue;
      }
      merged.push({ text, style: { ...style } });
    }
    return merged;
  }

  function styleColorHex(style) {
    if (!isPlainObject(style)) return null;
    const color = style.color;
    if (isPlainObject(color)) {
      const value = String(color.color || "").trim().toUpperCase();
      if (HEX6_RE.test(value)) return value;
    } else if (typeof color === "string") {
      let value = color.trim().toUpperCase();
      if (!value.startsWith("#")) value = `#${value}`;
      if (HEX6_RE.test(value)) return value;
    }
    return null;
  }

  function wrapStyledText(style, escapedText) {
    const color = styleColorHex(style);
    let open = "";
    let close = "";
    if (color === "#FFFF00") {
      open = "<amarelo>";
      close = "</amarelo>";
    } else if (color) {
      open = `<cor=${color}>`;
      close = "</cor>";
    }
    if (style.bold) {
      open += "<b>";
      close = `</b>${close}`;
    }
    if (style.italic) {
      open += "<i>";
      close = `</i>${close}`;
    }
    if (style.underline) {
      open += "<u>";
      close = `</u>${close}`;
    }
    return open ? `${open}${escapedText}${close}` : escapedText;
  }

  function runsToBufferLine(runs) {
    const merged = mergeAdjacentRuns(runs);
    let out = "";
    for (let i = 0; i < merged.length; i += 1) {
      const run = merged[i];
      const text = htmlEscape(run.text);
      if (text) out += wrapStyledText(run.style, text);
    }
    return out.trim();
  }

  function bufferColorToHex(tag, value) {
    const lower = String(tag || "").trim().toLowerCase();
    if (lower === "amarelo" || lower === "yellow") return "#FFFF00";
    let raw = String(value || "").trim().toUpperCase();
    if (!raw) return null;
    if (!raw.startsWith("#")) raw = `#${raw}`;
    return HEX6_RE.test(raw) ? raw : null;
  }

  function parseBufferLine(line) {
    const source = String(line || "");
    if (!source) return [];
    if (!source.includes("<")) {
      const plain = htmlUnescape(source);
      return plain ? [{ text: plain, style: {} }] : [];
    }
    const runs = [];
    let italic = 0;
    let bold = 0;
    let underline = 0;
    const colors = [null];
    let cursor = 0;
    const current = () => {
      const style = {};
      if (bold > 0) style.bold = true;
      if (italic > 0) style.italic = true;
      if (underline > 0) style.underline = true;
      const color = colors[colors.length - 1];
      if (color) style.color = solid(color, 1.0);
      return style;
    };
    BUFFER_TAG_RE.lastIndex = 0;
    let match;
    while ((match = BUFFER_TAG_RE.exec(source)) !== null) {
      if (match.index > cursor) {
        const chunk = htmlUnescape(source.slice(cursor, match.index));
        if (chunk) runs.push({ text: chunk, style: current() });
      }
      const closing = Boolean(match[1]);
      const tag = String(match[2] || "").toLowerCase();
      if (closing) {
        if (tag === "i" && italic > 0) italic -= 1;
        else if (tag === "b" && bold > 0) bold -= 1;
        else if (tag === "u" && underline > 0) underline -= 1;
        else if (COLOR_TAG_NAMES.has(tag) && colors.length > 1) colors.pop();
      } else if (tag === "i") italic += 1;
      else if (tag === "b") bold += 1;
      else if (tag === "u") underline += 1;
      else if (COLOR_TAG_NAMES.has(tag)) {
        colors.push(bufferColorToHex(tag, match[3]) || colors[colors.length - 1]);
      }
      cursor = match.index + match[0].length;
    }
    const tail = htmlUnescape(source.slice(cursor));
    if (tail) runs.push({ text: tail, style: current() });
    return mergeAdjacentRuns(runs);
  }

  function joinRunText(runs) {
    let out = "";
    for (let i = 0; i < runs.length; i += 1) {
      if (runs[i].text) out += runs[i].text;
    }
    return out.trim();
  }

  function paragraphsFromRawBlock(block) {
    const paragraphs = [];
    const lines = [];
    const rawLines = normalizeMultiline(block).split("\n");
    for (let i = 0; i < rawLines.length; i += 1) {
      const parts = splitMarkerLines(rawLines[i]);
      for (let j = 0; j < parts.length; j += 1) {
        const [parsed, markerStyle] = parts[j];
        const baseStyle = { ...markerStyle, ...computeLineStyle(parsed) };
        const runs = mergeAdjacentRuns(buildRunsForLine(parsed, baseStyle));
        const display = joinRunText(runs);
        if (!display) continue;
        lines.push(display);
        paragraphs.push({ text: display, align: "l", runs });
      }
    }
    return [paragraphs, lines];
  }

  function paragraphsFromBufferBlock(bufferBlock) {
    const paragraphs = [];
    const lines = [];
    const rawLines = normalizeMultiline(bufferBlock).split("\n");
    for (let i = 0; i < rawLines.length; i += 1) {
      const runs = parseBufferLine(rawLines[i]);
      const display = joinRunText(runs);
      if (!display) continue;
      lines.push(display);
      paragraphs.push({ text: display, align: "l", runs });
    }
    return [paragraphs, lines];
  }

  function rawBlockToBufferBlock(block) {
    const [paragraphs] = paragraphsFromRawBlock(block);
    const out = new Array(paragraphs.length);
    for (let i = 0; i < paragraphs.length; i += 1) out[i] = runsToBufferLine(paragraphs[i].runs || []);
    return out.join("\n").trim();
  }

  function makeTextSlide(name, paragraphs, lines, background = null) {
    const plain = lines.join("\n").trim();
    return {
      name,
      background: background ?? null,
      transition: null,
      timing: null,
      objects: [{ type: "text", meta: { textRole: "lyrics" }, plainText: plain, text: { text: plain, paragraphs } }],
      plainText: plain,
    };
  }

  function makeCompiledTextSlide(index, rawBlock, bufferBlock, background = null) {
    let [paragraphs, lines] = paragraphsFromBufferBlock(bufferBlock);
    if (!lines.length) [paragraphs, lines] = paragraphsFromRawBlock(rawBlock);
    return makeTextSlide(`text_${M.util.pad(index)}.txt`, paragraphs, lines, background);
  }

  function makeTitleSlide(title, subtitle = null, background = null) {
    const cleanTitle = String(title || "").trim();
    const lines = cleanTitle ? [cleanTitle] : [];
    if (subtitle) {
      const sub = String(subtitle).trim();
      if (sub) lines.push(sub);
    }
    const plain = lines.join("\n").trim();
    const paragraphs = new Array(lines.length);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const runStyle = i === 0 && line ? { color: YELLOW() } : {};
      paragraphs[i] = { text: line, align: "c", runs: [{ text: line, style: runStyle }] };
    }
    return {
      name: "title.txt",
      background: background ?? null,
      transition: null,
      timing: null,
      objects: [{ type: "text", plainText: plain, text: { text: plain, paragraphs } }],
      plainText: plain,
    };
  }

  function lyricsToTextSlides(lyrics, background = null) {
    const blocks = splitLyricsBlocks(lyrics);
    const slides = new Array(blocks.length);
    for (let i = 0; i < blocks.length; i += 1) {
      const [paragraphs, lines] = paragraphsFromRawBlock(blocks[i]);
      slides[i] = makeTextSlide(`text_${M.util.pad(i + 1)}.txt`, paragraphs, lines, background);
    }
    return slides;
  }

  function iterSlideMap(raw) {
    if (isPlainObject(raw)) {
      const ordered = orderedEntries(raw);
      for (let i = 0; i < ordered.length; i += 1) ordered[i][1] = String(ordered[i][1] ?? "");
      return ordered;
    }
    if (Array.isArray(raw)) {
      const out = new Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) out[i] = [String(i + 1), String(raw[i] ?? "")];
      return out;
    }
    return [];
  }

  function textObjectRole(obj) {
    const meta = isPlainObject(obj) ? obj.meta : null;
    if (isPlainObject(meta)) return String(meta.textRole || meta.role || meta.themeRole || "").trim().toLowerCase();
    return "";
  }

  function textObjectArea(obj) {
    const bounds = isPlainObject(obj) ? obj.bounds : null;
    if (!isPlainObject(bounds)) return 0;
    return Math.max(0, Math.trunc(Number(bounds.cx) || 0)) * Math.max(0, Math.trunc(Number(bounds.cy) || 0));
  }

  function extractTextObject(slide) {
    const objs = Array.isArray(slide.objects) ? slide.objects : null;
    if (!objs || !objs.length) return null;
    const textObjects = [];
    const nonTitle = [];
    for (let i = 0; i < objs.length; i += 1) {
      const obj = objs[i];
      if (!isPlainObject(obj) || obj.type !== "text") continue;
      const role = textObjectRole(obj);
      if (EXPLICIT_ROLES.has(role)) return obj;
      textObjects.push(obj);
      if (!role.includes("title") && !role.includes("band")) nonTitle.push(obj);
    }
    if (!textObjects.length) return null;
    const pool = nonTitle.length ? nonTitle : textObjects;
    if (pool.length === 1) return pool[0];
    // sort(reverse=True) do Python é estável: mantém a ordem original nos empates.
    let best = pool[0];
    let bestArea = textObjectArea(best);
    for (let i = 1; i < pool.length; i += 1) {
      const area = textObjectArea(pool[i]);
      if (area > bestArea) {
        bestArea = area;
        best = pool[i];
      }
    }
    return best;
  }

  function slideToBlocks(slide) {
    const textObj = extractTextObject(isPlainObject(slide) ? slide : {});
    const payload = isPlainObject(textObj) ? textObj.text : null;
    const paragraphs = isPlainObject(payload) ? payload.paragraphs : null;
    let rawLines = [];
    let bufferLines = [];
    if (Array.isArray(paragraphs) && paragraphs.length) {
      for (let i = 0; i < paragraphs.length; i += 1) {
        const paragraph = paragraphs[i];
        if (!isPlainObject(paragraph)) continue;
        const runs = paragraph.runs;
        if (Array.isArray(runs) && runs.length) {
          const cleanRuns = [];
          for (let r = 0; r < runs.length; r += 1) {
            const run = runs[r];
            if (isPlainObject(run)) cleanRuns.push({ text: typeof run.text === "string" ? run.text : String(run.text || ""), style: run.style || {} });
          }
          const merged = mergeAdjacentRuns(cleanRuns);
          const plainLine = joinRunText(merged);
          if (plainLine) {
            let exactLine = "";
            for (let m = 0; m < merged.length; m += 1) exactLine += merged[m].text;
            rawLines.push(exactLine);
            bufferLines.push(runsToBufferLine(merged));
            continue;
          }
        }
        const plainLine = String(paragraph.text || "").trim();
        if (plainLine) {
          rawLines.push(plainLine);
          bufferLines.push(htmlEscape(plainLine));
        }
      }
    }
    if (!rawLines.length) {
      const plain = String((slide || {}).plainText || "").trim();
      if (plain) {
        rawLines = plain.split("\n");
        bufferLines = rawLines.map(htmlEscape);
      }
    }
    return [rawLines.join("\n").trim(), bufferLines.join("\n").trim()];
  }

  function buildCompactPayload(title, code, rawSlides, bufferSlides, bodyBackground, titleBackground, titleSlide) {
    const payload = {
      version: 2,
      rawSlides: {},
      bufferSlides: {},
      render: {
        titleSlide: Boolean(titleSlide),
        bodyBackground: bodyBackground ?? null,
        titleBackground: titleBackground ?? null,
      },
    };
    if (title) payload.title = title;
    if (code) payload.subtitle = code;
    for (let i = 0; i < rawSlides.length; i += 1) payload.rawSlides[String(i + 1)] = rawSlides[i];
    for (let i = 0; i < bufferSlides.length; i += 1) payload.bufferSlides[String(i + 1)] = bufferSlides[i];
    return payload;
  }

  function isCompactSong(song) {
    if (!isPlainObject(song)) return false;
    const source = song.source;
    if (isPlainObject(source)) {
      const format = String(source.format || source.type || "").trim().toLowerCase();
      if (format === "compact") return true;
    }
    return String(song.format || "").trim().toLowerCase() === "compact" || isPlainObject(song.compact);
  }

  function compactSongSlideCount(song) {
    if (Array.isArray(song.slides) && song.slides.length) return song.slides.length;
    const compact = song.compact;
    if (!isPlainObject(compact)) return 0;
    let count = iterSlideMap(compact.rawSlides || compact.bufferSlides).length;
    if (isPlainObject(compact.render) && compact.render.titleSlide) count += 1;
    return count;
  }

  function inflateCompactSong(song, options = null) {
    if (!isCompactSong(song)) return song;
    const compact = song.compact;
    if (!isPlainObject(compact)) return song;
    const rawBlocks = iterSlideMap(compact.rawSlides);
    const bufferPairs = iterSlideMap(compact.bufferSlides);
    const bufferMap = new Map(bufferPairs);
    if (!rawBlocks.length && !bufferMap.size) return song;

    const dropCompact = Boolean(options && options.dropCompact);
    const inflated = {};
    for (const key in song) {
      if (!hasOwn.call(song, key) || FORBIDDEN_KEYS.has(key)) continue;
      if (dropCompact && key === "compact") continue;
      inflated[key] = clonePlain(song[key]);
    }
    const render = isPlainObject(compact.render) ? compact.render : {};
    const slides = [];
    if (render.titleSlide) {
      const title = String(inflated.title || compact.title || "").trim();
      let subtitle = compact.subtitle;
      if (subtitle === undefined || subtitle === null) subtitle = inflated.code;
      slides.push(makeTitleSlide(title, subtitle, render.titleBackground));
    }
    const sourceBlocks = rawBlocks.length ? rawBlocks : bufferPairs;
    const lyricsBlocks = [];
    for (let i = 0; i < sourceBlocks.length; i += 1) {
      const [key, rawBlock] = sourceBlocks[i];
      const rawText = rawBlocks.length ? rawBlock : "";
      const bufferBlock = bufferMap.get(key) || "";
      slides.push(makeCompiledTextSlide(i + 1, rawText, bufferBlock, render.bodyBackground));
      if (rawText) lyricsBlocks.push(rawText);
      else if (bufferBlock) {
        const [, lines] = paragraphsFromBufferBlock(bufferBlock);
        if (lines.length) {
          const joined = lines.join("\n").trim();
          if (joined) lyricsBlocks.push(joined);
        }
      }
    }
    inflated.format = "compact";
    if (isPlainObject(inflated.source)) inflated.source.format = "compact";
    inflated.slides = slides;
    inflated.lyrics = lyricsBlocks.join("\n\n").trim();
    return inflated;
  }

  function compactLyricsSong(song) {
    if (!isCompactSong(song)) return song;
    const compactSong = {};
    for (let i = 0; i < COMPACT_ORDERED_KEYS.length; i += 1) {
      const key = COMPACT_ORDERED_KEYS[i];
      if (hasOwn.call(song, key) && !COMPACT_SKIP_KEYS.has(key)) compactSong[key] = clonePlain(song[key]);
    }
    for (const key in song) {
      if (!hasOwn.call(song, key) || FORBIDDEN_KEYS.has(key)) continue;
      if (COMPACT_SKIP_KEYS.has(key) || hasOwn.call(compactSong, key) || key === "compact") continue;
      compactSong[key] = clonePlain(song[key]);
    }
    let source = compactSong.source;
    if (!isPlainObject(source)) source = {};
    source.format = "compact";
    compactSong.source = source;
    compactSong.format = "compact";

    const existing = isPlainObject(song.compact) ? song.compact : {};
    const render = isPlainObject(existing.render) ? existing.render : {};
    const titleSlide = Boolean(render.titleSlide);
    let titleBackground = render.titleBackground;
    let bodyBackground = render.bodyBackground;

    let rawSlides = [];
    let bufferSlides = [];
    if (Array.isArray(song.slides) && song.slides.length) {
      let contentStart = 0;
      const content = [];
      for (let i = 0; i < song.slides.length; i += 1) {
        if (isPlainObject(song.slides[i])) content.push(song.slides[i]);
      }
      if (titleSlide && content.length) {
        titleBackground = content[0].background;
        contentStart = 1;
      }
      if (contentStart < content.length) bodyBackground = content[contentStart].background;
      for (let i = contentStart; i < content.length; i += 1) {
        const [rawBlock, bufferBlock] = slideToBlocks(content[i]);
        if (rawBlock || bufferBlock) {
          rawSlides.push(rawBlock);
          bufferSlides.push(bufferBlock || htmlEscape(rawBlock));
        }
      }
    } else {
      rawSlides = iterSlideMap(existing.rawSlides).map((pair) => pair[1]);
      bufferSlides = iterSlideMap(existing.bufferSlides).map((pair) => pair[1]);
      if (!bufferSlides.length && rawSlides.length) bufferSlides = rawSlides.map(rawBlockToBufferBlock);
      if (!rawSlides.length) {
        rawSlides = splitLyricsBlocks(String(song.lyrics || ""));
        bufferSlides = rawSlides.map(rawBlockToBufferBlock);
      }
    }
    compactSong.compact = buildCompactPayload(
      String(compactSong.title || ""),
      compactSong.code,
      rawSlides,
      bufferSlides,
      bodyBackground,
      titleBackground,
      titleSlide,
    );
    return compactSong;
  }

  M.compactLyrics = {
    solid,
    isHighlightLine,
    splitLyricsBlocks,
    paragraphsFromRawBlock,
    paragraphsFromBufferBlock,
    rawBlockToBufferBlock,
    runsToBufferLine,
    makeTextSlide,
    makeTitleSlide,
    lyricsToTextSlides,
    iterSlideMap,
    isCompactSong,
    compactSongSlideCount,
    inflateCompactSong,
    compactLyricsSong,
    buildCompactPayload,
  };
})();
