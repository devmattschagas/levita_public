(() => {
  const MAX_PRESENTATION_CACHE = 16;
  const EAGER_COVER_COUNT = 12;
  const MAX_CONCURRENT_COVERS = 6;
  const COVER_ROOT_MARGIN = "600px 0px";

  const state = {
    library: [],
    filtered: [],
    filter: "",
    activeFile: "",
    activePresentation: null,
    activeSlideIndex: 0,
    animationIndex: 0,
    animationFinished: false,
    animationByClick: false,
    playbackRevision: 0,
    projectionFrozen: false,
    inReader: false,
    presentationCache: new Map(),
    renderToken: 0,
    libraryRequest: 0,
    creating: false
  };

  let rootRef = null;
  let cleanupTasks = [];
  let pywebviewHandler = null;
  let freezeUnsubscribe = null;
  let freezeHandler = null;
  let appRef = null;
  let libraryHtml = "";
  let coverObserver = null;
  let searchDebounceTimer = null;
  let zoomCancelFn = null;
  let lastSlideListKey = "";
  let lastActiveSlideEl = null;
  const projection = window.LevitaProjectionSession;
  const ownsProjection = () => projection.owns("personalizado");
  const presentationInFlight = new Map();
  let coverQueue = [];
  let activeCoverLoads = 0;

  const disconnectCoverObserver = () => {
    if (coverObserver) {
      coverObserver.disconnect();
      coverObserver = null;
    }
    coverQueue = [];
  };

  const clearMonitorsIn = (container) => {
    const monitor = getMonitor();
    if (!container || !monitor || typeof monitor.clear !== "function") return;
    const single = container.id === "custom-slide-preview" ? container : container.querySelector("#custom-slide-preview");
    if (single) monitor.clear(single);
    container.querySelectorAll(".personalizado-card__preview").forEach((el) => monitor.clear(el));
  };

  const cachePresentation = (file, data) => {
    if (!file) return;
    if (state.presentationCache.has(file)) state.presentationCache.delete(file);
    state.presentationCache.set(file, data);
    while (state.presentationCache.size > MAX_PRESENTATION_CACHE) {
      const oldestKey = state.presentationCache.keys().next().value;
      if (!oldestKey) break;
      if (oldestKey === state.activeFile && state.presentationCache.size > 1) {
        const activeVal = state.presentationCache.get(oldestKey);
        state.presentationCache.delete(oldestKey);
        state.presentationCache.set(oldestKey, activeVal);
        const nextOldest = state.presentationCache.keys().next().value;
        if (!nextOldest || nextOldest === state.activeFile) break;
        state.presentationCache.delete(nextOldest);
        continue;
      }
      state.presentationCache.delete(oldestKey);
    }
  };

  const addListener = (target, event, handler, options) => {
    if (!target) return;
    target.addEventListener(event, handler, options);
    cleanupTasks.push(() => target.removeEventListener(event, handler, options));
  };

  const getElement = (selector, scope) => {
    const root = scope || rootRef;
    return root ? root.querySelector(selector) : null;
  };

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const normalizeText = (value) => {
    if (window.LevitaShared && typeof window.LevitaShared.normalizeText === "function") {
      return window.LevitaShared.normalizeText(value);
    }
    return String(value || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/ё/g, "е");
  };

  const tr = (key, fallback) =>
    (window.LevitaI18n && typeof window.LevitaI18n.t === "function" && window.LevitaI18n.t(key, fallback)) ||
    fallback;

  const showCustomToast = (message, type = "info") => {
    if (!message || !document.body) return;
    document.querySelectorAll(".levita-toast").forEach((el) => el.remove());
    const toast = document.createElement("div");
    toast.setAttribute("role", "status");
    toast.className = `levita-toast${
      type === "error"
        ? " levita-toast--error"
        : type === "warning"
          ? " levita-toast--warning"
          : ""
    }`;
    toast.textContent = String(message);
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("levita-toast--visible"));
    window.setTimeout(() => {
      toast.classList.remove("levita-toast--visible");
      window.setTimeout(() => toast.remove(), 320);
    }, 3200);
  };

  const resolveCustomScope = (scope) => {
    if (scope) return scope;
    const view = getElement("#view-custom");
    if (view && view.querySelector("[data-action='toggle-custom-project']")) {
      return view;
    }
    return null;
  };

  const readStoredBoolean = (key) => {
    try {
      const value = localStorage.getItem(key);
      return value === "1" || value === "true";
    } catch (error) {
      return false;
    }
  };


  const setStoredValue = (key, value) => {
    try {
      localStorage.setItem(key, String(value || ""));
    } catch (error) {
      // ignore
    }
  };

  const getApi = () => (window.pywebview ? window.pywebview.api : null);
  const getRenderer = () => window.LevitaProjectionRenderer;
  const getMonitor = () => window.LevitaProjectionMonitor;

  const getThemeHref = () => {
    const link = document.getElementById("template-theme-link");
    return link ? link.getAttribute("href") || "" : "";
  };

  const resolveThemeHref = (themeId) => {
    const templates =
      appRef && typeof appRef.getTemplates === "function" ? appRef.getTemplates() : [];
    const normalized = String(themeId || "").toLowerCase();
    if (normalized && Array.isArray(templates)) {
      const match = templates.find(
        (template) => String(template?.id || "").toLowerCase() === normalized
      );
      if (match?.cssHref) return match.cssHref;
    }
    return getThemeHref();
  };

  const getSlidePreviewText = (slide) => {
    const raw = String(slide?.plainText || "").replace(/\s+/g, " ").trim();
    if (!raw) return "Sem texto";
    if (raw.length <= 56) return raw;
    return `${raw.slice(0, 53)}...`;
  };

  const renderProjectionStatus = (active) => {
    const badge = rootRef?.querySelector("#view-custom #custom-live-badge");
    if (badge) badge.style.opacity = active ? "1" : "0";
  };

  const updateFreezeButton = (frozen, scope = null) => {
    const target = resolveCustomScope(scope);
    const button = target ? target.querySelector("[data-action='toggle-freeze']") : null;
    if (button) {
      button.classList.toggle("freeze-active", Boolean(frozen));
    }
  };

  const setProjectionFrozen = (frozen) => {
    const wasFrozen = Boolean(state.projectionFrozen);
    const nextFrozen = Boolean(frozen);
    state.projectionFrozen = nextFrozen;
    updateFreezeButton(state.projectionFrozen);
    if (wasFrozen && !nextFrozen) {
      if (ownsProjection()) {
        sendProjectionUpdate();
      }
    }
  };

  const emitProjectionFrozen = (frozen) => {
    if (appRef && typeof appRef.setProjectionFrozen === "function") {
      appRef.setProjectionFrozen(frozen);
      return;
    }
    try {
      localStorage.setItem("levitaProjectionFrozen", frozen ? "1" : "0");
    } catch (error) {
      // ignore
    }
    setProjectionFrozen(frozen);
    window.dispatchEvent(
      new CustomEvent("levitaProjectionFreezeChanged", { detail: { frozen } })
    );
  };

  const resetSlidePlayback = () => {
    state.animationIndex = 0;
    state.animationFinished = false;
    state.playbackRevision += 1;
  };

  const buildSlidePayload = () => {
    const presentation = state.activePresentation;
    const slide = presentation?.slides?.[state.activeSlideIndex];
    if (!slide) return null;
    return {
      mode: "slide",
      template: "slide",
      slideIndex: state.activeSlideIndex,
      slide,
      slideSize: presentation.slideSize || { cx: 1280, cy: 720 },
      assetBase: presentation.assetBase || "",
      themeHref: resolveThemeHref(presentation.themeId),
      animationSessionId: `personalizado:${state.activeFile}:${state.playbackRevision}`,
      forceClickAnimations: state.animationByClick,
      animationIndex: state.animationIndex,
      animationFinished: state.animationFinished
    };
  };

  const sendProjectionUpdate = () => {
    if (!ownsProjection() || state.projectionFrozen) return;
    const payload = buildSlidePayload();
    if (payload) getApi()?.update_projection?.(payload);
  };

  /**
   * Renderiza a prévia do slide ativo através do ProjectionMonitor unificado (projection.html).
   */
  const renderSlidePreview = (options = {}) => {
    const syncProjection = options?.syncProjection !== false;
    const container = getElement("#custom-slide-preview");
    if (!container) return;
    const payload = buildSlidePayload();
    if (!payload) {
      const monitor = getMonitor();
      if (monitor && typeof monitor.clear === "function") monitor.clear(container);
      else container.innerHTML = "";
      return;
    }
    const monitor = getMonitor();
    if (monitor && typeof monitor.render === "function") {
      monitor.render({
        container,
        payload,
        preview: true,
        skipGlobalThemeLink: true,
        disableAccessibilityOverlay: false,
        target: "personalizado-preview"
      });
    } else {
      const renderer = getRenderer();
      if (renderer && typeof renderer.renderProjection === "function") {
        renderer.renderProjection(payload, {
          container,
          preview: true,
          skipGlobalThemeLink: true
        });
      } else {
        container.innerHTML = "";
        return;
      }
    }
    if (syncProjection) {
      sendProjectionUpdate();
    }
  };

  const renderSlideList = () => {
    const list = getElement("#custom-slide-list");
    const count = getElement("#custom-count");
    const title = getElement("#custom-title");
    if (!list) return;

    const presentation = state.activePresentation;
    if (!presentation) {
      lastSlideListKey = "";
      lastActiveSlideEl = null;
      list.innerHTML =
        "<div class=\"p-4 text-xs font-bold text-slate-400 uppercase tracking-widest\">Sem slides</div>";
      if (count) count.textContent = "0 slides";
      if (title) title.textContent = "Apresentação";
      return;
    }

    const slides = Array.isArray(presentation.slides) ? presentation.slides : [];
    const slideCount = slides.length;
    if (count) count.textContent = `${slideCount} slides`;
    if (title) title.textContent = presentation.title || "Apresentação";

    if (!slideCount) {
      lastSlideListKey = "";
      lastActiveSlideEl = null;
      list.innerHTML =
        "<div class=\"p-4 text-xs font-bold text-slate-400 uppercase tracking-widest\">Sem slides</div>";
      return;
    }

    const listKey = `${state.activeFile}::${slideCount}::${getSlidePreviewText(slides[0])}`;
    if (
      lastSlideListKey === listKey &&
      list.dataset.slideListKey === listKey &&
      list.children.length === slideCount
    ) {
      // O(1) active highlight toggle without rebuilding slide list DOM.
      const nextEl = list.children[state.activeSlideIndex] || null;
      if (lastActiveSlideEl && lastActiveSlideEl !== nextEl) {
        lastActiveSlideEl.classList.remove("verse-item-active");
      }
      if (nextEl) {
        nextEl.classList.add("verse-item-active");
        nextEl.scrollIntoView?.({ behavior: "auto", block: "nearest" });
      }
      lastActiveSlideEl = nextEl;
      return;
    }

    lastSlideListKey = listKey;
    list.dataset.slideListKey = listKey;
    lastActiveSlideEl = null;
    list.textContent = "";
    const frag = document.createDocumentFragment();
    for (let index = 0; index < slideCount; index += 1) {
      const slide = slides[index];
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = "select-slide";
      button.dataset.slideIndex = String(index);
      const isActive = index === state.activeSlideIndex;
      button.className = `verse-item${isActive ? " verse-item-active" : ""}`;
      const label = document.createElement("span");
      label.className = "text-xs font-black uppercase tracking-widest block mb-1 opacity-75";
      label.textContent = `Slide ${index + 1}`;
      const preview = document.createElement("span");
      preview.className = "text-sm font-semibold";
      preview.textContent = getSlidePreviewText(slide);
      button.appendChild(label);
      button.appendChild(preview);
      frag.appendChild(button);
      if (isActive) lastActiveSlideEl = button;
    }
    list.appendChild(frag);
  };

  const renderReader = (options = {}) => {
    setCustomViewMode("reader");
    renderSlideList();
    const toggle = getElement("[data-action='toggle-custom-animation']");
    if (toggle) {
      toggle.setAttribute("aria-pressed", String(state.animationByClick));
      toggle.classList.toggle("bg-brand-crimson", state.animationByClick);
      toggle.classList.toggle("text-white", state.animationByClick);
      toggle.classList.toggle("border-brand-crimson", state.animationByClick);
      toggle.classList.toggle("bg-white", !state.animationByClick);
      toggle.classList.toggle("text-slate-600", !state.animationByClick);
    }
    renderSlidePreview(options);
  };

  const loadPresentation = async (file) => {
    if (!file) return null;
    if (state.presentationCache.has(file)) {
      const cached = state.presentationCache.get(file);
      state.presentationCache.delete(file);
      state.presentationCache.set(file, cached);
      return cached;
    }
    if (presentationInFlight.has(file)) {
      return presentationInFlight.get(file);
    }
    const api = getApi();
    if (!api || !api.load_custom_presentation) return null;
    const requestPromise = (async () => {
      try {
        const payload = await api.load_custom_presentation(file);
        const data = payload && typeof payload === "object" ? payload : {};
        if (!data.title) {
          const libraryItem = state.library.find((item) => item.file === file);
          data.title = libraryItem?.title || "Apresentação";
        }
        data.assetBase = data.assetBase || "";
        cachePresentation(file, data);
        return data;
      } catch (error) {
        return null;
      } finally {
        if (presentationInFlight.get(file) === requestPromise) {
          presentationInFlight.delete(file);
        }
      }
    })();
    presentationInFlight.set(file, requestPromise);
    return requestPromise;
  };

  const applyCoverPayload = (item, preview, data) => {
    if (!preview || !preview.isConnected) return;
    if (!data || !Array.isArray(data.slides) || !data.slides.length) {
      preview.innerHTML =
        "<span class=\"text-xs font-bold uppercase tracking-widest text-slate-400\">Sem slides</span>";
      return;
    }
    const payload = {
      mode: "slide",
      template: "slide",
      slide: data.slides[0],
      slideSize: data.slideSize || { cx: 1280, cy: 720 },
      assetBase: data.assetBase || ""
    };
    const monitor = getMonitor();
    if (monitor && typeof monitor.render === "function") {
      monitor.render({
        container: preview,
        payload,
        preview: true,
        staticPreview: true,
        previewCard: true,
        skipGlobalThemeLink: true,
        disableAccessibilityOverlay: true,
        target: `personalizado-card:${item.file}`
      });
      return;
    }
    const renderer = getRenderer();
    if (renderer && typeof renderer.renderProjection === "function") {
      renderer.renderProjection(payload, {
        container: preview,
        preview: true,
        previewCard: true,
        skipGlobalThemeLink: true
      });
    }
  };

  const drainCoverQueue = () => {
    while (activeCoverLoads < MAX_CONCURRENT_COVERS && coverQueue.length > 0) {
      const task = coverQueue.shift();
      if (!task || task.token !== state.renderToken || !task.preview?.isConnected) continue;
      activeCoverLoads += 1;
      loadPresentation(task.item.file)
        .then((data) => {
          if (task.token !== state.renderToken) return;
          applyCoverPayload(task.item, task.preview, data);
        })
        .finally(() => {
          activeCoverLoads = Math.max(0, activeCoverLoads - 1);
          if (coverQueue.length > 0) drainCoverQueue();
        });
    }
  };

  const renderCover = (item, preview, token) => {
    if (!item || !preview || !preview.isConnected || token !== state.renderToken) return;
    if (state.presentationCache.has(item.file)) {
      const cached = state.presentationCache.get(item.file);
      state.presentationCache.delete(item.file);
      state.presentationCache.set(item.file, cached);
      applyCoverPayload(item, preview, cached);
      return;
    }
    coverQueue.push({ item, preview, token });
    drainCoverQueue();
  };

  const renderLibrary = () => {
    const editorButton = getElement("[data-action='open-editor']");
    if (editorButton) editorButton.disabled = !state.library.length;
    const grid = getElement("#custom-grid");
    if (!grid) return;
    disconnectCoverObserver();
    clearMonitorsIn(grid);
    const filter = normalizeText(state.filter);
    state.filtered = state.library.filter((item) => {
      if (!filter) return true;
      return normalizeText(item.title).includes(filter);
    });

    if (!state.filtered.length) {
      grid.innerHTML =
        "<div class=\"col-span-full text-sm font-semibold text-slate-500\">Nenhuma apresentação encontrada.</div>";
      return;
    }

    grid.textContent = "";
    state.renderToken += 1;
    const token = state.renderToken;
    const itemByFile = new Map();
    const frag = document.createDocumentFragment();
    const previewsToObserve = [];

    for (let i = 0; i < state.filtered.length; i += 1) {
      const item = state.filtered[i];
      itemByFile.set(item.file, item);
      const frame = document.createElement("article");
      frame.className = "personalizado-card-frame";
      const card = document.createElement("button");
      card.type = "button";
      card.dataset.action = "open-custom";
      card.dataset.file = item.file;
      card.className =
        "personalizado-card rounded-2xl overflow-hidden flex flex-col bg-white text-left relative transition-all";

      if (item.file === state.activeFile) {
        card.classList.add("personalizado-card--active");
      }

      const previewWrap = document.createElement("div");
      previewWrap.className = "bg-slate-900 overflow-hidden";

      const preview = document.createElement("div");
      preview.className = "personalizado-card__preview w-full bg-black flex items-center justify-center";
      preview.dataset.coverFile = item.file;
      previewWrap.appendChild(preview);
      card.appendChild(previewWrap);

      const meta = document.createElement("div");
      meta.className = "personalizado-card__meta px-3 pb-3 pt-2 border-t border-slate-200 flex flex-col gap-1";
      meta.innerHTML = `
        <span class="text-sm font-black uppercase tracking-widest text-slate-600">${escapeHtml(
          item.title
        )}</span>
        <span class="text-xs font-bold uppercase tracking-widest text-slate-400">${item.slideCount} ${item.slideCount === 1 ? "slide" : "slides"}</span>
      `;
      card.appendChild(meta);

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.dataset.action = "delete-presentation";
      deleteBtn.dataset.file = item.file;
      deleteBtn.dataset.title = item.title;
      deleteBtn.setAttribute("aria-label", `Excluir ${item.title}`);
      deleteBtn.className = "personalizado-card__delete";
      deleteBtn.innerHTML = '<i class="ph-bold ph-trash" aria-hidden="true"></i>';
      frame.append(card, deleteBtn);
      frag.appendChild(frame);
      previewsToObserve.push(preview);
    }
    grid.appendChild(frag);

    // Renderiza os primeiros cartões na hora e observa os demais com margem generosa
    // para evitar atraso ao voltar para a aba Personalizado.
    const viewRoot = getElement("#view-custom");
    const eagerCount = Math.min(EAGER_COVER_COUNT, previewsToObserve.length);
    for (let i = 0; i < eagerCount; i += 1) {
      const previewEl = previewsToObserve[i];
      const item = itemByFile.get(previewEl.dataset.coverFile);
      if (item) renderCover(item, previewEl, token);
    }
    if (typeof window.IntersectionObserver === "function" && previewsToObserve.length > eagerCount) {
      coverObserver = new window.IntersectionObserver(
        (entries) => {
          if (token !== state.renderToken) return;
          for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i];
            if (!entry.isIntersecting) continue;
            const previewEl = entry.target;
            coverObserver?.unobserve(previewEl);
            const item = itemByFile.get(previewEl.dataset.coverFile);
            if (item) renderCover(item, previewEl, token);
          }
        },
        { root: viewRoot || null, rootMargin: COVER_ROOT_MARGIN }
      );
      for (let i = eagerCount; i < previewsToObserve.length; i += 1) {
        coverObserver.observe(previewsToObserve[i]);
      }
    } else {
      for (let i = eagerCount; i < previewsToObserve.length; i += 1) {
        const previewEl = previewsToObserve[i];
        const item = itemByFile.get(previewEl.dataset.coverFile);
        if (item) renderCover(item, previewEl, token);
      }
    }
  };

  const setCustomViewMode = (mode) => {
    const view = getElement("#view-custom");
    if (!view) return;
    if (mode === "reader") {
      view.style.padding = "0";
      view.style.overflow = "hidden";
    } else {
      view.style.padding = "";
      view.style.overflowY = "auto";
      view.style.overflowX = "hidden";
    }
    view.scrollTop = 0;
  };

  const showReaderView = (options = {}) => {
    const view = getElement("#view-custom");
    const template = getElement("#content-reader");
    if (!view || !template) return;
    disconnectCoverObserver();
    clearMonitorsIn(view);
    lastSlideListKey = "";
    lastActiveSlideEl = null;
    setCustomViewMode("reader");
    view.innerHTML = template.innerHTML;
    window.LevitaTouch.attach(view.querySelector(".levita-stage-host"), moveSlide, "Slides");
    if (window.LevitaI18n && typeof window.LevitaI18n.apply === "function") {
      window.LevitaI18n.apply(view);
    }
    state.inReader = true;
    renderReader(options);
    projection.refresh();
    updateFreezeButton(state.projectionFrozen, view);
  };

  const showLibraryView = () => {
    const view = getElement("#view-custom");
    if (!view) return;
    zoomCancelFn?.();
    clearMonitorsIn(view);
    state.inReader = false;
    state.activeSlideIndex = 0;
    state.activePresentation = null;
    lastSlideListKey = "";
    lastActiveSlideEl = null;
    if (libraryHtml) {
      view.innerHTML = libraryHtml;
      if (window.LevitaI18n && typeof window.LevitaI18n.apply === "function") {
        window.LevitaI18n.apply(view);
      }
    }
    setCustomViewMode("library");
    projection.refresh();
    renderLibrary();
  };

  /**
   * Animação FLIP leve (~60fps mesmo sem GPU dedicada):
   * Renderiza a tela destino uma única vez e anima apenas `transform` e `opacity`.
   */
  const triggerWindowZoom = (cardElement) => {
    if (!cardElement || !rootRef) {
      showReaderView();
      return;
    }
    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      showReaderView();
      return;
    }

    const fromRect = cardElement.getBoundingClientRect();
    showReaderView({ syncProjection: false });
    const view = getElement("#view-custom");
    const targetPanel = view?.firstElementChild || view;
    if (!targetPanel || !fromRect.width || !fromRect.height) {
      sendProjectionUpdate();
      return;
    }

    const toRect = targetPanel.getBoundingClientRect();
    if (!toRect.width || !toRect.height) {
      sendProjectionUpdate();
      return;
    }

    const sx = Math.max(0.22, Math.min(1, fromRect.width / toRect.width));
    const sy = Math.max(0.22, Math.min(1, fromRect.height / toRect.height));
    const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
    const dy = fromRect.top + fromRect.height / 2 - (toRect.top + toRect.height / 2);

    targetPanel.style.transition = "none";
    targetPanel.style.transformOrigin = "center center";
    targetPanel.style.willChange = "transform, opacity";
    targetPanel.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    targetPanel.style.opacity = "0.72";

    let cleaned = false;
    let rafA = 0;
    let rafB = 0;
    let fallbackTimer = 0;
    const finishZoom = (sendUpdate = true) => {
      if (cleaned) return;
      cleaned = true;
      if (rafA) cancelAnimationFrame(rafA);
      if (rafB) cancelAnimationFrame(rafB);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      zoomCancelFn = null;
      targetPanel.removeEventListener("transitionend", onEnd);
      targetPanel.style.transition = "";
      targetPanel.style.transform = "";
      targetPanel.style.transformOrigin = "";
      targetPanel.style.willChange = "";
      targetPanel.style.opacity = "";
      if (sendUpdate) sendProjectionUpdate();
    };
    const onEnd = () => finishZoom(true);
    zoomCancelFn = () => finishZoom(false);

    rafA = requestAnimationFrame(() => {
      rafA = 0;
      rafB = requestAnimationFrame(() => {
        rafB = 0;
        if (cleaned) return;
        targetPanel.addEventListener("transitionend", onEnd, { once: true });
        targetPanel.style.transition =
          "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out";
        targetPanel.style.transform = "translate3d(0, 0, 0) scale(1, 1)";
        targetPanel.style.opacity = "1";
        fallbackTimer = window.setTimeout(() => finishZoom(true), 290);
      });
    });
  };

  const loadLibrary = async () => {
    const request = ++state.libraryRequest;
    state.presentationCache.clear();
    presentationInFlight.clear();
    const api = getApi();
    if (api && api.list_custom_presentations) {
      try {
        const items = await api.list_custom_presentations();
        if (request !== state.libraryRequest) return;
        state.library = (items || []).map((item) => ({
          file: item.file,
          title: item.title || "Apresentação",
          slideCount: item.slideCount || 0
        }));
        if (!state.activeFile && state.library.length) {
          state.activeFile = state.library[0].file;
        }
        renderLibrary();
        return;
      } catch (error) {
        // ignore
      }
    }
    if (request === state.libraryRequest) {
      state.library = [];
      renderLibrary();
    }
  };

  const showCreationStatus = (message) => {
    const status = getElement("#custom-creation-status");
    if (status) status.textContent = message;
  };

  const handleNewPresentation = async (button) => {
    if (state.creating) return;
    const api = getApi();
    if (!api?.create_custom_presentation || !api?.open_personalizado_editor) {
      showCreationStatus("O editor ainda está carregando. Tente novamente em instantes.");
      return;
    }
    state.creating = true;
    button.disabled = true;
    showCreationStatus("Criando apresentação…");
    let createdFile = "";
    try {
      const result = await api.create_custom_presentation();
      if (result?.status !== "ok" || !result.file) throw new Error("create_custom_presentation");
      createdFile = result.file;
      const opened = await api.open_personalizado_editor(createdFile);
      if (opened?.status !== "ok") throw new Error("open_personalizado_editor");
      showCreationStatus("");
    } catch {
      showCreationStatus(createdFile
        ? "Apresentação criada. Clique em Abrir editor para continuar."
        : "Não foi possível criar a apresentação. Tente novamente.");
    } finally {
      if (createdFile) {
        state.activeFile = createdFile;
        await loadLibrary();
      }
      state.creating = false;
      button.disabled = false;
    }
  };

  const handleImportPresentation = async (button) => {
    if (state.creating) return;
    const api = getApi();
    const failure = tr("personalizado.importError", "Não foi possível importar o PowerPoint.");
    if (!api?.import_custom_presentation) {
      showCreationStatus(failure);
      return;
    }
    state.creating = true;
    button.disabled = true;
    showCreationStatus(tr("personalizado.importing", "Importando PowerPoint…"));
    try {
      const result = await api.import_custom_presentation();
      if (result?.status === "cancelled") {
        showCreationStatus("");
        return;
      }
      if (result?.status !== "ok" || !result.file) {
        showCreationStatus(result?.message || failure);
        return;
      }
      state.activeFile = result.file;
      state.activeSlideIndex = 0;
      state.filter = "";
      const search = getElement("#custom-search");
      if (search) search.value = "";
      await loadLibrary();
      showCreationStatus(tr("personalizado.imported", "PowerPoint importado. Use Abrir editor para editar os slides."));
    } catch {
      showCreationStatus(failure);
    } finally {
      state.creating = false;
      button.disabled = false;
    }
  };

  const handleOpenEditor = async () => {
    const api = getApi();
    if (!api || !api.open_personalizado_editor) return;
    const file = state.library.find((item) => item.file === state.activeFile)?.file || state.library[0]?.file;
    if (!file) return;
    try {
      const opened = await api.open_personalizado_editor(file);
      if (opened?.status !== "ok") throw new Error("open_personalizado_editor");
      showCreationStatus("");
    } catch {
      showCreationStatus("Não foi possível abrir o editor. Tente novamente.");
    }
  };

  const moveSlide = (direction) => {
    const slides = Array.isArray(state.activePresentation?.slides)
      ? state.activePresentation.slides
      : [];
    if (!slides.length) return;
    const preview = getElement("#custom-slide-preview");
    if (direction > 0 && preview) {
      const playback = getMonitor() || getRenderer();
      const step = playback?.stepNextAnimation?.(preview);
      if (step?.advanced) {
        state.animationIndex = step.currentClickGroup;
        state.animationFinished = step.finished;
        sendProjectionUpdate();
        return;
      }
    } else if (direction < 0 && state.animationIndex > 0) {
      state.animationIndex -= 1;
      state.animationFinished = false;
      renderSlidePreview();
      return;
    }
    const maxIndex = Math.max(slides.length - 1, 0);
    const nextIndex = Math.min(maxIndex, Math.max(0, state.activeSlideIndex + direction));
    if (nextIndex === state.activeSlideIndex) return;
    state.activeSlideIndex = nextIndex;
    resetSlidePlayback();
    renderReader();
  };

  const handleClick = async (event) => {
    const action = event.target.closest("[data-action]");
    if (!action) {
      if (!state.inReader || event.button !== 0) return;
      const preview = event.target.closest("#custom-slide-preview");
      if (!preview) return;
      if (event.target.closest("input, textarea, select, button, a, [contenteditable='true']")) {
        return;
      }
      const rect = preview.getBoundingClientRect();
      if (!rect.width) return;
      const direction = event.clientX < rect.left + rect.width / 2 ? -1 : 1;
      moveSlide(direction);
      window.LevitaStageNavHint?.show(preview, direction);
      return;
    }
    const type = action.dataset.action;

    if (type === "delete-presentation") {
      event.stopPropagation();
      const file = action.dataset.file;
      if (!file) return;
      const title = action.dataset.title || file;
      const confirmDelete = window.LevitaConfirmModal?.confirm
        ? await window.LevitaConfirmModal.confirm({
            title: tr("personalizado.deleteTitle", "Excluir apresentação"),
            message: `Tem certeza que deseja excluir "${title}"? Esta ação não pode ser desfeita.`,
            confirmLabel: tr("common.delete", "Excluir"),
            cancelLabel: tr("common.cancel", "Cancelar"),
            danger: true
          })
        : false;
      if (!confirmDelete) return;
      const api = getApi();
      if (!api || !api.delete_custom_presentation) {
        showCustomToast("Não foi possível excluir a apresentação.", "error");
        return;
      }
      try {
        const result = await api.delete_custom_presentation(file);
        if (result?.status === "ok") {
          state.library = state.library.filter((item) => item.file !== file);
          if (state.activeFile === file) {
            state.activeFile = state.library[0]?.file || "";
            state.activePresentation = null;
            state.activeSlideIndex = 0;
          }
          if (state.inReader) {
            showLibraryView();
          } else {
            renderLibrary();
          }
        } else {
          showCustomToast(result?.message || "Não foi possível excluir a apresentação.", "error");
        }
      } catch (error) {
        showCustomToast("Não foi possível excluir a apresentação.", "error");
      }
      return;
    }

    if (type === "open-custom") {
      const file = action.dataset.file;
      if (!file) return;
      state.activeFile = file;
      state.activeSlideIndex = 0;
      resetSlidePlayback();
      const data = await loadPresentation(file);
      if (data) {
        state.activePresentation = data;
        triggerWindowZoom(action);
      }
      return;
    }

    if (type === "custom-home") {
      showLibraryView();
      return;
    }

    if (type === "import-pptx") {
      handleImportPresentation(action);
      return;
    }

    if (type === "new-presentation") {
      handleNewPresentation(action);
      return;
    }

    if (type === "open-editor") {
      handleOpenEditor();
      return;
    }

    if (type === "select-slide") {
      const index = Number(action.dataset.slideIndex);
      if (Number.isNaN(index)) return;
      state.activeSlideIndex = index;
      resetSlidePlayback();
      renderReader();
      return;
    }

    if (type === "toggle-custom-animation") {
      state.animationByClick = !state.animationByClick;
      setStoredValue("levitaCustomAnimClickMode", state.animationByClick ? "click" : "auto");
      resetSlidePlayback();
      renderReader();
      return;
    }

    if (type === "toggle-custom-project") {
      projection.toggle();
      return;
    }

    if (type === "toggle-freeze") {
      const nextFrozen = !state.projectionFrozen;
      emitProjectionFrozen(nextFrozen);
    }
  };

  const handleInput = (event) => {
    const target = event.target;
    if (!target) return;
    if (target.id === "custom-search") {
      const value = target.value || "";
      state.filter = value;
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null;
        if (!rootRef) return;
        if (state.inReader) {
          showLibraryView();
        } else {
          renderLibrary();
        }
      }, 80);
    }
  };

  const handleResize = () => {
    if (!state.inReader) return;
    const preview = getElement("#custom-slide-preview");
    if (preview && !getMonitor()) getRenderer()?.updateStageScale?.(preview);
  };

  const isInputFocused = () => {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      Boolean(active.isContentEditable)
    );
  };

  const handleKeydown = (event) => {
    if (!state.inReader) return;
    if (isInputFocused()) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector(".levita-confirm-backdrop, #levita-onboarding, dialog[open]")) return;

    const key = event.key;
    const activeTag = document.activeElement?.tagName;

    if (
      key === "ArrowRight" ||
      key === "ArrowDown" ||
      key === "PageDown" ||
      key === "d" ||
      key === "D" ||
      key === "s" ||
      key === "S" ||
      (key === " " && activeTag !== "BUTTON")
    ) {
      event.preventDefault();
      moveSlide(1);
      const preview = getElement("#custom-slide-preview");
      if (preview) window.LevitaStageNavHint?.show(preview, 1);
      return;
    }

    if (
      key === "ArrowLeft" ||
      key === "ArrowUp" ||
      key === "PageUp" ||
      key === "a" ||
      key === "A" ||
      key === "w" ||
      key === "W"
    ) {
      event.preventDefault();
      moveSlide(-1);
      const preview = getElement("#custom-slide-preview");
      if (preview) window.LevitaStageNavHint?.show(preview, -1);
    }
  };

  const init = ({ root, app }) => {
    rootRef = root;
    appRef = app || window.LevitaApp || null;
    cleanupTasks = [];
    state.inReader = false;
    // Sem o botão "Por clique": as animações seguem sempre o próprio PowerPoint.
    state.animationByClick = false;

    libraryHtml = getElement("#view-custom")?.innerHTML || "";
    setCustomViewMode("library");

    addListener(rootRef, "click", handleClick);
    addListener(rootRef, "input", handleInput);
    addListener(document, "keydown", handleKeydown);
    addListener(window, "resize", handleResize);
    if (typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel("levita-custom-presentations");
      addListener(channel, "message", () => { loadLibrary(); });
      cleanupTasks.push(() => channel.close());
    }

    if (window.pywebview?.api) {
      loadLibrary();
    } else {
      pywebviewHandler = () => {
        loadLibrary();
      };
      window.addEventListener("pywebviewready", pywebviewHandler);
      cleanupTasks.push(() => window.removeEventListener("pywebviewready", pywebviewHandler));
    }

    if (appRef && typeof appRef.onProjectionFreezeChanged === "function") {
      freezeUnsubscribe = appRef.onProjectionFreezeChanged((frozen) => {
        setProjectionFrozen(frozen);
      });
    } else {
      freezeHandler = (event) => {
        setProjectionFrozen(Boolean(event?.detail?.frozen));
      };
      window.addEventListener("levitaProjectionFreezeChanged", freezeHandler);
    }

    const initialFrozen =
      appRef && typeof appRef.getProjectionFrozen === "function"
        ? appRef.getProjectionFrozen()
        : readStoredBoolean("levitaProjectionFrozen");
    setProjectionFrozen(initialFrozen);
    projection.attach({
      id: "personalizado",
      button: () => rootRef?.querySelector("#view-custom [data-action='toggle-custom-project']"),
      render: renderProjectionStatus,
      ready: () => state.inReader && Boolean(buildSlidePayload()),
      theme: getThemeHref,
      toast: showCustomToast,
      send: sendProjectionUpdate
    });
  };

  const cleanup = () => {
    state.inReader = false;
    state.libraryRequest += 1;
    state.renderToken += 1;
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    zoomCancelFn?.();
    disconnectCoverObserver();
    if (rootRef) clearMonitorsIn(rootRef);
    cleanupTasks.forEach((task) => task());
    cleanupTasks = [];
    pywebviewHandler = null;
    lastSlideListKey = "";
    lastActiveSlideEl = null;
    rootRef = null;
    if (freezeUnsubscribe) {
      freezeUnsubscribe();
      freezeUnsubscribe = null;
    }
    if (freezeHandler) {
      window.removeEventListener("levitaProjectionFreezeChanged", freezeHandler);
      freezeHandler = null;
    }
  };

  window.LevitaPages = window.LevitaPages || {};
  window.LevitaPages.personalizado = { init, cleanup };
})();
