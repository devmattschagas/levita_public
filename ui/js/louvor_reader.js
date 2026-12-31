/**
 * ============================================================================
 * Levita — Leitor / Compilador de Quadros de Louvor (LouvorReader)
 * ============================================================================
 * 1. Compila o documento da música em quadros lineares (slideIndex:stepIndex);
 * 2. Preserva marcadores de repetição (BIS, 2X, 3X, CORO, FINAL);
 * 3. Armazena em cache LRU para troca instantânea (<1ms) entre slides.
 * ============================================================================
 */
(() => {
  const cloneValue = (value) => {
    if (value == null) return value;
    if (typeof window.structuredClone === "function") {
      try {
        return window.structuredClone(value);
      } catch (error) {
        // fallback below
      }
    }
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (error) {
      return value;
    }
  };

  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const buildViewportSignature = (viewport) => {
    if (!viewport || typeof viewport !== "object") return "0x0";
    const width = Math.max(0, Math.round(toNumber(viewport.width, 0)));
    const height = Math.max(0, Math.round(toNumber(viewport.height, 0)));
    return `${width}x${height}`;
  };

  const buildContextSignature = (context) => {
    if (!context || typeof context !== "object") return "";
    if (context.cacheKey != null) return String(context.cacheKey);
    let sig = "";
    const keys = [
      "mode",
      "target",
      "themeHref",
      "songKey",
      "slideSyncKey",
      "stepKey",
      "themeRevision",
      "renderRevision"
    ];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = context[k];
      if (v != null && v !== "") {
        sig += `${sig ? "|" : ""}${k}=${v}`;
      }
    }
    return sig;
  };

  const buildPointerKey = (pointer) => {
    const slideIndex = Math.max(0, Math.round(toNumber(pointer?.slideIndex, 0)));
    const stepIndex = Math.max(0, Math.round(toNumber(pointer?.stepIndex, 0)));
    return `${slideIndex}:${stepIndex}`;
  };

  const normalizeFrame = (frame, index = 0) => {
    const slideIndex = Math.max(0, Math.round(toNumber(frame?.slideIndex, 0)));
    const stepIndex = Math.max(0, Math.round(toNumber(frame?.stepIndex, 0)));
    return {
      ...frame,
      id: String(frame?.id || `${slideIndex}:${stepIndex}`),
      slideIndex,
      stepIndex,
      stepCount: Math.max(1, Math.round(toNumber(frame?.stepCount, 1))),
      order: Math.max(0, Math.round(toNumber(frame?.order, index))),
      marker: String(frame?.marker || frame?.repeatMarker || "").trim()
    };
  };

  const sortTasks = (tasks) =>
    tasks.sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.seq - b.seq;
    });

  const MAX_QUEUED_TASKS = 32;
  const MAX_BLANK_CACHE = 12;

  class LouvorReader {
    constructor(options = {}) {
      this.compileSong = typeof options.compileSong === "function" ? options.compileSong : null;
      this.normalizePayload =
        typeof options.normalizePayload === "function" ? options.normalizePayload : null;
      this.maxSongs = Math.max(4, Math.round(toNumber(options.maxSongs, 10)));
      this.maxPayloadEntries = Math.max(6, Math.round(toNumber(options.maxPayloadEntries, 24)));
      this.songRecords = new Map();
      this.blankCache = new Map();
      this.tasks = [];
      this.taskSeq = 0;
      this.workerHandle = 0;
      this.workerUsesIdle = false;
      this.workerPending = false;
      this.destroyed = false;
      this._visibilityHandler = null;
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        this._visibilityHandler = () => {
          if (this.destroyed) return;
          if (document.hidden) {
            this.cancelWorker();
          } else if (this.tasks.length) {
            this.scheduleWorker();
          }
        };
        document.addEventListener("visibilitychange", this._visibilityHandler);
      }
    }

    cancelWorker() {
      if (!this.workerHandle) {
        this.workerPending = false;
        return;
      }
      if (this.workerUsesIdle && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(this.workerHandle);
      } else {
        clearTimeout(this.workerHandle);
      }
      this.workerHandle = 0;
      this.workerUsesIdle = false;
      this.workerPending = false;
    }

    destroy() {
      this.destroyed = true;
      this.cancelWorker();
      if (this._visibilityHandler && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this._visibilityHandler);
        this._visibilityHandler = null;
      }
      this.songRecords.clear();
      this.blankCache.clear();
      this.tasks = [];
    }

    ensureSongRecord(key) {
      const safeKey = String(key || "").trim();
      if (!safeKey) return null;
      let record = this.songRecords.get(safeKey);
      if (!record) {
        record = {
          key: safeKey,
          revision: "",
          pendingRequest: null,
          status: "idle",
          document: null,
          payloadCache: new Map(),
          compiledAtMs: 0,
          lastAccessAtMs: 0,
          error: null
        };
        this.songRecords.set(safeKey, record);
      }
      return record;
    }

    touchRecord(record) {
      if (!record?.key) return;
      record.lastAccessAtMs = Date.now();
      if (!this.songRecords.has(record.key)) return;
      this.songRecords.delete(record.key);
      this.songRecords.set(record.key, record);
    }

    trimSongCache() {
      // Bounded pass prevents infinite spin if all cached records are queued/compiling.
      let scanned = 0;
      const limit = this.songRecords.size;
      while (this.songRecords.size > this.maxSongs && scanned < limit) {
        scanned += 1;
        const oldestKey = this.songRecords.keys().next().value;
        if (!oldestKey) break;
        const oldest = this.songRecords.get(oldestKey);
        if (oldest?.status === "compiling" || oldest?.status === "queued") {
          this.songRecords.delete(oldestKey);
          this.songRecords.set(oldestKey, oldest);
          continue;
        }
        this.songRecords.delete(oldestKey);
      }
    }

    trimPayloadCache(record) {
      if (!(record?.payloadCache instanceof Map)) return;
      while (record.payloadCache.size > this.maxPayloadEntries) {
        const oldestKey = record.payloadCache.keys().next().value;
        if (!oldestKey) break;
        record.payloadCache.delete(oldestKey);
      }
    }

    queueTask(task) {
      if (this.destroyed || !task) return;
      const priority = Math.round(toNumber(task.priority, 0));
      // Deduplicate pending compile tasks for the same song key to avoid queue bloat.
      const existingIdx = this.tasks.findIndex(
        (entry) => entry.type === task.type && entry.key === task.key
      );
      if (existingIdx >= 0) {
        if (priority > this.tasks[existingIdx].priority) {
          this.tasks[existingIdx].priority = priority;
          sortTasks(this.tasks);
        }
        this.scheduleWorker();
        return;
      }
      this.tasks.push({
        ...task,
        priority,
        seq: (this.taskSeq += 1)
      });
      sortTasks(this.tasks);
      if (this.tasks.length > MAX_QUEUED_TASKS) {
        this.tasks.length = MAX_QUEUED_TASKS;
      }
      this.scheduleWorker();
    }

    scheduleWorker() {
      if (this.destroyed || this.workerPending) return;
      if (typeof document !== "undefined" && document.hidden) return;
      this.workerPending = true;
      const runner = (deadline) => {
        this.workerHandle = 0;
        this.workerUsesIdle = false;
        this.workerPending = false;
        if (this.destroyed) return;
        this.flushTasks(deadline);
      };
      if (typeof window.requestIdleCallback === "function") {
        this.workerUsesIdle = true;
        this.workerHandle = window.requestIdleCallback(runner, { timeout: 120 });
        return;
      }
      this.workerUsesIdle = false;
      this.workerHandle = window.setTimeout(() => {
        runner({ didTimeout: true, timeRemaining: () => 0 });
      }, 24);
    }

    flushTasks(deadline) {
      if (this.destroyed || (typeof document !== "undefined" && document.hidden)) return;
      const hasBudget = () => {
        if (!deadline || typeof deadline.timeRemaining !== "function") return false;
        return deadline.timeRemaining() > 3;
      };
      let iterations = 0;
      const maxPerSlice = 8;
      while (this.tasks.length && iterations < maxPerSlice) {
        const task = this.tasks.shift();
        this.runTask(task);
        iterations += 1;
        if (!deadline?.didTimeout && iterations >= 1 && !hasBudget()) {
          break;
        }
      }
      if (this.tasks.length) {
        this.scheduleWorker();
      }
    }

    runTask(task) {
      if (!task) return;
      if (task.type === "compile-song") {
        this.compileSongRecord(task.key);
      }
    }

    primeSong(request = {}) {
      const key = String(request.key || "").trim();
      const revision = String(request.revision || "").trim();
      const record = this.ensureSongRecord(key);
      if (!record) return null;

      this.touchRecord(record);
      record.pendingRequest = {
        key,
        song: request.song || null,
        revision,
        context: request.context || {}
      };

      if (record.status === "ready" && record.revision === revision) {
        return record;
      }
      if (
        (record.status === "queued" || record.status === "compiling") &&
        String(record.pendingRequest?.revision || "") === revision
      ) {
        return record;
      }

      record.status = "queued";
      record.error = null;
      this.queueTask({
        type: "compile-song",
        key,
        priority: Math.round(toNumber(request.priority, 0))
      });
      return record;
    }

    compileSongRecord(key) {
      const record = this.songRecords.get(String(key || ""));
      if (!record || !record.pendingRequest || typeof this.compileSong !== "function") return;
      const request = record.pendingRequest;
      if (record.status === "ready" && record.revision === String(request.revision || "") && record.document) {
        return;
      }
      record.status = "compiling";
      record.error = null;
      try {
        const compiled = this.compileSong({
          key: request.key,
          song: request.song,
          revision: request.revision,
          context: request.context || {}
        });
        const frames = Array.isArray(compiled?.frames)
          ? compiled.frames.map((frame, index) => normalizeFrame(frame, index))
          : [];
        const frameMap = new Map();
        const slideMap = new Map();
        for (let index = 0; index < frames.length; index += 1) {
          const frame = frames[index];
          frame.order = index;
          const pointerKey = buildPointerKey(frame);
          frameMap.set(pointerKey, frame);
          if (frame.id !== pointerKey) frameMap.set(frame.id, frame);
          let bucket = slideMap.get(frame.slideIndex);
          if (!bucket) {
            bucket = [];
            slideMap.set(frame.slideIndex, bucket);
          }
          bucket.push(frame);
        }
        record.document = {
          key: request.key,
          revision: request.revision,
          mode: String(compiled?.mode || request.context?.mode || ""),
          meta: compiled?.meta && typeof compiled.meta === "object" ? { ...compiled.meta } : {},
          frames,
          frameMap,
          slideMap
        };
        record.revision = request.revision;
        record.compiledAtMs = Date.now();
        record.payloadCache = new Map();
        record.status = "ready";
        this.touchRecord(record);
        this.trimSongCache();
      } catch (error) {
        record.status = "error";
        record.error = error;
      }
    }

    ensureCompiledSong(request = {}) {
      const key = String(request.key || "").trim();
      if (!key) return null;
      const record = this.ensureSongRecord(key);
      if (!record) return null;
      const revision = String(request.revision || "").trim();
      if (record.status === "ready" && record.revision === revision && record.document) {
        this.touchRecord(record);
        return record;
      }
      this.primeSong(request);
      if (request.immediate) {
        this.compileSongRecord(key);
      }
      if (record.status === "ready" && record.revision === revision && record.document) {
        return record;
      }
      return null;
    }

    getSongDocument(request = {}) {
      const record = this.ensureCompiledSong(request);
      return record?.document || null;
    }

    getFrame(request = {}) {
      const doc = this.getSongDocument(request);
      if (!doc) return null;
      const pointerKey = buildPointerKey(request.pointer || {});
      return doc.frameMap.get(pointerKey) || null;
    }

    getFrameAtOffset(request = {}) {
      const doc = this.getSongDocument(request);
      if (!doc || !Array.isArray(doc.frames) || !doc.frames.length) return null;
      const baseFrame = this.getFrame(request) || doc.frames[0];
      if (!baseFrame) return null;
      const offset = Math.round(toNumber(request.offset, 0));
      const nextIndex = clamp(baseFrame.order + offset, 0, doc.frames.length - 1);
      return doc.frames[nextIndex] || null;
    }

    getPayload(request = {}) {
      if (typeof this.normalizePayload !== "function") return null;
      const record = this.ensureCompiledSong(request);
      if (!record?.document) return null;
      const frame = this.getFrame(request);
      if (!frame) return null;
      const target = String(request.target || "preview");
      const viewport = request.viewport && typeof request.viewport === "object" ? request.viewport : {};
      const context = request.context && typeof request.context === "object" ? request.context : {};
      const cacheKey = [
        frame.id,
        target,
        buildViewportSignature(viewport),
        buildContextSignature(context)
      ].join("::");
      if (record.payloadCache.has(cacheKey)) {
        const cached = record.payloadCache.get(cacheKey);
        record.payloadCache.delete(cacheKey);
        record.payloadCache.set(cacheKey, cached);
        this.touchRecord(record);
        return cloneValue(cached);
      }

      const payload = this.normalizePayload({
        key: record.key,
        record,
        document: record.document,
        frame,
        target,
        viewport,
        context
      });
      if (!payload) return null;
      // Clone once into cache so caller mutation cannot corrupt cached entries.
      record.payloadCache.set(cacheKey, cloneValue(payload));
      this.trimPayloadCache(record);
      this.touchRecord(record);
      return payload;
    }

    warmPayloads(request = {}) {
      const pointers = Array.isArray(request.pointers) ? request.pointers : [];
      pointers.forEach((pointer) => {
        this.getPayload({
          ...request,
          pointer,
          immediate: Boolean(request.immediate)
        });
      });
    }

    invalidateSong(key) {
      const safeKey = String(key || "").trim();
      if (!safeKey) return;
      this.songRecords.delete(safeKey);
    }

    getBlankPayload(request = {}) {
      const key = String(request.key || "").trim() || "default";
      const revision = String(request.revision || "").trim();
      const cacheKey = `${key}::${revision}`;
      if (this.blankCache.has(cacheKey)) {
        return cloneValue(this.blankCache.get(cacheKey));
      }
      if (typeof request.build !== "function") return null;
      const payload = request.build({
        key,
        revision,
        target: String(request.target || "preview"),
        viewport: request.viewport && typeof request.viewport === "object" ? request.viewport : {},
        context: request.context && typeof request.context === "object" ? request.context : {}
      });
      if (!payload) return null;
      this.blankCache.set(cacheKey, cloneValue(payload));
      while (this.blankCache.size > MAX_BLANK_CACHE) {
        const oldestKey = this.blankCache.keys().next().value;
        if (!oldestKey) break;
        this.blankCache.delete(oldestKey);
      }
      return payload;
    }
  }

  window.LevitaLouvorReader = {
    createReader(options = {}) {
      return new LouvorReader(options);
    },
    cloneValue
  };
})();
