/**
 * Recursos guiados do Editor de Louvores:
 *  - Seletor de Fundo / Template em 1 clique (slide atual, louvor inteiro ou coleção inteira)
 *  - Criador guiado de Novo Louvor (título, fundo inicial e letra opcional)
 *  - Editor rápido de letra (colar/escrever versos separados por linha em branco)
 *
 * Mantém o código modular fora do arquivo principal `editor_louvores.js` e respeita
 * alvos grandes de toque e legibilidade por padrão em PC e celular.
 */
(() => {
  "use strict";

  const COLOR_PRESETS = [
    { name: "Azul Profundo", color: "#0b1f34" },
    { name: "Azul Maranata", color: "#1e3a5f" },
    { name: "Petróleo", color: "#1b333c" },
    { name: "Vinho Escuro", color: "#4a0e17" },
    { name: "Grafite", color: "#1f2937" },
    { name: "Preto", color: "#000000" },
  ];

  const getBridge = () => window.LevitaEditorStudioBridge || null;

  const esc = (str) =>
    String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const splitVerses = (rawText) =>
    String(rawText || "")
      .replace(/\r/g, "")
      .split(/\n\s*\n+/)
      .map((chunk) =>
        chunk
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .join("\n")
      )
      .filter(Boolean);

  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("read_failed"));
      reader.readAsDataURL(blob);
    });

  const urlToDataUrl = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return blobToDataUrl(await res.blob());
  };

  const resolveTemplateBgImage = (tpl) => {
    if (!tpl || !tpl.louvorBgImage) return "";
    const raw = String(tpl.louvorBgImage).trim();
    if (!raw) return "";
    if (/^(?:data:|https?:|levita:)/i.test(raw)) return raw;
    const base = String(tpl.assetBase || tpl.basePath || "");
    if (!base) return raw;
    return `${base.replace(/\/+$/, "")}/${raw.replace(/^\/+/, "")}`;
  };

  const applyTemplateThumbStyle = (el, tpl) => {
    if (!el) return;
    const imgUrl = resolveTemplateBgImage(tpl);
    if (imgUrl) {
      el.style.backgroundImage = `url("${imgUrl.replace(/"/g, '\\"')}")`;
      el.style.backgroundSize = "cover";
      el.style.backgroundPosition = "center";
      return;
    }
    const c = (tpl && tpl.previewColors) || {};
    const s = c.bgStart || "#1e3a5f";
    const m = c.bgMid || s;
    const e = c.bgEnd || "#0b1f34";
    el.style.background = `linear-gradient(135deg, ${s}, ${m} 55%, ${e})`;
  };

  const buildBackgroundFromTemplate = async (tpl) => {
    if (!tpl) return { type: "solid", color: "#0b1f34", alpha: 1, customBg: true };
    const imgUrl = resolveTemplateBgImage(tpl);
    if (imgUrl) {
      try {
        const dataUrl = imgUrl.startsWith("data:") ? imgUrl : await urlToDataUrl(imgUrl);
        return { type: "image", image: dataUrl, customBg: true, templateId: tpl.id || "" };
      } catch {
        // Fallback seguro para cor do tema caso a imagem não possa ser lida.
      }
    }
    const c = tpl.previewColors || {};
    return {
      type: "solid",
      color: c.bgMid || c.bgStart || "#0b1f34",
      alpha: 1,
      customBg: true,
      templateId: tpl.id || "",
    };
  };

  let cachedTemplates = null;
  const loadTemplatesSafe = async () => {
    if (Array.isArray(cachedTemplates) && cachedTemplates.length) return cachedTemplates;
    const api = window.pywebview && window.pywebview.api;
    if (!api || typeof api.list_templates !== "function") return [];
    try {
      const list = await api.list_templates();
      cachedTemplates = Array.isArray(list) ? list : [];
    } catch {
      cachedTemplates = [];
    }
    return cachedTemplates;
  };

  const closeMobileDrawerIfOpen = () => {
    if (window.matchMedia && window.matchMedia("(max-width: 900px)").matches) {
      const closeBtn = document.querySelector(".editor-drawer-close");
      if (closeBtn) closeBtn.click();
    }
  };

  const closeDialogSafe = (dlg) => {
    if (!dlg) return;
    if (typeof dlg.close === "function" && dlg.open) dlg.close();
    else dlg.removeAttribute("open");
  };

  const openDialogSafe = (dlg) => {
    if (!dlg) return;
    if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
    else dlg.setAttribute("open", "");
  };

  const ensureDialog = (id, title, bodyHtml) => {
    let dlg = document.getElementById(id);
    if (dlg) return dlg;
    dlg = document.createElement("dialog");
    dlg.id = id;
    dlg.className = "studio-modal";
    dlg.setAttribute("aria-labelledby", `${id}-title`);
    dlg.innerHTML = `
      <div class="studio-modal__card">
        <div class="studio-modal__header">
          <h2 id="${id}-title" class="studio-modal__title">${esc(title)}</h2>
          <button type="button" class="studio-modal__close" data-studio-close aria-label="Fechar">×</button>
        </div>
        <div class="studio-modal__body">${bodyHtml}</div>
      </div>
    `;
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg || e.target.closest("[data-studio-close]")) closeDialogSafe(dlg);
    });
    document.body.appendChild(dlg);
    return dlg;
  };

  // ============================================================================
  // 1. Modal Fundo e Template (slide atual / louvor inteiro / coleção inteira)
  // ============================================================================
  const openBgModal = async () => {
    const bridge = getBridge();
    if (!bridge) return;
    const stateInfo = bridge.getState();
    if (!stateInfo.hasSong) {
      bridge.toast("Abra ou crie um louvor primeiro para definir o fundo.", "error");
      return;
    }

    const dlg = ensureDialog(
      "editor-bg-modal",
      "Fundo e Template",
      `
        <p class="studio-modal__hint">
          Escolha um template pronto, uma cor ou uma imagem. Você pode aplicar só neste slide, neste louvor inteiro ou em <strong>todos os louvores da coleção</strong> de uma só vez.
        </p>
        <div class="studio-section-label">Templates prontos</div>
        <div id="studio-bg-templates" class="studio-tpl-grid"></div>
        <div class="studio-section-label">Cores rápidas</div>
        <div class="studio-color-presets" id="studio-bg-colors">
          ${COLOR_PRESETS.map(
            (p) =>
              `<button type="button" class="studio-color-btn" data-color="${p.color}" title="${esc(p.name)}">
                <span class="studio-color-dot" style="background:${p.color}"></span>
                <span>${esc(p.name)}</span>
              </button>`
          ).join("")}
          <label class="studio-color-btn studio-color-btn--picker" title="Escolher outra cor">
            <input type="color" id="studio-bg-custom-color" value="#0b1f34" />
            <span>Outra cor</span>
          </label>
        </div>
        <div class="studio-section-label">Imagem própria</div>
        <div class="studio-upload-row">
          <button type="button" class="studio-btn studio-btn--secondary" id="studio-bg-upload-btn">
            <i class="ph-bold ph-image"></i><span>Escolher imagem (JPG / PNG / WebP)</span>
          </button>
          <input type="file" id="studio-bg-file" accept="image/*" class="hidden" />
          <span id="studio-bg-selected-label" class="studio-selected-label">Nenhum fundo selecionado ainda.</span>
        </div>
        <div class="studio-modal__actions">
          <button type="button" class="studio-btn studio-btn--secondary" data-bg-scope="slide" disabled>
            Neste slide
          </button>
          <button type="button" class="studio-btn studio-btn--primary" data-bg-scope="song" disabled>
            Todos os slides deste louvor
          </button>
          <button type="button" class="studio-btn studio-btn--accent" data-bg-scope="collection" disabled>
            Todos os louvores desta coleção
          </button>
        </div>
      `
    );

    let chosenBg = null;
    let chosenLabel = "";
    let selectionSeq = 0;
    const selectedLabel = dlg.querySelector("#studio-bg-selected-label");
    const scopeBtns = Array.from(dlg.querySelectorAll("[data-bg-scope]"));
    const tplGrid = dlg.querySelector("#studio-bg-templates");
    const colBtn = dlg.querySelector('[data-bg-scope="collection"]');
    const curColName = stateInfo.collectionName || stateInfo.collectionId || "";
    const colCount = Number(stateInfo.collectionSongCount || 0);
    selectedLabel.textContent = "Nenhum fundo selecionado ainda.";
    dlg.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
    scopeBtns.forEach((b) => { b.disabled = true; });
    tplGrid.innerHTML = `<div class="studio-modal__hint">Carregando templates...</div>`;
    openDialogSafe(dlg);

    if (colBtn) {
      colBtn.disabled = true;
      colBtn.textContent =
        colCount > 1
          ? `Toda a coleção (${colCount} louvores)`
          : "Todos os louvores desta coleção";
      colBtn.title = curColName ? `Coleção: ${curColName}` : "";
    }

    const setChosen = (bg, label, activeEl) => {
      chosenBg = bg;
      chosenLabel = label;
      selectedLabel.textContent = `Selecionado: ${label}`;
      dlg.querySelectorAll(".is-selected").forEach((n) => n.classList.remove("is-selected"));
      if (activeEl) activeEl.classList.add("is-selected");
      scopeBtns.forEach((btn) => {
        if (btn.dataset.bgScope === "collection") {
          btn.disabled = !chosenBg || colCount < 1 || !stateInfo.collectionId;
        } else {
          btn.disabled = !chosenBg;
        }
      });
    };

    const templates = await loadTemplatesSafe();
    if (!templates.length) {
      tplGrid.innerHTML = `<div class="studio-modal__hint">Nenhum template salvo encontrado. Use uma cor ou imagem abaixo.</div>`;
    } else {
      tplGrid.innerHTML = templates
        .map(
          (tpl) => `
            <button type="button" class="studio-tpl-card" data-tpl-id="${esc(tpl.id)}">
              <div class="studio-tpl-card__thumb"></div>
              <span class="studio-tpl-card__name">${esc(tpl.name || tpl.id)}</span>
            </button>
          `
        )
        .join("");
      tplGrid.querySelectorAll("[data-tpl-id]").forEach((btn) => {
        const tpl = templates.find((t) => String(t.id) === btn.dataset.tplId);
        if (tpl) applyTemplateThumbStyle(btn.querySelector(".studio-tpl-card__thumb"), tpl);
        btn.addEventListener("click", async () => {
          if (!tpl) return;
          const seq = ++selectionSeq;
          selectedLabel.textContent = `Preparando "${tpl.name || tpl.id}"...`;
          const bg = await buildBackgroundFromTemplate(tpl);
          if (seq !== selectionSeq) return;
          setChosen(bg, `Template "${tpl.name || tpl.id}"`, btn);
        });
      });
    }

    dlg.querySelectorAll("#studio-bg-colors [data-color]").forEach((btn) => {
      btn.onclick = () => {
        selectionSeq += 1;
        const hex = btn.dataset.color;
        setChosen({ type: "solid", color: hex, alpha: 1, customBg: true }, `Cor ${hex}`, btn);
      };
    });

    const colorInput = dlg.querySelector("#studio-bg-custom-color");
    colorInput.oninput = () => {
      selectionSeq += 1;
      const hex = colorInput.value;
      setChosen(
        { type: "solid", color: hex, alpha: 1, customBg: true },
        `Cor ${hex}`,
        colorInput.closest(".studio-color-btn")
      );
    };

    const fileInput = dlg.querySelector("#studio-bg-file");
    dlg.querySelector("#studio-bg-upload-btn").onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const seq = ++selectionSeq;
      try {
        const dataUrl = await blobToDataUrl(file);
        if (seq !== selectionSeq) return;
        setChosen({ type: "image", image: dataUrl, customBg: true }, `Imagem "${file.name}"`, null);
      } catch {
        if (seq === selectionSeq) bridge.toast("Não foi possível ler a imagem selecionada.", "error");
      }
      fileInput.value = "";
    };

    scopeBtns.forEach((btn) => {
      btn.onclick = async () => {
        if (!chosenBg) return;
        const scope = btn.dataset.bgScope;
        if (scope === "collection") {
          // Fecha o <dialog> antes do confirm (evita que o backdrop comum fique atrás do top-layer).
          closeDialogSafe(dlg);
          const ok = await window.LevitaConfirmModal.confirm({
            title: "Aplicar fundo na coleção inteira?",
            message: `Isso vai definir "${chosenLabel}" como fundo de todos os ${colCount} louvores de "${curColName}". As letras, títulos e marcações BIS serão preservados.`,
            confirmLabel: `Aplicar em ${colCount} louvores`,
            cancelLabel: "Cancelar",
          });
          if (!ok) {
            openDialogSafe(dlg);
            return;
          }
          await bridge.batchApplyBackgroundToCollection(chosenBg, chosenLabel);
          return;
        }
        bridge.applyBackground(chosenBg, scope);
        closeDialogSafe(dlg);
        bridge.toast(
          scope === "song"
            ? `Fundo "${chosenLabel}" aplicado em todos os slides! Clique em Salvar.`
            : `Fundo "${chosenLabel}" aplicado neste slide! Clique em Salvar.`
        );
      };
    });
  };

  // ============================================================================
  // 2. Modal Escrever / Colar Letra (cria slides LETRA prontos, zero confusão)
  // ============================================================================
  const openQuickLyricsModal = () => {
    const bridge = getBridge();
    if (!bridge) return;
    if (!bridge.getState().hasSong) {
      bridge.toast("Abra ou crie um louvor primeiro para escrever a letra.", "error");
      return;
    }

    const dlg = ensureDialog(
      "editor-quick-lyrics-modal",
      "Escrever ou colar letra",
      `
        <p class="studio-modal__hint">
          Digite ou cole a letra abaixo. <strong>Deixe uma linha em branco</strong> entre cada slide. Cada trecho vira automaticamente uma caixa marcada como <strong>LETRA</strong> (centralizada e pronta para projetar).
        </p>
        <textarea id="studio-lyrics-text" class="studio-textarea" rows="10" placeholder="Pai, mais uma vez estou aqui,&#10;tão dependente do teu amor&#10;&#10;É na tua presença que eu sou fortalecido;&#10;Descansar em tua provisão é o que eu preciso."></textarea>
        <div class="studio-lyrics-meta">
          <span id="studio-lyrics-count">0 slides serão gerados</span>
        </div>
        <div class="studio-modal__actions">
          <button type="button" class="studio-btn studio-btn--secondary" data-lyrics-mode="append" disabled>
            Adicionar ao final
          </button>
          <button type="button" class="studio-btn studio-btn--primary" data-lyrics-mode="replace" disabled>
            Substituir slides de letra
          </button>
        </div>
      `
    );

    const ta = dlg.querySelector("#studio-lyrics-text");
    const countEl = dlg.querySelector("#studio-lyrics-count");
    const actionBtns = Array.from(dlg.querySelectorAll("[data-lyrics-mode]"));
    ta.value = "";
    const updateCount = () => {
      const verses = splitVerses(ta.value);
      countEl.textContent =
        verses.length === 1
          ? "1 slide será gerado"
          : `${verses.length} slides serão gerados`;
      actionBtns.forEach((b) => {
        b.disabled = verses.length === 0;
      });
    };
    ta.oninput = updateCount;
    updateCount();

    actionBtns.forEach((btn) => {
      btn.onclick = () => {
        const verses = splitVerses(ta.value);
        if (!verses.length) return;
        const mode = btn.dataset.lyricsMode;
        bridge.applyQuickLyrics(verses, mode);
        closeDialogSafe(dlg);
        bridge.toast(
          mode === "replace"
            ? `${verses.length} slide(s) de letra criados! Clique em Salvar.`
            : `${verses.length} slide(s) adicionados ao final! Clique em Salvar.`
        );
      };
    });

    openDialogSafe(dlg);
    setTimeout(() => ta.focus(), 40);
  };

  // ============================================================================
  // 3. Modal Guiado: Novo Louvor (Título + Fundo + Letra opcional)
  // ============================================================================
  const openNewSongModal = async ({ skipDirtyCheck = false } = {}) => {
    const bridge = getBridge();
    if (!bridge) return false;
    if (!skipDirtyCheck && !(await bridge.confirmDiscardIfDirty())) return true;

    const dlg = ensureDialog(
      "editor-new-song-modal",
      "Novo louvor",
      `
        <label class="studio-field">
          <span class="studio-field__label">Título do louvor <small>(aparece no topo e na busca — não vira letra)</small></span>
          <input id="studio-new-title" type="text" class="studio-input" placeholder="Ex.: Grandioso És Tu" />
        </label>
        <div class="studio-field">
          <span class="studio-field__label">Fundo inicial <small>(opcional — já aplica em todos os slides)</small></span>
          <select id="studio-new-template" class="studio-input"></select>
        </div>
        <label class="studio-field">
          <span class="studio-field__label">Letra inicial <small>(opcional — separe cada slide com 1 linha em branco)</small></span>
          <textarea id="studio-new-lyrics" class="studio-textarea" rows="7" placeholder="Cole a letra aqui (ou deixe em branco para montar direto no slide)."></textarea>
        </label>
        <div class="studio-lyrics-meta">
          <span id="studio-new-count">Criará 1 slide pronto com TÍTULO + caixa de LETRA</span>
        </div>
        <div id="studio-new-error" class="studio-error hidden"></div>
        <div class="studio-modal__actions">
          <button type="button" class="studio-btn studio-btn--secondary" data-studio-close>Cancelar</button>
          <button type="button" class="studio-btn studio-btn--primary" id="studio-new-submit">Criar louvor</button>
        </div>
      `
    );

    const titleEl = dlg.querySelector("#studio-new-title");
    const tplEl = dlg.querySelector("#studio-new-template");
    const lyricsEl = dlg.querySelector("#studio-new-lyrics");
    const countEl = dlg.querySelector("#studio-new-count");
    const errEl = dlg.querySelector("#studio-new-error");
    const submitBtn = dlg.querySelector("#studio-new-submit");

    titleEl.value = "";
    lyricsEl.value = "";
    errEl.classList.add("hidden");
    submitBtn.disabled = false;

    const templates = await loadTemplatesSafe();
    tplEl.innerHTML =
      `<option value="__default__">Azul Escuro Padrão</option>` +
      templates
        .map((t) => `<option value="${esc(t.id)}">${esc(t.name || t.id)}</option>`)
        .join("");

    const updateCount = () => {
      const verses = splitVerses(lyricsEl.value);
      countEl.textContent = verses.length
        ? `Criará ${verses.length} slide(s) já com TÍTULO no 1º slide e caixas marcadas como LETRA`
        : "Criará 1 slide pronto com TÍTULO + caixa de LETRA para você digitar";
    };
    lyricsEl.oninput = updateCount;
    updateCount();

    const submit = async () => {
      const title = String(titleEl.value || "").trim();
      if (!title) {
        errEl.textContent = "Informe o título do louvor.";
        errEl.classList.remove("hidden");
        titleEl.focus();
        return;
      }
      errEl.classList.add("hidden");
      submitBtn.disabled = true;
      submitBtn.textContent = "Criando...";
      try {
        const tplId = tplEl.value;
        const tpl = tplId !== "__default__" ? templates.find((t) => String(t.id) === tplId) : null;
        const bg = tpl
          ? await buildBackgroundFromTemplate(tpl)
          : { type: "solid", color: "#0b1f34", alpha: 1, customBg: true };
        const verses = splitVerses(lyricsEl.value);
        const ok = await bridge.createGuidedSong({ title, verses, background: bg });
        if (ok) {
          closeDialogSafe(dlg);
          closeMobileDrawerIfOpen();
        }
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Criar louvor";
      }
    };

    submitBtn.onclick = submit;
    titleEl.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    };

    openDialogSafe(dlg);
    setTimeout(() => titleEl.focus(), 40);
    return true;
  };

  window.LevitaEditorStudio = {
    openBgModal,
    openQuickLyricsModal,
    openNewSongModal,
  };

  document.addEventListener("DOMContentLoaded", () => {
    const bgBtn = document.getElementById("editor-bg-btn");
    if (bgBtn) bgBtn.addEventListener("click", openBgModal);
    const lyricsBtn = document.getElementById("editor-quick-lyrics-btn");
    if (lyricsBtn) lyricsBtn.addEventListener("click", openQuickLyricsModal);
  });
})();
