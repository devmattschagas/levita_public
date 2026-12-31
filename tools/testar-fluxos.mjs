// Node 22 e Chromium. Toda gravação ocorre em um diretório descartável.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { buildZip } from "./zip-teste.mjs";

function pptx(damage) {
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const ns = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${r}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;
  const rel = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`;
  const size = '<p:sldSz cx="12192000" cy="6858000"/>';
  const tree = (content, bg = "") => `<p:sld ${ns}><p:cSld>${bg}<p:spTree>${content}</p:spTree></p:cSld></p:sld>`;
  const box = (id, x, y, w, h, lines, shape = "rect") => {
    const p = lines.map(t => `<a:p><a:r><a:rPr sz="3200"/><a:t>${t}</a:t></a:r></a:p>`).join("");
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Objeto ${id}"/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>
      <a:prstGeom prst="${shape}"/></p:spPr><p:txBody><a:bodyPr/>${p}</p:txBody></p:sp>`;
  };
  const first = box(2, 1000000, 200000, 10000000, 520000, ["81 – Teste"]) +
    box(3, 1000000, 1800000, 7000000, 1100000, ["A", "B"]);
  const second = box(2, 1000000, 1800000, 7000000, 1950000, ["A", "B", "C", "D"]) +
    box(3, 8100000, 2780000, 240000, 970000, [], "rightBrace") +
    box(4, 8550000, 2990000, 1200000, 520000, ["BIS"]);
  const bg = damage === "background" ? '<p:bg><p:bgPr><a:blipFill><a:blip r:embed="missing"/></a:blipFill></p:bgPr></p:bg>' : "";
  const entries = [
    { name: "ppt/presentation.xml", data: `<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="a"/><p:sldId id="257" r:id="b"/></p:sldIdLst>${size}</p:presentation>` },
    { name: "ppt/_rels/presentation.xml.rels", data: `${rel}<Relationship Id="a" Type="${r}/slide" Target="slides/slide1.xml"/><Relationship Id="b" Type="${r}/slide" Target="slides/slide2.xml"/></Relationships>` },
    { name: "ppt/slides/slide1.xml", data: tree(first) }
  ];
  if (damage !== "missing") entries.push({
    name: "ppt/slides/slide2.xml",
    data: damage === "broken" ? "<p:sld" : tree(second, bg)
  });
  return buildZip(entries);
}

const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "levita-test-"));
const run = (...args) => spawn(process.execPath, args, {
  cwd, env: { ...process.env, LEVITA_TMP: root }, stdio: ["ignore", "pipe", "inherit"]
});

async function fixture() {
  await mkdir(join(root, "louvores"));
  await mkdir(join(root, "locales"));
  for (const name of ["ok", "missing", "broken", "background"]) {
    await writeFile(join(root, "louvores", name + ".pptx"), pptx(name));
  }
  await copyFile(join(cwd, "locales/pt-BR.json"), join(root, "locales/pt-BR.json"));
}

