/**
 * ============================================================================
 * Levita — Template Canônico "levita" (Letra Limpa com Tema)
 * ============================================================================
 * Converte qualquer slide de louvor em um SlideSpec canônico 1280x720 e o
 * renderiza pelo mesmo renderSlide() do palco virtual, preservando marcadores
 * de repetição (BIS, 2X, 3X, CORO, FINAL) e evitando o bug de escala EMU.
 * ============================================================================
 */
(() => {
  const renderer = window.LevitaProjectionRenderer;
  if (!renderer) return;

  const MAX_CLONE_DEPTH = 16;
  const LUM_CACHE_MAX = 128;
  const HEX_BW_RE = /^#(?:000(?:000)?|fff(?:fff)?)$/i;
  const NAV_ROLE_SET = new Set(["nav", "decoration"]);
  const luminanceCache = new Map();

  // Bounded structural clone replaces JSON.parse(JSON.stringify(...)) on slide hot paths.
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

  const stripUndefined = (obj) => {
    if (!obj || typeof obj !== "object") return {};
    const out = {};
    Object.keys(obj).forEach((key) => {
      if (obj[key] !== undefined) {
        out[key] = obj[key];
      }
    });
    return out;
  };

  const buildParagraphsWithStyle = (text, baseStyle, baseAlign) => {
    const lines = String(text || "").split(/\r?\n/);
    const safeLines = lines.length ? lines : [""];
    const style = stripUndefined(baseStyle);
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

  const mergeParagraphStyles = (paragraphs, baseStyle, baseAlign) => {
    const safeParagraphs = Array.isArray(paragraphs) ? paragraphs : [];
    const styleBase = stripUndefined(baseStyle);
    return safeParagraphs.map((paragraph) => {
      const paraStyle = stripUndefined(paragraph?.style);
      const mergedParaStyle = { ...styleBase, ...paraStyle };
      const runs = Array.isArray(paragraph?.runs) ? paragraph.runs : [];
      const mergedRuns = runs.length
        ? runs.map((run) => {
            if (run?.type === "break") return { type: "break" };
            const runStyle = stripUndefined(run?.style);
            return {
              ...run,
              // A cor de uma marca do louvor tem prioridade sobre o contraste
              // automático do tema, inclusive para as marcas [branco] e [preto].
              sourceColor: Boolean(runStyle.color || paraStyle.color),
              style: { ...styleBase, ...paraStyle, ...runStyle }
            };
          })
        : [];
      // O cabeçalho do coro precisa de respiro mesmo em fontes cuja
      // caixa de acentos é maior do que o entrelinhamento padrão.
      const heading = /^(?:coro|refrão|chorus|estribillo|припев)\s*:?$/iu.test(
        runs.map(run => run.text || "").join("").trim()
      );
      return {
        ...paragraph,
        ...(heading && !paragraph?.spaceAfter ? { spaceAfter: { type: "pct", value: 16000 } } : {}),
        align: paragraph?.align || baseAlign || "ctr",
        style: mergedParaStyle,
        runs: mergedRuns
      };
    });
  };

  // No PPTX o preto/branco de base acompanha o tema. As demais cores são
  // destaques do louvor. No formato compacto só há cor onde a regra ou a marca a definiu.
  const withThemeDefaults = (paragraphs) => {
    const adapt = (style) => {
      const { color, font, sizePt, ...rest } = style || {};
      const hex = String(color?.color || color || "");
      if (hex && !HEX_BW_RE.test(hex)) rest.color = color;
      return rest;
    };
    return paragraphs?.map(p => ({
      ...p,
      align: undefined,
      lineSpacing: null,
      spaceBefore: null,
      spaceAfter: null,
      style: adapt(p.style),
      runs: p.runs?.map(run => run.type === "break" ? run : { ...run, style: adapt(run.style) })
    }));
  };

  // Cores declaradas pelo tema (as mesmas usadas nas miniaturas de Ajustes).
  const getThemePalette = (themeMeta) => {
    const c = themeMeta?.previewColors || {};
    return {
      bg: c.bgMid || c.bgStart || "#10253f",
      band: c.bandStart || "#8b0f12",
      bandText: c.bandText || "#ffeea3",
      text: c.text || "#f8fafc"
    };
  };

  const firstTextStyle = obj => obj.text?.paragraphs?.[0]?.runs?.[0]?.style || obj.text?.paragraphs?.[0]?.style;

  const applyTextToObject = (obj, text, richParagraphs = null, alignOverride = null) => {
    if (!obj || obj.type !== "text") return obj;
    const nextText = String(text || "");
    const baseStyle = firstTextStyle(obj);
    const baseAlign =
      alignOverride ||
      obj.text?.paragraphs?.[0]?.align ||
      obj.text?.paragraphs?.[0]?.textAlign ||
      "ctr";
    obj.text = obj.text || {};
    obj.text.text = nextText;
    if (Array.isArray(richParagraphs) && richParagraphs.length) {
      obj.text.paragraphs = mergeParagraphStyles(richParagraphs, baseStyle, baseAlign);
    } else {
      obj.text.paragraphs = buildParagraphsWithStyle(nextText, baseStyle, baseAlign);
    }
    return obj;
  };

  const isNavObject = (obj) =>
    Boolean(obj) &&
    [obj.role, obj.textRole, obj.meta?.role, obj.meta?.textRole, obj.meta?.themeRole]
      .some((value) => NAV_ROLE_SET.has(String(value || "").toLowerCase().trim()));

  const isThemeChromeObject = (obj) => {
    const tr = String(obj?.meta?.themeRole || obj?.themeRole || "").toLowerCase().trim();
    return tr === "bg" || tr === "band";
  };

  const hasVisibleObjectText = (obj) =>
    Boolean(obj?.meta?.timer) ||
    Boolean(String(obj?.text?.text || obj?.plainText || "").trim()) ||
    (Array.isArray(obj?.text?.paragraphs) &&
      obj.text.paragraphs.some(
        (p) =>
          Boolean(String(p?.text || "").trim()) ||
          (Array.isArray(p?.runs) && p.runs.some((r) => Boolean(String(r?.text || "").trim())))
      ));

  const scaleBoundsToTarget = (bounds, srcSize, dstSize) => {
    if (!bounds) return bounds;
    const sx = srcSize?.cx > 0 && dstSize?.cx > 0 ? dstSize.cx / srcSize.cx : 1;
    const sy = srcSize?.cy > 0 && dstSize?.cy > 0 ? dstSize.cy / srcSize.cy : 1;
    if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) {
      return clone(bounds);
    }
    return {
      ...clone(bounds),
      x: Math.round((Number(bounds.x) || 0) * sx),
      y: Math.round((Number(bounds.y) || 0) * sy),
      cx: Math.round((Number(bounds.cx) || 0) * sx),
      cy: Math.round((Number(bounds.cy) || 0) * sy)
    };
  };

  const scaleTextBoxToTarget = (srcBox, dstBox, srcSize, dstSize) => {
    if (!srcBox) return dstBox ? clone(dstBox) : undefined;
    const sx = srcSize?.cx > 0 && dstSize?.cx > 0 ? dstSize.cx / srcSize.cx : 1;
    const sy = srcSize?.cy > 0 && dstSize?.cy > 0 ? dstSize.cy / srcSize.cy : 1;
    const base = dstBox ? clone(dstBox) : {};
    const next = { ...base };
    if (srcBox.anchor) next.anchor = srcBox.anchor;
    if (srcBox.wrap) next.wrap = srcBox.wrap;
    if (srcBox.autoFit) next.autoFit = srcBox.autoFit;
    if (typeof srcBox.lIns === "number") next.lIns = Math.round(srcBox.lIns * sx);
    if (typeof srcBox.rIns === "number") next.rIns = Math.round(srcBox.rIns * sx);
    if (typeof srcBox.tIns === "number") next.tIns = Math.round(srcBox.tIns * sy);
    if (typeof srcBox.bIns === "number") next.bIns = Math.round(srcBox.bIns * sy);
    return next;
  };

  const applyMatchedSourceToTargetObject = ({
    targetObj,
    srcObj,
    fallbackText,
    richParagraphs,
    srcSize,
    dstSize,
    allowParagraphOverride,
    keepLayout = false
  }) => {
    if (!targetObj) return targetObj;
    if (srcObj && keepLayout) {
      if (srcObj.id) targetObj.id = String(srcObj.id);
      if (srcObj.bounds && Number(srcObj.bounds.cx) > 0 && Number(srcObj.bounds.cy) > 0) {
        targetObj.bounds = scaleBoundsToTarget(srcObj.bounds, srcSize, dstSize);
      }
      if (Number.isFinite(Number(srcObj.z))) {
        targetObj.z = Number(srcObj.z);
      }
      if (srcObj.textBox) {
        targetObj.textBox = scaleTextBoxToTarget(srcObj.textBox, srcObj.textBox, srcSize, dstSize);
      }
      if (Array.isArray(srcObj.animations)) {
        targetObj.animations = clone(srcObj.animations);
      }
      if (srcObj.animation) {
        targetObj.animation = clone(srcObj.animation);
      }
      if (srcObj.meta) {
        targetObj.meta = {
          ...(targetObj.meta || {}),
          ...(srcObj.meta.userEdited ? { userEdited: true } : {}),
          ...(typeof srcObj.meta.uppercase === "boolean" ? { uppercase: srcObj.meta.uppercase } : {})
        };
      }
    } else if (srcObj && Array.isArray(srcObj.animations) && srcObj.animations.length) {
      targetObj.animations = clone(srcObj.animations);
      if (srcObj.animation) {
        targetObj.animation = clone(srcObj.animation);
      }
    }

    // As animações do PPTX apontam para índices de parágrafo. Não filtrar
    // linhas vazias nem deslocar seus alvos durante a conversão para o tema.
    const hasRanges = Array.isArray(srcObj?.animations) && srcObj.animations.some(anim => anim.paragraphRange);
    const srcParagraphs =
      allowParagraphOverride &&
      (keepLayout || hasRanges || srcObj?.meta?.userEdited) &&
      Array.isArray(srcObj?.text?.paragraphs) &&
      srcObj.text.paragraphs.length
        ? clone(srcObj.text.paragraphs)
        : null;
    if (srcParagraphs) {
      const nextText = String(srcObj?.text?.text ?? fallbackText ?? "");
      return applyTextToObject(
        targetObj,
        nextText,
        withThemeDefaults(srcParagraphs),
        keepLayout ? srcObj?.text?.align : null
      );
    }
    return applyTextToObject(
      targetObj,
      fallbackText,
      !srcObj?.bounds ? richParagraphs : withThemeDefaults(richParagraphs)
    );
  };

  const getSongTitle = (payload) => {
    const songTitle = payload?.song?.title ? String(payload.song.title) : "Louvor";
    const songCode = payload?.song?.code ? String(payload.song.code) : "";
    return songCode && songCode !== "N/D" ? `${songCode} - ${songTitle}` : songTitle;
  };

  const shouldShowTitle = (payload) =>
    typeof payload?.showTitle === "boolean" ? payload.showTitle : Number(payload?.slideIndex || 0) === 0;

  // A posição horizontal pertence ao tema. A posição vertical é medida
  // pelo renderizador depois que a letra assume a fonte e a caixa do tema.
  const placeThemeRepeats = (slide, lyrics, repeats, objects, size, ink) => {
    const box = lyrics.bounds;
    const tracks = [];
    const pairs = [];
    for (const repeat of [...repeats].sort((a, b) => (a.end - a.start) - (b.end - b.start))) {
      const label = objects.find(o => String(o.id) === repeat.markerId);
      const brace = objects.find(o => String(o.id) === repeat.braceId);
      if (!label || !brace) continue;
      let track = tracks.findIndex(group => group.every(r => r.end < repeat.start || r.start > repeat.end));
      if (track < 0) track = tracks.push([]) - 1;
      tracks[track].push(repeat);
      pairs.push({ repeat, label, brace, track });
    }
    if (!pairs.length) return;
    const right = Math.min(size.cx * .975, box.x + box.cx + size.cx * .055);
    const width = Math.min(size.cx * .1, box.cx * .39 / tracks.length);
    box.cx = Math.min(box.cx, right - box.x - width * tracks.length - size.cx * .01);
    const color = { type: "solid", color: ink || "#ffff66", alpha: 1 };
    const scale = size.cy / 720;
    const z = Math.max(...slide.objects.map(o => o.z || 0)) + 1;
    pairs.forEach(({ repeat, label, brace, track }, i) => {
      const x = right - (tracks.length - track) * width;
      const braceId = "levita-key-" + i;
      const markerId = "levita-repeat-" + i;
      const range = { start: repeat.start, end: repeat.end, braceId };
      const text = label.repeat || label.text?.text || (repeat.count === 2 ? "BIS" : repeat.count + "X");
      const style = { font: firstTextStyle(lyrics)?.font || "Inter", bold: true, sizePt: 26, color };
      slide.objects.push({
        id: braceId, type: "shape", z, shape: { type: "prst", name: "rightBrace" },
        line: { width: Math.max(1, 3 * scale), fill: color },
        bounds: { x, y: box.y, cx: width * .26, cy: box.cy }
      }, {
        id: markerId, type: "text", role: "repeat", repeat: text, z,
        meta: { textRole: "marker", repeatRange: range },
        textBox: { anchor: "ctr", wrap: "none", lIns: 0, rIns: 0, tIns: 0, bIns: 0 },
        bounds: { x: x + width * .28, y: box.y, cx: width * .72, cy: 60 * scale },
        text: { text, paragraphs: buildParagraphsWithStyle(text, style, "ctr") }
      });
    });
  };

  const applySourceObjectsToLevitaSlide = ({
    targetSlide,
    payload,
    data,
    helpers,
    isTitleObject,
    themeMeta
  }) => {
    const sourceSlide = payload?.slide || null;
    const sourceObjects = Array.isArray(sourceSlide?.objects) ? sourceSlide.objects : [];
    const showTitle = shouldShowTitle(payload);
    const titleText = getSongTitle(payload);
    const marker = data?.marker || "";
    const repeats = data?.repeats?.filter(r => r.braceId) || [];
    const repeatIds = new Set(repeats.flatMap(r => [r.braceId, r.markerId]));

    const srcTitleObj = sourceObjects.find((obj) => isTitleObject(obj)) || null;
    const isRepeatObject = helpers.isLevitaRepeatObject;
    const hasSourceMarker = sourceObjects.some(isRepeatObject);
    const srcNonTitleTextObjs = sourceObjects.filter(
      (obj) =>
        obj?.type === "text" &&
        !isTitleObject(obj) &&
        !isNavObject(obj) &&
        !isRepeatObject(obj) &&
        !obj?.meta?.timer && hasVisibleObjectText(obj)
    );
    const srcLyricsObj =
      srcNonTitleTextObjs.find((obj) => {
        const role = String(obj?.meta?.textRole || obj?.meta?.themeRole || obj?.meta?.role || "").toLowerCase();
        return role.includes("lyrics") || role.includes("text") || role.includes("final");
      }) ||
      srcNonTitleTextObjs[0] ||
      null;

    const sourceSize = payload?.slideSize || sourceSlide?.slideSize;
    const onStage = ({ bounds: b }) => !b || !sourceSize ||
      (b.x + b.cx > 0 && b.y + b.cy > 0 && b.x < sourceSize.cx && b.y < sourceSize.cy);
    // Ex.: CORO e versos em caixas separadas no PowerPoint. O tema usa
    // uma única área para a letra. Manter a ordem visual sem sobrepor caixas.
    const joinLyrics = srcNonTitleTextObjs.length > 1 &&
      srcNonTitleTextObjs.every(obj => onStage(obj) && !obj.animations?.length &&
        (!obj.animation || obj.animation === "none") && obj.text?.paragraphs?.length);
    // Uma caixa animada pode até começar fora da tela. Se há mais de uma,
    // preservar as posições relativas de todas, inclusive a primeira.
    const keepLayout = !joinLyrics && srcNonTitleTextObjs.length > 1 &&
      srcNonTitleTextObjs.every(obj => obj.bounds?.cx > 0 && obj.bounds?.cy > 0);
    // No modo Levita usar o fundo do tema. A arte do PPTX continua no
    // Slide Original. Manter elementos acrescentados no editor e ilustrações
    // animadas que fazem parte da sequência do louvor.
    const useThemeBackground = Boolean(srcLyricsObj);
    const hasMovingLabels = useThemeBackground && sourceObjects.some(obj =>
      obj?.meta?.textRole === "decoration" && obj.animations?.length
    );
    const extraSourceObjects = sourceObjects.filter((obj) => {
      if (joinLyrics && srcNonTitleTextObjs.includes(obj)) return false;
      if (!obj || repeatIds.has(String(obj.id))) return false;
      if (obj === srcTitleObj || obj === srcLyricsObj) return false;
      if (obj.meta?.textRole === "decoration") return Boolean(obj.animations?.length);
      if (useThemeBackground && obj.type !== "text" && !obj.animations?.length) {
        const fullScreen = obj.bounds?.cx >= sourceSize?.cx * 0.9 && obj.bounds?.cy >= sourceSize?.cy * 0.9;
        if (fullScreen || (!obj.meta?.userEdited && sourceSize?.cx > 10000)) return false;
      }
      if (isTitleObject(obj) || isNavObject(obj) || isThemeChromeObject(obj)) return false;
      if (
        obj.type === "text" &&
        !hasVisibleObjectText(obj) &&
        !obj.meta?.userEdited &&
        !obj.fill &&
        !obj.line
      ) {
        return false;
      }
      return (
        obj.type === "shape" ||
        obj.type === "image" ||
        obj.role === "repeat" ||
        obj.type === "text" ||
        Boolean(obj.shape) ||
        Boolean(obj.meta?.userEdited)
      );
    });

    const hasExtraTextObjs = extraSourceObjects.some((obj) =>
      obj?.type === "text" && !obj?.meta?.timer && !isRepeatObject(obj) && !isNavObject(obj)
    );
    let lyricsText = data?.text || "";
    let lyricsRichParagraphs = data?.richParagraphs || null;
    if (!keepLayout && hasExtraTextObjs && srcLyricsObj && typeof helpers?.getLevitaSlideData === "function") {
      const primaryData = helpers.getLevitaSlideData({
        ...sourceSlide,
        plainText: "",
        objects: [srcLyricsObj]
      });
      lyricsText = primaryData?.text || lyricsText;
      lyricsRichParagraphs = primaryData?.richParagraphs || lyricsRichParagraphs;
    }

    const srcSize =
      helpers?.resolveCanonicalSlideSize
        ? helpers.resolveCanonicalSlideSize(sourceSlide, payload?.slideSize || { cx: 1280, cy: 720, unit: "px" })
        : (sourceSlide?.slideSize || { cx: 1280, cy: 720, unit: "px" });
    const dstSize =
      helpers?.resolveCanonicalSlideSize
        ? helpers.resolveCanonicalSlideSize(targetSlide, themeMeta?.slideSize || { cx: 1280, cy: 720, unit: "px" })
        : (targetSlide?.slideSize || { cx: 1280, cy: 720, unit: "px" });

    let matchedLyrics = null;
    let lyricsStyle;
    targetSlide.objects = (targetSlide.objects || [])
      .filter((obj) => (showTitle || !isTitleObject(obj)) && !(hasSourceMarker && isRepeatObject(obj)))
      .map((obj) => {
        if (obj.type !== "text") return obj;
        const role = String(obj?.meta?.textRole || obj?.meta?.themeRole || "").toLowerCase();
        if (isTitleObject(obj)) {
          return applyMatchedSourceToTargetObject({
            targetObj: obj,
            srcObj: srcTitleObj,
            fallbackText: srcTitleObj?.text?.text || titleText,
            richParagraphs: null,
            srcSize,
            dstSize,
            allowParagraphOverride: Boolean(srcTitleObj?.meta?.userEdited)
          });
        }
        if (role.includes("marker")) {
          return applyTextToObject(obj, marker);
        }
        if (role.includes("lyrics") || role.includes("text") || role.includes("final") || (!role && !matchedLyrics)) {
          matchedLyrics = obj;
          lyricsStyle = firstTextStyle(obj);
          return applyMatchedSourceToTargetObject({
            targetObj: obj,
            srcObj: srcLyricsObj,
            fallbackText: lyricsText,
            richParagraphs: lyricsRichParagraphs,
            srcSize,
            dstSize,
            keepLayout,
            allowParagraphOverride: true
          });
        }
        return obj;
      });

    if (extraSourceObjects.length) {
      const existingIds = new Set(
        targetSlide.objects.map((o) => String(o?.id || "")).filter(Boolean)
      );
      let nextZ = targetSlide.objects.reduce(
        (maxZ, o) => Math.max(maxZ, Number(o?.z) || 0),
        0
      ) + 1;
      extraSourceObjects.forEach((extraObj) => {
        if (extraObj.id && existingIds.has(String(extraObj.id))) return;
        const clonedExtra = clone(extraObj);
        // As palavras e figuras pequenas que atravessam a tela devem
        // continuar atrás dos versos, mesmo se o tema mudou a altura deles.
        if (hasMovingLabels && !extraObj.meta?.userEdited && extraObj.animations?.length &&
            (extraObj.meta?.textRole === "decoration" || (extraObj.type !== "text" &&
              extraObj.bounds?.cx < srcSize.cx * 0.3 && extraObj.bounds.cy < srcSize.cy * 0.3))) {
          clonedExtra.z = 0;
          clonedExtra.meta = { ...clonedExtra.meta, themeRole: "animated-background" };
        }
        if (keepLayout && !extraObj.meta?.userEdited && srcNonTitleTextObjs.includes(extraObj) &&
            extraObj.text?.paragraphs?.length) {
          clonedExtra.text.paragraphs = mergeParagraphStyles(
            withThemeDefaults(extraObj.text.paragraphs), lyricsStyle, extraObj.text.align
          );
        }
        if (clonedExtra.bounds) {
          clonedExtra.bounds = scaleBoundsToTarget(clonedExtra.bounds, srcSize, dstSize);
        }
        if (clonedExtra.type === "text" && clonedExtra.textBox) {
          clonedExtra.textBox = scaleTextBoxToTarget(clonedExtra.textBox, clonedExtra.textBox, srcSize, dstSize);
        }
        if (!Number.isFinite(Number(clonedExtra.z))) {
          clonedExtra.z = nextZ;
          nextZ += 1;
        }
        if (clonedExtra.id) existingIds.add(String(clonedExtra.id));
        targetSlide.objects.push(clonedExtra);
      });
    }

    targetSlide.objects.sort((a, b) => (Number(a?.z) || 0) - (Number(b?.z) || 0));

    if (sourceSlide?.transition && !targetSlide.transition) {
      targetSlide.transition = clone(sourceSlide.transition);
    }

    const louvorInk = themeMeta?.contrastInk?.louvor || null;
    if (louvorInk) {
      targetSlide.objects.forEach((obj) => {
        if (obj?.type !== "text" || obj?.meta?.userEdited) return;
        applyInkToLightText(obj, isTitleObject(obj) ? louvorInk.title : louvorInk.text);
      });
    } else if (isDarkSlideBackground(targetSlide, themeMeta)) {
      targetSlide.objects.forEach((obj) => {
        if (obj?.type !== "text") return;
        ensureLightTitleColors(obj, isTitleObject(obj) ? "#ffeea3" : "#f8fafc");
      });
    }

    if (repeats.length && matchedLyrics?.bounds) {
      placeThemeRepeats(targetSlide, matchedLyrics, repeats, sourceObjects, dstSize, louvorInk?.text);
    }
    targetSlide.repeatMarker = marker;
    return targetSlide;
  };

  const buildFallbackLevitaSlide = ({ payload, data, helpers, isTitleObject }) => {
    const titleText = getSongTitle(payload);
    const showTitle = shouldShowTitle(payload);
    const textValue = data?.text || "";
    const marker = data?.marker || "";
    const palette = getThemePalette(payload?.themeMeta);

    const objects = [];
    if (showTitle) {
      objects.push(
        {
          id: "levita_fallback_band",
          type: "shape",
          bounds: { x: 0, y: 36, cx: 1280, cy: 76, rot: 0 },
          fill: { type: "solid", color: palette.band, alpha: 1 },
          shape: { type: "prst", name: "rect" },
          z: 1
        },
        {
          id: "levita_fallback_title",
          type: "text",
          bounds: { x: 48, y: 40, cx: 1184, cy: 68, rot: 0 },
          textBox: { lIns: 0, rIns: 0, tIns: 0, bIns: 0, anchor: "ctr", wrap: "square" },
          text: {
            text: titleText.toUpperCase(),
            paragraphs: buildParagraphsWithStyle(
              titleText.toUpperCase(),
              {
                sizePt: 30,
                font: "Inter",
                bold: true,
                color: { type: "solid", color: palette.bandText, alpha: 1 }
              },
              "ctr"
            )
          },
          meta: { textRole: "title", uppercase: true },
          z: 2
        }
      );
    }

    objects.push({
      id: "levita_fallback_lyrics",
      type: "text",
      bounds: showTitle
        ? { x: 96, y: 152, cx: 1088, cy: 500, rot: 0 }
        : { x: 96, y: 80, cx: 1088, cy: 560, rot: 0 },
      textBox: { lIns: 0, rIns: 0, tIns: 0, bIns: 0, anchor: "ctr", wrap: "square" },
      text: {
        text: textValue,
        // A primeira linha pode ser um aviso colorido. O estilo de base
        // deve vir da paleta antes de aplicar os trechos de cada verso.
        paragraphs: buildParagraphsWithStyle("", {
          sizePt: 40,
          font: "Inter",
          bold: true,
          color: { type: "solid", color: palette.text, alpha: 1 }
        }, "ctr")
      },
      meta: { textRole: "lyrics", uppercase: true },
      z: 3
    });

    const fallbackSlide = {
      slideSize: { cx: 1280, cy: 720, unit: "px" },
      background: payload?.themeMeta?.louvorBgImage
        ? { type: "image", image: payload.themeMeta.louvorBgImage }
        : { type: "solid", color: palette.bg, alpha: 1 },
      objects,
      repeatMarker: marker,
      plainText: textValue
    };
    return applySourceObjectsToLevitaSlide({
      targetSlide: fallbackSlide,
      payload,
      data,
      helpers,
      isTitleObject,
      themeMeta: payload.themeMeta
    });
  };

  const buildThemedLevitaSlide = ({ themeMeta, payload, data, helpers, isTitleObject }) => {
    if (!themeMeta || !Array.isArray(themeMeta.louvorSlides) || !themeMeta.louvorSlides.length) {
      return null;
    }
    const slides = themeMeta.louvorSlides;
    const totalSlides = Number(payload?.totalSlides || payload?.slideCount || 0);
    const slideIndex = Number(payload?.slideIndex || 0);
    const showTitle = shouldShowTitle(payload);
    const targetRole =
      showTitle
        ? "louvor-title"
        : totalSlides && slideIndex === totalSlides - 1
          ? "louvor-final"
          : "louvor-lyrics";
    const baseSlide =
      slides.find((slide) => String(slide?.themeRole || "").toLowerCase() === targetRole) ||
      slides[0];
    if (!baseSlide) return null;
    const themed = clone(baseSlide);
    if (!themed.background && themeMeta.louvorBgImage) {
      themed.background = {
        type: "image",
        image: themeMeta.louvorBgImage
      };
    }
    return applySourceObjectsToLevitaSlide({
      targetSlide: themed,
      payload,
      data,
      helpers,
      isTitleObject,
      themeMeta
    });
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

  const outlineHighlight = (style, ink) => {
    style.outline ||= { autoContrast: true, fill: { type: "solid", color: ink, alpha: 1 } };
  };

  // Em fundo claro escurecer a cor de base e contornar os destaques claros.
  const applyInkToLightText = (obj, ink) => {
    if (!ink || !obj?.text || !Array.isArray(obj.text.paragraphs)) return obj;
    const contrast = (style, sourceColor = false) => {
      const hex = style.color?.color || (typeof style.color === "string" ? style.color : "");
      if (hex && hexLuminance(hex) < 170) return;
      if (sourceColor) {
        outlineHighlight(style, ink);
        return;
      }
      style.color = { type: "solid", color: ink, alpha: 1 };
    };
    obj.text.paragraphs.forEach((paragraph) => {
      if (paragraph?.style?.color) contrast(paragraph.style);
      (Array.isArray(paragraph?.runs) ? paragraph.runs : []).forEach((run) => {
        if (!run || run.type === "break") return;
        run.style = run.style || {};
        contrast(run.style, run.sourceColor);
      });
    });
    return obj;
  };

  const shouldReplaceDarkColor = (colorObj, { isUserEdited, editedInLevita }) => {
    const color = typeof colorObj === "string" ? colorObj : colorObj?.color;
    if (!color) return true;
    if (isUserEdited) return false;
    const hex = String(color).trim().toLowerCase();
    const scheme = String(colorObj.scheme || "").trim().toLowerCase();
    if (scheme === "tx1" && !editedInLevita) return true;
    if (!editedInLevita && (hex === "#000000" || hex === "#000")) return true;
    return false;
  };

  const ensureLightTitleColors = (obj, fallbackColor = "#ffffff", options = {}) => {
    if (!obj || !obj.text || !Array.isArray(obj.text.paragraphs)) return obj;
    const isUserEdited = Boolean(obj?.meta?.userEdited);
    const editedInLevita = Boolean(options?.editedInLevita);
    obj.text.paragraphs.forEach((paragraph) => {
      if (
        paragraph?.style?.color &&
        shouldReplaceDarkColor(paragraph.style.color, { isUserEdited, editedInLevita })
      ) {
        paragraph.style.color = { type: "solid", color: fallbackColor, alpha: 1 };
      }
      if (Array.isArray(paragraph?.runs)) {
        paragraph.runs.forEach((run) => {
          if (!run || run.type === "break") return;
          run.style = run.style || {};
          if (run.sourceColor && !isUserEdited && !editedInLevita) {
            const color = run.style.color?.color || run.style.color;
            if (hexLuminance(color) < 70) outlineHighlight(run.style, "#ffffff");
          } else if (shouldReplaceDarkColor(run.style.color, { isUserEdited, editedInLevita })) {
            run.style.color = { type: "solid", color: fallbackColor, alpha: 1 };
          }
        });
      }
    });
    return obj;
  };

  renderer.registerTemplate("levita", {
    render({ container, payload, helpers, options }) {
      if (!payload || !container) return null;

      const themeMeta = payload?.themeMeta || null;
      const data = helpers.getLevitaSlideData(payload?.slide);
      const themedSlide = buildThemedLevitaSlide({
        themeMeta,
        payload,
        data,
        helpers,
        isTitleObject: helpers.isLevitaTitleObject
      });
      const finalSlide =
        themedSlide ||
        buildFallbackLevitaSlide({
          payload,
          data,
          helpers,
          isTitleObject: helpers.isLevitaTitleObject
        });
      const resolvedSlideSize = helpers.resolveCanonicalSlideSize(
        finalSlide,
        themeMeta?.slideSize || { cx: 1280, cy: 720, unit: "px" }
      );

      return helpers.renderSlide({
        container,
        slide: finalSlide,
        slideSize: resolvedSlideSize,
        assetBase: themeMeta?.assetBase || themeMeta?.basePath || payload.assetBase || "",
        animationIndex: payload.animationIndex,
        marker: "",
        suppressRepeatBadge: true,
        staticPreview: Boolean(options?.staticPreview),
        textContrast: false
      });
    }
  });

  renderer.registerTemplate("levita-title", {
    render({ container, payload, helpers }) {
      const theme = payload?.themeMeta;
      const slides = Array.isArray(theme?.louvorSlides) ? theme.louvorSlides : [];
      const titleSlide = slides.find((slide) =>
        String(slide?.themeRole || "").toLowerCase() === "louvor-title"
      ) || slides[0];
      const title = titleSlide?.objects?.find(helpers.isLevitaTitleObject);
      if (!container || !title) return null;

      const slideSize = helpers.resolveCanonicalSlideSize(titleSlide, theme.slideSize);
      const width = Math.round(slideSize.cx * 0.84);
      const height = Math.round(slideSize.cy * 0.36);
      const titleObject = applyTextToObject({
        id: title.id,
        type: "text",
        meta: { ...title.meta, uppercase: false },
        text: clone(title.text),
        textBox: { anchor: "ctr", wrap: "square" },
        bounds: {
          x: Math.round((slideSize.cx - width) / 2),
          y: Math.round((slideSize.cy - height) / 2),
          cx: width,
          cy: height
        }
      }, getSongTitle(payload));
      titleObject.text.paragraphs.forEach((paragraph) => {
        paragraph.align = "ctr";
        paragraph.lineSpacing = { type: "pct", value: 125000 };
        paragraph.runs.forEach((run) => {
          Object.assign(run.style, {
            font: "Inter",
            sizePt: 62,
            bold: true,
            italic: false
          });
        });
      });
      ensureLightTitleColors(titleObject, "#ffeea3");
      return helpers.renderSlide({
        container,
        slide: { slideSize, objects: [titleObject] },
        slideSize,
        transparentBackground: true,
        textContrast: false
      });
    }
  });
})();
