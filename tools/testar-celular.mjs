// Testes de regressão em Chromium com toque emulado pelo protocolo DevTools.
// O servidor escreve apenas na cópia temporária, inclusive ao salvar no editor.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "levita-mobile-"));
const run = (...args) => spawn(process.execPath, args, {
  cwd, env: { ...process.env, TMPDIR: root }, stdio: ["ignore", "pipe", "inherit"]
});
const collections = [
  "36_eu_quero_andar_sempre_com_jesus",
  "182_quero_viver_para_sempre_com_jesus",
  "39_na_areia_nao_quero_construir_firme_sim",
  "237_muitos_motivos_tenho"
];

async function fixture() {
  for (const path of ["locales/pt-BR.json", "templates/eventos_especiais", "acessibilidade/packs/bzs/pack.json", ...collections.map(id => "louvores/" + id)]) {
    await cp(join(cwd, path), join(root, path), { recursive: true });
  }
  // Copia apenas os arquivos compartilhados em louvores/_media/ referenciados pelas coleções do teste.
  const mediaRefs = new Set();
  for (const id of collections) {
    const songsDir = join(root, "louvores", id, "songs");
    const files = await readdir(songsDir).catch(() => []);
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const text = await readFile(join(songsDir, file), "utf8");
      for (const m of text.matchAll(/\/louvores\/_media\/([A-Za-z0-9._-]+)/g)) mediaRefs.add(m[1]);
    }
  }
  if (mediaRefs.size) {
    await mkdir(join(root, "louvores/_media"), { recursive: true });
    for (const ref of mediaRefs) {
      await cp(join(cwd, "louvores/_media", ref), join(root, "louvores/_media", ref));
    }
  }
  const folder = join(root, "louvores/marcas");
  await mkdir(join(folder, "songs"), { recursive: true });
  const song = { id: "1", title: "Teste, Cores", file: "songs/1.json", slideCount: 1 };
  await writeFile(join(folder, "collection.json"), JSON.stringify({
    id: "marcas", name: "Marcas", slideSize: { unit: "text", cx: 0, cy: 0 }, songs: [song]
  }));
  await writeFile(join(folder, song.file), JSON.stringify({
    ...song, format: "compact", forceLevita: true, source: { format: "compact" },
    compact: { rawSlides: { 1: "Coro\nTrecho (2x)\n[cor=#18D9EA]Destaque\n[preto]Escuro\n/Final" } }
  }));
}

