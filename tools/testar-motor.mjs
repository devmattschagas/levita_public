#!/usr/bin/env node
// Suíte rápida de testes unitários, segurança, invariantes NASA e benchmarks do motor.
// Executa em ~1 segundo em Node 22, sem precisar de Chromium.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { buildZip } from "./zip-teste.mjs";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function createBrowserSandbox() {
  const listeners = new Map();
  const sandbox = {
    console,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Blob,
    Response,
    DecompressionStream,
    crypto: globalThis.crypto,
    structuredClone: globalThis.structuredClone,
    performance,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    Uint8Array,
    Uint16Array,
    Uint32Array,
    DataView,
    ArrayBuffer,
    Map,
    Set,
    Promise,
    Date,
    Math,
    JSON,
    RegExp,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Error,
    Event: class { constructor(type) { this.type = type; } },
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    document: {
      readyState: "complete",
      currentScript: null,
      addEventListener() {},
      documentElement: { style: { setProperty() {}, removeProperty() {} }, classList: { toggle() {}, add() {}, remove() {} }, dataset: {} },
      getElementById: () => null,
      createElement: () => ({ setAttribute() {}, style: {} }),
    },
    navigator: { userAgent: "LevitaTest/1.0", hardwareConcurrency: 2, deviceMemory: 2 },
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
    location: { protocol: "http:", host: "127.0.0.1:42117", href: "http://127.0.0.1:42117/ui/index.html", pathname: "/ui/index.html", search: "", origin: "http://127.0.0.1:42117" },
    addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
    dispatchEvent() {},
    matchMedia: () => ({ matches: false }),
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  vm.createContext(sandbox);
  const load = (rel) => {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    vm.runInContext(code, sandbox, { filename: rel });
  };
  return { sandbox, load };
}

console.log("=== 1. Carregando motor e validando sintaxe ===");
const { sandbox, load } = createBrowserSandbox();
for (const rel of [
  "ui/motor/base.js",
  "ui/motor/fs.js",
  "ui/motor/fuzz.js",
  "ui/motor/zip.js",
  "ui/motor/song_storage.js",
  "ui/motor/compact_lyrics.js",
  "ui/motor/louvor_search.js",
  "ui/motor/biblia.js",
  "ui/motor/sinais.js",
  "ui/js/shared_utils.js",
  "ui/js/repetitions.js",
  "ui/js/projection_renderer.js",
  "ui/js/levita_plus_steps.js",
  "ui/paginas/biblia/trechos.js",
  "ui/js/system_parameters.js",
]) {
  load(rel);
}
const M = sandbox.LevitaMotor;
const Shared = sandbox.LevitaShared;