// Executado no contexto da página real pelo cdp-shot.
async function verify() {
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  async function waitFor(fn, msg) {
    for (let i = 0; i < 150; i++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(msg);
  }
  const m = window.LevitaMotor, api = window.pywebview.api;
  const base = "levita://localhost/louvores/teste/";
  const renderer = window.LevitaProjectionRenderer;
  const image = renderer.resolveAsset(base, "images/fundo.jpeg");
  check(image === base + "images/fundo.jpeg" &&
    renderer.resolveObjectImageSrc({ image }, base, base) === image, "Endereço da imagem duplicado");
  const pages = await api.list_pages();
  for (const id of ["louvores", "biblia", "personalizado", "configuracoes"]) {
    check(pages.some(p => p.id === id) && (await api.get_page_html(id)).trim(), "Página indisponível: " + id);
  }
  await m.carregarImportadores();
  async function importPptx(file) {
    const bytes = await m.fs.readBytes("louvores/" + file + ".pptx");
    return m.importadores.importCollection({ name: "teste.pptx", bytes }, "louvores", {
      mode: "arquivo", conflictPolicy: "replace"
    });
  }
  const imported = await importPptx("ok");
  check(imported.status === "ok", "PPTX válido rejeitado " + JSON.stringify(imported));
  const manifest = await m.fs.readJson("louvores/teste/collection.json");
  check(manifest.songs.length === 1 && manifest.songs[0].slideCount === 2, "PPTX perdeu slides");
  const pptxSong = await api.load_louvor_song("teste", manifest.songs[0].file);
  const range = renderer.helpers.getLevitaSlideData(pptxSong.slides[1]).repeats[0];
  check(range?.start === 2 && range.end === 3 && range.count === 2, "Intervalo do PPTX");
  for (const name of ["missing", "broken", "background"]) {
    const result = await importPptx(name);
    check(result.status === "error" && result.errors.some(error => error.includes("Slide 2")), "Perda silenciosa em " + name);
    const saved = await m.fs.readJson("louvores/teste/collection.json", { useCache: false });
    check(saved.source.hash === manifest.source.hash && await m.fs.isFile("louvores/teste/" + saved.songs[0].file),
      "Importação incompleta substituiu o original");
  }
  await m.fs.remove("louvores/teste", { recursive: true });
  // Garante que extensões não suportadas são recusadas com erro "unsupported".
  const rejected = await m.importadores.importCollection(
    { name: "arquivo.desconhecido", bytes: new Uint8Array([1, 2, 3, 4]) },
    "louvores",
    { conflictPolicy: "replace" }
  );
  check(rejected.status === "error" && rejected.message === "unsupported", "Extensão não suportada deveria ser recusada");
  // Testa restauração atômica de staging usando PPTX válido.
  const replacePptx = () => importPptx("ok");
  await replacePptx();
  const originalRename = m.fs.rename;
  let interrupted = false;
  try {
    m.fs.rename = async (from, to) => {
      if (from.includes(".staging_") && to.endsWith("/collection.json")) throw Error("interrupção simulada");
      return originalRename(from, to);
    };
    await replacePptx();
  } catch (error) {
    if (error.message !== "interrupção simulada") throw error;
    interrupted = true;
  } finally {
    m.fs.rename = originalRename;
  }
  const index = () => m.fs.readJson("louvores/teste/collection.json");
  const original = await index();
  check(interrupted && original.songs.length === 1, "Índice anterior não restaurado");
  for (const song of original.songs) check(await m.fs.isFile("louvores/teste/" + song.file), "Louvor perdido");
  await replacePptx();
  check((await index()).songs.length === 1, "Falha ao substituir");
  await m.fs.remove("louvores/teste", { recursive: true });
  // Regressão: importador de partituras (PDF com letras, SMuFL, retornos, MusicXML e ABC).
  {
    const imp = m.importadores._internos;
    const mk = (str, x, y, w, h, fontName, page = 1) => ({ str, x, y, w, h, fontName, page });
    const pdfItems = [
      mk("\uE050", 20, 700, 12, 20, "f_music", 1),
      mk("G", 40, 680, 8, 10, "f_p1", 1),
      mk("F", 90, 680, 7, 10, "f_p1", 1),
      mk("Dm", 140, 680, 16, 10, "f_p1", 1),
      mk("E", 200, 680, 7, 10, "f_p1", 1),
      mk("Arrependei-vos", 40, 640, 70, 11, "f_p1", 1),
      mk("Música", 120, 640, 35, 11, "f_p1", 1),
      mk("Em", 160, 640, 18, 11, "f_p1", 1),
      mk("baixo", 184, 640, 28, 11, "f_p1", 1),
      mk("coro", 218, 640, 24, 11, "f_p1", 1),
      mk("contrito", 248, 640, 38, 11, "f_p1", 1),
      mk("encontro_em", 292, 640, 60, 11, "f_p1", 1),
      mk("que", 40, 610, 18, 11, "f_p1", 1),
      mk("\uE550", 59, 610, 4, 10, "f_elision", 1),
      mk("eu", 64, 610, 12, 11, "f_p1", 1),
      mk("Por", 84, 610, 16, 11, "f_p1", 1),
      mk("que", 108, 610, 18, 11, "f_p1", 1),
      mk("porque", 134, 610, 32, 11, "f_p1", 1),
      mk("BIS", 40, 580, 20, 11, "f_p1", 1),
      mk("1.", 40, 550, 10, 11, "f_p1", 2),
      mk("Casa", 60, 550, 25, 11, "f_p2", 2),
      mk("primeira", 92, 550, 42, 11, "f_p2", 2),
      mk("2.", 40, 520, 10, 11, "f_p2", 2),
      mk("Segunda", 60, 520, 42, 11, "f_p2", 2),
      mk("parte", 110, 520, 28, 11, "f_p2", 2),
      mk("D.S. al Coda", 160, 520, 60, 11, "f_p2", 2),
    ];
    const styles = { f_p1: "serif", f_p2: "serif", f_elision: "sans-serif", f_music: "sans-serif" };
    const parsedPdf = imp.extractLyricsFromPdfItems(pdfItems, styles);
    const joinedPdf = parsedPdf.blocks.join("\n");
    check(joinedPdf.includes("Arrependei-vos") && joinedPdf.includes("Música"), "Partitura apagou palavra válida");
    check(joinedPdf.includes("Em baixo coro contrito"), "Partitura apagou 'Em', 'baixo', 'coro' ou 'contrito'");
    check(joinedPdf.includes("encontro em") && !joinedPdf.includes("encontro_em"), "Elisão _ não virou espaço");
    check(joinedPdf.includes("que eu") && !joinedPdf.includes("queeu"), "Elisão SMuFL não virou espaço");
    check(joinedPdf.includes("Por que"), "Healer fundiu 'Por que' em 'porque'");
    check(!/(?:^|\s)G\s+F\s+Dm\s+E(?:\s|$)/.test(joinedPdf), "Linha de acordes G F Dm E vazou");
    check(parsedPdf.blocks[0]?.endsWith("BIS"), "BIS não ficou no fim do slide anterior");
    check(joinedPdf.includes("Segunda parte"), "Subconjunto de fonte da página 2 perdido");
    check((parsedPdf.warnings || []).some(w => w.includes("casas 1./2.") && w.includes("D.S.")), "Faltou aviso de retorno/casas 1./2.");
    // Estrofes 1./2. em PDF simples de letra NÃO devem disparar aviso de casas de partitura.
    const plainItems = [
      mk("1.", 40, 640, 10, 11, "f_txt", 1),
      mk("Primeira estrofe", 60, 640, 80, 11, "f_txt", 1),
      mk("2.", 40, 600, 10, 11, "f_txt", 1),
      mk("Segunda estrofe", 60, 600, 80, 11, "f_txt", 1),
      mk("Coro", 40, 560, 28, 11, "f_txt", 1),
      mk("Aleluia", 40, 540, 42, 11, "f_txt", 1),
    ];
    const parsedPlain = imp.extractLyricsFromPdfItems(plainItems, { f_txt: "serif" });
    check(!(parsedPlain.warnings || []).some(w => w.includes("casas 1./2.")), "PDF simples disparou falso aviso de casas 1./2.");
    check(parsedPlain.blocks.join("\n").includes("Coro"), "PDF simples apagou marcador Coro");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <score-partwise>
        <work><work-title>Hino Teste</work-title></work>
        <part id="P0"><measure number="1"><direction><direction-type><metronome><per-minute>72</per-minute></metronome></direction-type></direction></measure></part>
        <part id="P1">
          <measure number="1">
            <barline location="left"><repeat direction="forward"/></barline>
            <note><voice>1</voice><lyric number="1"><syllabic>single</syllabic><text>Vem</text><elision>_</elision><text>já</text></lyric></note>
            <note><voice>2</voice><lyric number="1"><syllabic>single</syllabic><text>IGNORAR</text></lyric></note>
          </measure>
          <measure number="2">
            <barline location="left"><ending number="1" type="start"/></barline>
            <note><voice>1</voice><lyric number="1"><syllabic>single</syllabic><text>um.</text></lyric></note>
            <barline><ending number="1" type="stop"/><repeat direction="backward"/></barline>
          </measure>
          <measure number="3">
            <barline location="left"><ending number="2" type="start"/></barline>
            <note><voice>1</voice><lyric number="1"><syllabic>single</syllabic><text>dois.</text></lyric></note>
            <barline><ending number="2" type="stop"/></barline>
          </measure>
          <measure number="4">
            <barline location="left"><repeat direction="forward"/></barline>
            <note><voice>1</voice><lyric number="1"><syllabic>single</syllabic><text>Fim</text></lyric></note>
          </measure>
          <measure number="5">
            <barline location="left"><ending number="1" type="start"/></barline>
            <note><voice>1</voice><lyric number="1"><syllabic>single</syllabic><text>a.</text></lyric></note>
            <barline><ending number="1" type="stop"/><repeat direction="backward"/></barline>
          </measure>
          <measure number="6">
            <barline location="left"><ending number="2" type="start"/></barline>
            <note><voice>1</voice><lyric number="1"><syllabic>single</syllabic><text>b.</text></lyric></note>
            <direction><sound fine="yes"/></direction>
            <barline><ending number="2" type="stop"/></barline>
          </measure>
        </part>
      </score-partwise>`;
    const parsedXml = imp.extractMusicXmlData(xml, "fallback");
    const joinedXml = parsedXml.blocks.join(" ");
    check(parsedXml.bpm === 72, "BPM do metronome não lido");
    check(joinedXml.includes("Vem já um.") && joinedXml.includes("Vem já dois."), "Voltas 1./2. no MusicXML incorretas: " + joinedXml);
    check(joinedXml.includes("Fim a.") && joinedXml.includes("Fim b."), "2º bloco de repetição no MusicXML perdeu casas 1./2.: " + joinedXml);
    check(!joinedXml.includes("IGNORAR"), "Voz secundária misturada no MusicXML");
    check((parsedXml.warnings || []).some(w => w.includes("Fine")), "Faltou aviso Fine no MusicXML");

    const parsedAbc = imp.extractAbcData("T: Teste ABC\nN: Nota [1]\nK:C\n|: C D |1 E :|2 F % comentario\nW: bem-vindo % fim\n%%MIDI program 1\nW: outro verso\n", "fallback");
    check(parsedAbc.blocks.join(" ").includes("bem-vindo") && !parsedAbc.blocks.join(" ").includes("fim"), "ABC W: ou comentário % incorreto");
    check(parsedAbc.blocks.length === 1 && parsedAbc.blocks[0].includes("outro verso"), "Linha %%MIDI quebrou slide no ABC");
    check((parsedAbc.warnings || []).some(w => w.includes("ritornello") && w.includes("casas 1/2")), "Faltou aviso de retornos/|1/|2 no ABC");
  }
  await api.open_import_louvores();
  const modal = document.querySelector("dialog[open] iframe");
  await waitFor(() => modal.contentDocument.readyState === "complete" &&
    modal.contentDocument.querySelector("#import-select-files"), "Importador não iniciou");
  const win = modal.contentWindow;
  const doc = modal.contentDocument;
  const transfer = new win.DataTransfer();
  transfer.items.add(new win.File([await m.fs.readBytes("louvores/ok.pptx")], "teste.pptx"));
  // Substituir somente a escolha do arquivo feita pelo sistema operacional.
  doc.addEventListener("click", e => {
    if (e.target.type !== "file") return;
    e.preventDefault();
    e.target.files = transfer.files;
    e.target.dispatchEvent(new win.Event("change"));
  }, true);
  doc.querySelector("#import-select-files").click();
  await waitFor(() => doc.querySelector("#import-file-list .import-file-pill"), "Arquivo não selecionado");
  doc.querySelector("#import-start").click();
  await waitFor(() => !doc.querySelector("#import-modal").classList.contains("hidden"), "Importação não concluiu");
  check((await index()).songs.length === 1, "Arquivo ausente");
  const loaded = await api.load_louvor_song("teste", (await index()).songs[0].file);
  check(loaded.slides.length === 2, "PPTX importado pela UI perdeu slides");
  check(JSON.stringify(loaded.slides).includes("BIS"), "PPTX importado pela UI perdeu marcação BIS");
  doc.querySelector("#import-modal-close").click();
  await waitFor(() => !modal.isConnected, "Importador não fechou");
  await waitFor(() => !document.querySelector("#slide-preview [data-action=open-import-louvores]"), "Biblioteca não atualizada");
  const input = document.querySelector("#louvor-search");
  input.value = "teste";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const result = () => document.querySelector("[data-action=add-queue]");
  await waitFor(result, "Busca não encontrou o louvor");
  result().click();
  const count = () => document.querySelector("#louvor-count").textContent;
  await waitFor(() => count().startsWith("01"), "Fila vazia");
  const stage = document.querySelector("#louvor-preview-frame");
  // Eventos sintéticos não têm ponteiro físico para capturar.
  stage.setPointerCapture = () => {};
  for (const [type, y] of [["pointerdown", 420], ["pointerup", 260]]) {
    stage.dispatchEvent(new PointerEvent(type, {
      isPrimary: true, pointerType: "touch", clientX: 300, clientY: y, bubbles: true
    }));
  }
  delete stage.setPointerCapture;
  check(count().startsWith("02"), "Gesto deve avançar uma única vez");
  for (const [method, role] of [["open_import_louvores", "import"], ["open_theme_editor", "theme-editor"],
    ["open_personalizado_editor", "personalizado-editor"], ["open_louvor_editor", "editor"]]) {
    await api[method]();
    const frame = document.querySelector("dialog[open] iframe[data-levita-dialog]");
    await waitFor(() => frame?.contentWindow.pywebview?.api, "Diálogo ausente: " + role);
    const child = frame.contentWindow;
    check(child.LevitaMotor.janelas.role === role, "Identidade incorreta");
    check(await child.pywebview.api.get_locale() === await api.get_locale(), "Ponte sem resposta");
    child.close();
    check(!frame.isConnected && count().startsWith("02"), "Perda da posição ao fechar " + role);
  }
  return "FLUXOS_OK";
}

let server;
try {
  await fixture();
  server = run("tools/dev-server.mjs", "--root", root, "--port", "0");
  const [line] = await once(server.stdout, "data");
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/ui\/index.html/)[0];
  const browser = run("tools/cdp-shot.mjs", url, "", "--wait", "3000", "--size", "390x844",
    "--init", 'localStorage.setItem("levita_onboarded", "2")', "--eval", "(" + verify + ")()");
  let log = "";
  browser.stdout.on("data", chunk => { log += chunk; });
  const [code] = await once(browser, "exit");
  assert.equal(code, 0, log);
  assert.match(log, /\[eval\] "FLUXOS_OK"/, log);
  assert.doesNotMatch(log, /\[exceção\]|janela principal não respondeu/, log);
  console.log("OK — páginas, PPTX, recuperação, fila, toque e diálogos.");
} finally {
  server?.kill();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
