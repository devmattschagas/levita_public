/*
 * Motor do Levita — formato compacto de slides (porte de importers/song_storage.py).
 *
 * Louvores importados de PPTX/PDF/ODP ou editados no Levita ficam gravados em
 * "compactSlides"; ao abrir, são expandidos para a lista "slides" usada pela interface.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const { clone, isPlainObject, orderedEntries } = M.util;

  const hasOwn = Object.prototype.hasOwnProperty;
  const TOKEN_RE = /\{\{(text|image|shape):([A-Za-z0-9_:-]+)\}\}/g;
  const EDGE_NEWLINES_RE = /^\n+|\n+$/g;
  const LINE_SPLIT_RE = /\r\n|\r|\n/;
  const MULTI_OR_TRAILING_SPACE_RE = /\t|[ \u00a0]{3,}|[ \u00a0]+$/;
  const CHORUS_CUE_RE = /^(?:coro|refrão|chorus|estribillo|припев)\s*:?$/iu;
  const SPACE_SPLIT_RE = /([ \u00a0\t]+|\n)/;
  const WS_COLLAPSE_RE = /\s+/g;
  const WS_TEST_RE = /\s/;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const MAX_CLONE_DEPTH = 24;
  const PARAGRAPH_META_KEYS = ["align", "style", "lineSpacing", "spaceBefore", "spaceAfter"];
  const OPTIONAL_KEYS = ["role", "repeat", "shape", "shadow", "meta", "animation", "animations"];
  const EMU_PER_PT = 12700;

  // Cópia estrutural rápida para objetos JSON (muito mais rápida que structuredClone
  // em centenas/milhares de estilos, bounds e shapes de um PPTX grande).
  function clonePlain(value, depth = 0) {
    if (value === undefined || value === null || typeof value !== "object") return value;
    if (depth > MAX_CLONE_DEPTH) return clone(value);
    if (Array.isArray(value)) {
      const len = value.length;
      const out = new Array(len);
      for (let i = 0; i < len; i += 1) {
        const item = value[i];
        out[i] = item !== null && typeof item === "object" ? clonePlain(item, depth + 1) : item;
      }
      return out;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return clone(value);
    const out = {};
    for (const key in value) {
      if (!hasOwn.call(value, key) || FORBIDDEN_KEYS.has(key)) continue;
      const prop = value[key];
      out[key] = prop !== null && typeof prop === "object" ? clonePlain(prop, depth + 1) : prop;
    }
    return out;
  }

  function hasKeys(obj) {
    for (const key in obj) {
      if (hasOwn.call(obj, key)) return true;
    }
    return false;
  }

  const safeZ = (item) => {
    const raw = isPlainObject(item) ? item.z ?? 0 : 0;
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? Math.trunc(value) : 0;
  };

  // sorted() do Python é estável; Array.prototype.sort também é.
  // Se já estiver ordenado por z (caso comum após compactação), evita alocar/ordenar.
  function sortByZ(objects, mutate = false) {
    const len = objects.length;
    let sorted = true;
    let prev = len ? safeZ(objects[0]) : 0;
    for (let i = 1; i < len; i += 1) {
      const cur = safeZ(objects[i]);
      if (cur < prev) {
        sorted = false;
        break;
      }
      prev = cur;
    }
    const target = mutate ? objects : objects.slice();
    if (!sorted) target.sort((a, b) => safeZ(a) - safeZ(b));
    return target;
  }

  function textFromRuns(runs) {
    let out = "";
    for (let i = 0; i < runs.length; i += 1) {
      const run = runs[i];
      if (!isPlainObject(run)) continue;
      if (run.type === "break") out += "\n";
      else if (run.text !== undefined && run.text !== null) out += String(run.text);
    }
    return out;
  }

  const truthy = (value) =>
    !(
      value === undefined ||
      value === null ||
      value === false ||
      value === 0 ||
      value === "" ||
      (Array.isArray(value) && !value.length) ||
      (isPlainObject(value) && !hasKeys(value))
    );

  function compactParagraph(paragraph) {
    const compact = {};
    for (let i = 0; i < PARAGRAPH_META_KEYS.length; i += 1) {
      const key = PARAGRAPH_META_KEYS[i];
      const val = paragraph[key];
      if (val !== undefined && val !== null) compact[key] = clonePlain(val);
    }
    if (Array.isArray(paragraph.runs)) {
      const runs = [];
      for (let i = 0; i < paragraph.runs.length; i += 1) {
        const run = paragraph.runs[i];
        if (!isPlainObject(run)) continue;
        const item = {};
        let hasAny = false;
        if (run.type === "break") {
          item.type = "break";
          hasAny = true;
        }
        if (run.text !== undefined && run.text !== null) {
          item.text = String(run.text || "");
          hasAny = true;
        }
        if (truthy(run.style)) {
          item.style = clonePlain(run.style);
          hasAny = true;
        }
        if (hasAny) runs.push(item);
      }
      compact.runs = runs;
    } else if (truthy(paragraph.text)) {
      compact.runs = [{ text: String(paragraph.text) }];
    }
    return compact;
  }

  const identity = (value) => value;

  function inflateParagraph(paragraph, cloneVal = clonePlain) {
    const inflated = {};
    for (let i = 0; i < PARAGRAPH_META_KEYS.length; i += 1) {
      const key = PARAGRAPH_META_KEYS[i];
      const val = paragraph[key];
      if (val !== undefined && val !== null) inflated[key] = cloneVal(val);
    }
    const runs = [];
    let fullText = "";
    if (Array.isArray(paragraph.runs)) {
      for (let i = 0; i < paragraph.runs.length; i += 1) {
        const run = paragraph.runs[i];
        if (!isPlainObject(run)) continue;
        const item = {};
        if (run.type === "break") {
          item.type = "break";
          item.text = "\n";
          fullText += "\n";
        } else {
          const text = run.text ? String(run.text) : "";
          item.text = text;
          fullText += text;
        }
        if (truthy(run.style)) item.style = cloneVal(run.style);
        runs.push(item);
      }
    }
    inflated.runs = runs;
    inflated.text = fullText.replace(EDGE_NEWLINES_RE, "");
    return inflated;
  }

  // Copia as chaves opcionais na mesma ordem do original ("meta" só se não vazio).
  function copyOptional(target, source, cloneVal = clonePlain) {
    for (let i = 0; i < OPTIONAL_KEYS.length; i += 1) {
      const key = OPTIONAL_KEYS[i];
      const value = source[key];
      if (key === "meta") {
        if (isPlainObject(value) && hasKeys(value)) target.meta = cloneVal(value);
      } else if (value !== undefined && value !== null) {
        target[key] = cloneVal(value);
      }
    }
  }

  function compactTextObject(obj) {
    const textPayload = isPlainObject(obj.text) ? obj.text : {};
    const compact = {
      id: obj.id ?? null,
      name: obj.name ?? null,
      type: "text",
      bounds: clonePlain(obj.bounds) ?? null,
      fill: clonePlain(obj.fill) ?? null,
      line: clonePlain(obj.line) ?? null,
      textBox: clonePlain(obj.textBox) ?? null,
      z: obj.z ?? 0,
    };
    copyOptional(compact, obj);
    if (Array.isArray(textPayload.paragraphs)) {
      const paragraphs = [];
      for (let i = 0; i < textPayload.paragraphs.length; i += 1) {
        const p = textPayload.paragraphs[i];
        if (isPlainObject(p)) paragraphs.push(compactParagraph(p));
      }
      compact.paragraphs = paragraphs;
    } else {
      const plain = String(obj.plainText || "");
      compact.paragraphs = plain ? [{ runs: [{ text: plain }] }] : [];
    }
    return compact;
  }

  function inflateTextObject(raw, cloneVal = clonePlain) {
    const rawParas = Array.isArray(raw.paragraphs) ? raw.paragraphs : [];
    const paragraphs = [];
    const lines = [];
    for (let i = 0; i < rawParas.length; i += 1) {
      const p = rawParas[i];
      if (!isPlainObject(p)) continue;
      const inflated = inflateParagraph(p, cloneVal);
      paragraphs.push(inflated);
      if (inflated.text) lines.push(inflated.text);
    }
    const joined = lines.join("\n").trim();
    const obj = {
      id: raw.id ?? null,
      name: raw.name ?? null,
      type: "text",
      bounds: cloneVal(raw.bounds) ?? null,
      fill: cloneVal(raw.fill) ?? null,
      line: cloneVal(raw.line) ?? null,
      textBox: cloneVal(raw.textBox) ?? null,
      z: raw.z ?? 0,
      text: { text: joined, paragraphs },
    };
    copyOptional(obj, raw, cloneVal);
    obj.plainText = joined;
    return obj;
  }

  function isCompactSlideSong(song) {
    if (!isPlainObject(song)) return false;
    if (isPlainObject(song.compactSlides)) return true;
    return String(song.format || "").trim().toLowerCase() === "compact-slide";
  }

  function canCompactSlideSong(song) {
    if (!isPlainObject(song)) return false;
    if (isCompactSlideSong(song)) return true;
    const source = song.source;
    if (!isPlainObject(source)) return false;
    const type = String(source.type || "").trim().toLowerCase();
    if (type === "pptx" || type === "pdf" || type === "odp") return true;
    return Array.isArray(source.slides) || Array.isArray(source.pages);
  }

  function slidePlainText(objects, stored) {
    const lyrics = [];
    const repeatLabels = [];
    const withRepeats = [];
    for (let i = 0; i < objects.length; i += 1) {
      const obj = objects[i];
      if (obj.type !== "text") continue;
      const meta = obj.meta;
      const textRole = isPlainObject(meta) ? meta.textRole : undefined;
      const role = obj.role;
      if (role === "nav" || textRole === "nav" || textRole === "decoration") continue;
      const payload = obj.text;
      const text = isPlainObject(payload) ? String(payload.text || "").trim() : "";
      if (!text) continue;
      withRepeats.push(text);
      if (role === "repeat" || textRole === "repeat" || textRole === "marker") repeatLabels.push(text);
      else lyrics.push(text);
    }
    if (!stored) return lyrics.join("\n");
    if (!repeatLabels.length) return stored;
    if (stored === withRepeats.join("\n")) return lyrics.join("\n");
    const lyricLines = new Set();
    for (let i = 0; i < lyrics.length; i += 1) {
      const parts = lyrics[i].split(LINE_SPLIT_RE);
      for (let j = 0; j < parts.length; j += 1) lyricLines.add(parts[j].trim());
    }
    const markerLines = new Set();
    for (let i = 0; i < repeatLabels.length; i += 1) {
      const parts = repeatLabels[i].split(LINE_SPLIT_RE);
      for (let j = 0; j < parts.length; j += 1) {
        const line = parts[j].trim();
        if (!lyricLines.has(line)) markerLines.add(line);
      }
    }
    const kept = [];
    const storedLines = stored.split(LINE_SPLIT_RE);
    for (let i = 0; i < storedLines.length; i += 1) {
      if (!markerLines.has(storedLines[i].trim())) kept.push(storedLines[i]);
    }
    return kept.join("\n").trim();
  }

  function compactSlideSong(song) {
    if (!canCompactSlideSong(song)) return song;
    // Copia apenas metadados — evita clonar todo o array "slides" só para descartá-lo.
    const compactSong = {};
    for (const key in song) {
      if (!hasOwn.call(song, key) || FORBIDDEN_KEYS.has(key)) continue;
      if (key === "slides" || key === "assetBase" || key === "collectionId") continue;
      compactSong[key] = clonePlain(song[key]);
    }
    const slides = song.slides;
    compactSong.format = "compact-slide";
    let source = compactSong.source;
    if (!isPlainObject(source)) source = {};
    if (!source.type) source.type = Array.isArray(source.pages) ? "pdf" : "pptx";
    compactSong.source = source;
    if (!Array.isArray(slides)) return compactSong;

    const compactSlides = { version: 1, slides: {} };
    for (let index = 0; index < slides.length; index += 1) {
      const slide = slides[index];
      if (!isPlainObject(slide)) continue;
      let textCount = 0;
      let imageCount = 0;
      let shapeCount = 0;
      const tokens = [];
      const textBoxes = {};
      const assets = {};
      const ordered = Array.isArray(slide.objects) ? sortByZ(slide.objects).filter(isPlainObject) : [];
      for (let i = 0; i < ordered.length; i += 1) {
        const obj = ordered[i];
        const type = String(obj.type || "").toLowerCase();
        if (type === "text") {
          textCount += 1;
          const key = `text_${textCount}`;
          tokens.push(`{{text:${key}}}`);
          textBoxes[key] = compactTextObject(obj);
        } else if (type === "image") {
          imageCount += 1;
          const key = `image_${imageCount}`;
          tokens.push(`{{image:${key}}}`);
          assets[key] = clonePlain(obj);
        } else {
          shapeCount += 1;
          const key = `shape_${shapeCount}`;
          tokens.push(`{{shape:${key}}}`);
          assets[key] = clonePlain(obj);
        }
      }
      const compactSlide = {
        name: slide.name ?? null,
        plainText: slidePlainText(ordered, String(slide.plainText || "").trim()),
        template: tokens.join("\n"),
        background: clonePlain(slide.background) ?? null,
        transition: clonePlain(slide.transition) ?? null,
        timing: clonePlain(slide.timing) ?? null,
        textBoxes,
        assets,
      };
      if (slide.editedInLevita !== undefined && slide.editedInLevita !== null) {
        compactSlide.editedInLevita = Boolean(slide.editedInLevita);
      }
      const gloss = slide.signGloss;
      if (isPlainObject(gloss) && hasKeys(gloss)) compactSlide.signGloss = clonePlain(gloss);
      else if (typeof gloss === "string" && gloss.trim()) compactSlide.signGloss = gloss.trim();
      compactSlides.slides[String(index + 1)] = compactSlide;
    }
    compactSong.compactSlides = compactSlides;
    return compactSong;
  }

  function inflateSlideSong(song, options = null) {
    if (!isCompactSlideSong(song)) return song;
    const compact = song.compactSlides;
    if (!isPlainObject(compact)) return song;
    const dropCompact = Boolean(options && options.dropCompact);
    const cloneVal = options && options.mutate ? identity : clonePlain;
    const inflated = {};
    for (const key in song) {
      if (!hasOwn.call(song, key) || FORBIDDEN_KEYS.has(key)) continue;
      if (dropCompact && key === "compactSlides") continue;
      inflated[key] = cloneVal(song[key]);
    }
    const slides = [];
    const orderedSlides = orderedEntries(compact.slides);
    for (let s = 0; s < orderedSlides.length; s += 1) {
      const rawSlide = orderedSlides[s][1];
      if (!isPlainObject(rawSlide)) continue;
      const textBoxes = isPlainObject(rawSlide.textBoxes) ? rawSlide.textBoxes : {};
      const assets = isPlainObject(rawSlide.assets) ? rawSlide.assets : {};
      const template = String(rawSlide.template || "");
      const objects = [];
      const seen = new Set();
      TOKEN_RE.lastIndex = 0;
      let match;
      while ((match = TOKEN_RE.exec(template)) !== null) {
        const type = match[1];
        const key = match[2];
        if (seen.has(key)) continue;
        seen.add(key);
        if (type === "text") {
          const box = hasOwn.call(textBoxes, key) ? textBoxes[key] : null;
          if (isPlainObject(box)) objects.push(inflateTextObject(box, cloneVal));
          continue;
        }
        const asset = hasOwn.call(assets, key) ? assets[key] : null;
        if (isPlainObject(asset)) objects.push(cloneVal(asset));
      }
      for (const key in textBoxes) {
        if (!hasOwn.call(textBoxes, key) || seen.has(key)) continue;
        const raw = textBoxes[key];
        if (isPlainObject(raw)) objects.push(inflateTextObject(raw, cloneVal));
      }
      for (const key in assets) {
        if (!hasOwn.call(assets, key) || seen.has(key)) continue;
        const asset = assets[key];
        if (isPlainObject(asset)) objects.push(cloneVal(asset));
      }
      const sorted = sortByZ(objects, true);
      const slide = {
        name: rawSlide.name ?? null,
        background: cloneVal(rawSlide.background) ?? null,
        transition: cloneVal(rawSlide.transition) ?? null,
        timing: cloneVal(rawSlide.timing) ?? null,
        objects: sorted,
        plainText: slidePlainText(sorted, String(rawSlide.plainText || "").trim()),
      };
      if (rawSlide.editedInLevita !== undefined && rawSlide.editedInLevita !== null) {
        slide.editedInLevita = Boolean(rawSlide.editedInLevita);
      }
      const gloss = rawSlide.signGloss;
      if (isPlainObject(gloss) && hasKeys(gloss)) slide.signGloss = cloneVal(gloss);
      else if (typeof gloss === "string" && gloss.trim()) slide.signGloss = gloss.trim();
      slides.push(slide);
    }
    inflated.slides = slides;
    return inflated;
  }

  function compactSlideText(payload) {
    if (!isPlainObject(payload) || !isPlainObject(payload.compactSlides)) return "";
    const chunks = [];
    const orderedSlides = orderedEntries(payload.compactSlides.slides);
    for (let s = 0; s < orderedSlides.length; s += 1) {
      const slide = orderedSlides[s][1];
      if (!isPlainObject(slide)) continue;
      const text = String(slide.plainText || "").trim();
      if (text) {
        chunks.push(text);
        continue;
      }
      const lines = [];
      const boxes = isPlainObject(slide.textBoxes) ? slide.textBoxes : null;
      if (boxes) {
        for (const key in boxes) {
          if (!hasOwn.call(boxes, key)) continue;
          const value = boxes[key];
          if (!isPlainObject(value) || !Array.isArray(value.paragraphs)) continue;
          for (let p = 0; p < value.paragraphs.length; p += 1) {
            const paragraph = value.paragraphs[p];
            if (!isPlainObject(paragraph)) continue;
            const raw = textFromRuns(Array.isArray(paragraph.runs) ? paragraph.runs : []).replace(EDGE_NEWLINES_RE, "");
            if (raw) lines.push(raw);
          }
        }
      }
      if (lines.length) {
        const block = lines.join("\n").trim();
        if (block) chunks.push(block);
      }
    }
    return chunks.join("\n\n").trim();
  }

  function compactSlideCount(payload) {
    if (!isPlainObject(payload) || !isPlainObject(payload.compactSlides)) return 0;
    const slides = payload.compactSlides.slides;
    return isPlainObject(slides) ? Object.keys(slides).length : 0;
  }

  // Algumas apresentações usam espaços para forçar a continuação na linha
  // seguinte. Outra fonte ou proporção desloca o texto. Trabalhar nos runs
  // mantém as cores e, principalmente, os índices de parágrafo das animações.
  function normalizePptxParagraph(paragraph, title) {
    const runs = paragraph.runs;
    if (!Array.isArray(runs) || !runs.length) return;
    const original = textFromRuns(runs);
    if (!MULTI_OR_TRAILING_SPACE_RE.test(original)) return;
    // Espaços usados para afastar o (3X) do último verso não fazem dele
    // um comando de repetição da estrofe inteira.
    const inlineMark = /\s{3,}\(\s*(?:bis|[2-9]\s*[x×])\s*\)\s*$/iu.test(original);
    const result = [];
    let spaces = "";
    let spaceRun;
    let previous;
    const append = (run, text) => {
      if (previous === run) result[result.length - 1].text += text;
      else result.push({ ...run, text });
      previous = run;
    };
    let lineStarted = false;
    for (let r = 0; r < runs.length; r += 1) {
      const run = runs[r];
      const parts = run.type === "break" ? ["\n"] : String(run.text || "").split(SPACE_SPLIT_RE);
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (!part) continue;
        if (part === "\n") {
          result.push({ type: "break", text: "\n" });
          previous = null;
          lineStarted = false;
          spaces = "";
          continue;
        }
        const ch = part.charCodeAt(0);
        if (ch === 32 || ch === 160 || ch === 9) {
          if (!spaces) spaceRun = run;
          spaces += part.replace(/\t/g, " ");
          continue;
        }
        if (spaces && lineStarted) {
          if (spaces.length >= 3 && !title && !(inlineMark && part.startsWith("("))) {
            result.push({ type: "break", text: "\n" });
            previous = null;
          } else {
            append(spaceRun, spaces.length >= 3 ? " " : spaces);
          }
        }
        spaces = "";
        append(run, part);
        lineStarted = true;
      }
    }
    paragraph.runs = result;
    paragraph.text = textFromRuns(result).replace(EDGE_NEWLINES_RE, "");
  }

  function paragraphHeight(p) {
    const runs = p.runs;
    let maxPt = 0;
    if (Array.isArray(runs)) {
      for (let i = 0; i < runs.length; i += 1) {
        const pt = Number(runs[i]?.style?.sizePt) || 0;
        if (pt > maxPt) maxPt = pt;
      }
    }
    const pt = maxPt || Number(p.style?.sizePt) || 18;
    const spacing = (value, fallback = 0) => {
      if (value?.type === "pt") return value.value / 100;
      if (value?.type === "pct") return (pt * value.value) / 100000;
      return fallback;
    };
    const text = String(p.text || "");
    let count = 1;
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) count += 1;
    }
    return EMU_PER_PT * (count * spacing(p.lineSpacing, pt * 1.15) + spacing(p.spaceBefore) + spacing(p.spaceAfter));
  }

  function fitPptxBox(obj, width, height, single) {
    const b = obj.bounds;
    if (!b || b.rot || !(b.cx > 0 && b.cy > 0)) return false;
    if (b.x >= width || b.y >= height || b.x + b.cx <= 0 || b.y + b.cy <= 0) return false;
    // Só a parte visível da caixa pode receber letras. Não recortar imagens
    // de fundo nem mudar caixas decorativas ou posicionadas fora do palco.
    const inset = Math.round(width * 0.01);
    if (b.x < 0 || b.x + b.cx > width) {
      const end = Math.min(width - inset, b.x + b.cx);
      const start = Math.max(inset, b.x);
      if (end > start) {
        b.x = start;
        b.cx = end - start;
      }
    }
    if (obj.role === "repeat") return false;
    if (single) {
      b.cy = Math.min(height, b.cy);
      b.y = Math.max(0, Math.min(height - b.cy, b.y));
    } else {
      const bottom = Math.min(height, b.y + b.cy);
      b.y = Math.max(0, b.y);
      b.cy = bottom - b.y;
    }
    return true;
  }

  const anchorRatio = (box) => (box?.anchor === "ctr" ? 0.5 : box?.anchor === "b" ? 1 : 0);

  function textHeight(obj) {
    const box = obj.textBox || {};
    const paragraphs = obj.text.paragraphs;
    let total = 0;
    for (let i = 0; i < paragraphs.length; i += 1) total += paragraphHeight(paragraphs[i]);
    return Math.ceil(total * (box.fontScale || 1) + (box.tIns || 0) + (box.bIns || 0));
  }

  // O retângulo muitas vezes inclui bastante espaço vazio. Deslocar versos
  // vizinhos só quando as linhas se cruzam, sem reduzir o tamanho da fonte.
  function separatePptxBoxes(boxes, height) {
    if (boxes.length < 2) return;
    const rows = boxes
      .filter((obj) => !Array.isArray(obj.animations) || !obj.animations.some((a) => a?.category === "motion" || a?.category === "exit"))
      .sort((a, b) => a.bounds.y - b.bounds.y);
    const lineTop = (obj) => obj.bounds.y + Math.round(anchorRatio(obj.textBox) * Math.max(0, obj.bounds.cy - textHeight(obj)));
    for (let i = 1; i < rows.length; i += 1) {
      const first = rows[i - 1];
      const second = rows[i];
      const a = first.bounds;
      const b = second.bounds;
      if (a.y + a.cy <= b.y || a.y + a.cy >= b.y + b.cy || a.y === b.y) continue;
      const shared = Math.min(a.x + a.cx, b.x + b.cx) - Math.max(a.x, b.x);
      if (shared < Math.min(a.cx, b.cx) / 2) continue;
      const cue = CHORUS_CUE_RE.test(first.text.text.trim());
      // A altura da Arial Black muda entre plataformas. Garantir folga
      // quando as linhas estimadas se cruzam ou há entrada animada próxima.
      const entrance = second.animations?.some(anim => anim.category === "entrance");
      const clearance = Math.ceil(height * 0.024);
      const intersection = a.y + a.cy - b.y;
      const rawOverlap = lineTop(first) + Math.min(textHeight(first), a.cy) - lineTop(second);
      const compact = cue || (entrance && (intersection <= height * 0.04 || rawOverlap > height * 0.01));
      const overlap = compact ? intersection + clearance : (rawOverlap > height * 0.01 ? rawOverlap + clearance : 0);
      if (overlap <= 0) continue;
      const prev = rows[i - 2]?.bounds;
      const next = rows[i + 1]?.bounds;
      const up = Math.min(overlap, Math.max(0, a.y - (prev ? prev.y + prev.cy : 0)));
      a.y -= up;
      b.y += Math.min(overlap - up, Math.max(0, (next?.y ?? height) - b.y - b.cy));
    }
  }

  function expandPptxBox(obj, neighbors, height) {
    const b = obj.bounds;
    const desired = textHeight(obj);
    if (desired <= b.cy) return;
    let top = 0;
    let bottom = height;
    // O PowerPoint permite texto além da altura gravada, mesmo com noAutofit.
    // No Levita a caixa é recortada. Expandir antes de reduzir a fonte, sem
    // passar por outra caixa de texto na mesma coluna.
    for (let i = 0; i < neighbors.length; i += 1) {
      const other = neighbors[i];
      if (other === obj) continue;
      const r = other.bounds;
      if (!r || r.rot || Math.min(b.x + b.cx, r.x + r.cx) <= Math.max(b.x, r.x)) continue;
      if (r.y + r.cy <= b.y) top = Math.max(top, r.y + r.cy);
      if (r.y >= b.y + b.cy) bottom = Math.min(bottom, r.y);
    }
    const next = Math.min(bottom - top, desired);
    b.y -= Math.round((next - b.cy) * anchorRatio(obj.textBox));
    b.cy = next;
    b.y = Math.max(top, Math.min(bottom - b.cy, b.y));
  }

  // As chaves e indicações de repetição podem ficar dentro do retângulo
  // da letra. Reservar a margem interna só no lado que contém a indicação.
  function reserveRepeatSpace(objects, boxes, width) {
    const gap = Math.round(width * 0.005);
    for (let i = 0; i < objects.length; i += 1) {
      const mark = objects[i];
      const r = mark?.bounds;
      if (!r || r.rot) continue;
      if (mark.role !== "repeat" && mark.shape?.name !== "rightBrace" && mark.shape?.name !== "leftBrace") continue;
      for (let j = 0; j < boxes.length; j += 1) {
        const obj = boxes[j];
        const b = obj.bounds;
        if (r.y >= b.y + b.cy || r.y + r.cy <= b.y) continue;
        const right = b.x + b.cx - r.x;
        const left = r.x + r.cx - b.x;
        const minSide = Math.min(right, left);
        if (minSide <= 0 || minSide > b.cx * 0.3) continue;
        const box = obj.textBox || (obj.textBox = {});
        const side = right < left ? "rIns" : "lIns";
        box[side] = Math.max(box[side] || 0, minSide + gap);
      }
    }
  }

  // Alguns PPTX animam várias cópias de uma palavra que entra por cima
  // do palco. Preservar o efeito sem repeti-la na leitura de cada verso.
  function motionLabels(boxes, width) {
    const labels = new Set();
    if (!boxes.some((o) => o.bounds?.cx >= width * 0.35 && !o.meta?.textRole && !o.role)) return labels;
    const groups = new Map();
    for (let i = 0; i < boxes.length; i += 1) {
      const obj = boxes[i];
      const b = obj.bounds;
      if (!b || b.cx > width * 0.3 || !Array.isArray(obj.animations) || !obj.animations.some((a) => a?.category === "motion")) continue;
      const key = String(obj.text.text).trim().toLowerCase();
      if (WS_TEST_RE.test(key)) continue;
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push(obj);
    }
    for (const copies of groups.values()) {
      if (copies.length < 2 || !copies.some((o) => o.bounds.y + o.bounds.cy <= 0)) continue;
      for (let i = 0; i < copies.length; i += 1) labels.add(copies[i]);
    }
    return labels;
  }

  // Há arquivos com uma versão antiga da letra atrás de uma foto de tela
  // inteira. Conservar as camadas no slide, sem duplicar a letra na leitura.
  function markDecorativeText(slide, boxes, size) {
    const labels = motionLabels(boxes, size.cx);
    let cover = null;
    for (let i = slide.objects.length - 1; i >= 0; i -= 1) {
      const obj = slide.objects[i];
      if (obj?.type === "image" && !obj.animations?.length && obj.bounds?.cx >= size.cx * 0.9 && obj.bounds.cy >= size.cy * 0.9) {
        cover = obj;
        break;
      }
    }
    const normalize = (text) => String(text).replace(WS_COLLAPSE_RE, " ").trim().toLowerCase();
    const front = cover
      ? normalize(
          boxes
            .filter((o) => o.z > cover.z)
            .map((o) => o.text.text)
            .join(" "),
        )
      : "";
    const frontPadded = front ? ` ${front} ` : "";
    let changed = false;
    for (let i = 0; i < boxes.length; i += 1) {
      const obj = boxes[i];
      if (obj.meta?.userEdited || obj.meta?.textRole || obj.role) continue;
      if (!labels.has(obj)) {
        if (obj.animations?.length) continue;
        const emptyBox = obj.bounds?.cx === 0 && obj.bounds.cy === 0;
        const duplicate = frontPadded && obj.z < cover.z && frontPadded.includes(` ${normalize(obj.text.text)} `);
        if (!emptyBox && !duplicate) continue;
      }
      obj.meta = { ...obj.meta, textRole: "decoration" };
      changed = true;
    }
    return changed;
  }

  // A normalização pode converter espaços em quebras. Vincular a indicação
  // aos versos resultantes antes de mover/expandir as caixas de texto.
  function bindRepeats(slide, boxes, warnings) {
    const markers = boxes.filter(obj => obj.role === "repeat" && !obj.meta?.repeatRange);
    if (!markers.length) return;
    const data = window.LevitaProjectionRenderer?.helpers.getLevitaSlideData(slide);
    for (const label of markers) {
      const range = data?.repeats?.find(r => r.markerId === String(label.id));
      if (!range?.braceId) {
        warnings?.push(`${slide.name} · confira a indicação de repetição sem chave no editor.`);
        continue;
      }
      const { start, end, braceId } = range;
      label.meta = { ...label.meta, repeatRange: { start, end, braceId } };
    }
  }

  function preparePptxSong(song, size, warnings = null) {
    if (!["pptx", "odp"].includes(song?.source?.type) || !Array.isArray(song.slides)) return;
    if (!(size?.cx > 10000 && size.cy > 10000)) return;
    if (song.editedInLevita && !song.slides.some((slide) => slide?.editedInLevita)) return;
    for (let s = 0; s < song.slides.length; s += 1) {
      const slide = song.slides[s];
      if (!Array.isArray(slide?.objects) || slide.editedInLevita) continue;
      const boxes = [];
      for (let i = 0; i < slide.objects.length; i += 1) {
        const o = slide.objects[i];
        if (o?.type === "text" && o.role !== "nav" && String(o.text?.text || "").trim()) boxes.push(o);
      }
      const visible = [];
      let changed = markDecorativeText(slide, boxes, size);
      for (let i = 0; i < boxes.length; i += 1) {
        const obj = boxes[i];
        if (obj.meta?.userEdited || obj.meta?.textRole === "decoration" || !Array.isArray(obj.text.paragraphs) || !obj.text.paragraphs.length) continue;
        if (obj.role === "repeat" || obj.bounds?.rot) continue;
        const title = obj.meta?.textRole === "title";
        const paragraphs = obj.text.paragraphs;
        const lines = [];
        for (let p = 0; p < paragraphs.length; p += 1) {
          // A edição distribuída já gravou os espaços antes do 3X como
          // quebra. Reparar somente essa assinatura do arquivo antigo.
          if (song.code === "407" && slide.name === "slide1602.xml" &&
              song.source?.slides?.join(",") === "slide1601.xml,slide1602.xml" &&
              p === paragraphs.length - 1 && /\S\n\(3X\)$/.test(paragraphs[p].text)) {
            const runs = paragraphs[p].runs;
            const at = runs?.findLastIndex(run => run.type === "break") ?? -1;
            if (at > 0 && textFromRuns(runs.slice(at + 1)) === "(3X)") {
              runs[at] = { text: " ", style: runs[at - 1].style };
              paragraphs[p].text = textFromRuns(runs);
            }
          }
          normalizePptxParagraph(paragraphs[p], title);
          if (paragraphs[p].text) lines.push(paragraphs[p].text);
        }
        const text = lines.join("\n").trim();
        if (text !== obj.text.text) {
          obj.plainText = obj.text.text = text;
          changed = true;
        }
      }
      bindRepeats(slide, boxes, warnings);
      for (const obj of boxes) {
        if (obj.meta?.userEdited || obj.meta?.textRole === "decoration" || !obj.text.paragraphs?.length) continue;
        if (!fitPptxBox(obj, size.cx, size.cy, boxes.length === 1)) continue;
        const cue = CHORUS_CUE_RE.test(obj.text.text.trim());
        if ((obj.bounds.cx >= size.cx * 0.35 || cue) && !obj.fill && !obj.line) visible.push(obj);
      }
      // Usar posições já limitadas ao palco também nos vizinhos. Assim abrir
      // e salvar o mesmo arquivo duas vezes não aumenta a caixa novamente.
      for (let i = 0; i < visible.length; i += 1) expandPptxBox(visible[i], boxes, size.cy);
      separatePptxBoxes(visible, size.cy);
      reserveRepeatSpace(slide.objects, visible, size.cx);
      if (changed) slide.plainText = slidePlainText(boxes, "");
    }
  }

  // Na primeira importação desta edição o botão de retorno ao índice
  // dividiu seis louvores. Só reunir os sete arquivos identificados no
  // original, mesmo após uma reordenação ou a inclusão de novos louvores.
  const splitEdition = "72639da4d7fe4619d493051331e0bd89cb195340";
  const splitSongs = [
    ["0031", "0032_final"], ["0071", "0072_final"],
    ["0264", "0265_pra_me_encontrar_perdeu_sua_vida", "0266_a_ti_jesus_cordeiro_eterno"],
    ["0432", "0433_final"], ["0601", "0602_coro"], ["0650", "0651_final"]
  ];
  const continuations = new WeakMap();
  function collectionSongs(manifest) {
    const entries = Array.isArray(manifest?.songs) ? manifest.songs : [];
    if (manifest?.source?.hash !== splitEdition) return entries;
    const byId = new Map(entries.map(s => [s?.id, s]));
    const grouped = new Map();
    const hidden = new Set();
    for (const [id, ...tails] of splitSongs) {
      const parent = byId.get(id);
      if (!parent?.file) continue;
      const fragments = tails.map(name => byId.get(name.slice(0, 4)));
      if (!fragments.every((s, i) => s && !s.code && s.slideCount === 1 && s.file === `songs/${tails[i]}.json`)) continue;
      fragments.forEach(s => hidden.add(s));
      if (parent.continuationsMerged) continue;
      const group = { ...parent, slideCount: parent.slideCount + fragments.length };
      continuations.set(group, fragments.map(s => s.file));
      grouped.set(parent, group);
    }
    return hidden.size ? entries.filter(s => !hidden.has(s)).map(s => grouped.get(s) || s) : entries;
  }

  // A primeira gravação pelo editor já inclui as páginas reunidas. A leitura
  // abaixo não altera os objetos do cache nem os arquivos da instalação.
  async function joinContinuation(base, entry, raw) {
    const files = continuations.get(entry);
    if (!files) return raw;
    const song = inflateSlideSong(raw, { dropCompact: true });
    for (const file of files) {
      const path = M.fs.resolveChild(base, file);
      const fragment = path && await M.fs.tryReadJson(path);
      if (!isPlainObject(fragment)) throw new Error("Slide final indisponível em " + file);
      const tail = inflateSlideSong(fragment, { dropCompact: true });
      if (!tail.slides?.length) throw new Error("Slide final vazio em " + file);
      for (const slide of tail.slides) {
        if (song.source?.slides?.includes(slide.name)) continue;
        song.slides.push(slide);
        song.source?.slides?.push(slide.name);
      }
    }
    return song;
  }

  M.songStorage = {
    collectionSongs,
    hasContinuation: entry => continuations.has(entry),
    joinContinuation,
    preparePptxSong,
    isCompactSlideSong,
    canCompactSlideSong,
    compactSlideSong,
    inflateSlideSong,
    compactSlideText,
    compactSlideCount,
    clonePlain,
  };
})();