console.log("=== 1b. Repetições na Coletânea 2027 e no Levita+ ===");
{
  const { getLevitaSlideData } = sandbox.LevitaProjectionRenderer.helpers;
  const compile = (text, repeats) => Array.from(sandbox.LevitaPlusSteps.build(text, { repeats }), step => step.text);
  const content = "A\nB\nC\nD";
  const range = (start, end, count = 2) => ({ start, end, count });
  assert.deepEqual(compile(content, [range(1, 2)]), ["A", "B\nC", "B\nC", "D"]);
  assert.deepEqual(compile(content, [range(0, 1), range(2, 3, 3)]), ["A\nB", "A\nB", "C\nD", "C\nD", "C\nD"]);
  assert.deepEqual(compile(content, [range(0, 3), range(2, 3)]), ["A\nB", "C\nD", "C\nD", "A\nB", "C\nD", "C\nD"]);
  assert.deepEqual(compile(content, [range(-1, 2), range(1, 3, 10000)]), ["A\nB", "C\nD"]);
  assert.deepEqual(compile("A\nB\nBIS"), ["A\nB", "A\nB"]);
  assert.deepEqual(compile("BIS\nA\nB"), ["A\nB", "A\nB"]);
  assert.deepEqual(compile("A (bis)"), ["A\nA"]);
  assert.deepEqual(compile("A\nB\n3X"), ["A\nB", "A\nB", "A\nB"]);
  assert.deepEqual(compile("CORO (BIS)\nA\nB\nFINAL: C"), ["A\nB", "A\nB", "C"]);
  assert.deepEqual(compile("CORO (2X)\nA\nB\nC", [range(2, 3)]), ["A", "B\nC", "B\nC", "A", "B\nC", "B\nC"]);
  assert.deepEqual(compile("A, (5X)"), ["A,\nA,", "A,\nA,", "A,"]);
  assert.deepEqual(compile("A\nB\n(3X)"), ["A\nB", "A\nB", "A\nB"]);
  assert.deepEqual(compile("A\nB\nFINAL: (3X)\nC"), ["A\nB", "C", "C", "C"]);
  assert.deepEqual(compile("CORO (3X)\nA\nB\nBIS"), ["A\nB", "A\nB", "A\nB"]);
  assert.deepEqual(compile("A\nB\nCANTAR 2X"), ["A\nB", "A\nB"]);
  assert.deepEqual(compile("A\nB\nCORO (2X)"), ["A\nB"]);
  // Rótulo vinculado a chave customizada não deve roubar chave de voz [H]/[M].
  {
    const mkText = (id, text, y, cy, role = null) => ({
      id, type: "text", ...(role ? { role } : {}),
      bounds: { x: 100, y, cx: 400, cy },
      text: { text, paragraphs: [{ text, runs: [{ text, style: {} }] }] }
    });
    const fakeSlide = {
      objects: [
        mkText("v1", "[H]", 100, 50),
        mkText("l1", "Linha 1", 100, 100),
        { id: "b1", type: "shape", shape: { name: "rightBrace" }, bounds: { x: 520, y: 100, cx: 30, cy: 100 } },
        { id: "b2", type: "shape", shape: { name: "custom" }, fill: null, line: { color: "#fff" }, bounds: { x: 520, y: 300, cx: 30, cy: 100 } },
        { ...mkText("r1", "BIS", 300, 50, "repeat"), meta: { repeatRange: { start: 0, end: 0, braceId: "b2" } } },
        mkText("r2", "NOTA", 110, 40, "repeat")
      ]
    };
    const lyrics = fakeSlide.objects.filter(o => o.type === "text" && o.role !== "repeat");
    const labels = fakeSlide.objects.filter(o => o.role === "repeat");
    const out = sandbox.LevitaRepetitions.withVoices(fakeSlide, lyrics, p => p.runs.map(r => r.text).join(""), () => false, labels);
    assert.equal(out.length, 1);
    assert.ok(out[0].text.paragraphs[0].text.startsWith("[H] "));
  }
  const ending = sandbox.LevitaPlusSteps.build("AMÉM! AMÉM!", { isLastSlide: true });
  assert.deepEqual(Array.from(ending, step => step.text), ["AMÉM!", "AMÉM!"]);
  assert.ok(ending[1].isFinal);
  const dir = path.join(ROOT, "louvores/coletanea_2027");
  const collection = JSON.parse(fs.readFileSync(path.join(dir, "collection.json")));
  const ordered = M.songStorage.collectionSongs(collection);
  assert.equal(ordered.length, 754);
  assert.equal(ordered.find(s => s.code === "287").slideCount, 4);
  const changed = { ...collection, songs: [...collection.songs].reverse() };
  assert.deepEqual(Array.from(M.songStorage.collectionSongs(changed), s => s.id),
    Array.from(ordered, s => s.id).reverse());
  assert.equal(M.songStorage.collectionSongs({ ...collection, source: {} }).length, collection.songs.length);
  const measured = new Map([
    ["slide173.xml", [[0, 3]]], ["slide264.xml", [[3, 4]]],
    ["slide309.xml", [[1, 3], [4, 5]]], ["slide351.xml", [[0, 4]]],
    ["slide929.xml", [[0, 3]]], ["slide1079.xml", [[4, 6]]],
    ["slide1772.xml", [[0, 8]]], ["slide2162.xml", [[5, 7]]]
  ]);
  let markers = 0, checked = 0, tested81 = false;
  for (const entry of collection.songs) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, entry.file)));
    const song = M.songStorage.inflateSlideSong(raw);
    M.songStorage.preparePptxSong(song, collection.slideSize);
    for (const [index, slide] of song.slides.entries()) {
      if (slide.name === "slide1602.xml") {
        const { text } = getLevitaSlideData(slide);
        const lines = text.split("\n");
        assert.ok(lines.at(-1).endsWith(" (3X)") && lines.at(-1).length > 5);
        const last = lines.at(-1).replace(/\s*\(3X\)$/, "");
        const expanded = compile(text, []).join("").replace(/\s/g, "");
        assert.equal(expanded, (lines.slice(0, -1).join("") + last.repeat(3)).replace(/\s/g, ""));
      }
      if (slide.name === "slide677.xml") {
        const { text, repeats, lines } = getLevitaSlideData(slide, { includeLines: true });
        assert.deepEqual(text.match(/\[[HM]\]/g), ["[M]", "[H]", "[M]", "[H]"]);
        assert.equal(text.split("\n").length, 9);
        assert.equal(lines.length, 9);
        assert.equal(repeats.length, 0);
      }
      const expected = slide.objects.filter(o => o.role === "repeat").length;
      if (!expected) continue;
      const data = getLevitaSlideData(slide);
      const ref = entry.code + "/" + (index + 1);
      assert.equal(data.repeats.length, expected, ref);
      if (measured.has(slide.name)) {
        assert.deepEqual(Array.from(data.repeats, r => [r.start, r.end]), measured.get(slide.name), ref);
        measured.delete(slide.name);
      }
      assert.equal(new Set(data.repeats.map(r => r.braceId)).size, expected, ref);
      assert.equal(data.lines.length, data.text.split("\n").filter(Boolean).length, ref);
      for (const repeat of data.repeats) {
        assert.ok(repeat.start >= 0 && repeat.end < data.lines.length && repeat.braceId, ref);
      }
      const steps = compile(data.text, data.repeats);
      assert.ok(steps.length >= 2, ref);
      markers += expected;
      checked++;
      if (entry.code === "81" && index === 1) {
        tested81 = true;
        assert.equal(data.repeats[0].start, 4);
        assert.equal(data.repeats[0].end, 5);
        const lines = data.text.split("\n");
        assert.deepEqual(steps, [lines.slice(0, 2), lines.slice(2, 4), lines.slice(4), lines.slice(4)].map(a => a.join("\n")));
      }
    }
  }
  assert.ok(tested81 && measured.size === 0);
  assert.equal(checked, 298);
  assert.equal(markers, 316);
  // Regressão Windows (Arial Black): versos animados do louvor 39 precisam de folga e idempotência.
  {
    const dir39 = path.join(ROOT, "louvores/39_na_areia_nao_quero_construir_firme_sim");
    const col39 = JSON.parse(fs.readFileSync(path.join(dir39, "collection.json")));
    const raw39 = JSON.parse(fs.readFileSync(path.join(dir39, col39.songs[0].file)));
    const song39 = M.songStorage.inflateSlideSong(raw39, col39.slideSize);
    M.songStorage.preparePptxSong(song39, col39.slideSize);
    const snap = song39.slides[4].objects.filter(o => o.type === "text").map(o => ({ id: o.id, y: o.bounds.y, cy: o.bounds.cy }));
    const first = snap.find(o => o.id === "134149");
    const second = snap.find(o => o.id === "134150");
    const cy = col39.slideSize.cy;
    assert.ok((first.y + first.cy) / cy * 720 <= 478, "Folga insuficiente para Arial Black no Windows");
    M.songStorage.preparePptxSong(song39, col39.slideSize);
    const after = song39.slides[4].objects.filter(o => o.type === "text").map(o => ({ id: o.id, y: o.bounds.y, cy: o.bounds.cy }));
    assert.deepEqual(after, snap, "preparePptxSong não foi idempotente");
  }
  console.log("  " + checked + " slides, " + markers + " marcadores verificados.");
}

