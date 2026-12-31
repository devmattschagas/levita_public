/*
 * Motor do Levita — ponte com a interface.
 *
 * Instala window.pywebview.api de forma síncrona (a interface original já sabe
 * usar esse objeto) e dispara "pywebviewready", como o pywebview fazia.
 * Também cuida do que o Python fazia "por fora" das chamadas:
 *   - entregar o slide atual e o tema a uma projeção que acabou de abrir;
 *   - entregar a biblioteca ao Editor de Louvores quando ele abre;
 *   - perguntar antes de fechar o editor/programa com alterações não salvas.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const J = M.janelas;
  if (J.role === "frame") return;
  const api = new M.AppApi();
  const hasOwn = Object.prototype.hasOwnProperty;
  const clonePlain = (M.songStorage && M.songStorage.clonePlain) || M.util.clone;

  const methodNames = Object.getOwnPropertyNames(M.AppApi.prototype).filter(
    (name) => name !== "constructor" && !name.startsWith("_") && typeof api[name] === "function",
  );
  const methodSet = new Set(methodNames);

  // Métodos cuja implementação em AppApi já retorna objetos novos/isolados
  // (evita clonar duas vezes respostas grandes como louvores PPTX de 1-2 MB).
  const FRESH_RESPONSE_METHODS = new Set([
    "list_locales", "load_locale", "get_locale", "set_locale",
    "list_displays", "set_selected_displays", "set_sign_display", "get_display_settings",
    "get_ui_session_state", "save_ui_session_state", "get_system_parameters", "save_system_parameters",
    "get_custom_css_url",
    "open_projection", "close_projection", "update_projection", "projection_status", "sync_preview_to_projection",
    "open_louvor_editor", "open_import_louvores", "close_import_louvores", "open_theme_editor", "close_theme_editor",
    "open_personalizado_editor", "set_louvor_editor_dirty", "confirm_close_louvor_editor", "cancel_close_louvor_editor",
    "confirm_close_main_window", "cancel_close_main_window", "close_all_windows", "window_action",
    "get_pending_personalizado_file", "get_pending_louvor_target",
    "list_templates", "load_template", "delete_template", "save_template",
    "list_pages", "get_page_html",
    "list_louvor_collections", "list_louvor_songs", "load_louvor_song", "save_louvor_song",
    "reorder_louvor_songs", "create_louvor_song", "notify_louvor_library_updated",
    "select_import_files", "import_louvores",
    "list_accessibility_tracks", "select_accessibility_media", "select_accessibility_gifs",
    "save_accessibility_track", "delete_accessibility_track",
    "list_sign_packs", "load_sign_pack", "save_sign_pose", "suggest_sign_gloss",
    "list_custom_presentations", "load_custom_presentation", "save_custom_presentation",
    "create_custom_presentation", "import_custom_presentation", "delete_custom_presentation",
    "select_bible_file", "import_bible",
  ]);

  const copy = (value) => {
    if (value === undefined || value === null || typeof value !== "object") return value;
    return clonePlain(value);
  };

  const hasKeys = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    for (const key in obj) {
      if (hasOwn.call(obj, key)) return true;
    }
    return false;
  };

  // Estado local desta janela usado para decidir o fechamento sem esperar RPC.
  const local = { editorDirty: false, forceClose: false };

  async function call(name, args) {
    if (name === "set_louvor_editor_dirty") local.editorDirty = args[0] === true;
    if (name === "confirm_close_louvor_editor" || name === "confirm_close_main_window") {
      local.forceClose = true;
      local.editorDirty = false;
    }
    if (!J.isMain && M.MAIN_OWNED.has(name)) {
      try {
        return await J.rpc(name, args);
      } catch (error) {
        // Sem janela principal (página aberta sozinha): roda aqui mesmo.
        console.warn(`[Levita] ${name}: ${error.message}; executando nesta janela.`);
      }
    }
    const result = await api[name](...args);
    return FRESH_RESPONSE_METHODS.has(name) ? result : copy(result);
  }

  const proxy = {};
  for (let i = 0; i < methodNames.length; i += 1) {
    const name = methodNames[i];
    proxy[name] = (...args) => call(name, args);
  }

  window.pywebview = window.pywebview || {};
  window.pywebview.api = proxy;
  window.pywebview.token = window.pywebview.token || M.util.uuidHex(16);
  M.apiInstance = api;

  // --------------------------------------------------------------- janela principal
  if (J.isMain) {
    J.serveRpc((method, args) => {
      if (!methodSet.has(method)) throw new Error(`método desconhecido: ${method}`);
      return api[method](...(Array.isArray(args) ? args : []));
    });

    J.on("windowReady", async (message) => {
      const target = message.from;
      if (message.role === "projection" || message.role === "sign") {
        if (api._projectionThemeHref) J.send(target, "theme", { href: api._projectionThemeHref });
        if (api._lastProjectionPayload) J.send(target, "render", { payload: api._lastProjectionPayload });
        return;
      }
      if (message.role === "editor") {
        const songs = await api._louvorIndex.getLibrary();
        J.send(target, "event", { name: "levitaEditorLibrary", detail: { songs } });
        if (hasKeys(api._pendingLouvorTarget)) {
          J.send(target, "event", { name: "levitaEditorOpenTarget", detail: { ...api._pendingLouvorTarget } });
        }
      }
    });

    const CHILD_WINDOW_FIELDS = {
      editor: "_editorWindow",
      import: "_importWindow",
      "theme-editor": "_themeEditorWindow",
      "personalizado-editor": "_personalizadoEditorWindow",
    };

    J.on("windowClosed", (message) => {
      const field = hasOwn.call(CHILD_WINDOW_FIELDS, message.role) ? CHILD_WINDOW_FIELDS[message.role] : null;
      if (field) {
        api[field] = null;
        if (message.role === "editor") api._louvorEditorDirty = false;
      }
    });

    M.plataforma.onCloseRequested?.(() => {
      if (local.forceClose) return true;
      const editorOpen = api._editorWindow && !api._editorWindow.closed;
      if (editorOpen && api._louvorEditorDirty) {
        window.dispatchEvent(new CustomEvent("levitaMainRequestClose"));
        return false;
      }
      api.close_all_windows();
      return true;
    });
  } else {
    const announce = () => J.send("main", "windowReady", { role: J.role });
    // A saída carrega os scripts de forma dinâmica. O DOM pode estar pronto
    // antes de renderProjection, o que descartava o primeiro slide recebido.
    if ((J.role === "projection" || J.role === "sign") && !window.renderProjection) {
      window.addEventListener("levitaProjectionReady", announce, { once: true });
    } else if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", announce, { once: true });
    } else announce();
    window.addEventListener("pagehide", () => J.send("main", "windowClosed", { role: J.role }));

    if (J.role === "editor") {
      M.plataforma.onCloseRequested?.(() => {
        if (local.forceClose || !local.editorDirty) return true;
        window.dispatchEvent(new CustomEvent("levitaEditorRequestClose"));
        return false;
      });
    }
  }

  // Alterações nos louvores e temas feitas por outra janela.
  J.on("libraryImported", () => api._refreshImportedLibrary());
  J.on("louvoresChanged", (message) => api._louvoresChanged(message.collection, false));
  J.on("refreshTemplates", () => api._invalidateTemplates());

  // Mesmo aviso que o pywebview dava quando a API estava pronta.
  const fireReady = () => window.dispatchEvent(new Event("pywebviewready"));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(fireReady), { once: true });
  else setTimeout(fireReady);
})();
