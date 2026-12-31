// Servidor de desenvolvimento do Levita.
//
// Substitui o core/local_server.py do Levita original durante o desenvolvimento
// e os testes em navegador: publica as mesmas pastas sob a mesma origem
// (ui, louvores, templates, personalizado, videos, acessibilidade, locales, biblia),
// com streaming HTTP 206 para vídeos, e expõe /__fs/* para o motor JavaScript
// ler e gravar arquivos. No aplicativo final (Tauri) o motor usa o sistema de
// arquivos do Tauri e este servidor não é usado.
//
// Uso: node tools/dev-server.mjs [--port 42117] [--root <pasta de dados>]

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const PROJECT_ROOT = path.resolve(here, "..");
const DATA_ROOT = path.resolve(argValue("--root", process.env.LEVITA_DATA_ROOT || PROJECT_ROOT));
const PORT = Number(argValue("--port", process.env.LEVITA_PORT || 42117));
const HOST = "127.0.0.1";

// Pastas publicadas por URL (mesmos nomes do local_server.py original).
const MOUNTS = {
  ui: path.join(PROJECT_ROOT, "ui"),
  louvores: path.join(DATA_ROOT, "louvores"),
  templates: path.join(DATA_ROOT, "templates"),
  personalizado: path.join(DATA_ROOT, "personalizado"),
  videos: path.join(DATA_ROOT, "videos"),
  acessibilidade: path.join(DATA_ROOT, "acessibilidade"),
  locales: path.join(DATA_ROOT, "locales"),
  biblia: path.join(DATA_ROOT, "biblia"),
  config: path.join(DATA_ROOT, "config"),
};

// Raízes que o motor pode ler e gravar por /__fs. "config" guarda settings.json
// (no original ficava em ~/.levita/settings.json).
const FS_ROOTS = new Set([
  "louvores",
  "templates",
  "personalizado",
  "videos",
  "acessibilidade",
  "locales",
  "biblia",
  "config",
  "ui",
]);
const READ_ONLY_ROOTS = new Set(["ui"]);

const MIME = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".ogg": "video/ogg",
  ".mov": "video/quicktime",
  ".gif": "image/gif",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".webmanifest": "application/json; charset=utf-8",
};

const MAX_WRITE_BYTES = 256 * 1024 * 1024;
let writeSeq = 0;
const pendingWrites = new Map();

