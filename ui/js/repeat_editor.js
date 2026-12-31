(() => {
  "use strict";

  // Só altera o slide ao confirmar. A seleção no texto e os seletores de
  // linha são duas maneiras de definir o mesmo intervalo inclusivo.
  window.LevitaRepeatEditor = {
    open({ lines, repeats, selectedId, selection, apply }) {
      const dialog = document.getElementById("repeat-editor");
      if (!dialog || dialog.open || !lines.length) return;
      const field = (name) => dialog.querySelector("#repeat-" + name);
      const target = field("target");
      const text = field("text");
      const start = field("start");
      const end = field("end");
      const count = field("count");
      const label = (n) => n === 2 ? "BIS" : n + "X";
      const options = (select, values) => select.replaceChildren(...values.map((value, i) => new Option(value, i)));
      const lineNumbers = lines.map((_, i) => String(i + 1));
      options(start, lineNumbers);
      options(end, lineNumbers);
      options(target, [...repeats.map((r) => label(r.count) + " · linhas " + (r.start + 1) + "–" + (r.end + 1)), "+ Nova repetição"]);
      count.replaceChildren(...Array.from({ length: 8 }, (_, i) => new Option(i ? String(i + 2) : "2 (BIS)", i + 2)));
      text.value = lines.map(line => line.text).join("\n");
      const offsets = [0];
      for (const line of lines) offsets.push(offsets[offsets.length - 1] + line.text.length + 1);
      const existing = () => repeats[target.selectedIndex];
      function update(highlight = false) {
        const a = start.selectedIndex;
        const b = end.selectedIndex;
        const conflict = repeats.some(r => r !== existing() && (
          (a === r.start && b === r.end) ||
          (a < r.start && b >= r.start && b < r.end) ||
          (r.start < a && r.end >= a && r.end < b)
        ));
        field("apply").disabled = conflict || a > b;
        field("summary").textContent = conflict ? "O trecho cruza outra chave. Ajuste as linhas."
          : label(Number(count.value)) + " · " + (a === b ? "linha " + (a + 1) : "linhas " + (a + 1) + " a " + (b + 1))
            + " · " + count.value + " vezes no Levita+";
        if (highlight) text.setSelectionRange(offsets[a], offsets[b + 1] - 1);
      }
      function load(range = existing()) {
        start.selectedIndex = range?.start ?? 0;
        end.selectedIndex = range?.end ?? lines.length - 1;
        count.value = String(existing()?.count || 2);
        field("remove").hidden = !existing();
        update(true);
      }
      function readSelection() {
        if (text.selectionStart === text.selectionEnd) return;
        start.selectedIndex = offsets.findIndex(off => off > text.selectionStart) - 1;
        end.selectedIndex = offsets.findIndex(off => off >= text.selectionEnd) - 1;
        update();
      }
      target.selectedIndex = Math.max(0, repeats.findIndex(r => r.markerId === selectedId || r.braceId === selectedId));
      target.onchange = () => load();
      text.onselect = readSelection;
      text.onkeyup = readSelection;
      start.onchange = () => {
        if (start.selectedIndex > end.selectedIndex) end.selectedIndex = start.selectedIndex;
        update(true);
      };
      end.onchange = () => {
        if (end.selectedIndex < start.selectedIndex) start.selectedIndex = end.selectedIndex;
        update(true);
      };
      count.onchange = () => update(true);
      field("cancel").onclick = () => dialog.close();
      field("remove").onclick = () => { apply(existing(), null); dialog.close(); };
      dialog.querySelector("form").onsubmit = (event) => {
        event.preventDefault();
        if (field("apply").disabled) return;
        apply(existing(), { start: start.selectedIndex, end: end.selectedIndex, count: Number(count.value) });
        dialog.close();
      };
      dialog.showModal();
      load(selection || existing());
      text.focus();
    }
  };
})();
