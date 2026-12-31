/*
 * Motor do Levita — janelas e comunicação entre elas.
 *
 * No original o Python abria janelas (projeção, editores, importação) e
 * "empurrava" comandos para dentro delas. Aqui cada janela tem seu próprio motor
 * e todas conversam por um BroadcastChannel:
 *   - a janela principal (index.html) guarda o estado do programa
 *     (janelas abertas, ajustes, alvo pendente dos editores);
 *   - as outras janelas pedem esse estado por RPC.
 *
 * O que depende da plataforma (abrir janela, listar monitores, escolher arquivos)
 * fica em M.plataforma: navegador aqui; Tauri em motor/tauri.js.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;

  const CHANNEL_NAME = "levita-motor";
  const MAX_PENDING_RPC = 64;
  const MAX_BROADCAST_DEDUP = 32;
  const DEDUP_KINDS = new Set(["theme", "systemParameters"]);

  function detectRole() {
    // Superfícies embutidas (miniaturas, prévias) são iframes da projection.html.
    // No original o pywebview não existia dentro delas.
    let embedded = false;
    try {
      embedded = window.self !== window.top;
    } catch {
      embedded = true;
    }
    if (embedded && !window.frameElement?.hasAttribute("data-levita-dialog")) return "frame";
    const page = (window.location.pathname.split("/").pop() || "index.html").toLowerCase();
    const params = new URLSearchParams(window.location.search);
    switch (page) {
      case "projection.html": {
        const r = (params.get("role") || "projection").toLowerCase();
        if (r === "sign" || r === "projection") return r;
        return "frame";
      }
      case "editor_louvores.html":
        return "editor";
      case "editor_temas.html":
        return "theme-editor";
      case "editor_personalizado.html":
        return "personalizado-editor";
      case "import_louvores.html":
        return "import";
      default:
        return "main";
    }
  }

  const role = detectRole();
  const embeddedDialog = window.frameElement?.hasAttribute("data-levita-dialog");
  if (embeddedDialog) {
    window.close = () => window.frameElement?.closeLevita();
    window.focus = () => window.frameElement?.focus();
  }
  const windowId = `${role}-${M.util.uuidHex(10)}`;
  // Transporte entre janelas: eventos do Tauri no aplicativo (as janelas não
  // compartilham origem "web" garantida em todas as plataformas) e
  // BroadcastChannel no navegador.
  // No Android, a janela principal e os diálogos compartilham a origem.
  // Os eventos nativos só chegariam à janela principal.
  const tauriEvent = /Android/i.test(navigator.userAgent)
    ? null
    : (embeddedDialog ? window.parent : window).__TAURI__?.event;
  let receiveHook = null;
  const channel =
    role === "frame"
      ? null
      : tauriEvent
        ? (() => {
            const ready = tauriEvent
              .listen(CHANNEL_NAME, (event) => receiveHook && receiveHook(event.payload))
              .catch((error) => console.error("[Levita] canal do Tauri indisponível", error));
            if (embeddedDialog) {
              window.addEventListener(
                "pagehide",
                () => {
                  ready.then((unlisten) => unlisten?.());
                },
                { once: true },
              );
            }
            return {
              postMessage(message) {
                ready.then(() => tauriEvent.emit(CHANNEL_NAME, message)).catch(() => {});
              },
              set onmessage(fn) {
                receiveHook = (payload) => fn({ data: payload });
              },
            };
          })()
        : typeof BroadcastChannel === "function"
          ? new BroadcastChannel(CHANNEL_NAME)
          : null;
  const handlers = new Map();
  const pending = new Map();
  const lastBroadcastJson = new Map();
  let rpcExecutor = null;

  const targetKey = (target) => {
    if (!target || target === "all") return "all";
    return Array.isArray(target) ? target.join(",") : String(target);
  };

  const clearDedupForRole = (r, id) => {
    if (!lastBroadcastJson.size) return;
    for (const key of lastBroadcastJson.keys()) {
      const sep = key.indexOf("|");
      if (sep < 0) continue;
      const targets = key.slice(sep + 1).split(",");
      if (targets.includes("all") || (r && targets.includes(r)) || (id && targets.includes(id))) {
        lastBroadcastJson.delete(key);
      }
    }
  };

  const matches = (target) => {
    if (!target || target === "all") return true;
    if (Array.isArray(target)) return target.includes(role) || target.includes(windowId);
    return target === role || target === windowId;
  };

  // ---------------------------------------------------------------------------
  // Ações padrão recebidas de outras janelas (Map evita poluição de protótipo)
  // ---------------------------------------------------------------------------
  const builtins = new Map([
    [
      "event",
      (message) => {
        window.dispatchEvent(new CustomEvent(message.name, { detail: message.detail }));
      },
    ],
    [
      "render",
      (message) => {
        if (typeof window.renderProjection === "function") window.renderProjection(message.payload);
      },
    ],
    [
      "theme",
      (message) => {
        if (typeof window.setProjectionTheme === "function") window.setProjectionTheme(message.href);
      },
    ],
    [
      "systemParameters",
      (message) => {
        window.dispatchEvent(new CustomEvent("levitaSystemParametersChanged", { detail: message.payload }));
        if (window.LevitaSystemParameters && typeof window.LevitaSystemParameters.applyFromPayload === "function") {
          window.LevitaSystemParameters.applyFromPayload(message.payload);
        }
      },
    ],
    [
      "refreshTemplates",
      () => {
        if (window.LevitaApp && typeof window.LevitaApp.refreshTemplates === "function") {
          window.LevitaApp.refreshTemplates(true);
        }
      },
    ],
    [
      "importProgress",
      (message) => {
        if (typeof window.updateImportProgress === "function") {
          window.updateImportProgress(message.current, message.total, message.label);
        }
      },
    ],
    ["closeSelf", () => window.close()],
    ["focusSelf", () => window.focus()],
  ]);

  function clearPendingRpcs(reason) {
    if (!pending.size) return;
    for (const [id, entry] of pending) {
      window.clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
  }

  window.addEventListener("pagehide", () => clearPendingRpcs("janela encerrada"));

  async function receive(message) {
    if (!message || typeof message !== "object") return;
    if (message.kind === "rpc-response") {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      window.clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error));
      else entry.resolve(message.result);
      return;
    }
    if (message.kind === "rpc-request") {
      if (role !== "main" || !rpcExecutor) return;
      let result;
      let error = "";
      try {
        result = await rpcExecutor(message.method, message.args || [], message.from);
      } catch (err) {
        error = String((err && err.message) || err || "erro");
      }
      post({ kind: "rpc-response", target: message.from, id: message.id, result, error, from: windowId });
      return;
    }
    if (!matches(message.target)) return;
    if (message.from === windowId) return;
    if (message.kind === "windowReady" || message.kind === "windowClosed") {
      clearDedupForRole(message.role, message.from);
    }
    const builtin = builtins.get(message.kind);
    if (builtin) builtin(message);
    const list = handlers.get(message.kind);
    if (list) {
      for (let i = 0; i < list.length; i += 1) {
        try {
          list[i](message);
        } catch (error) {
          console.error("[Levita] erro ao tratar mensagem", message.kind, error);
        }
      }
    }
  }

  function post(message) {
    if (!channel) return;
    if (message.from) channel.postMessage(message);
    else channel.postMessage({ ...message, from: windowId });
  }

  if (channel) channel.onmessage = (event) => receive(event.data);

  // Um diálogo de tela cheia mantém a fila e a prévia vivas no tablet.
  // O botão Voltar dispara "cancel" e respeita a confirmação do editor.
  function openDialog({ label, title, url, fullscreen }) {
    const dialog = document.createElement("dialog");
    dialog.style.cssText = "width:100%;height:100%;max-width:none;max-height:none;padding:0;margin:0;border:0;overflow:hidden";
    const frame = document.createElement("iframe");
    frame.dataset.levitaDialog = label;
    frame.title = title;
    frame.style.cssText = "display:block;border:0;width:100%;height:100%";
    frame.src = url;
    dialog.style.background = "#0f172a";
    dialog.style.display = "flex";
    dialog.style.flexDirection = "column";
    frame.style.minHeight = "0";
    if (!fullscreen) {
      const back = document.createElement("button");
      back.type = "button";
      back.style.cssText = "flex:none;display:flex;gap:12px;align-items:center;color:white;padding:12px 16px;font-weight:700;min-height:48px";
      back.innerHTML = '<i class="ph-bold ph-arrow-left" aria-hidden="true"></i>';
      back.append(document.createTextNode(title));
      back.onclick = () => frame.closeLevita();
      dialog.append(back);
    }
    const handle = {
      label,
      get closed() {
        return !dialog.isConnected;
      },
      close() {
        if (!dialog.isConnected) return;
        dialog.close();
        dialog.remove();
        if (label === "editor" && M.apiInstance) M.apiInstance._louvorEditorDirty = false;
      },
      focus() {
        frame.focus();
      },
    };
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      if (frame.onLevitaClose?.() !== false) handle.close();
    });
    frame.closeLevita = () => {
      if (frame.onLevitaClose?.() !== false) handle.close();
    };
    if (fullscreen) {
      // Toque nas metades da tela para navegar. Voltar encerra a projeção.
      frame.style.pointerEvents = "none";
      dialog.addEventListener("click", (event) => {
        const buttons = [...document.querySelectorAll("#page-root aside .touch-action")].filter(
          (btn) => btn.closest("aside").getClientRects().length,
        );
        buttons[event.clientX < innerWidth / 2 ? 0 : 1]?.click();
      });
      // Parar pelo botão da página antes de fechar: se o diálogo fechasse
      // primeiro, a página veria a projeção fechada e o clique a reabriria.
      frame.closeLevita = () => {
        const stop = [...document.querySelectorAll("#btn-project,[data-action=toggle-bible-project],[data-action=toggle-custom-project]")].find(
          (btn) => btn.getClientRects().length,
        );
        if (!stop) return handle.close();
        stop.click();
        setTimeout(() => handle.close(), 1500);
      };
    }
    dialog.append(frame);
    document.body.append(dialog);
    dialog.showModal();
    return handle;
  }

  const janelas = {
    openDialog,
    back() {
      const frame = [...document.querySelectorAll("dialog[open] iframe[data-levita-dialog]")].pop();
      if (!frame) return false;
      frame.closeLevita();
      return true;
    },
    role,
    windowId,
    isMain: role === "main",
    // Envia para outras janelas (e para esta, se o alvo incluir o seu papel).
    send(target, kind, data = {}) {
      if (DEDUP_KINDS.has(kind)) {
        const key = `${kind}|${targetKey(target)}`;
        let serialized;
        try {
          serialized = JSON.stringify(data);
        } catch {
          serialized = null;
        }
        if (serialized !== null) {
          if (lastBroadcastJson.get(key) === serialized) return;
          if (lastBroadcastJson.size >= MAX_BROADCAST_DEDUP) lastBroadcastJson.delete(lastBroadcastJson.keys().next().value);
          lastBroadcastJson.set(key, serialized);
        }
      }
      const message = { ...data, kind, target, from: windowId };
      post(message);
      if (matches(target)) {
        const builtin = builtins.get(kind);
        if (builtin) builtin(message);
      }
    },
    on(kind, handler) {
      let list = handlers.get(kind);
      if (!list) handlers.set(kind, (list = []));
      list.push(handler);
    },
    off(kind, handler) {
      const list = handlers.get(kind);
      if (!list) return;
      const idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    },
    serveRpc(executor) {
      rpcExecutor = executor;
    },
    // Pede à janela principal que execute um método. Sem resposta, rejeita.
    rpc(method, args, timeoutMs = 8000) {
      return new Promise((resolve, reject) => {
        if (!channel) {
          reject(new Error("sem canal"));
          return;
        }
        if (pending.size >= MAX_PENDING_RPC) {
          reject(new Error("muitas chamadas pendentes"));
          return;
        }
        const id = `${windowId}:${M.util.uuidHex(12)}`;
        const timer = window.setTimeout(() => {
          pending.delete(id);
          reject(new Error("janela principal não respondeu"));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        post({ kind: "rpc-request", target: "main", id, method, args, from: windowId });
      });
    },
  };

  // ---------------------------------------------------------------------------
  // Plataforma: navegador (desenvolvimento e uso pelo navegador)
  // ---------------------------------------------------------------------------
  const picked = new Map();
  const MAX_PICKED_FILES = 256;

  const rememberPicked = (id, file) => {
    if (picked.size >= MAX_PICKED_FILES) picked.delete(picked.keys().next().value);
    picked.set(id, file);
  };

  const browserPlatform = {
    name: "browser",
    async listDisplays() {
      const dpr = window.devicePixelRatio || 1;
      const build = (screenInfo, index, primary, label) => {
        const scale = screenInfo.devicePixelRatio || dpr;
        const logicalWidth = screenInfo.width;
        const logicalHeight = screenInfo.height;
        const width = Math.round(logicalWidth * scale);
        const height = Math.round(logicalHeight * scale);
        const workWidth = Math.round((screenInfo.availWidth || logicalWidth) * scale);
        const workHeight = Math.round((screenInfo.availHeight || logicalHeight) * scale);
        const x = Math.round((screenInfo.left ?? screenInfo.availLeft ?? 0) * scale);
        const y = Math.round((screenInfo.top ?? screenInfo.availTop ?? 0) * scale);
        return {
          id: `display-${index + 1}`,
          name: label || `Monitor ${index + 1}`,
          x,
          y,
          width,
          height,
          workX: x,
          workY: y,
          workWidth,
          workHeight,
          scaleFactor: scale,
          logicalWidth,
          logicalHeight,
          logicalWorkWidth: screenInfo.availWidth || logicalWidth,
          logicalWorkHeight: screenInfo.availHeight || logicalHeight,
          primary,
        };
      };
      if (typeof window.getScreenDetails === "function") {
        try {
          const details = await window.getScreenDetails();
          if (details && details.screens && details.screens.length) {
            return details.screens.map((s, i) => build(s, i, Boolean(s.isPrimary), s.label));
          }
        } catch {
          // permissão negada: usa só a tela atual
        }
      }
      return [build(window.screen, 0, true, "Tela Principal")];
    },
    openWindow(options) {
      if (!options.fullscreen) return openDialog(options);
      const { label, url, x, y, width, height } = options;
      const features = ["popup=yes"];
      if (Number.isFinite(width)) features.push(`width=${Math.round(width)}`);
      if (Number.isFinite(height)) features.push(`height=${Math.round(height)}`);
      if (Number.isFinite(x)) features.push(`left=${Math.round(x)}`);
      if (Number.isFinite(y)) features.push(`top=${Math.round(y)}`);
      const ref = window.open(url, `levita-${label}`, features.join(","));
      if (!ref) return null;
      return {
        label,
        close() {
          try {
            ref.close();
          } catch {
            // ignora
          }
        },
        focus() {
          try {
            ref.focus();
          } catch {
            // ignora
          }
        },
        get closed() {
          return ref.closed;
        },
      };
    },
    // O navegador só permite o aviso genérico de "sair da página".
    onCloseRequested(handler) {
      if (embeddedDialog) {
        window.frameElement.onLevitaClose = handler;
        return;
      }
      window.addEventListener("beforeunload", (event) => {
        if (handler() === false) {
          event.preventDefault();
          event.returnValue = "";
        }
      });
    },
    windowAction(action) {
      if (action === "close") window.close();
      else if (action === "focus") window.focus();
      else if (action === "maximize" && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    },
    // Seletor de arquivos do navegador. Retorna identificadores "arquivo:<id>/<nome>"
    // que o motor converte em bytes (o navegador não expõe caminhos reais).
    pickFiles({ multiple = false, accept = "" } = {}) {
      return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = multiple;
        if (accept) input.accept = accept;
        input.style.display = "none";
        let settled = false;
        const finish = (files) => {
          if (settled) return;
          settled = true;
          input.remove();
          resolve(
            files.map((file) => {
              const id = `arquivo:${M.util.uuidHex(12)}/${file.name}`;
              rememberPicked(id, file);
              return id;
            }),
          );
        };
        input.addEventListener("change", () => finish(Array.from(input.files || [])));
        input.addEventListener("cancel", () => finish([]));
        document.body.appendChild(input);
        input.click();
      });
    },
    async readPicked(id) {
      const file = picked.get(id);
      if (!file) return null;
      return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    },
  };

  M.janelas = janelas;
  M.plataforma = M.plataforma || browserPlatform;
  M.plataformaNavegador = browserPlatform;
})();
