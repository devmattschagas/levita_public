#!/usr/bin/env node
/*
 * Percorre o Levita num Chromium sem tela emulando um celular (toque, pointer: coarse,
 * densidade 2,75) e salva capturas. Feito para rodar no GitHub Actions
 * (.github/workflows/capturas.yml): a máquina de desenvolvimento é fraca demais.
 *
 * Uso: node tools/capturas-celular.mjs <roteiro.json> <pasta-de-saida> [--base http://127.0.0.1:42117]
 *
 * Roteiro: { "tamanho": "393x851", "init": ["js antes de cada página"], "passos": [...] }
 * Passos:
 *   { "abrir": "/ui/index.html" }            navega (relativo à base)
 *   { "esperarPor": "seletor", "ms": 20000 }  espera o elemento existir
 *   { "js": "código", "espera": 800 }         avalia (await permitido) e registra o resultado
 *   { "tocar": "seletor" }                    toque real no centro do elemento
 *                                            ("iframe >>> seletor" toca dentro de um iframe)
 *   { "duploToque": "seletor" }               dois toques rápidos
 *   { "tocarXY": [x, y] }                     toque numa coordenada (px CSS)
 *   { "deslizar": [x1, y1, x2, y2] }          gesto de deslizar
 *   { "arrastar": ["seletor", dx, dy], "cancelar": false }  arrasta do centro do elemento
 *   { "segurar": ["seletor", dx, dy] }        encosta o dedo no centro+desvio, arrasta um pouco e não solta
 *   { "soltar": true }                        tira o dedo
 *   { "tamanho": "851x393" }                  muda a tela (ex.: celular deitado)
 *   { "foto": "nome" }                        salva <saida>/<nome>.png
 *   { "esperar": 1000 }
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [roteiroPath, saida = "capturas"] = process.argv.slice(2);
const baseIdx = process.argv.indexOf("--base");
const base = baseIdx > 0 ? process.argv[baseIdx + 1] : "http://127.0.0.1:42117";
const roteiro = JSON.parse(readFileSync(roteiroPath, "utf8"));
mkdirSync(saida, { recursive: true });

const log = [];
const registrar = (linha) => {
  console.log(linha);
  log.push(linha);
};

const chrome = process.env.CHROME_EXECUTABLE || "chromium";
const perfil = mkdtempSync(join(tmpdir(), "levita-capturas-"));
const porta = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(
  chrome,
  [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars",
    "--autoplay-policy=no-user-gesture-required",
    `--user-data-dir=${perfil}`, `--remote-debugging-port=${porta}`, "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore"] },
);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const terminar = (codigo) => {
  writeFileSync(join(saida, "log.txt"), log.join("\n") + "\n");
  try { proc.kill("SIGKILL"); } catch {}
  process.exit(codigo);
};
setTimeout(() => { registrar("tempo esgotado (10 min)"); terminar(2); }, 600000);

let wsUrl = "";
for (let i = 0; i < 300 && !wsUrl; i += 1) {
  await dormir(200);
  try {
    const lista = await (await fetch(`http://127.0.0.1:${porta}/json/list`)).json();
    wsUrl = lista.find((t) => t.type === "page")?.webSocketDebuggerUrl || "";
  } catch {}
}
if (!wsUrl) { registrar("Chromium não respondeu"); terminar(1); }

const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pendentes = new Map();
ws.addEventListener("message", (evento) => {
  const msg = JSON.parse(evento.data);
  if (msg.id && pendentes.has(msg.id)) {
    pendentes.get(msg.id)(msg);
    pendentes.delete(msg.id);
  } else if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(msg.params.type)) {
    registrar(`[console.${msg.params.type}] ${msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ")}`.slice(0, 600));
  } else if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params.exceptionDetails;
    registrar(`[exceção] ${d.exception?.description || d.text} @ ${d.url || ""}:${d.lineNumber}`.slice(0, 800));
  }
});
const enviar = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pendentes.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
const avaliar = async (js) => {
  const res = await enviar("Runtime.evaluate", { expression: `(async () => { ${js} })()`, awaitPromise: true, returnByValue: true });
  const exc = res.result?.exceptionDetails;
  if (exc) throw new Error(exc.exception?.description || exc.text);
  return res.result?.result?.value;
};

const definirTamanho = async (tamanho) => {
  const [width, height] = tamanho.split("x").map(Number);
  await enviar("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 2.75, mobile: true,
    screenOrientation: width > height ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 },
  });
};

await enviar("Runtime.enable");
await enviar("Page.enable");
await definirTamanho(roteiro.tamanho || "393x851");
await enviar("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await enviar("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
for (const source of roteiro.init || []) await enviar("Page.addScriptToEvaluateOnNewDocument", { source });

// "iframe-seletor >>> seletor-interno" aponta para dentro de um iframe (ex.: editor em diálogo).
const centro = async (seletor) => {
  const [fora, dentro] = seletor.split(" >>> ");
  const r = await avaliar(`let doc = document, dx = 0, dy = 0;
    if (${JSON.stringify(dentro || "")}) {
      const frame = document.querySelector(${JSON.stringify(fora)});
      if (!frame) return null;
      const fb = frame.getBoundingClientRect(); dx = fb.left; dy = fb.top; doc = frame.contentDocument;
    }
    const el = doc.querySelector(${JSON.stringify(dentro || fora)});
    if (!el) return null; el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const b = el.getBoundingClientRect(); return [dx + b.left + b.width / 2, dy + b.top + b.height / 2];`);
  if (!r) throw new Error(`elemento não encontrado: ${seletor}`);
  return r;
};
const toque = async ([x, y]) => {
  await enviar("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await dormir(60);
  await enviar("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};

let falhas = 0;
for (const [i, passo] of (roteiro.passos || []).entries()) {
  try {
    if (passo.abrir) {
      await enviar("Page.navigate", { url: new URL(passo.abrir, base).toString() });
      await dormir(passo.espera ?? 2500);
    } else if (passo.esperarPor) {
      const limite = Date.now() + (passo.ms || 20000);
      let achou = false;
      while (Date.now() < limite && !achou) {
        achou = await avaliar(`return Boolean(document.querySelector(${JSON.stringify(passo.esperarPor)}));`).catch(() => false);
        if (!achou) await dormir(250);
      }
      registrar(`[${i}] esperarPor ${passo.esperarPor}: ${achou ? "ok" : "NÃO APARECEU"}`);
      await dormir(passo.espera ?? 400);
    } else if (passo.js) {
      const valor = await avaliar(passo.js);
      if (valor !== undefined) registrar(`[${i}] js: ${JSON.stringify(valor)?.slice(0, 3000)}`);
      await dormir(passo.espera ?? 800);
    } else if (passo.tocar) {
      await toque(await centro(passo.tocar));
      await dormir(passo.espera ?? 800);
    } else if (passo.duploToque) {
      const p = await centro(passo.duploToque);
      await toque(p);
      await dormir(120);
      await toque(p);
      await dormir(passo.espera ?? 800);
    } else if (passo.tocarXY) {
      await toque(passo.tocarXY);
      await dormir(passo.espera ?? 800);
    } else if (passo.deslizar || passo.arrastar) {
      const [seletor, dx, dy] = passo.arrastar || [];
      const [x1, y1] = passo.arrastar ? await centro(seletor) : passo.deslizar;
      const [x2, y2] = passo.arrastar ? [x1 + dx, y1 + dy] : passo.deslizar.slice(2);
      await enviar("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x1, y: y1 }] });
      for (let k = 1; k <= 6; k += 1) {
        await dormir(16);
        await enviar("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x1 + ((x2 - x1) * k) / 6, y: y1 + ((y2 - y1) * k) / 6 }] });
      }
      await enviar("Input.dispatchTouchEvent", { type: passo.cancelar ? "touchCancel" : "touchEnd", touchPoints: [] });
      await dormir(passo.espera ?? 800);
    } else if (passo.segurar) {
      const [seletor, dx = 0, dy = 0] = passo.segurar;
      const [cx, cy] = await centro(seletor);
      await enviar("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: cx + dx, y: cy + dy }] });
      for (let k = 1; k <= 4; k += 1) {
        await dormir(30);
        await enviar("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: cx + dx + k * 3, y: cy + dy + k * 2 }] });
      }
      await dormir(passo.espera ?? 500);
    } else if (passo.soltar) {
      await enviar("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await dormir(passo.espera ?? 500);
    } else if (passo.tamanho) {
      await definirTamanho(passo.tamanho);
      await dormir(passo.espera ?? 800);
    } else if (passo.esperar) {
      await dormir(passo.esperar);
    } else if (passo.foto) {
      const res = await enviar("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(saida, `${passo.foto}.png`), Buffer.from(res.result.data, "base64"));
      registrar(`[${i}] foto ${passo.foto}`);
    }
  } catch (erro) {
    falhas += 1;
    registrar(`[${i}] FALHOU ${JSON.stringify(passo).slice(0, 200)}: ${erro.message}`);
  }
}
registrar(`fim: ${falhas} passo(s) com falha`);
terminar(0);
