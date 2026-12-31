// Node 22 e Chrome. O teste dirige a interface e a segunda janela em uma cópia temporária.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "levita-vigilia-"));
const run = (...args) => spawn(process.execPath, args, {
  cwd, env: { ...process.env, LEVITA_TMP: root }, stdio: ["ignore", "pipe", "inherit"]
});

async function fixture() {
  for (const folder of ["locales/pt-BR.json", "templates/eventos_especiais", "templates/novo_tema", "biblia/ACF"]) {
    await cp(join(cwd, folder), join(root, folder), { recursive: true });
  }
  const base = "louvores/coletanea_2027";
  const manifest = JSON.parse(await readFile(join(cwd, base, "collection.json"), "utf8"));
  manifest.songs = manifest.songs.filter(s => s.code === "81" || s.code === "287" || !s.code);
  await mkdir(join(root, base, "songs"), { recursive: true });
  await writeFile(join(root, base, "collection.json"), JSON.stringify(manifest));
  for (const entry of manifest.songs) {
    const raw = await readFile(join(cwd, base, entry.file), "utf8");
    await writeFile(join(root, base, entry.file), raw);
    for (const [asset] of raw.matchAll(/louvores\/_media\/[a-zA-Z0-9._-]+/g)) {
      await cp(join(cwd, asset), join(root, asset));
    }
  }
  await mkdir(join(root, "personalizado"), { recursive: true });
  await writeFile(join(root, "personalizado/aviso.json"), JSON.stringify({
    id: "aviso", title: "Aviso Vigília", slideSize: { unit: "emu", cx: 9144000, cy: 6858000 },
    slides: [{
      id: "s1", plainText: "CULTOS DE VIGILIA",
      objects: [{
        id: "t1", type: "text", bounds: { x: 457200, y: 1714500, cx: 8229600, cy: 2000000 },
        text: { text: "CULTOS DE VIGILIA", paragraphs: [{ text: "CULTOS DE VIGILIA", runs: [{ text: "CULTOS DE VIGILIA", style: { sizePt: 40, color: { type: "solid", color: "#FFFFFF" } } }] }] }
      }]
    }]
  }));
}

