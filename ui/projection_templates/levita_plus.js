/**
 * ============================================================================
 * Levita — Template "levita+" (Modo Karaokê com Fundo Animado & Repetições)
 * ============================================================================
 * Otimizado para rodar liso (60fps) até em notebooks antigos de igreja sem GPU:
 * 1. Renderiza dentro do palco virtual canônico (1280x720 via .louvor-stage__viewport)
 *    usando cqw/cqh — visual 100% idêntico entre Prévia e Projetor.
 * 2. Elimina detecção Sobel pixel-a-pixel na thread principal e setInterval de 750ms.
 * 3. Mantém NO MÁXIMO 1 <video> ativo na prévia (preload="metadata") e 1 ativo
 *    no projetor ao vivo, evitando múltiplos decodificadores simultâneos.
 * 4. Exibe badge de repetição (.levita-plus__repeat-badge: BIS, 2X, 3X, CORO).
 * ============================================================================
 */
(() => {
  const renderer = window.LevitaProjectionRenderer;
  if (!renderer) return;

  const VIDEO_EXT = /\.(mp4|webm|ogg|mov|m4v)(?:[?#].*)?$/i;
  const GIF_EXT = /\.gif(?:[?#].*)?$/i;
  const IMAGE_EXT = /\.(gif|png|jpe?g|webp|bmp|avif|svg)(?:[?#].*)?$/i;
  const ABSOLUTE_SRC = /^(levita:|file:|https?:|data:|blob:)/i;
  const IMAGE_MOTION_PROFILES = [
    "levita-plus__image--motion-a",
    "levita-plus__image--motion-b",
    "levita-plus__image--motion-c",
    "levita-plus__image--motion-d"
  ];
  const MARKER_WORDS =
    /^(bis|бис|біс|cantar|coro|refrao|estribillo|припев|куплет|chorus|verse|indice|intro|вступление|instrumental|instrumentos|final|fim|финал|outro|ponte|puente|мост|bridge|solo|соло|repete|repetir|repita|повтор|повторить|repeat)(\s+([xх]\s*[2-9]|[2-9]\s*[xх]|[2-9]\s*(?:vez(?:es)?|раза?|times?)))?$/iu;

  const CATEGORY_RULES =
    (window.LevitaPlusMediaEngine && window.LevitaPlusMediaEngine.CATEGORY_RULES) || [
      {
        id: "time",
        phrase: ["tempo", "hora", "relogio", "tiempo", "время", "time"],
        media: ["clock", "time", "hora"]
      },
      {
        id: "sea",
        phrase: ["mar", "agua", "ondas", "rio", "море", "вода", "sea", "ocean"],
        media: ["sea", "coast", "beach", "ocean", "water", "onda", "mar"]
      },
      {
        id: "mountain",
        phrase: ["monte", "montanha", "rocha", "гора", "скала", "mountain", "rock"],
        media: ["mountain", "range", "montanha", "rock"]
      },
      {
        id: "sky",
        phrase: ["ceu", "gloria", "nuvem", "sol", "luz", "cielo", "небо", "слава", "свет", "sky", "glory", "light"],
        media: ["sky", "cloud", "sun", "sunset", "blue", "timelapse", "nuvem", "ceu"]
      }
    ];

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const hashString = (value) => {
    const text = String(value || "");
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash +=
        (hash << 1) +
        (hash << 4) +
        (hash << 7) +
        (hash << 8) +
        (hash << 24);
    }
    return hash >>> 0;
  };

  const MAX_NORM_CACHE = 256;
  const MAX_FIT_CACHE = 128;
  const MAX_SLIDE_MEDIA_MAP = 256;
  const titleSlideIds = new WeakMap();
  let nextTitleSlideId = 1;
  const normTextCache = new Map();
  const plusFitCache = new Map();
  const activePlusStates = new Set();
  let plusVisibilityBound = false;

  const lruGet = (map, key) => {
    if (!map.has(key)) return undefined;
    const val = map.get(key);
    map.delete(key);
    map.set(key, val);
    return val;
  };

  const lruSet = (map, key, val, max) => {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= max) {
      map.delete(map.keys().next().value);
    }
    map.set(key, val);
  };

  const scheduleStateTimer = (state, fn, ms) => {
    const id = window.setTimeout(() => {
      state.timers?.delete(id);
      fn();
    }, ms);
    if (state.timers) state.timers.add(id);
    return id;
  };

  const clearStateTimers = (state) => {
    if (!state?.timers) return;
    state.timers.forEach((id) => window.clearTimeout(id));
    state.timers.clear();
  };

  const setMediaPausedState = (state, paused) => {
    if (!state?.root) return;
    const playState = paused ? "paused" : "";
    for (let i = 0; i < state.layers.length; i += 1) {
      const layer = state.layers[i];
      if (!layer) continue;
      const imgs = layer.querySelectorAll("img.levita-plus__image--animated");
      for (let j = 0; j < imgs.length; j += 1) {
        if (imgs[j].style.animationPlayState !== playState) {
          imgs[j].style.animationPlayState = playState;
        }
      }
      if (i === state.activeLayer) {
        const video = layer.querySelector("video");
        if (video) {
          if (paused) {
            try { video.pause(); } catch { /* ignore */ }
          } else if (!window.__levitaProjectionFrozen) {
            const p = video.play?.();
            if (p && typeof p.catch === "function") p.catch(() => {});
          }
        }
      }
    }
  };

  const handlePlusVisibility = () => {
    const hidden = Boolean(document.hidden);
    activePlusStates.forEach((state) => {
      if (!state.root || !state.root.isConnected) {
        clearStateTimers(state);
        if (state.stepTimer) {
          clearTimeout(state.stepTimer);
          state.stepTimer = null;
        }
        if (state.fitFrame) {
          window.cancelAnimationFrame(state.fitFrame);
          state.fitFrame = 0;
        }
        state.lastPayload = null;
        activePlusStates.delete(state);
        return;
      }
      setMediaPausedState(state, hidden);
    });
    if (plusVisibilityBound && activePlusStates.size === 0) {
      document.removeEventListener("visibilitychange", handlePlusVisibility);
      plusVisibilityBound = false;
    }
  };

  const trackPlusState = (state) => {
    activePlusStates.add(state);
    if (!plusVisibilityBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handlePlusVisibility);
      plusVisibilityBound = true;
    }
  };

  const normalizeText = (value) => {
    const raw = String(value || "");
    const cached = lruGet(normTextCache, raw);
    if (cached !== undefined) return cached;
    const out =
      window.LevitaShared && typeof window.LevitaShared.normalizeText === "function"
        ? window.LevitaShared.normalizeText(raw).trim()
        : raw.normalize("NFKC").toLowerCase().replace(/ё/g, "е").trim();
    lruSet(normTextCache, raw, out, MAX_NORM_CACHE);
    return out;
  };

  // Pre-normalize category keywords once at init instead of on every slide/media scoring pass.
  const NORMALIZED_CATEGORY_RULES = CATEGORY_RULES.map((rule) => ({
    id: rule.id,
    phrase: (rule.phrase || []).map(normalizeText),
    media: (rule.media || []).map(normalizeText)
  }));
  const NORMALIZED_CATEGORY_MAP = new Map(NORMALIZED_CATEGORY_RULES.map((rule) => [rule.id, rule]));

  const normalizeLineKey = (value) =>
    String(value || "").normalize("NFC").replace(/\s+/g, " ").trim();

  const toTitleCase = (value) => {
    const text = String(value || "").trim();
    if (!text) return "";
    return text
      .toLowerCase()
      .replace(/(^|[\s\-\/\(\["'’«])(\p{L})/giu, (match, prefix, letter) => {
        return `${prefix}${letter.toUpperCase()}`;
      });
  };

  const toSentenceCase = (value) => {
    const text = String(value || "").trim().toLowerCase();
    if (!text) return "";
    return text.replace(/^(\s*["'“”‘’(«]*)(\p{L})/iu, (match, prefix, letter) => {
      return `${prefix}${letter.toUpperCase()}`;
    });
  };

  const isVideoFile = (src) => VIDEO_EXT.test(String(src || ""));
  const isGifFile = (src) => GIF_EXT.test(String(src || ""));
  const isImageFile = (src) => IMAGE_EXT.test(String(src || ""));

  const resolveMediaType = (src, explicitType = "") => {
    const rawType = normalizeText(explicitType);
    if (rawType === "video" || rawType === "movie") return "video";
    if (rawType === "gif") return "gif";
    if (
      rawType === "image" ||
      rawType === "imagem" ||
      rawType === "img" ||
      rawType === "photo" ||
      rawType === "foto"
    ) {
      return isGifFile(src) ? "gif" : "image";
    }
    if (isVideoFile(src)) return "video";
    if (isGifFile(src)) return "gif";
    if (isImageFile(src)) return "image";
    return "image";
  };

  const normalizeMediaEntry = (entry) => {
    if (!entry) return null;
    if (typeof entry === "string") return { src: entry, type: resolveMediaType(entry) };
    if (typeof entry === "object" && entry.src) {
      return {
        ...entry,
        type: resolveMediaType(entry.src, entry.type)
      };
    }
    return null;
  };

  const splitLines = (text) =>
    String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

  const normalizeLyricText = (value) => {
    const lines = String(value || "")
      .normalize("NFC")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter((line) => line.length);
    return lines.join("\n").trim();
  };

  const splitExplicitLines = (text) => {
    if (!text) return [];
    return String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length);
  };

  const hexToRgb = (hex) => {
    const value = String(hex || "").replace("#", "");
    if (value.length !== 6) return null;
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  };

  const colorToCss = (fill) => {
    if (!fill) return null;
    if (typeof fill === "string") return fill;
    if (!fill.color) return null;
    const rgb = hexToRgb(fill.color);
    if (!rgb) return fill.color;
    const alpha = typeof fill.alpha === "number" ? fill.alpha : 1;
    if (alpha >= 1) return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
  };

  const colorToCssForText = (fill) => {
    if (!fill || typeof fill !== "object") return null;
    if (fill.color) {
      const rgb = hexToRgb(fill.color);
      if (rgb) {
        const luminance = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
        if (luminance < 145) return "#ffffff";
      }
    }
    return colorToCss(fill);
  };

  const extractCaptionCandidates = (text) =>
    splitLines(text)
      .map((line) => String(line || "").trim())
      .filter(Boolean)
      .filter((line) => {
        const cleaned = normalizeText(line).replace(/[^\p{L}\p{N}\s]/gu, "").trim();
        if (!cleaned) return false;
        if (MARKER_WORDS.test(cleaned)) return false;
        if (/^\d{1,2}[xх]?$/iu.test(cleaned)) return false;
        if (/^[2-9]\s*(?:vez(?:es)?|раза?|times?)$/iu.test(cleaned)) return false;
        return true;
      })
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean);

  // Nunca trunca nem adiciona "..." — preserva sempre o trecho integral.
  const compactSentence = (candidate) =>
    String(candidate || "").replace(/\s+/g, " ").trim();

  const cloneRunStyle = (style) => (style && typeof style === "object" ? { ...style } : {});

  const cloneRun = (run, text) => ({
    ...(run && typeof run === "object" ? run : {}),
    type: "text",
    text: String(text || ""),
    style: cloneRunStyle(run?.style)
  });

  const splitParagraphIntoLines = (paragraph) => {
    if (!paragraph || typeof paragraph !== "object") return [];
    const baseParagraph = {
      ...paragraph,
      style: paragraph?.style && typeof paragraph.style === "object" ? { ...paragraph.style } : {}
    };
    const runs = Array.isArray(paragraph?.runs) ? paragraph.runs : [];

    if (!runs.length) {
      return String(paragraph?.text || "")
        .replace(/\r/g, "")
        .split("\n")
        .map((line) => String(line || "").trim())
        .filter((line) => line.length)
        .map((line) => ({
          ...baseParagraph,
          text: line,
          runs: [cloneRun({ style: baseParagraph.style || {} }, line)]
        }));
    }

    const lines = [];
    let currentRuns = [];

    const flushLine = () => {
      if (!currentRuns.length) return;
      const text = currentRuns.map((run) => String(run?.text || "")).join("").trim();
      if (text) {
        lines.push({
          ...baseParagraph,
          text,
          runs: currentRuns.map((run) => ({
            ...run,
            style: cloneRunStyle(run?.style)
          }))
        });
      }
      currentRuns = [];
    };

    runs.forEach((run) => {
      if (!run || run.type === "break") {
        flushLine();
        return;
      }
      const normalized = String(run.text || "").replace(/\r/g, "");
      const parts = normalized.split("\n");
      parts.forEach((part, index) => {
        if (part.length) {
          currentRuns.push(cloneRun(run, part));
        }
        if (index < parts.length - 1) {
          flushLine();
        }
      });
    });

    flushLine();
    return lines;
  };

  const normalizeRichParagraphLines = (paragraphs) => {
    if (!Array.isArray(paragraphs) || !paragraphs.length) return [];
    return paragraphs.flatMap((paragraph) => splitParagraphIntoLines(paragraph));
  };

  const selectParagraphsForLines = (paragraphs, lines) => {
    if (!Array.isArray(paragraphs) || !paragraphs.length) return [];
    if (!Array.isArray(lines) || !lines.length) return [];
    const remaining = normalizeRichParagraphLines(paragraphs);
    const selected = [];
    lines.forEach((line) => {
      const key = normalizeLineKey(line);
      if (!key) return;
      const idx = remaining.findIndex((para) => normalizeLineKey(para?.text) === key);
      if (idx >= 0) {
        const paragraph = remaining[idx];
        const runText = paragraph.runs.map((run) => run.text || "").join("").trim();
        selected.push(runText === key ? paragraph : { text: line, runs: [] });
        remaining.splice(idx, 1);
      } else {
        selected.push({ text: String(line || ""), runs: [] });
      }
    });
    return selected;
  };

  const buildRichHtmlFromParagraphs = (paragraphs, options = {}) => {
    if (!Array.isArray(paragraphs) || !paragraphs.length) return "";
    const transformText = typeof options.transform === "function" ? options.transform : null;
    const parts = paragraphs.map((para) => {
      const runs = Array.isArray(para?.runs) ? para.runs : [];
      if (runs.length) {
        return runs
          .map((run) => {
            if (!run || run.type === "break") return "<br />";
            const raw = String(run.text || "");
            const text = transformText ? transformText(raw) : raw;
            const style = run.style || {};
            const styles = [];
            const color = colorToCssForText(style.color);
            if (color) {
              styles.push(`color:${color}`);
            }
            if (style.bold) styles.push("font-weight:900");
            if (style.italic) styles.push("font-style:italic");
            if (style.underline) styles.push("text-decoration:underline");
            const safeText = escapeHtml(text).replace(/\n+/g, "<br />");
            return styles.length
              ? `<span style="${styles.join(";")}">${safeText}</span>`
              : safeText;
          })
          .join("");
      }
      const rawText = String(para?.text || "");
      const line = transformText ? transformText(rawText) : rawText;
      return escapeHtml(line);
    });
    return parts.join("<br />");
  };

  const extractCaptionPhrase = (text, slideIndex = 0, previousPhrase = "") => {
    const candidates = extractCaptionCandidates(text);
    if (!candidates.length) return "";
    const index = Math.max(0, Number(slideIndex || 0));

    if (candidates.length === 1) {
      return compactSentence(candidates[0]);
    }

    const normalizedPrevious = normalizeText(previousPhrase);
    const byIndex = candidates[index % candidates.length];
    const normalizedByIndex = normalizeText(byIndex);
    if (!normalizedPrevious || normalizedByIndex !== normalizedPrevious) {
      return compactSentence(byIndex);
    }

    const firstDifferent = candidates.find(
      (item) => normalizeText(item) !== normalizedPrevious
    );
    return compactSentence(firstDifferent || byIndex);
  };

  const splitFallbackChunks = (line, maxLine = 38) => {
    const safe = String(line || "").replace(/\s+/g, " ").trim();
    if (!safe) return [];
    if (safe.length <= maxLine) return [safe];
    const chunks = [];
    let remaining = safe;
    while (remaining.length > maxLine) {
      let cut = -1;
      for (const sep of [",", ";", ":", "—", "–", ".", "!", "?"]) {
        const idx = remaining.lastIndexOf(sep, maxLine);
        if (idx >= Math.floor(maxLine * 0.45) && idx > cut) cut = idx + 1;
      }
      if (cut < 0) {
        const sp = remaining.lastIndexOf(" ", maxLine);
        cut = sp >= Math.floor(maxLine * 0.35) ? sp : remaining.indexOf(" ");
      }
      if (cut <= 0) break;
      const part = remaining.slice(0, cut).trim();
      if (part) chunks.push(part);
      remaining = remaining.slice(cut).trim();
    }
    if (remaining) chunks.push(remaining);
    return chunks;
  };

  const extractPhraseSteps = (text, repeats) => {
    if (window.LevitaPlusSteps && typeof window.LevitaPlusSteps.build === "function") {
      const built = window.LevitaPlusSteps.build(text, { finalStyle: "lyrics", repeats });
      if (Array.isArray(built) && built.length) {
        return built.map((step) => String(step?.text || "").trim()).filter(Boolean);
      }
    }
    const candidates = extractCaptionCandidates(text);
    if (!candidates.length) return [];
    const lines = [];
    for (let i = 0; i < candidates.length; i += 1) {
      lines.push(...splitFallbackChunks(candidates[i], 38));
    }
    const grouped = [];
    for (let i = 0; i < lines.length; i += 1) {
      const first = lines[i];
      const second = lines[i + 1];
      if (second && first.length + second.length + 1 <= 76) {
        grouped.push(`${first}\n${second}`);
        i += 1;
      } else {
        grouped.push(first);
      }
    }
    return grouped;
  };

  const resolveSyncedPhrase = (payload, sourceText, state, repeats) => {
    const sync = payload?.levitaPlusSync;
    const explicit = String(sync?.phrase || "").trim();
    const marker = String(sync?.marker || "").trim();

    if (explicit) {
      return {
        text: explicit,
        special: Boolean(sync?.special) || String(sync?.box || "").toLowerCase() === "center",
        isIntro: Boolean(sync?.isIntro),
        isFinal: Boolean(sync?.isFinal),
        finalWord: String(sync?.finalWord || ""),
        marker
      };
    }

    const stepIndex = Math.max(0, toNumber(sync?.stepIndex, 0));
    const steps = extractPhraseSteps(sourceText, repeats);
    return {
      text: steps.length
        ? steps[Math.min(stepIndex, steps.length - 1)] || steps[0]
        : extractCaptionPhrase(sourceText, Number(payload?.slideIndex || 0), state?.lastPhrase || ""),
      special: false,
      isIntro: false,
      isFinal: false,
      finalWord: "",
      marker
    };
  };

  const inferCategory = (phrase) => {
    const text = normalizeText(phrase);
    if (!text) return "generic";
    let bestId = "generic";
    let bestScore = 0;
    for (let i = 0; i < NORMALIZED_CATEGORY_RULES.length; i += 1) {
      const rule = NORMALIZED_CATEGORY_RULES[i];
      let score = 0;
      const tokens = rule.phrase;
      for (let j = 0; j < tokens.length; j += 1) {
        if (text.includes(tokens[j])) score += 2;
      }
      if (score > bestScore) {
        bestId = rule.id;
        bestScore = score;
      }
    }
    return bestId;
  };

  const buildMediaPool = (payload) => {
    const raw = [
      ...(Array.isArray(payload?.levitaPlus?.media) ? payload.levitaPlus.media : []),
      ...(Array.isArray(payload?.media) ? payload.media : []),
      ...(Array.isArray(payload?.globalMedia) ? payload.globalMedia : [])
    ];
    if (!raw.length && payload?.slide?.background?.image) {
      raw.push({ src: payload.slide.background.image, type: "image" });
    }

    const seen = new Set();
    const pool = [];
    raw.forEach((entry) => {
      const normalized = normalizeMediaEntry(entry);
      if (!normalized?.src) return;
      const key = String(normalized.src).trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      pool.push({
        src: key,
        type: normalized.type || "",
        tags: Array.isArray(normalized.tags) ? normalized.tags.map((tag) => normalizeText(tag)) : []
      });
    });
    return pool;
  };

  const getPayloadMediaPlanItems = (payload) => {
    const rawItems = Array.isArray(payload?.levitaPlusSync?.mediaPlan?.items)
      ? payload.levitaPlusSync.mediaPlan.items
      : [];
    if (!rawItems.length) return [];
    const seen = new Set();
    return rawItems
      .map((entry, index) => {
        const normalized = normalizeMediaEntry(entry);
        if (!normalized?.src) return null;
        return {
          ...normalized,
          planIndex: Number.isFinite(Number(entry?.planIndex)) ? Number(entry.planIndex) : index,
          role: String(entry?.role || (index === 0 ? "primary" : "backup"))
        };
      })
      .filter((entry) => {
        const src = String(entry?.src || "").trim();
        if (!src || seen.has(src)) return false;
        seen.add(src);
        return true;
      });
  };

  const getRequestedMediaFromPayload = (payload) => {
    const items = getPayloadMediaPlanItems(payload);
    if (!items.length) return null;
    const requestedSrc = String(payload?.levitaPlusSync?.mediaSrc || "");
    const requestedIndex = clamp(
      Math.round(toNumber(payload?.levitaPlusSync?.mediaPlanIndex, 0)),
      0,
      Math.max(0, items.length - 1)
    );
    return items.find((item) => item.src === requestedSrc) || items[requestedIndex] || null;
  };

  const isMediaDrivenPayload = (payload) => Boolean(payload?.levitaPlusSync?.mediaDriven);

  const pickMediaFromPlan = (state, payload, offset = 0, options = {}) => {
    const items = getPayloadMediaPlanItems(payload);
    if (!items.length) return null;
    const excludeSrc = String(options.excludeSrc || "");
    const hasUnblocked = items.some((item) => !isMediaTemporarilyBlocked(state, item));
    const baseIndex = options.fromStart
      ? 0
      : clamp(Math.round(toNumber(state?.mediaPlanIndex, 0)), 0, Math.max(0, items.length - 1));
    const startIndex = baseIndex + Math.max(0, Math.round(toNumber(offset, 0)));

    for (let cursor = 0; cursor < items.length; cursor += 1) {
      const index =
        options.wrap === false
          ? startIndex + cursor
          : (startIndex + cursor) % items.length;
      if (index >= items.length) break;
      const candidate = items[index];
      if (!candidate) continue;
      if (excludeSrc && items.length > 1 && String(candidate.src || "") === excludeSrc) continue;
      if (hasUnblocked && isMediaTemporarilyBlocked(state, candidate)) continue;
      return candidate;
    }

    return items[clamp(baseIndex, 0, items.length - 1)] || null;
  };

  const buildFallbackMediaList = (state, payload, phraseCategory, primaryMedia) => {
    const plannedItems = getPayloadMediaPlanItems(payload);
    if (plannedItems.length) {
      const currentPlanIndex = Number.isFinite(Number(primaryMedia?.planIndex))
        ? Number(primaryMedia.planIndex)
        : clamp(Math.round(toNumber(state?.mediaPlanIndex, 0)), 0, Math.max(0, plannedItems.length - 1));
      const candidates = [];
      for (let offset = 1; offset < plannedItems.length; offset += 1) {
        const candidate = plannedItems[(currentPlanIndex + offset) % plannedItems.length];
        if (!candidate) continue;
        if (String(candidate?.src || "") === String(primaryMedia?.src || "")) continue;
        candidates.push(candidate);
      }
      return candidates;
    }

    return rankMediaCandidates(
      state,
      payload,
      phraseCategory,
      `${state.lastSlideKey || "slide"}::fallback`,
      1,
      { deterministicOnly: true }
    ).filter((item) => String(item?.src || "") !== String(primaryMedia?.src || ""));
  };

  const mediaScore = (media, category, seed, offset = 0) => {
    const src = String(media?.src || "");
    if (!src) return -10000;
    let score = 0;
    const name = normalizeText(src);
    const mediaType = resolveMediaType(src, media?.type || "");
    if (mediaType === "video") score += 8;
    if (mediaType === "gif") score += 5;

    const rule = NORMALIZED_CATEGORY_MAP.get(category);
    if (rule) {
      const tokens = rule.media;
      for (let i = 0; i < tokens.length; i += 1) {
        if (name.includes(tokens[i])) score += 32;
      }
    }

    if (media.tags && media.tags.includes(category)) score += 48;
    const deterministic = hashString(`${seed}::${src}::${offset}`);
    score += (deterministic % 1000) / 1000;
    return score;
  };

  const rankMediaCandidates = (state, payload, category, seed, offset = 0, options = {}) => {
    const pool = buildMediaPool(payload);
    if (!pool.length) return [];
    const excludeSrc = String(options.excludeSrc || "");
    const deterministicOnly = Boolean(options.deterministicOnly);
    const recentSet = deterministicOnly
      ? new Set()
      : new Set([
          ...state.recentMedia,
          ...(excludeSrc ? [excludeSrc] : []),
          ...(state.currentMediaSrc ? [state.currentMediaSrc] : [])
        ]);
    let candidates = pool;
    if (candidates.length > 1) {
      const available = candidates.filter((item) => !isMediaTemporarilyBlocked(state, item));
      if (available.length) {
        candidates = available;
      }
    }
    if (candidates.length > 1 && excludeSrc) {
      const withoutExcluded = candidates.filter((item) => String(item?.src || "") !== excludeSrc);
      if (withoutExcluded.length) {
        candidates = withoutExcluded;
      }
    }
    if (candidates.length > 1 && !deterministicOnly) {
      const nonRecent = candidates.filter((item) => !recentSet.has(String(item?.src || "")));
      if (nonRecent.length) {
        candidates = nonRecent;
      } else if (excludeSrc) {
        const nonCurrent = candidates.filter((item) => String(item?.src || "") !== excludeSrc);
        if (nonCurrent.length) candidates = nonCurrent;
      }
    }

    return candidates
      .map((media) => ({
        media,
        score: mediaScore(media, category, seed, offset)
      }))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return String(a.media?.src || "").localeCompare(String(b.media?.src || ""));
      })
      .map((item) => item.media);
  };

  const pickNextMedia = (state, payload, category, seed, offset = 0, options = {}) => {
    const ranked = rankMediaCandidates(state, payload, category, seed, offset, options);
    if (!ranked.length) return null;
    if (!options.deterministicOnly) {
      const baseCursor = Number.isFinite(state.mediaPickCursor) ? state.mediaPickCursor : 0;
      const pickIndex = Math.abs(baseCursor + Number(offset || 0)) % ranked.length;
      state.mediaPickCursor = baseCursor + 1;
      return ranked[pickIndex] || ranked[0] || null;
    }
    const pickIndex = hashString(`${seed}::pick::${category}::${offset}`) % ranked.length;
    return ranked[pickIndex] || ranked[0] || null;
  };

  const resolveMediaSrc = (helpers, payload, src) => {
    if (!src) return "";
    if (ABSOLUTE_SRC.test(src)) return src;
    return helpers.resolveAsset(payload.mediaAssetBase || payload.assetBase, src);
  };

  const registerRecent = (state, src, slideKey) => {
    if (!src) return;
    state.recentMedia = [src, ...state.recentMedia.filter((item) => item !== src)];
    state.recentMedia = state.recentMedia.slice(0, state.maxRecent);
    if (state.mediaHistory) {
      state.mediaHistory = [src, ...state.mediaHistory.filter((item) => item !== src)];
      state.mediaHistory = state.mediaHistory.slice(0, state.maxHistory);
    }
    if (slideKey && state.slideMediaMap) {
      lruSet(state.slideMediaMap, slideKey, src, MAX_SLIDE_MEDIA_MAP);
    }
  };

  const getMediaFailureKey = (media) => String(media?.src || "").trim();

  const isMediaTemporarilyBlocked = (state, media) => {
    const key = getMediaFailureKey(media);
    if (!key || !(state.failedMedia instanceof Map)) return false;
    const info = state.failedMedia.get(key);
    if (!info) return false;
    const until = Number(info.until || 0);
    if (until > Date.now()) return true;
    state.failedMedia.delete(key);
    return false;
  };

  const registerMediaFailure = (state, media) => {
    const key = getMediaFailureKey(media);
    if (!key) return;
    if (!(state.failedMedia instanceof Map)) {
      state.failedMedia = new Map();
    }
    const previous = state.failedMedia.get(key) || {};
    const count = Math.max(1, Number(previous.count || 0) + 1);
    const cooldownMs = Math.min(5 * 60 * 1000, 15000 * count);
    state.failedMedia.set(key, {
      count,
      until: Date.now() + cooldownMs
    });
  };

  const registerMediaSuccess = (state, media) => {
    const key = getMediaFailureKey(media);
    if (!key || !(state.failedMedia instanceof Map)) return;
    state.failedMedia.delete(key);
  };

  const disposeMediaNode = (node) => {
    if (!node) return;
    if (node.tagName === "VIDEO") {
      try {
        node.pause();
        node.removeAttribute("src");
        node.load();
      } catch (error) {
        // ignore cleanup race
      }
    }
    if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
  };

  const trimPreparedMediaCache = (state, keepKeys = []) => {
    if (!(state.mediaCache instanceof Map)) return;
    const keep = new Set((keepKeys || []).filter(Boolean));
    while (state.mediaCache.size > state.maxPreparedMedia) {
      const oldestKey = state.mediaCache.keys().next().value;
      if (!oldestKey) break;
      if (keep.has(oldestKey)) {
        const record = state.mediaCache.get(oldestKey);
        state.mediaCache.delete(oldestKey);
        state.mediaCache.set(oldestKey, record);
        if (state.mediaCache.size <= keep.size) break;
        continue;
      }
      const record = state.mediaCache.get(oldestKey);
      state.mediaCache.delete(oldestKey);
      disposeMediaNode(record?.node);
    }
  };

  const resolvePreparedMediaKey = (media, payload, helpers) => {
    const resolvedSrc = resolveMediaSrc(helpers, payload, media?.src || "");
    if (!resolvedSrc) return "";
    const type = resolveMediaType(resolvedSrc, media?.type || "");
    return `${type}::${resolvedSrc}`;
  };

  const applyStaticImageMotionProfile = (record) => {
    if (!record?.node || record.node.tagName !== "IMG") return;
    const node = record.node;
    const mediaType = String(
      record.mediaType || resolveMediaType(node.currentSrc || node.src, record.media?.type || "")
    );
    if (mediaType === "gif") {
      node.classList.remove("levita-plus__image--animated");
      node.classList.add("levita-plus__image--gif");
      return;
    }
    const hash = hashString(record.key || node.currentSrc || node.src || "");
    const motionClass = IMAGE_MOTION_PROFILES[hash % IMAGE_MOTION_PROFILES.length];
    node.classList.remove("levita-plus__image--gif");
    node.classList.add(
      "levita-plus__image--animated",
      "levita-plus__image--focus-x-5",
      "levita-plus__image--focus-y-5",
      motionClass
    );
  };

  const markPreparedMediaReady = (record) => {
    if (!record || record.ready || record.failed) return;
    record.ready = true;
    const waiters = Array.isArray(record.waiters) ? record.waiters.slice() : [];
    record.waiters = [];
    waiters.forEach((notify) => {
      try {
        notify(record);
      } catch (error) {
        // ignore waiter errors
      }
    });
  };

  const markPreparedMediaFailed = (record) => {
    if (!record || record.failed) return;
    record.failed = true;
    const waiters = Array.isArray(record.waiters) ? record.waiters.slice() : [];
    record.waiters = [];
    waiters.forEach((notify) => {
      try {
        notify(null);
      } catch (error) {
        // ignore waiter errors
      }
    });
  };

  const waitForPreparedMedia = (record, timeoutMs = 3600) =>
    new Promise((resolve) => {
      if (!record) {
        resolve(null);
        return;
      }
      if (record.ready) {
        resolve(record);
        return;
      }
      if (record.failed) {
        resolve(null);
        return;
      }
      const timeout = window.setTimeout(() => {
        record.waiters = (record.waiters || []).filter((notify) => notify !== settle);
        resolve(record.ready ? record : null);
      }, Math.max(100, timeoutMs));
      const settle = (value) => {
        window.clearTimeout(timeout);
        resolve(value);
      };
      record.waiters = Array.isArray(record.waiters) ? record.waiters : [];
      record.waiters.push(settle);
    });

  const restartVideoPlayback = (video) => {
    if (!video || video.tagName !== "VIDEO") return;
    try {
      video.currentTime = 0;
    } catch (error) {
      // ignore seek race
    }
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {});
    }
  };

  const attachAutoAdvanceOnEnd = ({ node, state, payload, helpers, phraseCategory }) => {
    if (!node || node.tagName !== "VIDEO") return;
    if (typeof node.__levitaPlusOnEnded === "function") {
      node.removeEventListener("ended", node.__levitaPlusOnEnded);
    }
    node.loop = isMediaDrivenPayload(payload);
    if (node.loop) {
      node.__levitaPlusOnEnded = null;
      return;
    }
    const sessionToken = state.sessionToken;
    const endedHandler = () => {
      if (sessionToken !== state.sessionToken) return;
      state.autoSequence = Number.isFinite(state.autoSequence) ? state.autoSequence + 1 : 1;
      const nextMedia =
        pickMediaFromPlan(state, payload, 1, {
          excludeSrc: state.currentMediaSrc || "",
          fromStart: false
        }) ||
        pickNextMedia(
          state,
          payload,
          phraseCategory,
          `${state.lastSlideKey || "slide"}::auto`,
          state.autoSequence,
          { excludeSrc: state.currentMediaSrc || "", deterministicOnly: false }
        );
      if (!nextMedia) {
        restartVideoPlayback(node);
        return;
      }
      const previousKey = String(state.activeMediaKey || "");
      swapMediaLayer(state, nextMedia, payload, helpers, phraseCategory);
      scheduleStateTimer(state, () => {
        if (sessionToken !== state.sessionToken) return;
        if (String(state.activeMediaKey || "") !== previousKey) return;
        if (node !== state.layers[state.activeLayer]?.querySelector("video")) return;
        restartVideoPlayback(node);
      }, 1200);
    };
    node.__levitaPlusOnEnded = endedHandler;
    node.addEventListener("ended", endedHandler);
  };

  const createMediaNode = ({ media, payload, helpers, preloadMode = "auto" }) => {
    const src = resolveMediaSrc(helpers, payload, media?.src || "");
    if (!src) return null;
    const mediaType = resolveMediaType(src, media?.type || "");
    if (mediaType === "video") {
      const video = document.createElement("video");
      video.className = "levita-plus__video";
      video.src = src;
      video.autoplay = false;
      video.loop = false;
      video.muted = true;
      video.playsInline = true;
      video.preload = preloadMode;
      return video;
    }
    const img = document.createElement("img");
    img.className =
      mediaType === "gif" ? "levita-plus__image levita-plus__image--gif" : "levita-plus__image";
    img.src = src;
    img.alt = "";
    img.decoding = "async";
    img.loading = "eager";
    return img;
  };

  const prepareMediaRecord = ({ state, media, payload, helpers, isPrimary = true }) => {
    if (!(state.mediaCache instanceof Map) || !media) return null;
    const key = resolvePreparedMediaKey(media, payload, helpers);
    if (!key) return null;

    const existing = state.mediaCache.get(key);
    if (existing) {
      if (existing.failed && !isMediaTemporarilyBlocked(state, existing.media)) {
        disposeMediaNode(existing.node);
        state.mediaCache.delete(key);
      } else {
        if (
          isPrimary &&
          existing.node?.tagName === "VIDEO" &&
          existing.node.preload === "metadata" &&
          !state.isPreview
        ) {
          existing.node.preload = "auto";
        }
        existing.media = media;
        state.mediaCache.delete(key);
        state.mediaCache.set(key, existing);
        return existing;
      }
    }

    // Em modo prévia ou pré-carregamento secundário, usa preload="metadata" para não saturar CPU/disco
    const preloadMode = state.isPreview || !isPrimary ? "metadata" : "auto";
    const node = createMediaNode({ media, payload, helpers, preloadMode });
    if (!node) return null;

    const record = {
      key,
      media,
      node,
      resolvedSrc: resolveMediaSrc(helpers, payload, media?.src || ""),
      ready: false,
      failed: false,
      waiters: []
    };
    state.mediaCache.set(key, record);
    record.mediaType = resolveMediaType(
      node.currentSrc || node.src || media?.src || "",
      media?.type || ""
    );

    if (state.preloadRackEl && node.tagName === "VIDEO" && node.parentNode !== state.preloadRackEl) {
      state.preloadRackEl.appendChild(node);
    }

    if (node.tagName === "VIDEO") {
      if (node.readyState >= 2) {
        markPreparedMediaReady(record);
      } else {
        const markReadyEvent = state.isPreview ? "loadedmetadata" : "loadeddata";
        node.addEventListener(markReadyEvent, () => markPreparedMediaReady(record), { once: true });
        node.addEventListener("canplay", () => markPreparedMediaReady(record), { once: true });
        node.addEventListener(
          "error",
          () => {
            registerMediaFailure(state, media);
            markPreparedMediaFailed(record);
          },
          { once: true }
        );
        try {
          node.load();
        } catch (error) {
          registerMediaFailure(state, media);
          markPreparedMediaFailed(record);
        }
      }
    } else if (node.complete && node.naturalWidth > 0) {
      applyStaticImageMotionProfile(record);
      markPreparedMediaReady(record);
    } else {
      node.addEventListener(
        "load",
        () => {
          applyStaticImageMotionProfile(record);
          markPreparedMediaReady(record);
        },
        { once: true }
      );
      node.addEventListener(
        "error",
        () => {
          registerMediaFailure(state, media);
          markPreparedMediaFailed(record);
        },
        { once: true }
      );
    }

    trimPreparedMediaCache(state, [state.activeMediaKey, key]);
    return record;
  };

  const primeLikelyMedia = ({ state, payload, helpers, category, seed }) => {
    if (
      !state ||
      !payload ||
      !helpers ||
      state.isPreview ||
      state.layers.some((layer) => layer.classList.contains("levita-plus__media-layer--preparing")) ||
      !Number.isFinite(state.preloadAhead) ||
      state.preloadAhead <= 0
    ) {
      return;
    }
    const planned = getPayloadMediaPlanItems(payload);
    const ranked = planned.length
      ? (() => {
          const baseIndex = clamp(
            Math.round(toNumber(state?.mediaPlanIndex, 0)),
            0,
            Math.max(0, planned.length - 1)
          );
          const ordered = [];
          for (let offset = 1; offset < planned.length; offset += 1) {
            ordered.push(planned[(baseIndex + offset) % planned.length]);
          }
          return ordered;
        })()
      : rankMediaCandidates(state, payload, category, seed, 0, { deterministicOnly: true });
    const preparedKeys = [];
    ranked.slice(0, state.preloadAhead).forEach((media) => {
      const record = prepareMediaRecord({ state, media, payload, helpers, isPrimary: false });
      if (record?.key) preparedKeys.push(record.key);
    });
    trimPreparedMediaCache(state, [state.activeMediaKey, ...preparedKeys]);
  };

  const ensureShell = (container, state) => {
    if (state.root && state.root.isConnected) {
      renderer.updateStageScale?.(container);
      return;
    }

    if (state.stepTimer) {
      clearTimeout(state.stepTimer);
      state.stepTimer = null;
    }
    clearStateTimers(state);
    if (state.mediaCache instanceof Map) {
      state.mediaCache.forEach((record) => disposeMediaNode(record?.node));
      state.mediaCache.clear();
    }
    state.activeMediaKey = "";
    state.currentMediaSrc = "";
    state.activeMediaStartedAtMs = 0;
    state.lastMediaSyncKey = "";
    state.lastStepKey = "";
    state.lastSlideKey = "";
    state.lastSyncStartMs = 0;
    state.hasThemedTitle = false;
    state.titleRenderKey = "";
    state.lastPhrase = "";

    const stageInfo = renderer.ensureStageViewport
      ? renderer.ensureStageViewport(container, null, { cx: 1280, cy: 720, unit: "px" }, { clear: true })
      : null;
    const hostTarget = stageInfo?.viewport || container;

    const root = document.createElement("div");
    root.className = "levita-plus";

    const mediaStack = document.createElement("div");
    mediaStack.className = "levita-plus__media-stack";

    const layerA = document.createElement("div");
    layerA.className = "levita-plus__media-layer";
    const layerB = document.createElement("div");
    layerB.className = "levita-plus__media-layer";
    const preloadRack = document.createElement("div");
    preloadRack.className = "levita-plus__preload-rack";

    const overlay = document.createElement("div");
    overlay.className = "levita-plus__overlay";

    mediaStack.appendChild(layerA);
    mediaStack.appendChild(layerB);
    mediaStack.appendChild(preloadRack);
    mediaStack.appendChild(overlay);

    const content = document.createElement("div");
    content.className = "levita-plus__content";

    const title = document.createElement("div");
    title.className = "levita-plus__title hidden";

    const repeatBadge = document.createElement("div");
    repeatBadge.className = "levita-plus__repeat-badge hidden";

    const caption = document.createElement("div");
    caption.className = "levita-plus__caption";
    const lyrics = document.createElement("div");
    lyrics.className = "levita-plus__lyrics monitor-text";
    caption.appendChild(lyrics);

    const focus = document.createElement("div");
    focus.className = "levita-plus__focus hidden";
    const focusText = document.createElement("div");
    focusText.className = "levita-plus__focus-text monitor-text";
    focus.appendChild(focusText);

    content.appendChild(title);
    content.appendChild(repeatBadge);
    content.appendChild(focus);
    content.appendChild(caption);
    root.appendChild(mediaStack);
    root.appendChild(content);
    hostTarget.appendChild(root);

    state.root = root;
    state.layers = [layerA, layerB];
    state.preloadRackEl = preloadRack;
    state.activeLayer = 0;
    state.titleEl = title;
    state.titleRenderKey = "";
    state.markerEl = repeatBadge;
    state.captionEl = caption;
    state.lyricsEl = lyrics;
    state.focusEl = focus;
    state.focusTextEl = focusText;
    state.lastSlideKey = "";
    state.lastSyncStartMs = 0;
  };

  const alignVideoToSyncPoint = (video, payload, syncStartOverride = 0) => {
    if (!video || video.tagName !== "VIDEO") return;
    const syncStartMs = Number(
      syncStartOverride ||
        payload?.levitaPlusSync?.mediaStartedAtMs ||
        payload?.levitaPlusSync?.slideStartedAtMs ||
        0
    );
    if (!Number.isFinite(syncStartMs) || syncStartMs <= 0) return;
    const applySyncTime = () => {
      const duration = Number(video.duration);
      if (!Number.isFinite(duration) || duration <= 0) return;
      const elapsed = Math.max(0, (Date.now() - syncStartMs) / 1000);
      const point = elapsed % duration;
      try {
        video.currentTime = clamp(point, 0, Math.max(0, duration - 0.01));
      } catch (error) {
        // ignore seek race
      }
    };
    if (video.readyState >= 1) {
      applySyncTime();
      return;
    }
    video.addEventListener("loadedmetadata", applySyncTime, { once: true });
  };

  const resyncActiveVideo = (state, payload) => {
    if (!state?.layers?.length) return;
    const activeLayer = state.layers[state.activeLayer];
    if (!activeLayer) return;
    const video = activeLayer.querySelector("video");
    if (!video || video.readyState < 1) return;

    const syncStartMs = Number(
      state?.activeMediaStartedAtMs ||
        payload?.levitaPlusSync?.mediaStartedAtMs ||
        payload?.levitaPlusSync?.slideStartedAtMs ||
        0
    );
    if (!Number.isFinite(syncStartMs) || syncStartMs <= 0) return;
    const duration = Number(video.duration || 0);
    if (!Number.isFinite(duration) || duration <= 0) return;

    const elapsedSeconds = Math.max(0, (Date.now() - syncStartMs) / 1000);
    const targetTime = elapsedSeconds % duration;
    const currentTime = Number(video.currentTime || 0);
    if (Math.abs(currentTime - targetTime) <= 0.45) return;

    try {
      video.currentTime = clamp(targetTime, 0, Math.max(0, duration - 0.01));
    } catch (error) {
      // ignore seek race
    }
  };

  function swapMediaLayer(state, media, payload, helpers, phraseCategory) {
    if (!state.layers.length || !media) return;
    const requestedKey = resolvePreparedMediaKey(media, payload, helpers);
    if (requestedKey && requestedKey === String(state.activeMediaKey || "")) {
      const inactiveLayer = state.layers[state.activeLayer === 0 ? 1 : 0];
      if (inactiveLayer?.classList.contains("levita-plus__media-layer--preparing")) {
        inactiveLayer.querySelector("video")?.pause();
        inactiveLayer.replaceChildren();
        inactiveLayer.classList.remove("levita-plus__media-layer--preparing");
      }
      if (Number.isFinite(Number(media?.planIndex))) {
        state.mediaPlanIndex = Number(media.planIndex);
      }
      primeLikelyMedia({
        state,
        payload,
        helpers,
        category: phraseCategory,
        seed: `${state.lastSlideKey || "slide"}::hold`
      });
      const activeLayer = state.layers[state.activeLayer];
      const activeVideo = activeLayer?.querySelector("video");
      if (activeVideo) {
        const syncStartMs = Number(
          payload?.levitaPlusSync?.mediaStartedAtMs ||
            payload?.levitaPlusSync?.slideStartedAtMs ||
            0
        );
        if (Number.isFinite(syncStartMs) && syncStartMs > 0) {
          state.activeMediaStartedAtMs = syncStartMs;
          alignVideoToSyncPoint(activeVideo, payload, syncStartMs);
        }
        attachAutoAdvanceOnEnd({
          node: activeVideo,
          state,
          payload,
          helpers,
          phraseCategory
        });
        const playPromise = activeVideo.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {});
        }
      }
      return;
    }

    const nextSlot = state.activeLayer === 0 ? 1 : 0;
    const nextLayer = state.layers[nextSlot];
    const currentLayer = state.layers[state.activeLayer];
    if (!nextLayer || !currentLayer) return;

    const sessionToken = state.sessionToken;
    const primary = prepareMediaRecord({ state, media, payload, helpers, isPrimary: true });
    if (!primary) return;

    nextLayer.classList.add("levita-plus__media-layer--preparing");

    const activateRecord = (record) => {
      if (!record || sessionToken !== state.sessionToken) return false;
      const currentVisibleNode = currentLayer.querySelector("video, img");
      const switchStartedAtMs =
        Number(payload?.levitaPlusSync?.mediaStartedAtMs || 0) > 0
          ? Number(payload.levitaPlusSync.mediaStartedAtMs)
          : Number(payload?.levitaPlusSync?.slideStartedAtMs || 0) > 0
            ? Number(payload.levitaPlusSync.slideStartedAtMs)
            : Date.now();
      const finalizeSwitch = () => {
        if (sessionToken !== state.sessionToken) return false;
        nextLayer.classList.remove("levita-plus__media-layer--preparing");
        nextLayer.classList.add("levita-plus__media-layer--active");
        currentLayer.classList.remove("levita-plus__media-layer--active");
        state.activeLayer = nextSlot;
        state.currentMediaSrc = String(record.media?.src || "");
        state.activeMediaKey = record.key;
        state.activeMediaStartedAtMs = switchStartedAtMs;
        state.mediaPlanIndex = Number.isFinite(Number(record.media?.planIndex))
          ? Number(record.media.planIndex)
          : state.mediaPlanIndex;
        registerMediaSuccess(state, record.media);
        registerRecent(state, String(record.media?.src || ""));
        scheduleStateTimer(state, () => {
          if (state.activeLayer !== nextSlot || currentLayer.firstElementChild !== currentVisibleNode) return;
          if (currentVisibleNode?.tagName === "VIDEO") {
            try {
              currentVisibleNode.pause();
            } catch (e) {
              // ignore
            }
          }
          currentLayer.replaceChildren();
        }, 580);
        return true;
      };

      nextLayer.replaceChildren();
      nextLayer.appendChild(record.node);

      if (record.node.tagName === "VIDEO") {
        const video = record.node;
        const activationKey = record.key;
        let activated = false;
        const commitSwitch = () => {
          if (activated || sessionToken !== state.sessionToken) return;
          if (video.readyState < 2 || Number(video.videoWidth || 0) <= 0) return;
          activated = true;
          finalizeSwitch();
        };
        alignVideoToSyncPoint(video, payload, switchStartedAtMs);
        attachAutoAdvanceOnEnd({
          node: video,
          state,
          payload,
          helpers,
          phraseCategory
        });
        video.addEventListener(
          "playing",
          () => {
            commitSwitch();
            resyncActiveVideo(state, state.lastPayload || payload);
          },
          { once: true }
        );
        video.addEventListener(
          "error",
          () => {
            if (sessionToken !== state.sessionToken) return;
            const stillPreparingThisNode =
              nextLayer.contains(video) && String(activationKey || "") === String(record.key || "");
            const stillActiveThisNode =
              state.layers[state.activeLayer]?.querySelector("video") === video;
            if (!stillPreparingThisNode && !stillActiveThisNode) return;
            const fallbackMedia =
              pickMediaFromPlan(state, payload, 1, {
                excludeSrc: String(record.media?.src || ""),
                fromStart: false
              }) ||
              pickNextMedia(
                state,
                payload,
                phraseCategory,
                `${state.lastSlideKey || "slide"}::recover`,
                1,
                { deterministicOnly: true }
              );
            if (!fallbackMedia || fallbackMedia.src === record.media.src) {
              const currentVideo = currentLayer.querySelector("video");
              if (currentVideo) {
                restartVideoPlayback(currentVideo);
              }
              registerMediaFailure(state, record.media);
              holdCurrentLayer();
              return;
            }
            registerMediaFailure(state, record.media);
            swapMediaLayer(state, fallbackMedia, payload, helpers, phraseCategory);
          },
          { once: true }
        );
        video.addEventListener("loadeddata", commitSwitch, { once: true });
        video.addEventListener("timeupdate", commitSwitch, { once: true });
        const playPromise = video.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {});
        }
        scheduleStateTimer(state, () => {
          if (
            !video.error &&
            video.readyState >= 2 &&
            Number(video.videoWidth || 0) > 0 &&
            (video.currentTime > 0 || !video.paused)
          ) {
            commitSwitch();
          }
        }, currentVisibleNode ? 1200 : 750);
      } else {
        finalizeSwitch();
      }
      return true;
    };

    const holdCurrentLayer = () => {
      if (sessionToken !== state.sessionToken) return;
      nextLayer.classList.remove("levita-plus__media-layer--active");
      nextLayer.classList.remove("levita-plus__media-layer--preparing");
      nextLayer.replaceChildren();
    };

    waitForPreparedMedia(primary, state.mediaReadyTimeoutMs).then(async (record) => {
      if (sessionToken !== state.sessionToken || (record && activateRecord(record))) return;
      const fallbackMedia = buildFallbackMediaList(state, payload, phraseCategory, media)
        .find((item) => !isMediaTemporarilyBlocked(state, item));
      if (fallbackMedia) {
        const fallback = prepareMediaRecord({ state, media: fallbackMedia, payload, helpers });
        if (fallback && fallback.key !== state.activeMediaKey) {
          const ready = await waitForPreparedMedia(fallback, state.mediaReadyTimeoutMs);
          if (ready && activateRecord(ready)) return;
        }
      }
      holdCurrentLayer();
    });
  }

  const setTextAnimated = (element, text, options = {}) => {
    if (!element) return;
    const rawText = String(text || "");
    const prevText = String(element.dataset.rawText || "");
    const prevFinal = element.dataset.finalState === "1";
    const rawHtml = String(options.html || "");
    const prevHtml = String(element.dataset.rawHtml || "");
    const nextFinal = Boolean(options.isFinal);
    if (rawText === prevText && prevFinal === nextFinal && rawHtml === prevHtml) {
      return;
    }
    if (rawHtml) {
      element.innerHTML = rawHtml;
    } else {
      element.innerHTML = renderer.helpers?.formatSlideText
        ? renderer.helpers.formatSlideText(rawText)
        : escapeHtml(rawText).replace(/\n+/g, "<br />");
    }
    element.dataset.rawText = rawText;
    element.dataset.rawHtml = rawHtml;
    element.dataset.finalState = nextFinal ? "1" : "0";
    element.classList.toggle("levita-plus__lyrics--final", nextFinal);
    element.classList.remove("levita-plus__step--intro");
    element.classList.remove("levita-plus__lyrics--in");
    element.classList.remove("levita-plus__lyrics--out");
    if (!options.skipIn) {
      element.classList.add("levita-plus__lyrics--in");
    }
    if (options.isIntro) {
      element.classList.add("levita-plus__step--intro");
    }
  };

  const LEVITA_PLUS_TEXT_LAYOUT_CLASSES = [
    "levita-plus__text--lines-1",
    "levita-plus__text--lines-2",
    "levita-plus__text--lines-3",
    "levita-plus__text--lines-4",
    "levita-plus__text--measure-xs",
    "levita-plus__text--measure-sm",
    "levita-plus__text--measure-md",
    "levita-plus__text--measure-lg",
    "levita-plus__text--measure-xl",
    "levita-plus__text--case-upper",
    "levita-plus__text--case-preserve"
  ];

  const syncLyricLayoutClasses = (state, phrase, mode = "caption", options = {}) => {
    if (!state?.root) return;
    const normalizedPhrase = normalizeLyricText(phrase);
    const lines =
      Array.isArray(options.lines) && options.lines.length
        ? options.lines
        : splitExplicitLines(normalizedPhrase);
    const lineCount = Math.max(1, lines.length);
    const longestLineChars = Math.max(1, ...lines.map((line) => line.length));
    const isFocus = mode === "focus";
    const targetEl = isFocus ? state.focusTextEl : state.lyricsEl;
    if (!targetEl) return;

    targetEl.classList.remove(...LEVITA_PLUS_TEXT_LAYOUT_CLASSES);

    const lineClass =
      lineCount <= 1
        ? "levita-plus__text--lines-1"
        : lineCount === 2
          ? "levita-plus__text--lines-2"
          : lineCount === 3
            ? "levita-plus__text--lines-3"
            : "levita-plus__text--lines-4";

    let measureClass = "levita-plus__text--measure-md";
    if (longestLineChars <= 16) {
      measureClass = "levita-plus__text--measure-xs";
    } else if (longestLineChars <= 26) {
      measureClass = "levita-plus__text--measure-sm";
    } else if (longestLineChars <= 38) {
      measureClass = "levita-plus__text--measure-md";
    } else if (longestLineChars <= 52) {
      measureClass = "levita-plus__text--measure-lg";
    } else {
      measureClass = "levita-plus__text--measure-xl";
    }

    targetEl.classList.add(lineClass, measureClass);
    targetEl.classList.toggle("levita-plus__text--case-preserve", Boolean(options.preserveCase));
    targetEl.classList.toggle("levita-plus__text--case-upper", !options.preserveCase);
    targetEl.dataset.lineCount = String(lineCount);
    targetEl.dataset.longestLineChars = String(longestLineChars);
  };

  const setTextFitScale = (targetEl, scale = 1) => {
    if (!targetEl) return;
    const safeScale = clamp(Number(scale) || 1, 0.2, 1.45);
    targetEl.style.setProperty("--levita-plus-fit-scale", String(safeScale));
  };

  // Mede no palco virtual e quebra linhas apenas quando isso permite usar uma fonte maior.
  const syncTextFitClass = (state, mode = "caption") => {
    const isFocus = mode === "focus";
    const targetEl = isFocus ? state?.focusTextEl : state?.lyricsEl;
    const boxEl = isFocus ? state?.focusEl : state?.captionEl;
    if (!targetEl || !boxEl) return;

    const wasHidden = boxEl.classList.contains("hidden");
    if (wasHidden) boxEl.classList.remove("hidden");

    const wrapClass = "levita-plus__text--wrap";
    const fontsReady = !document.fonts || String(document.fonts.status || "").toLowerCase() === "loaded";
    const rawKey = targetEl.dataset.rawText || "";
    const htmlKey = targetEl.dataset.rawHtml || "";
    const cw = boxEl.clientWidth;
    const ch = boxEl.clientHeight;
    const layoutKey = `${mode}|${cw}x${ch}|${targetEl.className.replace(wrapClass, "")}|${rawKey}|${htmlKey}`;
    if (fontsReady && cw > 0 && ch > 0) {
      const cached = lruGet(plusFitCache, layoutKey);
      if (cached) {
        targetEl.classList.toggle(wrapClass, cached.wrap);
        setTextFitScale(targetEl, cached.scale);
        if (wasHidden) boxEl.classList.add("hidden");
        return;
      }
    }

    targetEl.classList.remove(wrapClass);
    setTextFitScale(targetEl, 1);

    const boxStyle = window.getComputedStyle(boxEl);
    const padX =
      (parseFloat(boxStyle.paddingLeft || "0") || 0) +
      (parseFloat(boxStyle.paddingRight || "0") || 0);
    const padY =
      (parseFloat(boxStyle.paddingTop || "0") || 0) +
      (parseFloat(boxStyle.paddingBottom || "0") || 0);
    const boxWidth = Math.max(0, cw - padX);
    const boxHeight = Math.max(0, ch - padY);

    let finalWrap = false;
    let finalScale = 1;
    if (boxWidth > 0 && boxHeight > 0) {
      const measureFit = () => Math.min(
        1,
        (boxWidth + 1) / Math.max(1, targetEl.scrollWidth),
        (boxHeight + 1) / Math.max(1, targetEl.scrollHeight)
      );
      let fit = measureFit();
      if (!isFocus && fit < 0.72 && targetEl.scrollWidth > boxWidth + 1) {
        targetEl.classList.add(wrapClass);
        const wrappedFit = measureFit();
        if (wrappedFit > fit) {
          // Com a fonte menor, a quebra pode ocupar menos linhas do que na primeira medição.
          const candidate = (1 + wrappedFit) / 2;
          setTextFitScale(targetEl, candidate);
          fit = Math.max(wrappedFit, candidate * measureFit());
          finalWrap = true;
        } else {
          targetEl.classList.remove(wrapClass);
        }
      }
      finalScale = fit < 1 ? fit * 0.96 : 1;
      setTextFitScale(targetEl, finalScale);
      if (fontsReady) {
        lruSet(plusFitCache, layoutKey, { wrap: finalWrap, scale: finalScale }, MAX_FIT_CACHE);
      }
    }

    if (wasHidden) boxEl.classList.add("hidden");
  };

  const queueTextFitPass = (state, mode = "caption") => {
    if (!state?.root) return;
    if (state.fitFrame) {
      window.cancelAnimationFrame(state.fitFrame);
      state.fitFrame = 0;
    }
    state.fitFrame = window.requestAnimationFrame(() => {
      state.fitFrame = 0;
      if (!state.root || !state.root.isConnected) return;
      syncTextFitClass(state, mode);
      if (document.fonts?.status === "loading") {
        const { root, lastPhrase } = state;
        document.fonts.ready.then(() => {
          if (root.isConnected && state.root === root && state.lastPhrase === lastPhrase) {
            syncTextFitClass(state, mode);
          }
        });
      }
    });
  };

  const ensureState = (container) => {
    if (container._levitaPlusState) return container._levitaPlusState;
    const state = {
      root: null,
      layers: [],
      preloadRackEl: null,
      activeLayer: 0,
      titleEl: null,
      markerEl: null,
      captionEl: null,
      lyricsEl: null,
      focusEl: null,
      focusTextEl: null,
      currentMediaSrc: "",
      activeMediaKey: "",
      activeMediaStartedAtMs: 0,
      mediaPlanKey: "",
      mediaPlanIndex: 0,
      lastMediaSyncKey: "",
      recentMedia: [],
      maxRecent: 5,
      failedMedia: new Map(),
      mediaCache: new Map(),
      maxPreparedMedia: 2,
      preloadAhead: 1,
      mediaReadyTimeoutMs: 3800,
      lastSlideKey: "",
      lastPhrase: "",
      lastStepKey: "",
      autoSequence: 0,
      mediaPickCursor: 0,
      sessionToken: 0,
      lastPayload: null,
      fitFrame: 0,
      mediaHistory: [],
      maxHistory: 16,
      slideMediaMap: new Map(),
      timers: new Set(),
      stepTimer: null
    };
    container._levitaPlusState = state;
    return state;
  };

  renderer.registerTemplate("levita+", {
    render({ container, payload, helpers, options }) {
      if (!payload || !container) return null;
      const state = ensureState(container);
      const isLightweight = Boolean(
        !payload.isProjection || options?.preview || options?.lightweightPreview || payload.lightweightPreview
      );
      state.isPreview = isLightweight;
      state.preloadAhead = isLightweight ? 0 : 1;
      state.maxPreparedMedia = isLightweight ? 1 : 2;
      state.mediaReadyTimeoutMs = isLightweight ? 2500 : 3800;

      ensureShell(container, state);
      trackPlusState(state);
      state.root.classList.toggle("levita-plus--preview", state.isPreview);
      state.lastPayload = payload;

      const slideIndex = Number(payload.slideIndex || 0);
      const songTitle = payload?.song?.title ? String(payload.song.title) : "Louvor";

      const data = helpers.getLevitaSlideData(payload.slide);
      const sourceText = String(data?.text || "");
      const richParagraphs = Array.isArray(data?.richParagraphs) ? data.richParagraphs : [];
      const phraseState = resolveSyncedPhrase(payload, sourceText, state, data?.repeats);
      const rawDisplayText = phraseState.text || sourceText || songTitle || "LOUVOR";
      const displayText = normalizeLyricText(rawDisplayText) || rawDisplayText;
      const displayBox = String(payload?.levitaPlusSync?.box || "").toLowerCase();
      const isIntro = Boolean(phraseState.isIntro);
      const displayIsFinal = Boolean(phraseState.isFinal && !isIntro);
      const showFocus = displayBox === "center" || isIntro || Boolean(phraseState.special);
      let displayTextForRender = displayText;
      if (phraseState.isIntro) {
        displayTextForRender = toTitleCase(displayText);
      } else if (showFocus) {
        displayTextForRender = toSentenceCase(displayText);
      }

      const captionLines = splitExplicitLines(displayText);
      const focusLines = splitExplicitLines(displayTextForRender);
      const matchedParagraphs = showFocus
        ? []
        : selectParagraphsForLines(richParagraphs, captionLines);
      const captionHtml = matchedParagraphs.length
        ? buildRichHtmlFromParagraphs(matchedParagraphs)
        : "";

      const applyStep = () => {
        if (isIntro) {
          const titleSlideObj =
            payload.themeMeta?.louvorSlides?.find((slide) =>
              String(slide?.themeRole || "").toLowerCase() === "louvor-title"
            ) || payload.themeMeta?.louvorSlides?.[0] || null;
          let titleSlideId = 0;
          if (titleSlideObj && typeof titleSlideObj === "object") {
            titleSlideId = titleSlideIds.get(titleSlideObj) || 0;
            if (!titleSlideId) {
              titleSlideId = nextTitleSlideId++;
              titleSlideIds.set(titleSlideObj, titleSlideId);
            }
          }
          const sSize = payload.themeMeta?.slideSize;
          const titleKey = `${songTitle}|${payload.song?.code || ""}|${payload.themeHref || ""}|${sSize?.cx || 0}x${sSize?.cy || 0}|${titleSlideId}`;
          if (titleKey !== state.titleRenderKey) {
            state.titleEl.classList.remove("hidden");
            state.hasThemedTitle = Boolean(renderer.renderTemplate("levita-title", {
              container: state.titleEl,
              payload
            }));
            state.titleRenderKey = titleKey;
          }
        }
        const themedIntro = isIntro && state.hasThemedTitle;
        state.titleEl.classList.toggle("hidden", !themedIntro);
        state.lastPhrase = displayTextForRender;
        if (state.focusEl) state.focusEl.classList.toggle("hidden", !showFocus || themedIntro);
        if (state.captionEl) state.captionEl.classList.toggle("hidden", showFocus);
        state.root.classList.toggle("levita-plus--intro-active", isIntro);
        state.root.classList.toggle("levita-plus--final-active", displayIsFinal);
        if (themedIntro) return;
        if (showFocus) {
          setTextAnimated(state.focusTextEl, displayTextForRender, {
            isFinal: displayIsFinal,
            finalWord: displayIsFinal ? phraseState.finalWord : "",
            skipIn: isIntro,
            isIntro
          });
          syncLyricLayoutClasses(state, displayTextForRender, "focus", {
            isFinal: displayIsFinal,
            isIntro,
            lines: focusLines,
            preserveCase: true
          });
          queueTextFitPass(state, "focus");
        } else {
          setTextAnimated(state.lyricsEl, displayTextForRender, {
            isFinal: false,
            finalWord: "",
            skipIn: false,
            isIntro: false,
            html: captionHtml
          });
          syncLyricLayoutClasses(state, displayTextForRender, "caption", {
            isFinal: false,
            isIntro: false,
            lines: captionLines,
            preserveCase: false
          });
          queueTextFitPass(state, "caption");
        }
      };

      const stepKey =
        String(payload?.levitaPlusSync?.stepKey || "") ||
        String(payload?.levitaPlusSync?.slideKey || "");
      const shouldTransition = Boolean(stepKey) && stepKey !== state.lastStepKey;
      if (!state.lastStepKey) {
        state.lastStepKey = stepKey || `${songTitle}::${slideIndex}`;
        applyStep();
      } else if (shouldTransition) {
        state.lastStepKey = stepKey;
        if (state.stepTimer) {
          clearTimeout(state.stepTimer);
          state.stepTimer = null;
        }
        [state.lyricsEl, state.focusTextEl].forEach((el) => {
          if (!el) return;
          el.classList.add("levita-plus__lyrics--out");
        });
        state.stepTimer = window.setTimeout(() => {
          [state.lyricsEl, state.focusTextEl].forEach((el) => {
            if (!el) return;
            el.textContent = "";
            el.dataset.rawText = "";
            el.classList.remove("levita-plus__lyrics--out");
          });
          applyStep();
        }, 120);
      } else {
        applyStep();
      }

      // Badge de repetição desativado (CORO / BIS / 2X não exibidos no canto superior direito)
      if (state.markerEl) {
        state.markerEl.textContent = "";
        state.markerEl.classList.add("hidden");
      }

      const songSessionKey =
        String(payload?.levitaPlusSync?.sessionKey || "") ||
        `${songTitle}::${payload.totalSlides || 0}`;
      if (songSessionKey !== state.songSessionKey) {
        clearStateTimers(state);
        state.songSessionKey = songSessionKey;
        state.recentMedia = [];
        state.currentMediaSrc = "";
        state.activeMediaKey = "";
        state.activeMediaStartedAtMs = 0;
        state.mediaPlanKey = "";
        state.mediaPlanIndex = 0;
        state.lastMediaSyncKey = "";
        state.autoSequence = 0;
        state.mediaPickCursor = 0;
        if (state.failedMedia instanceof Map) {
          state.failedMedia.clear();
        }
        if (state.mediaCache instanceof Map) {
          state.mediaCache.forEach((record) => disposeMediaNode(record?.node));
          state.mediaCache.clear();
        }
      }

      const syncSlideKey =
        String(payload?.levitaPlusSync?.stepKey || "") ||
        String(payload?.levitaPlusSync?.slideKey || "");
      const mediaDriven = isMediaDrivenPayload(payload);
      const syncStartMs = Number((mediaDriven
        ? payload?.levitaPlusSync?.mediaStartedAtMs
        : payload?.levitaPlusSync?.slideStartedAtMs) || 0);
      const currentMediaPlanKey = String(payload?.levitaPlusSync?.mediaPlan?.key || "");
      const currentSlideKey = mediaDriven
        ? currentMediaPlanKey || `${songSessionKey}::${slideIndex}`
        : syncSlideKey || `${songSessionKey}::${slideIndex}`;
      const currentMediaSyncKey =
        String(payload?.levitaPlusSync?.mediaSyncKey || "") ||
        [
          currentMediaPlanKey,
          String(payload?.levitaPlusSync?.mediaPlanIndex || 0),
          String(payload?.levitaPlusSync?.mediaStartedAtMs || 0)
        ].join("::");
      const requestedMedia = getRequestedMediaFromPayload(payload);
      const category = inferCategory(displayText);
      if (currentMediaPlanKey !== state.mediaPlanKey) {
        state.mediaPlanKey = currentMediaPlanKey;
        state.mediaPlanIndex = Math.max(0, Number(payload?.levitaPlusSync?.mediaPlanIndex || 0));
      }
      if (
        state.lastSlideKey !== currentSlideKey ||
        state.lastSyncStartMs !== syncStartMs ||
        state.lastMediaSyncKey !== currentMediaSyncKey
      ) {
        state.sessionToken += 1;
        const targetMedia = mediaDriven
          ? requestedMedia ||
            pickMediaFromPlan(state, payload, 0, { fromStart: false }) ||
            pickMediaFromPlan(state, payload, 0, { fromStart: true })
          : requestedMedia ||
            pickMediaFromPlan(state, payload, 0, { fromStart: true }) ||
            pickNextMedia(
              state,
              payload,
              category,
              currentSlideKey,
              0,
              { deterministicOnly: false, excludeSrc: state.currentMediaSrc || "" }
            );
        if (targetMedia) {
          swapMediaLayer(state, targetMedia, payload, helpers, category);
        }
        state.lastSlideKey = currentSlideKey;
        state.lastSyncStartMs = syncStartMs;
        state.lastMediaSyncKey = currentMediaSyncKey;
      } else {
        primeLikelyMedia({
          state,
          payload,
          helpers,
          category,
          seed: `${currentSlideKey}::steady`
        });
      }

      resyncActiveVideo(state, payload);

      return { root: state.root };
    }
  });
})();
