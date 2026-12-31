// Executado somente com o WebView de depuração e o redirecionamento local do ADB.
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";

async function verify() {
  const until = async (fn, message) => {
    for (let i = 0; i < 240; i++) {
      if (fn()) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw Error(message);
  };
  await until(() => window.pywebview?.api && window.LevitaApp && window.LevitaProjectionRenderer, "Aplicativo sem ponte");
  localStorage.setItem("levita_onboarded", "2");
  const api = window.pywebview.api;
  const id = "coletanea_2027";
  let songs = [];
  for (let i = 0; i < 45 && !songs.length; i++) {
    songs = await api.list_louvor_songs(id);
    if (!songs.length) await new Promise(resolve => setTimeout(resolve, 1000));
  }
  const entry = songs.find(s => s.code === "81");
  if (!entry || songs.length !== 754) throw Error("Coletânea não disponível no APK, total " + songs.length);
  const song = await api.load_louvor_song(id, entry.file);
  const data = LevitaProjectionRenderer.helpers.getLevitaSlideData(song.slides[1]);
  const mark = data.repeats[0];
  if (mark?.start !== 4 || mark.end !== 5) throw Error("BIS do 81 não cobre os dois versos finais");
  await LevitaApp.loadScript("js/levita_plus_steps.js");
  const steps = LevitaPlusSteps.build(data.text, { repeats: data.repeats });
  if (steps.length !== 4 || steps[2].text !== steps[3].text) throw Error("BIS não repetido");
  const stage = document.createElement("div");
  stage.className = "louvor-stage";
  stage.style.cssText = "position:fixed;inset:0;z-index:999999;background:black";
  document.body.appendChild(stage);
  LevitaProjectionRenderer.renderProjection({
    song, mode: "slide", slideIndex: 1, slide: song.slides[1], slideSize: song.slideSize,
    totalSlides: song.slides.length, assetBase: song.assetBase, mediaAssetBase: song.assetBase
  }, { container: stage, staticPreview: true });
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await until(() => stage.querySelector("img")?.naturalWidth > 0, "Fundo compartilhado ausente");
  if (!stage.querySelector('[data-object-role="marker"]') || !stage.innerText.includes(data.lines[4].text)) {
    throw Error("Texto ou marcador ausente na tela");
  }
  return { songs: songs.length, steps: steps.length, width: stage.clientWidth, height: stage.clientHeight };
}

async function inspect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await once(socket, "open");
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: {
      expression: "(" + verify + ")()", awaitPromise: true, returnByValue: true
    } }));
    let response;
    do {
      const [event] = await once(socket, "message");
      response = JSON.parse(event.data);
    } while (response.id !== 1);
    if (response.error?.message?.includes("Execution context was destroyed")) return null;
    assert.ifError(response.error);
    const result = response.result;
    assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description || "Erro no Android");
    assert.equal(result.result.value.steps, 4);
    return result.result.value;
  } finally {
    socket.close();
  }
}

// O Tauri navega da tela inicial ao documento principal depois de carregar
// os dados do APK. Só avaliar uma página que terminou essa navegação.
const timer = setTimeout(() => { throw Error("Tempo esgotado no WebView"); }, 300000);
try {
  let result;
  for (let i = 0; i < 100 && !result; i++) {
    await wait(2000);
    const pages = await fetch("http://127.0.0.1:9222/json/list").then(r => r.json()).catch(() => []);
    const target = pages.find(p => p.type === "page" && p.webSocketDebuggerUrl &&
      /\/index\.html|localhost\/?$/i.test(p.url) && p.title);
    if (!target) {
      if (i % 10 === 0) console.log("Aguardando o WebView", pages.map(p => p.url));
      continue;
    }
    console.log("Verificando a janela", target.url);
    result = await inspect(target);
  }
  assert.ok(result, "WebView de depuração indisponível");
  console.log("OK — coletânea, fundo, versos e BIS no Android", result);
} finally {
  clearTimeout(timer);
}
