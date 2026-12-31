/**
 * ============================================================================
 * Levita — Utilitários e Roda de Cores HSV dos Editores (editor_color_wheel.js)
 * Nota: o anel visual usa conic-gradient CSS (zero canvas/ImageData por quadro).
 * ============================================================================
 */
(() => {
  "use strict";

  const MIN_COLOR_DELTA = 1e-6;
  const panelPreviewCache = new WeakMap();

  const clampNumber = (value, min, max) => Math.max(min, Math.min(max, value));

  const byteToHex = (value) =>
    Math.max(0, Math.min(255, Math.round(Number(value) || 0)))
      .toString(16)
      .padStart(2, "0");

  const hexToRgb = (hex) => {
    const value = String(hex || "").replace("#", "");
    if (value.length !== 6) return null;
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  };

  const rgbBytesToHex = (r, g, b) => `#${byteToHex(r)}${byteToHex(g)}${byteToHex(b)}`;

  const rgbToHsl = (r, g, b) => {
    const nr = clampNumber(Number(r) || 0, 0, 255) / 255;
    const ng = clampNumber(Number(g) || 0, 0, 255) / 255;
    const nb = clampNumber(Number(b) || 0, 0, 255) / 255;
    const max = Math.max(nr, ng, nb);
    const min = Math.min(nr, ng, nb);
    const delta = max - min;
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;
    if (delta > MIN_COLOR_DELTA) {
      s = delta / (1 - Math.abs(2 * l - 1));
      switch (max) {
        case nr:
          h = ((ng - nb) / delta) % 6;
          break;
        case ng:
          h = (nb - nr) / delta + 2;
          break;
        default:
          h = (nr - ng) / delta + 4;
          break;
      }
      h *= 60;
      if (h < 0) h += 360;
    }
    return {
      h: Number.isFinite(h) ? h : 0,
      s: Number.isFinite(s) ? clampNumber(s * 100, 0, 100) : 0,
      l: Number.isFinite(l) ? clampNumber(l * 100, 0, 100) : 50
    };
  };

  const hexToHsl = (hex) => {
    const rgb = hexToRgb(hex);
    if (!rgb) return { h: 0, s: 0, l: 50 };
    return rgbToHsl(rgb.r, rgb.g, rgb.b);
  };

  const rgbToHsv = (r, g, b) => {
    const nr = clampNumber(Number(r) || 0, 0, 255) / 255;
    const ng = clampNumber(Number(g) || 0, 0, 255) / 255;
    const nb = clampNumber(Number(b) || 0, 0, 255) / 255;
    const max = Math.max(nr, ng, nb);
    const min = Math.min(nr, ng, nb);
    const delta = max - min;
    let h = 0;
    if (delta > MIN_COLOR_DELTA) {
      if (max === nr) {
        h = ((ng - nb) / delta) % 6;
      } else if (max === ng) {
        h = (nb - nr) / delta + 2;
      } else {
        h = (nr - ng) / delta + 4;
      }
      h *= 60;
      if (h < 0) h += 360;
    }
    const s = max <= MIN_COLOR_DELTA ? 0 : (delta / max) * 100;
    const v = max * 100;
    return {
      h: Number.isFinite(h) ? h : 0,
      s: Number.isFinite(s) ? clampNumber(s, 0, 100) : 0,
      v: Number.isFinite(v) ? clampNumber(v, 0, 100) : 100
    };
  };

  const hsvToRgb = (h, s, v) => {
    const safeH = (((Number(h) || 0) % 360) + 360) % 360;
    const safeS = clampNumber(Number.isFinite(Number(s)) ? Number(s) : 100, 0, 100) / 100;
    const safeV = clampNumber(Number.isFinite(Number(v)) ? Number(v) : 100, 0, 100) / 100;
    const c = safeV * safeS;
    const x = c * (1 - Math.abs(((safeH / 60) % 2) - 1));
    const m = safeV - c;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (safeH < 60) {
      r1 = c;
      g1 = x;
    } else if (safeH < 120) {
      r1 = x;
      g1 = c;
    } else if (safeH < 180) {
      g1 = c;
      b1 = x;
    } else if (safeH < 240) {
      g1 = x;
      b1 = c;
    } else if (safeH < 300) {
      r1 = x;
      b1 = c;
    } else {
      r1 = c;
      b1 = x;
    }
    return {
      r: Math.round((r1 + m) * 255),
      g: Math.round((g1 + m) * 255),
      b: Math.round((b1 + m) * 255)
    };
  };

  const hsvToHex = (h, s, v) => {
    const { r, g, b } = hsvToRgb(h, s, v);
    return rgbBytesToHex(r, g, b);
  };

  const hexToHsv = (hex, fallbackHue = 0) => {
    const rgb = hexToRgb(hex);
    if (!rgb) {
      return {
        h: Number.isFinite(Number(fallbackHue)) ? Number(fallbackHue) : 0,
        s: 100,
        v: 100
      };
    }
    const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
    if (hsv.s < 0.5 || hsv.v < 0.5) {
      hsv.h = Number.isFinite(Number(fallbackHue)) ? Number(fallbackHue) : 0;
    }
    return hsv;
  };

  const WHEEL_RING_STOPS = [
    { angle: 0, h: 0 },
    { angle: 45, h: 25.2 },
    { angle: 90, h: 54.1 },
    { angle: 135, h: 107.1 },
    { angle: 180, h: 170.1 },
    { angle: 225, h: 218.6 },
    { angle: 270, h: 268.7 },
    { angle: 315, h: 312.9 },
    { angle: 360, h: 360 }
  ];

  const interpolateStops = (value, fromKey, toKey) => {
    const norm = (((Number(value) || 0) % 360) + 360) % 360;
    for (let i = 0; i < WHEEL_RING_STOPS.length - 1; i += 1) {
      const a = WHEEL_RING_STOPS[i];
      const b = WHEEL_RING_STOPS[i + 1];
      if (norm >= a[fromKey] && norm <= b[fromKey]) {
        const t = (norm - a[fromKey]) / Math.max(MIN_COLOR_DELTA, b[fromKey] - a[fromKey]);
        return (a[toKey] + t * (b[toKey] - a[toKey])) % 360;
      }
    }
    return norm;
  };

  const wheelAngleToHue = (angleDeg) => interpolateStops(angleDeg, "angle", "h");
  const hueToWheelAngle = (hueDeg) => interpolateStops(hueDeg, "h", "angle");

  const getPanelPreviewRefs = (panel) => {
    let cached = panelPreviewCache.get(panel);
    if (cached && cached.chip?.isConnected !== false) return cached;
    const swatches = Array.from(panel.querySelectorAll("[data-color]")).map((el) => ({
      el,
      color: String(el.dataset.color || "").trim().toLowerCase(),
      active: null
    }));
    cached = {
      chip: panel.querySelector(".color-wheel-chip"),
      hexLabel: panel.querySelector("[data-role='editor-color-hex']"),
      swatches,
      lastHex: ""
    };
    panelPreviewCache.set(panel, cached);
    return cached;
  };

  const updateColorPanelPreview = (panel, value) => {
    if (!panel) return;
    const normalized = String(value || "#ffffff").trim().toLowerCase();
    const refs = getPanelPreviewRefs(panel);
    if (refs.lastHex === normalized) return;
    refs.lastHex = normalized;

    if (refs.chip) refs.chip.style.background = normalized;
    if (refs.hexLabel && document.activeElement !== refs.hexLabel) {
      refs.hexLabel.value = normalized;
    }
    for (let i = 0; i < refs.swatches.length; i += 1) {
      const item = refs.swatches[i];
      const isMatch = Boolean(normalized && item.color === normalized);
      if (item.active === isMatch) continue;
      item.active = isMatch;
      const swatch = item.el;
      swatch.classList.toggle("is-active", isMatch);
      swatch.classList.toggle("color-wheel-swatch--active", isMatch);
      swatch.setAttribute("aria-pressed", isMatch ? "true" : "false");
      swatch.style.boxShadow = isMatch ? "0 0 0 2px #ffffff, 0 0 0 4px #990000" : "";
      swatch.style.transform = isMatch ? "scale(1.1)" : "";
    }
  };

  window.LevitaEditorColorWheel = {
    hexToRgb,
    rgbBytesToHex,
    rgbToHsl,
    hexToHsl,
    rgbToHsv,
    hsvToRgb,
    hsvToHex,
    hexToHsv,
    wheelAngleToHue,
    hueToWheelAngle,
    updateColorPanelPreview
  };
})();
