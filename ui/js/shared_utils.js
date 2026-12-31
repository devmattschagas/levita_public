(() => {
  "use strict";
  // Single source of truth for Unicode/Cyrillic-safe text helpers and accessibility track matching.
  // Eliminates copy-pasted ASCII-only regexes across pages, renderer, and editor.

  const DEFAULT_THEME_ID = "eventos_especiais";
  const ALTERNATE_THEME_ID = "novo_tema";
  const LEGACY_THEME_MAP = {
    padrao: DEFAULT_THEME_ID,
    eventos: ALTERNATE_THEME_ID
  };
  const HTML_ESCAPE_CHECK_RE = /[&<>"']/;
  const MEDIA_VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(?:[?#].*)?$/i;
  const NON_ALNUM_UNICODE_RE = /[^\p{L}\p{N}]+/gu;
  const MAX_TEXT_CACHE = 512;
  const normalizeTextCache = new Map();
  const tokenizeCache = new Map();
  let hasPrimaryStylesCss = null;

  const setBounded = (cache, key, value) => {
    if (cache.size >= MAX_TEXT_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
    return value;
  };

  const escapeHtml = (value) => {
    const str = String(value ?? "");
    if (!HTML_ESCAPE_CHECK_RE.test(str)) return str;
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  const ASCII_ONLY_RE = /^[\x00-\x7f]*$/;
  const COMBINING_GLOBAL_RE = /\p{Mn}+/gu;
  const CYRILLIC_ANY_RE = /[\u0400-\u052f]/;
  const NON_CYRILLIC_RUN_RE = /[^\u0400-\u052f]+/g;

  const normalizeText = (value) => {
    const str = String(value ?? "");
    if (!str) return "";
    if (str.length <= 256) {
      const cached = normalizeTextCache.get(str);
      if (cached !== undefined) return cached;
    }
    let result;
    if (ASCII_ONLY_RE.test(str)) {
      result = str.toLowerCase();
    } else {
      const raw = str.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
      if (!CYRILLIC_ANY_RE.test(raw)) {
        result = raw.normalize("NFD").replace(COMBINING_GLOBAL_RE, "");
      } else {
        result = raw.replace(NON_CYRILLIC_RUN_RE, (chunk) =>
          ASCII_ONLY_RE.test(chunk) ? chunk : chunk.normalize("NFD").replace(COMBINING_GLOBAL_RE, "")
        );
      }
    }
    return str.length <= 256 ? setBounded(normalizeTextCache, str, result) : result;
  };

  // SVG como imagem (<img>/background) não executa script e o editor aceita .svg,
  // por isso data:image/svg+xml continua permitido.
  const DANGEROUS_URL_RE = /^(?:javascript|vbscript):|^data:\s*(?:text\/html|application\/xhtml)/i;

  const sanitizeUrl = (value) => {
    const raw = String(value ?? "").trim();
    if (!raw) return "";
    const stripped = raw.replace(/[\u0000-\u0020]+/g, "");
    if (DANGEROUS_URL_RE.test(stripped)) return "";
    return raw;
  };

  const normalizeQuery = (value) =>
    normalizeText(value).replace(/\s+/g, " ").trim();

  const tokenize = (value) => {
    const normalized = normalizeQuery(value);
    if (!normalized) return [];
    if (normalized.length <= 256) {
      const cached = tokenizeCache.get(normalized);
      if (cached !== undefined) return cached.slice();
    }
    const tokens = normalized
      .replace(NON_ALNUM_UNICODE_RE, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (normalized.length <= 256) {
      setBounded(tokenizeCache, normalized, tokens);
      return tokens.slice();
    }
    return tokens;
  };

  const slugify = (value, fallback = "item") => {
    const tokens = tokenize(value);
    return tokens.length ? tokens.join("_") : fallback;
  };

  const normalizeThemeId = (value) => {
    const key = String(value || "").trim().toLowerCase();
    if (!key) return DEFAULT_THEME_ID;
    return LEGACY_THEME_MAP[key] || key;
  };

  const scoreTrackMatch = (queryTitle, track) => {
    const qNorm = normalizeQuery(queryTitle);
    const tNorm = normalizeQuery(track?.title || track?.id || "");
    if (!qNorm || !tNorm) return 0;
    if (qNorm === tNorm) return 1000;
    if (tNorm.includes(qNorm) || qNorm.includes(tNorm)) {
      const ratio = Math.min(qNorm.length, tNorm.length) / Math.max(qNorm.length, tNorm.length);
      return 700 + Math.round(ratio * 200);
    }
    const qTokens = tokenize(qNorm);
    const tTokens = new Set(tokenize(tNorm));
    if (!qTokens.length || !tTokens.size) return 0;
    let hits = 0;
    for (const token of qTokens) {
      if (tTokens.has(token)) hits += 1;
    }
    if (!hits) return 0;
    const overlap = hits / Math.max(qTokens.length, tTokens.size);
    return overlap >= 0.45 ? Math.round(overlap * 650) : 0;
  };

  const matchAccessibilityTrack = (tracks, titleOrSong) => {
    const list = Array.isArray(tracks) ? tracks : [];
    if (!list.length) return null;

    const explicitTrackId =
      typeof titleOrSong === "object" && titleOrSong
        ? String(titleOrSong?.accessibility?.trackId || titleOrSong?.accessibility?.trackTitle || "").trim()
        : "";
    if (typeof titleOrSong === "object" && titleOrSong?.accessibility?.disabled) {
      return null;
    }

    if (explicitTrackId) {
      const needle = normalizeQuery(explicitTrackId);
      const exact = list.find(
        (t) =>
          normalizeQuery(t?.id) === needle ||
          normalizeQuery(t?.title) === needle ||
          normalizeQuery(t?.slug) === needle
      );
      if (exact) return exact;
    }

    const queryTitle =
      typeof titleOrSong === "string"
        ? titleOrSong
        : String(titleOrSong?.title || titleOrSong?.name || "").trim();
    if (!queryTitle) return null;

    let best = null;
    let bestScore = 0;
    for (const track of list) {
      const score = scoreTrackMatch(queryTitle, track);
      if (score > bestScore) {
        bestScore = score;
        best = track;
      }
    }
    return bestScore >= 400 ? best : null;
  };

  const getTrackMediaItems = (track) => {
    if (!track || typeof track !== "object") return [];
    if (Array.isArray(track.media) && track.media.length) {
      return track.media
        .filter((item) => item && item.url)
        .map((item) => {
          const url = String(item.url);
          return {
            url,
            type: item.type === "video" || MEDIA_VIDEO_EXT_RE.test(url) ? "video" : "gif",
            name: String(item.name || "")
          };
        });
    }
    const gifs = Array.isArray(track.gifs) ? track.gifs : [];
    return gifs.filter(Boolean).map((item) => {
      const url = String(item);
      return {
        url,
        type: MEDIA_VIDEO_EXT_RE.test(url) ? "video" : "gif",
        name: ""
      };
    });
  };

  const ensureConfirmModalStyles = () => {
    // styles.css is the primary owner of .levita-confirm-* rules; inject fallback only when loaded standalone.
    if (hasPrimaryStylesCss === null) {
      hasPrimaryStylesCss = Boolean(document.querySelector('link[href*="styles.css"]'));
    }
    if (hasPrimaryStylesCss) return;
    if (document.getElementById("levita-confirm-modal-styles")) return;
    const style = document.createElement("style");
    style.id = "levita-confirm-modal-styles";
    style.textContent = `
      .levita-confirm-backdrop {
        position: fixed;
        inset: 0;
        z-index: 6000;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1rem;
        background: rgba(15, 23, 42, 0.58);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        opacity: 0;
        transition: opacity 0.18s ease;
      }
      .levita-confirm-backdrop.is-open {
        opacity: 1;
      }
      .levita-confirm-backdrop.is-closing {
        opacity: 0;
      }
      .levita-confirm-dialog {
        width: 100%;
        max-width: 26rem;
        background: #ffffff;
        color: #0f172a;
        border-radius: 1rem;
        border: 1px solid #e2e8f0;
        box-shadow: 0 1.5rem 3rem -0.75rem rgba(15, 23, 42, 0.35);
        padding: 1.5rem;
        transform: scale(0.95) translateY(0.5rem);
        transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .levita-confirm-backdrop.is-open .levita-confirm-dialog {
        transform: scale(1) translateY(0);
      }
      .levita-confirm-backdrop.is-closing .levita-confirm-dialog {
        transform: scale(0.96) translateY(0.25rem);
      }
      .levita-confirm-header {
        display: flex;
        align-items: flex-start;
        gap: 0.875rem;
      }
      .levita-confirm-icon {
        flex-shrink: 0;
        width: 2.75rem;
        height: 2.75rem;
        border-radius: 0.75rem;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 1.375rem;
        background: rgba(15, 23, 42, 0.08);
        color: #334155;
      }
      .levita-confirm-icon--danger {
        background: rgba(220, 38, 38, 0.12);
        color: #dc2626;
      }
      .levita-confirm-title {
        margin: 0;
        font-size: 1.05rem;
        font-weight: 800;
        line-height: 1.35;
        color: #0f172a;
      }
      .levita-confirm-message {
        margin: 0.375rem 0 0;
        font-size: 0.9rem;
        line-height: 1.5;
        color: #475569;
      }
      .levita-confirm-actions {
        margin-top: 1.375rem;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 0.625rem;
      }
      .levita-confirm-btn {
        min-height: 2.5rem;
        padding: 0.5rem 1rem;
        border-radius: 0.625rem;
        font-size: 0.875rem;
        font-weight: 700;
        cursor: pointer;
        border: 1px solid transparent;
        transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
      }
      .levita-confirm-btn--cancel {
        background: #f8fafc;
        border-color: #cbd5e1;
        color: #334155;
      }
      .levita-confirm-btn--cancel:hover {
        background: #f1f5f9;
        border-color: #94a3b8;
      }
      .levita-confirm-btn--confirm {
        background: #990000;
        color: #ffffff;
      }
      .levita-confirm-btn--confirm:hover {
        background: #790000;
      }
      .levita-confirm-btn--danger {
        background: #dc2626;
        color: #ffffff;
      }
      .levita-confirm-btn--danger:hover {
        background: #b91c1c;
      }
    `;
    document.head.insertBefore(style, document.head.firstChild);
  };

  const ensureStageNavHintStyles = () => {
    if (document.getElementById("levita-stage-nav-hint-styles")) return;
    const style = document.createElement("style");
    style.id = "levita-stage-nav-hint-styles";
    style.textContent = `
      .levita-stage-nav-hint {
        position: absolute;
        top: 50%;
        transform: translateY(-50%);
        width: 3.5rem;
        height: 3.5rem;
        border-radius: 9999px;
        background: rgba(15, 23, 42, 0.72);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        border: 1px solid rgba(255, 255, 255, 0.22);
        color: #ffffff;
        font-size: 1.5rem;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 30;
        pointer-events: none;
        animation: levitaStageNavHint 0.48s cubic-bezier(0.22, 1, 0.36, 1) forwards;
      }
      .levita-stage-nav-hint--next {
        right: 7%;
      }
      .levita-stage-nav-hint--prev {
        left: 7%;
      }
      @keyframes levitaStageNavHint {
        0% { opacity: 0; transform: translateY(-50%) scale(0.84); }
        35% { opacity: 1; transform: translateY(-50%) scale(1); }
        100% { opacity: 0; transform: translateY(-50%) scale(1.06); }
      }
    `;
    document.head.insertBefore(style, document.head.firstChild);
  };

  let confirmModalSeq = 0;

  const LevitaConfirmModal = {
    confirm({
      title = "Confirmar ação",
      message = "",
      confirmLabel = "Confirmar",
      cancelLabel = "Cancelar",
      danger = true
    } = {}) {
      if (!document.body) {
        return Promise.resolve(false);
      }
      ensureConfirmModalStyles();

      const seq = ++confirmModalSeq;
      const titleId = `levita-confirm-title-${seq}`;
      const messageId = `levita-confirm-message-${seq}`;
      const previousFocus = document.activeElement;

      const backdrop = document.createElement("div");
      backdrop.className = "levita-confirm-backdrop";

      const dialog = document.createElement("div");
      dialog.className = "levita-confirm-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", titleId);
      dialog.setAttribute("aria-describedby", messageId);
      dialog.tabIndex = -1;

      const header = document.createElement("div");
      header.className = "levita-confirm-header";

      const iconWrap = document.createElement("div");
      iconWrap.className = `levita-confirm-icon${danger ? " levita-confirm-icon--danger" : ""}`;
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.innerHTML = `<i class="ph-bold ${danger ? "ph-warning-circle" : "ph-question"}"></i>`;

      const textWrap = document.createElement("div");
      const titleEl = document.createElement("h3");
      titleEl.id = titleId;
      titleEl.className = "levita-confirm-title";
      titleEl.textContent = String(title || "Confirmar ação");

      const messageEl = document.createElement("p");
      messageEl.id = messageId;
      messageEl.className = "levita-confirm-message";
      messageEl.textContent = String(message || "");

      textWrap.append(titleEl, messageEl);
      header.append(iconWrap, textWrap);

      const actions = document.createElement("div");
      actions.className = "levita-confirm-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "levita-confirm-btn levita-confirm-btn--cancel";
      cancelBtn.textContent = String(cancelLabel || "Cancelar");

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = `levita-confirm-btn ${
        danger ? "levita-confirm-btn--danger" : "levita-confirm-btn--confirm"
      }`;
      confirmBtn.textContent = String(confirmLabel || "Confirmar");

      actions.append(cancelBtn, confirmBtn);
      dialog.append(header, actions);
      backdrop.appendChild(dialog);
      document.body.appendChild(backdrop);

      return new Promise((resolve) => {
        let settled = false;
        let removed = false;

        const cleanupNode = () => {
          if (removed) return;
          removed = true;
          backdrop.removeEventListener("transitionend", cleanupNode);
          if (backdrop.parentNode) backdrop.remove();
          if (previousFocus && typeof previousFocus.focus === "function" && previousFocus.isConnected) {
            previousFocus.focus();
          }
        };

        const close = (result) => {
          if (settled) return;
          settled = true;
          document.removeEventListener("keydown", onKeydown, true);
          backdrop.removeEventListener("click", onBackdropClick);
          cancelBtn.removeEventListener("click", onCancel);
          confirmBtn.removeEventListener("click", onConfirm);
          backdrop.classList.remove("is-open");
          backdrop.classList.add("is-closing");
          backdrop.addEventListener("transitionend", cleanupNode, { once: true });
          window.setTimeout(cleanupNode, 220);
          resolve(Boolean(result));
        };

        const onCancel = () => close(false);
        const onConfirm = () => close(true);
        const onBackdropClick = (event) => {
          if (event.target === backdrop) close(false);
        };
        const onKeydown = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close(false);
            return;
          }
          if (event.key === "Tab") {
            const focusables = [cancelBtn, confirmBtn];
            const idx = focusables.indexOf(document.activeElement);
            if (event.shiftKey) {
              event.preventDefault();
              focusables[idx <= 0 ? focusables.length - 1 : idx - 1].focus();
            } else {
              event.preventDefault();
              focusables[idx === focusables.length - 1 ? 0 : idx + 1].focus();
            }
          }
        };

        document.addEventListener("keydown", onKeydown, true);
        backdrop.addEventListener("click", onBackdropClick);
        cancelBtn.addEventListener("click", onCancel);
        confirmBtn.addEventListener("click", onConfirm);

        requestAnimationFrame(() => {
          backdrop.classList.add("is-open");
          cancelBtn.focus();
        });
      });
    }
  };

  const LevitaStageNavHint = {
    show(host, direction) {
      if (!host || !host.isConnected) return;
      ensureStageNavHintStyles();
      const isNext = Number(direction) > 0;
      const sideClass = isNext ? "levita-stage-nav-hint--next" : "levita-stage-nav-hint--prev";
      const iconClass = isNext ? "ph-caret-right" : "ph-caret-left";

      host.querySelectorAll(`.${sideClass}`).forEach((el) => el.remove());

      if (host.style.position !== "relative" && window.getComputedStyle(host).position === "static") {
        host.style.position = "relative";
      }

      const hint = document.createElement("div");
      hint.className = `levita-stage-nav-hint ${sideClass}`;
      hint.setAttribute("aria-hidden", "true");
      hint.innerHTML = `<i class="ph-bold ${iconClass}"></i>`;
      host.appendChild(hint);

      let removed = false;
      const removeHint = () => {
        if (removed) return;
        removed = true;
        hint.removeEventListener("animationend", removeHint);
        if (hint.parentNode) hint.remove();
      };
      hint.addEventListener("animationend", removeHint, { once: true });
      window.setTimeout(removeHint, 650);
    }
  };

  window.LevitaConfirmModal = LevitaConfirmModal;
  window.levitaConfirm = (message, options) =>
    window.LevitaConfirmModal.confirm({ ...(options || {}), message });
  window.LevitaStageNavHint = LevitaStageNavHint;

  // Um gesto só altera a ordem ao soltar. No toque, o resto do item fica livre
  // para rolar a lista. A captura fica no contêiner estável, inclusive no iframe.
  const bindPointerSort = (list, { item, grip, horizontal = false, onDrop }) => {
    let drag = null;
    let frame = 0;
    let ignoreClick = false;
    const axis = horizontal ? "clientX" : "clientY";
    const start = horizontal ? "left" : "top";
    const length = horizontal ? "width" : "height";
    const scroll = horizontal ? "scrollLeft" : "scrollTop";

    // Os itens têm tamanhos variáveis. Busque o intervalo entre seus centros
    // sem medir todas as miniaturas a cada movimento.
    const destination = () => {
      const items = list.children;
      let low = 0, high = items.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        const rect = items[mid].getBoundingClientRect();
        if (drag[axis] < rect[start] + rect[length] / 2) high = mid;
        else low = mid + 1;
      }
      const after = low > drag.index;
      const target = items[low - Number(after)];
      return target && target !== drag.source && target.matches(item) ? { target, after } : null;
    };

    const update = () => {
      frame = 0;
      if (!drag?.ghost) return;
      if (!drag.source.isConnected) return finish();
      const { ghost, clientX, clientY, dx, dy } = drag;
      ghost.style.transform = `translate3d(${clientX - dx}px, ${clientY - dy}px, 0) scale(1.03)`;
      const rect = list.getBoundingClientRect();
      const edge = Math.min(48, rect[length] / 5);
      const pos = drag[axis] - rect[start];
      const speed = Math.max(0, edge - rect[length] + pos) - Math.max(0, edge - pos);
      const before = list[scroll];
      if (speed) list[scroll] += Math.sign(speed) * Math.min(16, Math.ceil(Math.abs(speed) / 4));
      if (list[scroll] !== before) frame = requestAnimationFrame(update);

      const next = destination();
      if (drag.target !== next?.target) drag.target?.removeAttribute("data-drop-edge");
      drag.target = next?.target;
      if (next) next.target.dataset.dropEdge = next.after ? "after" : "before";
    };

    const finish = (event) => {
      if (!drag || (event?.pointerId != null && event.pointerId !== drag.id)) return;
      const { source, target, ghost, id } = drag;
      const drop = ghost && event?.type === "pointerup" && list.contains(source);
      if (drop) drag[axis] = event[axis];
      const next = drop && destination();
      drag = null;
      window.removeEventListener("blur", finish);
      if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
      if (!ghost) return;
      cancelAnimationFrame(frame);
      frame = 0;
      list.classList.remove("is-sorting");
      source.classList.remove("sort-placeholder");
      target?.removeAttribute("data-drop-edge");
      ghost.remove();
      if (next) onDrop(source, next.target, next.after);
    };

    list.addEventListener("pointerdown", (event) => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      ignoreClick = false;
      const source = event.target.closest(item);
      if (!source || source.parentElement !== list) return;
      if (event.pointerType !== "mouse" && !event.target.closest(grip)) return;
      if (event.target.closest("[data-sort-exclude]")) return;
      if (event.isTrusted && event.pointerType === "mouse") source.setPointerCapture(event.pointerId);
      drag = {
        source, id: event.pointerId, index: Array.prototype.indexOf.call(list.children, source),
        x: event.clientX, y: event.clientY
      };
      window.addEventListener("blur", finish);
    }, { passive: true });

    list.addEventListener("pointermove", (event) => {
      if (drag?.id !== event.pointerId) return;
      if (!drag.ghost) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
        if (event.isTrusted) list.setPointerCapture(event.pointerId);
        ignoreClick = true;
        const rect = drag.source.getBoundingClientRect();
        drag.dx = drag.x - rect.left;
        drag.dy = drag.y - rect.top;
        const ghost = drag.source.cloneNode(true);
        ghost.classList.add("sort-ghost");
        ghost.setAttribute("aria-hidden", "true");
        ghost.inert = true;
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        document.body.appendChild(ghost);
        drag.ghost = ghost;
        list.classList.add("is-sorting");
        drag.source.classList.add("sort-placeholder");
      }
      drag.clientX = event.clientX;
      drag.clientY = event.clientY;
      if (!frame) frame = requestAnimationFrame(update);
    }, { passive: true });
    list.addEventListener("pointerup", finish, { passive: true });
    list.addEventListener("pointercancel", finish, { passive: true });
    list.addEventListener("lostpointercapture", (event) => {
      if (event.target === list) finish(event);
    }, { passive: true });
    list.addEventListener("click", (event) => {
      if (!ignoreClick || !event.detail) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      ignoreClick = false;
    }, true);
  };

  window.LevitaShared = {
    bindPointerSort,
    DEFAULT_THEME_ID,
    ALTERNATE_THEME_ID,
    escapeHtml,
    sanitizeUrl,
    normalizeText,
    normalizeQuery,
    tokenize,
    slugify,
    normalizeThemeId,
    scoreTrackMatch,
    matchAccessibilityTrack,
    getTrackMediaItems
  };
})();
