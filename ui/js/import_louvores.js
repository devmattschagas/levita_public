(() => {
  const state = {
    files: [],
    mode: "coletanea",
    conflictPolicy: "replace",
    importing: false,
    activeFileIndex: 0,
    totalFiles: 0
  };

  let rootRef = null;
  let dom = {};
  let cleanupTasks = [];
  let pendingProgressRaf = 0;
  let pendingProgressValue = 0;
  let pendingProgressLabel = "";
  let lastProgressPct = -1;
  let lastProgressLabel = "";

  const addListener = (target, event, handler, options) => {
    if (!target) return;
    target.addEventListener(event, handler, options);
    cleanupTasks.push(() => target.removeEventListener(event, handler, options));
  };

  const getApi = () => (window.pywebview ? window.pywebview.api : null);

  // Tradutor com fallback seguro em Português (com acentuação correta)
  const tr = (key, fallback) =>
    (window.LevitaI18n && typeof window.LevitaI18n.t === "function"
      ? window.LevitaI18n.t(key, fallback)
      : fallback) || fallback;

  const setNotice = (message, type = "info") => {
    const notice = dom.notice;
    if (!notice) return;
    if (!message) {
      notice.classList.add("hidden");
      notice.textContent = "";
      return;
    }
    notice.textContent = message;
    notice.classList.remove("hidden", "import-alert--info", "import-alert--error");
    notice.classList.add("import-alert", type === "error" ? "import-alert--error" : "import-alert--info");
  };

  const formatModeDescription = () => {
    if (state.mode === "arquivo") {
      return tr(
        "import.modeFileHint",
        "Modo arquivo: todo o arquivo será importado como um único louvor."
      );
    }
    if (state.mode === "partitura") {
      return tr(
        "import.modeSheetHint",
        "Modo partitura: extrai a letra de PDF, MusicXML, MXL ou ABC e gera slides editáveis com título e BPM."
      );
    }
    return tr(
      "import.modeCollectionHint",
      "Modo coletânea: o sistema tenta separar os louvores automaticamente."
    );
  };

  const isSheetOnlyFile = (filePath) => /\.(musicxml|mxl|xml|abc)$/i.test(extractFileName(filePath));
  const looksLikeSheetPdf = (filePath) =>
    /\.pdf$/i.test(extractFileName(filePath)) && /partitura|vocal|coral|soprano|contralto|tenor|baixo|score|sheet/i.test(extractFileName(filePath));

  const extractFileName = (filePath) => {
    const raw = String(filePath || "").trim();
    if (!raw) return "";
    const parts = raw.split(/[\\/]/);
    return parts[parts.length - 1] || raw;
  };

  const renderFiles = () => {
    const list = dom.fileList;
    if (!list) return;
    list.textContent = "";
    if (!state.files.length) {
      const empty = document.createElement("span");
      empty.className = "text-sm text-slate-500";
      empty.dataset.i18n = "import.noFiles";
      empty.textContent = tr("import.noFiles", "Nenhum arquivo selecionado.");
      list.appendChild(empty);
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "flex flex-wrap gap-2";
    const frag = document.createDocumentFragment();
    for (let i = 0; i < state.files.length; i += 1) {
      const file = state.files[i];
      const pill = document.createElement("span");
      pill.className = "import-file-pill max-w-full truncate";
      pill.textContent = extractFileName(file);
      pill.title = String(file || "");
      frag.appendChild(pill);
    }
    wrap.appendChild(frag);
    list.appendChild(wrap);
  };

  const renderMode = () => {
    if (dom.modeDescription) dom.modeDescription.textContent = formatModeDescription();
    const cards = dom.modeCards || [];
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      card.classList.toggle("import-mode-card--active", card.dataset.mode === state.mode);
    }
  };

  const ensureOverwriteControl = () => {
    if (!rootRef) return;
    let checkbox =
      rootRef.querySelector("#import-overwrite") ||
      rootRef.querySelector("#import-replace-existing") ||
      rootRef.querySelector("[data-import-overwrite]");
    if (!checkbox) {
      const startBtn = rootRef.querySelector("#import-start");
      const card = startBtn?.closest(".import-card");
      if (card && startBtn) {
        const label = document.createElement("label");
        label.className = "flex items-center gap-2.5 text-xs font-semibold text-slate-600 cursor-pointer select-none";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.id = "import-overwrite";
        input.className = "rounded border-slate-300 text-brand-crimson focus:ring-brand-crimson";
        input.checked = true;
        const span = document.createElement("span");
        span.setAttribute("data-i18n", "import.replaceExisting");
        span.textContent = tr(
          "import.replaceExisting",
          "Substituir louvores existentes ao reimportar (recomendado para atualizar slides)"
        );
        label.append(input, span);
        card.insertBefore(label, startBtn);
        checkbox = input;
      }
    }
    if (checkbox) {
      state.conflictPolicy = checkbox.checked ? "replace" : "version";
      addListener(checkbox, "change", () => {
        state.conflictPolicy = checkbox.checked ? "replace" : "version";
      });
    }
  };

  const applyProgressDom = (value, label) => {
    const bounded = Math.max(0, Math.min(100, value));
    const rounded = Math.round(bounded);
    if (dom.progress) dom.progress.classList.remove("hidden");
    if (rounded !== lastProgressPct) {
      lastProgressPct = rounded;
      if (dom.progressBar) dom.progressBar.style.width = `${bounded}%`;
      if (dom.progressLabel) dom.progressLabel.textContent = `${rounded}%`;
    }
    if (label && label !== lastProgressLabel) {
      lastProgressLabel = label;
      if (dom.status) dom.status.textContent = label;
    }
  };

  const setProgress = (value, label) => {
    const bounded = Math.max(0, Math.min(100, value));
    if (bounded >= 100 || typeof window.requestAnimationFrame !== "function") {
      if (pendingProgressRaf) {
        window.cancelAnimationFrame(pendingProgressRaf);
        pendingProgressRaf = 0;
      }
      applyProgressDom(bounded, label);
      return;
    }
    pendingProgressValue = bounded;
    if (label) pendingProgressLabel = label;
    if (pendingProgressRaf) return;
    pendingProgressRaf = window.requestAnimationFrame(() => {
      pendingProgressRaf = 0;
      applyProgressDom(pendingProgressValue, pendingProgressLabel);
    });
  };

  const openModal = (message) => {
    if (dom.modalMessage) dom.modalMessage.textContent = message;
    if (dom.modal) dom.modal.classList.remove("hidden");
  };

  const closeModal = () => {
    if (dom.modal) dom.modal.classList.add("hidden");
  };

  const handleSelectFiles = async () => {
    const api = getApi();
    if (!api || !api.select_import_files) {
      setNotice(tr("import.selectUnavailable", "Seleção de arquivos indisponível."), "error");
      return;
    }
    try {
      const files = await api.select_import_files();
      const selected = Array.isArray(files) ? files.filter(Boolean) : [];
      if (!selected.length) {
        if (state.files.length) {
          setNotice(`${state.files.length} arquivo(s) selecionado(s).`, "info");
          return;
        }
        state.files = [];
        renderFiles();
        setNotice(tr("import.noFiles", "Nenhum arquivo selecionado."), "info");
        return;
      }
      state.files = selected;
      if (selected.some(isSheetOnlyFile) || selected.every(looksLikeSheetPdf)) {
        state.mode = "partitura";
        renderMode();
      }
      renderFiles();
      setNotice(`${state.files.length} arquivo(s) selecionado(s).`, "info");
    } catch (error) {
      setNotice(tr("import.selectError", "Não foi possível abrir o seletor de arquivos."), "error");
    }
  };

  const handleImport = async () => {
    if (state.importing) return;
    if (!state.files.length) {
      setNotice(tr("import.selectAtLeastOne", "Selecione ao menos um arquivo."), "error");
      return;
    }
    const api = getApi();
    if (!api || !api.import_louvores) {
      setNotice(tr("import.unavailable", "Importação indisponível."), "error");
      return;
    }
    state.importing = true;
    setNotice(tr("import.inProgress", "Importação em andamento."), "info");
    const button = rootRef?.querySelector("#import-start");
    if (button) {
      button.disabled = true;
      button.textContent = tr("import.importing", "Importando...");
    }

    const policy = state.conflictPolicy === "replace" ? "replace" : "version";
    const failures = [];
    const warnings = [];
    const summarize = messages => messages.slice(0, 3).join(" · ") +
      (messages.length > 3 ? ` (+${messages.length - 3})` : "");
    let anyImported = false;
    for (let i = 0; i < state.files.length; i += 1) {
      const file = state.files[i];
      const fileName = extractFileName(file);
      state.activeFileIndex = i;
      state.totalFiles = state.files.length;
      setProgress((i / state.files.length) * 100, `${tr("import.importing", "Importando")} ${fileName}...`);
      // Yield a frame so progress UI stays responsive across large batches.
      await new Promise((resolve) => setTimeout(resolve, 0));
      try {
        const result = await api.import_louvores(file, policy, state.mode);
        const resultErrors = Array.isArray(result?.errors) ? result.errors.filter(Boolean) : [];
        const resultWarnings = Array.isArray(result?.warnings) ? result.warnings.filter(Boolean) : [];
        if (!result || result.status === "error") {
          const message = summarize(resultErrors) || result?.message || tr("import.failed", "Falha na importação.");
          failures.push(`${fileName}: ${message}`);
        } else if (result.status === "warning" || resultErrors.length || resultWarnings.length) {
          anyImported = true;
          const message =
            summarize([...resultErrors, ...resultWarnings]) || result?.message || tr("import.warning", "Importado com avisos.");
          warnings.push(`${fileName}: ${message}`);
        } else {
          anyImported = true;
        }
      } catch (error) {
        failures.push(`${fileName}: ${error?.message || tr("import.failed", "Falha na importação.")}`);
      }
    }

    if (anyImported && typeof api.notify_louvor_library_updated === "function") {
      try {
        await api.notify_louvor_library_updated();
      } catch (error) {
        // ignore
      }
    }

    setProgress(100, tr("import.doneProgress", "Concluído"));
    const message = failures.length
      ? `${tr("import.doneWithErrors", "A importação foi concluída com ERROS.")} ${[...failures, ...warnings].join(" | ")}`
      : warnings.length
        ? `${tr("import.doneWithWarnings", "A importação foi concluída com AVISOS.")} ${warnings.join(" | ")}`
        : tr("import.doneSuccess", "A importação foi concluída com SUCESSO.");
    openModal(`${message} ${tr("import.askClose", "Deseja fechar a janela?")}`);
    setNotice(message, failures.length ? "error" : "info");

    if (button) {
      button.disabled = false;
      button.textContent = tr("import.startImport", "Começar importação");
    }
    state.importing = false;
  };

  const handleClose = () => {
    const api = getApi();
    if (api && api.close_import_louvores) {
      api.close_import_louvores();
      return;
    }
    window.close();
  };

  const cleanup = () => {
    if (pendingProgressRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(pendingProgressRaf);
      pendingProgressRaf = 0;
    }
    cleanupTasks.forEach((task) => task());
    cleanupTasks = [];
    if (window.updateImportProgress) delete window.updateImportProgress;
    dom = {};
    rootRef = null;
  };

  const init = () => {
    cleanup();
    rootRef = document.body;
    dom = {
      notice: rootRef.querySelector("#import-notice"),
      fileList: rootRef.querySelector("#import-file-list"),
      modeDescription: rootRef.querySelector("#import-mode-description"),
      modeCards: Array.from(rootRef.querySelectorAll(".import-mode-card")),
      progress: rootRef.querySelector("#import-progress"),
      progressBar: rootRef.querySelector("#import-progress-bar"),
      status: rootRef.querySelector("#import-status"),
      progressLabel: rootRef.querySelector("#import-progress-label"),
      modal: rootRef.querySelector("#import-modal"),
      modalMessage: rootRef.querySelector("#import-modal-message")
    };
    lastProgressPct = -1;
    lastProgressLabel = "";
    ensureOverwriteControl();
    renderFiles();
    renderMode();

    window.updateImportProgress = (current, total, label) => {
      const totalFiles = Math.max(1, state.totalFiles || 1);
      const safeTotal = total > 0 ? total : 1;
      const fileProgress = Math.min(1, current / safeTotal);
      const overall = ((state.activeFileIndex + fileProgress) / totalFiles) * 100;
      setProgress(overall, label || "Importando...");
    };

    const selectBtn = rootRef.querySelector("#import-select-files");
    addListener(selectBtn, "click", handleSelectFiles);

    // Event delegation across mode cards (single listener).
    addListener(rootRef, "click", (event) => {
      const card = event.target?.closest?.(".import-mode-card");
      if (!card || !card.dataset.mode) return;
      if (state.mode !== card.dataset.mode) {
        state.mode = card.dataset.mode;
        renderMode();
      }
    });

    const startBtn = rootRef.querySelector("#import-start");
    addListener(startBtn, "click", handleImport);

    const closeBtn = rootRef.querySelector("#import-close");
    addListener(closeBtn, "click", handleClose);

    const modalClose = rootRef.querySelector("#import-modal-close");
    addListener(modalClose, "click", handleClose);

    const modalCancel = rootRef.querySelector("#import-modal-cancel");
    addListener(modalCancel, "click", closeModal);

    addListener(window, "levitaI18nApplied", () => {
      renderFiles();
      renderMode();
    });
    addListener(window, "pagehide", cleanup, { once: true });
  };

  window.addEventListener("DOMContentLoaded", init, { once: true });
})();