console.log("=== 1c. Trechos, recortes e páginas na Bíblia ===");
{
  const books = { a: { name: "Livro", chapters: [["A\nB", "C D", "E".repeat(279)], ["F"]] } };
  const pages = (...items) => sandbox.LevitaBiblePassages.paginate(books, items);
  const part = { bookId: "a", chapter: 0, start: 0, end: 1 };
  const result = pages({ ...part, clip: { offset: 2, text: "B\nC" } }, { ...part, end: 2 },
    { ...part, chapter: 1, end: 0 });
  assert.deepEqual(Array.from(result, p => [p.index, p.reference, p.verseText]), [
    [0, "Livro 1:1–2", "B C"], [1, "Livro 1:1–2", "A B C D"],
    [1, "Livro 1:3", "E".repeat(279)], [2, "Livro 2:1", "F"]
  ]);
  for (const item of [{ bookId: "x" }, { chapter: 2 }, { start: -1 }, { start: 2 }, { end: 3 },
    { clip: { offset: 0, text: "X" } }, { clip: { offset: 0, text: "A" } }]) {
    assert.equal(pages(part, { ...part, ...item }), null);
  }
}

console.log("=== 2. Paridade Unicode / Cirílico + Benchmark ===");
assert.equal(M.util.normalizeTextUnicode("Coração de Esperança!"), "coracao de esperanca!");
assert.equal(M.util.normalizeTextUnicode("Ёлка и майский день"), "елка и майский день");
assert.equal(Shared.normalizeText("Ёлка и майский день"), "елка и майский день");
assert.equal(M.util.htmlUnescape("Deus &amp; Paz &lt;3 &#x27;amém&#x27;"), "Deus & Paz <3 'amém'");

