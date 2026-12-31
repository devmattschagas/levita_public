/**
 * ============================================================================
 * Levita — Template Canônico "bible" (Bíblia ao Vivo)
 * ============================================================================
 * Renderiza versículos e referências no mesmo palco virtual canônico (1280x720)
 * usando sempre contain (sem crop em prévia) e ajuste único de texto via
 * renderSlide().
 * ============================================================================
 */
(() => {
  const renderer = window.LevitaProjectionRenderer;
  if (!renderer) return;

  const MAX_CLONE_DEPTH = 16;
  const TITLE_TOKENS = ["theme_bible_title", "bible_title", "title", "reference", "ref"];
  const VERSE_TOKENS = ["theme_bible_verse", "bible_verse", "verse", "passage", "scripture", "lyrics"];
  const LUM_CACHE_MAX = 128;
  const luminanceCache = new Map();
  // WeakMap caches parsed geometry/slots per baseSlide object without leaking replaced themes.
  const baseSlideTemplateCache = new WeakMap();

  const clone = (value, depth = 0) => {
    if (value === null || typeof value !== "object" || depth > MAX_CLONE_DEPTH) return value;
    if (Array.isArray(value)) {
      const len = value.length;
      const out = new Array(len);
      for (let i = 0; i < len; i += 1) {
        out[i] = clone(value[i], depth + 1);
      }
      return out;
    }
    const keys = Object.keys(value);
    const out = {};
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[k] = clone(value[k], depth + 1);
    }
    return out;
  };

  const buildParagraphsWithStyle = (text, baseStyle, baseAlign) => {
    const lines = String(text || "").split(/\r?\n/);
    const safeLines = lines.length ? lines : [""];
    const style = baseStyle ? { ...baseStyle } : {};
    const align = baseAlign || "ctr";
    return safeLines.map((line) => ({
      text: line,
      align,
      runs: [
        {
          type: "text",
          text: line,
          style: { ...style }
        }
      ]
    }));
  };

  const hexLuminance = (hex) => {
    const raw = String(hex || "");
    if (luminanceCache.has(raw)) return luminanceCache.get(raw);
    const clean = raw.charCodeAt(0) === 35 && raw.length === 7 ? raw.slice(1) : raw.replace("#", "").trim();
    let lum = 255;
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
    }
    if (luminanceCache.size >= LUM_CACHE_MAX) {
      luminanceCache.delete(luminanceCache.keys().next().value);
    }
    luminanceCache.set(raw, lum);
    return lum;
  };

  const isDarkSlideBackground = (slide, themeMeta) => {
    const bg = slide?.background;
    if (bg && typeof bg === "object") {
      if (bg.type === "solid" && bg.color) return hexLuminance(bg.color) < 145;
      if (bg.type === "gradient") {
        const gradColor = bg.color || bg.start || bg.stops?.[0]?.color;
        return gradColor ? hexLuminance(gradColor) < 145 : true;
      }
      if (bg.type === "image" || bg.image) return true;
    }
    if (Array.isArray(slide?.objects) && slide.objects.some((obj) => obj?.type === "image")) {
      return true;
    }
    const fallbackBg = themeMeta?.previewColors?.bgMid || themeMeta?.previewColors?.bgStart;
    if (fallbackBg) return hexLuminance(fallbackBg) < 145;
    return false;
  };

  // Fundo claro medido (themeMeta.contrastInk, ver app.js): letra clara ou sem cor
  // vira tinta escura; cores escuras escolhidas de propósito ficam.
  const applyInkToLightText = (obj, ink) => {
    if (!ink || !obj?.text || !Array.isArray(obj.text.paragraphs)) return obj;
    const isLight = (colorObj) => !colorObj?.color || hexLuminance(colorObj.color) >= 170;
    obj.text.paragraphs.forEach((paragraph) => {
      if (paragraph?.style?.color && isLight(paragraph.style.color)) {
        paragraph.style.color = { type: "solid", color: ink, alpha: 1 };
      }
      (Array.isArray(paragraph?.runs) ? paragraph.runs : []).forEach((run) => {
        if (!run || run.type === "break") return;
        run.style = run.style || {};
        if (isLight(run.style.color)) run.style.color = { type: "solid", color: ink, alpha: 1 };
      });
    });
    return obj;
  };

  const ensureReadableThemeTextColors = (obj, fallbackColor = "#f8fafc") => {
    if (!obj || !obj.text || !Array.isArray(obj.text.paragraphs)) return obj;
    obj.text.paragraphs.forEach((paragraph) => {
      if (paragraph?.style?.color?.color && hexLuminance(paragraph.style.color.color) < 145) {
        paragraph.style.color = { type: "solid", color: fallbackColor, alpha: 1 };
      }
      if (Array.isArray(paragraph?.runs)) {
        paragraph.runs.forEach((run) => {
          if (!run || run.type === "break") return;
          run.style = run.style || {};
          if (!run.style.color?.color || hexLuminance(run.style.color.color) < 145) {
            run.style.color = { type: "solid", color: fallbackColor, alpha: 1 };
          }
        });
      }
    });
    return obj;
  };

  const applyTextToObject = (obj, text) => {
    if (!obj || obj.type !== "text") return obj;
    const nextText = String(text || "");
    const baseStyle =
      obj.text?.paragraphs?.[0]?.runs?.[0]?.style ||
      obj.text?.paragraphs?.[0]?.style ||
      null;
    const baseAlign =
      obj.text?.paragraphs?.[0]?.align ||
      obj.text?.paragraphs?.[0]?.textAlign ||
      "ctr";
    obj.text = obj.text || {};
    obj.text.text = nextText;
    obj.text.paragraphs = buildParagraphsWithStyle(nextText, baseStyle, baseAlign);
    return obj;
  };

  const ensureBounds = (obj, fallback) => {
    if (!obj || typeof obj !== "object") return;
    const bounds = obj.bounds && typeof obj.bounds === "object" ? obj.bounds : {};
    const x = Number(bounds.x);
    const y = Number(bounds.y);
    const cx = Number(bounds.cx);
    const cy = Number(bounds.cy);
    const valid =
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      Number.isFinite(cx) &&
      Number.isFinite(cy) &&
      cx > 0 &&
      cy > 0;
    obj.bounds = valid
      ? { ...bounds, x, y, cx, cy }
      : { ...fallback, rot: Number(bounds.rot || 0) };
  };

  const makeFallbackTextObject = ({
    id,
    x,
    y,
    cx,
    cy,
    role,
    text,
    sizePt,
    bold = false,
    italic = false,
    color = "#f8fafc",
    z = 1
  }) => ({
    id,
    name: "Texto",
    type: "text",
    bounds: { x, y, cx, cy, rot: 0 },
    fill: null,
    line: null,
    shape: { type: "prst", name: "rect" },
    textBox: {
      lIns: 0,
      tIns: 0,
      rIns: 0,
      bIns: 0,
      anchor: "t",
      wrap: "square",
      autoFit: "shape"
    },
    text: {
      text,
      paragraphs: buildParagraphsWithStyle(
        text,
        {
          sizePt,
          font: "Inter",
          bold,
          italic,
          color: {
            type: "solid",
            color,
            alpha: 1,
            scheme: null
          }
        },
        "ctr"
      )
    },
    meta: {
      themeRole: role === "title" ? "bandText" : "text",
      textRole: role
    },
    animation: "none",
    z
  });

  const buildFallbackBibleSlide = ({ themeMeta, payload }) => {
    const reference = String(payload?.reference || "");
    const verseText = String(payload?.text || "");
    const backgroundImage = String(themeMeta?.bibliaBgImage || "").trim();
    // Temas sem slide próprio (Padrão, Eventos) usam as cores que declaram; antes
    // a Bíblia ficava sempre azul com letra branca, qualquer que fosse o tema.
    const colors = themeMeta?.previewColors || {};
    const bgColor = colors.bgMid || colors.bgStart || "#1e3a5f";
    const bandColor = colors.bandStart || "#8b0f12";
    const bandTextColor = colors.bandText || "#f8fafc";
    const textColor = colors.text || "#f8fafc";
    return {
      slideSize: { cx: 1280, cy: 720, unit: "px" },
      background: backgroundImage
        ? { type: "image", image: backgroundImage }
        : {
            type: "solid",
            color: bgColor,
            alpha: 1
          },
      objects: [
        {
          id: "theme_bible_band_fallback",
          name: "BIBLE_BAND_FALLBACK",
          type: "shape",
          bounds: { x: 0, y: 42, cx: 1280, cy: 82, rot: 0 },
          fill: {
            type: "solid",
            color: bandColor,
            alpha: 1
          },
          line: null,
          shape: { type: "prst", name: "rect" },
          z: 1,
          animation: "none"
        },
        makeFallbackTextObject({
          id: "theme_bible_title_fallback",
          x: 48,
          y: 46,
          cx: 1184,
          cy: 72,
          role: "title",
          text: reference.toUpperCase(),
          sizePt: 38,
          bold: true,
          color: bandTextColor,
          z: 2
        }),
        makeFallbackTextObject({
          id: "theme_bible_verse_fallback",
          x: 128,
          y: 178,
          cx: 1024,
          cy: 404,
          role: "verse",
          text: verseText ? `"${verseText}"` : "",
          sizePt: 34,
          italic: true,
          color: textColor,
          z: 3
        })
      ],
      plainText: [reference, verseText].filter(Boolean).join("\n")
    };
  };

  const isTextCarrier = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    if (obj.type === "text") return true;
    if (typeof obj.text === "string" && obj.text.trim().length > 0) return true;
    if (obj.text && typeof obj.text === "object") {
      if (String(obj.text.text || "").trim().length > 0) return true;
      if (
        Array.isArray(obj.text.paragraphs) &&
        obj.text.paragraphs.some((paragraph) => String(paragraph?.text || "").trim().length > 0)
      ) {
        return true;
      }
    }
    return false;
  };

  const isTextLikeObject = (obj) => {
    if (!obj || typeof obj !== "object") return false;
    if (obj.type === "text") return true;
    if (Object.prototype.hasOwnProperty.call(obj, "text")) return true;
    if (isTextCarrier(obj)) return true;
    const role = String(obj?.meta?.textRole || "").toLowerCase();
    if (role === "title" || role === "verse") return true;
    const roleHint = String(obj?.meta?.themeRole || "").toLowerCase();
    if (roleHint.includes("bandtext") || roleHint.includes("title") || roleHint.includes("verse")) {
      return true;
    }
    return false;
  };

  const resolveRole = (obj) => {
    const role = String(obj?.meta?.textRole || "").toLowerCase().trim();
    if (role) return role;
    const themeRole = String(obj?.meta?.themeRole || "").toLowerCase().trim();
    if (themeRole.includes("bandtext") || themeRole.includes("title")) return "title";
    if (themeRole.includes("verse") || themeRole.includes("lyrics") || themeRole.includes("text")) {
      return "verse";
    }
    return "";
  };

  const resolveIdentity = (obj) =>
    `${String(obj?.id || "").toLowerCase()} ${String(obj?.name || "").toLowerCase()}`;

  const normalizeTextTemplate = (source) => {
    if (!source || typeof source !== "object") return null;
    const cloned = clone(source);
    cloned.type = "text";
    if (typeof cloned.text === "string") {
      cloned.text = { text: cloned.text, paragraphs: [] };
    } else if (!cloned.text || typeof cloned.text !== "object") {
      cloned.text = { text: "", paragraphs: [] };
    }
    if (!Array.isArray(cloned.text.paragraphs)) {
      cloned.text.paragraphs = [];
    }
    return cloned;
  };

  const getCompiledBibleTemplate = (baseSlide) => {
    const cached = baseSlideTemplateCache.get(baseSlide);
    if (cached) return cached;

    const rawObjects = Array.isArray(baseSlide.objects) ? baseSlide.objects : [];
    const textIndices = [];
    let maxZ = 0;
    const staticObjects = [];
    let hasImageObject = false;

    for (let i = 0; i < rawObjects.length; i += 1) {
      const obj = rawObjects[i];
      if (!obj) continue;
      if (obj.type === "image") hasImageObject = true;
      const z = Number(obj.z);
      if (Number.isFinite(z) && z > maxZ) maxZ = z;
      if (isTextCarrier(obj)) textIndices.push(i);
      if (!isTextLikeObject(obj)) staticObjects.push(obj);
    }

    const findTextSource = (wantedRole, tokens) => {
      const exact = textIndices.find((index) => resolveRole(rawObjects[index]) === wantedRole);
      if (typeof exact === "number") return rawObjects[exact];
      const byMeta = textIndices.find((index) => {
        const roleText = `${String(rawObjects[index]?.meta?.textRole || "").toLowerCase()} ${String(
          rawObjects[index]?.meta?.themeRole || ""
        ).toLowerCase()}`;
        return tokens.some((token) => roleText.includes(token));
      });
      if (typeof byMeta === "number") return rawObjects[byMeta];
      const byIdentity = textIndices.find((index) => {
        const identity = resolveIdentity(rawObjects[index]);
        return tokens.some((token) => identity.includes(token));
      });
      if (typeof byIdentity === "number") return rawObjects[byIdentity];
      const topMost = textIndices
        .map((index) => rawObjects[index])
        .filter(Boolean)
        .sort((a, b) => {
          const ay = Number(a?.bounds?.y || 0);
          const by = Number(b?.bounds?.y || 0);
          if (ay !== by) return ay - by;
          return Number(a?.bounds?.x || 0) - Number(b?.bounds?.x || 0);
        });
      if (wantedRole === "title") return topMost[0] || null;
      if (wantedRole === "verse") {
        const nonTitle = topMost.slice(1);
        if (nonTitle.length) {
          return nonTitle.sort((a, b) => {
            const aa = Number(a?.bounds?.cx || 0) * Number(a?.bounds?.cy || 0);
            const bb = Number(b?.bounds?.cx || 0) * Number(b?.bounds?.cy || 0);
            return bb - aa;
          })[0];
        }
        return topMost[0] || null;
      }
      return topMost[0] || null;
    };

    const titleRaw = textIndices.length ? findTextSource("title", TITLE_TOKENS) : null;
    const verseCandidate = textIndices.length ? findTextSource("verse", VERSE_TOKENS) : null;
    const verseRaw =
      verseCandidate && resolveIdentity(verseCandidate) !== resolveIdentity(titleRaw)
        ? verseCandidate
        : null;

    const compiled = {
      staticObjects,
      titleTemplate: normalizeTextTemplate(titleRaw),
      verseTemplate: normalizeTextTemplate(verseRaw),
      maxZ,
      hasImageObject,
      hasText: textIndices.length > 0
    };
    baseSlideTemplateCache.set(baseSlide, compiled);
    return compiled;
  };

  const buildThemedBibleSlide = ({ themeMeta, payload }) => {
    if (!themeMeta || !Array.isArray(themeMeta.bibliaSlides) || !themeMeta.bibliaSlides.length) {
      return buildFallbackBibleSlide({ themeMeta, payload });
    }
    const baseSlide = themeMeta.bibliaSlides[0];
    if (!baseSlide) return buildFallbackBibleSlide({ themeMeta, payload });

    const compiled = getCompiledBibleTemplate(baseSlide);
    const background = baseSlide.background || (themeMeta.bibliaBgImage
      ? { type: "image", image: themeMeta.bibliaBgImage }
      : null);
    const reference = String(payload?.reference || "");
    const verseText = String(payload?.text || "");
    const themed = {
      ...baseSlide,
      background,
      objects: compiled.staticObjects.slice(),
      plainText: [reference, verseText].filter(Boolean).join("\n")
    };

    if (!compiled.hasText) {
      themed.objects = Array.isArray(baseSlide.objects) ? baseSlide.objects.slice() : [];
      themed.objects.push(
        makeFallbackTextObject({
          id: "theme_bible_title",
          x: 64,
          y: 40,
          cx: 1152,
          cy: 84,
          role: "title",
          text: reference.toUpperCase(),
          sizePt: 40,
          bold: true,
          z: compiled.maxZ + 1
        }),
        makeFallbackTextObject({
          id: "theme_bible_verse",
          x: 128,
          y: 170,
          cx: 1024,
          cy: 430,
          role: "verse",
          text: verseText ? `"${verseText}"` : "",
          sizePt: 34,
          italic: true,
          z: compiled.maxZ + 2
        })
      );
      return themed;
    }

    let titleObj = compiled.titleTemplate
      ? clone(compiled.titleTemplate)
      : makeFallbackTextObject({
          id: "theme_bible_title",
          x: 64,
          y: 40,
          cx: 1152,
          cy: 84,
          role: "title",
          text: reference.toUpperCase(),
          sizePt: 40,
          bold: true,
          z: compiled.maxZ + 1
        });

    let verseObj = compiled.verseTemplate
      ? clone(compiled.verseTemplate)
      : makeFallbackTextObject({
          id: "theme_bible_verse",
          x: 128,
          y: 170,
          cx: 1024,
          cy: 430,
          role: "verse",
          text: verseText ? `"${verseText}"` : "",
          sizePt: 34,
          italic: true,
          z: compiled.maxZ + 2
        });

    ensureBounds(titleObj, { x: 64, y: 40, cx: 1152, cy: 84 });
    ensureBounds(verseObj, { x: 128, y: 170, cx: 1024, cy: 430 });

    if (!Number.isFinite(Number(titleObj.z))) {
      titleObj.z = compiled.maxZ + 1;
    }
    if (!Number.isFinite(Number(verseObj.z))) {
      verseObj.z = Math.max(compiled.maxZ + 2, Number(titleObj.z || 0) + 1);
    }

    titleObj.id = "theme_bible_title_dynamic";
    titleObj.name = "BIBLE_TITLE_DYNAMIC";
    titleObj.meta = {
      ...(titleObj.meta || {}),
      textRole: "title",
      themeRole: titleObj?.meta?.themeRole || "bandText"
    };
    verseObj.id = "theme_bible_verse_dynamic";
    verseObj.name = "BIBLE_VERSE_DYNAMIC";
    verseObj.meta = {
      ...(verseObj.meta || {}),
      textRole: "verse",
      themeRole: verseObj?.meta?.themeRole || "text"
    };

    titleObj = applyTextToObject(titleObj, reference.toUpperCase());
    verseObj = applyTextToObject(verseObj, verseText ? `"${verseText}"` : "");
    const bibleInk = themeMeta?.contrastInk?.biblia || null;
    if (bibleInk) {
      applyInkToLightText(titleObj, bibleInk.title);
      applyInkToLightText(verseObj, bibleInk.text);
    } else if (compiled.hasImageObject || isDarkSlideBackground(themed, themeMeta)) {
      ensureReadableThemeTextColors(titleObj, "#ffeea3");
      ensureReadableThemeTextColors(verseObj, "#f8fafc");
    }
    titleObj.fill = null;
    verseObj.fill = null;
    titleObj.animation = "none";
    verseObj.animation = "none";

    themed.objects.push(titleObj, verseObj);
    return themed;
  };

  renderer.registerTemplate("bible", {
    render({ container, payload, helpers }) {
      if (!container) return null;
      const forceFallback = Boolean(payload?.forceBibleFallback);
      const themedSlide = forceFallback
        ? buildFallbackBibleSlide({ themeMeta: payload?.themeMeta, payload })
        : buildThemedBibleSlide({ themeMeta: payload?.themeMeta, payload });
      const renderSlideSize = helpers.resolveCanonicalSlideSize(
        themedSlide,
        payload?.themeMeta?.slideSize || payload?.slideSize
      );
      return helpers.renderSlide({
        container,
        slide: themedSlide,
        slideSize: renderSlideSize,
        assetBase: payload?.themeMeta?.assetBase || payload?.themeMeta?.basePath || payload?.assetBase || "",
        animationIndex: payload?.animationIndex
      });
    }
  });
})();
