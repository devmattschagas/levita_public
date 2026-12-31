#!/usr/bin/env node
// Prepara o que o Tauri empacota (roda antes de "tauri build"):
//  - build/ui: cópia otimizada da interface (ui/ permanece legível e editável):
//      * exclui pesos/fontes Phosphor não usados (regular, light, thin, duotone, SVG/JSON/TTF/WOFF);
//      * exclui quickjs-eval.{wasm,js} não referenciado pelo pdf.js em vendor/pdfjs/wasm;
//      * minifica CSS (lexer seguro) e remove comentários/indentação de JS (lexer seguro, preserva ASIs);
//  - build/manifesto.txt: lista dos arquivos de dados que acompanham o
//    instalador e são copiados para a pasta do usuário na primeira execução.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const saida = path.join(raiz, "build");
const uiDestino = path.join(saida, "ui");
const PASTAS_DE_DADOS = ["louvores", "templates", "personalizado", "videos", "acessibilidade", "locales", "biblia"];

const ignorar = (nome) => nome.startsWith(".") || nome === "__pycache__" || nome === "Thumbs.db" || nome === "desktop.ini";
const ignorarNaUi = (rel) =>
  /^phosphor\/(light|thin|duotone|regular)\//i.test(rel) ||
  /^phosphor\/.*\.(svg|json|ttf|woff)$/i.test(rel) ||
  /^phosphor\/(Phosphor\.json|index\.js)$/i.test(rel) ||
  /^vendor\/pdfjs\/wasm\/quickjs-eval\.(wasm|js)$/i.test(rel) ||
  /^graphify-out\//i.test(rel);

const podeMinificarCss = (rel) =>
  /\.css$/i.test(rel) && !/\.min\.css$/i.test(rel) && !/^(vendor|assets)\//i.test(rel);

const podeMinificarJs = (rel) =>
  /\.js$/i.test(rel) && !/\.min\.js$/i.test(rel) && !/^(vendor|assets)\//i.test(rel);

// Remove URLs .woff/.ttf/.svg mortas do @font-face do Phosphor (só .woff2 é empacotado).
function limparFontFacePhosphor(css) {
  return css.replace(/(@font-face\s*\{[^}]*?src\s*:\s*)([^;]+)(;)/gi, (_m, prefix, srcList, semi) => {
    const woff2 = srcList.match(/url\([^)]*\.woff2[^)]*\)\s*format\(["']woff2["']\)/i);
    return woff2 ? `${prefix}${woff2[0]}${semi}` : _m;
  });
}

// Lexer CSS seguro: preserva strings, url(...) e espaços dentro de calc().
function minificarCss(src) {
  let out = "";
  let i = 0;
  let calcDepth = 0;
  const len = src.length;

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];

    // Comentários /* ... */ (preserva /*! de licença).
    if (ch === "/" && next === "*") {
      const keep = src[i + 2] === "!";
      const end = src.indexOf("*/", i + 2);
      if (end === -1) {
        if (keep) out += src.slice(i);
        break;
      }
      if (keep) out += src.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    // Strings '...' e "...".
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }

    // url(...) preservado literalmente.
    if ((ch === "u" || ch === "U") && src.slice(i, i + 4).toLowerCase() === "url(") {
      let j = i + 4;
      let q = "";
      while (j < len) {
        const c = src[j];
        if (q) {
          if (c === "\\") { j += 2; continue; }
          if (c === q) q = "";
        } else {
          if (c === '"' || c === "'") q = c;
          else if (c === ")") { j += 1; break; }
        }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }

    if (ch === "(" && /(?:calc|min|max|clamp)$/i.test(out)) {
      calcDepth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "(" && calcDepth > 0) {
      calcDepth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ")" && calcDepth > 0) {
      calcDepth -= 1;
      out += ch;
      i += 1;
      continue;
    }

    // Colapsa whitespace sem quebrar seletores nem operadores de calc().
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f") {
      while (i < len && (src[i] === " " || src[i] === "\t" || src[i] === "\n" || src[i] === "\r" || src[i] === "\f")) {
        i += 1;
      }
      const prev = out[out.length - 1] || "";
      const after = src[i] || "";
      if (!prev || !after) continue;
      if (calcDepth > 0) {
        if (prev !== "(" && after !== ")" && after !== ",") out += " ";
        continue;
      }
      // Nunca remover espaço ANTES de ":" (quebraria seletores descendentes como ".pai :is(...)" ou ".pai :hover").
      if ("{}:;,>~".includes(prev) || "{};,>~".includes(after)) continue;
      out += " ";
      continue;
    }

    if (ch === ";" && src[i + 1] === "}") {
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out.trim();
}

const REGEX_PREV_KEYWORDS = new Set([
  "return", "case", "throw", "in", "of", "instanceof", "typeof", "void",
  "delete", "new", "else", "do", "yield", "await", "export", "default"
]);

function isIdentChar(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  );
}

