// A navegação por toque usa os mesmos passos (inclusive animações) do teclado.
// No celular não há botões de anterior/próximo: tocar à esquerda/direita ou
// deslizar troca o slide, com a mesma seta de confirmação do computador.
(() => {
  "use strict";
  const narrow = matchMedia("(max-width: 760px), (max-height: 500px) and (pointer: coarse)");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const highlightsSignature = (parts) => {
    if (!parts.length) return "";
    let out = "";
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      out += `${p.start}:${p.end}:${p.color}:${p.italic ? 1 : 0}${p.underline ? 1 : 0}${p.explicit ? 1 : 0}|`;
    }
    return out;
  };
  // A leitura vertical tem fundo escuro próprio. Conservar as marcas da
  // letra (inclusive as que começam no meio de uma frase) sem importar caixas.
  const lyricHighlights = (text, paragraphs, explicitColors) => {
    const parts = [];
    let cursor = 0;
    for (const p of paragraphs || []) {
      for (const run of p.runs?.length ? p.runs : [p]) {
        if (run.type === "break" || !run.text?.trim()) continue;
        const value = run.text.trim();
        const start = text.indexOf(value, cursor);
        if (start < 0) continue;
        cursor = start + value.length;
        const fill = run.style?.color ?? p.style?.color;
        const color = String(fill?.color || fill || "");
        const italic = run.style?.italic ?? p.style?.italic;
        const underline = run.style?.underline ?? p.style?.underline;
        if (color || italic || underline) parts.push({ start, end: cursor, color, italic, underline, explicit: explicitColors });
      }
    }
    return parts;
  };

  const renderLyrics = (lyrics, text, parts) => {
    if (!parts.length) {
      lyrics.textContent = text;
      return;
    }
    const body = document.createElement("div");
    let cursor = 0;
    for (const part of parts) {
      body.append(text.slice(cursor, part.start));
      const span = document.createElement("span");
      if (part.color) {
        if (part.explicit || !/^#000(?:000)?$/i.test(part.color)) span.style.color = part.color;
        if (part.explicit && /^#000(?:000)?$/i.test(part.color)) {
          span.style.webkitTextStroke = "0.075em white";
          span.style.paintOrder = "stroke fill";
        }
      }
      if (part.italic) span.style.fontStyle = "italic";
      if (part.underline) span.style.textDecoration = "underline";
      span.textContent = text.slice(part.start, part.end);
      body.append(span);
      cursor = part.end;
    }
    body.append(text.slice(cursor));
    lyrics.replaceChildren(body);
  };

  window.LevitaTouch = {
    attach(stage, move, label) {
      if (!stage) return;
      const aside = stage.closest("#view-books, #view-custom, #page-root").querySelector("aside");
      const bar = aside.firstElementChild;
      const button = (icon, name, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "touch-action";
        b.setAttribute("aria-label", name);
        b.title = name;
        b.innerHTML = '<i aria-hidden="true" class="ph-bold ph-' + icon + '"></i>';
        b.addEventListener("click", fn);
        return b;
      };
      const step = (direction) => {
        move(direction);
        window.LevitaStageNavHint?.show(stage, direction);
      };
      const list = button("list-bullets", label, () => {
        const open = aside.classList.toggle("touch-expanded");
        list.setAttribute("aria-expanded", String(open));
        list.firstChild.className = "ph-bold " + (open ? "ph-x" : "ph-list-bullets");
      });
      list.append(document.createTextNode(label));
      list.setAttribute("aria-expanded", "false");
      bar.append(list);
      let start;
      const onPointerDown = (e) => {
        const interactive = e.target.closest("button,input,a,[data-action]");
        if (interactive) return;
        // Na letra com rolagem, o deslize vertical rola e o horizontal troca o slide.
        const scroll = Boolean(e.target.closest(".touch-scroll"));
        if (scroll) e.stopPropagation();
        if (e.pointerType !== "touch" || !e.isPrimary) return;
        e.stopPropagation();
        if (!scroll) stage.setPointerCapture(e.pointerId);
        start = { id: e.pointerId, x: e.clientX, y: e.clientY, scroll };
      };
      const onPointerCancel = () => { start = null; };
      const onPointerUp = (e) => {
        if (start?.id !== e.pointerId) return;
        if (e.target.closest("button,input,a,[data-action]")) {
          start = null;
          return;
        }
        const dx = start.x - e.clientX, dy = start.y - e.clientY;
        const scroll = start.scroll;
        start = null;
        const horizontal = Math.abs(dx) >= Math.abs(dy);
        if (scroll && !horizontal && Math.abs(dy) >= 12) return;
        const delta = horizontal ? dx : dy;
        if (Math.abs(delta) >= 36) step(Math.sign(delta));
        else if (Math.abs(delta) < 12) step(e.clientX < stage.getBoundingClientRect().left + stage.clientWidth / 2 ? -1 : 1);
      };
      const onClick = (e) => {
        if (e.pointerType === "touch" && !e.target.closest("button,a,[data-action]")) e.stopPropagation();
      };
      const onAsideClick = (e) => {
        if (aside.classList.contains("touch-expanded") && e.target.closest("[data-action=select-queue],#verses-list button,#custom-slide-list button")) list.click();
      };
      aside.addEventListener("click", onAsideClick, { passive: true });
      stage.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
      stage.addEventListener("pointercancel", onPointerCancel, { passive: true });
      stage.addEventListener("pointerup", onPointerUp, { passive: true });
      stage.addEventListener("click", onClick, { capture: true, passive: true });
      const disposeBase = () => {
        aside.removeEventListener("click", onAsideClick);
        stage.removeEventListener("pointerdown", onPointerDown, { capture: true });
        stage.removeEventListener("pointercancel", onPointerCancel);
        stage.removeEventListener("pointerup", onPointerUp);
        stage.removeEventListener("click", onClick, { capture: true });
      };
      if (!stage.matches("#louvor-preview-frame,.bible-screen")) return disposeBase;
      const lyrics = document.createElement("div");
      lyrics.className = "touch-lyrics";
      stage.prepend(lyrics);
      // Louvores abrem no slide (como será projetado); o botão mostra só a letra.
      // Na Bíblia a leitura em texto continua sendo o padrão. A escolha é lembrada.
      const viewKey = "levitaTouchView:" + (stage.id || "biblia");
      const slideByDefault = stage.id === "louvor-preview-frame";
      let stored = null;
      try { stored = localStorage.getItem(viewKey); } catch {}
      const showView = (exact) => {
        stage.classList.toggle("touch-exact", exact);
        toggle.firstChild.className = "ph-bold " + (exact ? "ph-text-t" : "ph-monitor");
        toggle.title = exact ? "Ver só a letra" : "Ver slide";
        toggle.setAttribute("aria-label", toggle.title);
      };
      const toggle = button("text-t", "Ver só a letra", () => {
        const exact = !stage.classList.contains("touch-exact");
        showView(exact);
        try { localStorage.setItem(viewKey, exact ? "slide" : "text"); } catch {}
      });
      // Impede que listeners de palco (ex.: Bíblia handlePointerDown) troquem o verso/slide ao alternar texto <-> slide.
      toggle.dataset.action = "touch-toggle-view";
      const stopToggleEvent = (e) => { e.stopPropagation(); };
      toggle.addEventListener("pointerdown", stopToggleEvent, { passive: true });
      toggle.addEventListener("pointerup", stopToggleEvent, { passive: true });
      toggle.addEventListener("click", stopToggleEvent);
      if (slideByDefault) {
        toggle.id = "louvor-touch-view";
        toggle.hidden = true;
      }
      // Mesmo posicionamento discreto no canto superior direito do monitor em
      // Louvores e na Bíblia, mantendo a barra inferior (PROJETAR/Congelar/Fila) limpa.
      stage.append(toggle);
      showView(stored ? stored === "slide" : slideByDefault);
      let fitRaf = 0;
      const fit = () => {
        fitRaf = 0;
        if (!lyrics.isConnected) {
          ro.disconnect();
          disposeBase();
          return;
        }
        if (!lyrics.clientHeight) return;
        const max = Math.min(38, Math.round(stage.clientWidth * 0.078));
        // Celular deitado: pouca altura, então a letra pode encolher mais.
        const min = lyrics.clientHeight < 260 ? 11 : 16;
        // Busca binária (no máximo ~5 medições de layout em vez de 14).
        let low = min;
        let high = Math.max(min, max);
        let best = min;
        for (let stepIdx = 0; stepIdx < 8 && low <= high; stepIdx += 1) {
          const mid = (low + high) >> 1;
          lyrics.style.fontSize = `${mid}px`;
          if (lyrics.scrollHeight <= lyrics.clientHeight + 1) {
            best = mid;
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        lyrics.style.fontSize = `${best}px`;
        lyrics.classList.toggle("touch-scroll", lyrics.scrollHeight > lyrics.clientHeight + 1);
      };
      const scheduleFit = () => {
        if (fitRaf) return;
        fitRaf = window.requestAnimationFrame(fit);
      };
      const ro = new ResizeObserver(scheduleFit);
      ro.observe(lyrics);
      let lastText = null;
      let lastHighlights = "";
      stage.setLyrics = (text, paragraphs, explicitColors = false) => {
        if (slideByDefault) toggle.hidden = !text;
        const parts = lyricHighlights(text, paragraphs, explicitColors);
        const signature = highlightsSignature(parts);
        if (text === lastText && signature === lastHighlights) return;
        lastText = text;
        lastHighlights = signature;
        lyrics.classList.remove("touch-scroll");
        renderLyrics(lyrics, text, parts);
        lyrics.scrollTop = 0;
        if (narrow.matches && text) {
          fit();
          if (!reducedMotion.matches)
            lyrics.animate([{opacity:.45, transform:"translateY(14px)"}, {opacity:1, transform:"none"}], {duration:180,easing:"ease-out"});
        }
      };
      return () => {
        if (fitRaf) window.cancelAnimationFrame(fitRaf);
        ro.disconnect();
        disposeBase();
      };
    }
  };
})();
