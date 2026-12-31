(() => {
  const tr = (key, fallback) => window.LevitaI18n?.t(`signEditor.${key}`, fallback) || fallback;
  const escape = (text) => window.LevitaShared.escapeHtml(text);
  const label = (key, fallback) => escape(tr(key, fallback));
  const joints = {
    head: ["head", "Cabeça"], neck: ["neck", "Pescoço"],
    lShoulder: ["leftShoulder", "Ombro à esquerda"], rShoulder: ["rightShoulder", "Ombro à direita"],
    lElbow: ["leftElbow", "Cotovelo à esquerda"], rElbow: ["rightElbow", "Cotovelo à direita"],
    lWrist: ["leftHand", "Mão à esquerda"], rWrist: ["rightHand", "Mão à direita"]
  };
  const shapes = {
    open: "Aberta", flat: "Plana", edge: "De lado", rest: "Relaxada", fist: "Fechada",
    point: "Indicador estendido", d: "D", victory: "V", u: "U", w: "W", k: "K", l: "L", y: "Y",
    ily: "ILY", claw: "Garra", cup: "Curvada", heart: "Coração", pinch: "Pinça", ok: "Anel"
  };
  const expressions = {
    neutral: "Neutra", joy: "Alegria", peace: "Serenidade", solemn: "Solene",
    prayer: "Oração", reverence: "Reverência", awe: "Admiração", love: "Afeto",
    hope: "Esperança", gratitude: "Gratidão", smile: "Sorriso"
  };
  const editFraming = { x: 0.5, y: 0.57, zoom: 0.82 };
  const JOINT_KEYS = Object.keys(joints);
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  // Shallow pose copy avoids JSON.parse/stringify churn on reset/add frame.
  const copy = (value) => {
    if (!value || typeof value !== "object") return value;
    const out = { ...value };
    for (let i = 0; i < JOINT_KEYS.length; i += 1) {
      const k = JOINT_KEYS[i];
      const pt = out[k];
      if (Array.isArray(pt)) out[k] = pt.slice();
      else if (pt && typeof pt === "object") out[k] = { ...pt };
    }
    return out;
  };

  const mount = (button, { getPackId, onSave }) => {
    let engine = null;
    let modal = null;
    let canvas = null;
    let context = null;
    let stage = null;
    let timeline = null;
    let selector = null;
    let tokenInput = null;
    let duration = null;
    let time = null;
    let properties = [];
    let handles = [];
    let fieldset = null;
    let statusEl = null;
    let previewBtn = null;
    let addBtn = null;
    let removeBtn = null;
    let packLabelEl = null;
    let areaX = 0;
    let areaY = 0;
    let areaW = 1;
    let areaH = 1;
    let disposed = false;

    const option = (value, name) => new Option(name, value);
    let packId = "";
    let signs = {};
    let original = "";
    let frames = [];
    let selected = 0;
    let dirty = false;
    let animation = null;
    let drawRafId = 0;
    let dragging = null;
    let confirmOpen = false;

    const get = (selectorStr) => modal.querySelector(selectorStr);

    const status = (message, error = false) => {
      if (!statusEl) return;
      statusEl.textContent = message;
      statusEl.classList.toggle("is-error", error);
    };
    const frame = () => frames[selected];

    const flushDraw = () => {
      drawRafId = 0;
      if (disposed || !context || !engine) return;
      const current = frame();
      if (!current) return;
      const size = engine.POSE_CANVAS_SIZE;
      engine.renderPoseFrame(context, size, size, current, current, 0, { framing: editFraming });
      for (let i = 0; i < handles.length; i += 1) {
        const handle = handles[i];
        const [px, py] = current[handle.dataset.joint];
        handle.style.left = `${(0.5 + editFraming.zoom * (areaX + px * areaW - editFraming.x)) * 100}%`;
        handle.style.top = `${(0.5 + editFraming.zoom * (areaY + py * areaH - editFraming.y)) * 100}%`;
      }
    };

    const draw = () => {
      if (disposed || !context || !engine) return;
      flushDraw();
    };

    const scheduleDraw = () => {
      if (disposed || drawRafId) return;
      if (typeof requestAnimationFrame === "function") {
        drawRafId = requestAnimationFrame(flushDraw);
      } else {
        flushDraw();
      }
    };

    const cancelDraw = () => {
      if (drawRafId) {
        cancelAnimationFrame(drawRafId);
        drawRafId = 0;
      }
    };

    const stopPreview = () => {
      if (animation !== null) cancelAnimationFrame(animation);
      animation = null;
      cancelDraw();
      if (stage) delete stage.dataset.playing;
      if (previewBtn) previewBtn.textContent = tr("preview", "Reproduzir prévia");
      draw();
    };

    const syncTimeline = () => {
      if (!timeline) return;
      if (timeline.children.length === frames.length) {
        for (let i = 0; i < frames.length; i += 1) {
          const tab = timeline.children[i];
          const text = `${Math.round(frames[i].t * 100)}%`;
          if (tab.textContent !== text) tab.textContent = text;
          tab.dataset.frame = String(i);
          tab.setAttribute("aria-pressed", String(i === selected));
        }
        return;
      }
      const frag = document.createDocumentFragment();
      for (let i = 0; i < frames.length; i += 1) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.dataset.frame = String(i);
        tab.className = "sign-editor__button";
        tab.textContent = `${Math.round(frames[i].t * 100)}%`;
        tab.setAttribute("aria-pressed", String(i === selected));
        frag.appendChild(tab);
      }
      timeline.replaceChildren(frag);
    };

    const syncForm = () => {
      if (!time) return;
      time.value = String(Math.round(frame().t * 10000) / 100);
      time.min = selected > 0 ? String(frames[selected - 1].t * 100) : "0";
      time.max = selected < frames.length - 1 ? String(frames[selected + 1].t * 100) : "100";
      for (const input of properties) {
        const value = String(frame()[input.dataset.property] ?? "");
        if (input.tagName === "SELECT" && !Array.from(input.options).some((item) => item.value === value)) {
          input.add(option(value, value));
        }
        input.value = value;
      }
      syncTimeline();
      removeBtn.disabled = frames.length <= 1;
      addBtn.disabled = frames.length >= 64;
      draw();
    };

    const markDirty = () => {
      dirty = true;
      status(tr("unsaved", "Alterações por salvar."));
    };
    const confirmInTopLayer = ({ title, message, confirmLabel, cancelLabel }) => new Promise((resolve) => {
      const dialog = document.createElement("dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.style.cssText = "border:none;padding:0;margin:0;max-width:none;max-height:none;width:100vw;height:100vh;background:transparent;";
      const backdrop = document.createElement("div");
      backdrop.className = "levita-confirm-backdrop is-open";
      backdrop.style.position = "fixed";
      backdrop.innerHTML = `
        <div class="levita-confirm-dialog" role="document">
          <div class="levita-confirm-header">
            <div class="levita-confirm-icon levita-confirm-icon--danger" aria-hidden="true"><i class="ph-bold ph-warning-circle"></i></div>
            <div>
              <h3 class="levita-confirm-title"></h3>
              <p class="levita-confirm-message"></p>
            </div>
          </div>
          <div class="levita-confirm-actions">
            <button type="button" class="levita-confirm-btn levita-confirm-btn--cancel"></button>
            <button type="button" class="levita-confirm-btn levita-confirm-btn--danger"></button>
          </div>
        </div>
      `;
      backdrop.querySelector(".levita-confirm-title").textContent = title;
      backdrop.querySelector(".levita-confirm-message").textContent = message;
      const cancelBtn = backdrop.querySelector(".levita-confirm-btn--cancel");
      const confirmBtn = backdrop.querySelector(".levita-confirm-btn--danger");
      cancelBtn.textContent = cancelLabel;
      confirmBtn.textContent = confirmLabel;
      dialog.appendChild(backdrop);
      modal.appendChild(dialog);
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(Boolean(result));
      };
      cancelBtn.addEventListener("click", () => finish(false));
      confirmBtn.addEventListener("click", () => finish(true));
      backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) finish(false); });
      dialog.addEventListener("cancel", (ev) => { ev.preventDefault(); finish(false); });
      dialog.showModal();
      cancelBtn.focus();
    });
    const canDiscard = async () => {
      if (!dirty) return true;
      if (confirmOpen) return false;
      confirmOpen = true;
      try {
        const title = tr("discardTitle", "Descartar alterações?");
        const message = tr("discard", "Descartar as alterações deste sinal?");
        const confirmLabel = tr("discardConfirm", "Descartar");
        const cancelLabel = window.LevitaI18n?.t("common.cancel", "Cancelar") || "Cancelar";
        if (modal?.open) {
          return await confirmInTopLayer({ title, message, confirmLabel, cancelLabel });
        }
        if (window.LevitaConfirmModal?.confirm) {
          return Boolean(await window.LevitaConfirmModal.confirm({ title, message, confirmLabel, cancelLabel, danger: true }));
        }
        return false;
      } finally {
        confirmOpen = false;
      }
    };
    const reset = (data, existing = "") => {
      const base = copy(engine.DEFAULT_POSE);
      const source = Array.isArray(data?.frames) && data.frames.length
        ? data.frames : [{ ...base, t: 0 }, { ...base, t: 1 }];
      frames = engine.preparePoseFrames(source).map((item) => {
        const normalized = { ...copy(base), ...item, expression: item.expression || data?.expression || "neutral" };
        for (const joint of JOINT_KEYS) {
          const point = normalized[joint];
          normalized[joint] = Array.isArray(point) ? point.slice() : [point?.x, point?.y];
          if (!normalized[joint].every(Number.isFinite)) normalized[joint] = base[joint].slice();
        }
        return normalized;
      });
      selected = 0;
      original = existing;
      selector.value = existing;
      tokenInput.value = existing.replaceAll("_", " ");
      tokenInput.readOnly = Boolean(existing);
      duration.value = clamp(Number(data?.durationMs) || 1200, 300, 30000);
      dirty = false;
      stopPreview();
      status("");
      syncForm();
    };

    const reloadSigns = async () => {
      const pack = await engine.loadSignPack(packId);
      signs = pack.signs;
      const frag = document.createDocumentFragment();
      frag.appendChild(option("", tr("newSign", "Novo sinal")));
      for (const [key, asset] of Object.entries(signs).sort(([a], [b]) => a.localeCompare(b))) {
        if (asset.type === "pose") frag.appendChild(option(key, key.replaceAll("_", " ")));
      }
      selector.replaceChildren(frag);
      selector.value = original;
      packLabelEl.textContent = pack.pack.name || packId.toUpperCase();
    };
    const afterBusy = () => { if (fieldset) fieldset.disabled = false; };

    const handleVisibilityChange = () => {
      if (document.hidden && animation !== null) {
        stopPreview();
      }
    };

    // Defer dialog DOM + 640x640 canvas allocation until the user actually opens the editor.
    const ensureModal = () => {
      if (modal) return true;
      engine = window.LevitaSignPackEngine;
      if (!engine) return false;
      modal = document.createElement("dialog");
      modal.className = "sign-editor";
      modal.setAttribute("aria-labelledby", "sign-editor-title");
      const handFields = (side, key, fallback) => `
        <label>${label(key, fallback)} <select data-property="${side}HandShape"></select></label>
        <label>${label("angle", "Ângulo (°), vazio para automático")}
          <input type="number" min="-360" max="360" step="1" data-property="${side}HandAngle">
        </label>`;
      modal.innerHTML = `
        <header class="sign-editor__header">
          <div><h2 id="sign-editor-title">${label("title", "Editor de sinais offline")}</h2>
            <p id="sign-editor-pack"></p></div>
          <button type="button" class="sign-editor__button" data-action="close">${label("close", "Fechar")}</button>
        </header>
        <form class="sign-editor__form">
          <fieldset>
            <div class="sign-editor__identity">
              <label>${label("choose", "Sinal para editar")} <select id="sign-editor-sign"></select></label>
              <label>${label("token", "Palavra ou expressão")} <input id="sign-editor-token" maxlength="120" required></label>
              <label>${label("duration", "Duração (ms)")} <input id="sign-editor-duration" type="number" min="300" max="30000" step="1" required></label>
            </div>
            <div class="sign-editor__workspace">
              <div>
                <div class="sign-editor__stage">
                  <canvas id="sign-editor-canvas" width="${engine.POSE_CANVAS_SIZE}" height="${engine.POSE_CANVAS_SIZE}"></canvas>
                  ${Object.entries(joints).map(([joint, [key, fallback]]) =>
                    `<button type="button" class="sign-editor__joint" data-joint="${joint}" aria-label="${label(key, fallback)}" title="${label(key, fallback)}"></button>`
                  ).join("")}
                </div>
                <p class="sign-editor__hint">${label("dragHelp", "Arraste os pontos do avatar. Com um ponto selecionado, use as setas para movê-lo.")}</p>
              </div>
              <div class="sign-editor__controls">
                <div class="sign-editor__timeline" aria-label="${label("timeline", "Poses da animação")}"></div>
                <div class="sign-editor__actions">
                  <button type="button" class="sign-editor__button" data-action="add">${label("addFrame", "Adicionar pose")}</button>
                  <button type="button" class="sign-editor__button" data-action="remove">${label("removeFrame", "Remover pose")}</button>
                </div>
                <label>${label("frameTime", "Posição na animação (%)")} <input type="number" id="sign-editor-time" min="0" max="100" step="any"></label>
                <div class="sign-editor__hands">
                  ${handFields("l", "leftHand", "Mão à esquerda")}
                  ${handFields("r", "rightHand", "Mão à direita")}
                </div>
                <label>${label("expression", "Expressão facial")} <select data-property="expression"></select></label>
              </div>
            </div>
            <footer class="sign-editor__footer">
              <p id="sign-editor-status" role="status" aria-live="polite"></p>
              <div class="sign-editor__actions">
                <button type="button" class="sign-editor__button" data-action="preview">${label("preview", "Reproduzir prévia")}</button>
                <button type="submit" class="sign-editor__button sign-editor__button--primary">${label("save", "Salvar sinal")}</button>
              </div>
            </footer>
          </fieldset>
        </form>`;
      document.body.appendChild(modal);

      canvas = get("#sign-editor-canvas");
      context = canvas.getContext("2d");
      stage = canvas.parentElement;
      timeline = get(".sign-editor__timeline");
      selector = get("#sign-editor-sign");
      tokenInput = get("#sign-editor-token");
      duration = get("#sign-editor-duration");
      time = get("#sign-editor-time");
      properties = Array.from(modal.querySelectorAll("[data-property]"));
      handles = Array.from(stage.querySelectorAll("[data-joint]"));
      fieldset = get("fieldset");
      statusEl = get("#sign-editor-status");
      previewBtn = get('[data-action="preview"]');
      addBtn = get('[data-action="add"]');
      removeBtn = get('[data-action="remove"]');
      packLabelEl = get("#sign-editor-pack");
      ({ x: areaX, y: areaY, width: areaW, height: areaH } = engine.SIGNING_AREA);

      for (const input of properties.filter((element) => element.tagName === "SELECT")) {
        const isExpression = input.dataset.property === "expression";
        const entries = isExpression ? Object.entries(expressions) : engine.handShapes.map((shape) => [shape, shapes[shape] || shape]);
        const frag = document.createDocumentFragment();
        for (const [key, name] of entries) {
          frag.appendChild(option(key, tr(`${isExpression ? "face" : "hand"}_${key}`, name)));
        }
        input.appendChild(frag);
      }

      selector.addEventListener("change", async () => {
        const target = selector.value;
        if (!(await canDiscard())) { selector.value = original; return; }
        if (!target) { reset(); return; }
        stopPreview();
        fieldset.disabled = true;
        try {
          const pose = await engine.loadPoseJson(signs[target]?.url);
          if (!Array.isArray(pose?.frames) || !pose.frames.length) throw Error("Invalid pose");
          reset(pose, target);
        } catch {
          selector.value = original;
          status(tr("loadError", "Não foi possível carregar os sinais."), true);
        } finally {
          afterBusy();
        }
      });

      timeline.addEventListener("click", (event) => {
        const tab = event.target.closest("[data-frame]");
        if (!tab) return;
        stopPreview();
        selected = Number(tab.dataset.frame);
        syncForm();
        timeline.children[selected]?.focus();
      });

      const add = () => {
        if (frames.length >= 64) return;
        stopPreview();
        const next = { ...copy(frame()) };
        if (frames[selected + 1]) {
          next.t = (frame().t + frames[selected + 1].t) / 2;
        } else {
          if (frame().t === 1) {
            frame().t = (1 + (frames[selected - 1]?.t ?? 0)) / 2;
          }
          next.t = 1;
        }
        frames.splice(selected + 1, 0, next);
        selected += 1;
        markDirty();
        syncForm();
      };

      const remove = () => {
        if (frames.length <= 1) return;
        stopPreview();
        frames.splice(selected, 1);
        selected = Math.min(selected, frames.length - 1);
        markDirty();
        syncForm();
      };

      time.addEventListener("change", () => {
        const next = Number(time.value) / 100;
        const afterPrevious = selected === 0 || next > frames[selected - 1].t;
        const beforeNext = selected === frames.length - 1 || next < frames[selected + 1].t;
        if (time.value && next >= 0 && next <= 1 && afterPrevious && beforeNext) {
          stopPreview();
          frame().t = next;
          markDirty();
        } else {
          status(tr("timeError", "Escolha um instante entre as poses vizinhas."), true);
        }
        syncForm();
      });

      properties.forEach((input) => input.addEventListener("input", () => {
        stopPreview();
        const key = input.dataset.property;
        if (input.type === "number") {
          if (input.value) frame()[key] = clamp(Number(input.value), -360, 360);
          else delete frame()[key];
        } else {
          frame()[key] = input.value;
        }
        markDirty();
        scheduleDraw();
      }));
      for (const input of [tokenInput, duration]) input.addEventListener("input", markDirty);

      const moveJoint = (handle, px, py) => {
        frame()[handle.dataset.joint] = [clamp(px, 0, 1), clamp(py, 0, 1)];
        markDirty();
        scheduleDraw();
      };

      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      stage.addEventListener("keydown", (event) => {
        const handle = event.target.closest("[data-joint]");
        if (!handle || !Object.hasOwn(arrows, event.key)) return;
        event.preventDefault();
        const [dx, dy] = arrows[event.key];
        const [px, py] = frame()[handle.dataset.joint];
        const amount = event.shiftKey ? 0.04 : 0.01;
        moveJoint(handle, px + dx * amount, py + dy * amount);
      });
      stage.addEventListener("pointerdown", (event) => {
        const handle = event.target.closest("[data-joint]");
        if (!handle || dragging || !event.isPrimary || event.button !== 0) return;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        handle.setPointerCapture(event.pointerId);
        const joint = handle.dataset.joint;
        dragging = {
          id: event.pointerId, joint, pose: frame(), origin: frame()[joint],
          x: event.clientX, y: event.clientY, rect
        };
      });
      const dragJoint = (event, immediate = false) => {
        if (dragging?.id !== event.pointerId || frame() !== dragging.pose) return;
        // O dedo pode começar na borda do ponto. Preservar o deslocamento inicial.
        const { joint, origin, rect } = dragging;
        const dx = (event.clientX - dragging.x) / (rect.width * editFraming.zoom * areaW);
        const dy = (event.clientY - dragging.y) / (rect.height * editFraming.zoom * areaH);
        frame()[joint] = [clamp(origin[0] + dx, 0, 1), clamp(origin[1] + dy, 0, 1)];
        if (immediate) {
          cancelDraw();
          flushDraw();
        } else {
          scheduleDraw();
        }
      };
      const finishJoint = (event) => {
        if (dragging?.id !== event.pointerId) return;
        const { pose, joint, origin } = dragging;
        if (event.type === "pointerup" && frame() === pose) {
          dragJoint(event, true);
          if (pose[joint].some((value, i) => value !== origin[i])) markDirty();
        } else {
          pose[joint] = origin;
          cancelDraw();
          flushDraw();
        }
        dragging = null;
      };
      stage.addEventListener("pointermove", (event) => dragJoint(event, false), { passive: true });
      stage.addEventListener("pointerup", finishJoint);
      stage.addEventListener("pointercancel", finishJoint);
      stage.addEventListener("lostpointercapture", finishJoint);

      const preview = () => {
        if (animation !== null) { stopPreview(); return; }
        cancelDraw();
        const playback = engine.preparePoseFrames(frames);
        const framing = engine.getPoseFraming(playback);
        const size = engine.POSE_CANVAS_SIZE;
        const start = performance.now();
        const length = engine.poseMotionDuration(Number(duration.value) || 1200);
        stage.dataset.playing = "1";
        previewBtn.textContent = tr("stop", "Parar prévia");
        const tick = (now) => {
          if (disposed || document.hidden) { stopPreview(); return; }
          const progress = clamp((now - start) / length, 0, 1);
          const { frameA, frameB, alpha } = engine.samplePoseTrack(playback, progress);
          engine.renderPoseFrame(context, size, size, frameA, frameB, alpha, { framing });
          if (progress < 1) animation = requestAnimationFrame(tick);
          else stopPreview();
        };
        animation = requestAnimationFrame(tick);
      };

      get("form").addEventListener("submit", async (event) => {
        event.preventDefault();
        stopPreview();
        fieldset.disabled = true;
        try {
          const result = await window.pywebview.api.save_sign_pose(packId, {
            token: original || tokenInput.value,
            durationMs: Number(duration.value),
            frames
          }, Boolean(original));
          if (result?.status !== "ok") {
            const messages = {
              token: ["tokenError", "Use letras, números, espaços ou hífen para nomear o sinal."],
              pose: ["poseError", "Confira a duração, a posição e os tempos das poses."],
              exists: ["exists", "Esse sinal já existe. Selecione-o para editar."],
              missing: ["loadError", "Não foi possível carregar os sinais."]
            };
            const [key, fallback] = messages[result?.code] || ["saveError", "Não foi possível salvar o sinal."];
            status(tr(key, fallback), true);
            return;
          }
          original = result.token;
          tokenInput.value = original.replaceAll("_", " ");
          tokenInput.readOnly = true;
          dirty = false;
          engine.notifyPackChanged();
          await reloadSigns();
          status(tr("saved", "Sinal salvo no pacote offline."));
          onSave?.();
        } catch {
          status(tr("saveError", "Não foi possível salvar o sinal."), true);
        } finally {
          afterBusy();
        }
      });

      const close = async () => {
        if (fieldset.disabled || !(await canDiscard())) return;
        stopPreview();
        modal.close();
      };
      modal.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
      for (const [action, run] of Object.entries({ close, add, remove, preview })) {
        get(`[data-action="${action}"]`).addEventListener("click", run);
      }
      document.addEventListener("visibilitychange", handleVisibilityChange);
      return true;
    };

    let opening = false;

    const open = async () => {
      if (opening || disposed || modal?.open) return;
      if (!window.LevitaSignPackEngine && typeof window.LevitaApp?.loadScript === "function") {
        opening = true;
        try {
          await window.LevitaApp.loadScript("js/sign_pack_engine.js");
        } catch {
          return;
        } finally {
          opening = false;
        }
        if (disposed) return;
      }
      if (!ensureModal() || modal.open) return;
      packId = getPackId() || "bzs";
      fieldset.disabled = true;
      reset();
      modal.showModal();
      try {
        await reloadSigns();
      } catch {
        status(tr("loadError", "Não foi possível carregar os sinais."), true);
      } finally {
        afterBusy();
      }
    };

    button.addEventListener("click", open);
    return () => {
      disposed = true;
      stopPreview();
      cancelDraw();
      button.removeEventListener("click", open);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (modal) {
        if (modal.open) modal.close();
        modal.remove();
        modal = null;
      }
      context = null;
      canvas = null;
    };
  };

  window.LevitaSignPoseEditor = { bind: mount };
})();