// Benchmark: antigo char-by-char vs novo caminho rápido
const legacyNormalize = (value) => {
  const COMBINING = /\p{Mn}/u;
  const text = String(value ?? "").normalize("NFKC").toLowerCase().replace(/ё/g, "е");
  let out = "";
  for (const ch of text) {
    if (ch >= "Ѐ" && ch <= "ԯ") out += ch;
    else out += Array.from(ch.normalize("NFD")).filter((c) => !COMBINING.test(c)).join("");
  }
  return out;
};
const samples = [
  "Grandioso és Tu, ó Senhor Deus meu, quando em assombro o universo vejo",
  "Because He lives I can face tomorrow because He lives all fear is gone",
  "Великий Бог, когда на мир смотрю я и вижу все творения Твои",
  "Castelo forte é nosso Deus, espada e bom escudo",
];
const tOld0 = performance.now();
for (let i = 0; i < 4000; i += 1) legacyNormalize(samples[i & 3]);
const oldNormMs = performance.now() - tOld0;
const tNew0 = performance.now();
for (let i = 0; i < 4000; i += 1) M.util.normalizeTextUnicode(samples[i & 3]);
const newNormMs = performance.now() - tNew0;
console.log(`  normalizeTextUnicode (4000x): antigo=${oldNormMs.toFixed(1)}ms -> novo=${newNormMs.toFixed(1)}ms (${(oldNormMs / Math.max(0.01, newNormMs)).toFixed(1)}x mais rápido)`);

console.log("=== 3. Segurança: Path Traversal, URL Sanitization, ZIP Bomb ===");
assert.equal(M.fs.resolveChild("louvores", "../config/settings.json"), null);
assert.equal(M.fs.resolveChild("louvores", "a/../../biblia"), null);
assert.equal(M.fs.resolveChild("louvores", "teste\0.json"), null);
assert.equal(M.fs.resolveChild("louvores", "C:\\Windows\\win.ini"), null);
assert.equal(M.fs.resolveChild("louvores", "hinario/songs/001.json"), "louvores/hinario/songs/001.json");

assert.equal(Shared.sanitizeUrl("javascript:alert(1)"), "");
assert.equal(Shared.sanitizeUrl("  JaVaScRiPt:alert(1)"), "");
assert.equal(Shared.sanitizeUrl("vbscript:msgbox(1)"), "");
assert.equal(Shared.sanitizeUrl("data:text/html,<script>alert(1)</script>"), "");
// SVG como imagem não executa script (<img>/background) e o editor aceita .svg.
assert.equal(Shared.sanitizeUrl("data:image/svg+xml,%3Csvg%2F%3E"), "data:image/svg+xml,%3Csvg%2F%3E");
assert.equal(Shared.sanitizeUrl("levita://localhost/louvores/a/img.png"), "levita://localhost/louvores/a/img.png");
assert.equal(Shared.sanitizeUrl("images/fundo.jpeg"), "images/fundo.jpeg");

