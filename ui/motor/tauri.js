/*
 * Motor do Levita — plataforma Tauri (aplicativo de PC e Android).
 *
 * Fora do Tauri não faz nada: continua valendo a plataforma do navegador
 * (janelas.js). Dentro do aplicativo:
 *   - leituras de arquivo continuam por GET no próprio protocolo levita://
 *     (/__fs/stat, /__fs/list, /__fs/read), igual ao servidor de desenvolvimento;
 *   - gravações vão por comandos do Rust (fs_escrever, fs_criar_pasta, ...);
 *   - janelas são janelas nativas (projeção em tela cheia no monitor escolhido);
 *   - monitores, seleção de arquivos e conversão de ODP vêm do Rust.
 */
(function () {
  "use strict";
  const embedded = window.frameElement?.hasAttribute("data-levita-dialog");
  const T = embedded ? window.parent.__TAURI__ : window.__TAURI__;
  if (!T || !T.core) return;

  const M = window.LevitaMotor;
  // Nos diálogos (iframe), o Tauri é o da janela principal. Ele só envia bytes
  // crus se o Uint8Array for daquela janela; um Uint8Array do iframe viraria
  // JSON e o Rust responderia "corpo inválido" (salvar e importar falhavam).
  const Principal = embedded ? window.parent : window;
  const coreInvoke = T.core.invoke;
  const invoke = (cmd, args, options) => {
    if (embedded && args && (ArrayBuffer.isView(args) || Object.prototype.toString.call(args) === "[object ArrayBuffer]")) {
      const view = ArrayBuffer.isView(args)
        ? new Uint8Array(args.buffer, args.byteOffset, args.byteLength)
        : new Uint8Array(args);
      const copia = new Principal.Uint8Array(view.byteLength);
      copia.set(view);
      args = copia;
    }
    return coreInvoke(cmd, args, options);
  };
  const currentWindow = () => T.window.getCurrentWindow();
  const isAndroid = /Android/i.test(navigator.userAgent || "");
  const MAX_CLOSED_LABELS = 128;
  const MAX_PICKED_TAURI = 256;
  const SAFE_LABEL_RE = /[^A-Za-z0-9_\-/:]/g;

  // Aviso curto no topo da tela (projetor desconectado/reconectado).
  function aviso(texto) {
    const el = document.createElement("div");
    el.setAttribute("role", "status");
    el.textContent = texto;
    el.style.cssText =
      "position:fixed;left:50%;top:calc(14px + env(safe-area-inset-top,0px));transform:translateX(-50%);" +
      "z-index:2147483647;background:#0f172a;color:#fff;padding:12px 18px;border-radius:12px;" +
      "font:600 15px/1.3 Inter,system-ui,sans-serif;box-shadow:0 6px 20px #0005;max-width:90vw;text-align:center";
    document.body.append(el);
    setTimeout(() => el.remove(), 5000);
  }

  // No tablet, projetar na própria tela só serve sem projetor. Quem abre os
  // Ajustes antes de ligar o cabo fica com "Tela Principal" salva; então o
  // projetor recém-ligado passa a ser o destino (junto de outros projetores).
  if (isAndroid && !embedded) {
    window.addEventListener("levitaDisplayAdded", async (event) => {
      const api = M.apiInstance;
      if (!api) return;
      try {
        const ligados = new Set(JSON.parse(window.LevitaDisplays?.list() || "[]").map((d) => d.id));
        const atual = (await api.get_display_settings()).selectedDisplayIds || [];
        const ids = [...new Set([...atual.filter((id) => ligados.has(id)), `android-${event.detail}`])];
        if (ids.length === atual.length && ids.every((id, i) => id === atual[i])) return;
        await api.set_selected_displays(ids);
        localStorage.setItem("levitaSelectedDisplays", JSON.stringify(ids));
      } catch (error) {
        console.error("[Levita] escolha do projetor", error);
      }
    });
  }

  // ---------------------------------------------------------------- arquivos
  const http = M.fsHttpBackend;
  const clean = (p) => M.fs.cleanPath(p);
  const tauriBackend = {
    name: "tauri",
    request: http.request,
    stat: http.stat,
    list: http.list,
    readBytes: http.readBytes,
    url: http.url,
    async writeBytes(path, bytes) {
      const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
      await invoke("fs_escrever", body, { headers: { "x-levita-caminho": encodeURIComponent(clean(path)) } });
      return { ok: true };
    },
    async mkdir(path) {
      await invoke("fs_criar_pasta", { caminho: clean(path) });
      return { ok: true };
    },
    async remove(path, recursive) {
      await invoke("fs_remover", { caminho: clean(path), recursivo: Boolean(recursive) });
      return { ok: true };
    },
    async rename(from, to) {
      await invoke("fs_renomear", { de: clean(from), para: clean(to) });
      return { ok: true };
    },
  };
  M.fs.setBackend(tauriBackend);

  // Fechar/focar a própria janela (a interface e o motor usam window.close()).
  const nativeClose = window.close.bind(window);
  window.close = () => {
    if (embedded) return window.frameElement?.closeLevita();
    currentWindow()
      .destroy()
      .catch(() => nativeClose());
  };
  window.focus = () => {
    if (embedded) return window.frameElement?.focus();
    currentWindow()
      .setFocus()
      .catch(() => {});
  };

  // ---------------------------------------------------------------- janelas
  const closedLabels = new Set();
  const markClosed = (label) => {
    if (closedLabels.size >= MAX_CLOSED_LABELS) closedLabels.delete(closedLabels.values().next().value);
    closedLabels.add(label);
  };

  if (!embedded) {
    T.event
      .listen("levita-janela-fechada", (event) => {
        const label = String(event.payload || "");
        markClosed(label);
        // Se o editor foi fechado à força, não há mais alterações pendentes.
        if (label === "editor" && M.apiInstance) M.apiInstance._louvorEditorDirty = false;
      })
      .catch(() => {});
  }

  const toAppPath = (url) => {
    try {
      const parsed = new URL(url, window.location.href);
      return `${parsed.pathname}${parsed.search}`;
    } catch {
      return String(url || "/ui/index.html");
    }
  };

  const picked = new Map();

  const tauriPlatform = {
    name: "tauri",
    isAndroid,

    async listDisplays() {
      if (isAndroid) {
        const local = await M.plataformaNavegador.listDisplays();
        const screens = JSON.parse(window.LevitaDisplays?.list() || "[]");
        return [local[0], ...screens];
      }
      try {
        const list = await invoke("monitores");
        if (Array.isArray(list) && list.length) return list;
      } catch (error) {
        console.error("[Levita] monitores", error);
      }
      return M.plataformaNavegador.listDisplays();
    },

    async openWindow(options) {
      if (!options.fullscreen) return M.janelas.openDialog(options);
      if (isAndroid) {
        const match = /^android-(\d+)$/.exec(options.display?.id);
        if (!match) return M.janelas.openDialog(options);
        let id = Number(match[1]);
        const path = toAppPath(options.url);
        if (!window.LevitaDisplays?.open(id, path)) return null;
        // Se o projetor cair, a projeção continua "no ar" e volta sozinha no
        // próximo projetor ligado; o operador é avisado nos dois momentos.
        let aguardando = false;
        const handle = {
          label: options.label,
          closed: false,
          close() {
            if (!handle.closed && !aguardando) window.LevitaDisplays.close(id);
            handle.closed = true;
            window.removeEventListener("levitaDisplayClosed", onClosed);
            window.removeEventListener("levitaDisplayAdded", onAdded);
          },
        };
        function onClosed(event) {
          if (event.detail !== id || handle.closed) return;
          aguardando = true;
          aviso("Projetor desconectado. A projeção volta quando ele for religado.");
        }
        function onAdded(event) {
          if (!aguardando || handle.closed) return;
          if (window.LevitaDisplays.open(event.detail, path)) {
            id = event.detail;
            aguardando = false;
            aviso("Projetor reconectado.");
          }
        }
        window.addEventListener("levitaDisplayClosed", onClosed);
        window.addEventListener("levitaDisplayAdded", onAdded);
        return handle;
      }
      const label = String(options.label || "janela").replace(SAFE_LABEL_RE, "_");
      try {
        await invoke("abrir_janela", {
          pedido: {
            label,
            caminho: toAppPath(options.url),
            title: options.title || "Levita",
            x: Number.isFinite(options.x) ? options.x : null,
            y: Number.isFinite(options.y) ? options.y : null,
            width: Number.isFinite(options.width) ? options.width : null,
            height: Number.isFinite(options.height) ? options.height : null,
            minWidth: Number.isFinite(options.minWidth) ? options.minWidth : null,
            minHeight: Number.isFinite(options.minHeight) ? options.minHeight : null,
            fullscreen: Boolean(options.fullscreen),
            resizable: options.resizable === undefined ? null : Boolean(options.resizable),
            focus: options.focus === undefined ? null : Boolean(options.focus),
            background: options.background || null,
          },
        });
      } catch (error) {
        console.error("[Levita] não foi possível abrir a janela", label, error);
        return null;
      }
      closedLabels.delete(label);
      return {
        label,
        close() {
          markClosed(label);
          invoke("fechar_janela", { label }).catch(() => {});
        },
        focus() {
          invoke("focar_janela", { label }).catch(() => {});
        },
        get closed() {
          return closedLabels.has(label);
        },
      };
    },

    onCloseRequested(handler) {
      if (embedded) {
        window.frameElement.onLevitaClose = handler;
        return;
      }
      currentWindow()
        .onCloseRequested((event) => {
          if (handler() === false) event.preventDefault();
        })
        .catch((error) => console.error("[Levita] onCloseRequested", error));
    },

    windowAction(action) {
      const win = currentWindow();
      const ignore = () => {};
      switch (action) {
        case "minimize":
          win.minimize().catch(ignore);
          break;
        case "maximize":
          win.toggleMaximize().catch(ignore);
          break;
        case "focus":
          win
            .unminimize()
            .then(() => win.setFocus())
            .catch(ignore);
          break;
        case "close":
          win.destroy().catch(ignore);
          break;
      }
    },

    async pickFiles({ multiple = false, accept = "" } = {}) {
      // O seletor do WebView fornece File.name mesmo quando a URI é numérica.
      // Sem filtro: o Android filtra por tipo MIME, e formatos sem tipo conhecido
      // (como partituras .mxl/.abc) ficariam cinza. O importador valida a extensão.
      if (isAndroid) return M.plataformaNavegador.pickFiles({ multiple, accept: "" });
      const extensoes = String(accept || "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.startsWith("."));
      try {
        const ids = await invoke("escolher_arquivos", { multiplo: Boolean(multiple), extensoes });
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          if (picked.size >= MAX_PICKED_TAURI) picked.delete(picked.keys().next().value);
          picked.set(id, true);
        }
        return ids;
      } catch (error) {
        console.error("[Levita] seleção de arquivos", error);
        return [];
      }
    },

    async readPicked(id) {
      // Arquivos escolhidos pelo seletor do navegador (ex.: <input type=file> da interface).
      const fromBrowser = await M.plataformaNavegador.readPicked(id);
      if (fromBrowser) return fromBrowser;
      if (!picked.has(id)) return null;
      try {
        const data = await invoke("ler_escolhido", { id });
        const name = String(id).replace(/^escolhido:\d+\//, "");
        return { name, bytes: new Uint8Array(data) };
      } catch (error) {
        console.error("[Levita] leitura do arquivo escolhido", error);
        return null;
      }
    },

    async convertOdpToPdf(source) {
      const bytes = source && source.bytes ? source.bytes : source;
      const data = await invoke("converter_odp", bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      return new Uint8Array(data);
    },

    dataFolder() {
      return invoke("pasta_dos_dados");
    },
  };

  M.plataforma = tauriPlatform;
  M.plataformaTauri = tauriPlatform;
})();