// Executado no documento principal.
async function prepare(ids) {
  window.check = (ok, message) => { if (!ok) throw Error(message); };
  window.waitFor = async (fn, message) => {
    for (let i = 0; i < 160; i++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(message);
  };
  window.q = sel => document.querySelector(sel);
  window.frame = () => q("dialog[open] iframe");
  window.ed = sel => frame()?.contentDocument?.querySelector(sel);
  window.api = window.pywebview.api;
  window.order = () => Array.from(frame()?.contentDocument?.querySelectorAll(".editor-slide-thumb") || [], x => x.dataset.slideId);
  window.bounds = () => ed('.editor-element[data-element-id="5"]').getBoundingClientRect();
  window.header = () => {
    for (const sel of [".editor-header", ".editor-header__left", ".editor-header__right"]) {
      const el = ed(sel);
      check(el?.clientHeight && el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
        "Rolagem indevida em " + sel + " com largura " + innerWidth);
    }
  };
  window.add = async (text) => {
    const n = document.querySelectorAll(".queue-sort-row").length;
    const input = q("#louvor-search");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => q("[data-action=add-queue]"), "Busca sem resultado para " + text);
    q("[data-action=add-queue]").click();
    await waitFor(() => document.querySelectorAll(".queue-sort-row").length === n + 1, "Fila sem " + text);
  };
  const renderer = window.LevitaProjectionRenderer;
  const themeMeta = (await api.load_template("eventos_especiais")).theme;
  const stage = document.createElement("div");
  stage.style.cssText = "position:fixed;inset:0;width:960px;height:720px";
  document.body.append(stage);
  window.targets = [];
  async function render(index, slideIndex, mode, staticPreview = true) {
    const song = await api.load_louvor_song(...targets[index]);
    const slide = song.slides[slideIndex];
    renderer.renderProjection({
      mode, slideIndex, slide, song, slideSize: song.slideSize, themeMeta, totalSlides: song.slides.length,
      assetBase: mode === "slide" ? song.assetBase : themeMeta.assetBase, mediaAssetBase: song.assetBase
    }, { container: stage, staticPreview });
    await document.fonts.ready;
    return slide;
  }
  for (const id of ids) {
    const manifest = await window.LevitaMotor.fs.readJson("louvores/" + id + "/collection.json");
    targets.push([id, manifest.songs[0].file]);
  }
  const initialTitle = await render(0, 0, "slide");
  window.initialY = initialTitle.objects.find(o => String(o.id) === "5").bounds.y;
  const title = stage.querySelector('[data-object-role="title"]');
  const vp = stage.querySelector(".louvor-stage__viewport").getBoundingClientRect();
  check(title.textContent.includes("ANDAR SEMPRE"), "Espaços artificiais no título");
  for (const span of title.querySelectorAll("span")) {
    const rect = span.getBoundingClientRect();
    check(rect.left >= vp.left && rect.right <= vp.right, "Título fora da tela");
  }
  for (const mode of ["slide", "levita"]) {
    await render(2, 4, mode);
    const layers = [...stage.querySelectorAll('[data-object-type="text"]')];
    const extent = layer => {
      const spans = [...layer.querySelectorAll("span")].filter(s => s.textContent.trim());
      const rects = spans.map(s => s.getBoundingClientRect());
      return { top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom)) };
    };
    const [a, b] = layers.map(extent).sort((a, b) => a.top - b.top);
    check(a.bottom <= b.top + 2, "Versos animados sobrepostos em " + mode +
      " (" + a.bottom.toFixed(1) + " / " + b.top.toFixed(1) + ")");
  }
  const animated = await render(2, 2, "slide");
  const obj = animated.objects.find(o => o.type === "text" && o.animations?.length);
  const layer = stage.querySelector('[data-object-id="' + obj.id + '"]');
  check(layer.dataset.fitScale >= 0.8 && layer.querySelectorAll(".louvor-text__paragraph").length === obj.text.paragraphs.length,
    "Caixa animada reduzida ou parágrafos perdidos");
  for (const mode of ["slide", "levita"]) {
    await render(1, 0, mode);
    const spans = [...stage.querySelectorAll(".louvor-text span")];
    const chorus = spans.find(s => s.textContent.trim() === "CORO");
    const firstLine = spans.find(s => s.textContent.startsWith("QUERO VIVER"));
    check(firstLine.style.color === "rgb(255, 255, 0)", "Cor perdida em " + mode);
    check(chorus.getBoundingClientRect().bottom <= firstLine.getBoundingClientRect().top + 1, "CORO sobre a letra");
    check(!spans.some(s => / {5,}/.test(s.textContent)), "Espaços indevidos na letra");
  }
  const decorated = await render(3, 0, "levita", false);
  const reading = renderer.helpers.getLevitaSlideData(decorated).text;
  for (const text of [reading, decorated.plainText]) {
    check(!/louvor\s+louvor/i.test(text) && text.includes("MUITOS MOTIVOS"), "Enfeites dentro da letra");
  }
  const effects = [...stage.querySelectorAll('[data-object-role="decoration"]')];
  const main = stage.querySelector('[data-object-role="lyrics"]');
  check(effects.length === 11 && effects.every(el => +el.style.zIndex < +main.style.zIndex),
    "A animação deve continuar atrás da letra");
  await render(3, 0, "levita");
  check(!stage.querySelector('[data-object-role="decoration"]'), "Palavra parada sobre o título na miniatura");
  const compact = await api.load_louvor_song("marcas", "songs/1.json");
  const light = { previewColors: { bgMid: "#ffffff" }, contrastInk: { louvor: { text: "#101526" } } };
  for (const [mode, theme] of [["slide", null], ["levita", null], ["levita", light]]) {
    renderer.renderProjection({
      mode, slideIndex: 1, slide: compact.slides[0], song: compact, slideSize: compact.slideSize, themeMeta: theme
    }, { container: stage, staticPreview: true });
    const spans = [...stage.querySelectorAll(".louvor-text span")];
    const lookup = text => spans.find(s => s.textContent.trim() === text).style;
    check(lookup("Coro").color === "rgb(255, 255, 0)", "Coro perdeu a cor");
    check(lookup("Trecho").color !== lookup("Coro").color, "Cor do aviso vazou para o verso");
    check(lookup("Escuro").color === "rgb(0, 0, 0)", "Cor explícita sobrescrita");
    if (theme === light) {
      check(lookup("Trecho").color === "rgb(16, 21, 38)" && lookup("Coro").webkitTextStrokeWidth,
        "Contraste insuficiente no tema claro");
      for (const width of [450, 1280, 1920, 3840]) {
        stage.style.width = width + "px";
        stage.style.height = Math.round(width * 9 / 16) + "px";
        renderer.renderProjection({
          mode, slideIndex: 1, slide: compact.slides[0], song: compact, slideSize: compact.slideSize, themeMeta: theme
        }, { container: stage, staticPreview: true });
        const cueSpan = [...stage.querySelectorAll(".louvor-text span")].find(s => s.textContent.trim() === "Coro");
        const cueStyle = cueSpan.style;
        check(parseFloat(cueStyle.webkitTextStrokeWidth) <= 0.055 && cueStyle.webkitTextStrokeWidth.endsWith("em") &&
          cueStyle.textShadow && cueStyle.paintOrder.includes("stroke"), "Contorno do coro sem suavização em " + width);
      }
      stage.style.width = "960px";
      stage.style.height = "720px";
    }
  }
  stage.remove();
  await add("teste cores");
  await waitFor(() => q("#slide-preview iframe")?.contentDocument?.querySelector(".louvor-text span"), "Prévia vazia");
  for (const doc of [q("#slide-preview iframe").contentDocument, document]) {
    const selector = doc === document ? ".touch-lyrics span" : ".louvor-text span";
    const spans = [...doc.querySelectorAll(selector)];
    const color = text => spans.find(s => s.textContent.trim().toLowerCase() === text)?.style.color;
    for (const cue of ["coro", "(2x)", "final"]) check(color(cue) === "rgb(255, 255, 0)", "Sem amarelo em " + cue);
    check(color("destaque") === "rgb(24, 217, 234)", "Marca de cor perdida");
    check(color("escuro") === "rgb(0, 0, 0)", "Marca explícita perdida na leitura");
  }
}

