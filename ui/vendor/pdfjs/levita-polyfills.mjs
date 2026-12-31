// Complementos para WebViews antigos (ex.: Android com Chrome 113), que o
// pdf.js 6 usa mesmo na versão "legacy". Carregado antes do pdf.js na janela
// e no worker (pdf.worker.levita.mjs). Só define o que estiver faltando.
const define = (obj, name, value) => {
  if (!(name in obj)) Object.defineProperty(obj, name, { value, writable: true, configurable: true });
};

define(Promise, "withResolvers", function withResolvers() {
  let resolve, reject;
  const promise = new this((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
});

const groupBy = (items, fn, make, add) => {
  const out = make();
  let i = 0;
  for (const item of items) add(out, fn(item, i++), item);
  return out;
};
define(Object, "groupBy", (items, fn) =>
  groupBy(items, fn, () => Object.create(null), (o, k, v) => (o[k] ||= []).push(v)));
define(Map, "groupBy", (items, fn) =>
  groupBy(items, fn, () => new Map(), (m, k, v) => (m.get(k) || m.set(k, []).get(k)).push(v)));

define(URL, "parse", (url, base) => {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
});

define(Math, "sumPrecise", (items) => {
  let total = 0;
  for (const n of items) total += n;
  return total;
});

define(Array, "fromAsync", async (items, fn) => {
  const out = [];
  let i = 0;
  for await (const item of items) out.push(fn ? await fn(item, i++) : item);
  return out;
});

if (typeof ReadableStream !== "undefined" && !ReadableStream.prototype[Symbol.asyncIterator]) {
  ReadableStream.prototype.values = async function* values() {
    const reader = this.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
  };
  ReadableStream.prototype[Symbol.asyncIterator] = ReadableStream.prototype.values;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
define(Uint8Array.prototype, "toHex", function toHex() {
  let out = "";
  for (const b of this) out += HEX[b];
  return out;
});
define(Uint8Array, "fromHex", (hex) => {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
});
define(Uint8Array.prototype, "toBase64", function toBase64() {
  let bin = "";
  for (let i = 0; i < this.length; i += 0x8000) bin += String.fromCharCode.apply(null, this.subarray(i, i + 0x8000));
  return btoa(bin);
});
define(Uint8Array, "fromBase64", (b64) => {
  const bin = atob(String(b64).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
});

// Chrome 114+: cópia simples (o original não é desanexado).
function transferToFixedLength(length = this.byteLength) {
  const copy = new ArrayBuffer(length);
  new Uint8Array(copy).set(new Uint8Array(this, 0, Math.min(length, this.byteLength)));
  return copy;
}
define(ArrayBuffer.prototype, "transferToFixedLength", transferToFixedLength);
define(ArrayBuffer.prototype, "transfer", transferToFixedLength);
