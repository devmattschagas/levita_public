// Cliente da sessão do emulador (tools/emulador/controle.mjs).
// O arquivo da sessão (URL e TOKEN) vem do artefato "sessao" do workflow
// "Emulador Android"; informe-o em LEVITA_SESSAO.
//
//   node tools/emulador/ctl.mjs tela captura.png [tela]   captura (máx. 1280 px)
//   node tools/emulador/ctl.mjs toque X Y [tela]          coordenadas da captura
//   node tools/emulador/ctl.mjs deslizar X1 Y1 X2 Y2 [ms]
//   node tools/emulador/ctl.mjs segurar X Y [ms]
//   node tools/emulador/ctl.mjs texto "sem acentos"
//   node tools/emulador/ctl.mjs tecla BACK|HOME|ENTER|DEL|APP_SWITCH
//   node tools/emulador/ctl.mjs girar paisagem|retrato
//   node tools/emulador/ctl.mjs formato tablet|celular
//   node tools/emulador/ctl.mjs projetor ligar|desligar
//   node tools/emulador/ctl.mjs arvore | telas | paginas | logcat
//   node tools/emulador/ctl.mjs console [desde]
//   node tools/emulador/ctl.mjs js "expressão" [trecho-da-url]
//   node tools/emulador/ctl.mjs enviar arquivo-local       vai para Downloads
//   node tools/emulador/ctl.mjs adb shell ...              comando livre
//   node tools/emulador/ctl.mjs app abrir|fechar|reiniciar
//   node tools/emulador/ctl.mjs fim                        encerra a sessão
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const arquivo = process.env.LEVITA_SESSAO;
if (!arquivo) throw Error("Defina LEVITA_SESSAO com o caminho do sessao.txt");
const cfg = Object.fromEntries(readFileSync(arquivo, "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const PACOTE = "br.levita.app";

async function chamar(metodo, rota, corpo, binario = false) {
  const opcoes = { method: metodo, headers: { "x-token": cfg.TOKEN }, signal: AbortSignal.timeout(180000) };
  if (corpo !== undefined) opcoes.body = Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo);
  const r = await fetch(cfg.URL.replace(/\/$/, "") + rota, opcoes);
  if (binario && r.ok) return { buf: Buffer.from(await r.arrayBuffer()), cab: r.headers };
  const texto = await r.text();
  if (!r.ok) throw Error(`${r.status}: ${texto}`);
  return texto;
}
const adb = (...args) => chamar("POST", "/adb", { args });
const [cmd, ...a] = process.argv.slice(2);

const comandos = {
  async tela() {
    const { buf, cab } = await chamar("GET", "/tela" + (a[1] ? "?d=" + a[1] : ""), undefined, true);
    writeFileSync(a[0], buf);
    return `${a[0]} (tela real ${cab.get("x-tamanho-real")}, escala ${cab.get("x-escala")})`;
  },
  toque: () => chamar("POST", "/toque", { x: a[0], y: a[1], d: a[2] }),
  deslizar: () => chamar("POST", "/deslizar", { x1: a[0], y1: a[1], x2: a[2], y2: a[3], ms: a[4] }),
  segurar: () => chamar("POST", "/segurar", { x: a[0], y: a[1], ms: a[2] }),
  texto: () => chamar("POST", "/texto", { texto: a.join(" ") }),
  tecla: () => chamar("POST", "/tecla", { tecla: /^\d+$/.test(a[0]) ? a[0] : "KEYCODE_" + a[0].toUpperCase() }),
  async girar() {
    await adb("shell", "settings", "put", "system", "accelerometer_rotation", "0");
    return adb("shell", "settings", "put", "system", "user_rotation", a[0] === "retrato" ? "0" : "1");
  },
  async formato() {
    if (a[0] === "celular") {
      await adb("shell", "wm", "size", "1080x2400");
      return adb("shell", "wm", "density", "420");
    }
    // A imagem padrão do emulador é pequena; o tablet é 2560x1600 a 320 dpi.
    await adb("shell", "wm", "size", "1600x2560");
    return adb("shell", "wm", "density", "320");
  },
  projetor: () => adb("shell", "settings", "put", "global", "overlay_display_devices", a[0] === "desligar" ? '""' : "1920x1080/320"),
  arvore: () => chamar("GET", "/arvore"),
  telas: () => chamar("GET", "/telas"),
  paginas: () => chamar("GET", "/paginas"),
  logcat: () => chamar("GET", "/logcat"),
  console: () => chamar("GET", "/console?desde=" + (a[0] || 0)),
  js: () => chamar("POST", "/js", { expr: a[0], alvo: a[1] || "" }),
  enviar: () => chamar("POST", "/arquivo?nome=" + encodeURIComponent(basename(a[0])), readFileSync(a[0])),
  adb: () => adb(...a),
  async app() {
    if (a[0] !== "abrir") await adb("shell", "am", "force-stop", PACOTE);
    if (a[0] !== "fechar") return adb("shell", "monkey", "-p", PACOTE, "-c", "android.intent.category.LAUNCHER", "1");
    return "fechado";
  },
  fim: () => chamar("POST", "/fim"),
};

if (!comandos[cmd]) {
  console.error("Comandos: " + Object.keys(comandos).join(", "));
  process.exit(2);
}
console.log(await comandos[cmd]());