function podeIniciarRegex(out) {
  let k = out.length - 1;
  while (k >= 0 && (out[k] === " " || out[k] === "\t" || out[k] === "\n")) k -= 1;
  if (k < 0) return true;
  const ch = out[k];
  if ("(,=:[!&|?{};~^+-*/%<>".includes(ch)) return true;
  if (isIdentChar(ch)) {
    let start = k;
    while (start > 0 && isIdentChar(out[start - 1])) start -= 1;
    return REGEX_PREV_KEYWORDS.has(out.slice(start, k + 1));
  }
  return false;
}

// Remove comentários JS e indentação/linhas em branco preservando quebras de linha (ASI 100% seguro).
// Lexer trata strings, template literals com ${...} aninhado e literais regex com classes [...].
function minificarJsSeguro(src) {
  let out = "";
  let i = 0;
  let lineStart = true;
  let lineHasCode = false;
  const len = src.length;
  const templateStack = [];

  const emitRaw = (text) => {
    out += text;
    if (text.length) {
      lineStart = text[text.length - 1] === "\n";
      lineHasCode = !lineStart;
    }
  };

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1];

    // Continuação de template literal após fechar "}" de ${...}.
    if (templateStack.length > 0 && ch === "}" && templateStack[templateStack.length - 1] === 0) {
      templateStack.pop();
      let j = i + 1;
      while (j < len) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "`") { j += 1; break; }
        if (src[j] === "$" && src[j + 1] === "{") {
          templateStack.push(0);
          j += 2;
          break;
        }
        j += 1;
      }
      emitRaw(src.slice(i, j));
      i = j;
      continue;
    }

    if (templateStack.length > 0) {
      if (ch === "{") templateStack[templateStack.length - 1] += 1;
      else if (ch === "}") templateStack[templateStack.length - 1] -= 1;
    }

    // Normaliza CRLF -> LF e descarta linhas em branco.
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && next === "\n") i += 2;
      else i += 1;
      if (lineHasCode) out += "\n";
      lineStart = true;
      lineHasCode = false;
      continue;
    }

    // Descarta indentação no início da linha e espaços no fim antes de comentário/quebra.
    if ((ch === " " || ch === "\t") && lineStart) {
      i += 1;
      continue;
    }

    // Comentário de linha //.
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && src[i] !== "\n" && src[i] !== "\r") i += 1;
      while (out.length > 0 && (out[out.length - 1] === " " || out[out.length - 1] === "\t")) {
        out = out.slice(0, -1);
      }
      continue;
    }

    // Comentário de bloco /* ... */ (preserva /*! de licença).
    if (ch === "/" && next === "*") {
      const keep = src[i + 2] === "!";
      const end = src.indexOf("*/", i + 2);
      if (end === -1) {
        if (keep) emitRaw(src.slice(i));
        break;
      }
      const chunk = src.slice(i, end + 2);
      if (keep) emitRaw(chunk);
      else if (chunk.includes("\n") && lineHasCode) {
        out += "\n";
        lineStart = true;
        lineHasCode = false;
      } else if (!lineStart && out.length > 0 && out[out.length - 1] !== " ") {
        out += " ";
      }
      i = end + 2;
      continue;
    }

    // Strings '...' e "...".
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === quote) { j += 1; break; }
        j += 1;
      }
      emitRaw(src.slice(i, j));
      i = j;
      continue;
    }

    // Template literal `...`.
    if (ch === "`") {
      let j = i + 1;
      while (j < len) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "`") { j += 1; break; }
        if (src[j] === "$" && src[j + 1] === "{") {
          templateStack.push(0);
          j += 2;
          break;
        }
        j += 1;
      }
      emitRaw(src.slice(i, j));
      i = j;
      continue;
    }

    // Literal regex /.../.
    if (ch === "/" && podeIniciarRegex(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < len) {
        const c = src[j];
        if (c === "\\") { j += 2; continue; }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          j += 1;
          while (j < len && isIdentChar(src[j])) j += 1;
          break;
        }
        j += 1;
      }
      emitRaw(src.slice(i, j));
      i = j;
      continue;
    }

    out += ch;
    lineStart = false;
    lineHasCode = true;
    i += 1;
  }

  return out.trimEnd() + "\n";
}

