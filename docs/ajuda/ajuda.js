(function () {
  const valid = ["pt", "ru", "es", "en"];
  const tabs = document.querySelectorAll("[data-set-lang]");
  const panels = document.querySelectorAll("[data-lang-panel]");
  const setLang = (lang, updateUrl) => {
    const key = valid.includes(lang) ? lang : "pt";
    document.documentElement.lang = key === "pt" ? "pt-BR" : key;
    tabs.forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.getAttribute("data-set-lang") === key));
    });
    panels.forEach((panel) => {
      panel.hidden = panel.getAttribute("data-lang-panel") !== key;
    });
    document.querySelectorAll("[data-keep-lang]").forEach((a) => {
      const baseHref = a.getAttribute("data-base-href") || a.getAttribute("href").split("?")[0];
      a.setAttribute("data-base-href", baseHref);
      a.setAttribute("href", baseHref + "?lang=" + key);
    });
    if (updateUrl && window.history && window.history.replaceState) {
      const url = new URL(window.location.href);
      url.searchParams.set("lang", key);
      window.history.replaceState({}, "", url.toString());
    }
  };
  tabs.forEach((btn) => {
    btn.addEventListener("click", () => setLang(btn.getAttribute("data-set-lang"), true));
  });
  const qp = new URLSearchParams(window.location.search).get("lang");
  const nav = String(navigator.language || "").toLowerCase().slice(0, 2);
  setLang(valid.includes(qp) ? qp : (valid.includes(nav) ? nav : "pt"), false);
})();