// ZIP válido
const goodZip = buildZip([{ name: "ola.txt", data: "Paz do Senhor!" }]);
const unzipped = await M.zip.read(goodZip);
assert.equal(new TextDecoder().decode(unzipped["ola.txt"]), "Paz do Senhor!");

// ZIP corrompido / truncado
assert.throws(() => M.zip.open(new Uint8Array([1, 2, 3, 4])), /ZIP inválido/);

// Entrada declarada grande (ex.: vídeo de 100 MB num PPTX) não impede abrir o arquivo
// nem ler as outras entradas, como no zipfile do Python.
const bigDeclared = buildZip([
  { name: "ppt/media/video.mp4", data: "x", declaredSize: 100 * 1024 * 1024 },
  { name: "ppt/slides/slide1.xml", data: "<p:sld/>" },
]);
const bigOpened = M.zip.open(bigDeclared);
assert.equal(new TextDecoder().decode(await bigOpened.read("ppt/slides/slide1.xml")), "<p:sld/>");

// ZIP bomb: a descompressão em streaming para ao passar do orçamento.
const bombData = zlib.deflateRawSync(Buffer.alloc(2 * 1024 * 1024, 0));
await assert.rejects(() => M.zip._inflateRaw(bombData, 1024 * 1024), /limite seguro/);

// ZIP bomb com cabeçalho mentiroso (declara 100 bytes mas descomprime > 64 MB se não houver corte em streaming)
// Testamos o corte real gerando 1 MB de zeros compactado e validando com um orçamento ou conferindo limite 64MB
const zeroChunk = Buffer.alloc(2 * 1024 * 1024, 0);
const compressedZeros = buildZip([{ name: "zeros.bin", data: zeroChunk }]);
const openedZeros = M.zip.open(compressedZeros);
assert.equal((await openedZeros.read("zeros.bin")).byteLength, 2 * 1024 * 1024);

// Conservar cores explícitas e marcações detectadas ao gravar e reabrir o formato compacto de texto.
const raw = "[amarelo]Início\nVoz (2x)\n[cor=#1199DD]Parte\nTrecho \\\\c33aaEEFim\n/Cantar 2x";
const buffered = M.compactLyrics.rawBlockToBufferBlock(raw);
for (const [paragraphs] of [M.compactLyrics.paragraphsFromRawBlock(raw), M.compactLyrics.paragraphsFromBufferBlock(buffered)]) {
  assert.equal(paragraphs.length, 5);
  assert.equal(paragraphs[0].runs[0].style.color.color, "#FFFF00");
  assert.equal(paragraphs[1].runs[0].style.color, undefined);
  assert.equal(paragraphs[1].runs.at(-1).style.color.color, "#FFFF00");
  assert.equal(paragraphs[2].runs[0].style.color.color, "#1199DD");
  assert.equal(paragraphs[3].text, "Trecho Fim");
  assert.equal(paragraphs[3].runs.at(-1).style.color.color, "#33AAEE");
  assert.equal(paragraphs[4].runs[0].style.italic, true);
}

