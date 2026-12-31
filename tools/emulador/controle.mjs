// Controle remoto do emulador Android numa sessão do GitHub Actions
// (.github/workflows/emulador.yml). Fica atrás de um túnel e exige o token.
// Só usa o Node 22 e o adb do runner.
import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

const run = promisify(execFile);
const TOKEN = process.env.LEVITA_TOKEN;
const PORTA = Number(process.env.LEVITA_PORTA || 8787);
const FIM = process.env.LEVITA_FIM || "/tmp/levita-fim";
const MAX_LADO = 1280;
if (!TOKEN) throw Error("LEVITA_TOKEN ausente");

async function adb(args, { binario = false, timeout = 90000 } = {}) {
  try {
    const r = await run("adb", args, { encoding: binario ? "buffer" : "utf8", maxBuffer: 64 << 20, timeout });
    return { code: 0, stdout: r.stdout, stderr: String(r.stderr || "") };
  } catch (e) {
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: String(e.stderr || e.message) };
  }
}

// ------------------------------------------------------------------ telas
// As capturas são reduzidas para no máximo 1280 px; os toques usam as
// coordenadas da captura e são convertidos para pixels reais.
const escalas = new Map();

function reduzir(png) {
  return new Promise((resolve) => {
    const p = spawn("convert", ["png:-", "-resize", `${MAX_LADO}x${MAX_LADO}>`, "png:-"]);
    const partes = [];
    p.stdout.on("data", (c) => partes.push(c));
    p.on("error", () => resolve(png));
    p.on("close", (code) => resolve(code === 0 && partes.length ? Buffer.concat(partes) : png));
    p.stdin.on("error", () => {});
    p.stdin.end(png);
  });
}

async function captura(tela) {
  const args = ["exec-out", "screencap", "-p"];
  if (tela) args.push("-d", String(tela));
  const r = await adb(args, { binario: true });
  if (r.code !== 0 || r.stdout.length < 24) throw Error("screencap falhou: " + r.stderr);
  const largura = r.stdout.readUInt32BE(16);
  const altura = r.stdout.readUInt32BE(20);
  const fator = Math.max(largura, altura) > MAX_LADO ? Math.max(largura, altura) / MAX_LADO : 1;
  const png = fator > 1 ? await reduzir(r.stdout) : r.stdout;
  // Se o convert não existir, a imagem volta inteira e a escala é 1.
  const real = png === r.stdout ? 1 : fator;
  escalas.set(String(tela || ""), real);
  return { png, largura, altura, fator: real };
}

const px = (v, tela) => String(Math.round(Number(v) * (escalas.get(String(tela || "")) ?? 1)));
const input = (tela) => (tela ? ["shell", "input", "-d", String(tela)] : ["shell", "input"]);

async function arvore() {
  await adb(["shell", "uiautomator", "dump", "/sdcard/levita-ui.xml"]);
  const { stdout } = await adb(["shell", "cat", "/sdcard/levita-ui.xml"]);
  const f = escalas.get("") ?? 1;
  const linhas = [];
  for (const m of stdout.matchAll(/<node ([^>]*?)\/?>/g)) {
    const a = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    const texto = (a.text || a["content-desc"] || "").trim();
    if (!texto && a.clickable !== "true") continue;
    const b = (a.bounds || "").match(/\d+/g)?.map((n) => Math.round(Number(n) / f));
    if (!b) continue;
    const cx = Math.round((b[0] + b[2]) / 2), cy = Math.round((b[1] + b[3]) / 2);
    linhas.push(`${texto || "(sem texto)"}${a.clickable === "true" ? " [clicável]" : ""} centro=${cx},${cy} caixa=${b.join(",")} classe=${(a.class || "").split(".").pop()}`);
  }
  return linhas.join("\n");
}

// --------------------------------------------------------------- devtools
let socketAtual = "";
async function portaDevtools() {
  const { stdout } = await adb(["shell", "cat", "/proc/net/unix"]);
  const nomes = [...new Set([...String(stdout).matchAll(/@(webview_devtools_remote_\d+)/g)].map((m) => m[1]))];
  if (!nomes.length) return false;
  const nome = nomes.at(-1);
  if (nome !== socketAtual) {
    await adb(["forward", "tcp:9222", "localabstract:" + nome]);
    socketAtual = nome;
  }
  return true;
}

async function alvos() {
  if (!(await portaDevtools())) return [];
  try {
    const r = await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(8000) });
    return (await r.json()).filter((t) => t.type === "page");
  } catch {
    socketAtual = "";
    return [];
  }
}

