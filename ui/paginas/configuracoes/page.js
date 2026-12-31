(() => {
  const DEFAULT_THEME_ID = "eventos_especiais";
  const ALTERNATE_THEME_ID = "novo_tema";
  const LEGACY_THEME_ALIASES = {
    padrao: DEFAULT_THEME_ID,
    eventos: ALTERNATE_THEME_ID
  };

  const settingsState = {
    displays: [],
    selectedDisplayIds: [],
    signDisplayId: "",
    templates: [],
    selectedThemeId: "",
    louvorRenderMode: "slide",
    signPacks: [],
    systemParameters: {
      louvorFontFamily: "inter",
      bibleAnimations: true,
      performanceMode: "full",
      accentColor: ""
    },
    accessibility: {
      enabled: false,
      mode: "hybrid",
      signPackId: "bzs",
      showGlossCaption: true,
      position: "bottom-right",
      size: "medium",
      shape: "rounded",
      cameraDeviceId: "",
      cameraMirror: true,
      bpm: 60,
      maxRate: 1.8
    }
  };

  let rootRef = null;
  let cleanupTasks = [];
  let unsubscribeTemplates = null;
  let unsubscribeLouvorMode = null;
  let unsubscribeAccessibility = null;
  let activeSettingsTab = "projection";
  let themePreviewsRendered = false;
  let pendingTabPreviewRaf = 0;
  let themePreviewBatchRaf = 0;
  let themePreviewToken = 0;
  let lastThemeGridSig = "";
  let lastFontOptionsSig = "";

  const cancelThemePreviewBatch = () => {
    themePreviewToken += 1;
    if (themePreviewBatchRaf) {
      cancelAnimationFrame(themePreviewBatchRaf);
      themePreviewBatchRaf = 0;
    }
  };

  const tr = (key, fallback, vars = null) =>
    (window.LevitaI18n && typeof window.LevitaI18n.t === "function" && window.LevitaI18n.t(key, fallback, vars)) ||
    fallback;

  const showSettingsToast = (message, type = "info") => {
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

  const addListener = (target, event, handler, options) => {
    if (!target) return;
    target.addEventListener(event, handler, options);
    cleanupTasks.push(() => target.removeEventListener(event, handler, options));
  };

  const escapeHtml = (value) =>
    String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const normalizeText = (value) =>
    String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

  const normalizeThemeId = (value, fallback = DEFAULT_THEME_ID) => {
    const raw = String(value || "").trim().toLowerCase();
    if (!raw) return fallback;
    return LEGACY_THEME_ALIASES[raw] || raw;
  };

  const readStoredJson = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed ?? fallback;
    } catch (error) {
      return fallback;
    }
  };

  const readStoredValue = (key, fallback = "") => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? raw : fallback;
    } catch (error) {
      return fallback;
    }
  };

  const normalizeLouvorMode = (value) => {
    if (value === "levita") return "levita";
    if (value === "levita+") return "levita+";
    return "slide";
  };

  const normalizeSignPackId = (value) => {
    const clean = String(value || "bzs").trim().toLowerCase();
    return clean || "bzs";
  };

  const normalizeAccessibility = (value) => {
    const source = value && typeof value === "object" ? value : {};
    const bpmRaw = Number(source.bpm ?? 60);
    const maxRateRaw = Number(source.maxRate ?? 1.8);
    const bpm = Number.isFinite(bpmRaw) ? Math.max(30, Math.min(240, Math.round(bpmRaw))) : 60;
    const maxRate = Number.isFinite(maxRateRaw)
      ? Math.max(1, Math.min(4, Math.round(maxRateRaw * 100) / 100))
      : 1.8;
    const modeRaw = String(source.mode || "hybrid").trim().toLowerCase();
    const mode = ["hybrid", "pack", "track", "camera"].includes(modeRaw) ? modeRaw : "hybrid";
    const posRaw = String(source.position || "bottom-right").trim().toLowerCase();
    const position = ["bottom-right", "bottom-left", "top-right", "top-left"].includes(posRaw)
      ? posRaw
      : "bottom-right";
    const sizeRaw = String(source.size || "medium").trim().toLowerCase();
    const size = ["small", "medium", "large"].includes(sizeRaw) ? sizeRaw : "medium";
    const shapeRaw = String(source.shape || "rounded").trim().toLowerCase();
    const shape = ["rounded", "circle"].includes(shapeRaw) ? shapeRaw : "rounded";
    const showGlossRaw = source.showGlossCaption;
    const showGlossCaption =
      showGlossRaw === undefined || showGlossRaw === null
        ? true
        : showGlossRaw === false ||
            showGlossRaw === 0 ||
            String(showGlossRaw).trim().toLowerCase() === "false" ||
            String(showGlossRaw).trim() === "0"
          ? false
          : Boolean(showGlossRaw);
    return {
      enabled: Boolean(source.enabled),
      mode,
      signPackId: normalizeSignPackId(source.signPackId),
      showGlossCaption,
      position,
      size,
      shape,
      cameraDeviceId: String(source.cameraDeviceId || "").trim(),
      cameraMirror: source.cameraMirror !== false,
      bpm,
      maxRate
    };
  };

  const getSystemHelper = () => window.LevitaSystemParameters || null;
  const getMonitor = () => window.LevitaProjectionMonitor || null;

  const getSystemFontOptions = () => {
    const helper = getSystemHelper();
    if (helper && Array.isArray(helper.FONT_OPTIONS) && helper.FONT_OPTIONS.length) {
      return helper.FONT_OPTIONS;
    }
    return [{ id: "inter", label: "Inter" }];
  };

  const normalizeSystemParameters = (value) => {
    const helper = getSystemHelper();
    if (helper && typeof helper.normalize === "function") {
      return helper.normalize(value);
    }
    const source = value && typeof value === "object" ? value : {};
    const rawAnim = source.bibleAnimations;
    const bibleAnimations =
      rawAnim === undefined || rawAnim === null
        ? true
        : rawAnim === false ||
            rawAnim === 0 ||
            String(rawAnim).trim().toLowerCase() === "false" ||
            String(rawAnim).trim() === "0"
          ? false
          : Boolean(rawAnim);
    return {
      louvorFontFamily: "inter",
      bibleAnimations
    };
  };

  const setSystemParametersStatus = (message, tone = "info") => {
    const statusEl = rootRef?.querySelector("#system-parameters-status");
    if (!statusEl) return;
    statusEl.textContent = String(message || "");
    statusEl.dataset.tone = tone;
    statusEl.style.color =
      tone === "error" ? "#be123c" : tone === "success" ? "#15803d" : "#475569";
  };

  const renderSystemParameters = () => {
    const select = rootRef?.querySelector("#system-louvor-font");
    const bibleAnimToggle = rootRef?.querySelector("#system-bible-animations");
    const bibleAnimLabel = rootRef?.querySelector("#system-bible-animations-label");
    const perfSelect = rootRef?.querySelector("#system-performance-mode");
    const accentInput = rootRef?.querySelector("#system-accent-color");
    const helper = getSystemHelper();
    const current = normalizeSystemParameters(settingsState.systemParameters);
    settingsState.systemParameters = current;
    if (bibleAnimToggle) {
      bibleAnimToggle.checked = current.bibleAnimations !== false;
    }
    if (bibleAnimLabel) {
      const enabled = current.bibleAnimations !== false;
      bibleAnimLabel.textContent = enabled
        ? tr("common.enabled", "Ativado")
        : tr("common.disabled", "Desativado");
      bibleAnimLabel.classList.toggle("is-enabled", enabled);
    }
    if (perfSelect) {
      perfSelect.value = current.performanceMode || "full";
    }
    if (accentInput) {
      accentInput.value = current.accentColor || "#990000";
    }
    if (!select) return;
    const options = getSystemFontOptions();
    const optionsSig = options.map((o) => `${o.id}:${o.label || ""}`).join("|");
    if (optionsSig !== lastFontOptionsSig) {
      lastFontOptionsSig = optionsSig;
      select.innerHTML = options
        .map(
          (option) =>
            `<option value="${escapeHtml(option.id)}">${escapeHtml(option.label || option.id)}</option>`
        )
        .join("");
    }
    select.value = current.louvorFontFamily;
    const selectedOption =
      options.find((item) => item.id === current.louvorFontFamily) || options[0] || null;
    if (helper && typeof helper.applyFromPayload === "function") {
      helper.applyFromPayload(current);
    }
    const activeProfile =
      helper && typeof helper.resolveEffectivePerfProfile === "function"
        ? helper.resolveEffectivePerfProfile(current.performanceMode)
        : "full";
    const profileTag = activeProfile === "lite" ? "Modo Leve" : "Completo";
    setSystemParametersStatus(
      selectedOption
        ? `Fonte ativa: ${selectedOption.label || selectedOption.id} · Perfil: ${profileTag}.`
        : `Perfil: ${profileTag}.`,
      "info"
    );
  };

  const syncSystemParameters = async () => {
    const helper = getSystemHelper();
    settingsState.systemParameters =
      helper && typeof helper.getCurrent === "function"
        ? helper.getCurrent()
        : normalizeSystemParameters(settingsState.systemParameters);
    if (
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.get_system_parameters === "function"
    ) {
      try {
        const payload = await window.pywebview.api.get_system_parameters();
        settingsState.systemParameters = normalizeSystemParameters(
          payload?.systemParameters || payload
        );
      } catch (error) {
        // keep local fallback
      }
    }
    renderSystemParameters();
  };

  const handleSystemParametersChange = async (overrides = {}) => {
    const helper = getSystemHelper();
    const select = rootRef?.querySelector("#system-louvor-font");
    const bibleAnimToggle = rootRef?.querySelector("#system-bible-animations");
    const perfSelect = rootRef?.querySelector("#system-performance-mode");
    const accentInput = rootRef?.querySelector("#system-accent-color");
    const patch = overrides && typeof overrides === "object" && !("target" in overrides) ? overrides : {};
    const next = normalizeSystemParameters({
      ...settingsState.systemParameters,
      louvorFontFamily: select ? select.value : settingsState.systemParameters?.louvorFontFamily,
      bibleAnimations: bibleAnimToggle
        ? bibleAnimToggle.checked
        : settingsState.systemParameters?.bibleAnimations,
      performanceMode: perfSelect ? perfSelect.value : settingsState.systemParameters?.performanceMode,
      accentColor: "accentColor" in patch
        ? patch.accentColor
        : accentInput && accentInput.dataset.customized === "1"
          ? accentInput.value
          : settingsState.systemParameters?.accentColor || ""
    });
    settingsState.systemParameters = next;
    if (helper && typeof helper.applyFromPayload === "function") {
      helper.applyFromPayload(next);
    }
    setSystemParametersStatus("Aplicando ajustes...", "info");
    if (
      window.pywebview &&
      window.pywebview.api &&
      typeof window.pywebview.api.save_system_parameters === "function"
    ) {
      try {
        const payload = await window.pywebview.api.save_system_parameters(next);
        settingsState.systemParameters = normalizeSystemParameters(
          payload?.systemParameters || next
        );
      } catch (error) {
        setSystemParametersStatus("Não foi possível salvar os ajustes.", "error");
        renderSystemParameters();
        return;
      }
    }
    renderSystemParameters();
    setSystemParametersStatus("Ajustes salvos com sucesso.", "success");
  };

  const handleRefreshUi = () => {
    setSystemParametersStatus("Recarregando interface...", "info");
    window.setTimeout(() => {
      window.location.reload();
    }, 80);
  };

  const renderLouvorMode = () => {
    const mode = normalizeLouvorMode(settingsState.louvorRenderMode);
    settingsState.louvorRenderMode = mode;
    const cards = rootRef?.querySelectorAll("[data-louvor-mode]") || [];
    cards.forEach((card) => {
      const cardMode = normalizeLouvorMode(card.getAttribute("data-louvor-mode"));
      const isActive = cardMode === mode;
      card.classList.toggle("is-active", isActive);
      card.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
  };

  const renderSignPackSelect = () => {
    const packSelect = rootRef?.querySelector("#accessibility-sign-pack");
    const packInfo = rootRef?.querySelector("#accessibility-pack-info");
    const editorPackHint = rootRef?.querySelector("#sign-editor-pack-hint");
    const packs = Array.isArray(settingsState.signPacks) ? settingsState.signPacks : [];
    const currentPackId = normalizeSignPackId(settingsState.accessibility?.signPackId);

    if (packSelect) {
      if (packs.length) {
        packSelect.innerHTML = packs
          .map((pack) => {
            const id = String(pack?.id || "").trim();
            const label = pack?.name || pack?.nativeName || id;
            const nativeExtra =
              pack?.nativeName && pack?.name && pack.nativeName !== pack.name
                ? ` — ${pack.nativeName}`
                : "";
            return `<option value="${escapeHtml(id)}">${escapeHtml(label + nativeExtra)}</option>`;
          })
          .join("");
        const hasCurrent = packs.some((p) => String(p?.id || "").toLowerCase() === currentPackId);
        packSelect.value = hasCurrent ? currentPackId : String(packs[0]?.id || "bzs");
      } else {
        packSelect.innerHTML = `<option value="bzs">Libras (Brasil)</option>`;
        packSelect.value = "bzs";
      }
    }

    const activeId = packSelect ? String(packSelect.value || currentPackId) : currentPackId;
    const activePack = packs.find((p) => String(p?.id || "").toLowerCase() === activeId.toLowerCase());
    if (packInfo) {
      if (activePack) {
        const parts = [];
        if (activePack.description) parts.push(activePack.description);
        const counts = [];
        if (Number(activePack.signCount) > 0) counts.push(`${activePack.signCount} sinais`);
        if (Number(activePack.phraseCount) > 0) counts.push(`${activePack.phraseCount} expressões`);
        if (counts.length) parts.push(counts.join(" · "));
        packInfo.textContent = parts.join(" — ") || tr("config.signPackInfoEmpty", "Pacote offline pronto para funcionar sem internet.");
      } else {
        packInfo.textContent = tr("config.signPackInfoEmpty", "Pacote offline pronto para funcionar sem internet.");
      }
    }
    if (editorPackHint) {
      const packLabel = activePack?.name || activePack?.nativeName || activeId.toUpperCase();
      editorPackHint.textContent = `Editando pacote: ${packLabel}`;
    }
  };

  const loadSignPacks = async (app) => {
    let packs = [];
    try {
      if (app && typeof app.listSignPacks === "function") {
        const res = await app.listSignPacks();
        if (Array.isArray(res)) packs = res;
      } else if (window.pywebview?.api && typeof window.pywebview.api.list_sign_packs === "function") {
        const res = await window.pywebview.api.list_sign_packs();
        if (Array.isArray(res)) packs = res;
      }
    } catch (error) {
      packs = [];
    }
    settingsState.signPacks = packs;
    renderSignPackSelect();
  };

  const renderAccessibility = () => {
    const toggle = rootRef?.querySelector("#accessibility-enable-toggle");
    const label = rootRef?.querySelector("#accessibility-enable-label");
    const offNote = rootRef?.querySelector("#accessibility-off-note");
    const detailsWrap = rootRef?.querySelector("#accessibility-details-wrap");
    const cameraSection = rootRef?.querySelector("#accessibility-camera-section");
    const signPackSelect = rootRef?.querySelector("#accessibility-sign-pack");
    const modeSelect = rootRef?.querySelector("#accessibility-mode");
    const glossCaption = rootRef?.querySelector("#accessibility-gloss-caption");
    const positionSelect = rootRef?.querySelector("#accessibility-position");
    const sizeSelect = rootRef?.querySelector("#accessibility-size");
    const shapeSelect = rootRef?.querySelector("#accessibility-shape");
    const camSelect = rootRef?.querySelector("#accessibility-camera-select");
    const camMirror = rootRef?.querySelector("#accessibility-camera-mirror");
    const bpmInput = rootRef?.querySelector("#accessibility-bpm");
    const maxRateInput = rootRef?.querySelector("#accessibility-max-rate");
    const hint = rootRef?.querySelector("#accessibility-hint");

    const current = normalizeAccessibility(settingsState.accessibility);
    settingsState.accessibility = current;

    if (toggle) toggle.checked = current.enabled;
    if (offNote) offNote.classList.toggle("hidden", current.enabled);
    if (detailsWrap) {
      detailsWrap.classList.toggle("hidden", !current.enabled);
      detailsWrap.setAttribute("aria-hidden", current.enabled ? "false" : "true");
    }

    if (signPackSelect) {
      const hasOpt = Array.from(signPackSelect.options).some((o) => o.value === current.signPackId);
      if (hasOpt) signPackSelect.value = current.signPackId;
    }
    renderSignPackSelect();

    if (modeSelect) modeSelect.value = current.mode;
    if (glossCaption) glossCaption.checked = current.showGlossCaption !== false;
    if (positionSelect) positionSelect.value = current.position;
    if (sizeSelect) sizeSelect.value = current.size;
    if (shapeSelect) shapeSelect.value = current.shape;
    if (camSelect && current.cameraDeviceId) {
      const hasOption = Array.from(camSelect.options).some((o) => o.value === current.cameraDeviceId);
      if (hasOption) camSelect.value = current.cameraDeviceId;
    }
    if (camMirror) camMirror.checked = current.cameraMirror !== false;
    const camPreview = rootRef?.querySelector("#accessibility-camera-preview");
    if (camPreview) {
      const mirrored = current.cameraMirror !== false;
      camPreview.classList.toggle("accessibility-overlay__camera--mirrored", mirrored);
      camPreview.style.transform = mirrored ? "scaleX(-1)" : "";
    }
    if (bpmInput) bpmInput.value = String(current.bpm);
    if (maxRateInput) maxRateInput.value = String(current.maxRate);

    if (cameraSection) {
      const hideCamera = current.mode === "pack" || current.mode === "track";
      cameraSection.classList.toggle("is-hidden", hideCamera);
      cameraSection.setAttribute("aria-hidden", hideCamera ? "true" : "false");
    }

    if (label) {
      label.textContent = current.enabled
        ? tr("common.enabled", "Ativado")
        : tr("common.disabled", "Desativado");
      label.classList.toggle("is-enabled", current.enabled);
    }

    if (hint) {
      hint.textContent = tr(
        "config.accessibilityHint",
        "Quando ligado, os sinais aparecem nos louvores, na Bíblia e nas apresentações personalizadas."
      );
    }
  };

  const themePreviewModes = {};

  const buildThemeGridSignature = (templates) => {
    if (!Array.isArray(templates) || !templates.length) return "empty";
    let sig = "";
    for (let i = 0; i < templates.length; i += 1) {
      const t = templates[i];
      if (!t) continue;
      sig += `${i ? "\u0001" : ""}${t.id || ""}|${t.name || ""}|${t.description || ""}|${t.protected ? 1 : 0}|${t.hasLouvorSlides || t.previewSlide ? 1 : 0}|${t.hasBibliaSlides || t.biblePreviewSlide ? 1 : 0}|${t.cssHref || t.href || ""}|${t.louvorBgImage || ""}|${t.bibliaBgImage || ""}|${t.previewColors?.bgStart || ""}|${t.previewColors?.bandStart || ""}`;
    }
    return sig;
  };

  const updateActiveThemeCard = (grid) => {
    if (!grid) return;
    const activeId = normalizeThemeId(settingsState.selectedThemeId);
    const cards = grid.querySelectorAll(".theme-card[data-theme-id]");
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      const cardId = card.dataset.themeId;
      if (cardId === "custom") continue;
      const isActive = normalizeThemeId(cardId) === activeId;
      card.classList.toggle("theme-card-active", isActive);
      const selectBtn = card.querySelector("[data-action='select-theme']");
      if (selectBtn) selectBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
    }
  };

  const cloneSlideForPreview = (rawSlide) => {
    if (!rawSlide || typeof rawSlide !== "object") return rawSlide;
    const next = { ...rawSlide };
    if (Array.isArray(rawSlide.objects)) {
      next.objects = rawSlide.objects.map((obj) => {
        if (!obj || typeof obj !== "object") return obj;
        if (obj.type !== "text" || !Array.isArray(obj.text?.paragraphs)) return obj;
        return {
          ...obj,
          text: {
            ...obj.text,
            paragraphs: obj.text.paragraphs.map((p) => {
              if (!p || typeof p !== "object") return p;
              return {
                ...p,
                style: p.style && typeof p.style === "object" ? { ...p.style } : p.style,
                runs: Array.isArray(p.runs)
                  ? p.runs.map((r) =>
                      r && typeof r === "object"
                        ? { ...r, style: r.style && typeof r.style === "object" ? { ...r.style } : r.style }
                        : r
                    )
                  : p.runs
              };
            })
          }
        };
      });
    }
    return next;
  };

  const renderThemeGrid = () => {
    const grid = rootRef?.querySelector("#theme-grid");
    if (!grid) return;

    if (!settingsState.templates.length) {
      lastThemeGridSig = "empty";
      themePreviewsRendered = false;
      grid.innerHTML = "<div class=\"text-sm font-medium text-slate-500\">Nenhum tema encontrado.</div>";
      return;
    }

    const nextSig = buildThemeGridSignature(settingsState.templates);
    if (nextSig === lastThemeGridSig && grid.children.length >= settingsState.templates.length) {
      updateActiveThemeCard(grid);
      if (activeSettingsTab === "projection" && !themePreviewsRendered) {
        renderThemeLivePreviews(grid);
      }
      return;
    }
    cancelThemePreviewBatch();
    const monitor = getMonitor();
    if (monitor && typeof monitor.clear === "function") {
      grid.querySelectorAll(".theme-preview").forEach((el) => monitor.clear(el));
    }
    lastThemeGridSig = nextSig;
    themePreviewsRendered = false;

    const cards = settingsState.templates.map((theme) => {
      const isActive = normalizeThemeId(theme.id) === normalizeThemeId(settingsState.selectedThemeId);
      const activeClass = isActive ? "theme-card theme-card-active" : "theme-card";
      const previewType = normalizeThemeId(theme.id);
      const previewColors =
        theme.previewColors && typeof theme.previewColors === "object"
          ? theme.previewColors
          : null;
      const previewStyle = previewColors
        ? `style=\"--preview-bg-start:${previewColors.bgStart}; --preview-bg-mid:${previewColors.bgMid}; --preview-bg-end:${previewColors.bgEnd}; --preview-border:${previewColors.border}; --preview-band-start:${previewColors.bandStart}; --preview-band-end:${previewColors.bandEnd}; --preview-band-text:${previewColors.bandText}; --preview-text:${previewColors.text};\"`
        : "";
      const hasLivePreview = Boolean(theme.previewSlide || theme.biblePreviewSlide);
      const isBuiltInTheme = previewType === DEFAULT_THEME_ID || previewType === ALTERNATE_THEME_ID;
      const canDelete = !theme.protected && !isBuiltInTheme;
      const activeKind = themePreviewModes[theme.id] || (theme.previewSlide ? "louvor" : "biblia");
      const badges = [
        theme.hasLouvorSlides || theme.previewSlide
          ? `<button type="button" class="theme-badge ${activeKind === "louvor" ? "is-active" : ""}" data-action="toggle-theme-preview-kind" data-theme-id="${escapeHtml(theme.id)}" data-preview-kind="louvor" aria-pressed="${activeKind === "louvor" ? "true" : "false"}" title="Ver prévia de Louvor">Louvor</button>`
          : "",
        theme.hasBibliaSlides || theme.biblePreviewSlide
          ? `<button type="button" class="theme-badge theme-badge--bible ${activeKind === "biblia" ? "is-active" : ""}" data-action="toggle-theme-preview-kind" data-theme-id="${escapeHtml(theme.id)}" data-preview-kind="biblia" aria-pressed="${activeKind === "biblia" ? "true" : "false"}" title="Ver prévia da Bíblia">Bíblia</button>`
          : ""
      ]
        .filter(Boolean)
        .join("");
      return `
        <article class="${activeClass}" data-theme-id="${escapeHtml(theme.id)}">
          ${canDelete ? `<button type="button" class="theme-card__delete" data-action="delete-theme" data-theme-id="${escapeHtml(theme.id)}" aria-label="Excluir tema">
            <i class="ph-bold ph-trash"></i>
          </button>` : ""}
          <div class="theme-card__select" role="button" tabindex="0" data-action="select-theme" data-theme-id="${escapeHtml(theme.id)}" aria-pressed="${isActive ? "true" : "false"}">
            <div class="theme-preview ${hasLivePreview ? "theme-preview--live" : ""}" data-preview="${previewType}" ${previewStyle} ${hasLivePreview ? `data-theme-preview="${escapeHtml(theme.id)}"` : ""}>
              ${
                hasLivePreview
                  ? "<div class=\"theme-preview__live\" data-preview-live></div>"
                  : `<div class=\"theme-preview__band\">${escapeHtml(theme.preview || theme.name)}</div>
                     <div class=\"theme-preview__text\">${escapeHtml(theme.description || "")}</div>`
              }
            </div>
            <div class="mt-3">
              <h4 class="text-sm font-semibold text-slate-800">${escapeHtml(theme.name)}</h4>
              <p class="text-xs text-slate-500 mt-1">${escapeHtml(theme.description || "")}</p>
            </div>
          </div>
          ${badges ? `<div class="theme-card__badges">${badges}</div>` : ""}
        </article>
      `;
    });

    const customCard = `
      <button type=\"button\" class=\"theme-card theme-card-custom\" data-theme-id=\"custom\">
        <div class=\"flex flex-col items-center gap-2\">
          <i class=\"ph-bold ph-dots-three-outline text-3xl\"></i>
          <span>Criar ou personalizar</span>
        </div>
      </button>
    `;

    grid.innerHTML = cards.join("") + customCard;
    if (activeSettingsTab === "projection") {
      renderThemeLivePreviews(grid);
    }
  };

  const hexLuminance = (hex) => {
    const clean = String(hex || "").replace("#", "").trim();
    if (clean.length !== 6) return 255;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  const isDarkPreviewSlide = (slide, theme) => {
    const themeId = normalizeThemeId(theme?.id || "", "");
    if (themeId === ALTERNATE_THEME_ID) {
      return false;
    }
    const bg = slide?.background;
    if (bg && typeof bg === "object") {
      if (bg.type === "solid" && bg.color) return hexLuminance(bg.color) < 145;
      if (bg.type === "gradient") {
        const gradColor = bg.color || bg.start || bg.stops?.[0]?.color;
        return gradColor ? hexLuminance(gradColor) < 145 : true;
      }
      if (bg.type === "image" || bg.image) return true;
    }
    if (Array.isArray(slide?.objects) && slide.objects.some((obj) => obj?.type === "image")) {
      return true;
    }
    const fallbackBg = theme?.previewColors?.bgMid || theme?.previewColors?.bgStart;
    if (fallbackBg) return hexLuminance(fallbackBg) < 145;
    return false;
  };

  const ensureLightPreviewTextColors = (slide, theme) => {
    if (!slide || !Array.isArray(slide.objects)) return;
    const isDark = isDarkPreviewSlide(slide, theme);
    slide.objects.forEach((obj) => {
      if (!obj || obj.type !== "text" || !Array.isArray(obj.text?.paragraphs)) return;
      const role = String(obj?.meta?.textRole || "").toLowerCase();
      const themeRole = String(obj?.meta?.themeRole || "").toLowerCase();
      const isTitle =
        role === "title" ||
        themeRole === "bandtext" ||
        themeRole.includes("bandtext") ||
        themeRole.includes("title");
      const fallbackColor = isDark
        ? (isTitle ? "#ffeea3" : "#f8fafc")
        : (isTitle ? "#7a0f14" : "#1e293b");
      const needsAdjustment = (color) => {
        if (!color) return true;
        const lum = hexLuminance(color);
        return isDark ? lum < 145 : lum > 155;
      };
      obj.text.paragraphs.forEach((paragraph) => {
        if (paragraph?.style?.color?.color && needsAdjustment(paragraph.style.color.color)) {
          paragraph.style.color = { type: "solid", color: fallbackColor, alpha: 1 };
        }
        if (Array.isArray(paragraph?.runs)) {
          paragraph.runs.forEach((run) => {
            if (!run || run.type === "break") return;
            run.style = run.style || {};
            if (needsAdjustment(run.style.color?.color)) {
              run.style.color = { type: "solid", color: fallbackColor, alpha: 1 };
            }
          });
        }
      });
    });
  };

  const renderSingleThemePreview = (preview, theme, themeLink, preservedGlobalHref) => {
    const renderer = window.LevitaProjectionRenderer;
    const monitor = getMonitor();
    if (!preview || !theme || !renderer) return;
    const preferredKind = themePreviewModes[theme.id] || "louvor";
    const rawSlide =
      preferredKind === "biblia"
        ? theme.biblePreviewSlide || theme.previewSlide
        : theme.previewSlide || theme.biblePreviewSlide;
    if (!rawSlide) return;
    const slide = cloneSlideForPreview(rawSlide);
    if (!slide.background) {
      const bgImage =
        preferredKind === "biblia"
          ? theme.bibliaBgImage || theme.louvorBgImage || ""
          : theme.louvorBgImage || theme.bibliaBgImage || "";
      if (bgImage) {
        slide.background = { type: "image", image: bgImage };
      }
    }
    ensureLightPreviewTextColors(slide, theme);
    const hrefCandidate =
      theme.cssHref || theme.themeHref || theme.href || theme.path || "";
    const assetBase =
      theme.basePath ||
      (hrefCandidate
        ? String(hrefCandidate).replace(/\\/g, "/").replace(/\/[^/]+$/, "")
        : "");
    try {
      const payload = {
        template: "slide",
        slide,
        slideSize: { cx: 1280, cy: 720 },
        assetBase,
        skipGlobalThemeLink: true,
        previewCard: true
      };
      if (monitor && typeof monitor.render === "function") {
        monitor.render({
          container: preview,
          payload,
          preview: true,
          staticPreview: true,
          previewCard: true,
          skipGlobalThemeLink: true,
          disableAccessibilityOverlay: true,
          target: `theme-preview:${theme.id}`
        });
      } else {
        preview.innerHTML = "";
        renderer.renderProjection(payload, {
          container: preview,
          preview: true,
          previewCard: true,
          skipGlobalThemeLink: true,
          disableAccessibilityOverlay: true
        });
      }
    } catch (error) {
      // ignore preview failures
    }
    if (themeLink && preservedGlobalHref !== null && themeLink.getAttribute("href") !== preservedGlobalHref) {
      themeLink.setAttribute("href", preservedGlobalHref);
    }
  };

  /**
   * Renderiza as miniaturas ao vivo dos temas sem alterar o `<link id="template-theme-link">` global.
   */
  const renderThemeLivePreviews = (grid) => {
    const root = grid || rootRef;
    if (!root || !window.LevitaProjectionRenderer) return;
    cancelThemePreviewBatch();
    const token = themePreviewToken;
    const themeLink = document.getElementById("template-theme-link");
    const preservedGlobalHref = themeLink ? themeLink.getAttribute("href") : null;
    const previews = Array.from(root.querySelectorAll("[data-preview-live]"));
    const tasks = [];
    for (let i = 0; i < previews.length; i += 1) {
      const preview = previews[i];
      const card = preview.closest("[data-theme-id]");
      const themeId = card ? card.dataset.themeId : preview.dataset.themePreview;
      if (!themeId) continue;
      const theme = settingsState.templates.find((item) => item.id === themeId);
      if (!theme) continue;
      tasks.push({ preview, theme });
    }
    const eagerCount = Math.min(6, tasks.length);
    for (let i = 0; i < eagerCount; i += 1) {
      renderSingleThemePreview(tasks[i].preview, tasks[i].theme, themeLink, preservedGlobalHref);
    }
    themePreviewsRendered = true;
    let cursor = eagerCount;
    const runBatch = () => {
      themePreviewBatchRaf = 0;
      if (token !== themePreviewToken || !rootRef || !root.isConnected) return;
      const end = Math.min(tasks.length, cursor + 4);
      for (; cursor < end; cursor += 1) {
        const task = tasks[cursor];
        if (task.preview.isConnected) {
          renderSingleThemePreview(task.preview, task.theme, themeLink, preservedGlobalHref);
        }
      }
      if (cursor < tasks.length) {
        themePreviewBatchRaf = requestAnimationFrame(runBatch);
      }
    };
    if (cursor < tasks.length) {
      themePreviewBatchRaf = requestAnimationFrame(runBatch);
    }
  };

  const renderSignDisplaySelect = () => {
    const select = rootRef?.querySelector("#sign-display-select");
    if (!select) return;
    const noneLabel = tr("config.signDisplayNone", "Nenhuma (mostrar no cantinho da projeção)");
    const options = [
      `<option value="">${escapeHtml(noneLabel)}</option>`,
      ...settingsState.displays.map((display, index) => {
        const displayId = display.id || `display-${index + 1}`;
        const name = display.name || `Tela ${index + 1}`;
        const sizeLabel = display.width && display.height ? ` (${display.width}x${display.height})` : "";
        return `<option value="${escapeHtml(displayId)}">${escapeHtml(name + sizeLabel)}</option>`;
      })
    ];
    select.innerHTML = options.join("");
    select.value = settingsState.signDisplayId || "";
  };

  const renderDisplayList = () => {
    const list = rootRef?.querySelector("#display-list");
    if (!list) return;

    if (!settingsState.displays.length) {
      list.innerHTML = "<div class=\"text-sm font-medium text-slate-500\">Nenhuma tela encontrada.</div>";
      renderSignDisplaySelect();
      return;
    }

    const selected = new Set(settingsState.selectedDisplayIds);
    list.innerHTML = settingsState.displays
      .map((display, index) => {
        const name = display.name || `Tela ${index + 1}`;
        const sizeLabel =
          display.width && display.height ? ` (${display.width}x${display.height})` : "";
        const scaleLabel =
          display.scaleFactor && Number(display.scaleFactor) !== 1
            ? ` · ${Math.round(Number(display.scaleFactor) * 100)}%`
            : "";
        const label = `${name}${sizeLabel}${scaleLabel}${display.primary ? " — Principal" : ""}`;
        const displayId = display.id || `display-${index + 1}`;
        const checkboxId = `display-${index + 1}`;
        const isChecked = selected.has(displayId);
        return `
          <label for=\"${checkboxId}\" class=\"flex items-center gap-3 px-4 py-3 border border-slate-200 rounded-xl bg-slate-50 hover:bg-white transition-colors cursor-pointer\">
            <input id=\"${checkboxId}\" type=\"checkbox\" class=\"pill-checkbox\" data-display-id=\"${escapeHtml(displayId)}\" ${isChecked ? "checked" : ""} />
            <span class=\"text-sm font-medium text-slate-700\">${escapeHtml(label)}</span>
          </label>
        `;
      })
      .join("");
    renderSignDisplaySelect();
  };

  const loadDisplays = async () => {
    if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.list_displays) {
      settingsState.displays = [
        {
          id: "primary",
          name: "Tela Principal",
          width: 0,
          height: 0,
          primary: true
        }
      ];
      settingsState.selectedDisplayIds = ["primary"];
      renderDisplayList();
      return;
    }

    try {
      const displays = await window.pywebview.api.list_displays();
      settingsState.displays = Array.isArray(displays)
        ? displays.map((display, index) => ({
            ...display,
            id: display.id || `display-${index + 1}`
          }))
        : [];
    } catch (error) {
      settingsState.displays = [];
    }

    let storedIds = [];
    if (window.pywebview && window.pywebview.api && window.pywebview.api.get_display_settings) {
      try {
        const stored = await window.pywebview.api.get_display_settings();
        storedIds = Array.isArray(stored?.selectedDisplayIds) ? stored.selectedDisplayIds : [];
        settingsState.signDisplayId = String(stored?.signDisplayId || "");
      } catch (error) {
        storedIds = [];
      }
    }
    if (!storedIds.length) {
      const stored = readStoredJson("levitaSelectedDisplays", []);
      storedIds = Array.isArray(stored) ? stored : [];
    }
    const availableIds = new Set(settingsState.displays.map((display) => display.id));
    let selectedIds = storedIds.filter((id) => availableIds.has(id));

    if (!selectedIds.length && settingsState.displays.length) {
      selectedIds = [settingsState.displays[settingsState.displays.length - 1].id];
    }

    settingsState.selectedDisplayIds = selectedIds;
    renderDisplayList();
    try {
      localStorage.setItem(
        "levitaSelectedDisplays",
        JSON.stringify(settingsState.selectedDisplayIds)
      );
    } catch (error) {
      // ignore
    }
    if (window.pywebview && window.pywebview.api && window.pywebview.api.set_selected_displays) {
      window.pywebview.api.set_selected_displays(settingsState.selectedDisplayIds);
    }
  };

  const syncTemplates = (app) => {
    if (!app) return;
    settingsState.templates = app.getTemplates();
    settingsState.selectedThemeId = normalizeThemeId(app.getSelectedThemeId());
    renderThemeGrid();
  };

  const syncLouvorMode = (app) => {
    let mode = "slide";
    if (app && typeof app.getLouvorRenderMode === "function") {
      mode = app.getLouvorRenderMode();
    } else {
      mode = readStoredValue("levitaLouvorRenderMode", "slide");
    }
    settingsState.louvorRenderMode = normalizeLouvorMode(mode);
    renderLouvorMode();
  };

  const syncAccessibility = (app) => {
    let next = settingsState.accessibility;
    if (app && typeof app.getAccessibilityState === "function") {
      next = app.getAccessibilityState();
    }
    settingsState.accessibility = normalizeAccessibility(next);
    renderAccessibility();
  };

  const handleThemeSelect = (themeId, app) => {
    if (!themeId) return;
    if (themeId === "custom") {
      if (window.pywebview && window.pywebview.api && window.pywebview.api.open_theme_editor) {
        window.pywebview.api.open_theme_editor();
      } else {
        showSettingsToast(tr("config.themeEditorUnavailable", "Editor de temas indisponível."), "warning");
      }
      return;
    }
    if (app && typeof app.applyProjectionTheme === "function") {
      app.applyProjectionTheme(themeId);
    }
    settingsState.selectedThemeId = normalizeThemeId(themeId);
    updateActiveThemeCard(rootRef?.querySelector("#theme-grid"));
  };

  const handleThemeClick = (event, app) => {
    const previewToggle = event.target.closest("[data-action='toggle-theme-preview-kind']");
    if (previewToggle) {
      event.preventDefault();
      event.stopPropagation();
      const themeId = previewToggle.dataset.themeId;
      const kind = previewToggle.dataset.previewKind;
      if (themeId && (kind === "louvor" || kind === "biblia")) {
        if (themePreviewModes[themeId] === kind) return;
        themePreviewModes[themeId] = kind;
        const card = previewToggle.closest(".theme-card[data-theme-id]");
        if (card) {
          card.querySelectorAll("[data-action='toggle-theme-preview-kind']").forEach((btn) => {
            const isMatch = btn.dataset.previewKind === kind;
            btn.classList.toggle("is-active", isMatch);
            btn.setAttribute("aria-pressed", isMatch ? "true" : "false");
          });
          const theme = settingsState.templates.find((item) => item.id === themeId);
          const preview = card.querySelector("[data-preview-live]");
          if (theme && preview) {
            const themeLink = document.getElementById("template-theme-link");
            const preservedGlobalHref = themeLink ? themeLink.getAttribute("href") : null;
            renderSingleThemePreview(preview, theme, themeLink, preservedGlobalHref);
          }
        }
      }
      return;
    }
    const deleteBtn = event.target.closest("[data-action='delete-theme']");
    if (deleteBtn) {
      event.preventDefault();
      event.stopPropagation();
      const themeId = deleteBtn.dataset.themeId;
      if (themeId) {
        openDeleteThemeModal(themeId);
      }
      return;
    }
    const card = event.target.closest("[data-action='select-theme'], [data-theme-id]");
    if (!card) return;
    handleThemeSelect(card.dataset.themeId, app);
  };

  const handleThemeKeydown = (event, app) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const selectTarget = event.target.closest("[data-action='select-theme']");
    if (!selectTarget || event.target.closest("button, a, input, select")) return;
    event.preventDefault();
    handleThemeSelect(selectTarget.dataset.themeId, app);
  };

  const openDeleteThemeModal = async (themeId) => {
    if (!themeId) return;
    const theme = settingsState.templates.find((item) => item.id === themeId);
    const name = theme?.name || themeId;
    const confirmed = window.LevitaConfirmModal?.confirm
      ? await window.LevitaConfirmModal.confirm({
          title: tr("config.deleteThemeTitle", "Remover tema"),
          message: `Você está prestes a excluir "${name}". Deseja continuar?`,
          confirmLabel: tr("common.delete", "Excluir"),
          cancelLabel: tr("common.cancel", "Cancelar"),
          danger: true
        })
      : false;
    if (!confirmed) return;
    if (!window.pywebview?.api?.delete_template) {
      showSettingsToast("Não foi possível remover o tema.", "error");
      return;
    }
    try {
      const res = await window.pywebview.api.delete_template(themeId);
      if (res && res.status && res.status !== "ok") {
        showSettingsToast(res.message || "Não foi possível remover o tema.", "error");
        return;
      }
      if (window.LevitaApp && typeof window.LevitaApp.refreshTemplates === "function") {
        await window.LevitaApp.refreshTemplates(true);
      }
    } catch (error) {
      showSettingsToast("Não foi possível remover o tema.", "error");
    }
  };

  const handleDisplayChange = (event) => {
    const input = event.target.closest("input[data-display-id]");
    if (!input) return;
    const displayId = input.dataset.displayId;
    if (!displayId) return;
    const set = new Set(settingsState.selectedDisplayIds);
    if (input.checked) {
      set.add(displayId);
    } else {
      set.delete(displayId);
    }
    settingsState.selectedDisplayIds = Array.from(set);
    try {
      localStorage.setItem(
        "levitaSelectedDisplays",
        JSON.stringify(settingsState.selectedDisplayIds)
      );
    } catch (error) {
      // ignore
    }
    if (window.pywebview && window.pywebview.api && window.pywebview.api.set_selected_displays) {
      window.pywebview.api.set_selected_displays(settingsState.selectedDisplayIds);
    }
  };

  const handleLouvorModeSelect = (rawMode, app) => {
    const mode = normalizeLouvorMode(rawMode);
    if (app && typeof app.setLouvorRenderMode === "function") {
      app.setLouvorRenderMode(mode);
    } else {
      try {
        localStorage.setItem("levitaLouvorRenderMode", mode);
      } catch (error) {
        // ignore
      }
      window.dispatchEvent(new CustomEvent("levitaLouvorModeChanged", { detail: { mode } }));
    }
    settingsState.louvorRenderMode = mode;
    renderLouvorMode();
  };

  const handleAccessibilityChange = (event, app) => {
    const target = event?.target;
    if (!target) return;
    const next = { ...settingsState.accessibility };
    if (target.id === "accessibility-enable-toggle") {
      next.enabled = Boolean(target.checked);
    } else if (target.id === "accessibility-sign-pack") {
      next.signPackId = normalizeSignPackId(target.value);
    } else if (target.id === "accessibility-mode") {
      next.mode = String(target.value || "hybrid");
    } else if (target.id === "accessibility-gloss-caption") {
      next.showGlossCaption = Boolean(target.checked);
    } else if (target.id === "accessibility-position") {
      next.position = String(target.value || "bottom-right");
    } else if (target.id === "accessibility-size") {
      next.size = String(target.value || "medium");
    } else if (target.id === "accessibility-shape") {
      next.shape = String(target.value || "rounded");
    } else if (target.id === "accessibility-camera-select") {
      next.cameraDeviceId = String(target.value || "");
    } else if (target.id === "accessibility-camera-mirror") {
      next.cameraMirror = Boolean(target.checked);
    } else if (target.id === "accessibility-bpm") {
      next.bpm = Number(target.value || 60);
    } else if (target.id === "accessibility-max-rate") {
      next.maxRate = Number(target.value || 1.8);
    } else {
      return;
    }
    settingsState.accessibility = normalizeAccessibility(next);
    // Patch only dependent UI nodes instead of rebuilding the entire accessibility panel.
    if (target.id === "accessibility-enable-toggle") {
      const enabled = settingsState.accessibility.enabled;
      const offNote = rootRef?.querySelector("#accessibility-off-note");
      const detailsWrap = rootRef?.querySelector("#accessibility-details-wrap");
      const label = rootRef?.querySelector("#accessibility-enable-label");
      if (offNote) offNote.classList.toggle("hidden", enabled);
      if (detailsWrap) {
        detailsWrap.classList.toggle("hidden", !enabled);
        detailsWrap.setAttribute("aria-hidden", enabled ? "false" : "true");
      }
      if (label) {
        label.textContent = enabled ? tr("common.enabled", "Ativado") : tr("common.disabled", "Desativado");
        label.classList.toggle("is-enabled", enabled);
      }
    } else if (target.id === "accessibility-sign-pack") {
      renderSignPackSelect();
    } else if (target.id === "accessibility-mode") {
      const cameraSection = rootRef?.querySelector("#accessibility-camera-section");
      if (cameraSection) {
        const hideCamera =
          settingsState.accessibility.mode === "pack" || settingsState.accessibility.mode === "track";
        cameraSection.classList.toggle("is-hidden", hideCamera);
        cameraSection.setAttribute("aria-hidden", hideCamera ? "true" : "false");
      }
    } else if (target.id === "accessibility-camera-mirror") {
      const camPreview = rootRef?.querySelector("#accessibility-camera-preview");
      if (camPreview) {
        const mirrored = settingsState.accessibility.cameraMirror !== false;
        camPreview.classList.toggle("accessibility-overlay__camera--mirrored", mirrored);
        camPreview.style.transform = mirrored ? "scaleX(-1)" : "";
      }
    } else if (target.id === "accessibility-bpm" || target.id === "accessibility-max-rate") {
      target.value = String(
        target.id === "accessibility-bpm"
          ? settingsState.accessibility.bpm
          : settingsState.accessibility.maxRate
      );
    }
    if (app && typeof app.setAccessibilityState === "function") {
      app.setAccessibilityState(settingsState.accessibility);
    }
  };

  const handleImport = async (button) => {
    if (!button) return;
    if (
      window.pywebview &&
      window.pywebview.api &&
      window.pywebview.api.open_import_louvores
    ) {
      window.pywebview.api.open_import_louvores();
      return;
    }
    if (window.pywebview && window.pywebview.api && window.pywebview.api.import_louvores) {
      window.pywebview.api.import_louvores();
      return;
    }
    showSettingsToast(
      tr("config.importUnavailable", "Importação disponível apenas no aplicativo desktop."),
      "warning"
    );
  };

  const SETTINGS_TAB_STORAGE_KEY = "levitaSettingsActiveTab";
  const VALID_SETTINGS_TABS = ["projection", "accessibility", "import"];

  /**
   * Gerencia a navegação por abas nos Ajustes (Projeção e Louvores | Língua de Sinais | Sistema e Idioma).
   */
  const bindSettingsTabs = () => {
    if (!rootRef) return;
    const tabButtons = Array.from(rootRef.querySelectorAll("[data-settings-tab]"));
    const tabPanels = Array.from(rootRef.querySelectorAll("[data-settings-panel]"));
    if (!tabButtons.length || !tabPanels.length) return;

    const activateTab = (tabId, persist = true) => {
      const normalized = VALID_SETTINGS_TABS.includes(tabId) ? tabId : "projection";
      activeSettingsTab = normalized;
      tabButtons.forEach((btn) => {
        const isCurrent = btn.getAttribute("data-settings-tab") === normalized;
        btn.classList.toggle("is-active", isCurrent);
        btn.classList.toggle("settings-tab--active", isCurrent);
        btn.setAttribute("aria-selected", isCurrent ? "true" : "false");
      });
      tabPanels.forEach((panel) => {
        const isCurrent = panel.getAttribute("data-settings-panel") === normalized;
        panel.classList.toggle("hidden", !isCurrent);
        panel.classList.toggle("is-active", isCurrent);
      });
      if (persist) {
        try {
          sessionStorage.setItem(SETTINGS_TAB_STORAGE_KEY, normalized);
        } catch (error) {
          // ignore
        }
      }
      if (normalized === "projection" && !themePreviewsRendered) {
        if (pendingTabPreviewRaf) cancelAnimationFrame(pendingTabPreviewRaf);
        pendingTabPreviewRaf = requestAnimationFrame(() => {
          pendingTabPreviewRaf = 0;
          if (rootRef && activeSettingsTab === "projection" && !themePreviewsRendered) {
            renderThemeLivePreviews();
          }
        });
      }
      if (normalized === "accessibility" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("levitaSettingsAccessibilityTabOpen"));
      }
    };

    let initialTab = "projection";
    try {
      const stored = sessionStorage.getItem(SETTINGS_TAB_STORAGE_KEY);
      if (stored && VALID_SETTINGS_TABS.includes(stored)) {
        initialTab = stored;
      }
    } catch (error) {
      initialTab = "projection";
    }
    activateTab(initialTab, false);

    // Event delegation across settings tabs.
    const tabsHost = rootRef.querySelector(".settings-tabs");
    if (tabsHost) {
      addListener(tabsHost, "click", (event) => {
        const btn = event.target?.closest?.("[data-settings-tab]");
        if (!btn) return;
        const nextTab = btn.getAttribute("data-settings-tab") || "projection";
        if (nextTab !== activeSettingsTab) activateTab(nextTab, true);
      });
    }
  };

  const ensureAccessibilityCameraReady = async (app) => {
    const loader = app?.ensureAccessibility || window.LevitaApp?.ensureAccessibility;
    if (typeof loader === "function") {
      try {
        await loader.call(app || window.LevitaApp);
      } catch (error) {
        return null;
      }
    }
    return window.LevitaAccessibilityEngine || null;
  };

  let cameraStreamBound = false;
  const init = ({ root, app }) => {
    rootRef = root;
    cleanupTasks = [];
    cameraStreamBound = false;
    const hadBibleTpl = Boolean(window.LevitaProjectionTemplates?.bible);
    if (typeof app?.ensureBibleTemplate === "function") {
      Promise.resolve(app.ensureBibleTemplate()).then(() => {
        if (!hadBibleTpl && rootRef && activeSettingsTab === "projection" && themePreviewsRendered) {
          const themeLink = document.getElementById("template-theme-link");
          const preservedGlobalHref = themeLink ? themeLink.getAttribute("href") : null;
          settingsState.templates.forEach((theme) => {
            if (theme.previewSlide && themePreviewModes[theme.id] !== "biblia") return;
            const preview = rootRef.querySelector(`[data-theme-id="${CSS.escape(theme.id)}"] [data-preview-live]`);
            if (preview) renderSingleThemePreview(preview, theme, themeLink, preservedGlobalHref);
          });
        }
      }).catch(() => {});
    }
    bindSettingsTabs();
    const signEditor = root.querySelector("#open-sign-editor");
    if (signEditor && window.LevitaSignPoseEditor) {
      cleanupTasks.push(window.LevitaSignPoseEditor.bind(signEditor, {
        getPackId: () => settingsState.accessibility.signPackId,
        onSave: () => loadSignPacks(app)
      }));
    }

    const themeGrid = rootRef.querySelector("#theme-grid");
    if (themeGrid) {
      addListener(themeGrid, "click", (event) => handleThemeClick(event, app));
      addListener(themeGrid, "keydown", (event) => handleThemeKeydown(event, app));
    }

    // Event delegation across the 3 louvor render mode cards.
    const louvorModeGrid = rootRef.querySelector(".louvor-mode-grid");
    if (louvorModeGrid) {
      addListener(louvorModeGrid, "click", (event) => {
        const card = event.target?.closest?.("[data-louvor-mode]");
        if (!card) return;
        handleLouvorModeSelect(card.getAttribute("data-louvor-mode"), app);
      });
    }

    const displayList = rootRef.querySelector("#display-list");
    if (displayList) {
      addListener(displayList, "change", handleDisplayChange);
    }

    const importButton = rootRef.querySelector("#import-louvores");
    if (importButton) {
      addListener(importButton, "click", () => handleImport(importButton));
    }

    const editorButton = rootRef.querySelector("#open-louvor-editor");
    if (editorButton) {
      addListener(editorButton, "click", () => {
        if (window.pywebview && window.pywebview.api && window.pywebview.api.open_louvor_editor) {
          window.pywebview.api.open_louvor_editor();
        }
      });
    }

    const systemFontSelect = rootRef.querySelector("#system-louvor-font");
    if (systemFontSelect) {
      addListener(systemFontSelect, "change", handleSystemParametersChange);
    }

    const systemBibleAnimToggle = rootRef.querySelector("#system-bible-animations");
    if (systemBibleAnimToggle) {
      addListener(systemBibleAnimToggle, "change", handleSystemParametersChange);
    }

    const systemPerfSelect = rootRef.querySelector("#system-performance-mode");
    if (systemPerfSelect) {
      addListener(systemPerfSelect, "change", handleSystemParametersChange);
    }

    const systemAccentInput = rootRef.querySelector("#system-accent-color");
    if (systemAccentInput) {
      addListener(systemAccentInput, "change", () => {
        systemAccentInput.dataset.customized = "1";
        handleSystemParametersChange({ accentColor: systemAccentInput.value });
      });
    }

    const systemAccentReset = rootRef.querySelector("#system-accent-reset");
    if (systemAccentReset) {
      addListener(systemAccentReset, "click", () => {
        if (systemAccentInput) {
          systemAccentInput.dataset.customized = "0";
          systemAccentInput.value = "#990000";
        }
        handleSystemParametersChange({ accentColor: "" });
      });
    }

    const refreshUiButton = rootRef.querySelector("#refresh-ui-button");
    if (refreshUiButton) {
      addListener(refreshUiButton, "click", handleRefreshUi);
    }

    syncTemplates(app);
    syncLouvorMode(app);
    syncSystemParameters();
    syncAccessibility(app);
    loadSignPacks(app);

    addListener(window, "levitaSystemParametersChanged", (event) => {
      settingsState.systemParameters = normalizeSystemParameters(event?.detail || {});
      renderSystemParameters();
    });

    if (app && typeof app.onTemplatesChanged === "function") {
      unsubscribeTemplates = app.onTemplatesChanged(({ templates, selectedThemeId }) => {
        settingsState.templates = templates || [];
        settingsState.selectedThemeId = normalizeThemeId(selectedThemeId);
        renderThemeGrid();
      });
    }

    if (app && typeof app.refreshTemplates === "function") {
      try {
        const maybePromise = app.refreshTemplates(true);
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
      } catch (error) {
        // ignore
      }
    }

    if (app && typeof app.onLouvorRenderModeChanged === "function") {
      unsubscribeLouvorMode = app.onLouvorRenderModeChanged((mode) => {
        settingsState.louvorRenderMode = normalizeLouvorMode(mode);
        renderLouvorMode();
      });
    }

    if (app && typeof app.onAccessibilityChanged === "function") {
      unsubscribeAccessibility = app.onAccessibilityChanged((value) => {
        settingsState.accessibility = normalizeAccessibility(value);
        renderAccessibility();
      });
    }

    // Single delegated change handler for all accessibility controls.
    const accessibilityPanel = rootRef.querySelector("[data-settings-panel='accessibility']");
    if (accessibilityPanel) {
      addListener(accessibilityPanel, "change", (event) => {
        if (event.target?.id === "sign-display-select") return;
        handleAccessibilityChange(event, app);
      });
    }

    // Dedicated Sign Language monitor selector
    const signDisplaySelect = rootRef.querySelector("#sign-display-select");
    if (signDisplaySelect) {
      addListener(signDisplaySelect, "change", async (event) => {
        const val = String(event.target.value || "").trim();
        settingsState.signDisplayId = val;
        if (window.pywebview?.api?.set_sign_display) {
          try {
            await window.pywebview.api.set_sign_display(val);
          } catch (err) {
            console.warn("[LevitaSettings] set_sign_display failed", err);
          }
        }
      });
    }

    // Interpreter camera enumeration & live preview
    const camRefreshBtn = rootRef.querySelector("#accessibility-camera-refresh");
    const camSelect = rootRef.querySelector("#accessibility-camera-select");
    const camStatus = rootRef.querySelector("#accessibility-camera-status");
    const camPreviewWrap = rootRef.querySelector("#accessibility-camera-preview-wrap");
    const camPreview = rootRef.querySelector("#accessibility-camera-preview");

    const updateCameraPreview = (stream) => {
      if (!camPreviewWrap || !camPreview) return;
      if (stream) {
        camPreviewWrap.classList.remove("hidden");
        camPreview.srcObject = stream;
        camPreview.classList.toggle("accessibility-overlay__camera--mirrored", settingsState.accessibility.cameraMirror !== false);
        camPreview.play().catch(() => {});
      } else {
        camPreview.srcObject = null;
        camPreviewWrap.classList.add("hidden");
      }
    };

    const refreshCameraList = async () => {
      const engine = window.LevitaAccessibilityEngine;
      if (!engine || !camSelect) return;
      const cameras = await engine.listCameras();
      const defaultOpt = `<option value="">${escapeHtml(tr("config.cameraDefault", "Câmera padrão do computador"))}</option>`;
      camSelect.innerHTML =
        defaultOpt +
        cameras
          .map((cam) => `<option value="${escapeHtml(cam.deviceId)}">${escapeHtml(cam.label)}</option>`)
          .join("");
      if (settingsState.accessibility.cameraDeviceId) {
        camSelect.value = settingsState.accessibility.cameraDeviceId;
      }
      if (camStatus) {
        camStatus.textContent = cameras.length
          ? `${cameras.length} câmera(s)`
          : tr("config.cameraNoDevice", "Nenhuma câmera detectada.");
      }
    };

    // Interface Language selector (app/locales/*.json)
    const localeSelect = rootRef.querySelector("#ui-locale-select");
    const populateLocales = () => {
      if (!localeSelect || !window.LevitaI18n) return;
      const locales = window.LevitaI18n.getAvailableLocales();
      const activeCode = window.LevitaI18n.getLocale();
      localeSelect.innerHTML = locales
        .map(
          (item) =>
            `<option value="${escapeHtml(item.code)}" ${item.code === activeCode ? "selected" : ""}>${escapeHtml(item.nativeName || item.name || item.code)}</option>`
        )
        .join("");
      localeSelect.value = activeCode;
    };
    populateLocales();
    if (localeSelect && window.LevitaI18n) {
      addListener(localeSelect, "change", async (event) => {
        const code = String(event.target.value || "pt-BR");
        await window.LevitaI18n.setLocale(code);
      });
      if (typeof window.LevitaI18n.onChange === "function") {
        const unsubI18n = window.LevitaI18n.onChange(() => {
          populateLocales();
          renderSystemParameters();
          renderAccessibility();
          renderSignDisplaySelect();
          refreshCameraList();
        });
        cleanupTasks.push(unsubI18n);
      }
    }

    // Import multi-language Bible button
    const importBibleBtn = rootRef.querySelector("#import-bible-btn");
    const importBibleStatus = rootRef.querySelector("#import-bible-status");
    if (importBibleBtn) {
      addListener(importBibleBtn, "click", async () => {
        const api = window.pywebview?.api;
        if (!api || typeof api.select_bible_file !== "function" || typeof api.import_bible !== "function") {
          if (importBibleStatus) {
            importBibleStatus.className = "text-xs font-semibold text-red-600 mt-2";
            importBibleStatus.textContent = tr(
              "biblia.importBibleDesktopOnly",
              "Importação disponível apenas no aplicativo desktop."
            );
            importBibleStatus.classList.remove("hidden");
          }
          return;
        }
        const errorMessage = tr("biblia.importBibleError", "Não foi possível importar o arquivo da Bíblia.");
        importBibleBtn.disabled = true;
        try {
          const filePath = await api.select_bible_file();
          if (!filePath) return;
          importBibleBtn.setAttribute("aria-busy", "true");
          importBibleBtn.textContent = tr("biblia.importBibleProgress", "Importando…");
          const result = await api.import_bible(filePath, "", "");
          if (importBibleStatus) {
            importBibleStatus.classList.remove("hidden");
            if (result?.status === "ok") {
              importBibleStatus.className = "text-xs font-semibold text-emerald-700 mt-2";
              importBibleStatus.textContent = `${tr("biblia.importBibleSuccess", "Bíblia importada!")} (${result.label} — ${result.bookCount} livros)`;
            } else {
              importBibleStatus.className = "text-xs font-semibold text-red-600 mt-2";
              importBibleStatus.textContent = result?.message || errorMessage;
            }
          }
        } catch (error) {
          if (importBibleStatus) {
            importBibleStatus.classList.remove("hidden");
            importBibleStatus.className = "text-xs font-semibold text-red-600 mt-2";
            importBibleStatus.textContent = errorMessage;
          }
        } finally {
          importBibleBtn.disabled = false;
          importBibleBtn.removeAttribute("aria-busy");
          importBibleBtn.textContent = tr("config.importBibleButton", "Importar Bíblia");
        }
      });
    }

    const bindCameraHub = async () => {
      const engine = await ensureAccessibilityCameraReady(app);
      if (!engine || !rootRef || cameraStreamBound) return;
      cameraStreamBound = true;
      const unsubCam = engine.cameraHub.onStreamChange(updateCameraPreview);
      cleanupTasks.push(unsubCam);
      updateCameraPreview(engine.cameraHub.getActiveStream());
      refreshCameraList();
    };
    if (window.LevitaAccessibilityEngine || activeSettingsTab === "accessibility" || settingsState.accessibility.enabled) {
      bindCameraHub();
    }
    addListener(window, "levitaSettingsAccessibilityTabOpen", () => {
      bindCameraHub();
    });
    if (camRefreshBtn) {
      addListener(camRefreshBtn, "click", async () => {
        const engine = await ensureAccessibilityCameraReady(app);
        if (engine) {
          if (!cameraStreamBound) await bindCameraHub();
          await engine.startCamera(settingsState.accessibility.cameraDeviceId || "");
          await refreshCameraList();
        }
      });
    }

    loadDisplays();
  };

  const cleanup = () => {
    cancelThemePreviewBatch();
    if (pendingTabPreviewRaf) {
      cancelAnimationFrame(pendingTabPreviewRaf);
      pendingTabPreviewRaf = 0;
    }
    const monitor = getMonitor();
    if (rootRef && monitor && typeof monitor.clear === "function") {
      rootRef.querySelectorAll(".theme-preview").forEach((el) => monitor.clear(el));
    }
    const camPreview = rootRef?.querySelector("#accessibility-camera-preview");
    if (camPreview) camPreview.srcObject = null;
    cleanupTasks.forEach((task) => task());
    cleanupTasks = [];
    if (unsubscribeTemplates) {
      unsubscribeTemplates();
      unsubscribeTemplates = null;
    }
    if (unsubscribeLouvorMode) {
      unsubscribeLouvorMode();
      unsubscribeLouvorMode = null;
    }
    if (unsubscribeAccessibility) {
      unsubscribeAccessibility();
      unsubscribeAccessibility = null;
    }
    lastThemeGridSig = "";
    lastFontOptionsSig = "";
    themePreviewsRendered = false;
    rootRef = null;
  };

  window.LevitaPages = window.LevitaPages || {};
  window.LevitaPages.configuracoes = { init, cleanup };
})();
