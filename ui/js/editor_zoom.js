/**
 * Controle acessível de zoom, navegação (pan) e expansão do palco nos editores.
 * Mantém a nitidez 1:1 (redimensionando o palco real em vez de transform CSS)
 * para que arraste, toque e alças funcionem com precisão em qualquer nível de zoom.
 */
(() => {
  "use strict";

  const wrapper = document.querySelector(".editor-canvas-wrapper");
  const canvas = document.getElementById("editor-canvas");
  if (!wrapper || !canvas || !wrapper.parentElement) return;

  const MIN_ZOOM = 1;
  const MAX_ZOOM = 3;
  const STEP = 0.5;
  let zoom = 1;
  let panMode = false;
  let expanded = false;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let panDrag = null;
  let resizeRaf = 0;

  // Cria a barra de zoom/navegação acessível com botões grandes (44px+).
  const bar = document.createElement("div");
  bar.className = "editor-zoom-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Zoom e navegação do slide");
  bar.innerHTML = `
    <button type="button" class="editor-zoom-btn" data-zoom-action="out" title="Diminuir zoom" aria-label="Diminuir zoom" disabled>
      <i class="ph-bold ph-minus" aria-hidden="true"></i>
    </button>
    <button type="button" class="editor-zoom-btn editor-zoom-btn--level" data-zoom-action="reset" title="Voltar para 100%" aria-label="Ajustar zoom em 100%">
      <span>100%</span>
    </button>
    <button type="button" class="editor-zoom-btn" data-zoom-action="in" title="Aumentar zoom" aria-label="Aumentar zoom">
      <i class="ph-bold ph-plus" aria-hidden="true"></i>
    </button>
    <span class="editor-zoom-bar__sep" aria-hidden="true"></span>
    <button type="button" class="editor-zoom-btn editor-zoom-btn--pan" data-zoom-action="pan" aria-pressed="false" title="Arrastar a tela sem mover elementos" disabled>
      <i class="ph-bold ph-hand" aria-hidden="true"></i>
      <span>Mover tela</span>
    </button>
    <button type="button" class="editor-zoom-btn editor-zoom-btn--expand" data-zoom-action="expand" aria-pressed="false" title="Aproveitar mais espaço da tela para o slide">
      <i class="ph-bold ph-arrows-out-simple" aria-hidden="true"></i>
      <span>Mais espaço</span>
    </button>
  `;
  wrapper.insertAdjacentElement("afterend", bar);

  // Camada de captura usada apenas quando o usuário ativa "Mover tela" (panMode).
  const panOverlay = document.createElement("div");
  panOverlay.className = "editor-pan-overlay hidden";
  panOverlay.setAttribute("aria-hidden", "true");
  wrapper.appendChild(panOverlay);

  const btnOut = bar.querySelector('[data-zoom-action="out"]');
  const btnReset = bar.querySelector('[data-zoom-action="reset"]');
  const btnIn = bar.querySelector('[data-zoom-action="in"]');
  const btnPan = bar.querySelector('[data-zoom-action="pan"]');
  const btnExpand = bar.querySelector('[data-zoom-action="expand"]');

  const clampZoom = (v) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(v * 20) / 20));

  const notifyStageResize = () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      window.dispatchEvent(new Event("resize"));
    });
  };

  function applyLayout(centerRatio = null) {
    const isZoomed = zoom > 1.01;
    wrapper.classList.toggle("is-zoomed", isZoomed);
    wrapper.classList.toggle("is-expanded", expanded);
    if (!isZoomed && panMode) panMode = false;

    const baseW = wrapper.clientWidth;
    const baseH = wrapper.clientHeight;
    if (isZoomed && baseW > 0 && baseH > 0) {
      const targetW = Math.round(baseW * zoom);
      const targetH = Math.round(baseH * zoom);
      canvas.style.width = `${targetW}px`;
      canvas.style.height = `${targetH}px`;
      canvas.style.flex = "none";
      if (centerRatio) {
        wrapper.scrollLeft = Math.max(0, centerRatio.x * targetW - baseW / 2);
        wrapper.scrollTop = Math.max(0, centerRatio.y * targetH - baseH / 2);
      }
    } else {
      canvas.style.width = "";
      canvas.style.height = "";
      canvas.style.flex = "";
      wrapper.scrollLeft = 0;
      wrapper.scrollTop = 0;
    }

    const pct = Math.round(zoom * 100);
    btnReset.querySelector("span").textContent = `${pct}%`;
    btnOut.disabled = zoom <= MIN_ZOOM + 0.01;
    btnIn.disabled = zoom >= MAX_ZOOM - 0.01;
    btnPan.disabled = !isZoomed;
    btnPan.setAttribute("aria-pressed", String(panMode));
    btnPan.classList.toggle("is-active", panMode);
    panOverlay.classList.toggle("hidden", !panMode);
    wrapper.classList.toggle("is-panning", panMode);
    btnExpand.setAttribute("aria-pressed", String(expanded));
    btnExpand.classList.toggle("is-active", expanded);
    btnExpand.querySelector("span").textContent = expanded ? "Tamanho normal" : "Mais espaço";
    notifyStageResize();
  }

  function setZoom(next) {
    const clamped = clampZoom(next);
    if (Math.abs(clamped - zoom) < 0.001) return;
    const oldW = canvas.offsetWidth || wrapper.clientWidth || 1;
    const oldH = canvas.offsetHeight || wrapper.clientHeight || 1;
    const center = {
      x: (wrapper.scrollLeft + wrapper.clientWidth / 2) / oldW,
      y: (wrapper.scrollTop + wrapper.clientHeight / 2) / oldH,
    };
    zoom = clamped;
    applyLayout(center);
  }

  bar.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-zoom-action]");
    if (!btn || btn.disabled) return;
    const action = btn.dataset.zoomAction;
    if (action === "in") setZoom(zoom + STEP);
    else if (action === "out") setZoom(zoom - STEP);
    else if (action === "reset") {
      zoom = 1;
      panMode = false;
      applyLayout();
    } else if (action === "pan") {
      if (zoom <= 1.01) return;
      panMode = !panMode;
      applyLayout();
    } else if (action === "expand") {
      expanded = !expanded;
      applyLayout();
    }
  });

  // Navegação por arraste com um dedo/mouse no modo "Mover tela".
  panOverlay.addEventListener("pointerdown", (event) => {
    if (!panMode) return;
    event.preventDefault();
    panOverlay.setPointerCapture?.(event.pointerId);
    panDrag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      sl: wrapper.scrollLeft,
      st: wrapper.scrollTop,
    };
  });
  panOverlay.addEventListener("pointermove", (event) => {
    if (!panDrag || event.pointerId !== panDrag.id) return;
    wrapper.scrollLeft = panDrag.sl - (event.clientX - panDrag.x);
    wrapper.scrollTop = panDrag.st - (event.clientY - panDrag.y);
  });
  const endPan = (event) => {
    if (panDrag && event.pointerId === panDrag.id) panDrag = null;
  };
  panOverlay.addEventListener("pointerup", endPan);
  panOverlay.addEventListener("pointercancel", endPan);

  // Pinça com dois dedos para zoom direto no celular/tablet.
  const dist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
  wrapper.addEventListener("touchstart", (event) => {
    if (event.touches.length === 2) {
      pinchStartDist = dist(event.touches[0], event.touches[1]);
      pinchStartZoom = zoom;
    }
  }, { passive: true });
  wrapper.addEventListener("touchmove", (event) => {
    if (event.touches.length === 2 && pinchStartDist > 10) {
      event.preventDefault();
      const ratio = dist(event.touches[0], event.touches[1]) / pinchStartDist;
      setZoom(pinchStartZoom * ratio);
    }
  }, { passive: false });
  wrapper.addEventListener("touchend", (event) => {
    if (event.touches.length < 2) pinchStartDist = 0;
  }, { passive: true });

  // Mantém dimensões reais sincronizadas se a janela ou orientação mudar enquanto ampliado.
  window.addEventListener("resize", () => {
    if (zoom > 1.01) {
      const baseW = wrapper.clientWidth;
      const baseH = wrapper.clientHeight;
      if (baseW > 0 && baseH > 0) {
        canvas.style.width = `${Math.round(baseW * zoom)}px`;
        canvas.style.height = `${Math.round(baseH * zoom)}px`;
      }
    }
    syncDrawerMode();
  });

  // ---------------------------------------------------------------------------
  // Gavetas retráteis estilo Canva no celular (<= 760px)
  // Mantém as abas recolhidas na base para liberar o máximo de espaço ao slide.
  // ---------------------------------------------------------------------------
  const panel = document.querySelector("#editor-root .editor-panel");
  const tabsBar = panel?.querySelector(".editor-sidebar-tabs");
  const mobileMq = window.matchMedia("(max-width: 760px)");
  let drawerOpen = false;
  let lastTab = "";

  const drawerClose = document.createElement("button");
  drawerClose.type = "button";
  drawerClose.className = "editor-drawer-close";
  drawerClose.setAttribute("aria-label", "Fechar painel");
  drawerClose.innerHTML = `<i class="ph-bold ph-x" aria-hidden="true"></i><span>Fechar</span>`;
  if (tabsBar) tabsBar.appendChild(drawerClose);

  function setDrawerOpen(next) {
    drawerOpen = Boolean(next && mobileMq.matches);
    if (!panel) return;
    panel.classList.toggle("is-drawer-open", drawerOpen);
    document.body.classList.toggle("editor-drawer-active", drawerOpen);
  }

  function syncDrawerMode() {
    if (!panel) return;
    const isMobile = mobileMq.matches;
    panel.classList.toggle("is-mobile-drawer", isMobile);
    if (!isMobile) {
      setDrawerOpen(false);
    } else if (!document.querySelector(".editor-slide-thumb")) {
      lastTab = lastTab || "library";
      setDrawerOpen(true);
    }
  }

  drawerClose.addEventListener("click", (event) => {
    event.stopPropagation();
    setDrawerOpen(false);
  });

  if (tabsBar) {
    tabsBar.addEventListener("click", (event) => {
      if (!mobileMq.matches) return;
      const tab = event.target.closest(".editor-sidebar-tab");
      if (!tab) return;
      const id = tab.dataset.editorSidebarTab || "";
      if (drawerOpen && id === lastTab) {
        setDrawerOpen(false);
      } else {
        lastTab = id;
        setDrawerOpen(true);
      }
    });
  }

  // Ao escolher um louvor ou apresentação na biblioteca, recolhe a gaveta para exibir o slide.
  const library = document.getElementById("editor-library");
  if (library) {
    library.addEventListener("click", (event) => {
      if (mobileMq.matches && drawerOpen && event.target.closest("button")) {
        setTimeout(() => setDrawerOpen(false), 120);
      }
    });
  }

  // Ao criar novo louvor/apresentação no celular, recolhe a gaveta para o slide aparecer livre.
  document.addEventListener("click", (event) => {
    if (mobileMq.matches && drawerOpen && lastTab === "library" && event.target.closest(".levita-confirm-btn--confirm")) {
      setTimeout(() => setDrawerOpen(false), 120);
    }
  });

  // Ao tocar em um elemento do slide no celular, destaca a aba "Elemento" (comportamento Canva).
  canvas.addEventListener("click", (event) => {
    if (!mobileMq.matches) return;
    const el = event.target.closest(".editor-element");
    if (!el) return;
    const elTab = tabsBar?.querySelector('[data-editor-sidebar-tab="elements"]');
    if (elTab && !elTab.classList.contains("is-active")) {
      elTab.click();
    }
  });

  // Ao abrir no celular com o editor vazio, abre a Biblioteca imediatamente;
  // assim que um louvor ou apresentação carrega slides, recolhe a gaveta para maximizar o palco.
  let hadSlides = Boolean(document.querySelector(".editor-slide-thumb"));
  const slideList = document.getElementById("editor-slide-list");
  if (slideList) {
    new MutationObserver(() => {
      const hasSlides = Boolean(slideList.querySelector(".editor-slide-thumb"));
      if (mobileMq.matches && hasSlides && !hadSlides && drawerOpen && lastTab === "library") {
        setDrawerOpen(false);
      }
      hadSlides = hasSlides;
    }).observe(slideList, { childList: true });
  }

  syncDrawerMode();
})();