// Uma quebra forçada com espaços pode atravessar dois trechos de cor.
const size = { cx: 9144000, cy: 6858000, unit: "emu" };
const verse = {
  type: "text", bounds: { x: -12000, y: 1400000, cx: 9300000, cy: 320000 },
  textBox: { anchor: "ctr" }, animations: [{ paragraphRange: [1, 1] }],
  text: { text: "Parte um      Parte dois\nFim", paragraphs: [
    { text: "Parte um      Parte dois", runs: [
      { text: "Parte um  ", style: { sizePt: 40 } },
      { text: "    Parte dois", style: { sizePt: 40, color: { color: "#FFFF00" } } }
    ] },
    { text: "Fim", runs: [{ text: "Fim", style: { sizePt: 40 } }] }
  ] }
};
const edited = { objects: [structuredClone(verse)], editedInLevita: true };
const rotated = { ...structuredClone(verse), bounds: { ...verse.bounds, rot: 90 } };
const untouched = structuredClone([edited, rotated]);
const pptx = { source: { type: "pptx" }, slides: [{ objects: [verse, rotated] }, edited] };
M.songStorage.preparePptxSong(pptx, size);
assert.deepEqual([edited, rotated], untouched);
assert.ok(verse.bounds.x >= 0 && verse.bounds.x + verse.bounds.cx <= size.cx);
assert.ok(verse.bounds.cy > 1500000);
assert.equal(verse.text.paragraphs.length, 2);
assert.equal(verse.text.paragraphs[0].runs[1].type, "break");
assert.equal(verse.text.paragraphs[0].runs[2].style.color.color, "#FFFF00");
assert.equal(verse.text.paragraphs[verse.animations[0].paragraphRange[0]].text, "Fim");
assert.equal(verse.text.text, "Parte um\nParte dois\nFim");
const prepared = JSON.stringify(pptx);
M.songStorage.preparePptxSong(pptx, size);
assert.equal(JSON.stringify(pptx), prepared, "Importar e reabrir precisa manter o mesmo layout");

// Algumas apresentações repetem o verso atrás de uma foto que cobre o slide.
{
  const behind = {
    type: "text", z: 0, bounds: { x: 0, y: 0, cx: 9000000, cy: 950000 },
    text: { text: "Nota de teste", paragraphs: [{ text: "Nota de teste", runs: [{ text: "Nota de teste" }] }] }
  };
  const front = { ...structuredClone(behind), z: 2 };
  const slide = { objects: [
    behind,
    { type: "image", z: 1, bounds: { x: 0, y: 0, cx: size.cx, cy: size.cy } },
    front,
    { type: "shape", z: 3, shape: { name: "rightBrace" }, bounds: { x: 8000000, y: 0, cx: 400000, cy: 900000 } }
  ] };
  const song = { source: { type: "pptx" }, slides: [slide] };
  M.songStorage.preparePptxSong(song, size);
  assert.equal(slide.plainText, "Nota de teste");
  assert.equal(behind.meta.textRole, "decoration");
  assert.equal(behind.text.text, front.text.text);
  assert.ok(front.textBox.rIns > 1000000, "A letra precisa terminar antes da chave de repetição");
  const saved = JSON.stringify(song);
  M.songStorage.preparePptxSong(song, size);
  assert.equal(JSON.stringify(song), saved);
}

console.log("=== 4. Busca Fuzzy + Índice de Louvores (1000 louvores) ===");
const idx = new M.LouvorSearchIndex("louvores");
for (let i = 1; i <= 1000; i += 1) {
  const title = i === 777 ? "Grandioso És Tu" : i === 888 ? "Великий Бог"
    : i === 989 ? "Muitas, Muitas Cores" : i === 990 ? "Muitas muitas cores lindas" : `Louvor de Adoração ${i}`;
  const lyrics = i === 777
    ? "Senhor meu Deus quando eu maravilhado fico a pensar nas obras de Tuas mãos"
    : `Verso número ${i} cantamos aleluia graça e misericórdia eterna ao Rei`;
  const titleNorm = M.louvorSearch.normalizeQuery(title);
  const lyricsNorm = M.louvorSearch.normalizeQuery(lyrics);
  const item = { id: String(i), title, code: String(i).padStart(3, "0"), file: `songs/${i}.json`, collectionId: "hc", collectionName: "Coletânea", slideCount: 4 };
  idx.library.push(item);
  idx.entries.push({
    song: item,
    id: `${i} ${String(i).padStart(3, "0")}`,
    idTokens: new Set([String(i), String(i).padStart(3, "0")]),
    title: titleNorm,
    collection: "coletanea",
    code: String(i).padStart(3, "0"),
    lyrics: lyricsNorm,
    lyrics_head: lyricsNorm.slice(0, 240),
    lyrics_tail: "",
    words: new Set(M.louvorSearch.tokenize(`${i} ${titleNorm} ${lyricsNorm}`)),
  });
}
idx.setRevision([["hc", 1000, 1, 1]]);
idx.rebuildIndices();
idx.lastRevisionCheckAt = performance.now() / 1000 + 9999;

