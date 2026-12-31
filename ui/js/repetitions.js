// Os índices incluem somente as linhas lidas pelo Levita+. Linhas vazias ainda
// ocupam espaço no PPTX e precisam entrar na conta ao localizar uma chave.
(() => {
  "use strict";
  const MAX_MARKS = 32;
  const countOf = (text) => {
    const label = String(text || "").toUpperCase().replace(/[\s().:]/g, "");
    if (/^(BIS|БИС|БІС|REPETIR|REPETE|REPEAT|ПОВТОР|ПОВТ)$/.test(label)) return 2;
    const numeric = label.match(/^([2-9])[X×Х]$|^[X×Х]([2-9])$/);
    return numeric ? Number(numeric[1] || numeric[2]) : 0;
  };
  const center = (box) => Number(box?.y || 0) + Number(box?.cy || 0) / 2;
  const idOf = (obj) => String(obj?.id ?? "");

  function linesOf(objects, extract, ignore) {
    const lines = [];
    const sorted = [...objects].sort((a, b) =>
      (a.bounds?.y || 0) - (b.bounds?.y || 0) || (a.bounds?.x || 0) - (b.bounds?.x || 0));
    for (const obj of sorted) {
      const bounds = obj.bounds || {};
      const box = obj.textBox || {};
      const top = (bounds.y || 0) + (box.tIns || 0);
      const height = Math.max(0, (bounds.cy || 0) - (box.tIns || 0) - (box.bIns || 0));
      const paragraphs = obj.text?.paragraphs?.length ? obj.text.paragraphs : [{ text: obj.text?.text }];
      const emu = bounds.cy > 10000;
      const spacingPt = (value, pt, fallback) => {
        if (value?.type === "pt") return value.value / 100;
        if (value?.type === "pct") return pt * 1.2 * value.value / 100000;
        return fallback;
      };
      let total = 0;
      const rows = [];
      paragraphs.forEach((paragraph, index) => {
        const parts = extract(paragraph).replace(/\r/g, "").split("\n");
        const pt = paragraph.runs?.reduce((max, run) => Math.max(max, run.style?.sizePt || 0), 0)
          || paragraph.style?.sizePt || 28;
        const weight = spacingPt(paragraph.lineSpacing, pt, pt * 1.2);
        total += spacingPt(paragraph.spaceBefore, pt, 0);
        parts.forEach((part, sub) => {
          const text = part.trim();
          if (text && !ignore(text)) {
            rows.push({ text, objectId: idOf(obj), paragraph: index, sub, parts: parts.length, offset: total, weight });
          }
          total += weight;
        });
        total += spacingPt(paragraph.spaceAfter, pt, 0);
      });
      // Uma caixa pode ter espaço de sobra, por exemplo para o último
      // verso, que quebra em duas linhas. O espaço não aumenta a distância
      // entre os versos anteriores. Em EMU há 12700 unidades por ponto.
      const natural = emu ? 12700 * (box.fontScale || 1) : Infinity;
      if (emu && box.wrap !== "none" && total * natural < height) {
        // O DrawingML conserva a altura das quebras automáticas sem criar
        // novos parágrafos. Atribuir a folga a versos que excedem a largura.
        const width = bounds.cx - (box.lIns || 0) - (box.rIns || 0);
        let extra = 0;
        for (const row of rows) {
          row.offset += extra;
          const p = paragraphs[row.paragraph];
          const pt = p.runs?.find(run => run.style?.sizePt)?.style.sizePt || p.style?.sizePt || 28;
          const remaining = height / natural - total - extra;
          if (width > 0 && remaining >= row.weight * 0.8 && row.text.length * pt * natural * 0.54 > width) {
            const addition = Math.min(remaining, row.weight);
            row.weight += addition;
            extra += addition;
          }
        }
        total += extra;
      }
      const scale = total > 0 ? Math.min(natural, height / total) : 0;
      const anchor = box.anchor === "ctr" ? 0.5 : box.anchor === "b" ? 1 : 0;
      const origin = top + anchor * Math.max(0, height - scale * total);
      for (const row of rows) {
        lines.push({ ...row, top: origin + row.offset * scale, height: row.weight * scale });
      }
    }
    return lines;
  }

  function nearestBrace(label, braces) {
    const b = label.bounds;
    let nearest = null;
    let best = Infinity;
    for (const brace of braces) {
      const r = brace.bounds;
      const dy = Math.abs(center(b) - center(r));
      const dx = Math.min(Math.abs(b.x - r.x - r.cx), Math.abs(r.x - b.x - b.cx));
      const distance = dy * 2 + dx;
      if (distance < best) {
        best = distance;
        nearest = brace;
      }
    }
    return nearest;
  }

  function inferRange(lines, bounds) {
    const hits = [];
    lines.forEach((line, index) => {
      const y = line.top + line.height / 2;
      // Pontas desenhadas à mão por vezes terminam sobre o próprio glifo.
      if (/^(?:coro|refrão|chorus|estribillo|припев|final|instrumentos?)\s*:?$/iu.test(line.text)) return;
      const first = index === 0 ? line.height * 0.1 : 0;
      if (line.height > 0 && y >= bounds.y - first && y <= bounds.y + bounds.cy + line.height * 0.08) hits.push(index);
    });
    if (hits.length) return { start: hits[0], end: hits[hits.length - 1] };
    // Uma chave estreita pode ficar entre duas linhas depois do ajuste da caixa.
    let best = Infinity;
    let closest = 0;
    lines.forEach((line, index) => {
      const distance = Math.abs(line.top + line.height / 2 - center(bounds));
      if (distance < best) {
        best = distance;
        closest = index;
      }
    });
    return { start: closest, end: closest };
  }

  // Os avisos de vozes aparecem em caixas separadas, ligadas por chave.
  // Ao reformatar, pôr a indicação antes do primeiro verso correspondente
  // em vez de juntá-la ao final da estrofe. O slide original fica intacto.
  function withVoices(slide, lyrics, extract, ignore, labels = [], helpers = null) {
    const voices = lyrics.filter(obj => obj.bounds && /^\[[HM]\]$/i.test(String(obj.text?.text || "").trim()));
    if (!voices.length) return lyrics;
    const isBrace = (obj) => obj?.bounds?.cy > 0 && (
      ["rightBrace", "leftBrace"].includes(obj.shape?.name) ||
      Boolean(helpers?.isBrace?.(obj) || (obj.shape?.name === "custom" && !obj.fill && obj.line))
    );
    const braces = new Set((slide.objects || []).filter(isBrace));
    if (!braces.size) return lyrics;
    for (const label of labels) {
      const text = label?.repeat || helpers?.text?.(label) || label?.text?.text;
      if (!countOf(text)) continue;
      const savedId = label?.meta?.repeatRange?.braceId;
      const claimed = savedId
        ? [...braces].find(obj => idOf(obj) === savedId)
        : (label?.bounds && nearestBrace(label, braces));
      if (claimed) braces.delete(claimed);
    }
    const voiceBraces = new Set([...braces].filter(obj => ["rightBrace", "leftBrace"].includes(obj.shape?.name)));
    if (voices.length > voiceBraces.size) return lyrics;
    const body = lyrics.filter(obj => !voices.includes(obj));
    const lines = linesOf(body, extract, ignore);
    if (!lines.length) return lyrics;
    const next = body.slice();
    for (const voice of voices) {
      const brace = nearestBrace(voice, voiceBraces);
      if (!brace) return lyrics;
      voiceBraces.delete(brace);
      const { start } = inferRange(lines, brace.bounds);
      const line = lines[start];
      const index = next.findIndex(obj => idOf(obj) === line.objectId);
      const obj = next[index];
      const p = obj?.text?.paragraphs?.[line.paragraph];
      if (!p?.runs?.length) return lyrics;
      const runs = p.runs.slice();
      let part = 0;
      let at = 0;
      while (at < runs.length && part < line.sub) {
        if (runs[at++].type === "break") part++;
      }
      const style = voice.text.paragraphs?.[0]?.runs?.[0]?.style;
      runs.splice(at, 0, { text: voice.text.text.trim() + " ", style: { ...style } });
      const paragraphs = obj.text.paragraphs.slice();
      paragraphs[line.paragraph] = { ...p, runs, text: extract({ runs }) };
      next[index] = { ...obj, text: { ...obj.text, paragraphs } };
    }
    return next;
  }

  function describe(slide, lyrics, labels, helpers) {
    const lines = linesOf(lyrics, helpers.extract, helpers.ignore);
    const repeats = [];
    if (!lines.length) return { lines, repeats };
    const braces = new Set((slide.objects || []).filter((obj) => obj?.bounds?.cy > 0 &&
      (helpers.isBrace(obj) || obj.shape?.name === "custom" && !obj.fill && obj.line)));
    for (const label of labels.slice(0, MAX_MARKS)) {
      const count = countOf(label.repeat || helpers.text(label));
      if (!count) continue;
      const saved = label.meta?.repeatRange;
      const brace = (saved?.braceId && [...braces].find((obj) => idOf(obj) === saved.braceId))
        || (label.bounds && nearestBrace(label, braces));
      if (brace) braces.delete(brace);
      const valid = Number.isInteger(saved?.start) && Number.isInteger(saved?.end)
        && saved.start >= 0 && saved.end >= saved.start && saved.end < lines.length;
      const range = valid ? saved : brace ? inferRange(lines, brace.bounds) : { start: 0, end: lines.length - 1 };
      repeats.push({
        start: range.start, end: range.end, count,
        markerId: idOf(label), braceId: idOf(brace)
      });
    }
    return { lines, repeats };
  }

  // O ajuste de fonte pode alterar a altura de cada linha. Medir as linhas
  // já diagramadas no palco virtual, sem modificar o documento importado.
  function align(data, layers, viewport, virtualHeight) {
    const rect = viewport.getBoundingClientRect();
    if (!rect.height) return;
    const scale = virtualHeight / rect.height;
    const position = (line, bottom) => {
      const layer = layers[line.objectId]?.[0];
      const p = layer?.querySelector(".louvor-text")?.children[line.paragraph];
      if (!p) return NaN;
      const box = p.getBoundingClientRect();
      return (box.top - rect.top + box.height * (line.sub + Number(bottom)) / line.parts) * scale;
    };
    const moves = [];
    const virtualWidth = rect.width * scale;
    for (const item of data.repeats) {
      const brace = layers[item.braceId]?.[0];
      const label = layers[item.markerId]?.[0];
      if (!brace || !label) continue;
      const top = position(data.lines[item.start], false);
      const bottom = position(data.lines[item.end], true);
      if (!(bottom > top)) continue;
      const h = parseFloat(label.style.height);
      const inset = Math.min(6, (bottom - top) * 0.1);
      // Em versos curtos o autor pode colocar a chave dentro da caixa
      // de texto. Mover o par apenas se a fonte real invadir esse espaço.
      const bx = parseFloat(brace.style.left);
      const lx = parseFloat(label.style.left);
      // A caixa do BIS pode começar antes da chave por causa da margem
      // interna. Usar os centros para determinar o lado da indicação.
      const bw = parseFloat(brace.style.width);
      const lw = parseFloat(label.style.width);
      const right = lx + lw / 2 >= bx + bw / 2;
      const near = right ? Math.min(bx, lx) : Math.max(bx + bw, lx + lw);
      const far = right ? Math.max(bx + bw, lx + lw) : Math.min(bx, lx);
      let offset = 0;
      const measured = new Set();
      for (let i = item.start; i <= item.end; i++) {
        const line = data.lines[i];
        const paragraph = layers[line.objectId]?.[0]?.querySelector(".louvor-text")?.children[line.paragraph];
        if (!paragraph || measured.has(paragraph)) continue;
        measured.add(paragraph);
        for (const span of paragraph.querySelectorAll("span")) {
          if (!span.textContent.trim()) continue;
          for (const box of span.getClientRects()) {
            if ((box.bottom - rect.top) * scale <= top || (box.top - rect.top) * scale >= bottom) continue;
            const end = ((right ? box.right : box.left) - rect.left) * scale;
            offset = right ? Math.max(offset, end + 6 - near) : Math.min(offset, end - 6 - near);
          }
        }
      }
      offset = right ? Math.min(offset, Math.max(0, virtualWidth - far)) : Math.max(offset, Math.min(0, -far));
      moves.push({ brace, label, bx: bx + offset, lx: lx + offset, top: top + inset, height: bottom - top - 2 * inset,
        y: Math.max(0, Math.min(virtualHeight - h, (bottom + top - h) / 2)) });
    }
    for (const move of moves) {
      move.brace.style.left = move.bx + "px";
      move.label.style.left = move.lx + "px";
      move.brace.style.top = move.top + "px";
      move.brace.style.height = move.height + "px";
      move.label.style.top = move.y + "px";
    }
  }

  window.LevitaRepetitions = { describe, align, countOf, withVoices };
})();
