/**
 * ============================================================================
 * Levita — Template "slide" (Slides PPTX / Editor / Personalizado)
 * ============================================================================
 * Delega diretamente ao renderSlide do palco virtual canônico (1280x720)
 * garantindo 100% de paridade entre Editor, Prévia e Projetor.
 * ============================================================================
 */
(() => {
  const renderer = window.LevitaProjectionRenderer;
  if (!renderer) return;

  renderer.registerTemplate("slide", {
    render({ container, payload, helpers, options }) {
      if (!payload) return null;
      return helpers.renderSlide({
        container,
        slide: payload.slide,
        slideSize: payload.slideSize,
        assetBase: payload.assetBase,
        animationIndex: payload.animationIndex,
        animationFinished: Boolean(payload.animationFinished),
        marker: "",
        suppressRepeatBadge: true,
        staticPreview: Boolean(options?.staticPreview),
        forceClickAnimations: Boolean(payload.forceClickAnimations)
      });
    }
  });
})();
