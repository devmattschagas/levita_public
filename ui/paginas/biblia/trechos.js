// As séries guardam referências na tradução escolhida. Uma seleção parcial
// também guarda o recorte para verificar se a tradução ainda corresponde.
(() => {
  "use strict";
  const MAX_SERIES = 50;
  const MAX_ITEMS = 200;
  const MAX_CHARS = 280;
  const MAX_PAGES = 1000;
  const ref = (book, chapter, start, end) =>
    book.name + " " + (chapter + 1) + ":" + (start + 1) + (end > start ? "–" + (end + 1) : "");

  // A área de seleção reserva uma quebra de linha por versículo.
  const verseText = value => String(value ?? "").replace(/\r\n?|\n/g, " ").trim();
  function resolve(books, item) {
    if (!item || ![item.chapter, item.start, item.end].every(Number.isInteger)) return null;
    if (!books || !Object.hasOwn(books, item.bookId) || item.chapter < 0) return null;
    const book = books[item.bookId];
    const verses = book?.chapters?.[item.chapter];
    if (!Array.isArray(verses) || item.start < 0 || item.end < item.start || item.end >= verses.length) return null;
    const parts = verses.slice(item.start, item.end + 1).map(verseText);
    if (parts.some(text => !text)) return null;
    if (item.clip) {
      const { offset, text } = item.clip;
      if (!Number.isInteger(offset) || offset < 0 || typeof text !== "string" || !text.trim() ||
          offset >= parts[0].length || text.split("\n").length !== parts.length ||
          parts.join("\n").slice(offset, offset + text.length) !== text) return null;
      parts.splice(0, parts.length, ...text.split("\n"));
    }
    return { book, parts, reference: ref(book, item.chapter, item.start, item.end) };
  }

  // Nunca misturar capítulos ou séries na mesma tela. As quebras são entre
  // versículos, preservando a referência exata de cada página.
  function paginate(books, items) {
    if (!Array.isArray(items) || items.length > MAX_ITEMS) return null;
    const pages = [];
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      const resolved = resolve(books, item);
      if (!resolved) return null;
      let current = null;
      for (const [offset, part] of resolved.parts.entries()) {
        const verse = item.start + offset;
        if (!current || current.verseText.length + part.length + 1 > MAX_CHARS) {
          current = { index, bookId: item.bookId, chapter: item.chapter, start: verse,
            bookName: resolved.book.name, verseText: "" };
          pages.push(current);
          if (pages.length > MAX_PAGES) return null;
        }
        current.verseText += (current.verseText ? " " : "") + part;
        current.end = verse;
        current.reference = ref(resolved.book, item.chapter, current.start, verse);
      }
    }
    return pages;
  }

  function create({ root, state, play, live }) {
    const el = id => root.querySelector("#" + id);
    const dialog = el("passages-dialog");
    const book = el("passage-book"), chapter = el("passage-chapter");
    const from = el("passage-from"), to = el("passage-to");
    const text = el("passage-text"), list = el("series-items");
    const select = el("series-select"), form = el("series-name-form");
    const confirm = el("series-confirm"), input = el("series-name");
    const status = message => { el("passages-status").textContent = message; };
    let store;
    let key;
    let item;
    let creating = false;
    const active = () => store.series[store.selected];
    const defaults = () => ({ selected: 0, series: [{ name: "Minha série", items: [] }] });

    function read() {
      key = "levitaBibleSeries.v1." + String(state.translationId).toLowerCase();
      try {
        const data = JSON.parse(localStorage.getItem(key));
        if (data == null) return defaults();
        if (Array.isArray(data.series) && data.series.length && data.series.length <= MAX_SERIES &&
            data.series.every(s => typeof s?.name === "string" && Array.isArray(s.items) && s.items.length <= MAX_ITEMS)) {
          if (!Number.isInteger(data.selected) || !data.series[data.selected]) data.selected = 0;
          return data;
        }
      } catch (error) {
        console.warn("Falha ao abrir as séries", error);
      }
      status("Não foi possível ler as séries salvas. Os dados foram preservados.");
      return null;
    }

    function save(change, message = "") {
      if (!store) return;
      const next = JSON.parse(JSON.stringify(store));
      change(next, next.series[next.selected]);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        status("Sem espaço ou sem acesso ao armazenamento. A alteração não foi salva.");
        return;
      }
      store = next;
      renderList();
      status(message);
    }

    function present(items, name = "", index = 0) {
      const pages = paginate(state.booksById, items);
      if (!pages?.length) {
        status("Confira as referências. Há um trecho indisponível ou páginas demais para uma série.");
        return;
      }
      dialog.close();
      play({ items, pages, name, position: Math.max(0, pages.findIndex(page => page.index === index)),
        translation: state.translationId });
    }

    function renderList() {
      form.hidden = true;
      confirm.hidden = true;
      select.replaceChildren(...store.series.map((s, i) => new Option(s.name, i)));
      select.selectedIndex = store.selected;
      list.replaceChildren();
      const items = active().items;
      el("series-play").disabled = !items.length;
      el("series-new").disabled = store.series.length >= MAX_SERIES;
      if (!items.length) {
        const empty = document.createElement("li");
        empty.className = "series-empty";
        empty.textContent = "Salve trechos aqui na ordem em que deseja apresentá-los.";
        list.append(empty);
      }
      items.forEach((entry, index) => {
        const row = document.createElement("li");
        const resolved = resolve(state.booksById, entry);
        const title = resolved?.reference || "Trecho indisponível";
        const button = (label, action, icon = "", disabled = false) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.title = label;
          btn.setAttribute("aria-label", label);
          btn.disabled = disabled;
          if (icon) {
            const i = document.createElement("i");
            i.className = "ph-bold ph-" + icon;
            btn.append(i);
          }
          btn.onclick = action;
          row.append(btn);
          return btn;
        };
        const open = button("Iniciar em " + title, () => present(items, active().name, index), "", !resolved);
        open.className = "series-open";
        open.textContent = (index + 1) + ". " + title;
        const excerpt = document.createElement("small");
        excerpt.textContent = resolved?.parts.join(" ") || "Remova esta referência";
        open.append(excerpt);
        const move = delta => save((_, series) => {
          const [moved] = series.items.splice(index, 1);
          series.items.splice(index + delta, 0, moved);
        });
        button("Subir " + title, () => move(-1), "arrow-up", !index);
        button("Descer " + title, () => move(1), "arrow-down", index === items.length - 1);
        button("Remover " + title, () => save((_, s) => s.items.splice(index, 1), "Trecho removido."), "x");
        list.append(row);
      });
    }

    function updateSelection() {
      const value = text.value;
      const raw = value.slice(text.selectionStart, text.selectionEnd);
      const clipped = raw.trim();
      const partial = Boolean(clipped && clipped !== value);
      const offset = partial ? text.selectionStart + raw.length - raw.trimStart().length : 0;
      const prefix = value.slice(0, offset);
      const start = from.selectedIndex + prefix.split("\n").length - 1;
      const end = partial ? start + clipped.split("\n").length - 1 : to.selectedIndex;
      item = { bookId: book.value, chapter: chapter.selectedIndex, start, end };
      if (partial) item.clip = { offset: offset - prefix.lastIndexOf("\n") - 1, text: clipped };
      const resolved = resolve(state.booksById, item);
      const pages = resolved ? paginate(state.booksById, [item])?.length : 0;
      el("passage-preview").textContent = pages ? resolved.reference + (partial ? " · seleção" : "")
        + (pages > 1 ? " · " + pages + " telas" : "") : "Selecione um trecho disponível";
      el("passage-use").disabled = !pages;
      el("passage-add").disabled = !pages || !store;
    }

    const numbers = (select, total, index) => {
      select.replaceChildren(...Array.from({ length: total }, (_, n) => new Option(n + 1, n)));
      select.selectedIndex = Math.min(total - 1, Math.max(0, index));
    };
    const currentBook = () => state.booksById[book.value];
    const verses = () => currentBook()?.chapters?.[chapter.selectedIndex] || [];
    function showText() {
      text.value = verses().slice(from.selectedIndex, to.selectedIndex + 1).map(verseText).join("\n");
      text.setSelectionRange(0, 0);
      text.scrollTop = 0;
      updateSelection();
    }
    function populate(start = 0, end = start) {
      numbers(from, verses().length, start);
      numbers(to, verses().length, end);
      showText();
    }
    book.onchange = () => { numbers(chapter, currentBook().chapters.length, 0); populate(); };
    chapter.onchange = () => populate();
    from.onchange = () => { if (to.selectedIndex < from.selectedIndex) to.value = from.value; showText(); };
    to.onchange = () => { if (from.selectedIndex > to.selectedIndex) from.value = to.value; showText(); };
    text.onselect = text.onkeyup = text.onpointerup = updateSelection;
    el("passage-use").onclick = () => present([item]);
    el("passage-add").onclick = () => {
      if (active().items.length >= MAX_ITEMS) return status("A série está cheia. Crie outra série.");
      save((_, s) => s.items.push(item), "Trecho salvo em " + active().name + ".");
      list.scrollTop = list.scrollHeight;
    };
    select.onchange = () => save(data => { data.selected = select.selectedIndex; });
    el("series-play").onclick = () => present(active().items, active().name);
    el("series-delete").onclick = () => { form.hidden = true; confirm.hidden = false; };
    el("series-keep").onclick = () => { confirm.hidden = true; };
    el("series-remove").onclick = () => save(data => {
      data.series.splice(data.selected, 1);
      if (!data.series.length) data.series = defaults().series;
      data.selected = Math.max(0, data.selected - 1);
    }, "Série excluída.");
    const edit = isNew => {
      creating = isNew;
      confirm.hidden = true;
      form.hidden = false;
      input.value = creating ? "" : active().name;
      input.focus();
      input.select();
    };
    el("series-new").onclick = () => edit(true);
    el("series-edit").onclick = () => edit(false);
    el("series-cancel").onclick = () => { form.hidden = true; };
    form.onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name || store.series.some((s, i) => (creating || i !== store.selected) && s.name.toLowerCase() === name.toLowerCase())) {
        return status("Escolha um nome diferente para a série.");
      }
      save((data, s) => {
        if (creating) data.selected = data.series.push({ name, items: [] }) - 1;
        else s.name = name;
      });
    };
    el("passages-close").onclick = () => dialog.close();
    el("bible-passages").onclick = () => {
      if (!state.bookOrder.length || dialog.open) return;
      status(live() ? "A Bíblia está no telão. Abrir um trecho ou iniciar a série muda a projeção." :
        "Séries salvas neste aparelho para a tradução selecionada.");
      el("passages-translation").textContent = String(state.translationId).toUpperCase();
      store = read();
      el("series-select").closest("section").hidden = !store;
      if (store) renderList();
      book.replaceChildren(...state.bookOrder.map(id => new Option(state.booksById[id].name, id)));
      const selected = state.reading;
      const initial = selected?.items[selected.pages[selected.position].index];
      book.value = initial?.bookId || state.activeBookId || state.bookOrder[0];
      if (!currentBook()) book.selectedIndex = 0;
      numbers(chapter, currentBook().chapters.length, initial?.chapter ?? state.activeChapterIndex ?? 0);
      populate(initial?.start ?? state.activeVerseIndex ?? 0, initial?.end);
      dialog.showModal();
      if (initial?.clip) {
        text.setSelectionRange(initial.clip.offset, initial.clip.offset + initial.clip.text.length);
        updateSelection();
      }
    };
  }

  window.LevitaBiblePassages = { create, paginate };
})();