function copiarUi(origem, destino, stats, rel = "") {
  fs.mkdirSync(destino, { recursive: true });
  for (const entrada of fs.readdirSync(origem, { withFileTypes: true })) {
    if (ignorar(entrada.name)) continue;
    const relFilho = rel ? `${rel}/${entrada.name}` : entrada.name;
    const de = path.join(origem, entrada.name);
    const para = path.join(destino, entrada.name);
    if (entrada.isDirectory()) {
      if (ignorarNaUi(`${relFilho}/`)) continue;
      copiarUi(de, para, stats, relFilho);
    } else if (entrada.isFile() && !ignorarNaUi(relFilho)) {
      const origSize = fs.statSync(de).size;
      stats.sourceBytes += origSize;
      if (podeMinificarCss(relFilho)) {
        let css = fs.readFileSync(de, "utf8");
        if (/^phosphor\/(bold|fill)\/style\.css$/i.test(relFilho)) {
          css = limparFontFacePhosphor(css);
        }
        const min = minificarCss(css);
        fs.writeFileSync(para, min, "utf8");
        stats.outBytes += Buffer.byteLength(min, "utf8");
        stats.cssSaved += origSize - Buffer.byteLength(min, "utf8");
      } else if (podeMinificarJs(relFilho)) {
        const js = fs.readFileSync(de, "utf8");
        const min = minificarJsSeguro(js);
        fs.writeFileSync(para, min, "utf8");
        stats.outBytes += Buffer.byteLength(min, "utf8");
        stats.jsSaved += origSize - Buffer.byteLength(min, "utf8");
      } else {
        fs.copyFileSync(de, para);
        stats.outBytes += origSize;
      }
    }
  }
}

function listar(pasta, rel, lista) {
  for (const entrada of fs.readdirSync(pasta, { withFileTypes: true })) {
    if (ignorar(entrada.name)) continue;
    const relFilho = `${rel}/${entrada.name}`;
    if (entrada.isDirectory()) listar(path.join(pasta, entrada.name), relFilho, lista);
    else if (entrada.isFile()) lista.push(relFilho);
  }
  return lista;
}

const stats = { sourceBytes: 0, outBytes: 0, cssSaved: 0, jsSaved: 0 };
fs.rmSync(uiDestino, { recursive: true, force: true });
copiarUi(path.join(raiz, "ui"), uiDestino, stats);

const arquivos = [];
for (const pasta of PASTAS_DE_DADOS) {
  const caminho = path.join(raiz, pasta);
  if (fs.existsSync(caminho)) listar(caminho, pasta, arquivos);
}
arquivos.sort();
fs.writeFileSync(path.join(saida, "manifesto.txt"), arquivos.join("\n") + "\n");
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
console.log(
  `[preparar-build] build/ui=${kb(stats.outBytes)} (copiados=${kb(stats.sourceBytes)}, CSS -${kb(stats.cssSaved)}, JS -${kb(stats.jsSaved)}); ${arquivos.length} arquivos de dados no manifesto.`
);