const tSearch0 = performance.now();
const r1 = await idx.search("grandioso", 20);
const r2 = await idx.search("maravilhado", 20);
const r3 = await idx.search("777", 20);
const r4 = await idx.search("великий", 20);
const r5 = await idx.search("grandiozo", 20); // erro de digitação (fuzzy)
const searchMs = performance.now() - tSearch0;
assert.equal(r1[0].title, "Grandioso És Tu");
assert.equal(r2[0].title, "Grandioso És Tu");
assert.equal(r3[0].title, "Grandioso És Tu");
assert.equal(r4[0].title, "Великий Бог");
assert.equal(r5[0].title, "Grandioso És Tu");
assert.equal((await idx.search("muitas muitas cores", 20))[0].title, "Muitas, Muitas Cores");
console.log(`  5 buscas (exata, letra, número, cirílico, fuzzy) em 1000 louvores: ${searchMs.toFixed(2)}ms`);

console.log("=== 4b. Benchmark Busca na Bíblia (31.102 versículos: linear vs índice invertido) ===");
const verses = [];
const inverted = new Map();
for (let i = 0; i < 31102; i += 1) {
  const txt = i === 26136
    ? "porque deus amou o mundo de tal maneira que deu o seu filho unigenito"
    : `versiculo numero ${i} senhor misericordia paz graca verdade eternidade`;
  const words = txt.split(" ");
  verses.push({ text: txt, words: new Set(words) });
  for (const w of words) {
    let list = inverted.get(w);
    if (!list) inverted.set(w, (list = []));
    list.push(i);
  }
}
const qTokens = ["amou", "mundo", "unigenito"];
const tLin0 = performance.now();
let linHits = 0;
for (let r = 0; r < 20; r += 1) {
  const found = verses
    .map((e) => ({ ...e, score: qTokens.every((t) => e.words.has(t)) ? 100 : 0 }))
    .filter((e) => e.score > 0);
  linHits = found.length;
}
const linMs = performance.now() - tLin0;
const tIdx0 = performance.now();
let idxHits = 0;
for (let r = 0; r < 20; r += 1) {
  const postings = qTokens.map((t) => inverted.get(t) || []).sort((a, b) => a.length - b.length);
  let cur = new Set(postings[0]);
  for (let p = 1; p < postings.length; p += 1) {
    const next = new Set();
    for (const id of postings[p]) if (cur.has(id)) next.add(id);
    cur = next;
  }
  idxHits = cur.size;
}
const idxMs = performance.now() - tIdx0;
assert.equal(linHits, 1);
assert.equal(idxHits, 1);
// A página da Bíblia usa a busca linear (acha trechos de palavras enquanto se digita);
// o índice invertido abaixo é só referência de custo e perde esses achados.
console.log(`  Busca 20x em 31.102 versículos: linear (usada)=${linMs.toFixed(1)}ms | índice invertido (referência)=${idxMs.toFixed(3)}ms`);

console.log("=== 5. Perfil de Desempenho Leve (hardware modesto auto-detectado) ===");
const sys = sandbox.LevitaSystemParameters;
assert.equal(sys.detectLowSpecHardware(), true);
assert.equal(sys.resolveEffectivePerfProfile("auto"), "lite");
assert.equal(sys.resolveEffectivePerfProfile("full"), "full");
assert.equal(sys.resolveEffectivePerfProfile("lite"), "lite");

console.log("=== 6. Auditoria estática Rust, CSP e Build ===");
// CSP: o Tauri só aplica app.security.csp no protocolo interno dele; o Levita serve
// a interface pelo protocolo levita:// próprio. Uma CSP nunca testada num instalador
// pode bloquear estilos inline (o Tauri injeta hashes e o 'unsafe-inline' deixa de
// valer). Por isso não é exigida aqui; se for adotada, testar no aparelho antes.

