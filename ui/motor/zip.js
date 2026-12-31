/*
 * Motor do Levita — leitura segura de arquivos ZIP (PPTX, Bíblias em ZIP).
 *
 * Usa o DecompressionStream("deflate-raw") nativo do WebView.
 * Segurança (NASA Power of Ten Rules 2 & 3 — proteção contra ZIP bombs):
 * - Limites rígidos de número de entradas, tamanho por arquivo e tamanho total.
 * - Validação de todos os offsets antes de qualquer leitura de buffer.
 * - Interrupção imediata durante descompressão em streaming se o limite for excedido.
 * - Cache interno LRU limitado para não prender mídia gigante na memória.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;

  // O zipfile do Python não tem limites. Os limites aqui só existem contra
  // "ZIP bombs" (dados comprimidos que se expandem demais). Entradas sem
  // compressão (vídeos e imagens dentro de PPTX costumam vir assim) já estão
  // na memória e não passam por eles; um louvor com vídeo de 100 MB tem de abrir.
  // Mantido em 65535 (conforme commit c829c5a) para abrir PPTXs grandes válidos.
  const MAX_ENTRIES = 65535;
  // Por entrada: até 256 MB, ou mais se o próprio dado comprimido já for grande
  // (mídia quase não comprime; bombas expandem mais de 1000x).
  const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
  const MAX_EXPANSION_RATIO = 100;
  const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB descomprimidos no total
  // Cache LRU focado em XMLs reutilizados (layouts, masters, temas, rels);
  // mídias grandes são lidas uma única vez e não ficam presas em RAM.
  const MAX_CACHE_ENTRIES = 128;
  const MAX_CACHE_BYTES = 16 * 1024 * 1024;
  const MAX_CACHE_ENTRY_BYTES = 256 * 1024;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const UTF8_DECODER = new TextDecoder("utf-8");

  // Nomes sem a marca UTF-8 usam a página de código 437 (como o zipfile do Python).
  const CP437_HIGH =
    "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

  function decodeName(bytes, utf8) {
    if (utf8) return UTF8_DECODER.decode(bytes);
    const len = bytes.length;
    let ascii = true;
    for (let i = 0; i < len; i += 1) {
      if (bytes[i] >= 128) {
        ascii = false;
        break;
      }
    }
    if (ascii) return UTF8_DECODER.decode(bytes);
    const chars = new Array(len);
    for (let i = 0; i < len; i += 1) {
      const b = bytes[i];
      chars[i] = b < 128 ? String.fromCharCode(b) : CP437_HIGH[b - 128];
    }
    return chars.join("");
  }

  function makeDeflateStream(data) {
    if (typeof ReadableStream === "function") {
      return new ReadableStream({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      }).pipeThrough(new DecompressionStream("deflate-raw"));
    }
    return new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  }

  async function inflateRaw(data, maxBytes = MAX_ENTRY_BYTES) {
    const stream = makeDeflateStream(data);
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error("Arquivo ZIP excede o limite seguro de descompressão.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (chunks.length === 1) return chunks[0];
    if (!total) return new Uint8Array(0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  }

  function findEocd(view, len) {
    const minSearch = Math.max(0, len - 65557);
    for (let i = len - 22; i >= minSearch; i -= 1) {
      if (view.getUint32(i, true) === 0x06054b50) return i;
    }
    return -1;
  }

  function parseCentralDirectory(bytes, view, len, cdOffset, count) {
    const entries = new Map();
    let p = cdOffset;
    for (let n = 0; n < count; n += 1) {
      if (p + 46 > len || view.getUint32(p, true) !== 0x02014b50) {
        throw new Error("Diretório do ZIP corrompido.");
      }
      const flags = view.getUint16(p + 8, true);
      const method = view.getUint16(p + 10, true);
      let compressedSize = view.getUint32(p + 20, true);
      let size = view.getUint32(p + 24, true);
      const nameLen = view.getUint16(p + 28, true);
      const extraLen = view.getUint16(p + 30, true);
      const commentLen = view.getUint16(p + 32, true);
      let localOffset = view.getUint32(p + 42, true);
      const nameEnd = p + 46 + nameLen;
      const extraEnd = nameEnd + extraLen;
      const nextEntry = extraEnd + commentLen;
      if (nextEntry > len) throw new Error("Entrada truncada no diretório do ZIP.");
      const name = decodeName(bytes.subarray(p + 46, nameEnd), Boolean(flags & 0x800));
      let e = nameEnd;
      while (e + 4 <= extraEnd) {
        const id = view.getUint16(e, true);
        const fieldLen = view.getUint16(e + 2, true);
        if (e + 4 + fieldLen > extraEnd) break;
        if (id === 0x0001) {
          let q = e + 4;
          const qEnd = q + fieldLen;
          if (size === 0xffffffff && q + 8 <= qEnd) { size = Number(view.getBigUint64(q, true)); q += 8; }
          if (compressedSize === 0xffffffff && q + 8 <= qEnd) { compressedSize = Number(view.getBigUint64(q, true)); q += 8; }
          if (localOffset === 0xffffffff && q + 8 <= qEnd) { localOffset = Number(view.getBigUint64(q, true)); }
        }
        e += 4 + fieldLen;
      }
      // Tamanhos são conferidos só ao ler a entrada: uma entrada grande que o
      // importador não usa não pode impedir a abertura do arquivo inteiro.
      entries.set(name, {
        name,
        flags,
        method,
        compressedSize,
        size,
        localOffset,
        isDir: name.charCodeAt(name.length - 1) === 47,
      });
      p = nextEntry;
    }
    return entries;
  }

  function open(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const len = bytes.length;
    if (len < 22) throw new Error("Arquivo ZIP inválido.");
    const view = new DataView(bytes.buffer, bytes.byteOffset, len);
    const eocd = findEocd(view, len);
    if (eocd < 0) throw new Error("Arquivo ZIP inválido.");
    let count = view.getUint16(eocd + 10, true);
    let cdOffset = view.getUint32(eocd + 16, true);
    // ZIP64
    if ((count === 0xffff || cdOffset === 0xffffffff) && eocd >= 20 && view.getUint32(eocd - 20, true) === 0x07064b50) {
      const z64 = Number(view.getBigUint64(eocd - 12, true));
      if (Number.isSafeInteger(z64) && z64 >= 0 && z64 + 56 <= len && view.getUint32(z64, true) === 0x06064b50) {
        count = Number(view.getBigUint64(z64 + 32, true));
        cdOffset = Number(view.getBigUint64(z64 + 48, true));
      }
    }
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ENTRIES) {
      throw new Error("Arquivo ZIP excede o limite de entradas permitidas.");
    }
    if (!Number.isSafeInteger(cdOffset) || cdOffset < 0 || cdOffset > len) {
      throw new Error("Diretório do ZIP inválido.");
    }

    const entries = parseCentralDirectory(bytes, view, len, cdOffset, count);
    const cache = new Map();
    let cacheBytes = 0;
    let totalExtracted = 0;

    function cacheGet(name) {
      const hit = cache.get(name);
      if (hit === undefined) return undefined;
      cache.delete(name);
      cache.set(name, hit);
      return hit;
    }

    function cacheSet(name, data) {
      const size = data.byteLength;
      if (size > MAX_CACHE_ENTRY_BYTES) return;
      const existing = cache.get(name);
      if (existing !== undefined) {
        cacheBytes -= existing.byteLength;
        cache.delete(name);
      }
      while (cache.size >= MAX_CACHE_ENTRIES || cacheBytes + size > MAX_CACHE_BYTES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        cacheBytes -= cache.get(oldestKey).byteLength;
        cache.delete(oldestKey);
      }
      cache.set(name, data);
      cacheBytes += size;
    }

    async function read(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      if (entry.method === 8) {
        const cached = cacheGet(name);
        if (cached !== undefined) return cached;
      }
      const lo = entry.localOffset;
      if (!Number.isSafeInteger(lo) || lo < 0 || lo + 30 > len || view.getUint32(lo, true) !== 0x04034b50) {
        throw new Error(`Entrada corrompida no ZIP: ${name}`);
      }
      if (entry.flags & 0x1) throw new Error("ZIP protegido por senha não é suportado.");
      const start = lo + 30 + view.getUint16(lo + 26, true) + view.getUint16(lo + 28, true);
      const end = start + entry.compressedSize;
      if (start < 0 || end > len || end < start) {
        throw new Error(`Intervalo inválido no ZIP: ${name}`);
      }
      const remainingBudget = MAX_TOTAL_BYTES - totalExtracted;
      if (remainingBudget <= 0) {
        throw new Error("Tamanho total descomprimido do ZIP excede o limite seguro.");
      }
      const raw = bytes.subarray(start, end);
      if (entry.method === 0) {
        // Entradas armazenadas sem compressão retornam view zero-copy do buffer já aberto.
        return raw;
      }
      if (entry.method === 8) {
        const entryBudget = Math.min(
          remainingBudget,
          Math.max(MAX_ENTRY_BYTES, entry.compressedSize * MAX_EXPANSION_RATIO),
        );
        const data = await inflateRaw(raw, entryBudget);
        totalExtracted += data.byteLength;
        cacheSet(name, data);
        return data;
      }
      throw new Error(`Compressão não suportada no ZIP (${entry.method}).`);
    }

    return {
      names: () => Array.from(entries.keys()),
      files: () => {
        const out = [];
        for (const entry of entries.values()) if (!entry.isDir) out.push(entry.name);
        return out;
      },
      has: (name) => entries.has(name),
      info: (name) => entries.get(name) || null,
      read,
      async text(name) {
        const data = await read(name);
        return data === null ? null : M.fs.decodeText(data);
      },
    };
  }

  // Lê tudo de uma vez: { nome: Uint8Array } (protegido contra poluição de protótipo).
  async function readAll(input) {
    const archive = open(input);
    const out = {};
    for (const name of archive.files()) {
      if (FORBIDDEN_KEYS.has(name)) continue;
      out[name] = await archive.read(name);
    }
    return out;
  }

  M.zip = {
    open,
    read: readAll,
    limits: { MAX_ENTRIES, MAX_ENTRY_BYTES, MAX_TOTAL_BYTES, MAX_EXPANSION_RATIO, MAX_CACHE_ENTRIES, MAX_CACHE_BYTES },
    _inflateRaw: inflateRaw, // exposto só para tools/testar-motor.mjs
  };
})();
