(() => {
  const { normalizeText } = window.LevitaShared;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const getFinalStyle = (song) => song?.levitaPlus?.finalStyle === "lyrics" ? "lyrics" : "special";

  const LEVITA_PLUS_MARKER_LINE =
    /^(cantar|coro|refrao|bis|indice|intro|instrumental|instrumentos|ponte|final|fim|solo)(?:\s+(?:x\s*([2-9])|([2-9])\s*x|([2-9])\s*vez(?:es)?|(bis)))?$/i;
  const LEVITA_PLUS_SECTION_BREAK_MARKERS = new Set([
    "instrumental",
    "instrumentos",
    "intro",
    "indice",
    "solo"
  ]);
  const LEVITA_PLUS_FINAL_WORDS = new Set(
    ["jesus", "amem", "amém", "cantarei", "louvarei", "jerusalem", "jerusalém"].map((token) =>
      normalizeText(token)
    )
  );
  const LEVITA_PLUS_REPEAT_MARKER =
    /(?:^|\s+|(?=\())\(?\s*(?:[x×х]\s*([2-9])|([2-9])\s*[x×х]|([2-9])\s*vez(?:es)?)\s*\)?[.!?…]*$/iu;
  const LEVITA_PLUS_MAX_CHARS_PER_LINE = 38;
  const LEVITA_PLUS_MIN_LAST_LINE_WORDS = 3;
  const LEVITA_PLUS_MIN_TAIL_CHARS = 9;

  const stripTrailingRepeatMarker = (text) => {
    const safe = String(text || "").trim();
    if (!safe) return { text: "", repeat: 1 };
    const bis = safe.match(/(?:\s+|(?=\())\(?\s*(?:bis|бис|біс)\s*\)?[.!]*$/iu);
    if (bis) return { text: safe.slice(0, bis.index).trim(), repeat: 2 };
    const match = safe.match(LEVITA_PLUS_REPEAT_MARKER);
    if (!match) return { text: safe, repeat: 1 };
    const repeat = Number(match[1] || match[2] || match[3] || 1);
    if (!Number.isFinite(repeat) || repeat < 2) {
      return { text: safe, repeat: 1 };
    }
    const index = typeof match.index === "number" ? match.index : safe.length;
    const cleaned = safe.slice(0, index).trim();
    return { text: cleaned, repeat: clamp(repeat, 1, 9) };
  };

  const splitLastTokenInfo = (text) => {
    const raw = String(text || "");
    const trimmed = raw.replace(/\s+$/g, "");
    if (!trimmed) {
      return { head: "", token: "", base: "", normalized: "" };
    }
    const match = trimmed.match(/^([\s\S]*?)(\S+)$/);
    if (!match) {
      return { head: "", token: "", base: "", normalized: "" };
    }
    const token = String(match[2] || "");
    const head = String(match[1] || "").replace(/\s+$/g, "");
    const base = token
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .replace(/[^\p{L}\p{N}]+$/u, "");
    return {
      head,
      token,
      base,
      normalized: normalizeText(base)
    };
  };

  const extractFinalWord = (text) => {
    const raw = String(text || "").trim();
    if (!raw) return "";
    const cleanedRepeat = stripTrailingRepeatMarker(raw).text;
    const info = splitLastTokenInfo(cleanedRepeat);
    return info.token || "";
  };

  const sanitizeLevitaPlusLines = (text) =>
    String(text || "")
      .normalize("NFC")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean);

  const parseLevitaPlusMarkerLine = (line) => {
    const raw = String(line || "").trim();
    if (!raw) return null;
    const normalized = normalizeText(raw).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
    if (!normalized) return null;
    const repeatOnly = window.LevitaRepetitions?.countOf(raw);
    if (repeatOnly) return { marker: "bis", repeat: repeatOnly, isSectionBreak: false };
    const match = normalized.match(LEVITA_PLUS_MARKER_LINE);
    if (!match) return null;
    const marker = String(match[1] || "").trim().toLowerCase();
    const repeat = clamp(Number(match[2] || match[3] || match[4] || (match[5] || marker === "bis" ? 2 : 1)), 1, 9);
    return {
      marker,
      repeat,
      isSectionBreak: LEVITA_PLUS_SECTION_BREAK_MARKERS.has(marker)
    };
  };

  // Traduzir os avisos em intervalos ANTES de particionar pelas chaves.
  // Uma chave dentro de "CORO (2X)" pertence às duas passagens do coro.
  // Os índices permanecem os do slide, incluindo as linhas de aviso.
  const readSections = (source) => {
    const lines = [];
    const sections = [];
    let start = 0;
    let count = 1;
    let lastCue = null;
    const finish = (end) => {
      if (end >= start) sections.push({ start, end, count });
      count = 1;
    };
    source.forEach((line, index) => {
      const cue = parseLevitaPlusMarkerLine(line);
      if (cue) {
        if (cue.marker === "bis" && start < index) {
          count = Math.max(count, cue.repeat);
          finish(index - 1);
        } else {
          finish(index - 1);
          count = cue.isSectionBreak ? 1 : cue.repeat;
        }
        lastCue = cue;
        lines.push("");
        start = index + 1;
        return;
      }
      // O aviso pode compartilhar o parágrafo com o primeiro verso do
      // final. Ele encerra o coro, sem repetir o próprio aviso a cada vez.
      const prefix = line.match(/^(?:final|coro|refrão|refrao)\s*:\s*(.+)$/iu);
      if (prefix) {
        finish(index - 1);
        start = index;
      }
      lastCue = null;
      lines.push(prefix ? prefix[1] : line);
    });
    if (start >= lines.length && lastCue?.marker === "cantar" && count > 1 && sections.length) {
      sections[sections.length - 1].count = Math.max(sections[sections.length - 1].count, count);
    }
    finish(lines.length - 1);
    return { lines, sections };
  };

  const splitByLength = (text, limit = LEVITA_PLUS_MAX_CHARS_PER_LINE) => {
    const safe = String(text || "").replace(/\s+/g, " ").trim();
    if (!safe) return [];
    const chunks = [];
    let remaining = safe;
    while (remaining.length > limit) {
      let end = -1;
      for (const sep of [",", ";", ":", "—", "–", ".", "!", "?"]) {
        const idx = remaining.lastIndexOf(sep, limit);
        if (idx >= Math.floor(limit * 0.45) && idx + 1 > end) end = idx + 1;
      }
      if (end < 0) {
        const sp = remaining.lastIndexOf(" ", limit);
        if (sp >= Math.floor(limit * 0.35)) {
          end = sp;
        } else {
          // Nunca corta palavra no meio se houver espaço depois do limite.
          const nextSp = remaining.indexOf(" ");
          end = nextSp > 0 ? nextSp : remaining.length;
        }
      }
      if (/[\uDC00-\uDFFF]/u.test(remaining[end] || "")) end -= 1;
      while (/\p{M}/u.test(remaining[end] || "")) end += 1;
      const part = remaining.slice(0, end).trim();
      if (part) chunks.push(part);
      remaining = remaining.slice(end).trim();
    }
    if (remaining) chunks.push(remaining);
    if (chunks.length >= 2) {
      const last = String(chunks[chunks.length - 1] || "").trim();
      const lastWordCount = last ? last.split(/\s+/).filter(Boolean).length : 0;
      const prev = String(chunks[chunks.length - 2] || "").trim();
      if (
        lastWordCount > 0 &&
        (lastWordCount < LEVITA_PLUS_MIN_LAST_LINE_WORDS || last.length < LEVITA_PLUS_MIN_TAIL_CHARS) &&
        prev
      ) {
        const joined = `${prev} ${last}`.trim();
        if (joined.length <= limit + 8) {
          chunks[chunks.length - 2] = joined;
          chunks.pop();
        } else {
          // Reequilibra os dois últimos trechos em torno do meio, sem perder palavras.
          const mid = Math.floor(joined.length / 2);
          const left = joined.lastIndexOf(" ", mid);
          const right = joined.indexOf(" ", mid);
          const splitAt =
            left > 0 && (right < 0 || mid - left <= right - mid)
              ? left
              : right > 0
                ? right
                : -1;
          if (splitAt > 0) {
            chunks[chunks.length - 2] = joined.slice(0, splitAt).trim();
            chunks[chunks.length - 1] = joined.slice(splitAt).trim();
          }
        }
      }
    }
    return chunks;
  };

  const packTwoLineSteps = (rawLines) => {
    const MAX_LINE = LEVITA_PLUS_MAX_CHARS_PER_LINE;
    const MAX_STEP = LEVITA_PLUS_MAX_CHARS_PER_LINE * 2;
    const segments = [];
    const steps = [];

    const wrapLine = (line) => {
      if (!line) return [];
      if (line.length <= MAX_LINE) return [line];
      return splitByLength(line, MAX_LINE).map((chunk) => String(chunk || "").trim()).filter(Boolean);
    };

    (rawLines || []).forEach((line) => {
      const safeLine = String(line || "").replace(/\s+/g, " ").trim();
      if (!safeLine) return;
      const repeatInfo = stripTrailingRepeatMarker(safeLine);
      const content = repeatInfo.text;
      const repeatCount = repeatInfo.repeat;
      if (!content) return;
      const wrapped = wrapLine(content);

      const safeRepeat = Math.max(1, Number(repeatCount || 1));
      for (let repeat = 0; repeat < safeRepeat; repeat += 1) {
        wrapped.forEach((segment) => {
          const text = String(segment || "").trim();
          if (!text) return;
          segments.push(text);
        });
      }
    });

    for (let index = 0; index < segments.length; index += 1) {
      const first = String(segments[index] || "").trim();
      if (!first) continue;
      const second = String(segments[index + 1] || "").trim();
      if (second && `${first} ${second}`.length <= MAX_STEP) {
        steps.push({
          text: `${first}\n${second}`.trim(),
          special: false,
          isFinal: false,
          finalWord: ""
        });
        index += 1;
      } else {
        steps.push({
          text: first,
          special: false,
          isFinal: false,
          finalWord: ""
        });
      }
    }

    return steps
      .map((step) => ({
        ...step,
        text: String(step?.text || "").trim()
      }))
      .filter((step) => step.text);
  };

  const appendFinalWordStepIfNeeded = (steps, isLastSlide) => {
    if (!isLastSlide || !steps.length) return steps;
    const last = steps[steps.length - 1];
    const { token, head, normalized } = splitLastTokenInfo(last.text);
    if (!LEVITA_PLUS_FINAL_WORDS.has(normalized)) return steps;
    const output = steps.slice(0, -1);
    // Se as duas palavras finais são iguais, a penúltima continua no canto.
    if (head) output.push({ ...last, text: head });
    output.push({ ...last, text: token, special: true, isFinal: true, finalWord: token });
    return output;
  };

  const MAX_STEP_CACHE = 128;
  const stepCache = new Map();

  const cloneSteps = (steps) => {
    const out = new Array(steps.length);
    for (let i = 0; i < steps.length; i += 1) {
      out[i] = { ...steps[i] };
    }
    return out;
  };

  const getCachedSteps = (cacheKey) => {
    const hit = stepCache.get(cacheKey);
    if (!hit) return null;
    stepCache.delete(cacheKey);
    stepCache.set(cacheKey, hit);
    return cloneSteps(hit);
  };

  const setCachedSteps = (cacheKey, steps) => {
    if (stepCache.has(cacheKey)) stepCache.delete(cacheKey);
    stepCache.set(cacheKey, cloneSteps(steps));
    if (stepCache.size > MAX_STEP_CACHE) {
      const oldestKey = stepCache.keys().next().value;
      if (oldestKey !== undefined) stepCache.delete(oldestKey);
    }
  };

  // Fechar primeiro a chave interna. Limites independentes evitam que chaves
  // sobrepostas de um arquivo inválido multipliquem os quadros sem controle.
  const MAX_EXTRA_STEPS = 512;
  const compileSections = (source, ranges) => {
    const { lines, sections } = readSections(source);
    const valid = [...ranges, ...sections].filter(({ start, end, count }) =>
      Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end &&
      end < source.length && Number.isInteger(count) && count >= 2 && count <= 9
    ).sort((a, b) => a.start - b.start || b.end - a.end);
    const accepted = [];
    for (const range of valid) {
      if (accepted.some((a) => (a.start === range.start && a.end === range.end) ||
          (range.start <= a.end && range.end > a.end))) continue;
      accepted.push(range);
    }
    const boundaries = new Set([0, source.length]);
    for (const { start, end } of [...accepted, ...sections]) {
      boundaries.add(start);
      boundaries.add(end + 1);
    }
    const edges = [...boundaries].sort((a, b) => a - b);
    const packed = [];
    const offsets = new Map();
    let extra = 0;
    for (let i = 1; i < edges.length; i++) {
      const from = edges[i - 1];
      const to = edges[i];
      offsets.set(from, packed.length);
      for (const step of packTwoLineSteps(lines.slice(from, to))) packed.push(step);
      for (let j = accepted.length - 1; j >= 0; j--) {
        const range = accepted[j];
        if (range.end + 1 !== to) continue;
        const start = offsets.get(range.start);
        const length = packed.length - start;
        const added = length * (range.count - 1);
        if (!length || added + extra > MAX_EXTRA_STEPS) continue;
        for (let k = 0; k < added; k++) packed.push({ ...packed[start + k % length] });
        extra += added;
      }
    }
    return packed;
  };

  const buildLevitaPlusSteps = (text, options = {}) => {
    const rawText = String(text || "");
    const includeIntro = Boolean(options.includeIntro);
    const isLastSlide = Boolean(options.isLastSlide) && options.finalStyle !== "lyrics";
    const finalStyle = options.finalStyle === "lyrics" ? "lyrics" : "special";
    const songTitle = includeIntro ? String(options.songTitle || "").trim() : "";
    const ranges = Array.isArray(options.repeats) ? options.repeats.slice(0, 32).filter(Boolean) : [];
    const signature = ranges.map((r) => [r.start, r.end, r.count].join(",")).join(";");
    const cacheKey = `${signature}|${includeIntro ? "1" : "0"}|${isLastSlide ? "1" : "0"}|${finalStyle}|${songTitle}\u0000${rawText}`;
    if (rawText.length <= 4096) {
      const cached = getCachedSteps(cacheKey);
      if (cached) return cached;
    }

    const source = sanitizeLevitaPlusLines(rawText);
    const packed = compileSections(source, ranges);
    const fallbackPacked = packed.length
      ? packed
      : packTwoLineSteps(source).map((item) => ({
          text: item.text,
          special: Boolean(item.special),
          isFinal: Boolean(item.isFinal),
          finalWord: ""
        }));
    const finalized = appendFinalWordStepIfNeeded(fallbackPacked, isLastSlide);
    const valid = [];
    for (let i = 0; i < finalized.length; i += 1) {
      const step = finalized[i];
      if (!step) continue;
      const stepText = String(step.text || "").trim();
      if (!stepText) continue;
      if (step.isFinal) {
        const finalWord = extractFinalWord(stepText);
        valid.push({
          ...step,
          finalWord: finalWord ? String(finalWord).trim() : ""
        });
      } else {
        valid.push(step);
      }
    }

    let result;
    if (valid.length) {
      if (songTitle) {
        valid.unshift({
          text: songTitle,
          special: true,
          isIntro: true,
          isFinal: false,
          finalWord: ""
        });
      }
      result = valid;
    } else {
      const fallback = rawText.trim();
      result = [];
      if (songTitle) {
        result.push({ text: songTitle, special: true, isIntro: true, isFinal: false, finalWord: "" });
      }
      if (fallback) {
        result.push({ text: fallback, isFinal: false, finalWord: "" });
      }
      if (!result.length) {
        result.push({ text: "", isFinal: false, finalWord: "" });
      }
    }
    if (rawText.length <= 4096) {
      setCachedSteps(cacheKey, result);
    }
    return result;
  };

  window.LevitaPlusSteps = { build: buildLevitaPlusSteps, getFinalStyle };
})();
