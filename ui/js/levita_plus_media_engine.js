/**
 * ============================================================================
 * Levita — Motor Leve de Catálogo de Mídia para Levita+ (MediaEngine)
 * ============================================================================
 * Versão otimizada para notebooks antigos de igreja:
 * - NÃO cria pool oculto de <video preload="auto"> no document.body.
 * - Mantém apenas o plano de mídia, URLs resolvidas, índice atual e
 *   sincronização de relógio (startedAtMs) para que apenas a janela de
 *   projeção decodifique o vídeo ativo.
 * ============================================================================
 */
(() => {
  const VIDEO_EXT = /\.(mp4|webm|ogg|mov|m4v)(?:[?#].*)?$/i;
  const GIF_EXT = /\.gif(?:[?#].*)?$/i;
  const ABSOLUTE_SRC = /^(?:[a-z]+:|\/|\\\\)/i;
  const DEFAULT_ITEM_DURATION_MS = 18000;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const toNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const inferType = (src, explicitType = "") => {
    const type = String(explicitType || "").trim().toLowerCase();
    if (type === "video" || type === "movie") return "video";
    if (type === "gif") return "gif";
    if (type === "image" || type === "imagem" || type === "img") {
      return GIF_EXT.test(String(src || "")) ? "gif" : "image";
    }
    if (VIDEO_EXT.test(String(src || ""))) return "video";
    if (GIF_EXT.test(String(src || ""))) return "gif";
    return "image";
  };

  const resolveAsset = (assetBase, src) => {
    const raw = String(src || "").trim();
    if (!raw) return "";
    if (ABSOLUTE_SRC.test(raw)) return raw;
    try {
      return new URL(raw, String(assetBase || window.location.href || "")).href;
    } catch (error) {
      return raw;
    }
  };

  class LevitaPlusMediaEngine {
    constructor(options = {}) {
      this.onChange = typeof options.onChange === "function" ? options.onChange : null;
      this.preloadAhead = Math.max(0, Math.round(toNumber(options.preloadAhead, 1)));
      this.maxCache = Math.max(1, Math.round(toNumber(options.maxCache, 2)));
      this.plan = null;
      this.planKey = "";
      this.songKey = "";
      this.slideKey = "";
      this.currentIndex = 0;
      this.currentItem = null;
      this.startedAtMs = 0;
      this.advanceTimer = null;
      this.destroyed = false;
      this._visibilityHandler = null;
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        this._visibilityHandler = () => {
          if (this.destroyed) return;
          if (document.hidden) {
            this.clearAdvanceTimer();
          } else if (this.currentItem && Array.isArray(this.plan?.items) && this.plan.items.length > 1) {
            this.scheduleNextAdvance(this.currentItem);
          }
        };
        document.addEventListener("visibilitychange", this._visibilityHandler);
      }
    }

    clearAdvanceTimer() {
      if (this.advanceTimer) {
        clearTimeout(this.advanceTimer);
        this.advanceTimer = null;
      }
    }

    destroy() {
      this.destroyed = true;
      if (this._visibilityHandler && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this._visibilityHandler);
        this._visibilityHandler = null;
      }
      this.stop();
      this.plan = null;
    }

    stop() {
      this.clearAdvanceTimer();
      this.plan = null;
      this.planKey = "";
      this.songKey = "";
      this.slideKey = "";
      this.currentIndex = 0;
      this.currentItem = null;
      this.startedAtMs = 0;
    }

    normalizeItems(plan, assetBase) {
      const items = Array.isArray(plan?.items) ? plan.items : [];
      const seen = new Set();
      const out = [];
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const src = String(item?.src || "").trim();
        if (!src) continue;
        const resolvedSrc = resolveAsset(assetBase, src);
        if (!resolvedSrc) continue;
        const type = inferType(src, item?.type || "");
        const key = `${type}::${resolvedSrc}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          ...item,
          src,
          resolvedSrc,
          type,
          planIndex: Number.isFinite(Number(item?.planIndex)) ? Number(item.planIndex) : i
        });
      }
      return out;
    }

    buildSnapshot() {
      return {
        planKey: this.planKey,
        songKey: this.songKey,
        slideKey: this.slideKey,
        index: Math.max(0, Number(this.currentIndex || 0)),
        startedAtMs: Math.max(0, Number(this.startedAtMs || 0)),
        item: this.currentItem ? { ...this.currentItem } : null,
        syncKey: [
          String(this.planKey || ""),
          String(this.slideKey || ""),
          String(this.currentItem?.resolvedSrc || this.currentItem?.src || ""),
          String(this.currentIndex || 0),
          String(this.startedAtMs || 0)
        ].join("::")
      };
    }

    emitChange() {
      if (!this.onChange) return;
      try {
        this.onChange(this.buildSnapshot());
      } catch (error) {
        // ignore callback failures
      }
    }

    scheduleNextAdvance(item) {
      this.clearAdvanceTimer();
      if (this.destroyed || (typeof document !== "undefined" && document.hidden)) return;
      const items = Array.isArray(this.plan?.items) ? this.plan.items : [];
      if (items.length <= 1) return;
      const durationMs = clamp(
        toNumber(item?.durationMs, DEFAULT_ITEM_DURATION_MS),
        4000,
        120000
      );
      const elapsedMs = Math.max(0, Date.now() - this.startedAtMs);
      this.advanceTimer = setTimeout(() => {
        this.advanceTimer = null;
        if (this.destroyed || (typeof document !== "undefined" && document.hidden)) return;
        this.advance("timer");
      }, Math.max(0, durationMs - elapsedMs));
    }

    activateIndex(index, options = {}) {
      const items = Array.isArray(this.plan?.items) ? this.plan.items : [];
      if (!items.length) {
        this.stop();
        return this.buildSnapshot();
      }
      const nextIndex = clamp(Math.round(toNumber(index, 0)), 0, items.length - 1);
      const nextItem = items[nextIndex];
      const sameMedia =
        String(this.currentItem?.resolvedSrc || "") === String(nextItem?.resolvedSrc || "");

      this.currentIndex = nextIndex;
      this.currentItem = nextItem;

      const preserveClock = Boolean(options.preserveClock && sameMedia);
      if (!preserveClock) {
        this.startedAtMs = Math.max(1, Number(options.startedAtMs || Date.now()));
      } else if (!this.startedAtMs) {
        this.startedAtMs = Date.now();
      }

      this.scheduleNextAdvance(nextItem);
      this.emitChange();
      return this.buildSnapshot();
    }

    advance() {
      const items = Array.isArray(this.plan?.items) ? this.plan.items : [];
      if (!items.length) return this.buildSnapshot();
      if (items.length === 1) {
        return this.activateIndex(0, { startedAtMs: Date.now(), preserveClock: false });
      }
      const nextIndex = (this.currentIndex + 1) % items.length;
      return this.activateIndex(nextIndex, { startedAtMs: Date.now(), preserveClock: false });
    }

    setPlan(input = {}) {
      const plan = input.plan && typeof input.plan === "object" ? input.plan : null;
      if (!plan || !Array.isArray(plan.items) || !plan.items.length) {
        this.stop();
        return this.buildSnapshot();
      }

      const assetBase = String(input.assetBase || "");
      const items = this.normalizeItems(plan, assetBase);
      if (!items.length) {
        this.stop();
        return this.buildSnapshot();
      }

      const nextPlanKey = String(input.planKey || plan.key || "");
      const nextSongKey = String(input.songKey || "");
      const nextSlideKey = String(input.slideKey || "");
      const sameSong = this.songKey === nextSongKey;
      const samePlan = sameSong && this.planKey === nextPlanKey && this.slideKey === nextSlideKey;
      const sameMedia = (item) =>
        this.currentItem?.resolvedSrc === item.resolvedSrc && this.currentItem?.type === item.type;

      // Um plano corresponde à frase visível e inclui o catálogo para contingência.
      // Mantenha o vídeo na repetição da frase e procure outra opção quando a frase mudar.
      const currentIndex = samePlan ? items.findIndex(sameMedia) : -1;
      const requestedIndex = clamp(Math.round(toNumber(input.index, 0)), 0, items.length - 1);
      let nextIndex = currentIndex >= 0 ? currentIndex : requestedIndex;
      if (!samePlan && sameSong && input.avoidCurrent && sameMedia(items[nextIndex])) {
        const alternateIndex = items.findIndex((item) => !sameMedia(item));
        if (alternateIndex >= 0) nextIndex = alternateIndex;
      }
      const preserveClock = sameSong && sameMedia(items[nextIndex]);
      const sameDuration = this.currentItem?.durationMs === items[nextIndex].durationMs;
      const sameTimer = (this.plan?.items.length > 1) === (items.length > 1);

      this.plan = {
        ...plan,
        items
      };
      this.planKey = nextPlanKey;
      this.songKey = nextSongKey;
      this.slideKey = nextSlideKey;

      if (samePlan && preserveClock && nextIndex === this.currentIndex && sameDuration && sameTimer) {
        this.currentItem = items[nextIndex];
        return this.buildSnapshot();
      }

      return this.activateIndex(nextIndex, {
        startedAtMs: Number(input.startedAtMs || 0) || Date.now(),
        preserveClock
      });
    }
  }

  const CATEGORY_RULES = [
    {
      id: "time",
      phrase: [
        "tempo", "hora", "relogio", "minuto", "segundo", "vigia",
        "tiempo", "reloj",
        "время", "час", "часы", "минута",
        "time", "hour", "clock", "watch"
      ],
      media: ["clock", "time", "hora"]
    },
    {
      id: "sea",
      phrase: [
        "mar", "agua", "ondas", "rio", "oceano", "chuva",
        "olas", "lluvia",
        "море", "вода", "волны", "река", "океан", "дождь",
        "sea", "water", "waves", "river", "ocean", "rain"
      ],
      media: ["sea", "coast", "beach", "ocean", "water", "onda", "mar"]
    },
    {
      id: "mountain",
      phrase: [
        "monte", "montanha", "alto", "siao", "rocha",
        "montana", "sion", "roca",
        "гора", "горы", "высота", "сион", "скала",
        "mountain", "hill", "zion", "rock"
      ],
      media: ["mountain", "range", "montanha", "rock"]
    },
    {
      id: "sky",
      phrase: [
        "ceu", "gloria", "nuvem", "nuvens", "sol", "luz", "espirito",
        "cielo", "nube", "nubes", "espiritu",
        "небо", "небеса", "слава", "облако", "облака", "солнце", "свет", "дух",
        "sky", "heaven", "glory", "cloud", "clouds", "sun", "light", "spirit"
      ],
      media: ["sky", "cloud", "sun", "sunset", "blue", "timelapse", "nuvem", "ceu"]
    }
  ];

  window.LevitaPlusMediaEngine = {
    CATEGORY_RULES,
    create(options = {}) {
      return new LevitaPlusMediaEngine(options);
    }
  };
})();
