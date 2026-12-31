(() => {
  "use strict";
  // Escala responsiva da interface de controle/editor para 1280x720, 1366x768, 1080p, 1440p e 4K.
  // Intencionalmente NÃO carregado em projection.html (que usa o palco virtual 1280x720 com CSS scale()).
  const BASE_WIDTH = 1440;
  const BASE_HEIGHT = 900;
  const MIN_FONT_PX = 14;
  const MAX_FONT_PX = 18;
  const root = document.documentElement;
  let rafId = 0;
  let lastFontSize = -1;
  let lastScale = "";
  let lastCompact = null;

  const applyScale = () => {
    rafId = 0;
    const w = Math.max(320, window.innerWidth || BASE_WIDTH);
    const h = Math.max(320, window.innerHeight || BASE_HEIGHT);
    const rawRatio = Math.min(w / BASE_WIDTH, h / BASE_HEIGHT);
    const clampedScale = Math.max(0.875, Math.min(1.125, rawRatio));
    const fontSize = Math.max(MIN_FONT_PX, Math.min(MAX_FONT_PX, Math.round(16 * clampedScale)));
    const scaleStr = clampedScale.toFixed(3);
    // Só ativa modo compacto em telas realmente pequenas (<1024x600), preservando o respiro da v0.7 em notebooks 1366x768.
    const compact = w < 1024 || h < 600;
    if (fontSize !== lastFontSize) {
      lastFontSize = fontSize;
      root.style.fontSize = `${fontSize}px`;
    }
    if (scaleStr !== lastScale) {
      lastScale = scaleStr;
      root.style.setProperty("--ui-scale", scaleStr);
    }
    if (compact !== lastCompact) {
      lastCompact = compact;
      root.classList.toggle("viewport-compact", compact);
    }
  };

  const schedule = () => {
    if (rafId) return;
    rafId = window.requestAnimationFrame(applyScale);
  };
  window.addEventListener("resize", schedule, { passive: true });
  window.addEventListener("DOMContentLoaded", applyScale, { once: true });
  applyScale();
})();
