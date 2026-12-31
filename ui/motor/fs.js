/*
 * Motor do Levita — acesso a arquivos.
 *
 * Todos os caminhos são relativos à pasta de dados do Levita, no formato
 * "louvores/pt_avulsos/collection.json". A primeira parte é sempre uma das
 * pastas do programa (louvores, templates, personalizado, videos,
 * acessibilidade, locales, biblia, config, ui).
 *
 * Otimizações:
 * - Coalescência de requisições simultâneas (stat, list, readBytes, readText, readJson).
 * - Cache LRU limitado por quantidade E orçamento de bytes (jsonCache e textCache),
 *   sempre validado por mtime + tamanho para manter frescor entre janelas.
 * - Época de invalidação evita que leituras antigas em voo gravem dados velhos após escrita.
 * - Suporte leve a If-None-Match / 304 no backend HTTP + timeout via AbortController.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;
  const UTF8_ENCODER = new TextEncoder();

  const MAX_PATH_DEPTH = 32;
  const JSON_CACHE_MAX = 512;
  const JSON_CACHE_MAX_BYTES = 16 * 1024 * 1024;
  const TEXT_CACHE_MAX = 128;
  const TEXT_CACHE_MAX_BYTES = 4 * 1024 * 1024;
  const REQUEST_TIMEOUT_MS = 30000;
  const READ_TIMEOUT_MS = 60000;
  const STATIC_VERSION_EXTS = new Set([".html", ".css", ".js", ".json"]);

  const cleanPath = (value) => {
    const raw = typeof value === "string" ? value : String(value ?? "");
    if (
      raw &&
      raw !== "." &&
      raw.indexOf("\\") === -1 &&
      raw.indexOf("//") === -1 &&
      raw.charCodeAt(0) !== 47 &&
      raw.charCodeAt(raw.length - 1) !== 47 &&
      raw.indexOf("/./") === -1 &&
      !raw.startsWith("./") &&
      !raw.endsWith("/.")
    ) {
      return raw;
    }
    return raw
      .replace(/\\/g, "/")
      .split("/")
      .filter((part) => part && part !== ".")
      .join("/");
  };

  const join = (...parts) => {
    let acc = "";
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      if (p === undefined || p === null || p === "") continue;
      acc = acc ? `${acc}/${p}` : String(p);
    }
    return cleanPath(acc);
  };

  const dirname = (p) => {
    const cleaned = cleanPath(p);
    const idx = cleaned.lastIndexOf("/");
    return idx >= 0 ? cleaned.slice(0, idx) : "";
  };

  const basename = (p) => {
    const cleaned = cleanPath(p);
    const idx = cleaned.lastIndexOf("/");
    return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
  };

  const extname = (p) => {
    const name = basename(p);
    const index = name.lastIndexOf(".");
    return index > 0 ? name.slice(index).toLowerCase() : "";
  };

  const stem = (p) => {
    const name = basename(p);
    const index = name.lastIndexOf(".");
    return index > 0 ? name.slice(0, index) : name;
  };

  // Impede que um caminho vindo da interface saia da pasta indicada.
  const resolveChild = (base, ...parts) => {
    const root = cleanPath(base);
    const segments = [];
    const combined = parts.map((p) => String(p ?? "")).join("/").replace(/\\/g, "/");
    for (const part of combined.split("/")) {
      if (!part || part === ".") continue;
      if (part.includes("\0") || part.includes(":")) return null;
      if (part === "..") {
        if (!segments.length) return null;
        segments.pop();
        continue;
      }
      if (segments.length >= MAX_PATH_DEPTH) return null;
      segments.push(part);
    }
    if (!segments.length) return null;
    return join(root, ...segments);
  };

  const encodePath = (p) => cleanPath(p).split("/").map(encodeURIComponent).join("/");

  function fetchWithTimeout(url, init, timeoutMs) {
    if (typeof AbortController !== "function" || !timeoutMs) return fetch(url, init);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const options = init ? { ...init, signal: controller.signal } : { signal: controller.signal };
    return fetch(url, options).finally(() => clearTimeout(timer));
  }

  // -------------------------------------------------------------------------
  // Backend HTTP (desenvolvimento e leitura via protocolo levita://)
  // -------------------------------------------------------------------------
  const httpBackend = (M.fsHttpBackend = {
    name: "http",
    async request(op, path, { method = "GET", body, query = {}, headers, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
      const params = new URLSearchParams({ path: cleanPath(path), ...query });
      const response = await fetchWithTimeout(
        `/__fs/${op}?${params}`,
        { method, body, headers, cache: "no-store" },
        op === "read" ? READ_TIMEOUT_MS : timeoutMs,
      );
      if (op === "read") {
        if (response.status === 304) return { notModified: true, etag: response.headers?.get?.("etag") || "" };
        if (!response.ok) return null;
        return new Uint8Array(await response.arrayBuffer());
      }
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const error = new Error((data && (data.message || data.error)) || `Falha em ${op}`);
        error.code = data && data.error;
        throw error;
      }
      return data;
    },
    stat(path) {
      return this.request("stat", path);
    },
    list(path) {
      return this.request("list", path);
    },
    async readBytes(path) {
      const res = await this.request("read", path);
      return res instanceof Uint8Array ? res : null;
    },
    async readBytesWithMeta(path) {
      const params = new URLSearchParams({ path: cleanPath(path) });
      const response = await fetchWithTimeout(
        `/__fs/read?${params}`,
        { method: "GET", cache: "no-store" },
        READ_TIMEOUT_MS,
      );
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const getHdr = response.headers && typeof response.headers.get === "function"
        ? (name) => response.headers.get(name)
        : () => null;
      const rawMtime = getHdr("x-levita-mtime");
      const rawSize = getHdr("x-levita-size");
      const parsedMtime = rawMtime !== null && rawMtime !== "" ? Number(rawMtime) : NaN;
      const parsedSize = rawSize !== null && rawSize !== "" ? Number(rawSize) : NaN;
      return {
        bytes,
        mtime: Number.isFinite(parsedMtime) ? parsedMtime : null,
        size: Number.isFinite(parsedSize) ? parsedSize : bytes.byteLength,
        etag: getHdr("etag") || "",
      };
    },
    async readBytesConditional(path, etag = "") {
      const headers = etag ? { "If-None-Match": etag } : undefined;
      const params = new URLSearchParams({ path: cleanPath(path) });
      const response = await fetchWithTimeout(
        `/__fs/read?${params}`,
        { method: "GET", headers, cache: "no-store" },
        READ_TIMEOUT_MS,
      );
      const nextEtag = response.headers && typeof response.headers.get === "function"
        ? response.headers.get("etag") || ""
        : "";
      if (response.status === 304) return { notModified: true, bytes: null, etag: nextEtag || etag };
      if (!response.ok) return null;
      return { notModified: false, bytes: new Uint8Array(await response.arrayBuffer()), etag: nextEtag };
    },
    writeBytes(path, bytes) {
      return this.request("write", path, { method: "PUT", body: bytes });
    },
    mkdir(path) {
      return this.request("mkdir", path, { method: "POST" });
    },
    remove(path, recursive) {
      return this.request("remove", path, { method: "POST", query: recursive ? { recursive: "1" } : {} });
    },
    rename(from, to) {
      return this.request("rename", from, { method: "POST", query: { to: cleanPath(to) } });
    },
    url(path) {
      // location.origin é "null" em esquemas próprios (levita://) no Linux.
      return `${window.location.protocol}//${window.location.host}/${encodePath(path)}`;
    },
  });

  let backend = httpBackend;

  // -------------------------------------------------------------------------
  // Leitura de texto com as mesmas codificações tentadas pelo original.
  // -------------------------------------------------------------------------
  const decoders = ["utf-8", "windows-1252", "windows-1251", "iso-8859-1"].map((label) => {
    try {
      return new TextDecoder(label, { fatal: label === "utf-8" });
    } catch {
      return null;
    }
  });

  const decodeText = (bytes) => {
    if (!bytes) return null;
    let view = bytes;
    if (view.length >= 3 && view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf) view = view.subarray(3);
    for (let i = 0; i < decoders.length; i += 1) {
      const decoder = decoders[i];
      if (!decoder) continue;
      try {
        return decoder.decode(view);
      } catch {
        // tenta a próxima codificação
      }
    }
    return null;
  };

  // -------------------------------------------------------------------------
  // Caches LRU limitados por entradas e bytes + coalescência de GETs em voo.
  // Cada janela tem o próprio motor, então leituras em cache validam mtime+size.
  // -------------------------------------------------------------------------
  class ByteBoundedLru {
    constructor(maxEntries, maxBytes) {
      this.maxEntries = maxEntries;
      this.maxBytes = maxBytes;
      this.map = new Map();
      this.totalBytes = 0;
    }

    get(key) {
      const entry = this.map.get(key);
      if (entry === undefined) return undefined;
      this.map.delete(key);
      this.map.set(key, entry);
      return entry;
    }

    set(key, entry) {
      const byteSize = Math.max(0, Number(entry.bytes) || 0);
      if (byteSize > this.maxBytes) {
        this.delete(key);
        return;
      }
      const existing = this.map.get(key);
      if (existing !== undefined) {
        this.totalBytes -= existing.bytes;
        this.map.delete(key);
      }
      while ((this.map.size >= this.maxEntries || this.totalBytes + byteSize > this.maxBytes) && this.map.size > 0) {
        const oldestKey = this.map.keys().next().value;
        const oldest = this.map.get(oldestKey);
        this.totalBytes -= oldest ? oldest.bytes : 0;
        this.map.delete(oldestKey);
      }
      this.map.set(key, { ...entry, bytes: byteSize });
      this.totalBytes += byteSize;
    }

    delete(key) {
      const existing = this.map.get(key);
      if (existing === undefined) return;
      this.totalBytes -= existing.bytes;
      this.map.delete(key);
    }

    deletePrefix(prefix) {
      const clean = cleanPath(prefix);
      if (!clean) {
        this.clear();
        return;
      }
      const dirPrefix = `${clean}/`;
      for (const key of this.map.keys()) {
        if (key === clean || key.startsWith(dirPrefix)) this.delete(key);
      }
    }

    clear() {
      this.map.clear();
      this.totalBytes = 0;
    }
  }

  const jsonCache = new ByteBoundedLru(JSON_CACHE_MAX, JSON_CACHE_MAX_BYTES);
  const textCache = new ByteBoundedLru(TEXT_CACHE_MAX, TEXT_CACHE_MAX_BYTES);
  const inFlightStat = new Map();
  const inFlightList = new Map();
  const inFlightBytes = new Map();
  const inFlightText = new Map();
  const inFlightJson = new Map();
  let mutationEpoch = 0;

  const clearInFlightPrefix = (map, prefix) => {
    const clean = cleanPath(prefix);
    if (!clean) {
      map.clear();
      return;
    }
    const dirPrefix = `${clean}/`;
    for (const key of map.keys()) {
      if (key === clean || key.startsWith(dirPrefix)) map.delete(key);
    }
  };

  const invalidatePrefix = (prefix) => {
    mutationEpoch += 1;
    if (!prefix) {
      jsonCache.clear();
      textCache.clear();
      inFlightStat.clear();
      inFlightList.clear();
      inFlightBytes.clear();
      inFlightText.clear();
      inFlightJson.clear();
      return;
    }
    jsonCache.deletePrefix(prefix);
    textCache.deletePrefix(prefix);
    clearInFlightPrefix(inFlightStat, prefix);
    clearInFlightPrefix(inFlightList, prefix);
    clearInFlightPrefix(inFlightBytes, prefix);
    clearInFlightPrefix(inFlightText, prefix);
    clearInFlightPrefix(inFlightJson, prefix);
  };

  const invalidateExact = (path) => {
    mutationEpoch += 1;
    const key = cleanPath(path);
    jsonCache.delete(key);
    textCache.delete(key);
    inFlightStat.delete(key);
    inFlightList.delete(key);
    inFlightBytes.delete(key);
    inFlightText.delete(key);
    inFlightJson.delete(key);
  };

  const isSameFileVersion = (cached, info) =>
    Boolean(info && info.isFile && cached.mtime !== null && info.mtime === cached.mtime && info.size === cached.size);

  // Ativos embutidos em ui/ são imutáveis dentro da mesma compilação Tauri (zero re-stat).
  const isImmutableUiPath = (key) =>
    backend.name === "tauri" && (key === "ui" || key.startsWith("ui/"));

  const readWithMeta = async (key) => {
    if (typeof backend.readBytesWithMeta === "function") {
      return backend.readBytesWithMeta(key);
    }
    if (backend.readBytes === httpBackend.readBytes) {
      return httpBackend.readBytesWithMeta(key);
    }
    const bytes = await backend.readBytes(key);
    return bytes ? { bytes, mtime: null, size: bytes.byteLength, etag: "" } : null;
  };

  const fs = {
    join,
    dirname,
    basename,
    extname,
    stem,
    cleanPath,
    resolveChild,
    get backend() {
      return backend.name;
    },
    setBackend(next) {
      backend = next;
      mutationEpoch += 1;
      jsonCache.clear();
      textCache.clear();
      inFlightStat.clear();
      inFlightList.clear();
      inFlightBytes.clear();
      inFlightText.clear();
      inFlightJson.clear();
    },
    async stat(path) {
      const key = cleanPath(path);
      const pending = inFlightStat.get(key);
      if (pending) {
        const shared = await pending;
        return shared ? { ...shared } : null;
      }
      const promise = (async () => {
        try {
          return await backend.stat(key);
        } catch {
          return null;
        }
      })().finally(() => {
        if (inFlightStat.get(key) === promise) inFlightStat.delete(key);
      });
      inFlightStat.set(key, promise);
      const info = await promise;
      return info ? { ...info } : null;
    },
    async exists(path) {
      return Boolean(await fs.stat(path));
    },
    async isDir(path) {
      const info = await fs.stat(path);
      return Boolean(info && info.isDir);
    },
    async isFile(path) {
      const info = await fs.stat(path);
      return Boolean(info && info.isFile);
    },
    async list(path) {
      const key = cleanPath(path);
      const pending = inFlightList.get(key);
      if (pending) return (await pending).slice();
      const promise = (async () => {
        try {
          const items = await backend.list(key);
          return Array.isArray(items) ? items : [];
        } catch {
          return [];
        }
      })().finally(() => {
        if (inFlightList.get(key) === promise) inFlightList.delete(key);
      });
      inFlightList.set(key, promise);
      return (await promise).slice();
    },
    async readBytes(path) {
      const key = cleanPath(path);
      const existing = inFlightBytes.get(key);
      if (existing) {
        existing.waiters += 1;
        const shared = await existing.promise;
        return shared instanceof Uint8Array ? shared.slice() : shared;
      }
      const entry = {
        waiters: 1,
        promise: Promise.resolve().then(() => backend.readBytes(key)).finally(() => {
          if (inFlightBytes.get(key) === entry) inFlightBytes.delete(key);
        }),
      };
      inFlightBytes.set(key, entry);
      const result = await entry.promise;
      return entry.waiters > 1 && result instanceof Uint8Array ? result.slice() : result;
    },
    async readText(path, { useCache = false } = {}) {
      const key = cleanPath(path);
      if (useCache) {
        const cached = textCache.get(key);
        if (cached) {
          if (isImmutableUiPath(key)) return cached.text;
          const info = await fs.stat(key);
          if (isSameFileVersion(cached, info)) return cached.text;
          textCache.delete(key);
        }
      }
      const pending = inFlightText.get(key);
      if (pending) return pending;
      const startEpoch = mutationEpoch;
      const promise = (async () => {
        if (useCache) {
          const meta = await readWithMeta(key);
          if (!meta || !meta.bytes) return null;
          let mtime = meta.mtime;
          let size = meta.size || meta.bytes.byteLength;
          if (mtime === null) {
            const info = await fs.stat(key);
            if (info && info.isFile) {
              mtime = info.mtime;
              size = Number(info.size) || size;
            }
          }
          const text = decodeText(meta.bytes);
          if (text !== null && mtime !== null && startEpoch === mutationEpoch) {
            textCache.set(key, { mtime, size, etag: meta.etag || "", bytes: meta.bytes.byteLength, text });
          }
          return text;
        }
        const bytes = await backend.readBytes(key);
        return decodeText(bytes);
      })().finally(() => {
        if (inFlightText.get(key) === promise) inFlightText.delete(key);
      });
      inFlightText.set(key, promise);
      return promise;
    },
    // Lança erro se o arquivo não existir ou não for JSON (como read_json).
    async readJson(path, { useCache = true, skipStat = false } = {}) {
      const key = cleanPath(path);
      if (useCache) {
        const cached = jsonCache.get(key);
        if (cached && cached.mtime !== null) {
          if (isImmutableUiPath(key)) return M.util.clone(cached.parsed);
          const info = await fs.stat(key);
          if (isSameFileVersion(cached, info)) return M.util.clone(cached.parsed);
          jsonCache.delete(key);
        }
        const pending = inFlightJson.get(key);
        if (pending) return M.util.clone(await pending);
      }

      const startEpoch = mutationEpoch;
      const loadPromise = (async () => {
        let mtime = null;
        let size = 0;
        let etag = "";
        let bytes = null;
        if (useCache && !skipStat) {
          // Um único GET devolve bytes + X-Levita-Mtime/Size no Tauri (evita stat prévio).
          const meta = await readWithMeta(key);
          if (!meta || !meta.bytes) throw new Error(`Arquivo não encontrado: ${key}`);
          bytes = meta.bytes;
          mtime = meta.mtime;
          size = Number(meta.size) || bytes.byteLength;
          etag = meta.etag || "";
          if (mtime === null) {
            const info = await fs.stat(key);
            if (info && info.isFile) {
              mtime = info.mtime;
              size = Number(info.size) || size;
            }
          }
        } else {
          bytes = await backend.readBytes(key);
          if (bytes && !size) size = bytes.byteLength;
        }
        const raw = bytes ? decodeText(bytes) : null;
        if (raw === null) throw new Error(`Arquivo não encontrado: ${key}`);
        const parsed = JSON.parse(raw);
        if (useCache && mtime !== null && startEpoch === mutationEpoch) {
          const estBytes = size || raw.length * 2;
          jsonCache.set(key, { mtime, size: estBytes, etag, bytes: estBytes, parsed });
        }
        return parsed;
      })();

      if (useCache) inFlightJson.set(key, loadPromise);
      try {
        const parsed = await loadPromise;
        return useCache ? M.util.clone(parsed) : parsed;
      } finally {
        if (useCache && inFlightJson.get(key) === loadPromise) inFlightJson.delete(key);
      }
    },
    async readJsonWithMeta(path) {
      const key = cleanPath(path);
      try {
        const meta = await readWithMeta(key);
        if (!meta || !meta.bytes) return null;
        const raw = decodeText(meta.bytes);
        if (raw === null) return null;
        return {
          data: JSON.parse(raw),
          mtime: meta.mtime,
          size: Number(meta.size) || meta.bytes.byteLength,
        };
      } catch {
        return null;
      }
    },
    async tryReadJson(path, options) {
      try {
        return await fs.readJson(path, options);
      } catch {
        return undefined;
      }
    },
    async writeBytes(path, bytes) {
      invalidateExact(path);
      await backend.writeBytes(path, bytes);
    },
    async writeText(path, text) {
      await fs.writeBytes(path, UTF8_ENCODER.encode(String(text)));
    },
    // Retorna "" em caso de sucesso ou a mensagem de erro (como write_json).
    async writeJson(path, payload, options) {
      try {
        const compact = Boolean(options && options.compact);
        await fs.writeText(path, compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2));
        return "";
      } catch (error) {
        return String((error && error.message) || error || "erro");
      }
    },
    async mkdir(path) {
      await backend.mkdir(path);
    },
    async remove(path, { recursive = false } = {}) {
      invalidatePrefix(path);
      await backend.remove(path, recursive);
    },
    async rename(from, to) {
      invalidatePrefix(from);
      invalidatePrefix(to);
      await backend.rename(from, to);
    },
    invalidate(path) {
      invalidatePrefix(path);
    },
    // Equivalente a AppApi._to_url: endereço servido pela mesma origem,
    // com ?v=<mtime> em html/css/js/json para evitar cache antigo.
    async url(path, { trailingSlash = false, info = null } = {}) {
      let url = backend.url(path);
      if (trailingSlash) {
        if (!url.endsWith("/")) url += "/";
        return url;
      }
      if (STATIC_VERSION_EXTS.has(extname(path))) {
        const stat = info || (await fs.stat(path));
        if (stat && stat.mtime > 0) url += `${url.includes("?") ? "&" : "?"}v=${Math.round(stat.mtime * 1e6)}`;
      }
      return url;
    },
    rawUrl(path) {
      return backend.url(path);
    },
    decodeText,
  };

  M.fs = fs;
})();