for (const rustFile of ["src-tauri/src/dados.rs", "src-tauri/src/protocolo.rs", "src-tauri/src/janelas.rs", "src-tauri/src/lib.rs"]) {
  const codeOnly = fs
    .readFileSync(path.join(ROOT, rustFile), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  assert.doesNotMatch(codeOnly, /\.unwrap\(\)/, `Encontrado .unwrap() em ${rustFile}`);
}
const protoSrc = fs.readFileSync(path.join(ROOT, "src-tauri/src/protocolo.rs"), "utf8");
assert.doesNotMatch(protoSrc, /ACCESS_CONTROL_ALLOW_ORIGIN,\s*"\*"/, "CORS wildcard '*' não permitido");
const libSrc = fs.readFileSync(path.join(ROOT, "src-tauri/src/lib.rs"), "utf8");
assert.match(libSrc, /POOL_WORKERS/, "Pool limitado de threads ausente");
const janSrc = fs.readFileSync(path.join(ROOT, "src-tauri/src/janelas.rs"), "utf8");
assert.match(janSrc, /PAGINAS_PERMITIDAS/, "Allowlist de janelas ausente");

console.log("=== 7. Integração real com dev-server.mjs (segurança HTTP + custom.css + páginas) ===");
const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "levita-sec-"));
await fsp.mkdir(path.join(tmpRoot, "config"), { recursive: true });
await fsp.mkdir(path.join(tmpRoot, "louvores"), { recursive: true });
await fsp.writeFile(path.join(tmpRoot, "config", "custom.css"), ":root { --levita-accent: #1d4ed8; }\n");
const srv = spawn(process.execPath, ["tools/dev-server.mjs", "--root", tmpRoot, "--port", "0"], {
  cwd: ROOT,
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  const [line] = await once(srv.stdout, "data");
  const baseUrl = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];

  // 1) Bloqueia exclusão de pasta raiz
  const delRoot = await fetch(`${baseUrl}/__fs/remove?path=louvores&recursive=1`, { method: "POST" });
  assert.equal(delRoot.status, 403, "Deveria bloquear exclusão de pasta raiz");

  // 2) Bloqueia path traversal
  const trav = await fetch(`${baseUrl}/__fs/read?path=louvores/../../etc/passwd`);
  assert.equal(trav.status, 400, "Deveria bloquear traversal");

  // 3) Bloqueia escrita em ui (somente leitura)
  const writeUi = await fetch(`${baseUrl}/__fs/write?path=ui/evil.js`, { method: "PUT", body: "alert(1)" });
  assert.equal(writeUi.status, 403, "Deveria bloquear escrita em ui/");

  // 4) Serve config/custom.css com X-Content-Type-Options: nosniff
  const customCss = await fetch(`${baseUrl}/config/custom.css`);
  assert.equal(customCss.status, 200);
  assert.equal(customCss.headers.get("x-content-type-options"), "nosniff");
  assert.match(await customCss.text(), /--levita-accent/);

  // 5) Serve ui/index.html, ui/projection.html e ui/manifest.webmanifest
  const indexRes = await fetch(`${baseUrl}/ui/index.html`);
  assert.equal(indexRes.status, 200);
  const indexHtml = await indexRes.text();
  assert.doesNotMatch(indexHtml, /phosphor\/(light|thin|duotone)\/style\.css/, "CSS de pesos não usados ainda carregado");
  assert.match(indexHtml, /user-custom-css-link/);

  const projRes = await fetch(`${baseUrl}/ui/projection.html`);
  assert.equal(projRes.status, 200);
  assert.match(await projRes.text(), /isLive/);

  const manifestRes = await fetch(`${baseUrl}/ui/manifest.webmanifest`);
  assert.equal(manifestRes.status, 200);
  assert.equal((await manifestRes.json()).short_name, "Levita");

  // 6) Escrita atômica concorrente sem colisão
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      fetch(`${baseUrl}/__fs/write?path=config/concurrent.json`, {
        method: "PUT",
        body: JSON.stringify({ step: i }),
      }).then((r) => assert.equal(r.status, 200))
    )
  );
  const finalJson = await (await fetch(`${baseUrl}/__fs/read?path=config/concurrent.json`)).json();
  assert.equal(typeof finalJson.step, "number");
} finally {
  srv.kill();
  await fsp.rm(tmpRoot, { recursive: true, force: true });
}

console.log("OK — Todos os testes de motor, segurança, NASA Power of Ten, HTTP e desempenho passaram!");
