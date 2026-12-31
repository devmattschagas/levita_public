/*
 * Motor do Levita — semelhança aproximada de textos (alta velocidade).
 *
 * Reproduz as funções do rapidfuzz usadas por core/louvor_search.py
 * (ratio, partial_ratio, token_set_ratio, WRatio), com a mesma escala 0–100.
 *
 * Otimizações (paridade matemática exata — 0 diffs):
 * - Buffers tipados reutilizáveis (zero alocação de arrays/Maps por comparação).
 * - Tabela rápida para Latin-1 (0–255) e Cirílico (0x0400–0x052F).
 * - Poda exata por limite superior de comprimento e histograma multiconjunto de
 *   caracteres (LCS <= soma min(freq_a[c], freq_b[c])), inclusive em janela
 *   deslizante O(1) no partialRatio.
 * - Corte de prefixo/sufixo comum antes da DP para strings > 30 caracteres.
 * - `createMatcher(query)` pré-compila a consulta uma vez e tokeniza o candidato
 *   apenas uma vez por chamada.
 */
(function () {
  "use strict";

  const M = window.LevitaMotor;

  const WS_SPLIT_RE = /\s+/;
  const EMPTY_TOKENS = [];
  const CYR_START = 0x0400;
  const CYR_END = 0x0530;
  const CYR_SIZE = CYR_END - CYR_START;
  const MIN_FUZZY_SCORE = 62;
  const MIN_FUZZY_EPS = 62 - 1e-9;

  // Scratch buffers reutilizáveis para chamadas avulsas e histogramas (NASA Rule 3).
  const scratchMaskAscii = new Uint32Array(256);
  const scratchMaskCyr = new Uint32Array(CYR_SIZE);
  const scratchTouchedAscii = new Uint16Array(32);
  const scratchTouchedCyr = new Uint16Array(32);
  const scratchFreqWinAscii = new Uint16Array(256);
  const scratchFreqWinCyr = new Uint16Array(CYR_SIZE);
  const scratchWinSeenA = new Uint8Array(256);
  const scratchWinSeenC = new Uint8Array(CYR_SIZE);
  const scratchWinTouchedA = new Uint16Array(256);
  const scratchWinTouchedC = new Uint16Array(CYR_SIZE);
  const scratchMaskObj = { len: 0, full: 0, ascii: scratchMaskAscii, cyr: null, extra: null };

  let dpPrev = new Uint16Array(256);
  let dpCurr = new Uint16Array(256);
  const DP_MAX_SCRATCH = 8192;

  function popcount32(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return Math.imul(x, 0x01010101) >>> 24;
  }

  function ensureDpBuffers(len) {
    const need = len + 1;
    if (dpPrev.length < need) {
      let next = dpPrev.length;
      while (next < need) next <<= 1;
      dpPrev = new Uint16Array(next);
      dpCurr = new Uint16Array(next);
    }
  }

  function buildBitmask(str, withFreq = false) {
    const len = str.length;
    const ascii = new Uint32Array(256);
    let cyr = null;
    let extra = null;
    let freqAscii = withFreq ? new Uint16Array(256) : null;
    let freqCyr = null;
    let canHist = withFreq;

    for (let i = 0; i < len; i += 1) {
      const code = str.charCodeAt(i);
      const bit = 1 << i;
      if (code < 256) {
        ascii[code] |= bit;
        if (withFreq) freqAscii[code] += 1;
      } else if (code >= CYR_START && code < CYR_END) {
        const ci = code - CYR_START;
        if (!cyr) cyr = new Uint32Array(CYR_SIZE);
        cyr[ci] |= bit;
        if (withFreq) {
          if (!freqCyr) freqCyr = new Uint16Array(CYR_SIZE);
          freqCyr[ci] += 1;
        }
      } else {
        if (!extra) extra = new Map();
        extra.set(code, (extra.get(code) || 0) | bit);
        canHist = false;
      }
    }
    return {
      len,
      full: (1 << len) - 1,
      ascii,
      cyr,
      extra,
      freqAscii,
      freqCyr,
      canHist,
    };
  }

  // Constrói máscara temporária sem alocar Uint32Array para Latin-1/Cirílico.
  function withScratchMask(str, fn) {
    const len = str.length;
    let tA = 0;
    let tC = 0;
    let cyr = null;
    let extra = null;
    for (let i = 0; i < len; i += 1) {
      const code = str.charCodeAt(i);
      const bit = 1 << i;
      if (code < 256) {
        if (scratchMaskAscii[code] === 0) scratchTouchedAscii[tA++] = code;
        scratchMaskAscii[code] |= bit;
      } else if (code >= CYR_START && code < CYR_END) {
        const ci = code - CYR_START;
        if (!cyr) cyr = scratchMaskCyr;
        if (cyr[ci] === 0) scratchTouchedCyr[tC++] = ci;
        cyr[ci] |= bit;
      } else {
        if (!extra) extra = new Map();
        extra.set(code, (extra.get(code) || 0) | bit);
      }
    }
    scratchMaskObj.len = len;
    scratchMaskObj.full = (1 << len) - 1;
    scratchMaskObj.cyr = cyr;
    scratchMaskObj.extra = extra;
    const result = fn(scratchMaskObj);
    for (let i = 0; i < tA; i += 1) scratchMaskAscii[scratchTouchedAscii[i]] = 0;
    for (let i = 0; i < tC; i += 1) scratchMaskCyr[scratchTouchedCyr[i]] = 0;
    scratchMaskObj.cyr = null;
    scratchMaskObj.extra = null;
    return result;
  }

  function lcsBitParallelWindow(mask, text, start, end) {
    let v = mask.full;
    const full = v;
    const ascii = mask.ascii;
    const cyr = mask.cyr;
    const extra = mask.extra;
    if (!cyr && !extra) {
      for (let j = start; j < end; j += 1) {
        const code = text.charCodeAt(j);
        const m = code < 256 ? ascii[code] : 0;
        const u = v & m;
        v = ((v + u) | (v - u)) & full;
      }
    } else if (!extra) {
      for (let j = start; j < end; j += 1) {
        const code = text.charCodeAt(j);
        const m = code < 256 ? ascii[code] : code >= CYR_START && code < CYR_END ? cyr[code - CYR_START] : 0;
        const u = v & m;
        v = ((v + u) | (v - u)) & full;
      }
    } else {
      for (let j = start; j < end; j += 1) {
        const code = text.charCodeAt(j);
        const m = code < 256
          ? ascii[code]
          : cyr && code >= CYR_START && code < CYR_END
            ? cyr[code - CYR_START]
            : extra.get(code) || 0;
        const u = v & m;
        v = ((v + u) | (v - u)) & full;
      }
    }
    return popcount32((~v) & full);
  }

  function lcsDpRange(a, b, bStart, bEnd) {
    let aStart = 0;
    let aEnd = a.length;
    let bs = bStart;
    let be = bEnd;
    if (!aEnd || bs >= be) return 0;

    // Corte exato de prefixo e sufixo comum: lcs(u+x+w, u+y+w) = |u| + lcs(x, y) + |w|.
    let common = 0;
    while (aStart < aEnd && bs < be && a.charCodeAt(aStart) === b.charCodeAt(bs)) {
      aStart += 1;
      bs += 1;
      common += 1;
    }
    while (aEnd > aStart && be > bs && a.charCodeAt(aEnd - 1) === b.charCodeAt(be - 1)) {
      aEnd -= 1;
      be -= 1;
      common += 1;
    }
    const aLen = aEnd - aStart;
    const bLen = be - bs;
    if (!aLen || !bLen) return common;

    let previous, current;
    const useScratch = bLen + 1 <= DP_MAX_SCRATCH;
    if (useScratch) {
      ensureDpBuffers(bLen);
      previous = dpPrev;
      current = dpCurr;
      previous.fill(0, 0, bLen + 1);
      current[0] = 0;
    } else {
      previous = new Uint16Array(bLen + 1);
      current = new Uint16Array(bLen + 1);
    }

    for (let i = 0; i < aLen; i += 1) {
      const ch = a.charCodeAt(aStart + i);
      let prevDiag = 0;
      let left = 0;
      for (let j = 1; j <= bLen; j += 1) {
        const up = previous[j];
        let val;
        if (ch === b.charCodeAt(bs + j - 1)) {
          val = prevDiag + 1;
        } else {
          val = up > left ? up : left;
        }
        current[j] = val;
        prevDiag = up;
        left = val;
      }
      const tmp = previous;
      previous = current;
      current = tmp;
    }
    return common + previous[bLen];
  }

  // Calcula limite superior exato de LCS via multiconjunto de caracteres.
  function multisetOverlap(mask, text, start, end) {
    const fA = mask.freqAscii;
    const fC = mask.freqCyr;
    const wA = scratchFreqWinAscii;
    const wC = fC ? scratchFreqWinCyr : null;
    const sA = scratchWinSeenA;
    const sC = fC ? scratchWinSeenC : null;
    let tA = 0;
    let tC = 0;
    let overlap = 0;

    for (let i = start; i < end; i += 1) {
      const code = text.charCodeAt(i);
      if (code < 256) {
        const limit = fA[code];
        if (limit) {
          const cur = wA[code];
          if (cur < limit) {
            if (!sA[code]) {
              sA[code] = 1;
              scratchWinTouchedA[tA++] = code;
            }
            wA[code] = cur + 1;
            overlap += 1;
          }
        }
      } else if (wC && code >= CYR_START && code < CYR_END) {
        const ci = code - CYR_START;
        const limit = fC[ci];
        if (limit) {
          const cur = wC[ci];
          if (cur < limit) {
            if (!sC[ci]) {
              sC[ci] = 1;
              scratchWinTouchedC[tC++] = ci;
            }
            wC[ci] = cur + 1;
            overlap += 1;
          }
        }
      }
    }
    for (let i = 0; i < tA; i += 1) {
      const c = scratchWinTouchedA[i];
      wA[c] = 0;
      sA[c] = 0;
    }
    if (wC) {
      for (let i = 0; i < tC; i += 1) {
        const c = scratchWinTouchedC[i];
        wC[c] = 0;
        sC[c] = 0;
      }
    }
    return overlap;
  }

  // Maior subsequência comum (base da distância Indel usada pelo rapidfuzz).
  function lcsLength(a, b) {
    const sa = typeof a === "string" ? a : a.join("");
    const sb = typeof b === "string" ? b : b.join("");
    if (!sa.length || !sb.length) return 0;
    if (sa === sb) return sa.length;
    const [shortStr, longStr] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
    if (shortStr.length === 1) return longStr.indexOf(shortStr) >= 0 ? 1 : 0;
    if (shortStr.length <= 30) {
      return withScratchMask(shortStr, (mask) => lcsBitParallelWindow(mask, longStr, 0, longStr.length));
    }
    return lcsDpRange(shortStr, longStr, 0, longStr.length);
  }

  function ratioStr(a, b, preMaskA = null, minBest = 0) {
    const aLen = a.length;
    const bLen = b.length;
    const total = aLen + bLen;
    if (!total) return 100;
    if (a === b) return 100;
    if (!aLen || !bLen) return 0;

    if (minBest > 0) {
      const minLen = aLen < bLen ? aLen : bLen;
      if ((200 * minLen) / total < minBest) return 0;
      if (preMaskA && preMaskA.canHist && bLen <= 512) {
        const overlap = multisetOverlap(preMaskA, b, 0, bLen);
        if ((200 * overlap) / total < minBest) return 0;
      }
    }

    if (aLen === 1) return b.indexOf(a) >= 0 ? 200 / total : 0;
    if (bLen === 1) return a.indexOf(b) >= 0 ? 200 / total : 0;

    if (preMaskA && aLen <= 30) {
      return (200 * lcsBitParallelWindow(preMaskA, b, 0, bLen)) / total;
    }
    return (200 * lcsLength(a, b)) / total;
  }

  const ratio = (s1, s2) => ratioStr(String(s1 ?? ""), String(s2 ?? ""));

  function partialRatioCore(shortStr, longStr, mask, minBest) {
    const n = shortStr.length;
    const m = longStr.length;
    if (n === 1) return longStr.indexOf(shortStr) >= 0 ? 100 : 0;
    if (longStr.indexOf(shortStr) >= 0) return 100;

    let best = minBest > 0 ? minBest : 0;
    const hasMin = minBest > 0;
    const useHist = Boolean(mask && mask.canHist);

    // Poda global exata: para qualquer janela w, partialRatio <= 200*O/(n+O).
    if (hasMin && useHist) {
      const totalOverlap = multisetOverlap(mask, longStr, 0, m);
      if (totalOverlap === 0) return 0;
      const globalUpper = (200 * totalOverlap) / (n + totalOverlap);
      if (globalUpper < best) return 0;
    }

    const numWindows = m - n + 1;
    const invTwoN = 100 / n;

    if (useHist && numWindows >= 3 && n <= 30) {
      const fA = mask.freqAscii;
      const fC = mask.freqCyr;
      const wA = scratchFreqWinAscii;
      const wC = fC ? scratchFreqWinCyr : null;
      const sA = scratchWinSeenA;
      const sC = fC ? scratchWinSeenC : null;
      let tA = 0;
      let tC = 0;
      let overlap = 0;

      // Inicializa janela [0, n)
      for (let i = 0; i < n; i += 1) {
        const code = longStr.charCodeAt(i);
        if (code < 256) {
          const limit = fA[code];
          if (limit) {
            const cur = wA[code];
            if (!sA[code]) {
              sA[code] = 1;
              scratchWinTouchedA[tA++] = code;
            }
            if (cur < limit) overlap += 1;
            wA[code] = cur + 1;
          }
        } else if (wC && code >= CYR_START && code < CYR_END) {
          const ci = code - CYR_START;
          const limit = fC[ci];
          if (limit) {
            const cur = wC[ci];
            if (!sC[ci]) {
              sC[ci] = 1;
              scratchWinTouchedC[tC++] = ci;
            }
            if (cur < limit) overlap += 1;
            wC[ci] = cur + 1;
          }
        }
      }

      for (let i = 0; i < numWindows; i += 1) {
        if (overlap * invTwoN > best) {
          const lcs = lcsBitParallelWindow(mask, longStr, i, i + n);
          const score = lcs * invTwoN;
          if (score > best) {
            best = score;
            if (best >= 100) break;
          }
        }
        if (i + 1 < numWindows) {
          const outCode = longStr.charCodeAt(i);
          if (outCode < 256) {
            const limit = fA[outCode];
            if (limit) {
              const next = wA[outCode] - 1;
              wA[outCode] = next;
              if (next < limit) overlap -= 1;
            }
          } else if (wC && outCode >= CYR_START && outCode < CYR_END) {
            const ci = outCode - CYR_START;
            const limit = fC[ci];
            if (limit) {
              const next = wC[ci] - 1;
              wC[ci] = next;
              if (next < limit) overlap -= 1;
            }
          }
          const inCode = longStr.charCodeAt(i + n);
          if (inCode < 256) {
            const limit = fA[inCode];
            if (limit) {
              const cur = wA[inCode];
              if (!sA[inCode]) {
                sA[inCode] = 1;
                scratchWinTouchedA[tA++] = inCode;
              }
              if (cur < limit) overlap += 1;
              wA[inCode] = cur + 1;
            }
          } else if (wC && inCode >= CYR_START && inCode < CYR_END) {
            const ci = inCode - CYR_START;
            const limit = fC[ci];
            if (limit) {
              const cur = wC[ci];
              if (!sC[ci]) {
                sC[ci] = 1;
                scratchWinTouchedC[tC++] = ci;
              }
              if (cur < limit) overlap += 1;
              wC[ci] = cur + 1;
            }
          }
        }
      }
      for (let k = 0; k < tA; k += 1) {
        const c = scratchWinTouchedA[k];
        wA[c] = 0;
        sA[c] = 0;
      }
      if (wC) {
        for (let k = 0; k < tC; k += 1) {
          const c = scratchWinTouchedC[k];
          wC[c] = 0;
          sC[c] = 0;
        }
      }
      if (best >= 100) return 100;
    } else {
      for (let i = 0; i < numWindows; i += 1) {
        if (100 <= best) return best >= minBest ? best : 0;
        const lcs = mask
          ? lcsBitParallelWindow(mask, longStr, i, i + n)
          : lcsDpRange(shortStr, longStr, i, i + n);
        const score = lcs * invTwoN;
        if (score > best) {
          best = score;
          if (best >= 100) return 100;
        }
      }
    }

    // Janelas de borda esquerda: upper = 200*i/(n+i) é estritamente crescente em i.
    const edgeStart = best > 0 ? Math.max(1, Math.floor((best * n) / (200 - best))) : 1;
    for (let i = edgeStart; i < n; i += 1) {
      const total = n + i;
      if ((200 * i) / total <= best) continue;
      if (useHist) {
        const ov = multisetOverlap(mask, longStr, 0, i);
        if ((200 * ov) / total <= best) continue;
      }
      const lcs = mask
        ? lcsBitParallelWindow(mask, longStr, 0, i)
        : lcsDpRange(shortStr, longStr, 0, i);
      const score = (200 * lcs) / total;
      if (score > best) {
        best = score;
        if (best >= 100) return 100;
      }
    }

    // Janelas de borda direita: winLen = m - i é estritamente decrescente em i.
    const rightStart = Math.max(0, m - n + 1);
    for (let i = rightStart; i < m; i += 1) {
      const winLen = m - i;
      const total = n + winLen;
      if ((200 * winLen) / total <= best) break;
      if (useHist) {
        const ov = multisetOverlap(mask, longStr, i, m);
        if ((200 * ov) / total <= best) continue;
      }
      const lcs = mask
        ? lcsBitParallelWindow(mask, longStr, i, m)
        : lcsDpRange(shortStr, longStr, i, m);
      const score = (200 * lcs) / total;
      if (score > best) {
        best = score;
        if (best >= 100) return 100;
      }
    }

    return hasMin && best < minBest ? 0 : best;
  }

  function partialRatioStr(a, b, preMaskA = null, minBest = 0) {
    if (!a.length) return b.length ? 0 : 100;
    if (!b.length) return 0;
    if (a.length > b.length) {
      if (b.length <= 30) {
        return withScratchMask(b, (mask) => partialRatioCore(b, a, mask, minBest));
      }
      return partialRatioCore(b, a, null, minBest);
    }
    if (preMaskA && a.length <= 30) {
      return partialRatioCore(a, b, preMaskA, minBest);
    }
    if (a.length <= 30) {
      return withScratchMask(a, (mask) => partialRatioCore(a, b, mask, minBest));
    }
    return partialRatioCore(a, b, null, minBest);
  }

  const partialRatio = (s1, s2) => partialRatioStr(String(s1 ?? ""), String(s2 ?? ""));

  const tokens = (text) => {
    const trimmed = String(text ?? "").trim();
    return trimmed ? trimmed.split(WS_SPLIT_RE) : EMPTY_TOKENS;
  };

  const sortedJoin = (items) => {
    if (!items.length) return "";
    if (items.length === 1) return items[0];
    return items.slice().sort().join(" ");
  };

  function tokenSortRatio(s1, s2) {
    return ratioStr(sortedJoin(tokens(s1)), sortedJoin(tokens(s2)));
  }

  function tokenSetRatioPreparsed(tokensA, setA, splitB, setB, minBest = 0) {
    if (!tokensA.length || !splitB.length) return 0;
    const intersection = [];
    const diffAB = [];
    for (const t of setA) {
      if (setB.has(t)) intersection.push(t);
      else diffAB.push(t);
    }
    const diffBA = [];
    for (const t of setB) {
      if (!setA.has(t)) diffBA.push(t);
    }
    if (intersection.length && (!diffAB.length || !diffBA.length)) return 100;
    const sect = intersection.length ? intersection.sort().join(" ") : "";
    const ab = diffAB.length ? diffAB.sort().join(" ") : "";
    const ba = diffBA.length ? diffBA.sort().join(" ") : "";
    const sectAB = sect ? (ab ? `${sect} ${ab}` : sect) : ab;
    const sectBA = sect ? (ba ? `${sect} ${ba}` : sect) : ba;
    let result = ratioStr(sectAB, sectBA, null, minBest);
    if (sect) {
      const floor = result > minBest ? result : minBest;
      const r1 = ratioStr(sect, sectAB, null, floor);
      if (r1 > result) result = r1;
      const floor2 = result > minBest ? result : minBest;
      const r2 = ratioStr(sect, sectBA, null, floor2);
      if (r2 > result) result = r2;
    }
    return result;
  }

  function tokenSetRatio(s1, s2) {
    const splitA = tokens(s1);
    const splitB = tokens(s2);
    if (!splitA.length || !splitB.length) return 0;
    return tokenSetRatioPreparsed(splitA, new Set(splitA), splitB, new Set(splitB));
  }

  function partialTokenRatioPreparsed(splitA, setA, sortedA, splitB, setB, sortedB, minBest = 0) {
    for (const t of setA) if (setB.has(t)) return 100;
    const diffAB = [];
    for (const t of setA) if (!setB.has(t)) diffAB.push(t);
    const diffBA = [];
    for (const t of setB) if (!setA.has(t)) diffBA.push(t);
    const result = partialRatioStr(sortedA, sortedB, null, minBest);
    if (splitA.length === diffAB.length && splitB.length === diffBA.length) return result;
    const floor = result > minBest ? result : minBest;
    const alt = partialRatioStr(diffAB.sort().join(" "), diffBA.sort().join(" "), null, floor);
    return alt > result ? alt : result;
  }

  function partialTokenRatio(s1, s2) {
    const splitA = tokens(s1);
    const splitB = tokens(s2);
    return partialTokenRatioPreparsed(
      splitA,
      new Set(splitA),
      sortedJoin(splitA),
      splitB,
      new Set(splitB),
      sortedJoin(splitB),
    );
  }

  function wRatio(s1, s2) {
    const a = String(s1 ?? "");
    const b = String(s2 ?? "");
    if (!a || !b) return 0;
    const UNBASE_SCALE = 0.95;
    const lenRatio = a.length > b.length ? a.length / b.length : b.length / a.length;
    let end = ratioStr(a, b);
    if (lenRatio < 1.5) {
      const ts = tokenSortRatio(a, b);
      const tset = tokenSetRatio(a, b);
      const scaled = (ts > tset ? ts : tset) * UNBASE_SCALE;
      return scaled > end ? scaled : end;
    }
    const PARTIAL_SCALE = lenRatio < 8 ? 0.9 : 0.6;
    const pr = partialRatioStr(a, b) * PARTIAL_SCALE;
    if (pr > end) end = pr;
    const ptr = partialTokenRatio(a, b) * UNBASE_SCALE * PARTIAL_SCALE;
    return ptr > end ? ptr : end;
  }

  /**
   * Pré-compila a consulta uma única vez e calcula o melhor score entre
   * wRatio, partialRatio e tokenSetRatio com poda exata por limite inferior 62.
   */
  function createMatcher(query) {
    const q = String(query ?? "");
    const qLen = q.length;
    const qMask = qLen > 0 && qLen <= 30 ? buildBitmask(q, true) : null;
    const qTokens = tokens(q);
    const qSet = new Set(qTokens);
    const qSorted = sortedJoin(qTokens);

    return {
      fuzzyScore(candidate) {
        if (!qLen || !candidate) return 0;
        if (q === candidate) return 340;
        if (candidate.indexOf(q) >= 0) return 280;

        const cLen = candidate.length;
        let best = 0;

        const r = ratioStr(q, candidate, qMask, MIN_FUZZY_EPS);
        if (r > best) {
          best = r;
          if (best >= 100) return 220;
        }

        // partialRatio com histograma deslizante O(1) para qualquer tamanho de candidato.
        const prFloor = best > MIN_FUZZY_EPS ? best : MIN_FUZZY_EPS;
        const pr = partialRatioStr(q, candidate, qMask, prFloor);
        if (pr > best) {
          best = pr;
          if (best >= 100) return 220;
        }

        // Tokeniza o candidato apenas UMA vez para tokenSet, tokenSort e partialToken.
        const cTokens = tokens(candidate);
        if (cTokens.length) {
          const cSet = new Set(cTokens);
          const tsFloor = best > MIN_FUZZY_EPS ? best : MIN_FUZZY_EPS;
          const tokSet = tokenSetRatioPreparsed(qTokens, qSet, cTokens, cSet, tsFloor);
          if (tokSet > best) {
            best = tokSet;
            if (best >= 100) return 220;
          }

          const lenRatio = qLen > cLen ? qLen / cLen : cLen / qLen;
          if (lenRatio < 1.5) {
            const sortFloor = (best > MIN_FUZZY_EPS ? best : MIN_FUZZY_EPS) / 0.95;
            if (sortFloor <= 100) {
              const cSorted = sortedJoin(cTokens);
              const tokSort = ratioStr(qSorted, cSorted, null, sortFloor) * 0.95;
              if (tokSort > best) best = tokSort;
            }
          } else {
            const partialScale = lenRatio < 8 ? 0.9 : 0.6;
            const scale = 0.95 * partialScale;
            const ptFloor = (best > MIN_FUZZY_EPS ? best : MIN_FUZZY_EPS) / scale;
            if (ptFloor <= 100) {
              const cSorted = sortedJoin(cTokens);
              const pTok = partialTokenRatioPreparsed(qTokens, qSet, qSorted, cTokens, cSet, cSorted, ptFloor) * scale;
              if (pTok > best) best = pTok;
            }
          }
        }
        return best < MIN_FUZZY_SCORE ? 0 : best * 2.2;
      },
    };
  }

  M.fuzz = {
    lcsLength,
    ratio,
    partialRatio,
    tokenSortRatio,
    tokenSetRatio,
    partialTokenRatio,
    wRatio,
    createMatcher,
  };
})();
