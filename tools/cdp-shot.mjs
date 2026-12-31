#!/usr/bin/env node
/*
 * Abre uma página do Levita num Chromium sem tela, mostra o console e salva capturas.
 * Uso: node tools/cdp-shot.mjs <url> <saida.png> [--wait 6000] [--size 1366x768] [--eval "js"]...
 * --shot-window <trecho-da-url> <arquivo.png> captura outra janela aberta.
 * --init "js" roda antes da página (ex.: localStorage). Vários --eval rodam em sequência, cada um seguido de --wait.
 * --mobile emula celular: toque (pointer: coarse), densidade 2,75 e viewport móvel. Use com --size 393x851.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const url = args[0];
const out = args[1];
let wait = 6000;
let size = "1366x768";
const steps = [];
const inits = [];
let mobile = false;
for (let i = 2; i < args.length; i += 1) {
  if (args[i] === "--wait") wait = Number(args[++i]);
  else if (args[i] === "--size") size = args[++i];
  else if (args[i] === "--eval") steps.push({ js: args[++i] });
  else if (args[i] === "--init") inits.push(args[++i]);
  else if (args[i] === "--mobile") mobile = true;
  else if (args[i] === "--shot") steps.push({ shot: args[++i] });
  else if (args[i] === "--shot-window") steps.push({ win: args[++i], file: args[++i] });
}
const [width, height] = size.split("x").map(Number);
const chrome = process.env.CHROME_EXECUTABLE || "chromium";
const profile = mkdtempSync(join(process.env.LEVITA_TMP || tmpdir(), "levita-cdp-"));
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(
  chrome,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--hide-scrollbars",
    "--disable-popup-blocking",
    "--autoplay-policy=no-user-gesture-required",
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    `--window-size=${width},${height}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "ignore"] },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (code) => {
  try {
    proc.kill("SIGKILL");
  } catch {}
  process.exit(code);
};
setTimeout(() => {
  console.error("tempo esgotado");
  done(2);
}, 180000);

let wsUrl = "";
for (let i = 0; i < 400 && !wsUrl; i += 1) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find((t) => t.type === "page");
    if (page) wsUrl = page.webSocketDebuggerUrl;
  } catch {}
}
if (!wsUrl) {
  console.error("Chromium não respondeu");
  done(1);
}
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
    return;
  }
  if (msg.method === "Runtime.consoleAPICalled") {
    const text = msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ");
    console.log(`[console.${msg.params.type}] ${text}`.slice(0, 600));
  } else if (msg.method === "Runtime.exceptionThrown") {
    const d = msg.params.exceptionDetails;
    console.log(`[exceção] ${d.exception?.description || d.text} @ ${d.url || ""}:${d.lineNumber}`.slice(0, 800));
  } else if (msg.method === "Log.entryAdded") {
    const e = msg.params.entry;
    if (e.level === "error" || e.level === "warning") console.log(`[log.${e.level}] ${e.text} ${e.url || ""}`.slice(0, 400));
  } else if (msg.method === "Target.attachedToTarget") {
    console.log(`[janela] ${msg.params.targetInfo.url}`);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2.75 : 1, mobile });
if (mobile) {
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }] });
}
for (const source of inits) await send("Page.addScriptToEvaluateOnNewDocument", { source });
await send("Page.navigate", { url });
await sleep(wait);

const shot = async (file) => {
  const res = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(file, Buffer.from(res.result.data, "base64"));
  console.log(`captura: ${file}`);
};
// Captura outra janela (ex.: a projeção aberta pelo Levita) cujo endereço contém `part`.
const shotWindow = async (part, file) => {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = list.find((t) => t.type === "page" && t.url.includes(part));
  if (!target) {
    console.log(`[janela] nenhuma janela com "${part}": ${list.map((t) => t.url).join(" | ")}`);
    return;
  }
  const other = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => other.addEventListener("open", r, { once: true }));
  const result = await new Promise((resolve) => {
    other.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id === 1) resolve(msg);
    });
    other.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } }));
  });
  other.close();
  writeFileSync(file, Buffer.from(result.result.data, "base64"));
  console.log(`captura (${target.url.slice(0, 80)}): ${file}`);
};
if (out) await shot(out);
for (const step of steps) {
  if (step.js) {
    const res = await send("Runtime.evaluate", { expression: step.js, awaitPromise: true, returnByValue: true });
    const value = res.result?.result?.value;
    const exc = res.result?.exceptionDetails;
    console.log(`[eval] ${exc ? "ERRO " + (exc.exception?.description || exc.text) : JSON.stringify(value)?.slice(0, 1500)}`);
    await sleep(wait);
  } else if (step.shot) {
    await shot(step.shot);
  } else if (step.win) {
    await shotWindow(step.win, step.file);
  }
}
done(0);
