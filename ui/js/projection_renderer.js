/**
 * ============================================================================
 * Levita — Renderizador Unificado de Palco Virtual (UnifiedStageRenderer)
 * ============================================================================
 * Arquitetura Canônica ("Elephant Goldfish Model"):
 * - Todo palco de projeção (.louvor-stage) hospeda um único viewport virtual
 *   (.louvor-stage__viewport) em coordenadas lógicas fixas (padrão 1280x720).
 * - Textos, fontes (pt -> px virtual), quebras de linha, margens e imagens são
 *   renderizados em escala 1:1 dentro do palco virtual de 1280x720 e ajustados
 *   para qualquer tela (miniatura, prévia, editor, projetor HD/4K) usando apenas
 *   CSS GPU transform: translate(-50%, -50%) scale(var(--stage-scale)).
 * - Motor de Animações 60fps (Louvor Infantil / PPTX / Editor Canva):
 *   Executa sequências ordenadas (object.animations[]), gatilhos (on-enter,
 *   with-previous, after-previous, on-click), ondas senoidais (wave), arcos,
 *   órbitas, pêndulos e trajetórias SVG/PPTX (path) usando exclusivamente
 *   transform + opacity via Web Animations API.
 * ============================================================================
 */
(() => {
  const DEFAULT_VIRTUAL_WIDTH = 1280;
  const DEFAULT_VIRTUAL_HEIGHT = 720;
  const EMU_PER_PT = 12700;
  const PT_TO_PX = 96 / 72;
  const EMU_PER_PX = EMU_PER_PT / PT_TO_PX; // 9525 EMU por pixel virtual a 96 DPI
  const ACCESSIBILITY_BEATS_PER_SLIDE = 4;
  const ACCESSIBILITY_MIN_INTERVAL_MS = 650;
  const MAX_FIT_STEPS = 8;
  const FONT_FIT_CACHE_MAX = 256;
  const FONT_FAMILY_CACHE_MAX = 64;
  const MOTION_PATH_CACHE_MAX = 64;
  const DECODED_IMAGES_MAX = 36;

  const RE_MJ_FONT = /^\+mj-(lt|ea|cs)$/i;
  const RE_MN_FONT = /^\+mn-(lt|ea|cs)$/i;
  const RE_CLEAN_REPEAT = /[^\p{L}\p{N}]/gu;
  const RE_NUM_X = /^\d{1,2}[XХ]$/;
  const RE_X_NUM = /^[XХ]\d{1,2}$/;
  const RE_COMBINING = /[\u0300-\u036f]/g;
  const RE_LOUVOR_NUM = /^LOUVOR\s+\d+\b/;
  const RE_CODE_PREFIX = /^\d{1,4}[A-Z]{0,3}\s*[\u2013-]\s*/;
  const RE_PATH_TOKENS = /[MLCQZmlcqz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;
  const RE_PATH_NUM = /^[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?$/;
  const RE_PATH_CMD = /^[MLCQZmlcqzEe]$/;
  const RE_ANIM_ID = /^anim-\d+$/;
  const RE_CLICK_EFFECT = /\bnodeType=["']clickEffect["']/i;
  const RE_ABS_URL = /^(?:levita:|https?:|file:|data:|blob:)/i;

  const templates = {};
  const fontFitCache = new Map();
  const fontFamilyCache = new Map();
  const motionPathCache = new Map();
  const activeAnimControllers = new Set();
  let animVisibilityBound = false;
  let fontsGeneration = 0;
  let fontsReadyHooked = false;

  const lruGet = (cache, key) => {
    if (!cache.has(key)) return undefined;
    const val = cache.get(key);
    cache.delete(key);
    cache.set(key, val);
    return val;
  };

  const lruSet = (cache, key, val, maxSize) => {
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= maxSize) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(key, val);
  };

  const handleGlobalAnimVisibility = () => {
    const hidden = Boolean(document.hidden);
    activeAnimControllers.forEach((ctrl) => ctrl._setVisibilityPaused(hidden));
  };

  const trackAnimController = (ctrl) => {
    activeAnimControllers.add(ctrl);
    if (!animVisibilityBound && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleGlobalAnimVisibility);
      animVisibilityBound = true;
    }
  };

  const untrackAnimController = (ctrl) => {
    activeAnimControllers.delete(ctrl);
    if (animVisibilityBound && activeAnimControllers.size === 0 && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", handleGlobalAnimVisibility);
      animVisibilityBound = false;
    }
  };

  const ensureFontsGenerationHook = () => {
    if (fontsReadyHooked || !document.fonts?.ready) return;
    if (String(document.fonts.status || "").toLowerCase() === "loaded") return;
    fontsReadyHooked = true;
    document.fonts.ready
      .then(() => {
        fontsGeneration += 1;
        fontFitCache.clear();
      })
      .catch(() => {})
      .finally(() => {
        fontsReadyHooked = false;
      });
  };

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const formatSlideText = (text) => {
    if (!text) return "";
    const cleaned = String(text || "").replace(/\r/g, "");
    if (!cleaned) return "";
    return escapeHtml(cleaned).replace(/\n+/g, "<br />");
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

  const fillToCss = (fill) => {
    if (fill?.type !== "gradient") return colorToCss(fill);
    if (typeof fill.gradient === "string") return fill.gradient;
    const stops = (Array.isArray(fill.stops) ? fill.stops : [])
      .map((stop) => {
        const color = colorToCss(stop);
        return color ? `${color} ${clamp(toNumber(stop.position, 0), 0, 100)}%` : "";
      })
      .filter(Boolean);
    if (stops.length < 2) return colorToCss(fill.stops?.[0]);
    return `linear-gradient(${toNumber(fill.angle, 90)}deg, ${stops.join(", ")})`;
  };

  const shadowCss = (shadow, units, unitName) => {
    const color = colorToCss(shadow?.fill);
    if (!color) return "";
    const x = toNumber(shadow.x, 0) * units;
    const y = toNumber(shadow.y, 0) * units;
    const blur = Math.max(0, toNumber(shadow.blur, 0) * units);
    return `${x}${unitName} ${y}${unitName} ${blur}${unitName} ${color}`;
  };

  const nativeTextEffects = (style, sizePt) => {
    const units = 1 / (EMU_PER_PT * Math.max(1, sizePt));
    const outline = style.outline;
    // Só os realces automáticos acompanham o corpo da fonte. No slide
    // original a espessura e a sombra vêm do DrawingML em EMU.
    const width = outline?.autoContrast ? 0.052 : toNumber(outline?.width, 0) * units;
    const ink = colorToCss(outline?.fill);
    const shadow = shadowCss(style.shadow, units, "em");
    const effects = {};
    if (ink && width > 0) {
      effects["-webkit-text-stroke"] = `${width}em ${ink}`;
      effects["paint-order"] = "stroke fill";
      if (outline.autoContrast) {
        effects["text-rendering"] = "geometricPrecision";
        effects["text-shadow"] = `0 0.018em 0.048em ${ink}`;
      }
    }
    if (shadow) effects["text-shadow"] = shadow;
    return effects;
  };

  const colorToCssForText = (fill) => {
    if (typeof fill === "string") return fill;
    if (!fill || typeof fill !== "object") return null;
    if (String(fill.color || "").toUpperCase() === "#000000") {
      const alpha = typeof fill.alpha === "number" ? fill.alpha : 1;
      if (alpha <= 0.6) return null;
    }
    return colorToCss(fill);
  };

  const getTextContrastInk = (fill) => {
    const value = fill?.color || fill;
    const rgb = typeof value === "string" ? hexToRgb(value) : null;
    const luminance = rgb ? 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b : 255;
    return luminance < 135 ? "rgba(255, 255, 255, 0.94)" : "rgba(8, 12, 20, 0.92)";
  };

  const mapAlign = (value) => {
    if (!value) return "left";
    if (value === "ctr" || value === "center" || value === "c") return "center";
    if (value === "r" || value === "right") return "right";
    if (value === "l" || value === "left") return "left";
    if (value === "just" || value === "justify") return "justify";
    return "left";
  };

  const pad2 = (value) => String(value).padStart(2, "0");

  const getTimerText = (mode, totalSeconds, startMs) => {
    if (mode === "clock") {
      const now = new Date();
      return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    }
    const elapsed = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
    const remaining = Math.max(0, totalSeconds - elapsed);
    const minutes = Math.floor(remaining / 60);
    const seconds = remaining % 60;
    return `${pad2(minutes)}:${pad2(seconds)}`;
  };

  const updateTimerElements = (container) => {
    if (!container || (typeof document !== "undefined" && document.hidden)) return;
    const nodes = container.querySelectorAll("[data-timer-mode]");
    if (!nodes.length) return;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const mode = node.dataset.timerMode || "clock";
      const seconds = Number(node.dataset.timerSeconds || 0);
      const startMs = Number(node.dataset.timerStart || Date.now());
      const next = getTimerText(mode, seconds, startMs);
      if (node.textContent !== next) node.textContent = next;
    }
  };

  const ensureTimerUpdates = (container) => {
    if (!container) return;
    if (container._levitaTimerInterval) {
      clearInterval(container._levitaTimerInterval);
      container._levitaTimerInterval = null;
    }
    const hasTimers = container.querySelector("[data-timer-mode]");
    if (!hasTimers) return;
    updateTimerElements(container);
    container._levitaTimerInterval = setInterval(() => {
      if (!container.isConnected) {
        clearInterval(container._levitaTimerInterval);
        container._levitaTimerInterval = null;
        return;
      }
      updateTimerElements(container);
    }, 1000);
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const clearAccessibilityTimer = (state) => {
    if (!state) return;
    if (state.advanceTimer) {
      clearTimeout(state.advanceTimer);
      state.advanceTimer = null;
    }
  };

  const removeAccessibilityOverlay = (container) => {
    if (window.LevitaAccessibilityEngine && typeof window.LevitaAccessibilityEngine.removeOverlay === "function") {
      window.LevitaAccessibilityEngine.removeOverlay(container);
      return;
    }
    if (!container) return;
    const state = container._levitaAccessibilityState;
    if (!state) return;
    clearAccessibilityTimer(state);
    if (state.root && state.root.parentElement) {
      state.root.remove();
    }
    container._levitaAccessibilityState = null;
  };

  const ensureAccessibilityState = (container) => {
    if (!container) return null;
    let state = container._levitaAccessibilityState;
    if (!state) {
      state = {
        root: null,
        frame: null,
        image: null,
        snapshot: null,
        label: null,
        preloader: new Image(),
        advanceTimer: null,
        lastTrackId: "",
        lastGifIndex: -1,
        lastSlideSyncKey: "",
        lastSlideIndex: -1,
        lastPauseToken: 0,
        lastRestartToken: 0,
        paused: false
      };
      container._levitaAccessibilityState = state;
    }
    if (state.root && state.root.isConnected) {
      return state;
    }

    const root = document.createElement("div");
    root.className = "accessibility-overlay";
    root.setAttribute("aria-hidden", "true");

    const frame = document.createElement("div");
    frame.className = "accessibility-overlay__frame";

    const image = document.createElement("img");
    image.className = "accessibility-overlay__gif";
    image.alt = "";
    image.draggable = false;
    image.setAttribute("loading", "eager");
    image.setAttribute("decoding", "sync");

    image.addEventListener("error", () => {
      if (frame) {
        frame.dataset.errorLabel =
          window.LevitaI18n?.t("accessibility.mediaUnavailable", "Mídia indisponível") ||
          "Mídia indisponível";
        frame.classList.add("accessibility-overlay__frame--error");
      }
      image.classList.add("accessibility-overlay__gif--error");
    });
    image.addEventListener("load", () => {
      image.classList.remove("accessibility-overlay__gif--error");
      if (frame) {
        frame.classList.remove("accessibility-overlay__frame--error");
      }
    });

    const snapshot = document.createElement("canvas");
    snapshot.className = "accessibility-overlay__freeze hidden";

    const label = document.createElement("div");
    label.className = "accessibility-overlay__label hidden";

    frame.appendChild(image);
    frame.appendChild(snapshot);
    frame.appendChild(label);
    root.appendChild(frame);
    container.appendChild(root);

    state.root = root;
    state.frame = frame;
    state.image = image;
    state.snapshot = snapshot;
    state.label = label;
    return state;
  };

  const resolveAccessibilitySrc = (assetBase, source, restartToken = 0) => {
    const resolved = resolveAsset(assetBase, source);
    if (!resolved || /^data:/i.test(resolved)) return resolved;
    const separator = resolved.includes("?") ? "&" : "?";
    return `${resolved}${separator}levitaAcc=${Date.now()}_${restartToken}`;
  };

  const freezeAccessibilityFrame = (state) => {
    if (!state?.image || !state?.snapshot || !state?.frame) return;
    const img = state.image;
    const canvas = state.snapshot;
    const frameRect = state.frame.getBoundingClientRect();
    const width = Math.max(1, Math.floor(frameRect.width || img.naturalWidth || 1));
    const height = Math.max(1, Math.floor(frameRect.height || img.naturalHeight || 1));
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    try {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.classList.remove("hidden");
      img.classList.add("accessibility-overlay__gif--hidden");
    } catch (error) {
      // Ignore cross-origin or incomplete image capture race.
    }
  };

  const unfreezeAccessibilityFrame = (state, restart = false) => {
    if (!state?.image || !state?.snapshot) return;
    state.snapshot.classList.add("hidden");
    state.image.classList.remove("accessibility-overlay__gif--hidden");
    if (restart && state.image.dataset.srcBase) {
      const src = resolveAccessibilitySrc(
        state.image.dataset.assetBase || "",
        state.image.dataset.srcBase,
        toNumber(state.image.dataset.restartToken || 0) + 1
      );
      if (src) {
        state.image.src = src;
      }
    }
  };

  const applyAccessibilityGif = (state, payload, index, forceRestart = false) => {
    if (!state?.image || !payload?.accessibility) return;
    const track = payload.accessibility;
    const gifs = Array.isArray(track.gifs) ? track.gifs : [];
    if (!gifs.length) return;
    const safeIndex = ((index % gifs.length) + gifs.length) % gifs.length;
    const srcBase = gifs[safeIndex];
    const src = resolveAccessibilitySrc(payload.assetBase, srcBase, forceRestart ? Date.now() : safeIndex);
    if (!src) return;

    state.image.dataset.srcBase = String(srcBase);
    state.image.dataset.assetBase = String(payload.assetBase || "");
    state.image.dataset.restartToken = String(forceRestart ? Date.now() : safeIndex);
    state.image.src = src;
    state.lastGifIndex = safeIndex;

    const nextIndex = (safeIndex + 1) % gifs.length;
    const preloadSrc = resolveAsset(payload.assetBase, gifs[nextIndex]);
    if (preloadSrc) {
      state.preloader.src = preloadSrc;
    }
  };

  const calculateAccessibilityInterval = (state, payload) => {
    const track = payload?.accessibility || {};
    const baseBpm = Math.max(30, toNumber(track.bpm, 60));
    const songBpm = Math.max(30, toNumber(track.songBpm, baseBpm));
    const maxRate = clamp(toNumber(track.maxRate, 1.8), 1, 4);
    const expectedSlideMs = Math.max(
      ACCESSIBILITY_MIN_INTERVAL_MS,
      Math.round((60 / baseBpm) * 1000 * ACCESSIBILITY_BEATS_PER_SLIDE)
    );
    const now = Date.now();
    const startedAt = toNumber(track.slideStartedAtMs, now);
    const elapsed = Math.max(1, now - startedAt);

    let rate = songBpm / baseBpm;
    const rhythmCorrection = expectedSlideMs / elapsed;
    rate *= clamp(rhythmCorrection, 0.65, maxRate);
    rate = clamp(rate, 0.65, maxRate);

    const interval = Math.max(
      ACCESSIBILITY_MIN_INTERVAL_MS,
      Math.round(expectedSlideMs / rate)
    );
    state.lastIntervalMs = interval;
    return interval;
  };

  const scheduleAccessibilityAdvance = (container, state, payload) => {
    if (!container || !state || !payload?.accessibility?.enabled) return;
    clearAccessibilityTimer(state);
    if (state.paused) return;
    const track = payload.accessibility;
    const advanceMode = String(track.advanceMode || "per-slide").toLowerCase();
    if (advanceMode !== "timed") return;
    const gifs = Array.isArray(track.gifs) ? track.gifs : [];
    if (gifs.length <= 1) return;

    const interval = calculateAccessibilityInterval(state, payload);
    const slideSyncKey = String(track.slideSyncKey || "");
    const slideIndex = toNumber(track.slideIndex, 0);
    state.advanceTimer = setTimeout(() => {
      const liveState = container._levitaAccessibilityState;
      if (!liveState || liveState.paused) return;
      const stillSameSlide =
        liveState.lastSlideSyncKey === slideSyncKey &&
        liveState.lastSlideIndex === slideIndex;
      if (!stillSameSlide) return;
      const nextIndex = (liveState.lastGifIndex + 1) % gifs.length;
      applyAccessibilityGif(liveState, payload, nextIndex, true);
      scheduleAccessibilityAdvance(container, liveState, payload);
    }, interval);
  };

  const applyAccessibilityControls = (state, payload) => {
    if (!state || !payload?.accessibility) return;
    const controls = payload.accessibility.controls || {};
    const pauseToken = toNumber(controls.pauseToken, 0);
    const restartToken = toNumber(controls.restartToken, 0);
    const shouldPause = Boolean(controls.paused);

    if (pauseToken !== state.lastPauseToken) {
      state.lastPauseToken = pauseToken;
      state.paused = shouldPause;
      if (state.paused) {
        freezeAccessibilityFrame(state);
      } else {
        unfreezeAccessibilityFrame(state, false);
      }
    } else if (state.paused !== shouldPause) {
      state.paused = shouldPause;
      if (state.paused) {
        freezeAccessibilityFrame(state);
      } else {
        unfreezeAccessibilityFrame(state, false);
      }
    }

    if (restartToken !== state.lastRestartToken) {
      state.lastRestartToken = restartToken;
      state.paused = false;
      unfreezeAccessibilityFrame(state, true);
    }
  };

  const renderAccessibilityOverlay = (container, payload) => {
    if (window.LevitaAccessibilityEngine && typeof window.LevitaAccessibilityEngine.syncOverlay === "function") {
      window.LevitaAccessibilityEngine.syncOverlay(container, payload, {
        disableAccessibilityOverlay: false
      });
      return;
    }
    const accessibility = payload?.accessibility;
    if (
      !container ||
      !accessibility ||
      !accessibility.enabled ||
      !Array.isArray(accessibility.gifs) ||
      !accessibility.gifs.length
    ) {
      removeAccessibilityOverlay(container);
      return;
    }

    const state = ensureAccessibilityState(container);
    if (!state) return;

    const context = String(accessibility.context || "").toLowerCase();
    const trackId = String(accessibility.trackId || "");
    const slideSyncKey = String(accessibility.slideSyncKey || "");
    const slideIndex = toNumber(accessibility.slideIndex, 0);

    if (state.label) {
      const labelText = accessibility.trackTitle
        ? `Acessibilidade: ${String(accessibility.trackTitle)}`
        : "";
      state.label.textContent = labelText;
      state.label.classList.toggle("hidden", !labelText);
    }

    const trackChanged = state.lastTrackId !== trackId;
    const slideChanged =
      state.lastSlideSyncKey !== slideSyncKey || state.lastSlideIndex !== slideIndex;
    if (trackChanged) {
      state.lastTrackId = trackId;
      state.lastGifIndex = -1;
    }

    const gifs = accessibility.gifs;
    if (trackChanged || slideChanged || state.lastGifIndex < 0) {
      const nextIndex = ((slideIndex % gifs.length) + gifs.length) % gifs.length;
      applyAccessibilityGif(state, payload, nextIndex, true);
      state.lastSlideSyncKey = slideSyncKey;
      state.lastSlideIndex = slideIndex;
    }

    applyAccessibilityControls(state, payload);

    if (context === "bible" && state.paused) {
      clearAccessibilityTimer(state);
      return;
    }

    scheduleAccessibilityAdvance(container, state, payload);
  };

  const hashMix = (h, str) => {
    const s = String(str ?? "");
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h;
  };

  const applyScaleToSpans = (layer, spans, scale) => {
    const safeScale = clamp(scale, 0.1, 1);
    layer.dataset.fitScale = String(safeScale);
    for (let i = 0; i < spans.length; i += 1) {
      const span = spans[i];
      const base = Number(span.dataset.baseSize || 0);
      if (base > 0) {
        span.style.fontSize = `${Math.max(1, base * safeScale)}px`;
      }
    }
  };

  const getSizeSpans = (wrapper) =>
    wrapper._levitaSizeSpans || wrapper.querySelectorAll("[data-base-size]");

  const buildFitCacheKey = (wrapper, boxW, boxH, padTop, padBottom, padLeft, padRight, templateId = "") => {
    const textHash = wrapper._levitaTextHash;
    if (textHash === undefined) return "";
    return `${fontsGeneration}|${templateId}|${Math.round(boxW * 10)}x${Math.round(boxH * 10)}|${Math.round(padTop * 10)},${Math.round(padBottom * 10)},${Math.round(padLeft * 10)},${Math.round(padRight * 10)}|${textHash}`;
  };

  /**
   * Ajusta os spans de texto dentro do palco virtual (1280x720) usando cache LRU
   * O(1) quando a fonte já está carregada e busca binária limitada (<= 8 passos)
   * com fases de escrita e leitura separadas.
   */
  const fitTextToBounds = (layer, wrapper, boxMetrics = null) => {
    if (!layer || !wrapper) return;
    const fontsReady = areFontsReady();
    if (!fontsReady) ensureFontsGenerationHook();
    const spans = getSizeSpans(wrapper);
    if (!spans.length) {
      layer.dataset.fitScale = "1";
      return;
    }

    let padTop = 0;
    let padBottom = 0;
    let cacheKey = "";
    if (boxMetrics) {
      padTop = boxMetrics.padTop;
      padBottom = boxMetrics.padBottom;
      cacheKey = buildFitCacheKey(
        wrapper,
        boxMetrics.width,
        boxMetrics.height,
        padTop,
        padBottom,
        boxMetrics.padLeft,
        boxMetrics.padRight,
        boxMetrics.templateId
      );
      if (fontsReady && cacheKey) {
        const cached = lruGet(fontFitCache, cacheKey);
        if (cached !== undefined) {
          applyScaleToSpans(layer, spans, cached);
          return;
        }
      }
    }

    layer.dataset.fitScale = "1";
    const cw = layer.clientWidth;
    const ch = layer.clientHeight;
    if (!cw || !ch) return;
    if (!boxMetrics) {
      const style = getComputedStyle(layer);
      padTop = parseFloat(style.paddingTop) || 0;
      padBottom = parseFloat(style.paddingBottom) || 0;
    }
    const height = Math.ceil(ch - padTop - padBottom);
    const fits = () => wrapper.scrollWidth <= wrapper.clientWidth && wrapper.scrollHeight <= height;
    applyScaleToSpans(layer, spans, 1);
    if (fits()) {
      if (fontsReady && cacheKey) lruSet(fontFitCache, cacheKey, 1, FONT_FIT_CACHE_MAX);
      return;
    }
    let low = 0.1;
    let high = 1;
    for (let i = 0; i < MAX_FIT_STEPS; i += 1) {
      const mid = (low + high) / 2;
      applyScaleToSpans(layer, spans, mid);
      if (fits()) low = mid;
      else high = mid;
    }
    applyScaleToSpans(layer, spans, low);
    if (fontsReady && cacheKey) lruSet(fontFitCache, cacheKey, low, FONT_FIT_CACHE_MAX);
  };

  // Batch fit separates all writes and reads per binary-search round (max 9 flushes for N boxes).
  const fitTextBatch = (pending) => {
    if (!pending.length) return;
    const fontsReady = areFontsReady();
    if (!fontsReady) ensureFontsGenerationHook();

    // Pass 1 (Read): measure client dimensions and scale=1 overflow for every uncached box.
    const active = [];
    for (let i = 0; i < pending.length; i += 1) {
      const item = pending[i];
      const cw = item.layer.clientWidth;
      const ch = item.layer.clientHeight;
      if (!cw || !ch) continue;
      item.availH = Math.ceil(ch - item.padTop - item.padBottom);
      if (item.wrapper.scrollWidth <= item.wrapper.clientWidth && item.wrapper.scrollHeight <= item.availH) {
        item.layer.dataset.fitScale = "1";
        if (fontsReady && item.cacheKey) lruSet(fontFitCache, item.cacheKey, 1, FONT_FIT_CACHE_MAX);
      } else {
        item.low = 0.1;
        item.high = 1;
        active.push(item);
      }
    }

    // Pass 2 (Batched bounded binary search): write all mids, then read all overflows.
    for (let step = 0; step < MAX_FIT_STEPS && active.length > 0; step += 1) {
      for (let i = 0; i < active.length; i += 1) {
        const item = active[i];
        item.mid = (item.low + item.high) / 2;
        applyScaleToSpans(item.layer, item.spans, item.mid);
      }
      for (let i = 0; i < active.length; i += 1) {
        const item = active[i];
        if (item.wrapper.scrollWidth <= item.wrapper.clientWidth && item.wrapper.scrollHeight <= item.availH) {
          item.low = item.mid;
        } else {
          item.high = item.mid;
        }
      }
    }

    // Pass 3 (Write): commit converged lower bound and populate LRU cache.
    for (let i = 0; i < active.length; i += 1) {
      const item = active[i];
      applyScaleToSpans(item.layer, item.spans, item.low);
      if (fontsReady && item.cacheKey) lruSet(fontFitCache, item.cacheKey, item.low, FONT_FIT_CACHE_MAX);
    }
  };

  const areFontsReady = () => {
    if (!document.fonts) return true;
    const status = String(document.fonts.status || "").toLowerCase();
    return status === "loaded";
  };

  const scheduleFontReadyFit = (layer, wrapper, boxMetrics = null) => {
    if (!layer || !wrapper || !document.fonts || !document.fonts.ready) return;
    if (areFontsReady()) return;
    if (wrapper._levitaFontFitScheduled) return;
    wrapper._levitaFontFitScheduled = true;
    ensureFontsGenerationHook();
    document.fonts.ready
      .then(() => {
        if (!layer.isConnected || !wrapper.isConnected) return;
        fitTextToBounds(layer, wrapper, boxMetrics);
      })
      .catch(() => {})
      .finally(() => {
        wrapper._levitaFontFitScheduled = false;
      });
  };

  const inferSlideSize = (slide) => {
    const objects = Array.isArray(slide?.objects) ? slide.objects : [];
    let maxX = 0;
    let maxY = 0;
    objects.forEach((obj) => {
      const bounds = obj?.bounds || {};
      const right = (Number(bounds.x) || 0) + (Number(bounds.cx) || 0);
      const bottom = (Number(bounds.y) || 0) + (Number(bounds.cy) || 0);
      if (right > maxX) maxX = right;
      if (bottom > maxY) maxY = bottom;
    });
    if (!maxX || !maxY) return null;
    return { cx: maxX, cy: maxY };
  };

  /**
   * Resolve o slideSize canônico evitando colisão entre EMU (12192000x6858000)
   * e pixels (1280x720) ou slides puramente textuais (formato compacto com unit="text").
   */
  const resolveCanonicalSlideSize = (slide, requestedSlideSize) => {
    const rawCandidate = slide?.slideSize || slide?.size || requestedSlideSize || null;
    const directCx = Number(rawCandidate?.cx || 0);
    const directCy = Number(rawCandidate?.cy || 0);
    const directUnit = String(rawCandidate?.unit || "").toLowerCase();
    const hasDirect = directCx > 0 && directCy > 0 && directUnit !== "text";
    const direct = hasDirect
      ? { ...rawCandidate, cx: directCx, cy: directCy }
      : null;

    const inferred = inferSlideSize(slide);
    if (!direct && inferred) {
      const inferredIsEmu = inferred.cx > 10000 || inferred.cy > 10000;
      if (inferredIsEmu) {
        return { cx: inferred.cx, cy: inferred.cy, unit: "emu" };
      }
      return {
        cx: Math.max(DEFAULT_VIRTUAL_WIDTH, inferred.cx),
        cy: Math.max(DEFAULT_VIRTUAL_HEIGHT, inferred.cy),
        unit: "px"
      };
    }
    if (!direct) {
      return { cx: DEFAULT_VIRTUAL_WIDTH, cy: DEFAULT_VIRTUAL_HEIGHT, unit: "px" };
    }
    if (!inferred) {
      return direct;
    }

    const directIsEmu = direct.unit === "emu" || direct.cx > 10000 || direct.cy > 10000;
    const inferredIsEmu = inferred.cx > 10000 || inferred.cy > 10000;

    if (directIsEmu && !inferredIsEmu) {
      return {
        cx: Math.max(DEFAULT_VIRTUAL_WIDTH, inferred.cx),
        cy: Math.max(DEFAULT_VIRTUAL_HEIGHT, inferred.cy),
        unit: "px"
      };
    }
    if (!directIsEmu && inferredIsEmu) {
      const baseCx = inferred.cx <= 9800000 ? 9144000 : 12192000;
      return {
        cx: Math.max(baseCx, inferred.cx),
        cy: Math.max(6858000, inferred.cy),
        unit: "emu"
      };
    }

    return direct;
  };

  /**
   * Converte qualquer slideSize (EMU ou px) para o sistema virtual canônico (base 720p).
   */
  const resolveVirtualStageMetrics = (slide, requestedSlideSize) => {
    const resolvedSize = resolveCanonicalSlideSize(slide, requestedSlideSize);
    const useEmu =
      resolvedSize?.unit === "emu" ||
      resolvedSize?.cx > 10000 ||
      resolvedSize?.cy > 10000;

    if (useEmu) {
      const rawW = Math.max(1, resolvedSize.cx / EMU_PER_PX);
      const rawH = Math.max(1, resolvedSize.cy / EMU_PER_PX);
      const virtualH = DEFAULT_VIRTUAL_HEIGHT;
      const virtualW = Math.max(1, Math.round(virtualH * (rawW / rawH)));
      const coordScale = virtualW / resolvedSize.cx;
      const fontScale = EMU_PER_PT * coordScale;
      return {
        virtualW,
        virtualH,
        coordScale,
        fontScale,
        useEmu: true,
        slideSize: resolvedSize
      };
    }

    const virtualW = Math.max(1, Math.round(resolvedSize.cx || DEFAULT_VIRTUAL_WIDTH));
    const virtualH = Math.max(1, Math.round(resolvedSize.cy || DEFAULT_VIRTUAL_HEIGHT));
    return {
      virtualW,
      virtualH,
      coordScale: 1,
      fontScale: PT_TO_PX,
      useEmu: false,
      slideSize: { cx: virtualW, cy: virtualH, unit: "px" }
    };
  };

  /**
   * Calcula a escala CSS (SEMPRE contain / Math.min) para encaixar o palco virtual
   * dentro de qualquer container sem cortar bordas.
   */
  const computeStageScale = (
    container,
    virtualW = DEFAULT_VIRTUAL_WIDTH,
    virtualH = DEFAULT_VIRTUAL_HEIGHT,
    preReadW = 0,
    preReadH = 0
  ) => {
    if (!container || virtualW <= 0 || virtualH <= 0) return 1;
    let cw = preReadW || container.clientWidth || 0;
    let ch = preReadH || container.clientHeight || 0;
    if ((!cw || !ch) && typeof container.getBoundingClientRect === "function") {
      const rect = container.getBoundingClientRect();
      cw = cw || rect.width || 0;
      ch = ch || rect.height || 0;
    }
    if (cw <= 0 || ch <= 0) return 1;
    const scaleX = cw / virtualW;
    const scaleY = ch / virtualH;
    if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY)) return 1;
    return Math.max(0.01, Math.min(scaleX, scaleY));
  };

  const getSlideScale = (container, slideSize) => {
    const metrics = resolveVirtualStageMetrics(null, slideSize);
    return computeStageScale(container, metrics.virtualW, metrics.virtualH) * metrics.coordScale;
  };

  /**
   * Atualiza apenas a variável CSS --stage-scale no container e no viewport
   * sem recriar nós DOM e sem recalcular fontes.
   */
  const updateStageScale = (container, preReadW = 0, preReadH = 0) => {
    if (!container) return 1;
    const viewport =
      container._levitaStageViewport ||
      container.querySelector(".louvor-stage__viewport");
    const virtualW = Number(
      viewport?.dataset?.virtualW ||
      container.dataset?.virtualW ||
      DEFAULT_VIRTUAL_WIDTH
    );
    const virtualH = Number(
      viewport?.dataset?.virtualH ||
      container.dataset?.virtualH ||
      DEFAULT_VIRTUAL_HEIGHT
    );
    const scale = computeStageScale(container, virtualW, virtualH, preReadW, preReadH);
    const scaleStr = String(Math.round(scale * 100000) / 100000);
    const vwStr = String(virtualW);
    const vhStr = String(virtualH);

    if (
      container.dataset.stageScale !== scaleStr ||
      container.dataset.virtualW !== vwStr ||
      container.dataset.virtualH !== vhStr
    ) {
      container.style.setProperty("--stage-virtual-w", `${virtualW}px`);
      container.style.setProperty("--stage-virtual-h", `${virtualH}px`);
      container.style.setProperty("--stage-scale", scaleStr);
      container.dataset.stageScale = scaleStr;
      container.dataset.virtualW = vwStr;
      container.dataset.virtualH = vhStr;
    }

    if (
      viewport &&
      (viewport.dataset.stageScale !== scaleStr ||
        viewport.dataset.virtualW !== vwStr ||
        viewport.dataset.virtualH !== vhStr)
    ) {
      viewport.style.setProperty("--stage-virtual-w", `${virtualW}px`);
      viewport.style.setProperty("--stage-virtual-h", `${virtualH}px`);
      viewport.style.setProperty("--stage-scale", scaleStr);
      viewport.style.width = `${virtualW}px`;
      viewport.style.height = `${virtualH}px`;
      viewport.style.transformOrigin = "center center";
      viewport.style.transform = `translate(-50%, -50%) scale(var(--stage-scale, ${scaleStr}))`;
      viewport.dataset.stageScale = scaleStr;
      viewport.dataset.virtualW = vwStr;
      viewport.dataset.virtualH = vhStr;
    }

    return scale;
  };

  const ensureStageResizeObserver = (container) => {
    if (!container || typeof window.ResizeObserver !== "function") return;
    if (container._levitaStageResizeObserver) return;
    const ro = new window.ResizeObserver(() => {
      if (!container.isConnected) {
        if (container._levitaScaleRaf) {
          cancelAnimationFrame(container._levitaScaleRaf);
          container._levitaScaleRaf = 0;
        }
        ro.disconnect();
        container._levitaStageResizeObserver = null;
        return;
      }
      if (container._levitaScaleRaf) return;
      if (typeof requestAnimationFrame === "function") {
        container._levitaScaleRaf = requestAnimationFrame(() => {
          container._levitaScaleRaf = 0;
          if (!container.isConnected) return;
          updateStageScale(container);
        });
      } else {
        updateStageScale(container);
      }
    });
    ro.observe(container);
    container._levitaStageResizeObserver = ro;
  };

  const stopChildVideos = (node) => {
    if (!node) return;
    if (node.tagName === "VIDEO") {
      try {
        node.pause();
        node.removeAttribute("src");
        node.load();
      } catch { /* ignore */ }
      return;
    }
    if (node.querySelectorAll) {
      const videos = node.querySelectorAll("video");
      for (let i = 0; i < videos.length; i += 1) {
        try {
          videos[i].pause();
          videos[i].removeAttribute("src");
          videos[i].load();
        } catch { /* ignore */ }
      }
    }
  };

  /**
   * Garante a existência do .louvor-stage__viewport dentro do container,
   * preservando overlays interativos (.editor-overlay / .accessibility-overlay)
   * e opcionalmente reutilizando o <img> de fundo quando o slide mantém o mesmo fundo.
   */
  const ensureStageViewport = (
    container,
    slide = null,
    requestedSlideSize = null,
    options = {}
  ) => {
    if (!container) return null;
    // Read container dimensions BEFORE mutating classes/styles to avoid forced reflow.
    const preW = container.clientWidth || 0;
    const preH = container.clientHeight || 0;
    container.classList.add("louvor-stage");
    const metrics = resolveVirtualStageMetrics(slide, requestedSlideSize);
    const { virtualW, virtualH } = metrics;

    const preservedOverlays = [];
    Array.from(container.querySelectorAll(".editor-overlay, [data-preserve-stage-child='1']")).forEach(
      (node) => {
        preservedOverlays.push(node);
      }
    );

    let viewport = container._levitaStageViewport;
    if (!viewport || viewport.parentElement !== container) {
      viewport = container.querySelector(":scope > .louvor-stage__viewport");
    }

    if (options.clear !== false) {
      Array.from(container.children).forEach((child) => {
        if (child === viewport) return;
        if (child.classList?.contains("accessibility-overlay")) return;
        if (child.classList?.contains("editor-overlay")) return;
        if (child.dataset?.preserveStageChild === "1") return;
        stopChildVideos(child);
        child.remove();
      });
    }

    if (!viewport) {
      viewport = document.createElement("div");
      viewport.className = "louvor-stage__viewport";
      viewport.style.position = "absolute";
      viewport.style.left = "50%";
      viewport.style.top = "50%";
      viewport.style.overflow = "hidden";
      viewport.style.transformOrigin = "center center";
      container.insertBefore(viewport, container.firstChild || null);
    }

    let reusedBgImg = null;
    const reuseBgSig = options.reuseBgSig || "";
    if (options.clear !== false) {
      Array.from(viewport.children).forEach((child) => {
        if (child.classList?.contains("editor-overlay")) return;
        if (child.dataset?.preserveStageChild === "1") return;
        if (reuseBgSig && !reusedBgImg && child.dataset?.bgRole === "1" && child.dataset?.bgSig === reuseBgSig) {
          reusedBgImg = child;
          return;
        }
        stopChildVideos(child);
        child.remove();
      });
    }

    if (viewport.dataset.virtualW !== String(virtualW) || viewport.dataset.virtualH !== String(virtualH)) {
      viewport.style.width = `${virtualW}px`;
      viewport.style.height = `${virtualH}px`;
      viewport.dataset.virtualW = String(virtualW);
      viewport.dataset.virtualH = String(virtualH);
      viewport.dataset.stageScale = "";
    }

    container._levitaStageViewport = viewport;
    const stageScale = updateStageScale(container, preW, preH);
    if (options.observeResize !== false) ensureStageResizeObserver(container);

    preservedOverlays.forEach((overlayNode) => {
      if (overlayNode.parentElement !== viewport) {
        viewport.appendChild(overlayNode);
      }
    });

    return {
      viewport,
      reusedBgImg,
      stageScale,
      ...metrics
    };
  };

  // Fundos já decodificados (LRU compacto para economizar RAM de bitmaps em celulares).
  const decodedImages = new Map();
  const isImageDecoded = (src) => decodedImages.get(src)?.levitaDecoded === true;
  const markImageDecoded = (src) => {
    if (!src) return;
    const existing = decodedImages.get(src);
    if (existing) {
      existing.levitaDecoded = true;
      decodedImages.delete(src);
      decodedImages.set(src, existing);
    }
  };
  const preloadImage = (src) => {
    if (!src || typeof Image !== "function") return Promise.resolve(false);
    const known = decodedImages.get(src);
    if (known) {
      decodedImages.delete(src);
      decodedImages.set(src, known);
      return known.levitaReady;
    }
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    img.levitaReady = (typeof img.decode === "function" ? img.decode() : Promise.reject())
      .then(() => {
        img.levitaDecoded = true;
        return true;
      })
      .catch(() => false);
    lruSet(decodedImages, src, img, DECODED_IMAGES_MAX);
    return img.levitaReady;
  };

  const RE_ROOT_MOUNT = /^\/(?:louvores|templates|personalizado|videos|acessibilidade|locales|biblia|assets|ui)\//i;

  const resolveAsset = (assetBase, relativePath) => {
    if (!relativePath) return "";
    const raw = String(relativePath).trim();
    if (!raw) return "";
    if (window.LevitaShared?.sanitizeUrl && !window.LevitaShared.sanitizeUrl(raw)) return "";
    if (RE_ABS_URL.test(raw)) return raw;
    const normalized = raw.replace(/\\/g, "/");
    if (RE_ROOT_MOUNT.test(normalized)) {
      const originMatch = String(assetBase || "").match(/^([a-z]+:\/\/[^/]+)/i);
      return originMatch ? `${originMatch[1]}${normalized}` : normalized;
    }
    const cleanBase = String(assetBase || "").replace(/\/$/, "");
    const cleanPath = normalized.replace(/^\/+/, "");
    return cleanBase ? `${cleanBase}/${cleanPath}` : cleanPath;
  };

  const resolveObjectImageSrc = (obj, assetBase = "", mediaAssetBase = "") => {
    const raw = String(obj?.image || obj?.src || "").trim();
    if (!raw) return "";
    const role = String(obj?.meta?.themeRole || obj?.themeRole || "").toLowerCase().trim();
    const isThemeChrome = role === "bg" || role === "band";
    const preferredBase = isThemeChrome
      ? (assetBase || mediaAssetBase)
      : (obj?.mediaAssetBase || mediaAssetBase || assetBase);
    return resolveAsset(preferredBase, raw) || resolveAsset(assetBase, raw);
  };

  const getShapeType = (obj) => {
    if (!obj) return "";
    if (obj.shape?.name) return obj.shape.name;
    if (obj.shape?.prst) return obj.shape.prst;
    if (typeof obj.shape === "string") return obj.shape;
    return "";
  };

  const VECTOR_PRESET_PATHS = {
    line: { viewBox: "0 0 100 100", d: "M0 0 L100 100", line: true },
    straightConnector1: { viewBox: "0 0 100 100", d: "M0 0 L100 100", line: true },
    bentConnector2: { viewBox: "0 0 100 100", d: "M0 0 H100 V100", line: true },
    bentConnector3: { viewBox: "0 0 100 100", line: true },
    curvedConnector3: { viewBox: "0 0 100 100", line: true },
    rightBrace: {
      viewBox: "0 0 100 100",
      d: "M15 2 Q50 2 50 12 L50 42 Q50 50 88 50 Q50 50 50 58 L50 88 Q50 98 15 98",
      strokeOnly: true
    },
    leftBrace: {
      viewBox: "0 0 100 100",
      d: "M85 2 Q50 2 50 12 L50 42 Q50 50 12 50 Q50 50 50 58 L50 88 Q50 98 85 98",
      strokeOnly: true
    },
    rightBracket: {
      viewBox: "0 0 100 100",
      d: "M20 2 Q65 2 65 10 L65 90 Q65 98 20 98",
      strokeOnly: true
    },
    leftBracket: {
      viewBox: "0 0 100 100",
      d: "M80 2 Q35 2 35 10 L35 90 Q35 98 80 98",
      strokeOnly: true
    },
    heart: {
      viewBox: "0 0 100 100",
      d: "M50 88 C50 88 8 58 8 30 C8 14 21 5 34 5 C43 5 50 11 50 19 C50 11 57 5 66 5 C79 5 92 14 92 30 C92 58 50 88 50 88 Z",
      strokeOnly: false
    }
  };

  const getVectorShapeSpec = (obj) => {
    if (!obj) return null;
    if (obj.shape?.path) {
      return {
        viewBox: obj.shape.viewBox || "0 0 100 100",
        d: String(obj.shape.path),
        strokeOnly: false
      };
    }
    const shapeType = getShapeType(obj);
    if (VECTOR_PRESET_PATHS[shapeType]) {
      return VECTOR_PRESET_PATHS[shapeType];
    }
    const name = obj?.name || "";
    if (!shapeType && name.includes("Google Shape;6083")) {
      return VECTOR_PRESET_PATHS.rightBrace;
    }
    return null;
  };

  const isLevitaRepeatBrace = (obj) => {
    const spec = getVectorShapeSpec(obj);
    return Boolean(spec?.strokeOnly);
  };

  const getAdjustedBracePath = (spec, obj) => {
    const left = spec === VECTOR_PRESET_PATHS.leftBrace;
    const bounds = obj.bounds;
    const guides = obj.shape?.adjustments;
    if (!guides || (!left && spec !== VECTOR_PRESET_PATHS.rightBrace)) return spec.d;

    // DrawingML expresses the tip as a fraction of height and the curve radius
    // as a fraction of the shortest side.
    const tip = Math.max(0, Math.min(100, (guides.adj2 ?? 50000) / 1000));
    const radius = Math.max(0, Math.min(
      Math.min(tip, 100 - tip) / 2,
      Math.min(bounds.cx, bounds.cy) / bounds.cy * (guides.adj1 ?? 8333) / 1000
    ));
    const edge = left ? 100 : 0;
    const tipX = 100 - edge;
    const sweep = left ? 0 : 1;
    const arc = (direction, x, y) => `A50 ${radius} 0 0 ${direction} ${x} ${y}`;
    return [
      `M${edge} 0`, arc(sweep, 50, radius),
      `L50 ${tip - radius}`, arc(1 - sweep, tipX, tip), arc(1 - sweep, 50, tip + radius),
      `L50 ${100 - radius}`, arc(sweep, edge, 100)
    ].join(" ");
  };

  const objHasVisibleText = (obj) =>
    Boolean(obj?.meta?.timer) ||
    Boolean(String(obj?.text?.text || obj?.plainText || "").trim()) ||
    (Array.isArray(obj?.text?.paragraphs) &&
      obj.text.paragraphs.some(
        (p) =>
          Boolean(String(p?.text || "").trim()) ||
          (Array.isArray(p?.runs) && p.runs.some((r) => Boolean(String(r?.text || "").trim())))
      ));

  const renderVectorShape = (layer, spec, fillColor, strokeColor, strokeWidth, obj) => {
    const bounds = obj.bounds;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", spec?.viewBox || "0 0 100 100");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.style.width = "100%";
    svg.style.height = "100%";
    svg.style.overflow = "visible";
    const scaleX = bounds?.flipH ? -1 : 1;
    const scaleY = bounds?.flipV ? -1 : 1;
    if (scaleX !== 1 || scaleY !== 1) {
      svg.style.transformOrigin = "center center";
      svg.style.transform = `scale(${scaleX}, ${scaleY})`;
    }

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const adjustment = toNumber(obj.shape?.adjustments?.adj1, 50000) / 1000;
    const data = spec === VECTOR_PRESET_PATHS.bentConnector3
      ? `M0 0 H${adjustment} V100 H100`
      : spec === VECTOR_PRESET_PATHS.curvedConnector3
        ? `M0 0 C${adjustment} 0 ${adjustment} 100 100 100`
        : getAdjustedBracePath(spec, obj);
    path.setAttribute("d", data);
    path.setAttribute("fill", spec.strokeOnly || spec.line ? "none" : (fillColor || "none"));
    if (strokeColor || spec?.strokeOnly) {
      path.setAttribute("stroke", strokeColor || fillColor || "#ffffff");
      path.setAttribute("stroke-width", String(Math.max(1, strokeWidth || 1)));
    } else {
      path.setAttribute("stroke", "none");
    }
    path.setAttribute("vector-effect", "non-scaling-stroke");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");

    svg.appendChild(path);
    layer.appendChild(svg);
  };

  const resolveFontFamilyCss = (rawFont) => {
    const clean = String(rawFont || "").trim();
    if (!clean) return "";
    const cached = lruGet(fontFamilyCache, clean);
    if (cached !== undefined) return cached;
    let resolved = clean;
    if (RE_MJ_FONT.test(clean)) {
      resolved = "Calibri Light";
    } else if (RE_MN_FONT.test(clean)) {
      resolved = "Calibri";
    }
    const css = `"${resolved}", sans-serif`;
    lruSet(fontFamilyCache, clean, css, FONT_FAMILY_CACHE_MAX);
    return css;
  };

  const applyImageCrop = (img, crop) => {
    if (!img) return;
    img.style.maxWidth = "none";
    img.style.maxHeight = "none";
    if (!crop || typeof crop !== "object") return;
    const left = toNumber(crop.l, 0) / 100000;
    const right = toNumber(crop.r, 0) / 100000;
    const top = toNumber(crop.t, 0) / 100000;
    const bottom = toNumber(crop.b, 0) / 100000;
    if (!left && !right && !top && !bottom) {
      img.style.position = "absolute";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.left = "0%";
      img.style.top = "0%";
      img.style.objectFit = "fill";
      return;
    }
    const visibleW = Math.max(0.01, 1 - left - right);
    const visibleH = Math.max(0.01, 1 - top - bottom);
    img.style.position = "absolute";
    img.style.width = `${100 / visibleW}%`;
    img.style.height = `${100 / visibleH}%`;
    img.style.left = `${-(left / visibleW) * 100}%`;
    img.style.top = `${-(top / visibleH) * 100}%`;
    img.style.objectFit = "fill";
  };

  const applyPictureEffects = (frame, img, effects, coordScale, width, height) => {
    if (!effects) return;
    const brightness = clamp(toNumber(effects.brightness, 0), -1, 1);
    const contrast = clamp(toNumber(effects.contrast, 0), -1, 1);
    if (brightness || contrast) {
      img.style.filter = `brightness(${1 + brightness}) contrast(${1 + contrast})`;
    }
    if (typeof effects.opacity === "number") {
      img.style.opacity = String(clamp(effects.opacity, 0, 1));
    }
    const radius = Math.min(width / 2, height / 2, toNumber(effects.softEdge, 0) * coordScale);
    if (radius > 0) {
      const fade = `transparent, black ${radius}px, black calc(100% - ${radius}px), transparent`;
      frame.style.maskImage = `linear-gradient(to right, ${fade}), linear-gradient(to bottom, ${fade})`;
      frame.style.maskComposite = "intersect";
    }
  };

  const applyImageTransform = (img, bounds, crop = null) => {
    if (!img || !bounds) return;
    const flipX = bounds.flipH ? -1 : 1;
    const flipY = bounds.flipV ? -1 : 1;
    if (flipX === 1 && flipY === 1) return;
    let originX = "50%";
    let originY = "50%";
    if (crop && typeof crop === "object") {
      const l = toNumber(crop.l, 0) / 100000;
      const r = toNumber(crop.r, 0) / 100000;
      const t = toNumber(crop.t, 0) / 100000;
      const b = toNumber(crop.b, 0) / 100000;
      const visibleW = Math.max(0.01, 1 - l - r);
      const visibleH = Math.max(0.01, 1 - t - b);
      originX = `${((0.5 * visibleW + l) * 100).toFixed(4)}%`;
      originY = `${((0.5 * visibleH + t) * 100).toFixed(4)}%`;
    }
    img.style.transform = `scale(${flipX}, ${flipY})`;
    img.style.transformOrigin = `${originX} ${originY}`;
  };

  const resolveVerticalAnchor = (obj) => {
    const anchor = String(obj?.textBox?.anchor || "").toLowerCase().trim();
    if (anchor) return anchor;
    const valignMeta = String(obj?.meta?.valign || obj?.valign || "").toLowerCase().trim();
    if (!valignMeta) return "t";
    if (valignMeta === "center" || valignMeta === "ctr" || valignMeta === "mid" || valignMeta === "middle") {
      return "ctr";
    }
    if (valignMeta === "flex-end" || valignMeta === "bottom" || valignMeta === "b" || valignMeta === "bot") {
      return "b";
    }
    return "t";
  };

  const mapAnchorToJustify = (anchor) => {
    const value = String(anchor || "").toLowerCase();
    if (value === "dist" || value === "just" || value === "justify" || value === "distributed") {
      return "space-between";
    }
    if (
      value === "ctr" ||
      value === "center" ||
      value === "mid" ||
      value === "middle"
    ) {
      return "center";
    }
    if (
      value === "b" ||
      value === "bot" ||
      value === "bottom" ||
      value === "flex-end" ||
      value.startsWith("b")
    ) {
      return "flex-end";
    }
    return "flex-start";
  };

  const resolveStrokeWidthPx = (rawWidth, coordScale, useEmu) => {
    const numeric = Number(rawWidth || 0);
    if (!Number.isFinite(numeric) || numeric <= 0) return 0;
    const widthPx =
      !useEmu && numeric > 100
        ? numeric / EMU_PER_PX
        : numeric * (Number(coordScale) || 1);
    return clamp(widthPx, 1, 64);
  };

  const applyTextBoxStyles = (layer, obj, coordScale) => {
    const box = obj?.textBox || {};
    const left = (box.lIns || 0) * coordScale;
    const right = (box.rIns || 0) * coordScale;
    const top = (box.tIns || 0) * coordScale;
    const bottom = (box.bIns || 0) * coordScale;
    layer.style.boxSizing = "border-box";
    layer.style.overflow = "hidden";
    layer.style.padding = `${top}px ${right}px ${bottom}px ${left}px`;
    const anchor = resolveVerticalAnchor(obj);
    layer.style.display = "flex";
    layer.style.flexDirection = "column";
    layer.style.justifyContent = mapAnchorToJustify(anchor);
    return { padTop: top, padRight: right, padBottom: bottom, padLeft: left };
  };

  const getParagraphBaseSize = (para, fallback) => {
    if (Array.isArray(para?.runs) && para.runs.length) {
      for (const run of para.runs) {
        if (
          run &&
          run.type !== "break" &&
          String(run.text || "").length > 0 &&
          run.style &&
          typeof run.style.sizePt === "number" &&
          run.style.sizePt > 0
        ) {
          return run.style.sizePt;
        }
      }
      for (const run of para.runs) {
        if (
          run &&
          run.type !== "break" &&
          run.style &&
          typeof run.style.sizePt === "number" &&
          run.style.sizePt > 0
        ) {
          return run.style.sizePt;
        }
      }
    }
    if (para?.style && typeof para.style.sizePt === "number" && para.style.sizePt > 0) {
      return para.style.sizePt;
    }
    return fallback;
  };

  const resolveSpacingRatio = (spacing, baseSizePt) => {
    if (!spacing || !baseSizePt) return null;
    if (spacing.type === "pct") {
      return spacing.value / 100000;
    }
    if (spacing.type === "pt") {
      return (spacing.value / 100) / baseSizePt;
    }
    return null;
  };

  const getFirstRunStyle = (obj) => {
    const paragraphs = Array.isArray(obj?.text?.paragraphs) ? obj.text.paragraphs : [];
    for (const para of paragraphs) {
      const runs = Array.isArray(para?.runs) ? para.runs : [];
      for (const run of runs) {
        if (run?.style) return run.style;
      }
    }
    return {};
  };

  const renderTextObject = (obj, fontScale, addContrast, isRepeat, preserveRows = false) => {
    const wrapper = document.createElement("div");
    wrapper.className = "louvor-text";
    wrapper.style.overflow = "visible";
    wrapper.style.width = "100%";
    wrapper.style.height = "auto";
    wrapper.style.maxHeight = "100%";
    wrapper.style.display = "flex";
    wrapper.style.flexDirection = "column";
    const sizeSpans = [];
    let h = 2166136261;
    if (addContrast) wrapper.classList.add("louvor-text--contrast");
    if (obj?.meta?.uppercase) {
      wrapper.style.textTransform = "uppercase";
      h = hashMix(h, "U");
    }
    const textBox = obj?.textBox || {};
    const scale = toNumber(textBox.fontScale, 1);
    if (scale > 0) fontScale *= scale;
    const spacingReduction = clamp(toNumber(textBox.lnSpcReduction, 0), 0, 0.9);
    h = hashMix(h, `r${spacingReduction}|`);
    const applyTextEffects = (span, style, sizePt) => {
      for (const [name, value] of Object.entries(nativeTextEffects(style, sizePt))) {
        span.style.setProperty(name, value);
      }
    };
    const wrapMode = preserveRows ? "none" : String(textBox.wrap || "").toLowerCase();
    h = hashMix(h, `w${wrapMode}|`);
    if (wrapMode === "none") {
      wrapper.style.whiteSpace = "pre";
      wrapper.style.wordBreak = "normal";
    } else {
      wrapper.style.whiteSpace = "pre-wrap";
      wrapper.style.wordBreak = "normal";
      wrapper.style.overflowWrap = "normal";
    }

    const timer = obj?.meta?.timer;
    if (timer) {
      const paragraph = document.createElement("div");
      paragraph.className = "louvor-text__paragraph";
      paragraph.style.textAlign = mapAlign(obj?.text?.paragraphs?.[0]?.align);
      const style = getFirstRunStyle(obj) || {};
      const sizePt = typeof style.sizePt === "number" ? style.sizePt : 28;
      const fontPx = Math.max(1, sizePt * fontScale);
      const span = document.createElement("span");
      span.style.fontSize = `${fontPx}px`;
      span.dataset.baseSize = String(fontPx);
      sizeSpans.push(span);
      if (style.font) span.style.fontFamily = resolveFontFamilyCss(style.font);
      if (style.bold) span.style.fontWeight = "700";
      if (style.italic) span.style.fontStyle = "italic";
      if (style.underline) span.style.textDecoration = "underline";
      if (style.spacing) {
        span.style.letterSpacing = `${(style.spacing / 100) * fontScale}px`;
      }
      const color = colorToCssForText(style.color);
      if (color) span.style.color = color;
      applyTextEffects(span, style, sizePt);
      span.dataset.timerMode = timer.mode || "clock";
      span.dataset.timerSeconds = String(timer.seconds || 0);
      span.dataset.timerStart = String(Date.now());
      span.textContent = getTimerText(
        span.dataset.timerMode,
        Number(span.dataset.timerSeconds),
        Number(span.dataset.timerStart)
      );
      paragraph.appendChild(span);
      wrapper.appendChild(paragraph);
      wrapper._levitaSizeSpans = sizeSpans;
      // Do not cache live timers whose text changes every second.
      wrapper._levitaTextHash = undefined;
      return wrapper;
    }

    const paragraphs = obj.text?.paragraphs || [];
    if (!paragraphs.length) {
      const rawText = obj.text?.text || "";
      const cleanedText = String(rawText || "").replace(/\r/g, "");
      const defaultPx = Math.max(1, 32 * fontScale);
      const align = mapAlign(obj.text?.align || "ctr");
      h = hashMix(h, `D${align}|${defaultPx}|${cleanedText}`);
      const paragraph = document.createElement("div");
      paragraph.className = "louvor-text__paragraph";
      paragraph.style.textAlign = align;
      paragraph.style.lineHeight = "1.22";
      const span = document.createElement("span");
      span.style.fontSize = `${defaultPx}px`;
      span.dataset.baseSize = String(defaultPx);
      sizeSpans.push(span);
      span.style.color = "#ffffff";
      span.style.fontWeight = "700";
      span.textContent = cleanedText;
      paragraph.appendChild(span);
      wrapper.appendChild(paragraph);
      wrapper._levitaSizeSpans = sizeSpans;
      wrapper._levitaTextHash = (h >>> 0).toString(36);
      return wrapper;
    }

    const defaultSize = 28;
    paragraphs.forEach((para, index) => {
      const paragraph = document.createElement("div");
      paragraph.className = "louvor-text__paragraph";
      const align = mapAlign(para.align || obj.text?.align);
      paragraph.style.textAlign = align;
      const paraStyle = para.style || {};
      const baseSizePt = getParagraphBaseSize(para, defaultSize);
      const baseSizePx = Math.max(1, baseSizePt * fontScale);
      paragraph.style.fontSize = `${baseSizePx}px`;
      paragraph.dataset.baseSize = String(baseSizePx);
      sizeSpans.push(paragraph);
      const lineHeight = resolveSpacingRatio(para.lineSpacing, baseSizePt) || 1.15;
      // O percentual do DrawingML é relativo à altura de uma linha normal
      // da fonte. O CSS aplica a razão diretamente ao tamanho em pontos.
      const naturalLine = preserveRows && para.lineSpacing?.type === "pct" ? 1.2 : 1;
      const effLineH = Math.max(0.5, lineHeight * naturalLine - spacingReduction);
      paragraph.style.lineHeight = String(effLineH);
      const spaceBefore = resolveSpacingRatio(para.spaceBefore, baseSizePt);
      // The repeat label is positioned by its text box. Leading paragraph
      // spacing would push it down and trigger font fitting within the box.
      const effBefore = spaceBefore && (!isRepeat || index > 0) ? spaceBefore : 0;
      if (effBefore) {
        paragraph.style.paddingTop = `${effBefore}em`;
      }
      const spaceAfter = resolveSpacingRatio(para.spaceAfter, baseSizePt);
      const effAfter = spaceAfter || 0;
      if (effAfter) {
        paragraph.style.paddingBottom = `${effAfter}em`;
      }
      h = hashMix(h, `P${align}|${baseSizePx}|${effLineH}|${effBefore}|${effAfter}|`);

      if (Array.isArray(para.runs) && para.runs.length) {
        para.runs.forEach((run) => {
          if (run.type === "break") {
            paragraph.appendChild(document.createElement("br"));
            h = hashMix(h, "\n");
            return;
          }
          const span = document.createElement("span");
          const runText = run.text || "";
          span.textContent = runText;
          const style = { ...paraStyle, ...(run.style || {}) };
          const sizePt = typeof style.sizePt === "number" ? style.sizePt : baseSizePt;
          const fontPx = Math.max(1, sizePt * fontScale);
          span.style.fontSize = `${fontPx}px`;
          span.dataset.baseSize = String(fontPx);
          sizeSpans.push(span);
          const fontCss = style.font ? resolveFontFamilyCss(style.font) : "";
          if (fontCss) span.style.fontFamily = fontCss;
          const spacingEm = typeof style.spacing === "number" && sizePt ? (style.spacing / 100) / sizePt : 0;
          if (spacingEm && Number.isFinite(spacingEm)) {
            span.style.letterSpacing = `${spacingEm}em`;
          }
          if (style.bold) span.style.fontWeight = "900";
          if (style.italic) span.style.fontStyle = "italic";
          if (style.underline) span.style.textDecoration = "underline";
          const color = colorToCssForText(style.color);
          span.style.color = color || "#ffffff";
          applyTextEffects(span, style, sizePt);
          if (addContrast && color) {
            span.style.setProperty("--levita-text-outline", getTextContrastInk(style.color));
          }
          h = hashMix(h, `R${fontPx}|${fontCss}|${spacingEm}|${style.bold ? 1 : 0}${style.italic ? 1 : 0}|${runText}|`);
          paragraph.appendChild(span);
        });
      } else {
        const span = document.createElement("span");
        const sizePt = typeof paraStyle.sizePt === "number" ? paraStyle.sizePt : baseSizePt;
        const fontPx = Math.max(1, sizePt * fontScale);
        span.style.fontSize = `${fontPx}px`;
        span.dataset.baseSize = String(fontPx);
        sizeSpans.push(span);
        const fontCss = paraStyle.font ? resolveFontFamilyCss(paraStyle.font) : "";
        if (fontCss) span.style.fontFamily = fontCss;
        const spacingEm = typeof paraStyle.spacing === "number" && sizePt ? (paraStyle.spacing / 100) / sizePt : 0;
        if (spacingEm && Number.isFinite(spacingEm)) {
          span.style.letterSpacing = `${spacingEm}em`;
        }
        if (paraStyle.bold) span.style.fontWeight = "900";
        if (paraStyle.italic) span.style.fontStyle = "italic";
        if (paraStyle.underline) span.style.textDecoration = "underline";
        const color = colorToCssForText(paraStyle.color);
        span.style.color = color || "#ffffff";
        applyTextEffects(span, paraStyle, sizePt);
        if (addContrast && color) {
          span.style.setProperty("--levita-text-outline", getTextContrastInk(paraStyle.color));
        }
        const textVal = para.text || "\u00A0";
        span.textContent = textVal;
        h = hashMix(h, `T${fontPx}|${fontCss}|${spacingEm}|${paraStyle.bold ? 1 : 0}${paraStyle.italic ? 1 : 0}|${textVal}|`);
        paragraph.appendChild(span);
      }

      wrapper.appendChild(paragraph);
    });

    wrapper._levitaSizeSpans = sizeSpans;
    wrapper._levitaTextHash = (h >>> 0).toString(36);
    return wrapper;
  };

  const detectRepeatMarker = (value) => {
    if (!value) return "";
    const raw = String(value).trim().toUpperCase().replace(/×/g, "X");
    const cleaned = raw.replace(RE_CLEAN_REPEAT, "");
    if (!cleaned) return "";
    if (cleaned === "BIS" || cleaned === "БИС" || cleaned === "БІС") return "BIS";
    if (cleaned === "CORO" || cleaned === "REFRAO" || cleaned === "ESTRIBILLO" || cleaned === "CHORUS" || cleaned === "ПРИПЕВ") return "CORO";
    if (cleaned === "FINAL" || cleaned === "FIM" || cleaned === "ФИНАЛ") return "FINAL";
    if (cleaned === "ПОВТОР" || cleaned === "ПОВТ" || cleaned === "REPEAT" || cleaned === "REPETIR" || cleaned === "REPETE") return cleaned;
    if (cleaned.length > 6) return "";
    if (RE_NUM_X.test(cleaned)) return `${cleaned.slice(0, -1)}X`;
    if (RE_X_NUM.test(cleaned)) return `${cleaned.slice(1)}X`;
    return "";
  };

  const isBisRepeatMarker = (value) => String(value || "").toUpperCase() === "BIS";

  const isNumericRepeatMarker = (value) => /^\d{1,2}X$/.test(String(value || "").toUpperCase());

  const extractParagraphText = (paragraph) => {
    if (!paragraph) return "";
    const runs = Array.isArray(paragraph.runs) ? paragraph.runs : [];
    if (runs.length) {
      return runs
        .map((run) => (run?.type === "break" ? "\n" : String(run?.text || "")))
        .join("");
    }
    return String(paragraph.text || "");
  };

  const extractObjectText = (obj) => {
    if (!obj || obj.type !== "text") return "";
    const textModel = obj.text || {};
    const paragraphs = Array.isArray(textModel.paragraphs) ? textModel.paragraphs : [];
    if (paragraphs.length) {
      return paragraphs
        .map((paragraph) => extractParagraphText(paragraph))
        .filter((line) => String(line || "").trim().length > 0)
        .join("\n");
    }
    return String(textModel.text || obj.plainText || (typeof obj.text === "string" ? obj.text : ""));
  };

  const isLevitaTitleObject = (object) =>
    object?.type === "text" &&
    [
      object.meta?.textRole,
      object.meta?.themeRole,
      object.meta?.role,
      object.textRole,
      object.themeRole,
      object.role
    ].some((value) => /title|bandtext/i.test(String(value || "")));

  const isLevitaNavObject = (object) =>
    Boolean(object) &&
    [
      object.role,
      object.textRole,
      object.meta?.role,
      object.meta?.textRole,
      object.meta?.themeRole
    ].some((value) => String(value || "").toLowerCase().trim() === "nav");

  const isLevitaRepeatObject = (obj) => {
    if (obj?.type !== "text" || obj.meta?.timer || isLevitaTitleObject(obj) || isLevitaNavObject(obj)) return false;
    const roles = [obj.role, obj.textRole, obj.themeRole, obj.meta?.role, obj.meta?.textRole, obj.meta?.themeRole]
      .map((value) => String(value || "").toLowerCase().trim()).filter(Boolean);
    if (roles.some((role) => role === "repeat" || role === "marker")) return true;
    if (roles.length) return false;
    const marker = detectRepeatMarker(extractObjectText(obj));
    return Boolean(marker && marker !== "CORO" && marker !== "FINAL");
  };

  const hasPositionedRepeat = (slide) => {
    const objects = Array.isArray(slide?.objects) ? slide.objects : [];
    const hasBounds = (obj) => obj?.bounds?.cx > 0 && obj?.bounds?.cy > 0;
    return objects.some((obj) => hasBounds(obj) && isLevitaRepeatBrace(obj)) &&
      objects.some((obj) => hasBounds(obj) && isLevitaRepeatObject(obj) && objHasVisibleText(obj));
  };

  const isLevitaTitleCard = (slide) => String(slide?.name || "").trim().toLowerCase() === "title.txt";

  const collectSlideTextFallback = (objects) => {
    return [...objects]
      .sort((a, b) => {
        const ay = Number(a?.bounds?.y || 0);
        const by = Number(b?.bounds?.y || 0);
        if (ay !== by) return ay - by;
        const ax = Number(a?.bounds?.x || 0);
        const bx = Number(b?.bounds?.x || 0);
        return ax - bx;
      })
      .map((obj) => extractObjectText(obj))
      .filter((value) => String(value || "").trim().length > 0)
      .join("\n");
  };

  const extractLevitaMarker = (slide) => {
    if (slide?.repeatMarker) return String(slide.repeatMarker).trim();
    const objects = Array.isArray(slide?.objects) ? slide.objects : [];
    for (const obj of objects) {
      if (isLevitaNavObject(obj) || obj?.meta?.textRole === "decoration") continue;
      if (isLevitaRepeatObject(obj)) {
        const label = String(obj.repeat || extractObjectText(obj)).trim();
        if (label) return detectRepeatMarker(label) || label;
        continue;
      }
      if (obj?.type === "text" && !isLevitaTitleObject(obj) && obj?.text?.text) {
        const marker = detectRepeatMarker(obj.text.text);
        if (marker) return marker;
      }
    }
    return "";
  };

  /**
   * Filtra cabeçalhos técnicos de importação ("INDICE", "LOUVOR 123") sem
   * JAMAIS apagar versos reais que começam com a palavra "LOUVOR" ou "LOUVORES".
   */
  const isLevitaLineIgnored = (line) => {
    const upper = String(line || "").toUpperCase().trim();
    if (!upper) return true;
    const normalized = upper.normalize("NFD").replace(RE_COMBINING, "");
    if (normalized === "INDICE") return true;
    if (RE_LOUVOR_NUM.test(normalized)) return true;
    if (RE_CODE_PREFIX.test(upper)) return true;
    return false;
  };

  const cloneLevitaParagraph = (paragraph, fallbackAlign = "l") => {
    const runs = Array.isArray(paragraph?.runs) ? paragraph.runs : [];
    const text = extractParagraphText(paragraph);
    const clonedRuns = runs.length
      ? runs.map((run) => ({
          type: run?.type || "text",
          text: run?.text || "",
          style: run?.style ? { ...run.style } : {}
        }))
      : [{ type: "text", text, style: {} }];
    return {
      align: paragraph?.align || fallbackAlign,
      style: paragraph?.style ? { ...paragraph.style } : {},
      lineSpacing: paragraph?.lineSpacing || null,
      spaceBefore: paragraph?.spaceBefore || null,
      spaceAfter: paragraph?.spaceAfter || null,
      text,
      runs: clonedRuns
    };
  };

  const collectLevitaRichParagraphs = (objects, markerRef) => {
    const textObjects = objects
      .filter((obj) => obj?.type === "text" && Array.isArray(obj?.text?.paragraphs))
      .sort((a, b) => {
        const ay = Number(a?.bounds?.y || 0);
        const by = Number(b?.bounds?.y || 0);
        if (ay !== by) return ay - by;
        const ax = Number(a?.bounds?.x || 0);
        const bx = Number(b?.bounds?.x || 0);
        return ax - bx;
      });

    if (!textObjects.length) return [];

    const markerState = markerRef;
    const paragraphs = [];
    textObjects.forEach((obj) => {
      const align = obj?.text?.align || "l";
      const sourceParagraphs = Array.isArray(obj?.text?.paragraphs) ? obj.text.paragraphs : [];
      sourceParagraphs.forEach((paragraph) => {
        const line = String(extractParagraphText(paragraph) || "").trim();
        if (!line) return;
        const upper = line.toUpperCase();
        if (markerState.splitTokens && isBisRepeatMarker(markerState.value) && ["B", "I", "S"].includes(upper)) return;
        if (markerState.splitTokens && isNumericRepeatMarker(markerState.value) && (upper === "X" || /^\d{1,2}$/.test(upper))) return;
        const inlineMarker = detectRepeatMarker(line);
        if (!markerState.value && inlineMarker) {
          markerState.value = inlineMarker;
        }
        if (isLevitaLineIgnored(line)) return;
        paragraphs.push(cloneLevitaParagraph(paragraph, align));
      });
    });

    return paragraphs;
  };

  const getLevitaSlideData = (slide, includeLines = false) => {
    if (isLevitaTitleCard(slide)) return { text: "", marker: "", richParagraphs: [] };
    const objects = Array.isArray(slide?.objects) ? slide.objects : [];
    const titleObjects = objects.filter(isLevitaTitleObject);
    const navObjects = objects.filter(obj => isLevitaNavObject(obj) || obj?.meta?.textRole === "decoration");
    const repeatObjects = objects.filter(isLevitaRepeatObject);
    const excludedObjects = new Set([...titleObjects, ...navObjects, ...repeatObjects]);
    const lyricObjects = objects.filter((obj) => obj?.type === "text" && !excludedObjects.has(obj));
    let rawText = String(slide?.plainText || "").trim();
    const objectText = !rawText || excludedObjects.size ? collectSlideTextFallback(lyricObjects) : "";
    if (objectText) {
      rawText = objectText;
    } else if (rawText && excludedObjects.size) {
      const excludedLines = new Set(
        Array.from(excludedObjects).flatMap((obj) => extractObjectText(obj).split(/\r?\n/))
          .map((line) => line.trim().toLowerCase())
          .filter(Boolean)
      );
      rawText = rawText.split(/\r?\n/)
        .filter((line) => !excludedLines.has(line.trim().toLowerCase()))
        .join("\n");
    }
    const lines = rawText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const markerRef = { value: extractLevitaMarker(slide), splitTokens: !repeatObjects.length };
    let marker = markerRef.value;
    const normalizedLines = lines
      .map((line) => line.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ""))
      .filter((line) => line.length);
    const singleTokens = normalizedLines.filter((line) => line.length === 1);
    if (!marker) {
      if (singleTokens.includes("B") && singleTokens.includes("I") && singleTokens.includes("S")) {
        marker = "BIS";
      } else {
        const digit = singleTokens.find((token) => /^\d$/.test(token));
        if (digit && singleTokens.includes("X")) {
          marker = `${digit}X`;
        }
      }
    }
    markerRef.value = marker;
    const readingObjects = lyricObjects.length > 1 && window.LevitaRepetitions
      ? window.LevitaRepetitions.withVoices(slide, lyricObjects, extractParagraphText, isLevitaLineIgnored, repeatObjects, {
          text: extractObjectText, isBrace: isLevitaRepeatBrace
        })
      : lyricObjects;
    const richParagraphs = collectLevitaRichParagraphs(readingObjects, markerRef);
    marker = markerRef.value || marker;
    const cleaned = [];
    lines.forEach((line) => {
      const upper = line.toUpperCase();
      if (markerRef.splitTokens && isBisRepeatMarker(marker) && ["B", "I", "S"].includes(upper)) return;
      if (markerRef.splitTokens && isNumericRepeatMarker(marker) && (upper === "X" || /^\d{1,2}$/.test(upper))) return;
      const inlineMarker = detectRepeatMarker(line);
      if (!marker && inlineMarker) {
        marker = inlineMarker;
      }
      if (isLevitaLineIgnored(line)) return;
      cleaned.push(line);
    });
    const richText = richParagraphs
      .map((paragraph) => String(paragraph.text || "").trim())
      .filter(Boolean)
      .join("\n");
    const info = (includeLines || repeatObjects.length) && window.LevitaRepetitions
      ? window.LevitaRepetitions.describe(slide, readingObjects, repeatObjects, {
          extract: extractParagraphText, ignore: isLevitaLineIgnored,
          text: extractObjectText, isBrace: isLevitaRepeatBrace
        })
      : { repeats: [], lines: [] };
    return {
      text: richText || cleaned.join("\n"),
      marker,
      ...info,
      richParagraphs
    };
  };

  /**
   * ==========================================================================
   * Motor Canônico de Animações Multi-Ordem & Trajetórias 60fps (CPU-Safe)
   * ==========================================================================
   */
  const normalizeAnimationType = (rawType) => {
    const value = String(rawType || "none").toLowerCase().trim();
    if (!value || value === "none") return "none";
    if (value === "fade-in" || value === "fade" || value === "wipe") return "fade";
    if (value === "fade-out" || value === "exit-fade") return "exit-fade";
    if (value === "zoom-in" || value === "zoom") return "zoom";
    if (value === "zoom-out" || value === "exit-zoom") return "exit-zoom";
    return value;
  };

  const inferAnimationCategory = (type, explicitCategory = "") => {
    const cat = String(explicitCategory || "").toLowerCase().trim();
    if (["entrance", "emphasis", "motion", "exit"].includes(cat)) return cat;
    if (type.startsWith("exit-") || type === "disappear") return "exit";
    if (["wave", "arc", "orbit", "pendulum", "path"].includes(type)) return "motion";
    if (["float", "pulse", "spin", "bounce"].includes(type)) return "emphasis";
    return "entrance";
  };

  const normalizeSingleAnimationSpec = (spec, index = 0) => {
    if (!spec) return null;
    if (typeof spec === "string") {
      const type = normalizeAnimationType(spec);
      if (type === "none") return null;
      return {
        id: `anim-${index + 1}`,
        type,
        category: inferAnimationCategory(type),
        trigger: "on-enter",
        order: index + 1,
        durationMs: ["wave", "arc", "orbit", "pendulum", "path"].includes(type) ? 1400 : 550,
        delayMs: 0,
        easing: "ease-out",
        loop: ["float", "pulse", "wave", "orbit", "pendulum"].includes(type),
        autoReverse: ["wave", "pendulum", "float", "pulse"].includes(type),
        amplitude: 40,
        cycles: 2,
        path: ""
      };
    }
    if (typeof spec !== "object") return null;
    const type = normalizeAnimationType(spec.type);
    if (type === "none") return null;
    const triggerRaw = String(spec.trigger || "on-enter").toLowerCase().trim();
    const trigger = ["on-enter", "with-previous", "after-previous", "on-click"].includes(triggerRaw)
      ? triggerRaw
      : "on-enter";
    const easingRaw = String(spec.easing || "ease-out").toLowerCase().trim();
    const easing =
      easingRaw === "spring"
        ? "cubic-bezier(0.22, 1.25, 0.36, 1)"
        : ["linear", "ease-in", "ease-out", "ease-in-out"].includes(easingRaw)
          ? easingRaw
          : "ease-out";
    return {
      id: String(spec.id || `anim-${index + 1}`),
      type,
      category: inferAnimationCategory(type, spec.category),
      trigger,
      order: Math.max(0, toNumber(spec.order, index + 1)),
      durationMs: Math.max(0, toNumber(spec.durationMs, 600)),
      delayMs: Math.max(0, toNumber(spec.delayMs, 0)),
      delayMode: ["relative", "timeline", "group"].includes(spec.delayMode) ? spec.delayMode : "",
      clickGroup: spec.delayMode === "group" ? Math.max(0, Math.round(toNumber(spec.clickGroup, 0))) : null,
      paragraphRange: Array.isArray(spec.paragraphRange) ? spec.paragraphRange : null,
      repeatCount: Math.max(0.001, toNumber(spec.repeatCount, 1)),
      repeatDurationMs: Number.isFinite(spec.repeatDurationMs) ? Math.max(0, spec.repeatDurationMs) : null,
      rewind: spec.rewind === true,
      wipe: spec.wipe === true,
      rotationDeg: Number.isFinite(spec.rotationDeg) ? spec.rotationDeg : null,
      easing,
      loop: Boolean(spec.loop),
      autoReverse: Boolean(spec.autoReverse),
      amplitude: clamp(toNumber(spec.amplitude, 40), 2, 600),
      cycles: clamp(toNumber(spec.cycles, 2), 0.25, 20),
      path: String(spec.path || "").trim()
    };
  };

  const extractObjectAnimations = (obj) => {
    const rawList = Array.isArray(obj?.animations) && obj.animations.length
      ? obj.animations
      : obj?.animation
        ? [obj.animation]
        : [];
    return rawList
      .map((item, idx) => normalizeSingleAnimationSpec(item, idx))
      .filter(Boolean);
  };

  /**
   * Interpretador leve de trajetórias SVG / PowerPoint p:animMotion (M, L, C, Q, Z)
   * em coordenadas normalizadas [-1..1] ou pixels virtuais (1280x720).
   */
  const parseMotionPathSegments = (pathStr, virtualW = 1280, virtualH = 720) => {
    const cacheKey = `${virtualW}x${virtualH}|${pathStr}`;
    const cached = lruGet(motionPathCache, cacheKey);
    if (cached !== undefined) return cached;
    const stripped = String(pathStr || "")
      .replace(/,/g, " ")
      .replace(/\s+[Ee]\s*$/, "")
      .trim();
    if (!stripped) {
      lruSet(motionPathCache, cacheKey, [], MOTION_PATH_CACHE_MAX);
      return [];
    }
    const tokens = stripped.match(RE_PATH_TOKENS) || [];
    if (!tokens.length) {
      lruSet(motionPathCache, cacheKey, [], MOTION_PATH_CACHE_MAX);
      return [];
    }
    const numbers = tokens
      .filter((t) => RE_PATH_NUM.test(t))
      .map(Number)
      .filter(Number.isFinite);
    const isNormalizedFraction =
      numbers.length > 0 && numbers.every((n) => Math.abs(n) <= 2.5);
    const scaleX = isNormalizedFraction ? virtualW : 1;
    const scaleY = isNormalizedFraction ? virtualH : 1;

    const segments = [];
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;
    let i = 0;
    let cmd = "M";

    const readNum = () => {
      const val = Number(tokens[i]);
      i += 1;
      return Number.isFinite(val) ? val : 0;
    };

    while (i < tokens.length) {
      const token = tokens[i];
      if (RE_PATH_CMD.test(token)) {
        cmd = token;
        i += 1;
        if (cmd === "E" || cmd === "e") break;
        if (cmd === "Z" || cmd === "z") {
          segments.push({
            type: "L",
            p0: { x: curX, y: curY },
            p1: { x: startX, y: startY }
          });
          curX = startX;
          curY = startY;
          continue;
        }
      }
      const isRel = cmd === cmd.toLowerCase();
      const upper = cmd.toUpperCase();
      if (upper === "M") {
        const nx = readNum() * scaleX + (isRel ? curX : 0);
        const ny = readNum() * scaleY + (isRel ? curY : 0);
        curX = nx;
        curY = ny;
        startX = nx;
        startY = ny;
        cmd = isRel ? "l" : "L";
      } else if (upper === "L") {
        const nx = readNum() * scaleX + (isRel ? curX : 0);
        const ny = readNum() * scaleY + (isRel ? curY : 0);
        segments.push({
          type: "L",
          p0: { x: curX, y: curY },
          p1: { x: nx, y: ny }
        });
        curX = nx;
        curY = ny;
      } else if (upper === "Q") {
        const cx1 = readNum() * scaleX + (isRel ? curX : 0);
        const cy1 = readNum() * scaleY + (isRel ? curY : 0);
        const nx = readNum() * scaleX + (isRel ? curX : 0);
        const ny = readNum() * scaleY + (isRel ? curY : 0);
        segments.push({
          type: "Q",
          p0: { x: curX, y: curY },
          p1: { x: cx1, y: cy1 },
          p2: { x: nx, y: ny }
        });
        curX = nx;
        curY = ny;
      } else if (upper === "C") {
        const cx1 = readNum() * scaleX + (isRel ? curX : 0);
        const cy1 = readNum() * scaleY + (isRel ? curY : 0);
        const cx2 = readNum() * scaleX + (isRel ? curX : 0);
        const cy2 = readNum() * scaleY + (isRel ? curY : 0);
        const nx = readNum() * scaleX + (isRel ? curX : 0);
        const ny = readNum() * scaleY + (isRel ? curY : 0);
        segments.push({
          type: "C",
          p0: { x: curX, y: curY },
          p1: { x: cx1, y: cy1 },
          p2: { x: cx2, y: cy2 },
          p3: { x: nx, y: ny }
        });
        curX = nx;
        curY = ny;
      } else {
        i += 1;
      }
    }
    lruSet(motionPathCache, cacheKey, segments, MOTION_PATH_CACHE_MAX);
    return segments;
  };

  const evalPathSegment = (seg, u) => {
    const t = clamp(u, 0, 1);
    const inv = 1 - t;
    if (seg.type === "L") {
      return {
        x: inv * seg.p0.x + t * seg.p1.x,
        y: inv * seg.p0.y + t * seg.p1.y
      };
    }
    if (seg.type === "Q") {
      return {
        x: inv * inv * seg.p0.x + 2 * inv * t * seg.p1.x + t * t * seg.p2.x,
        y: inv * inv * seg.p0.y + 2 * inv * t * seg.p1.y + t * t * seg.p2.y
      };
    }
    if (seg.type === "C") {
      const inv2 = inv * inv;
      const inv3 = inv2 * inv;
      const t2 = t * t;
      const t3 = t2 * t;
      return {
        x: inv3 * seg.p0.x + 3 * inv2 * t * seg.p1.x + 3 * inv * t2 * seg.p2.x + t3 * seg.p3.x,
        y: inv3 * seg.p0.y + 3 * inv2 * t * seg.p1.y + 3 * inv * t2 * seg.p2.y + t3 * seg.p3.y
      };
    }
    return { x: 0, y: 0 };
  };

  const buildAnimationKeyframes = (anim, baseRot = 0, virtualW = 1280, virtualH = 720) => {
    const rotPrefix = baseRot ? `rotate(${baseRot}deg) ` : "";
    const composeTransform = (dx = 0, dy = 0, dRot = 0, sx = 1, sy = sx) => {
      const totalRot = baseRot + dRot;
      const parts = [`translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`];
      if (totalRot) parts.push(`rotate(${totalRot.toFixed(2)}deg)`);
      if (sx !== 1 || sy !== 1) parts.push(`scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`);
      return parts.join(" ");
    };

    const type = anim.type;
    const amp = anim.amplitude || 40;
    const cycles = anim.cycles || 2;

    if (type === "appear" || type === "disappear") {
      const opacity = type === "appear" ? 1 : 0;
      return anim.category === "exit"
        ? [{ opacity: 1, easing: "steps(1, end)" }, { opacity }]
        : [{ opacity: 0, easing: "steps(1, start)" }, { opacity }];
    }
    if (anim.wipe) {
      const inset = {
        "slide-left": "inset(0 0 0 100%)",
        "slide-right": "inset(0 100% 0 0)",
        "slide-up": "inset(100% 0 0 0)",
        "slide-down": "inset(0 0 100% 0)"
      }[type];
      if (inset) {
        const covered = { clipPath: inset, opacity: 1 };
        const visible = { clipPath: "inset(0)", opacity: 1 };
        return anim.category === "exit" ? [visible, covered] : [covered, visible];
      }
    }
    if (type === "fade") {
      return [
        { opacity: 0, transform: `${rotPrefix}translate3d(0, 0, 0)` },
        { opacity: 1, transform: `${rotPrefix}translate3d(0, 0, 0)` }
      ];
    }
    if (type === "exit-fade") {
      return [
        { opacity: 1, transform: `${rotPrefix}translate3d(0, 0, 0)` },
        { opacity: 0, transform: `${rotPrefix}translate3d(0, 0, 0)` }
      ];
    }
    if (type === "slide-up") {
      return [
        { opacity: 0, transform: composeTransform(0, 48, 0, 1) },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1) }
      ];
    }
    if (type === "slide-down") {
      return [
        { opacity: 0, transform: composeTransform(0, -48, 0, 1) },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1) }
      ];
    }
    if (type === "slide-left") {
      return [
        { opacity: 0, transform: composeTransform(64, 0, 0, 1) },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1) }
      ];
    }
    if (type === "slide-right") {
      return [
        { opacity: 0, transform: composeTransform(-64, 0, 0, 1) },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1) }
      ];
    }
    if (type === "zoom") {
      return [
        { opacity: 0, transform: composeTransform(0, 0, 0, 0.72) },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1) }
      ];
    }
    if (type === "exit-zoom") {
      return [
        { opacity: 1, transform: composeTransform(0, 0, 0, 1) },
        { opacity: 0, transform: composeTransform(0, 0, 0, 0.72) }
      ];
    }
    if (type === "pop") {
      return [
        { opacity: 0, transform: composeTransform(0, 0, 0, 0.55), offset: 0 },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1.12), offset: 0.7 },
        { opacity: 1, transform: composeTransform(0, 0, 0, 1), offset: 1 }
      ];
    }
    if (type === "bounce") {
      return [
        { transform: composeTransform(0, 0, 0, 1, 1), offset: 0 },
        { transform: composeTransform(0, -amp * 0.75, 0, 0.97, 1.04), offset: 0.35 },
        { transform: composeTransform(0, 0, 0, 1.04, 0.96), offset: 0.65 },
        { transform: composeTransform(0, -amp * 0.28, 0, 0.99, 1.01), offset: 0.84 },
        { transform: composeTransform(0, 0, 0, 1, 1), offset: 1 }
      ];
    }
    if (type === "float") {
      return [
        { transform: composeTransform(0, 0, 0, 1), offset: 0 },
        { transform: composeTransform(0, -amp * 0.45, 1.5, 1.015), offset: 0.5 },
        { transform: composeTransform(0, 0, 0, 1), offset: 1 }
      ];
    }
    if (type === "pulse") {
      return [
        { transform: composeTransform(0, 0, 0, 1), offset: 0 },
        { transform: composeTransform(0, 0, 0, 1.08), offset: 0.5 },
        { transform: composeTransform(0, 0, 0, 1), offset: 1 }
      ];
    }
    if (type === "spin") {
      return [
        { transform: composeTransform(0, 0, 0, 1) },
        { transform: composeTransform(0, 0, anim.rotationDeg ?? 360 * Math.max(1, Math.round(cycles || 1)), 1) }
      ];
    }

    // Trajetórias multi-amostradas (wave, arc, orbit, pendulum, path)
    const samples = 36;
    const keyframes = [];
    if (type === "wave") {
      for (let s = 0; s <= samples; s += 1) {
        const t = s / samples;
        const phase = t * Math.PI * 2 * cycles;
        const dx = Math.sin(phase * 0.5) * (amp * 0.55);
        const dy = -Math.sin(phase) * amp;
        const dRot = Math.cos(phase) * 5;
        keyframes.push({ transform: composeTransform(dx, dy, dRot, 1), offset: t });
      }
      return keyframes;
    }
    if (type === "arc") {
      for (let s = 0; s <= samples; s += 1) {
        const t = s / samples;
        const angle = t * Math.PI;
        const dx = (t - 0.5) * 2 * amp;
        const dy = -Math.sin(angle) * amp;
        const dRot = Math.cos(angle) * -8;
        keyframes.push({ transform: composeTransform(dx, dy, dRot, 1), offset: t });
      }
      return keyframes;
    }
    if (type === "orbit") {
      for (let s = 0; s <= samples; s += 1) {
        const t = s / samples;
        const angle = t * Math.PI * 2 * cycles;
        const dx = (Math.cos(angle) - 1) * amp * 0.65;
        const dy = Math.sin(angle) * amp * 0.65;
        keyframes.push({ transform: composeTransform(dx, dy, 0, 1), offset: t });
      }
      return keyframes;
    }
    if (type === "pendulum") {
      for (let s = 0; s <= samples; s += 1) {
        const t = s / samples;
        const swing = Math.sin(t * Math.PI * 2 * cycles);
        const dx = swing * amp;
        const dy = (1 - Math.cos(swing * 0.5)) * amp * 0.4;
        const dRot = swing * 14;
        keyframes.push({ transform: composeTransform(dx, dy, dRot, 1), offset: t });
      }
      return keyframes;
    }
    if (type === "path") {
      const segments = parseMotionPathSegments(
        anim.path || "M 0 0 C 0.25 -0.2 0.75 0.2 1 0",
        virtualW,
        virtualH
      );
      if (!segments.length) {
        return [
          { transform: composeTransform(0, 0, 0, 1) },
          { transform: composeTransform(amp, -amp * 0.5, 0, 1) }
        ];
      }
      for (let s = 0; s <= samples; s += 1) {
        const t = s / samples;
        const scaled = t * segments.length;
        const segIdx = Math.min(segments.length - 1, Math.floor(scaled));
        const localT = scaled - segIdx;
        const pt = evalPathSegment(segments[segIdx], localT);
        keyframes.push({ transform: composeTransform(pt.x, pt.y, 0, 1), offset: t });
      }
      return keyframes;
    }

    return [
      { opacity: 0, transform: composeTransform(0, 0, 0, 1) },
      { opacity: 1, transform: composeTransform(0, 0, 0, 1) }
    ];
  };

  const applySlideTransition = (viewport, transitionSpec) => {
    if (!viewport || !transitionSpec) return;
    const type =
      typeof transitionSpec === "string"
        ? String(transitionSpec).toLowerCase().trim()
        : String(transitionSpec.type || "none").toLowerCase().trim();
    if (!type || type === "none") return;
    const durationMs = clamp(
      toNumber(typeof transitionSpec === "object" ? transitionSpec.durationMs : 350, 350),
      80,
      5000
    );
    const scaleStr = viewport.dataset.stageScale || "1";
    const baseTransform = `translate(-50%, -50%) scale(var(--stage-scale, ${scaleStr}))`;

    let fromFrame = { opacity: 0, transform: baseTransform };
    let toFrame = { opacity: 1, transform: baseTransform };
    if (type === "slide-left") {
      fromFrame = { opacity: 0, transform: `${baseTransform} translate3d(96px, 0, 0)` };
    } else if (type === "slide-right") {
      fromFrame = { opacity: 0, transform: `${baseTransform} translate3d(-96px, 0, 0)` };
    } else if (type === "slide-up") {
      fromFrame = { opacity: 0, transform: `${baseTransform} translate3d(0, 64px, 0)` };
    } else if (type === "zoom") {
      fromFrame = { opacity: 0, transform: `${baseTransform} scale(0.88)` };
    } else if (type === "wipe") {
      fromFrame = { clipPath: "inset(0 100% 0 0)", opacity: 0.92, transform: baseTransform };
      toFrame = { clipPath: "inset(0 0% 0 0)", opacity: 1, transform: baseTransform };
    }

    if (typeof viewport.animate === "function") {
      try {
        viewport.animate([fromFrame, toFrame], {
          duration: durationMs,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "none"
        });
        return;
      } catch (err) {
        // fallback class below
      }
    }
    viewport.classList.add("louvor-transition-fade");
    viewport.addEventListener(
      "animationend",
      () => viewport.classList.remove("louvor-transition-fade"),
      { once: true }
    );
  };

  /**
   * Compila e controla a linha do tempo de animações do slide atual.
   */
  const createSlideAnimationController = ({
    container,
    viewport,
    timelineItems,
    virtualW,
    virtualH,
    forceClickAnimations = false,
    editorAutoPlay = false
  }) => {
    let activeWebAnimations = [];
    let currentClickGroup = 0;

    // Ordena os passos na ordem da apresentação. Quando todas as animações trazem o
    // grupo de clique do PowerPoint, a ordem real é (grupo, instante de início): louvores
    // importados por versões antigas numeram `order` por objeto (vários "1" no mesmo
    // slide), e ordenar só por `order` misturava os objetos e empurrava animações
    // automáticas para depois de um clique.
    const hasGroup = (anim) => anim.delayMode === "group" && Number.isFinite(anim.clickGroup);
    const authoredGroups = timelineItems.length > 0 && timelineItems.every((item) => hasGroup(item.anim));
    const sorted = [...timelineItems].sort((a, b) => {
      if (authoredGroups) {
        if (a.anim.clickGroup !== b.anim.clickGroup) return a.anim.clickGroup - b.anim.clickGroup;
        const delayA = a.anim.delayMs || 0;
        const delayB = b.anim.delayMs || 0;
        if (delayA !== delayB) return delayA - delayB;
      }
      if (a.anim.order !== b.anim.order) return a.anim.order - b.anim.order;
      return a.seq - b.seq;
    });

    const isTimelineDelay = (anim) =>
      Boolean(anim) &&
      (anim.delayMode === "timeline" ||
        (anim.delayMode !== "relative" && RE_ANIM_ID.test(String(anim.id || ""))));

    // Calcula os tempos encadeados (on-enter, with-previous, after-previous, on-click)
    let clickGroup = 0;
    let groupAnchorStartMs = 0;
    let groupPrevEndMs = 0;
    let stepBaseMs = 0;
    let prevOrder = null;
    let prevAnim = null;
    let authoredGroupStartMs = 0;
    const effectDuration = (anim) => {
      const length = anim.durationMs * (anim.autoReverse ? 2 : 1) * (anim.repeatCount || 1);
      return anim.repeatDurationMs ?? length;
    };

    const scheduledSteps = sorted.map((item, idx) => {
      const { anim } = item;
      const sameOrderStep = idx > 0 && anim.order > 0 && anim.order === prevOrder;
      const timelineMode = isTimelineDelay(anim);
      const rawDelay = anim.delayMs || 0;
      let startDelayMs = rawDelay;

      if (anim.clickGroup !== null && anim.clickGroup !== undefined && !forceClickAnimations) {
        const authoredGroup = Math.max(clickGroup, anim.clickGroup);
        if (authoredGroup !== clickGroup) groupPrevEndMs = 0;
        clickGroup = authoredGroup;
        stepBaseMs = rawDelay;
        groupAnchorStartMs = rawDelay;
        groupPrevEndMs = Math.max(groupPrevEndMs, rawDelay + effectDuration(anim));
      } else if (sameOrderStep) {
        // Objetos do mesmo grupo/passo (ex.: <p:grpSp> achatado ou mesmo `order`)
        // disparam juntos no mesmo clickGroup e no mesmo instante-base.
        const sameGroupAnim = Boolean(anim.id && prevAnim?.id && anim.id === prevAnim.id);
        if (sameGroupAnim || (forceClickAnimations && anim.trigger !== "on-click")) {
          startDelayMs = groupAnchorStartMs;
        } else if (timelineMode) {
          startDelayMs = Math.max(stepBaseMs, rawDelay);
        } else {
          startDelayMs = stepBaseMs + rawDelay;
        }
        groupPrevEndMs = Math.max(groupPrevEndMs, startDelayMs + effectDuration(anim));
      } else {
        const trigger = forceClickAnimations
          ? (anim.trigger === "with-previous" && idx > 0 ? "with-previous" : "on-click")
          : anim.trigger;

        if (trigger === "on-click") {
          clickGroup += 1;
          authoredGroupStartMs = rawDelay;
          stepBaseMs = 0;
          groupAnchorStartMs = forceClickAnimations && anim.trigger !== "on-click" ? 0 : rawDelay;
          startDelayMs = groupAnchorStartMs;
          groupPrevEndMs = startDelayMs + effectDuration(anim);
        } else if (trigger === "after-previous" && idx > 0) {
          stepBaseMs = groupPrevEndMs;
          startDelayMs = timelineMode
            ? Math.max(groupPrevEndMs, rawDelay)
            : groupPrevEndMs + rawDelay;
          groupAnchorStartMs = startDelayMs;
          groupPrevEndMs = startDelayMs + effectDuration(anim);
        } else if (trigger === "with-previous" && idx > 0) {
          stepBaseMs = groupAnchorStartMs;
          startDelayMs = forceClickAnimations && anim.delayMode !== "relative"
            ? groupAnchorStartMs + Math.max(0, rawDelay - authoredGroupStartMs)
            : timelineMode ? Math.max(groupAnchorStartMs, rawDelay) : groupAnchorStartMs + rawDelay;
          groupPrevEndMs = Math.max(groupPrevEndMs, startDelayMs + effectDuration(anim));
        } else {
          // Primeiro passo automático (on-enter ou primeiro with/after-previous do slide)
          stepBaseMs = 0;
          startDelayMs = rawDelay;
          groupAnchorStartMs = startDelayMs;
          groupPrevEndMs = Math.max(groupPrevEndMs, startDelayMs + effectDuration(anim));
        }
      }

      prevOrder = anim.order;
      prevAnim = anim;

      return {
        ...item,
        clickGroup,
        computedDelayMs: startDelayMs
      };
    });

    const maxClickGroup = clickGroup;
    const groups = new Map();
    const firstStepByLayer = new Map();
    scheduledSteps.forEach((step) => {
      if (!groups.has(step.clickGroup)) groups.set(step.clickGroup, []);
      groups.get(step.clickGroup).push(step);
      if (!firstStepByLayer.has(step.layer)) firstStepByLayer.set(step.layer, step);
    });

    const cancelRunning = () => {
      untrackAnimController(controller);
      activeWebAnimations.forEach(({ animation }) => animation.cancel());
      activeWebAnimations = [];
    };

    const setVisibilityPaused = (hidden) => {
      for (let i = 0; i < activeWebAnimations.length; i += 1) {
        const entry = activeWebAnimations[i];
        if (entry.finite) continue;
        try {
          if (hidden && entry.animation.playState === "running") {
            entry.animation.pause();
            entry.pausedByHidden = true;
          } else if (!hidden && entry.pausedByHidden) {
            entry.pausedByHidden = false;
            entry.animation.play();
          }
        } catch { /* ignore */ }
      }
    };

    const isFirstEntrance = (step) =>
      firstStepByLayer.get(step.layer) === step && step.anim.category === "entrance";

    const runStep = (step, delayOffsetMs = 0, finish = false) => {
      const { layer, anim, baseRot } = step;
      const entering = isFirstEntrance(step);
      if (entering) layer.style.opacity = "";
      if (typeof layer.animate !== "function") return;
      const keyframes = buildAnimationKeyframes(anim, baseRot, virtualW, virtualH);
      if (entering && !anim.wipe && keyframes[0].opacity === undefined) {
        keyframes[0].opacity = 0;
        keyframes[keyframes.length - 1].opacity = 1;
      }
      const totalDelay = Math.max(0, step.computedDelayMs + delayOffsetMs);
      const iterations = anim.loop && anim.repeatDurationMs == null
        ? Infinity
        : anim.durationMs > 0 ? effectDuration(anim) / anim.durationMs : 1;
      if (finish && !Number.isFinite(iterations)) return;
      try {
        const animation = layer.animate(keyframes, {
          duration: anim.durationMs,
          delay: totalDelay,
          easing: anim.easing,
          iterations,
          direction: anim.autoReverse ? "alternate" : "normal",
          fill: anim.rewind ? (entering ? "backwards" : "none") : (entering ? "both" : "forwards")
        });
        const finite = Number.isFinite(iterations);
        if (finish) animation.finish?.();
        if (!finite && typeof document !== "undefined" && document.hidden) {
          animation.pause?.();
          activeWebAnimations.push({ animation, group: step.clickGroup, finite, pausedByHidden: true });
        } else {
          activeWebAnimations.push({ animation, group: step.clickGroup, finite, pausedByHidden: false });
        }
        if (!finite) trackAnimController(controller);
      } catch (error) {
        // A missing browser animation API must not block slide navigation.
      }
    };

    const playGroup = (group, offset = 0, finish = false) => {
      (groups.get(group) || []).forEach((step) => runStep(step, offset, finish));
    };

    const finishGroup = () => {
      const running = activeWebAnimations.filter(({ animation, group, finite }) =>
        finite && group === currentClickGroup && ["running", "pending"].includes(animation.playState)
      );
      running.forEach(({ animation }) => animation.finish?.());
      return running.length > 0;
    };

    const replay = (options = {}) => {
      cancelRunning();
      const playAll = Boolean(options.playAllClickSteps);
      const keepClickVisible = Boolean(options.editorAutoPlay ?? editorAutoPlay);
      currentClickGroup = playAll ? 0 : clamp(Math.round(toNumber(options.clickGroupIndex, 0)), 0, maxClickGroup);
      firstStepByLayer.forEach((step, layer) => {
        layer.style.transition = "none";
        layer.style.opacity = !keepClickVisible && isFirstEntrance(step) ? "0" : "";
      });
      if (playAll) {
        let offset = 0;
        for (let group = 0; group <= maxClickGroup; group += 1) {
          playGroup(group, offset);
          const steps = groups.get(group) || [];
          offset += Math.max(0, ...steps.map((step) => step.computedDelayMs + effectDuration(step.anim)));
        }
      } else {
        for (let group = 0; group < currentClickGroup; group += 1) {
          playGroup(group, 0, true);
        }
        playGroup(currentClickGroup, 0, Boolean(options.finishCurrent));
      }
      return { totalSteps: scheduledSteps.length, currentClickGroup, maxClickGroup };
    };

    const advanceTo = (target, finishCurrent = false) => {
      const next = clamp(Math.round(toNumber(target, 0)), 0, maxClickGroup);
      if (next < currentClickGroup) return replay({ clickGroupIndex: next, finishCurrent });
      const previous = currentClickGroup;
      if (next > previous) {
        finishGroup();
        for (let group = previous + 1; group <= next; group += 1) {
          playGroup(group, 0, group < next || finishCurrent);
        }
        currentClickGroup = next;
      } else if (finishCurrent) {
        finishGroup();
      }
      return { currentClickGroup, maxClickGroup };
    };

    const stepNext = () => {
      if (currentClickGroup < maxClickGroup) {
        return { ...advanceTo(currentClickGroup + 1), advanced: true, finished: false };
      }
      const finished = finishGroup();
      return { advanced: finished, finished, currentClickGroup, maxClickGroup };
    };

    const controller = {
      replay,
      stepNext,
      advanceTo,
      cancel: cancelRunning,
      _setVisibilityPaused: setVisibilityPaused,
      scheduledSteps,
      maxClickGroup
    };
    if (container) container._levitaAnimationController = controller;
    if (viewport) viewport._levitaAnimationController = controller;
    return controller;
  };

  const replayAnimations = (container, options = {}) => {
    const target = container || document.getElementById("projection-root");
    const controller =
      target?._levitaAnimationController ||
      target?._levitaStageViewport?._levitaAnimationController;
    if (!controller || typeof controller.replay !== "function") return null;
    return controller.replay({
      ...options,
      playAllClickSteps: options.playAllClickSteps !== undefined ? Boolean(options.playAllClickSteps) : true
    });
  };

  const stepNextAnimation = (container) => {
    const target = container || document.getElementById("projection-root");
    const controller =
      target?._levitaAnimationController ||
      target?._levitaStageViewport?._levitaAnimationController;
    if (!controller || typeof controller.stepNext !== "function") {
      return { advanced: false, currentClickGroup: 0, maxClickGroup: 0 };
    }
    return controller.stepNext();
  };

  /**
   * Normaliza objetos de slides puramente textuais (formato compacto sem bounds definidos)
   * atribuindo coordenadas canônicas dentro do palco virtual.
   */
  const normalizeRenderableObjects = (slide, slideSize) => {
    const rawObjects = Array.isArray(slide?.objects) ? slide.objects : [];
    const sizeCx = Number(slideSize?.cx || DEFAULT_VIRTUAL_WIDTH);
    const sizeCy = Number(slideSize?.cy || DEFAULT_VIRTUAL_HEIGHT);
    const defaultBounds = {
      x: Math.round(sizeCx * 0.08),
      y: Math.round(sizeCy * 0.14),
      cx: Math.round(sizeCx * 0.84),
      cy: Math.round(sizeCy * 0.74),
      rot: 0
    };

    const normalized = [];
    rawObjects.forEach((obj, index) => {
      if (!obj) return;
      const bounds = obj.bounds || {};
      const hasBounds = Number(bounds.cx) > 0 && Number(bounds.cy) > 0;
      if (hasBounds) {
        normalized.push(obj);
        return;
      }
      if (obj.meta?.textRole === "decoration") return;
      if (obj.type === "text" || obj.text) {
        normalized.push({
          ...obj,
          id: obj.id ?? `text_auto_${index}`,
          type: "text",
          bounds: { ...defaultBounds },
          textBox: obj.textBox || { anchor: "ctr", wrap: "square" }
        });
      }
    });

    if (!normalized.length) {
      const fallbackText = String(slide?.plainText || slide?.text || "").trim();
      if (fallbackText) {
        normalized.push({
          id: "text_fallback_main",
          type: "text",
          bounds: { ...defaultBounds },
          textBox: { anchor: "ctr", wrap: "square" },
          text: {
            text: fallbackText,
            align: "ctr",
            paragraphs: fallbackText.split(/\r?\n/).map((line) => ({
              text: line,
              align: "ctr",
              runs: [
                {
                  type: "text",
                  text: line,
                  style: {
                    sizePt: 36,
                    bold: true,
                    color: { type: "solid", color: "#ffffff", alpha: 1 }
                  }
                }
              ]
            }))
          }
        });
      }
    }

    return normalized;
  };

  /**
   * Renderiza qualquer SlideSpec (Slide, Levita, Bíblia, Personalizado ou Editor)
   * dentro do palco virtual canônico (.louvor-stage__viewport).
   */
  const renderSlide = ({
    container,
    slide,
    slideSize,
    assetBase,
    mediaAssetBase = "",
    animationIndex,
    animationFinished = false,
    marker = "",
    suppressRepeatBadge = true,
    transparentBackground = false,
    staticPreview = false,
    textContrast = false,
    forceClickAnimations = false,
    editorAutoPlay = false,
    templateId = ""
  }) => {
    if (!container || !slide) return {};

    if (container._levitaGhostTimeout) {
      clearTimeout(container._levitaGhostTimeout);
      container._levitaGhostTimeout = null;
    }
    if (container._levitaAnimationController) {
      container._levitaAnimationController.cancel();
      container._levitaAnimationController = null;
    }

    const background = slide?.background;
    const backgroundSrc =
      background?.type === "image" && background.image
        ? resolveAsset(assetBase, background.image)
        : "";
    const reuseBgSig = backgroundSrc
      ? `${backgroundSrc}|${background.crop ? JSON.stringify(background.crop) : ""}|${background.imageEffects ? JSON.stringify(background.imageEffects) : ""}`
      : "";

    const existingViewport = container._levitaStageViewport;
    const existingBgReady = Boolean(
      reuseBgSig &&
      existingViewport?.parentElement === container &&
      (() => {
        const bgEl = existingViewport.querySelector("img[data-bg-role='1']");
        return bgEl && bgEl.dataset.bgSig === reuseBgSig && bgEl.complete && bgEl.naturalWidth > 0;
      })()
    );

    // Se o fundo novo ainda não está decodificado, o slide anterior continua visível
    // por cima (cópia congelada) até ele ficar pronto, em vez do palco preto.
    let backgroundGhost = null;
    if (backgroundSrc && !staticPreview && !existingBgReady && !isImageDecoded(backgroundSrc)) {
      if (
        existingViewport?.parentElement === container &&
        existingViewport.childElementCount > 0 &&
        existingViewport.style.visibility !== "hidden" &&
        existingViewport.dataset.imageError !== "1"
      ) {
        backgroundGhost = existingViewport.cloneNode(true);
        backgroundGhost.className = "louvor-stage__ghost";
        backgroundGhost.removeAttribute("id");
        backgroundGhost.style.zIndex = "40";
        backgroundGhost.style.pointerEvents = "none";
        backgroundGhost.querySelectorAll("video, audio").forEach((media) => media.remove());
      }
    }

    const stageInfo = ensureStageViewport(container, slide, slideSize, {
      clear: true,
      observeResize: true,
      reuseBgSig
    });
    if (!stageInfo) return {};
    const {
      viewport,
      reusedBgImg,
      virtualW,
      virtualH,
      stageScale,
      coordScale,
      fontScale,
      useEmu,
      slideSize: resolvedSize
    } = stageInfo;

    const prevViewportVisibility = viewport.style.visibility || "";
    const restoreViewportVisibility = prevViewportVisibility === "hidden" ? "" : prevViewportVisibility;
    viewport.style.visibility = "hidden";
    viewport.style.background = transparentBackground ? "transparent" : "#000000";
    viewport.dataset.imageError = "0";

    const layersById = {};
    let animationController = null;
    try {
    // Phase 1 (Write-only): build all nodes into a DocumentFragment with zero layout reads.
    const fragment = document.createDocumentFragment();

    if (background?.type === "image" && background.image) {
      if (!reusedBgImg) {
        const img = document.createElement("img");
        img.className = "louvor-stage__image";
        img.dataset.bgRole = "1";
        img.dataset.bgSig = reuseBgSig;
        img.src = backgroundSrc;
        img.alt = "";
        img.decoding = "async";
        img.style.position = "absolute";
        img.style.left = "0";
        img.style.top = "0";
        img.style.width = "100%";
        img.style.height = "100%";
        img.style.objectFit = "fill";
        img.style.zIndex = "0";
        applyImageCrop(img, background.crop);
        applyPictureEffects(img, img, background.imageEffects, coordScale, virtualW, virtualH);
        img.addEventListener("error", () => {
          img.dataset.imageError = "1";
          viewport.dataset.imageError = "1";
        });
        img.addEventListener("load", () => {
          img.dataset.imageError = "0";
          viewport.dataset.imageError = "0";
          markImageDecoded(backgroundSrc);
        });
        fragment.appendChild(img);
      }
    } else if (background?.type === "solid") {
      const color = colorToCss(background);
      if (color) {
        viewport.style.background = color;
      }
    } else if (background?.type === "gradient") {
      const gradient = fillToCss(background);
      if (gradient) viewport.style.background = gradient;
    }

    const objects = normalizeRenderableObjects(slide, resolvedSize);
    objects.sort((a, b) => (Number(a?.z) || 0) - (Number(b?.z) || 0));

    const timelineItems = [];
    const pendingTextFits = [];
    const fontsReady = areFontsReady();
    let animSeq = 0;
    let markerRenderedInObject = false;
    const repeatData = objects.some(isLevitaRepeatObject) && window.LevitaRepetitions
      ? getLevitaSlideData(slide) : null;
    const rowObjects = new Set();
    for (const item of repeatData?.repeats || []) {
      if (!item.braceId) continue;
      for (let k = item.start; k <= item.end; k++) rowObjects.add(repeatData.lines[k].objectId);
    }

    objects.forEach((obj, index) => {
      const bounds = obj?.bounds || {};
      if (!bounds.cx || !bounds.cy) return;
      // A posição gravada de um enfeite animado pode ficar sobre o título.
      if (staticPreview && obj.meta?.textRole === "decoration" && obj.animations?.length) return;
      const layer = document.createElement("div");
      layer.className = "louvor-stage__layer";

      const left = (Number(bounds.x) || 0) * coordScale;
      const top = (Number(bounds.y) || 0) * coordScale;
      const width = (Number(bounds.cx) || 0) * coordScale;
      const height = (Number(bounds.cy) || 0) * coordScale;

      layer.style.left = `${left}px`;
      layer.style.top = `${top}px`;
      layer.style.width = `${width}px`;
      layer.style.height = `${height}px`;
      layer.style.zIndex = String(obj?.z ?? index + 1);
      const shadow = shadowCss(obj?.shadow, coordScale, "px");
      if (shadow) layer.style.filter = `drop-shadow(${shadow})`;
      if (obj.meta?.themeRole === "animated-background") {
        layer.style.filter = (layer.style.filter + " opacity(25%)").trim();
      }

      const rotation = Number(bounds.rot) || 0;
      if (rotation) {
        layer.style.transform = `rotate(${rotation}deg)`;
        layer.style.transformOrigin = "center center";
      }

      const objectId = obj?.id !== undefined && obj?.id !== null ? String(obj.id) : `obj_${index}`;
      const objectType =
        obj?.type === "image" ? "image" : obj?.type === "text" ? "text" : "shape";
      layer.dataset.objectId = objectId;
      layer.dataset.objectType = objectType;
      const isRepeat = isLevitaRepeatObject(obj);
      const role = isRepeat ? "marker" : obj.role === "nav" ? "nav" :
        String(obj?.meta?.textRole || obj?.meta?.themeRole || "").toLowerCase();
      if (role) layer.dataset.objectRole = role;
      if (isRepeat && objHasVisibleText(obj)) markerRenderedInObject = true;
      layersById[objectId] = layersById[objectId] || [];
      layersById[objectId].push(layer);

      const vectorSpec = getVectorShapeSpec(obj);
      const hasVisibleText = objHasVisibleText(obj);
      const hasTextTargets = objectType === "text" && hasVisibleText && !vectorSpec?.strokeOnly;
      const objectAnimations = staticPreview ? [] : extractObjectAnimations(obj);
      const addAnimation = (target, anim) => {
        animSeq += 1;
        timelineItems.push({
          seq: animSeq, objectId, layer: target, anim, baseRot: target === layer ? rotation : 0
        });
      };
      objectAnimations.forEach((anim) => {
        if (!anim.paragraphRange || !hasTextTargets) addAnimation(layer, anim);
      });
      if (vectorSpec && (objectType !== "text" || !hasVisibleText || vectorSpec.strokeOnly)) {
        const fillColor = colorToCss(obj.fill);
        const borderColor = colorToCss(obj.line?.fill) || (vectorSpec.strokeOnly ? "#ffffff" : "");
        const borderWidth = obj.line?.width
          ? resolveStrokeWidthPx(obj.line.width, coordScale, useEmu)
          : (vectorSpec.strokeOnly ? 2 : 0);
        renderVectorShape(layer, vectorSpec, fillColor, borderColor, borderWidth, obj);
        fragment.appendChild(layer);
        return;
      }

      if (objectType === "image") {
        const img = document.createElement("img");
        img.className = "louvor-stage__image";
        img.src = resolveObjectImageSrc(obj, assetBase, mediaAssetBase);
        img.alt = "";
        img.draggable = false;
        img.decoding = "async";
        img.addEventListener("error", () => {
          img.dataset.imageError = "1";
          layer.dataset.imageError = "1";
          img.style.display = "none";
          layer.style.display = "none";
        });
        img.addEventListener("load", () => {
          img.dataset.imageError = "0";
          layer.dataset.imageError = "0";
        });
        layer.style.overflow = "hidden";
        applyImageCrop(img, obj.crop);
        applyImageTransform(img, bounds, obj.crop);
        applyPictureEffects(layer, img, obj.imageEffects, coordScale, width, height);
        layer.appendChild(img);
      } else if (objectType === "text") {
        layer.style.overflow = "hidden";
        const fill = fillToCss(obj.fill);
        if (fill) {
          layer.style.background = fill;
        }
        const line = obj.line;
        let borderWidth = 0;
        if (line?.width && line.fill) {
          const borderColor = colorToCss(line.fill);
          borderWidth = resolveStrokeWidthPx(line.width, coordScale, useEmu);
          if (borderColor && borderWidth > 0) {
            layer.style.border = `${borderWidth}px solid ${borderColor}`;
          }
        }
        if (!hasVisibleText) {
          const shapeType = getShapeType(obj);
          if (shapeType === "ellipse" || shapeType === "oval" || shapeType === "circle") {
            layer.style.borderRadius = "999px";
          } else if (shapeType === "roundRect") {
            layer.style.borderRadius = "24px";
          }
          fragment.appendChild(layer);
          return;
        }
        const pads = applyTextBoxStyles(layer, obj, coordScale);
        // Uma quebra automática ao lado da chave muda o alcance visual do
        // BIS. Respeitar as quebras explícitas e ajustar a fonte à largura.
        // Permitir que versos longos ocupem duas linhas, sem encolher
        // a estrofe inteira para caber na largura de um único verso.
        const preserveRows = rowObjects.has(objectId) && obj.text?.paragraphs?.length > 1 &&
          !obj.text.paragraphs.some(p => extractParagraphText(p).split("\n").some(line => line.length > 44));
        const wrapper = renderTextObject(obj, fontScale,
          textContrast && (transparentBackground || !isLevitaTitleObject(obj)), isRepeat, preserveRows);
        layer.appendChild(wrapper);
        objectAnimations.forEach((anim) => {
          if (!anim.paragraphRange) return;
          const [first, last] = anim.paragraphRange;
          Array.from(wrapper.children).slice(first, last + 1).forEach((p) => addAnimation(p, anim));
        });
        const spans = getSizeSpans(wrapper);
        const boxMetrics = {
          width: Math.max(0, width - borderWidth * 2),
          height: Math.max(0, height - borderWidth * 2),
          padTop: pads.padTop,
          padRight: pads.padRight,
          padBottom: pads.padBottom,
          padLeft: pads.padLeft,
          templateId
        };
        const cacheKey = buildFitCacheKey(
          wrapper,
          boxMetrics.width,
          boxMetrics.height,
          pads.padTop,
          pads.padBottom,
          pads.padLeft,
          pads.padRight,
          templateId
        );
        const cachedScale = fontsReady && cacheKey ? lruGet(fontFitCache, cacheKey) : undefined;
        if (cachedScale !== undefined) {
          applyScaleToSpans(layer, spans, cachedScale);
        } else if (spans.length) {
          pendingTextFits.push({
            layer,
            wrapper,
            spans,
            cacheKey,
            padTop: pads.padTop,
            padBottom: pads.padBottom,
            boxMetrics
          });
        } else {
          layer.dataset.fitScale = "1";
        }
        fragment.appendChild(layer);
        return;
      } else {
        const fill = fillToCss(obj.fill);
        if (fill) {
          layer.style.background = fill;
        }
        const line = obj.line;
        if (line?.width && line.fill) {
          const borderColor = colorToCss(line.fill);
          const borderWidth = resolveStrokeWidthPx(line.width, coordScale, useEmu);
          if (borderColor && borderWidth > 0) {
            layer.style.border = `${borderWidth}px solid ${borderColor}`;
          }
        }
        const shapeType = getShapeType(obj);
        if (shapeType === "ellipse" || shapeType === "oval" || shapeType === "circle") {
          layer.style.borderRadius = "999px";
        } else if (shapeType === "roundRect") {
          layer.style.borderRadius = "24px";
        } else if (shapeType === "line") {
          const lineColor = colorToCss(obj.line?.fill) || fill;
          if (lineColor) {
            layer.style.background = lineColor;
            layer.style.border = "none";
          }
        }
      }

      fragment.appendChild(layer);
    });

    // Exibe badge canônico de repetição (BIS, 2X, 3X, CORO, FINAL) apenas em modos com template (levita/levita+)
    const effectiveMarker = suppressRepeatBadge ? "" : String(marker || slide?.repeatMarker || "").trim();
    if (effectiveMarker && !markerRenderedInObject) {
      const badge = document.createElement("div");
      badge.className = "louvor-repeat-badge";
      badge.dataset.repeatMarker = effectiveMarker;
      badge.textContent = effectiveMarker;
      fragment.appendChild(badge);
    }

    // Single DOM write for all layers.
    viewport.appendChild(fragment);

    // Phase 2 (Batched read/write): fit only text boxes that missed the LRU cache.
    if (pendingTextFits.length) {
      fitTextBatch(pendingTextFits);
      if (!fontsReady) {
        for (let i = 0; i < pendingTextFits.length; i += 1) {
          const item = pendingTextFits[i];
          scheduleFontReadyFit(item.layer, item.wrapper, item.boxMetrics);
        }
      }
    }

    if (markerRenderedInObject && repeatData) {
      const data = repeatData;
      if (data.repeats?.some((item) => item.braceId)) {
        const align = () => {
          if (viewport.contains(layersById[data.repeats[0].markerId]?.[0])) {
            window.LevitaRepetitions.align(data, layersById, viewport, virtualH);
          }
        };
        align();
        if (!fontsReady && document.fonts) document.fonts.ready.then(() => requestAnimationFrame(align));
      }
    }

    // Reanexa overlays preservados (ex: .editor-overlay) sempre no topo do palco virtual
    Array.from(viewport.querySelectorAll(".editor-overlay, [data-preserve-stage-child='1']")).forEach(
      (overlayNode) => {
        viewport.appendChild(overlayNode);
      }
    );

    if (timelineItems.length) {
      animationController = createSlideAnimationController({
        container,
        viewport,
        timelineItems,
        virtualW,
        virtualH,
        forceClickAnimations: Boolean(forceClickAnimations),
        editorAutoPlay: Boolean(editorAutoPlay)
      });
      animationController.replay({
        playAllClickSteps: false,
        editorAutoPlay: Boolean(editorAutoPlay),
        finishCurrent: Boolean(animationFinished),
        clickGroupIndex:
          animationIndex !== undefined && Number.isFinite(Number(animationIndex))
            ? Number(animationIndex)
            : 0
      });
    } else if (!staticPreview) {
      const hasLegacyClickTiming =
        !editorAutoPlay &&
        (Boolean(forceClickAnimations) ||
          Boolean(slide?.timing?.hasClickEffect) ||
          (typeof slide?.timing?.timingXml === "string" &&
            RE_CLICK_EFFECT.test(slide.timing.timingXml)));
      const animationTargets = hasLegacyClickTiming
        ? (slide?.timing?.animations || [])
            .map((anim) => anim?.targetId)
            .filter((id) => id && layersById[String(id)])
        : [];
      if (animationTargets.length) {
        const unique = [];
        const seen = new Set();
        animationTargets.forEach((id) => {
          const key = String(id);
          if (seen.has(key)) return;
          seen.add(key);
          unique.push(key);
        });
        const applyIndex =
          animationIndex !== undefined && Number.isFinite(animationIndex)
            ? animationIndex
            : unique.length;
        unique.forEach((id, index) => {
          (layersById[id] || []).forEach((el) => {
            if (index < applyIndex) {
              el.classList.remove("louvor-anim-hidden");
            } else {
              el.style.transition = "none";
              el.classList.add("louvor-anim-hidden");
            }
          });
        });
      }
    }

    } finally {
      viewport.style.visibility = restoreViewportVisibility;
    }

    if (backgroundGhost) {
      container.appendChild(backgroundGhost);
      let revealed = false;
      const reveal = () => {
        if (revealed) return;
        revealed = true;
        if (container._levitaGhostTimeout) {
          clearTimeout(container._levitaGhostTimeout);
          container._levitaGhostTimeout = null;
        }
        backgroundGhost.remove();
        if (slide?.transition && container._levitaStageViewport === viewport) {
          applySlideTransition(viewport, slide.transition);
        }
      };
      preloadImage(backgroundSrc).then(reveal);
      container._levitaGhostTimeout = window.setTimeout(reveal, 2500);
    } else if (backgroundSrc && !staticPreview && !existingBgReady) {
      preloadImage(backgroundSrc);
    }

    if (slide?.transition && !staticPreview && !backgroundGhost) {
      applySlideTransition(viewport, slide.transition);
    }

    if (!staticPreview) ensureTimerUpdates(container);

    return {
      canvas: viewport,
      viewport,
      scale: stageScale,
      coordScale,
      virtualSize: { cx: virtualW, cy: virtualH },
      slideSize: resolvedSize,
      layersById,
      animationController
    };
  };

  const normalizeTemplateName = (value) => String(value || "").toLowerCase();

  const registerTemplate = (name, template) => {
    const key = normalizeTemplateName(name);
    if (!key || !template || typeof template.render !== "function") return;
    templates[key] = template;
  };

  const renderTemplate = (name, { container, payload, options } = {}) => {
    const key = normalizeTemplateName(name);
    const template = templates[key] || templates.slide;
    if (!template || typeof template.render !== "function") return null;
    const inheritedEditorAutoPlay = Boolean(options?.editorAutoPlay ?? payload?.editorAutoPlay);
    const inheritedMediaAssetBase = key === "levita" ? "" : String(payload?.mediaAssetBase || "");
    const renderSlideWithDefaults = (slideArgs = {}) =>
      renderSlide({
        ...slideArgs,
        templateId: slideArgs.templateId || key,
        mediaAssetBase:
          slideArgs.mediaAssetBase !== undefined
            ? slideArgs.mediaAssetBase
            : inheritedMediaAssetBase,
        editorAutoPlay:
          slideArgs.editorAutoPlay !== undefined
            ? Boolean(slideArgs.editorAutoPlay)
            : inheritedEditorAutoPlay
      });
    return template.render({
      container,
      payload,
      options,
      helpers: {
        renderSlide: renderSlideWithDefaults,
        getLevitaSlideData,
        isLevitaTitleObject,
        isLevitaRepeatObject,
        hasPositionedRepeat,
        formatSlideText,
        resolveAsset,
        resolveObjectImageSrc,
        ensureStageViewport,
        updateStageScale,
        resolveCanonicalSlideSize,
        detectRepeatMarker,
        replayAnimations,
        stepNextAnimation
      }
    });
  };

  const getProjectionThemeLink = () =>
    document.getElementById("template-theme-link") ||
    document.getElementById("theme-css");

  const EMPTY_STYLESHEET_HREF = "data:text/css,";

  const setProjectionTheme = (href) => {
    const link = getProjectionThemeLink();
    if (!link) return;
    const rawHref = String(href || "").trim();
    const nextHref =
      rawHref && window.LevitaShared?.sanitizeUrl
        ? window.LevitaShared.sanitizeUrl(rawHref)
        : rawHref;
    const currentHref = String(link.getAttribute("href") || "").trim();
    const isDisabled = link.hasAttribute("disabled");

    if (nextHref) {
      if (!isDisabled && currentHref === nextHref) {
        return;
      }
      link.setAttribute("href", nextHref);
      link.removeAttribute("disabled");
    } else {
      if (isDisabled && currentHref === EMPTY_STYLESHEET_HREF) {
        return;
      }
      link.setAttribute("href", EMPTY_STYLESHEET_HREF);
      link.setAttribute("disabled", "true");
    }
  };

  const renderProjection = (payload, options = {}) => {
    const container = options.container || document.getElementById("projection-root");
    if (!container) return null;
    let data = payload;
    if (typeof payload === "string") {
      try {
        data = JSON.parse(payload);
      } catch (error) {
        return null;
      }
    }
    if (!data) return null;

    // Nunca sobrescreve o <link id="template-theme-link"> global ao renderizar miniaturas de cards em Configurações
    const shouldSkipThemeLink = Boolean(
      options.skipGlobalThemeLink ||
      options.previewCard ||
      data.skipGlobalThemeLink ||
      data.previewCard ||
      String(options.target || data?.reader?.target || "").toLowerCase().includes("theme-card") ||
      String(container.className || "").includes("theme-preview")
    );
    if (data.themeHref && !shouldSkipThemeLink) {
      setProjectionTheme(data.themeHref);
    }

    const resolvedMode = normalizeTemplateName(data.mode);
    const templateName =
      data.template ||
      (resolvedMode === "bible" || resolvedMode === "levita" || resolvedMode === "levita+"
        ? resolvedMode
        : "slide");
    const normalizedTemplate = normalizeTemplateName(templateName);

    if (!data.slide && normalizedTemplate !== "bible" && normalizedTemplate !== "levita+") {
      removeAccessibilityOverlay(container);
      if (container._levitaTimerInterval) {
        clearInterval(container._levitaTimerInterval);
        container._levitaTimerInterval = null;
      }
      if (container._levitaGhostTimeout) {
        clearTimeout(container._levitaGhostTimeout);
        container._levitaGhostTimeout = null;
      }
      if (container._levitaAnimationController) {
        container._levitaAnimationController.cancel();
        container._levitaAnimationController = null;
      }
      stopChildVideos(container);
      container.replaceChildren();
      return null;
    }

    if (container.id === "projection-root") {
      container.style.background = "#000000";
      container.style.display = "flex";
      container.style.alignItems = "center";
      container.style.justifyContent = "center";
    }

    data.isProjection = options.preview ? false : true;
    const effectiveOptions = {
      ...options,
      editorAutoPlay: Boolean(options?.editorAutoPlay ?? data?.editorAutoPlay)
    };
    const songMediaBase = data.mediaAssetBase || (data.mode !== "levita" ? data.assetBase : "");
    if (songMediaBase && Array.isArray(data.slide?.objects)) {
      let rewritten = null;
      const srcObjects = data.slide.objects;
      for (let i = 0; i < srcObjects.length; i += 1) {
        const obj = srcObjects[i];
        if (!obj || obj.type !== "image") {
          if (rewritten) rewritten.push(obj);
          continue;
        }
        const role = String(obj?.meta?.themeRole || obj?.themeRole || "").toLowerCase().trim();
        if (role === "bg" || role === "band") {
          if (rewritten) rewritten.push(obj);
          continue;
        }
        const rawSrc = obj.image || obj.src || "";
        const resolved = resolveAsset(songMediaBase, rawSrc);
        if (resolved && (resolved !== obj.image || obj.mediaAssetBase !== songMediaBase)) {
          if (!rewritten) rewritten = srcObjects.slice(0, i);
          rewritten.push({ ...obj, image: resolved, mediaAssetBase: songMediaBase });
        } else if (rewritten) {
          rewritten.push(obj);
        }
      }
      if (rewritten) {
        data = { ...data, slide: { ...data.slide, objects: rewritten } };
      }
    }

    if (!options.staticPreview) {
      // Deixa prontos os fundos que vêm a seguir (limitado a 8 para não expulsar o slide atual do LRU de 12).
      const preloadBase = data.mediaAssetBase || data.assetBase || "";
      (Array.isArray(data.preloadImages) ? data.preloadImages : []).slice(0, 8).forEach((src) => {
        preloadImage(resolveAsset(preloadBase, src));
      });
      const themeAssetBase =
        data.themeMeta?.assetBase ||
        data.themeMeta?.basePath ||
        (normalizedTemplate === "levita" || normalizedTemplate === "bible" ? (data.assetBase || "") : "");
      [data.themeMeta?.louvorBgImage, data.themeMeta?.bibliaBgImage].forEach((src) => {
        if (!src) return;
        const clean = String(src).trim();
        if (!clean) return;
        if (RE_ABS_URL.test(clean)) {
          preloadImage(clean);
        } else if (!themeAssetBase && clean.startsWith("/")) {
          preloadImage(clean);
        } else if (themeAssetBase) {
          preloadImage(resolveAsset(themeAssetBase, clean));
        }
      });
    }

    const result = renderTemplate(templateName, {
      container,
      payload: data,
      options: effectiveOptions
    });
    if (options.disableAccessibilityOverlay) {
      removeAccessibilityOverlay(container);
    } else {
      renderAccessibilityOverlay(container, data);
    }
    if (!options.staticPreview) ensureTimerUpdates(container);
    return result;
  };

  window.LevitaProjectionRenderer = {
    registerTemplate,
    renderTemplate,
    renderProjection,
    renderSlide,
    preloadImage,
    setProjectionTheme,
    resolveAsset,
    resolveObjectImageSrc,
    ensureStageViewport,
    updateStageScale,
    resolveCanonicalSlideSize,
    getSlideScale,
    replayAnimations,
    stepNextAnimation,
    helpers: {
      formatSlideText,
      getLevitaSlideData,
      isLevitaTitleCard,
      isLevitaRepeatObject,
      isLevitaNavObject,
      hasPositionedRepeat,
      nativeTextEffects,
      getTextContrastInk,
      resolveAsset,
      resolveObjectImageSrc,
      ensureStageViewport,
      updateStageScale,
      resolveCanonicalSlideSize,
      detectRepeatMarker,
      replayAnimations,
      stepNextAnimation
    }
  };
})();
