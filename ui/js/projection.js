/**
 * ============================================================================
 * Levita — Controlador da Janela de Projeção ao Vivo (projection.js)
 * ============================================================================
 * Recebe payloads da janela principal (pywebview / BroadcastChannel) e
 * renderiza em escala real via ProjectionMonitor + UnifiedStageRenderer.
 * Também suporta monitor dedicado de Libras/Sinais (?role=sign).
 * ============================================================================
 */
(() => {
  window.__levitaIsProjectionPage = true;
  const root = document.getElementById("projection-root");
  const signCaptionStrip = document.getElementById("sign-caption-strip");
  const getRenderer = () => window.LevitaProjectionRenderer;
  const getMonitor = () => window.LevitaProjectionMonitor;
  const getAccEngine = () => window.LevitaAccessibilityEngine;
  const params = new URLSearchParams(window.location.search);
  const roleParam = (params.get("role") || "projection").toLowerCase();
  const targetParam = params.get("target") || roleParam || "projection";
  const themeParam = params.get("theme") || "";
  const isStaticParam = params.get("static") === "1";
  const accDisabledParam = params.get("acc") === "0";
  const isDedicatedSignMonitor = roleParam === "sign";
  const isLiveOutputWindow = roleParam === "projection" || roleParam === "sign";

  const MAX_FINGERPRINT_DEPTH = 16;
  const MAX_FINGERPRINT_NODES = 2500;
  const MAX_FINGERPRINT_STR = 4096;

  let projectionFrozen = false;
  let lastPayload = null;
  let animationSession = null;
  let syncChannel = null;
  let accessibilityDisabled = false;
  let themeExplicitlyUpdated = false;
  let lastRenderedFp = "";
  let lastRenderedChildren = -1;
  let pendingRender = null;
  let renderRafId = 0;
  let disposed = false;

  // Dual FNV-1a 32-bit bounded fingerprint so duplicate broadcasts skip full re-renders
  // without serializing megabyte payloads or risking stale-reference false hits.
  const mixHash = (state, str) => {
    let h1 = state.h1;
    let h2 = state.h2;
    const len = str.length;
    for (let i = 0; i < len; i += 1) {
      const code = str.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 16777619);
      h2 ^= (code + i) & 0xffff;
      h2 = Math.imul(h2, 2246822507);
    }
    state.h1 = h1;
    state.h2 = h2;
  };

  const hashValueBounded = (state, value, depth) => {
    if (state.nodes >= MAX_FINGERPRINT_NODES || depth > MAX_FINGERPRINT_DEPTH) {
      state.overflow = true;
      return;
    }
    state.nodes += 1;
    if (value === null) {
      mixHash(state, "N");
      return;
    }
    const kind = typeof value;
    if (kind === "undefined") {
      mixHash(state, "U");
      return;
    }
    if (kind === "boolean") {
      mixHash(state, value ? "T" : "F");
      return;
    }
    if (kind === "number") {
      mixHash(state, Number.isNaN(value) ? "#NaN" : `#${value}`);
      return;
    }
    if (kind === "string") {
      const len = value.length;
      mixHash(state, `S${len}:`);
      if (len <= MAX_FINGERPRINT_STR) {
        mixHash(state, value);
      } else {
        // Sample start, middle, and end for huge data URLs to stay bounded in O(1).
        mixHash(state, value.slice(0, 512));
        const mid = len >> 1;
        mixHash(state, value.slice(mid - 256, mid + 256));
        mixHash(state, value.slice(len - 512));
      }
      return;
    }
    if (kind !== "object") {
      state.overflow = true;
      return;
    }
    if (Array.isArray(value)) {
      mixHash(state, `A${value.length}[`);
      for (let i = 0; i < value.length; i += 1) {
        hashValueBounded(state, value[i], depth + 1);
        if (state.overflow) return;
      }
      mixHash(state, "]");
      return;
    }
    const keys = Object.keys(value);
    mixHash(state, `O${keys.length}{`);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === "isProjection") continue;
      mixHash(state, k);
      mixHash(state, ":");
      hashValueBounded(state, value[k], depth + 1);
      if (state.overflow) return;
      mixHash(state, ",");
    }
    mixHash(state, "}");
  };

  const computeRenderFingerprint = (payload, meta) => {
    const state = { h1: 2166136261, h2: 3314449913, nodes: 0, overflow: false };
    hashValueBounded(state, meta, 0);
    if (state.overflow) return "";
    hashValueBounded(state, payload, 0);
    if (state.overflow) return "";
    return `${(state.h1 >>> 0).toString(36)}-${(state.h2 >>> 0).toString(36)}-${state.nodes}`;
  };

  const invalidateRenderCache = () => {
    lastRenderedFp = "";
    lastRenderedChildren = -1;
  };

  const cancelScheduledRender = () => {
    if (renderRafId) {
      cancelAnimationFrame(renderRafId);
      renderRafId = 0;
    }
    pendingRender = null;
  };

  const pauseRootMedia = () => {
    if (!root) return;
    const videos = root.querySelectorAll("video");
    for (let i = 0; i < videos.length; i += 1) {
      try { videos[i].pause(); } catch { /* ignore */ }
    }
  };

  const resumeRootMedia = () => {
    if (!root || projectionFrozen || document.hidden) return;
    const videos = root.querySelectorAll("video:not(.hidden)");
    for (let i = 0; i < videos.length; i += 1) {
      const p = videos[i].play?.();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  };

  const flushScheduledRender = () => {
    renderRafId = 0;
    if (disposed || !pendingRender) return;
    if (document.hidden && isLiveOutputWindow) return;
    const next = pendingRender;
    pendingRender = null;
    renderProjection(next.payload, next.options);
  };

  const scheduleRender = (payload, options = {}) => {
    if (disposed) return;
    pendingRender = { payload, options };
    if (document.hidden && isLiveOutputWindow) return;
    if (!renderRafId && typeof requestAnimationFrame === "function") {
      renderRafId = requestAnimationFrame(flushScheduledRender);
    } else if (typeof requestAnimationFrame !== "function") {
      flushScheduledRender();
    }
  };

  const resolveThemeParamHref = (rawTheme) => {
    const clean = String(rawTheme || "").trim();
    if (!clean) return "";
    if (window.LevitaShared?.sanitizeUrl && !window.LevitaShared.sanitizeUrl(clean)) {
      return "";
    }
    if (/^(?:data:text\/css,|https?:|levita:|\/)/i.test(clean) || /[/.]/.test(clean)) {
      return clean;
    }
    const normalizedId =
      window.LevitaShared && typeof window.LevitaShared.normalizeThemeId === "function"
        ? window.LevitaShared.normalizeThemeId(clean)
        : clean.toLowerCase();
    return `/assets/templates/${encodeURIComponent(normalizedId)}/theme.css`;
  };

  const applyThemeFromQuery = () => {
    const renderer = getRenderer();
    const resolved = resolveThemeParamHref(themeParam);
    if (!resolved || !renderer || typeof renderer.setProjectionTheme !== "function") return;
    renderer.setProjectionTheme(resolved);
  };

  const readFrozen = () => {
    if (!isLiveOutputWindow) return false;
    try {
      return localStorage.getItem("levitaProjectionFrozen") === "1";
    } catch (error) {
      return false;
    }
  };

  projectionFrozen = readFrozen();
  window.__levitaProjectionFrozen = projectionFrozen;
  if (isLiveOutputWindow) {
    try {
      accessibilityDisabled = localStorage.getItem("levitaAccessibilityEnabled") === "0";
    } catch (error) {
      // A standalone output can still follow the explicit state in its payload.
    }
  }

  const buildFallbackAccessibilityState = () => {
    try {
      return {
        enabled: true,
        mode: localStorage.getItem("levitaAccessibilityMode") || "hybrid",
        position: localStorage.getItem("levitaAccessibilityPosition") || "bottom-right",
        size: localStorage.getItem("levitaAccessibilitySize") || "medium",
        shape: localStorage.getItem("levitaAccessibilityShape") || "rounded",
        cameraMirror: localStorage.getItem("levitaAccessibilityCameraMirror") !== "0",
        signPackId: localStorage.getItem("levitaAccessibilitySignPack") || "",
        showGlossCaption: localStorage.getItem("levitaAccessibilityGlossCaption") !== "0"
      };
    } catch (error) {
      return { enabled: true, mode: "hybrid" };
    }
  };

  const applyAccessibilityEnabled = (enabled) => {
    if (!isLiveOutputWindow || typeof enabled !== "boolean") return;
    const wasDisabled = accessibilityDisabled;
    accessibilityDisabled = !enabled;
    invalidateRenderCache();
    const accEngine = getAccEngine();
    if (accessibilityDisabled) {
      accEngine?.removeOverlay(root);
      signCaptionStrip?.classList.add("hidden");
      return;
    }
    if (!wasDisabled && !isDedicatedSignMonitor) return;
    if (isDedicatedSignMonitor) {
      renderDedicatedSign(lastPayload || { accessibility: { enabled: true, mode: "camera", cameraMirror: true } });
      return;
    }
    if (lastPayload && !window.__levitaProjectionFrozen) {
      if (accEngine && typeof accEngine.syncOverlay === "function" && root?.childElementCount > 0) {
        const nextAcc =
          lastPayload.accessibility && typeof lastPayload.accessibility === "object"
            ? { ...lastPayload.accessibility, enabled: true }
            : buildFallbackAccessibilityState();
        accEngine.syncOverlay(
          root,
          { ...lastPayload, accessibility: nextAcc },
          { disableAccessibilityOverlay: Boolean(accDisabledParam) }
        );
      } else {
        renderProjection(lastPayload);
      }
    }
  };

  if (isLiveOutputWindow && window.LevitaI18n && typeof window.LevitaI18n.init === "function") {
    window.LevitaI18n.init().catch(() => {});
  }

  const handleDomContentLoaded = () => {
    if (!themeExplicitlyUpdated) {
      applyThemeFromQuery();
    }
  };
  applyThemeFromQuery();
  if (themeParam && document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", handleDomContentLoaded, { once: true });
  }

  const extractCaptionText = (payload) => {
    if (!payload || typeof payload !== "object") return "";
    if (payload.accessibility?.context === "louvor" && typeof payload.accessibility.sourceText === "string") {
      const text = payload.accessibility.sourceText;
      return window.LevitaSignPackEngine?.stripWorshipCues(text) ?? text.trim();
    }
    if (payload.accessibility?.context === "bible" && payload.text) {
      return [payload.reference, payload.text].filter(Boolean).join(" — ");
    }
    if (payload.bible && payload.bible.text) {
      const ref = payload.bible.reference ? `${payload.bible.reference} — ` : "";
      return `${ref}${payload.bible.text}`;
    }
    const slide = payload.slide;
    if (!slide) return "";
    if (slide.plainText) return String(slide.plainText).trim();
    const objs = Array.isArray(slide.objects) ? slide.objects : [];
    return objs
      .map((obj) => (obj?.text?.text ? String(obj.text.text).trim() : ""))
      .filter(Boolean)
      .join(" / ");
  };

  const renderDedicatedSign = (payload) => {
    const accEngine = getAccEngine();
    if (!accEngine || !root) return;
    if (accessibilityDisabled || accDisabledParam) {
      accEngine.removeOverlay(root);
      signCaptionStrip?.classList.add("hidden");
      return;
    }
    const baseAcc =
      payload?.accessibility && typeof payload.accessibility === "object"
        ? { enabled: true, ...payload.accessibility }
        : { enabled: true, mode: "camera", cameraMirror: true };
    accEngine.syncOverlay(
      root,
      { ...(payload || {}), accessibility: baseAcc },
      { dedicatedSignMonitor: true, disableAccessibilityOverlay: false }
    );
    if (signCaptionStrip) {
      const caption = baseAcc.enabled ? extractCaptionText(payload) : "";
      if (caption) {
        if (signCaptionStrip.textContent !== caption) {
          signCaptionStrip.textContent = caption;
        }
        signCaptionStrip.classList.remove("hidden");
      } else {
        signCaptionStrip.classList.add("hidden");
      }
    }
  };

  const renderProjection = (payload, options = {}) => {
    cancelScheduledRender();
    lastPayload = payload;
    window.currentPlayingSong = payload?.song || null;
    window.currentSlideIndex = Number(payload?.slideIndex || 0);
    if (isLiveOutputWindow && window.__levitaProjectionFrozen) {
      invalidateRenderCache();
      return null;
    }

    if (isDedicatedSignMonitor) {
      const signFp = computeRenderFingerprint(payload, { dedicated: true, disabled: accessibilityDisabled || accDisabledParam });
      if (signFp && signFp === lastRenderedFp && root && lastRenderedChildren === root.childElementCount) {
        return null;
      }
      renderDedicatedSign(payload);
      lastRenderedFp = signFp;
      lastRenderedChildren = root ? root.childElementCount : -1;
      return null;
    }

    const renderer = getRenderer();
    if (!renderer) return null;
    const monitor = getMonitor();
    const preview = options.preview !== undefined ? Boolean(options.preview) : roleParam !== "projection";
    const staticPreview =
      options.staticPreview !== undefined ? Boolean(options.staticPreview) : Boolean(isStaticParam);
    const disableAccessibilityOverlay =
      Boolean(options.disableAccessibilityOverlay || accDisabledParam || accessibilityDisabled);
    const target = String(options.target || targetParam || roleParam || "projection");
    const skipGlobalThemeLink = Boolean(options.skipGlobalThemeLink);
    const previewCard = Boolean(options.previewCard);
    const lightweightPreview = Boolean(
      options.lightweightPreview !== undefined ? options.lightweightPreview : roleParam !== "projection"
    );

    const playbackKey = !staticPreview && payload?.mode === "slide" && payload?.animationSessionId
      ? JSON.stringify([
          payload.animationSessionId, payload.themeHref, payload.assetBase,
          payload.forceClickAnimations, payload.accessibility, disableAccessibilityOverlay
        ])
      : "";
    if (playbackKey && animationSession?.key === playbackKey) {
      animationSession.result.animationController.advanceTo(payload.animationIndex, payload.animationFinished);
      invalidateRenderCache();
      return animationSession.result;
    }

    const renderMeta = {
      preview,
      staticPreview,
      disableAccessibilityOverlay,
      skipGlobalThemeLink,
      previewCard,
      lightweightPreview,
      target
    };
    const renderFp = computeRenderFingerprint(payload, renderMeta);
    if (
      renderFp &&
      renderFp === lastRenderedFp &&
      root &&
      lastRenderedChildren === root.childElementCount &&
      !playbackKey
    ) {
      return animationSession?.result || null;
    }

    const renderOptions = { container: root, ...renderMeta };
    const result = monitor?.render
      ? monitor.render({ ...renderOptions, payload })
      : renderer.renderProjection(payload, renderOptions);
    animationSession = playbackKey && result?.animationController
      ? { key: playbackKey, result }
      : null;
    lastRenderedFp = renderFp;
    lastRenderedChildren = root ? root.childElementCount : -1;
    return result;
  };

  const clearProjection = () => {
    cancelScheduledRender();
    invalidateRenderCache();
    lastPayload = null;
    animationSession = null;
    window.currentPlayingSong = null;
    window.currentSlideIndex = 0;
    signCaptionStrip?.classList.add("hidden");
    pauseRootMedia();
    const monitor = getMonitor();
    if (monitor && typeof monitor.clear === "function") {
      monitor.clear(root);
      return;
    }
    if (root) {
      if (root._levitaTimerInterval) {
        clearInterval(root._levitaTimerInterval);
        root._levitaTimerInterval = null;
      }
      if (root._levitaAnimationController) {
        root._levitaAnimationController.cancel();
        root._levitaAnimationController = null;
      }
      getAccEngine()?.removeOverlay(root);
      root.replaceChildren();
    }
  };

  const getStageViewport = () => {
    const monitor = getMonitor();
    if (monitor && typeof monitor.getStageViewport === "function") {
      return monitor.getStageViewport(root);
    }
    return root ? root.querySelector(".louvor-stage__viewport") : null;
  };

  const getStageScale = () => {
    const monitor = getMonitor();
    if (monitor && typeof monitor.getStageScale === "function") {
      return monitor.getStageScale(root);
    }
    return 1;
  };

  const setProjectionTheme = (href) => {
    themeExplicitlyUpdated = true;
    invalidateRenderCache();
    const renderer = getRenderer();
    if (!renderer) return;
    renderer.setProjectionTheme(href);
  };

  const stepNextAnimation = () => {
    invalidateRenderCache();
    const monitor = getMonitor();
    if (monitor && typeof monitor.stepNextAnimation === "function") {
      return monitor.stepNextAnimation(root);
    }
    const renderer = getRenderer();
    if (renderer && typeof renderer.stepNextAnimation === "function") {
      return renderer.stepNextAnimation(root);
    }
    return { advanced: false };
  };

  const replayAnimations = (options = {}) => {
    invalidateRenderCache();
    const playAllClickSteps = options.playAllClickSteps !== undefined ? Boolean(options.playAllClickSteps) : false;
    const monitor = getMonitor();
    if (monitor && typeof monitor.replayAnimations === "function") {
      return monitor.replayAnimations(root, { playAllClickSteps });
    }
    const renderer = getRenderer();
    if (renderer && typeof renderer.replayAnimations === "function") {
      return renderer.replayAnimations(root, { playAllClickSteps });
    }
    return null;
  };

  const applyFrozenState = (nextFrozen) => {
    if (!isLiveOutputWindow) return;
    const wasFrozen = projectionFrozen;
    projectionFrozen = Boolean(nextFrozen);
    window.__levitaProjectionFrozen = projectionFrozen;
    if (projectionFrozen) {
      cancelScheduledRender();
      invalidateRenderCache();
      pauseRootMedia();
      return;
    }
    if (wasFrozen && !projectionFrozen && lastPayload) {
      invalidateRenderCache();
      resumeRootMedia();
      scheduleRender(lastPayload);
    }
  };

  const handleFreezeEvent = (event) => {
    applyFrozenState(event?.detail?.frozen);
  };

  const handleStorageEvent = (event) => {
    if (event.key === "levitaProjectionFrozen") {
      applyFrozenState(readFrozen());
    } else if (event.key === "levitaAccessibilityEnabled" && event.newValue !== null) {
      applyAccessibilityEnabled(event.newValue === "1");
    }
  };

  const handleWindowMessage = (event) => {
    const sameOrigin =
      event.origin === window.location.origin ||
      (window.location.origin === "null" && event.origin === "null");
    if (event.origin && !sameOrigin) {
      return;
    }
    const msg = event?.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "projection-payload" && msg.payload) {
      scheduleRender(msg.payload, msg.options || {});
    } else if (msg.type === "projection-clear") {
      clearProjection();
    } else if (msg.type === "projection-theme") {
      setProjectionTheme(msg.href || "");
    } else if (msg.type === "step-animation") {
      stepNextAnimation();
    } else if (msg.type === "replay-animation") {
      replayAnimations(msg.options || {});
    } else if (msg.type === "freeze") {
      applyFrozenState(msg.frozen);
    }
  };

  const handleSyncChannelMessage = (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "freeze") {
      applyFrozenState(msg.frozen);
    } else if (msg.type === "accessibility-enabled") {
      applyAccessibilityEnabled(msg.enabled);
    } else if (msg.type === "projection-theme") {
      setProjectionTheme(msg.href || "");
    } else if (msg.type === "projection-payload" && msg.payload) {
      scheduleRender(msg.payload);
    } else if (msg.type === "step-animation") {
      stepNextAnimation();
    } else if (msg.type === "replay-animation") {
      replayAnimations();
    }
  };

  const handleVisibilityChange = () => {
    if (document.hidden) {
      if (renderRafId) {
        cancelAnimationFrame(renderRafId);
        renderRafId = 0;
      }
      pauseRootMedia();
      return;
    }
    if (pendingRender && !projectionFrozen) {
      const next = pendingRender;
      pendingRender = null;
      renderProjection(next.payload, next.options);
    } else {
      resumeRootMedia();
    }
  };

  const handleLouvorLiveRefresh = async (event) => {
    const { collectionId, file } = event?.detail || {};
    const activeSong = lastPayload?.song || window.currentPlayingSong;
    if (
      activeSong &&
      activeSong.file === file &&
      activeSong.collectionId === collectionId &&
      window.pywebview &&
      window.pywebview.api
    ) {
      try {
        const previous = lastPayload;
        const newData = await window.pywebview.api.load_louvor_song(collectionId, file);
        if (disposed || previous !== lastPayload || !newData?.slides?.length) return;
        window.currentPlayingSongData = newData;
        const baseIndex = lastPayload ? Number(lastPayload.slideIndex || 0) : Number(window.currentSlideIndex || 0);
        const currentIndex = Math.min(
          Math.max(0, baseIndex),
          Math.max(0, newData.slides.length - 1)
        );
        invalidateRenderCache();
        scheduleRender({
          ...(lastPayload || {}),
          slide: newData.slides[currentIndex],
          song: newData,
          slideIndex: currentIndex,
          assetBase: newData.assetBase || lastPayload?.assetBase,
          slideSize: newData.slideSize || lastPayload?.slideSize || null,
          template:
            lastPayload?.template ||
            newData.template ||
            (newData.mode === "levita" ? "levita" : "slide"),
          animationIndex: 0,
          animationSessionId: null,
          animationFinished: false
        });
      } catch (err) {
        console.warn("[LevitaProjection] live refresh failed", err);
      }
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelScheduledRender();
    document.removeEventListener("DOMContentLoaded", handleDomContentLoaded);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("levitaProjectionFreezeChanged", handleFreezeEvent);
    window.removeEventListener("storage", handleStorageEvent);
    window.removeEventListener("message", handleWindowMessage);
    window.removeEventListener("levitaLouvorUpdated", handleLouvorLiveRefresh);
    window.removeEventListener("pagehide", dispose);
    if (syncChannel) {
      syncChannel.removeEventListener("message", handleSyncChannelMessage);
      try { syncChannel.close(); } catch { /* ignore */ }
      syncChannel = null;
    }
    pauseRootMedia();
  };

  window.addEventListener("levitaProjectionFreezeChanged", handleFreezeEvent);
  window.addEventListener("storage", handleStorageEvent);
  window.addEventListener("message", handleWindowMessage);
  window.addEventListener("levitaLouvorUpdated", handleLouvorLiveRefresh);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("pagehide", dispose);

  try {
    if (isLiveOutputWindow && typeof BroadcastChannel === "function") {
      syncChannel = new BroadcastChannel("levita-sync");
      syncChannel.addEventListener("message", handleSyncChannelMessage);
    }
  } catch (err) {
    syncChannel = null;
  }

  window.renderProjection = renderProjection;
  window.clearProjection = clearProjection;
  window.getStageViewport = getStageViewport;
  window.getStageScale = getStageScale;
  window.setProjectionTheme = setProjectionTheme;
  window.stepNextAnimation = stepNextAnimation;
  window.replayAnimations = replayAnimations;
  window.dispatchEvent(new Event("levitaProjectionReady"));

  if (isDedicatedSignMonitor) {
    renderDedicatedSign({ accessibility: { enabled: true, mode: "camera", cameraMirror: true } });
  }
  try {
    if (window.frameElement && typeof window.frameElement._levitaOnReady === "function") {
      window.frameElement._levitaOnReady();
    }
  } catch {
    // ignora acesso cross-origin
  }
})();
