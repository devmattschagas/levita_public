// Uma janela de saída por monitor. Navegar na interface não transfere o controle do telão.
(() => {
  "use strict";
  const banner = document.getElementById("projection-source");
  const transfer = document.getElementById("projection-transfer");
  const stop = document.getElementById("projection-stop");
  const names = { louvores: "Louvores", biblia: "Bíblia", personalizado: "Personalizado" };
  const api = () => window.pywebview?.api;
  const frozen = () => window.LevitaApp?.getProjectionFrozen?.();
  let page = null;
  let owner = "";
  let open = false;
  let busy = false;
  let timer = 0;
  let revision = 0;
  let checking = false;

  const owns = (id) => open && page?.id === id && owner === id;
  function refresh() {
    const button = page?.button();
    const active = page && owns(page.id);
    if (button) {
      button.disabled = busy;
      button.classList.toggle("projection-running", open);
      button.setAttribute("aria-pressed", String(open));
      if (button.dataset.running !== String(open)) {
        button.dataset.running = String(open);
        const label = open ? "PARAR" : "PROJETAR";
        const icon = document.createElement("i");
        icon.className = "ph-bold text-2xl " + (open ? "ph-stop-circle" : "ph-broadcast");
        icon.setAttribute("aria-hidden", "true");
        const span = document.createElement("span");
        span.textContent = window.LevitaI18n?.t(open ? "common.stopProject" : "common.project", label) || label;
        button.replaceChildren(icon, span);
      }
    }
    page?.render(active);
    banner.hidden = !open || Boolean(active && button);
    if (banner.hidden) return;
    banner.querySelector("span").textContent = "No telão · " + (names[owner] || "Projeção");
    stop.hidden = Boolean(button);
    stop.disabled = busy;
    transfer.hidden = !button || active;
    transfer.disabled = busy || frozen();
    if (page) transfer.textContent = "Exibir " + names[page.id];
  }

  function setOutput(isOpen, source = "") {
    open = isOpen;
    owner = open ? source : "";
    revision++;
    if (open && !timer) timer = setInterval(checkStatus, 1500);
    if (!open && timer) {
      clearInterval(timer);
      timer = 0;
    }
    refresh();
  }

  // A janela também pode ser fechada pelo sistema ou pela desconexão da tela.
  async function checkStatus() {
    if (busy || checking || !api()?.projection_status) return;
    checking = true;
    const token = revision;
    try {
      const status = await api().projection_status();
      if (token === revision && !busy && status && Boolean(status.open) !== open) {
        setOutput(Boolean(status.open));
      }
    } catch (error) {
      console.warn("Falha ao consultar o projetor", error);
    } finally {
      checking = false;
    }
  }

  async function change(action) {
    const source = page;
    const bridge = api();
    if (busy || !bridge || (!source && action !== "stop")) return;
    busy = true;
    revision++;
    refresh();
    try {
      const status = await bridge.projection_status();
      if (action === "stop") {
        if (status.open) {
          const result = await bridge.close_projection();
          if (result?.status === "error") throw Error(result.message);
        }
        setOutput(false);
        if (frozen()) window.LevitaApp.setProjectionFrozen(false);
        return;
      }
      if (source !== page) return;
      if (Boolean(status.open) !== open) {
        const actuallyOpen = Boolean(status.open);
        setOutput(actuallyOpen);
        if (actuallyOpen) {
          source.toast(`A projeção já está aberta. Use "Exibir ${names[source.id]}" para trocar o conteúdo.`, "warning");
          return;
        }
        if (action !== "start") {
          source.toast("A projeção foi fechada. Clique em Projetar para abrir novamente.", "warning");
          return;
        }
      }
      if (frozen()) {
        source.toast("Descongele a projeção antes de mudar o conteúdo.", "warning");
        return;
      }
      if (!source.ready()) {
        source.toast("Selecione um conteúdo para projetar.", "warning");
        return;
      }
      if (action === "start") {
        if (open) return;
        let displayIds;
        try {
          displayIds = JSON.parse(localStorage.getItem("levitaSelectedDisplays") || "[]");
        } catch { /* o motor usa os monitores salvos */ }
        const result = await bridge.open_projection({ displayIds, themeHref: source.theme() });
        if (result?.status !== "ok") throw Error(result?.message || "Não foi possível abrir a projeção.");
        if (source !== page || frozen() || !source.ready()) {
          await bridge.close_projection();
          setOutput(false);
          return;
        }
        if (result.fallbackPrimary) source.toast("Monitor não encontrado. Usando a tela principal.", "warning");
        bridge.window_action?.("focus")?.catch?.(() => {});
      } else if (!open) return;
      setOutput(true, source.id);
      source.send();
    } catch (error) {
      (source || page)?.toast(error.message || "Falha ao controlar a projeção.", "error");
      console.warn("Projeção", error);
    } finally {
      busy = false;
      refresh();
    }
  }

  stop.addEventListener("click", () => change("stop"));
  transfer.addEventListener("click", () => change("transfer"));
  window.addEventListener("focus", checkStatus);
  window.addEventListener("pywebviewready", checkStatus);
  window.addEventListener("levitaProjectionFreezeChanged", refresh);
  window.LevitaProjectionSession = {
    attach(source) {
      page = source;
      refresh();
      checkStatus();
    },
    detach() {
      page = null;
      refresh();
    },
    refresh,
    owns,
    toggle: () => change(open ? "stop" : "start")
  };
})();