function conectar(alvo, aoEvento) {
  const ws = new WebSocket(`ws://127.0.0.1:9222/devtools/page/${alvo.id}`);
  let seq = 0;
  const pendentes = new Map();
  const aberto = new Promise((ok, falha) => {
    ws.addEventListener("open", ok, { once: true });
    ws.addEventListener("error", () => falha(Error("devtools indisponível")), { once: true });
  });
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pendentes.has(msg.id)) {
      pendentes.get(msg.id)(msg);
      pendentes.delete(msg.id);
    } else if (msg.method && aoEvento) aoEvento(msg);
  });
  const enviar = async (method, params = {}, ms = 30000) => {
    await aberto;
    const id = ++seq;
    return new Promise((ok, falha) => {
      const t = setTimeout(() => { pendentes.delete(id); falha(Error("tempo esgotado em " + method)); }, ms);
      pendentes.set(id, (m) => { clearTimeout(t); ok(m); });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  return { ws, enviar, aberto };
}

// Console e exceções de todas as páginas (janela principal, diálogos, projeção).
const registro = [];
let contador = 0;
const ouvindo = new Map();
function anotar(url, tipo, texto) {
  registro.push({ n: ++contador, hora: new Date().toISOString().slice(11, 19), pagina: String(url).replace(/^https?:\/\/[^/]+/, ""), tipo, texto: String(texto).slice(0, 1500) });
  if (registro.length > 800) registro.shift();
}
async function vigiar() {
  for (const alvo of await alvos()) {
    if (ouvindo.has(alvo.id)) continue;
    const c = conectar(alvo, (m) => {
      if (m.method === "Runtime.consoleAPICalled") {
        anotar(alvo.url, "console." + m.params.type, m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      } else if (m.method === "Runtime.exceptionThrown") {
        const d = m.params.exceptionDetails;
        anotar(alvo.url, "exceção", `${d.exception?.description || d.text} @ ${d.url || ""}:${d.lineNumber}`);
      } else if (m.method === "Log.entryAdded" && ["error", "warning"].includes(m.params.entry.level)) {
        anotar(alvo.url, "log." + m.params.entry.level, `${m.params.entry.text} ${m.params.entry.url || ""}`);
      }
    });
    ouvindo.set(alvo.id, c);
    c.ws.addEventListener("close", () => ouvindo.delete(alvo.id));
    c.enviar("Runtime.enable").catch(() => {});
    c.enviar("Log.enable").catch(() => {});
    anotar(alvo.url, "página", "aberta");
  }
}
setInterval(() => vigiar().catch(() => {}), 3000);

async function avaliar(expr, trecho = "") {
  const lista = await alvos();
  const alvo = lista.find((t) => trecho && t.url.includes(trecho)) || lista.find((t) => t.url.includes("index.html")) || lista[0];
  if (!alvo) throw Error("nenhuma página do WebView (o app está aberto?)");
  const c = conectar(alvo);
  try {
    const r = await c.enviar("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    const res = r.result || {};
    if (res.exceptionDetails) return { pagina: alvo.url, erro: res.exceptionDetails.exception?.description || res.exceptionDetails.text };
    return { pagina: alvo.url, valor: res.result?.value ?? res.result?.description ?? null };
  } finally {
    c.ws.close();
  }
}

// --------------------------------------------------------------- servidor
const lerCorpo = (req) => new Promise((ok) => {
  const partes = [];
  req.on("data", (c) => partes.push(c));
  req.on("end", () => ok(Buffer.concat(partes)));
});
const json = (res, code, dado) => {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(dado, null, 1));
};

const rotas = {
  async "GET /tela"(q, _c, res) {
    const r = await captura(q.get("d"));
    res.writeHead(200, { "content-type": "image/png", "x-tamanho-real": `${r.largura}x${r.altura}`, "x-escala": String(r.fator) });
    res.end(r.png);
  },
  "GET /telas": async () => (await adb(["shell", "dumpsys", "SurfaceFlinger", "--display-id"])).stdout,
  "POST /toque": async (_q, c) => adb([...input(c.d), "tap", px(c.x, c.d), px(c.y, c.d)]),
  "POST /deslizar": async (_q, c) => adb([...input(c.d), "swipe", px(c.x1, c.d), px(c.y1, c.d), px(c.x2, c.d), px(c.y2, c.d), String(c.ms || 300)]),
  "POST /segurar": async (_q, c) => adb([...input(c.d), "swipe", px(c.x, c.d), px(c.y, c.d), px(c.x, c.d), px(c.y, c.d), String(c.ms || 800)]),
  // "input text" não aceita acentos; espaços viram %s.
  "POST /texto": async (_q, c) => adb(["shell", "input", "text", String(c.texto).replace(/[\\"'`$&|;<>()* ]/g, (s) => (s === " " ? "%s" : "\\" + s))]),
  "POST /tecla": async (_q, c) => adb(["shell", "input", "keyevent", String(c.tecla)]),
  "GET /arvore": async () => arvore(),
  "POST /adb": async (_q, c) => adb(c.args.map(String)),
  "POST /js": async (_q, c) => avaliar(String(c.expr), c.alvo || ""),
  "GET /paginas": async () => (await alvos()).map((t) => ({ id: t.id, titulo: t.title, url: t.url })),
  "GET /console": async (q) => registro.filter((r) => r.n > Number(q.get("desde") || 0)),
  "GET /logcat": async () => (await adb(["logcat", "-d", "-t", "400", "*:W"])).stdout,
  async "POST /arquivo"(q, _c, _res, corpo) {
    const nome = basename(q.get("nome") || "arquivo");
    await mkdir("/tmp/levita-envios", { recursive: true });
    await writeFile(join("/tmp/levita-envios", nome), corpo);
    const r = await adb(["push", join("/tmp/levita-envios", nome), "/sdcard/Download/" + nome]);
    await adb(["shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", "file:///sdcard/Download/" + nome]);
    return r;
  },
  async "POST /fim"() {
    await writeFile(FIM, "fim");
    setTimeout(() => process.exit(0), 1000);
    return "sessão encerrada";
  },
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.headers["x-token"] !== TOKEN) return json(res, 403, { erro: "token" });
  const rota = rotas[`${req.method} ${url.pathname}`];
  if (!rota) return json(res, 404, { erro: "rota", rotas: Object.keys(rotas) });
  try {
    const corpo = await lerCorpo(req);
    const dados = url.pathname === "/arquivo" || !corpo.length ? {} : JSON.parse(corpo.toString("utf8"));
    const r = await rota(url.searchParams, dados, res, corpo);
    if (!res.headersSent) typeof r === "string" ? (res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }), res.end(r)) : json(res, 200, r);
  } catch (e) {
    if (!res.headersSent) json(res, 500, { erro: String(e.message || e) });
  }
}).listen(PORTA, "127.0.0.1", () => console.log("controle em 127.0.0.1:" + PORTA));
