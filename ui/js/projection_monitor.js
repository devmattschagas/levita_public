/**
 * ============================================================================
 * Levita — Monitor Canônico de Projeção (ProjectionMonitor)
 * ============================================================================
 * Ponte única usada por Editor, Prévias (Louvores/Bíblia/Personalizado/Configurações)
 * e Janela de Projeção ao Vivo.
 *
 * Em qualquer janela que NÃO seja projection.html, hospeda um <iframe> canônico
 * apontando para projection.html?role=...&target=..., isolando 100% os estilos
 * da projeção do Tailwind/ui_scale da interface principal e evitando conflitos
 * globais de tema. Dentro de projection.html, delega diretamente para o
 * UnifiedStageRenderer.
 * ============================================================================
 */
(() => {
  const getRenderer = () => window.LevitaProjectionRenderer || null;

  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const clonePayload = (payload) => {
    if (!payload || typeof payload !== "object") return payload;
    if (typeof structuredClone === "function") {
      try {
        return structuredClone(payload);
      } catch (error) {
        // fallback to JSON clone below
      }
    }
    try {
      return JSON.parse(JSON.stringify(payload));
    } catch (error) {
      return { ...payload };
    }
  };

  const cancelScheduledResize = (container) => {
    if (!container || !container._levitaResizeRaf) return;
    if (container._levitaResizeUsesRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(container._levitaResizeRaf);
    } else {
      clearTimeout(container._levitaResizeRaf);
    }
    container._levitaResizeRaf = null;
    container._levitaResizeUsesRaf = false;
  };

  const isDirectProjectionContext = (container) => {
    if (window.__levitaIsProjectionPage === true) return true;
    if (container && container.id === "projection-root") return true;
    return typeof HTMLIFrameElement === "undefined";
  };

  const isStaticPreviewCard = (renderOptions, role, resolvedTarget) => {
    if (!renderOptions.previewCard || !renderOptions.staticPreview) return false;
    if (renderOptions.preview === false) return false;
    if (resolvedTarget.includes("editor-canvas") || String(role || "").toLowerCase() === "editor") {
      return false;
    }
    const renderer = getRenderer();
    return Boolean(renderer && typeof renderer.renderProjection === "function");
  };

  const resolveProjectionUrl = ({
    role = "preview",
    target = "",
    staticPreview = false,
    disableAccessibilityOverlay = false
  } = {}) => {
    const params = new URLSearchParams();
    params.set("role", String(role || "preview"));
    if (target) params.set("target", String(target));
    if (staticPreview) params.set("static", "1");
    if (disableAccessibilityOverlay) params.set("acc", "0");
    try {
      return new URL(`projection.html?${params.toString()}`, window.location.href).toString();
    } catch (error) {
      return `projection.html?${params.toString()}`;
    }
  };

  const buildViewport = (container) => {
    if (!container || typeof container !== "object") {
      return { width: 0, height: 0 };
    }
    return {
      width: Math.max(0, Math.round(toNumber(container.clientWidth, 0))),
      height: Math.max(0, Math.round(toNumber(container.clientHeight, 0)))
    };
  };

  const getProjectionFrame = (container) => {
    if (!container || typeof container !== "object") return null;
    const frame = container._levitaProjectionFrame;
    if (frame && frame.parentElement === container) return frame;
    if (typeof container.querySelector === "function") {
      return container.querySelector(":scope > iframe.levita-projection-frame");
    }
    return null;
  };

  const flushFrameRender = (container, frame) => {
    if (!container || !frame) return null;
    const latest = container._levitaLatestRender;
    const win = frame.contentWindow;
    if (!win) return null;
    if (!latest || !latest.payload) {
      if (typeof win.clearProjection === "function") {
        win.clearProjection();
      }
      return null;
    }
    if (typeof win.renderProjection !== "function") {
      return null;
    }
    try {
      const result = win.renderProjection(latest.payload, latest.options);
      const vp = buildViewport(container);
      container._levitaRenderedWithSize = vp.width > 0 && vp.height > 0;
      if (container._levitaRenderedWithSize) {
        container._levitaLastViewport = vp;
      }
      if (typeof container._levitaOnFrameRender === "function") {
        try {
          container._levitaOnFrameRender(result, latest.payload);
        } catch (err) {
          console.warn("[ProjectionMonitor] onFrameRender callback failed", err);
        }
      }
      return result;
    } catch (err) {
      console.warn("[ProjectionMonitor] iframe render failed", err);
      return null;
    }
  };

  const ensureContainerResizeObserver = (container, frame) => {
    if (!container || typeof window.ResizeObserver !== "function") return;
    if (container._levitaResizeObserver) return;
    const observer = new window.ResizeObserver(() => {
      if (typeof document !== "undefined" && document.hidden) {
        container._levitaNeedsResizeSync = true;
        return;
      }
      if (container._levitaResizeRaf) return;
      const usesRaf = typeof window.requestAnimationFrame === "function";
      container._levitaResizeUsesRaf = usesRaf;
      const schedule = usesRaf
        ? window.requestAnimationFrame
        : (cb) => window.setTimeout(cb, 16);
      container._levitaResizeRaf = schedule(() => {
        container._levitaResizeRaf = null;
        container._levitaResizeUsesRaf = false;
        if (typeof document !== "undefined" && document.hidden) {
          container._levitaNeedsResizeSync = true;
          return;
        }
        const activeFrame = getProjectionFrame(container) || frame;
        if (!activeFrame) return;
        const vp = buildViewport(container);
        if (vp.width <= 0 || vp.height <= 0) return;
        const prev = container._levitaLastViewport;
        if (
          prev &&
          prev.width === vp.width &&
          prev.height === vp.height &&
          container._levitaRenderedWithSize
        ) {
          return;
        }
        container._levitaNeedsResizeSync = false;
        container._levitaLastViewport = vp;
        if (!container._levitaRenderedWithSize) {
          const latest = container._levitaLatestRender;
          if (latest && latest.payload && latest.payload.reader && typeof latest.payload.reader === "object") {
            latest.payload.reader.viewport = vp;
          }
          flushFrameRender(container, activeFrame);
          return;
        }
        const win = activeFrame.contentWindow;
        const doc = activeFrame.contentDocument;
        if (win && doc) {
          const root = doc.getElementById("projection-root");
          if (root) {
            win.LevitaProjectionRenderer?.updateStageScale?.(root);
          }
        }
      });
    });
    observer.observe(container);
    container._levitaResizeObserver = observer;
  };

  const ensureProjectionFrame = (container, config = {}) => {
    let frame = getProjectionFrame(container);
    const role = String(config.role || (config.previewCard ? "thumb" : "preview"));
    const target = String(config.target || role);
    const nextSrc = resolveProjectionUrl({
      role,
      target,
      staticPreview: Boolean(config.staticPreview),
      disableAccessibilityOverlay: Boolean(config.disableAccessibilityOverlay)
    });

    if (frame) {
      container._levitaProjectionFrame = frame;
      if (frame.dataset.frameRole !== role || frame.dataset.frameTarget !== target) {
        frame.dataset.frameRole = role;
        frame.dataset.frameTarget = target;
      }
      frame._levitaOnReady = () => flushFrameRender(container, frame);
      if (!frame._levitaLoadBound) {
        frame.addEventListener("load", () => {
          flushFrameRender(container, frame);
        });
        frame._levitaLoadBound = true;
      }
      if (frame.dataset.frameSrc !== nextSrc) {
        frame.dataset.frameSrc = nextSrc;
        frame.src = nextSrc;
      }
      ensureContainerResizeObserver(container, frame);
      return frame;
    }

    if (typeof container.innerHTML === "string") {
      container.innerHTML = "";
    }
    frame = document.createElement("iframe");
    frame.className = "levita-projection-frame";
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("aria-hidden", "true");
    frame.title = "Levita Projection Surface";
    frame.style.cssText =
      "width:100%;height:100%;border:0;display:block;background:#000000;pointer-events:none;";
    frame.dataset.frameRole = role;
    frame.dataset.frameTarget = target;
    frame.dataset.frameSrc = nextSrc;
    frame._levitaOnReady = () => flushFrameRender(container, frame);
    frame.src = nextSrc;

    frame.addEventListener("load", () => {
      flushFrameRender(container, frame);
    });
    frame._levitaLoadBound = true;

    container._levitaProjectionFrame = frame;
    container.appendChild(frame);
    ensureContainerResizeObserver(container, frame);
    return frame;
  };

  const clear = (container) => {
    if (!container || typeof container !== "object") return;
    container._levitaLatestRender = null;
    container._levitaRenderedWithSize = false;
    container._levitaLastViewport = null;
    container._levitaNeedsResizeSync = false;
    container._levitaOnFrameRender = null;
    cancelScheduledResize(container);
    if (container._levitaResizeObserver) {
      try {
        container._levitaResizeObserver.disconnect();
      } catch {
        // ignora
      }
      container._levitaResizeObserver = null;
    }
    if (container._levitaStageResizeObserver) {
      try {
        container._levitaStageResizeObserver.disconnect();
      } catch {
        // ignora
      }
      container._levitaStageResizeObserver = null;
    }
    if (container._levitaScaleRaf) {
      if (typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(container._levitaScaleRaf);
      }
      container._levitaScaleRaf = 0;
    }
    if (container._levitaGhostTimeout) {
      clearTimeout(container._levitaGhostTimeout);
      container._levitaGhostTimeout = null;
    }
    if (container._levitaTimerInterval) {
      clearInterval(container._levitaTimerInterval);
      container._levitaTimerInterval = null;
    }
    if (container._levitaAnimationController) {
      container._levitaAnimationController.cancel();
      container._levitaAnimationController = null;
    }
    const frame = getProjectionFrame(container);
    if (frame) {
      frame._levitaOnReady = null;
      if (frame.contentWindow && typeof frame.contentWindow.clearProjection === "function") {
        frame.contentWindow.clearProjection();
      }
      return;
    }
    window.LevitaAccessibilityEngine?.removeOverlay(container);
    if (container._levitaPlusState) {
      const plusState = container._levitaPlusState;
      if (plusState.stepTimer) {
        clearTimeout(plusState.stepTimer);
        plusState.stepTimer = null;
      }
      if (plusState.mediaCache instanceof Map) {
        plusState.mediaCache.forEach((record) => {
          const node = record?.node;
          if (node?.tagName === "VIDEO") {
            try {
              node.pause();
              node.removeAttribute("src");
              node.load();
            } catch (err) {
              // ignore cleanup race
            }
          }
          if (node?.parentNode) node.parentNode.removeChild(node);
        });
        plusState.mediaCache.clear();
      }
      plusState.activeMediaKey = "";
      plusState.currentMediaSrc = "";
      plusState.activeMediaStartedAtMs = 0;
      plusState.lastMediaSyncKey = "";
      plusState.lastStepKey = "";
      plusState.lastSlideKey = "";
      plusState.lastSyncStartMs = 0;
      plusState.hasThemedTitle = false;
      plusState.titleRenderKey = "";
      plusState.lastPhrase = "";
      plusState.root = null;
      plusState.layers = [];
    }
    container.innerHTML = "";
    container._levitaStageViewport = null;
  };

  const getStageViewport = (container) => {
    const target =
      container && typeof container === "object"
        ? container
        : document.getElementById("projection-root");
    if (!target) return null;
    const frame = getProjectionFrame(target);
    if (frame && frame.contentWindow && typeof frame.contentWindow.getStageViewport === "function") {
      const vp = frame.contentWindow.getStageViewport();
      if (vp) return vp;
    }
    return (
      target._levitaStageViewport ||
      (typeof target.querySelector === "function"
        ? target.querySelector(":scope > .louvor-stage__viewport") ||
          target.querySelector(".louvor-stage__viewport")
        : null) ||
      null
    );
  };

  const getStageScale = (container) => {
    const target =
      container && typeof container === "object"
        ? container
        : document.getElementById("projection-root");
    if (!target) return 1;
    const frame = getProjectionFrame(target);
    if (frame && frame.contentWindow && typeof frame.contentWindow.getStageScale === "function") {
      const frameScale = Number(frame.contentWindow.getStageScale());
      if (Number.isFinite(frameScale) && frameScale > 0) return frameScale;
    }
    const viewport = getStageViewport(target);
    const raw =
      viewport?.dataset?.stageScale ??
      target.dataset?.stageScale ??
      target.style?.getPropertyValue?.("--stage-scale");
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const cw = toNumber(target.clientWidth, 0);
    const ch = toNumber(target.clientHeight, 0);
    if (cw > 0 && ch > 0) {
      return Math.max(0.01, Math.min(cw / 1280, ch / 720));
    }
    return 1;
  };

  const replayAnimations = (container, options = {}) => {
    const frame = getProjectionFrame(container);
    if (frame && frame.contentWindow && typeof frame.contentWindow.replayAnimations === "function") {
      return frame.contentWindow.replayAnimations(options);
    }
    const renderer = getRenderer();
    if (!renderer || typeof renderer.replayAnimations !== "function") return null;
    return renderer.replayAnimations(container, options);
  };

  const stepNextAnimation = (container) => {
    const frame = getProjectionFrame(container);
    if (frame && frame.contentWindow && typeof frame.contentWindow.stepNextAnimation === "function") {
      return frame.contentWindow.stepNextAnimation();
    }
    const renderer = getRenderer();
    if (!renderer || typeof renderer.stepNextAnimation !== "function") {
      return { advanced: false, currentClickGroup: 0, maxClickGroup: 0 };
    }
    return renderer.stepNextAnimation(container);
  };

  const normalizeRenderRequest = (arg1, arg2) => {
    if (arg1 && typeof arg1 === "object" && "container" in arg1) {
      return arg1;
    }
    if (arg2 && typeof arg2 === "object" && "container" in arg2) {
      return { ...arg2, payload: arg1 };
    }
    return arg1 || {};
  };

  const render = (arg1 = {}, arg2 = undefined) => {
    const request = normalizeRenderRequest(arg1, arg2);
    const {
      container,
      payload,
      preview = true,
      staticPreview = false,
      disableAccessibilityOverlay = true,
      target = "",
      role = "",
      viewport = null,
      skipGlobalThemeLink = false,
      previewCard = false,
      lightweightPreview = false
    } = request;

    if (!container || typeof container !== "object") return null;

    const nextPayload = clonePayload(payload);
    if (!nextPayload || typeof nextPayload !== "object") {
      clear(container);
      return null;
    }

    const resolvedViewport =
      viewport && typeof viewport === "object" ? viewport : buildViewport(container);
    const nextReader =
      nextPayload.reader && typeof nextPayload.reader === "object"
        ? { ...nextPayload.reader }
        : {};
    if (!nextReader.target && target) {
      nextReader.target = target;
    }
    if (!nextReader.viewport) {
      nextReader.viewport = resolvedViewport;
    }
    nextPayload.reader = nextReader;

    const resolvedTarget = String(target || nextReader.target || "");
    const renderOptions = {
      preview,
      staticPreview: Boolean(staticPreview || nextPayload.staticPreview),
      disableAccessibilityOverlay: Boolean(disableAccessibilityOverlay),
      target: resolvedTarget,
      skipGlobalThemeLink: Boolean(skipGlobalThemeLink || nextPayload.skipGlobalThemeLink),
      previewCard: Boolean(previewCard || nextPayload.previewCard),
      lightweightPreview: Boolean(lightweightPreview || nextPayload.lightweightPreview)
    };

    if (container.dataset) {
      container.dataset.monitorTarget = resolvedTarget;
      container.dataset.monitorPreview = preview ? "1" : "0";
    }

    if (isDirectProjectionContext(container) || isStaticPreviewCard(renderOptions, role, resolvedTarget)) {
      const renderer = getRenderer();
      if (!renderer || typeof renderer.renderProjection !== "function") return null;
      const staleFrame = getProjectionFrame(container);
      if (staleFrame) {
        staleFrame._levitaOnReady = null;
        staleFrame.remove();
        container._levitaProjectionFrame = null;
        container._levitaLatestRender = null;
        cancelScheduledResize(container);
        if (container._levitaResizeObserver) {
          try {
            container._levitaResizeObserver.disconnect();
          } catch {
            // ignora
          }
          container._levitaResizeObserver = null;
        }
      }
      return renderer.renderProjection(nextPayload, {
        container,
        ...renderOptions
      });
    }

    const resolvedRole =
      role ||
      (resolvedTarget.includes("editor-canvas")
        ? "editor"
        : previewCard
          ? "thumb"
          : "preview");
    const frame = ensureProjectionFrame(container, {
      role: resolvedRole,
      target: resolvedTarget,
      staticPreview: renderOptions.staticPreview,
      disableAccessibilityOverlay: renderOptions.disableAccessibilityOverlay
    });
    container._levitaLatestRender = {
      payload: nextPayload,
      options: renderOptions
    };
    return flushFrameRender(container, frame);
  };

  window.LevitaProjectionMonitor = {
    buildViewport,
    clear,
    render,
    getStageViewport,
    getStageScale,
    replayAnimations,
    stepNextAnimation
  };
})();