const js = (js, espera = 150) => ({ js, espera });
const drag = (selector, dx, dy, cancelar = false) => ({ arrastar: [selector, dx, dy], cancelar, espera: 500 });
const editor = "dialog[open] iframe >>> ";
const steps = [
  { abrir: "/ui/index.html" }, { esperarPor: "#louvor-search" },
  js("await (" + prepare + ")(" + JSON.stringify(collections) + ")"),
  { tocar: "#louvor-touch-view" },
  js('check(!q("#louvor-preview-frame").classList.contains("touch-exact"), "Falha ao abrir a leitura"); await add("andar sempre"); await add("viver para sempre");'),
  { tocar: "aside .touch-action[aria-expanded]" },
  drag(".queue-sort-row:first-child .queue-sort-grip", 0, 145, true),
  js('check(q(".queue-sort-row").textContent.includes("Teste, Cores"), "Arraste cancelado mudou a fila")'),
  drag(".queue-sort-row:first-child .queue-sort-grip", 0, 145),
  js('check(q(".queue-sort-row:last-child").textContent.includes("Teste, Cores") && q("#louvor-title").textContent === "Teste, Cores" && q("aside.touch-expanded"), "Falha ao reordenar fila")'),
  js('await api.open_louvor_editor(...targets[0], 0); await waitFor(() => ed(".editor-slide-thumb:nth-child(3)") && ed(\'.editor-element[data-element-id="5"]\'), "Editor sem três slides"); header(); window.initial = order()'),
  { segurar: [editor + ".editor-slide-thumb:first-child .editor-slide-thumb__title"] },
  js('const ghost = ed(".sort-ghost")?.getBoundingClientRect(); check(ghost?.width && ghost.y >= 0 && ghost.bottom <= innerHeight, "Miniatura sumiu durante o arraste")'),
  { soltar: true },
  js('check(!ed(".sort-ghost") && order().join() === initial.join(), "Arraste curto mudou a ordem")'),
  drag(editor + ".editor-slide-thumb:first-child .editor-slide-thumb__title", 162, 0),
  js('check(order()[1] === initial[0], "Miniatura não mudou de posição"); window.before = bounds().top'),
  drag(editor + '.editor-element[data-element-id="5"]', 0, -32),
  js('check(bounds().top < before - 22, "Caixa não se moveu"); window.moved = bounds().top'),
  drag(editor + '.editor-element[data-element-id="5"]', 0, 32, true),
  js('check(Math.abs(bounds().top - moved) < 2, "Cancelamento não restaurou caixa"); window.oldHeight = bounds().height'),
  drag(editor + ".editor-element--selected .editor-handle--s", 0, -30),
  js('check(bounds().height < oldHeight - 20, "Redimensionamento falhou")'),
  { tocar: editor + "#editor-undo-btn" },
  js('check(Math.abs(bounds().height - oldHeight) < 2, "Desfazer não restaurou tamanho")'),
  { tocar: editor + '[data-action="export-json"]' },
  js('const song = await LevitaMotor.fs.readJson("louvores/" + targets[0].join("/")); const slide = song.compactSlides.slides["2"]; check(slide.name === "slide1.xml", "Ordem não foi salva"); check(Object.values(slide.textBoxes).find(o => String(o.id) === "5").bounds.y < initialY, "Posição não foi salva"); frame().contentWindow.close()'),
  js('await api.open_louvor_editor(...targets[1], 0); await waitFor(() => order().length === 10, "Editor sem dez slides"); window.initial = order()'),
  drag(editor + ".editor-slide-thumb:nth-child(2) .editor-slide-thumb__preview", -155, 0),
  js('check(ed("#editor-slide-list").scrollLeft > 40 && order().join() === initial.join(), "Deslizar sobre a imagem deve rolar a lista"); frame().contentWindow.close()'),
  ...["open_personalizado_editor", "open_theme_editor"].flatMap(method => [
    js('await api.' + method + '(); await waitFor(() => ed("#editor-root")?.dataset.editorReady && ed(".editor-header__right")?.clientHeight, "Editor não abriu"); header()'),
    ...(method === "open_personalizado_editor" ? [
      { tocar: editor + "[data-editor-sidebar-tab=library]" },
      { tocar: editor + "[data-action=create-song]" },
      js('await waitFor(() => ed(".levita-confirm-dialog input"), "Nome da apresentação"); ed(".levita-confirm-dialog input").value = "Teste de ordem"; ed(".levita-confirm-btn--confirm").click(); await waitFor(() => order().length && !ed(".levita-confirm-dialog"), "Apresentação não foi criada")'),
      { tocar: editor + "[data-action=add-slide]" }
    ] : []),
    js('await waitFor(() => order().length >= 2, "Faltam miniaturas"); window.initial = order()'),
    drag(editor + ".editor-slide-thumb:first-child .editor-slide-thumb__title", 160, 0),
    js('check(order()[1] === initial[0], "Reordenação indisponível no editor")'),
    ...["320x640", "844x390", "768x1024", "393x851"].flatMap(tamanho => [{ tamanho, espera: 450 }, js("header()")]),
    js("frame().contentWindow.close()")
  ]),
  js('const button = document.createElement("button"); window.unbind = LevitaSignPoseEditor.bind(button, { getPackId: () => "bzs" }); button.click(); await waitFor(() => q(".sign-editor[open] fieldset:enabled"), "Editor de sinais não iniciou"); window.wrist = q(".sign-editor [data-joint=lWrist]"); window.wristX = wrist.style.left'),
  drag(".sign-editor [data-joint=lWrist]", 35, -25, true),
  js('check(wrist.style.left === wristX, "Cancelamento moveu a mão do avatar")'),
  drag(".sign-editor [data-joint=lWrist]", 35, -25),
  js('check(parseFloat(wrist.style.left) > parseFloat(wristX) + 5, "Arraste do avatar falhou"); unbind()')
];

let server;
try {
  await fixture();
  const script = join(root, "gestos.json");
  await writeFile(script, JSON.stringify({ tamanho: "393x851", init: ['localStorage.setItem("levita_onboarded", "2")'], passos: steps }));
  server = run("tools/dev-server.mjs", "--root", root, "--port", "0");
  const [line] = await once(server.stdout, "data");
  const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const browser = run("tools/capturas-celular.mjs", script, join(root, "resultados"), "--base", url);
  let log = "";
  browser.stdout.on("data", chunk => { log += chunk; });
  const [code] = await once(browser, "exit");
  assert.equal(code, 0, log);
  assert.match(log, /fim: 0 passo/, log);
  assert.doesNotMatch(log, /FALHOU|NÃO APARECEU|\[exceção\]|\[console.error\]/, log);
  console.log("OK — cores, CIAs, animações, arraste, cancelamento, desfazer, gravação e cabeçalhos.");
} finally {
  server?.kill();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