async function verify() {
  let out;
  const q = selector => document.querySelector(selector);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const until = async (fn, message) => {
    for (let i = 0; i < 260; i++) {
      if (await fn()) return;
      await wait(80);
    }
    const payload = window.LevitaMotor?.apiInstance?._lastProjectionPayload;
    throw Error(message + " | " + JSON.stringify({
      theme: window.LevitaApp?.getThemeMeta()?.id, sent: payload?.themeMeta?.id, mode: payload?.mode,
      ref: payload?.reference, index: payload?.slideIndex, frozen: window.LevitaApp?.getProjectionFrozen(),
      background: out?.document?.querySelector("img")?.getAttribute("src")?.slice(-60),
      visibility: out?.document?.visibilityState
    }));
  };
  const press = (key, target = document) => target.dispatchEvent(new KeyboardEvent("keydown", {
    key, code: key, bubbles: true, cancelable: true
  }));
  const page = async id => {
    await LevitaApp.openPage(id);
    const ready = id === "biblia" ? "#bible-passages:enabled" : id === "personalizado" ? "#custom-grid" : "#louvor-search";
    await until(() => q(ready), id + " não abriu");
  };
  await until(() => window.pywebview?.api && window.LevitaApp && q("#louvor-search"), "Abertura da aplicação");
  const api = pywebview.api;
  const id = "coletanea_2027";
  const entries = await api.list_louvor_songs(id);
  const entry = entries.find(s => s.code === "81");
  const load = () => api.load_louvor_song(id, entry.file);
  const legacy = entries.find(s => s.code === "287");
  const merged = await api.load_louvor_song(id, legacy.file);
  check(legacy.slideCount === 4 && merged.slides.length === 4, "Final do 287 separado");
  const song = await load();
  const data = LevitaProjectionRenderer.helpers.getLevitaSlideData(song.slides[1]);
  const body = data.lines[4].text;
  const left = data.lines[0].text;
  const savedRange = async () => LevitaProjectionRenderer.helpers.getLevitaSlideData((await load()).slides[1]).repeats[0];
  const open = window.open;
  window.open = function (...args) {
    const popup = open.apply(window, args);
    if (popup) out = popup;
    return popup;
  };
  const text = () => out?.document?.body?.innerText || "";
  const live = () => LevitaMotor.apiInstance._lastProjectionPayload;
  const active = selector => q(selector)?.classList.contains("projection-running") && q(selector).getAttribute("aria-pressed") === "true";
  const running = () => active("#btn-project");
  const preview = () => q("#slide-preview iframe")?.contentDocument?.body || q("#slide-preview");
  const step = key => { document.activeElement?.blur(); press(key, document.body); };
  await LevitaApp.setLouvorRenderMode("slide");
  await wait(500);
  const input = q("#louvor-search");
  input.value = "81";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const result = '[data-action=add-queue][data-key*="coletanea_2027"][data-key*="0081"]';
  await until(() => q(result), "Louvor 81 ausente na busca");
  q(result).click();
  await until(() => preview()?.querySelector(".louvor-text span"), "Letra não abriu");
  input.blur();
  step("ArrowRight");
  await until(() => preview()?.innerText.includes(body), "Segundo slide ausente");
  q("#btn-project").click();
  await until(() => running() && text().includes(body), "Saída não recebeu o 81 ao abrir");
  check(out.document.querySelector('[data-object-role="marker"]'), "BIS sumiu no telão");
  const songText = text();
  await page("biblia");
  check(!q("#projection-source").hidden && !q("#projection-stop").hidden, "Estado da saída ausente na escolha de livros");
  check(q("#projection-source").innerText.includes("Louvores"), "Origem incorreta");
  const search = q("#bible-search");
  search.value = "João 3:16-18";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  press("Enter", search);
  await until(() => q("#view-books .target-title")?.textContent.includes("3:16"), "Busca por intervalo");
  await until(() => active('#view-books [data-action="toggle-bible-project"]'), "Botão da Bíblia sem estado da projeção");
  q("#bible-passages").click();
  check(q("#passage-to").value === "17" && q("#passage-from").value === "15", "Extremos do trecho");
  q("#series-new").click();
  q("#series-name").value = "Seminário";
  q("#series-name-form").requestSubmit();
  q("#passage-add").click();
  const book = q("#passage-book");
  book.selectedIndex = [...book.options].findIndex(o => o.text === "Salmos");
  book.dispatchEvent(new Event("change"));
  const partial = q("#passage-text");
  const clip = partial.value.slice(0, 22).trim();
  partial.setSelectionRange(0, 22);
  partial.dispatchEvent(new Event("select"));
  q("#passage-add").click();
  check(clip && q("#series-items").children.length === 2, "Falha ao adicionar trecho");
  q("#passages-close").click();
  await page("louvores");
  await until(running, "Louvores não recebeu o estado da projeção");
  check(text() === songText, "Navegação alterou a saída de Louvores");
  await page("biblia");
  q("#bible-passages").click();
  check(q("#series-select").selectedOptions[0].text === "Seminário" &&
    q("#series-items").children.length === 2, "Série não persistiu");
  q("#series-play").click();
  await wait(300);
  check(text() === songText && live().mode === "slide", "Preparar série alterou o telão");
  LevitaApp.setProjectionFrozen(true);
  check(q("#projection-transfer").disabled, "Transferência liberada com tela congelada");
  LevitaApp.setProjectionFrozen(false);
  check(!q("#projection-transfer").disabled && !q("#projection-transfer").hidden,
    "Transferência indisponível após descongelar");
  q("#projection-transfer").click();
  await until(() => live()?.mode === "bible" && text().includes("3:16"), "Transferência para Bíblia");
  check(live().reference.includes("16–17"), "Primeira página do trecho");
  step("ArrowRight");
  await until(() => live().reference.includes("3:18"), "Versículo 18 ausente");
  step("ArrowRight");
  await until(() => live().reference.includes("Salmos") && text().toUpperCase().includes(clip.toUpperCase()), "Recorte não apareceu");
  await page("personalizado");
  await until(() => !q("#projection-source").hidden && q("#projection-source").innerText.includes("Bíblia"), "Personalizado sem estado da projeção");
  await until(() => q('#custom-grid [data-action="open-custom"]'), "Apresentação personalizada ausente");
  q('#custom-grid [data-action="open-custom"]').click();
  await until(() => q('#view-custom [data-action="toggle-custom-project"]') && active('#view-custom [data-action="toggle-custom-project"]'), "Leitor personalizado sem estado ativo");
  q("#projection-transfer").click();
  await until(() => text().includes("CULTOS DE VIGILIA"), "Transferência para Personalizado");
  await page("louvores");
  await until(running, "Louvores perdeu o estado do Personalizado");
  check(!text().includes(body) && text().includes("CULTOS DE VIGILIA"), "Retorno roubou a saída");
  q("#btn-project").click();
  await until(() => out.closed && !running(), "Não encerrou a partir do outro módulo");

  await api.open_louvor_editor(id, entry.file, 1);
  const frame = q("dialog[open] iframe");
  const ed = selector => frame.contentDocument.querySelector(selector);
  await until(() => ed(".editor-slide-thumb:nth-child(2)"), "Editor sem miniaturas");
  await until(() => ed("#editor-root")?.dataset.editorReady, "Editor em carregamento");
  ed("[data-editor-sidebar-tab=elements]").click();
  const openRepeat = () => ed("[data-action=add-repeat]").click();
  const select = () => {
    const field = ed("#repeat-text");
    field.setSelectionRange(0, field.value.split("\n").slice(0, 2).join("\n").length);
    field.dispatchEvent(new frame.contentWindow.Event("select"));
    ed("#repeat-apply").click();
  };
  openRepeat();
  check(ed("#repeat-summary").textContent.includes("5 a 6"), "BIS incorreto no editor");
  ed("#repeat-count").value = "3";
  ed("#repeat-count").dispatchEvent(new frame.contentWindow.Event("change"));
  check(ed("#repeat-summary").textContent.includes("3X"), "Contagem 3X não atualizou no editor");
  ed("#repeat-start").selectedIndex = 5;
  ed("#repeat-start").dispatchEvent(new frame.contentWindow.Event("change"));
  check(ed("#repeat-end").selectedIndex === 5, "Clamping de início/fim falhou no editor");
  ed("#repeat-remove").click();
  ed("#editor-undo-btn").click();
  openRepeat();
  check(ed("#repeat-summary").textContent.includes("5 a 6"), "Desfazer após remover não restaurou os versos");
  select();
  ed("#editor-undo-btn").click();
  openRepeat();
  check(ed("#repeat-summary").textContent.includes("5 a 6"), "Desfazer não restaurou os versos");
  select();
  ed("[data-action=export-json]").click();
  await until(async () => (await savedRange()).start === 0, "BIS não foi salvo");
  check((await savedRange()).end === 1, "O BIS salvo ultrapassou a seleção");
  frame.contentWindow.close();
  await wait(500);

  await LevitaApp.setLouvorRenderMode("levita");
  await LevitaApp.applyProjectionTheme("eventos_especiais");
  await wait(450);
  if (!preview()?.innerText.includes(left)) step("ArrowRight");
  q("#btn-project").click();
  await until(() => running() && live()?.mode === "levita" && text().includes(left) &&
    out.document.querySelector('img[src*="eventos_especiais"]'), "Slide editado não reabriu");
  const background = doc => Array.from(doc.querySelectorAll("img"), img => img.src).join("|");
  const old = background(out.document);
  await LevitaApp.applyProjectionTheme("novo_tema");
  await until(() => live()?.themeMeta?.id === "novo_tema" && background(out.document) &&
    background(out.document) !== old && text().includes(left), "Tema ignorado no telão");
  await until(() => background(preview()) === background(out.document),
    "Prévia de outro tema");
  out.close();
  await until(() => !running(), "Fechamento externo não detectado");
  return "VIGILIA_OK";
}

let server;
try {
  await fixture();
  server = run("tools/dev-server.mjs", "--root", root, "--port", "0");
  const [line] = await once(server.stdout, "data");
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+\/ui\/index.html/)[0];
  const chrome = run("tools/cdp-shot.mjs", url, "", "--wait", "1800",
    "--init", 'localStorage.setItem("levita_onboarded", "2")', "--eval", "(" + verify + ")()");
  let log = "";
  chrome.stdout.on("data", chunk => { log += chunk; });
  const [code] = await once(chrome, "exit");
  assert.equal(code, 0, log);
  assert.match(log, /\[eval\] "VIGILIA_OK"/, log);
  assert.doesNotMatch(log, /\[exceção\]|janela principal não respondeu/, log);
  console.log("OK — janela de projeção, alternância, congelamento, série, editor, BIS e temas.");
} finally {
  server?.kill();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