// No Windows, duas substituições simultâneas do mesmo destino podem
// retornar EPERM. Preservar a troca atômica e liberar a fila mesmo em erro.
async function writeAtomic(target, body) {
  const key = process.platform === "win32" ? target.toLowerCase() : target;
  const previous = pendingWrites.get(key) || Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const temp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${++writeSeq}.tmp`);
    try {
      await fsp.writeFile(temp, body);
      for (let retry = 0; ; retry++) {
        try {
          await fsp.rename(temp, target);
          break;
        } catch (error) {
          if (process.platform !== "win32" || retry >= 5 ||
              !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
          await new Promise(resolve => setTimeout(resolve, 15 * (retry + 1)));
        }
      }
    } catch (error) {
      await fsp.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  });
  pendingWrites.set(key, write);
  try {
    await write;
  } finally {
    if (pendingWrites.get(key) === write) pendingWrites.delete(key);
  }
}

const mimeFor = (file) => MIME[path.extname(file).toLowerCase()] || "application/octet-stream";

// Resolve "raiz/sub/caminho" dentro de DATA_ROOT sem permitir sair da raiz.
function resolveFsPath(relPath) {
  const raw = String(relPath || "");
  if (raw.includes("\0")) return null;
  const clean = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = clean.split("/").filter((part) => part && part !== ".");
  if (!parts.length || parts.length > 32 || parts.includes("..")) return null;
  if (parts.some((part) => part.includes(":"))) return null;
  const root = parts[0];
  if (!FS_ROOTS.has(root)) return null;
  const base = root === "ui" ? MOUNTS.ui : path.join(DATA_ROOT, root);
  const target = path.resolve(base, ...parts.slice(1));
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return { root, base, target, isRoot: parts.length === 1 };
}

function resolveMountedFile(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const parts = decoded.split("/").filter(Boolean);
  if (!parts.length) return path.join(MOUNTS.ui, "index.html");
  let key = parts[0];
  let rel = parts.slice(1);
  if (key === "assets" && parts.length >= 2) {
    key = parts[1];
    rel = parts.slice(2);
  }
  const base = MOUNTS[key];
  if (!base || rel.includes("..")) return null;
  const target = path.resolve(base, ...rel);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

const sendJson = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_WRITE_BYTES) {
        req.destroy();
        reject(new Error("payload_too_large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

const statInfo = (name, stat) => ({
  name,
  isDir: stat.isDirectory(),
  isFile: stat.isFile(),
  size: stat.size,
  mtime: Math.round(stat.mtimeMs),
});

async function handleFs(req, res, url) {
  const op = url.pathname.slice("/__fs/".length);
  const rel = url.searchParams.get("path") || "";
  const resolved = resolveFsPath(rel);
  if (!resolved) return sendJson(res, 400, { error: "invalid_path", path: rel });
  const { root, target, isRoot } = resolved;
  const writing = !["list", "stat", "read"].includes(op);
  if (writing && READ_ONLY_ROOTS.has(root)) return sendJson(res, 403, { error: "read_only" });
  if (isRoot && (op === "remove" || op === "write" || op === "rename")) {
    return sendJson(res, 403, { error: "protected_root" });
  }

  try {
    switch (op) {
      case "stat": {
        const stat = await fsp.stat(target).catch(() => null);
        return sendJson(res, 200, stat ? statInfo(path.basename(target), stat) : null);
      }
      case "list": {
        const entries = await fsp.readdir(target, { withFileTypes: true }).catch(() => null);
        if (!entries) return sendJson(res, 200, []);
        const items = [];
        for (const entry of entries) {
          const stat = await fsp.stat(path.join(target, entry.name)).catch(() => null);
          if (stat) items.push(statInfo(entry.name, stat));
        }
        items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        return sendJson(res, 200, items);
      }
      case "read": {
        const data = await fsp.readFile(target).catch(() => null);
        if (!data) return sendJson(res, 404, { error: "not_found" });
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          "Content-Length": data.length,
        });
        return res.end(data);
      }
      case "write": {
        const body = await readBody(req);
        await writeAtomic(target, body);
        return sendJson(res, 200, { ok: true });
      }
      case "mkdir": {
        await fsp.mkdir(target, { recursive: true });
        return sendJson(res, 200, { ok: true });
      }
      case "remove": {
        const recursive = url.searchParams.get("recursive") === "1";
        await fsp.rm(target, { recursive, force: true });
        return sendJson(res, 200, { ok: true });
      }
      case "rename": {
        const destination = resolveFsPath(url.searchParams.get("to") || "");
        if (!destination || READ_ONLY_ROOTS.has(destination.root)) {
          return sendJson(res, 400, { error: "invalid_destination" });
        }
        await fsp.mkdir(path.dirname(destination.target), { recursive: true });
        await fsp.rename(target, destination.target);
        return sendJson(res, 200, { ok: true });
      }
      default:
        return sendJson(res, 404, { error: "unknown_operation" });
    }
  } catch (error) {
    return sendJson(res, 500, { error: "io_error", message: String(error && error.message) });
  }
}

async function serveFile(req, res, file) {
  let stat = await fsp.stat(file).catch(() => null);
  if (stat && stat.isDirectory()) {
    file = path.join(file, "index.html");
    stat = await fsp.stat(file).catch(() => null);
  }
  if (!stat || !stat.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Não encontrado");
  }
  const ext = path.extname(file).toLowerCase();
  const isImmutableUi =
    file.startsWith(MOUNTS.ui + path.sep) &&
    [".woff2", ".woff", ".ttf", ".otf", ".png", ".ico", ".svg"].includes(ext);
  const isMediaAsset = [
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg",
    ".woff", ".woff2", ".ttf", ".otf", ".mp4", ".m4v", ".webm", ".mov", ".ogg",
  ].includes(ext);
  const parentName = path.basename(path.dirname(file));
  const stem = path.basename(file, ext);
  const isHashedMedia =
    isMediaAsset &&
    (parentName === "_media" || parentName === "images") &&
    /^[0-9a-f]{40}$/i.test(stem);
  const cacheControl = isImmutableUi || isHashedMedia
    ? "public, max-age=31536000, immutable"
    : isMediaAsset
      ? "public, max-age=86400"
      : "no-cache";
  const headers = {
    "Content-Type": mimeFor(file),
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (range) {
    let start = range[1] === "" ? null : Number(range[1]);
    let end = range[2] === "" ? null : Number(range[2]);
    if (start === null) {
      start = Math.max(0, stat.size - (end || 0));
      end = stat.size - 1;
    }
    if (end === null || end >= stat.size) end = stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      return res.end();
    }
    res.writeHead(206, {
      ...headers,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": end - start + 1,
    });
    if (req.method === "HEAD") return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (url.pathname.startsWith("/__fs/")) return handleFs(req, res, url);
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405);
    return res.end();
  }
  if (url.pathname === "/") {
    res.writeHead(302, { Location: "/ui/index.html" });
    return res.end();
  }
  const file = resolveMountedFile(url.pathname);
  if (!file) {
    res.writeHead(404);
    return res.end();
  }
  return serveFile(req, res, file);
});

server.listen(PORT, HOST, () => {
  console.log(`Levita em http://${HOST}:${server.address().port}/ui/index.html (dados: ${DATA_ROOT})`);
});
