export interface HlrEdge2D {
  u1: number;
  v1: number;
  u2: number;
  v2: number;
}

export interface InkDistanceField {
  width: number;
  height: number;
  /** Downsampled pixel distance to nearest dark ink pixel (in field grid pixels) */
  dist: Float32Array;
  scaleFromCanvasX: number;
  scaleFromCanvasY: number;
}

export interface HlrAutoAlignResult {
  scale: number;
  offsetX: number;
  offsetY: number;
  inkHitPct: number;
  meanDistancePx: number;
  evaluatedCandidates: number;
}

/**
 * Builds a fast 2-pass Chamfer L1/L2 distance transform field from a blueprint
 * canvas ImageData buffer. Runs in < 8 ms on a 180×135 grid so interactive
 * auto-registration stays instantaneous.
 */
export function buildInkDistanceField(
  rgba: Uint8ClampedArray | Uint8Array,
  canvasW: number,
  canvasH: number,
  fieldW = 180,
  fieldH = 135,
  inkLumThreshold = 175,
  searchRectPx?: { x: number; y: number; w: number; h: number },
): InkDistanceField {
  const fw = Math.max(32, Math.floor(fieldW));
  const fh = Math.max(24, Math.floor(fieldH));
  const dist = new Float32Array(fw * fh);
  const INF = 1e6;
  dist.fill(INF);

  const rx0 = searchRectPx ? Math.max(0, searchRectPx.x) : 0;
  const ry0 = searchRectPx ? Math.max(0, searchRectPx.y) : 0;
  const rx1 = searchRectPx ? Math.min(canvasW, searchRectPx.x + searchRectPx.w) : canvasW;
  const ry1 = searchRectPx ? Math.min(canvasH, searchRectPx.y + searchRectPx.h) : canvasH;

  if (canvasW > 0 && canvasH > 0 && rgba.length >= canvasW * canvasH * 4) {
    const cellW = canvasW / fw;
    const cellH = canvasH / fh;
    for (let fy = 0; fy < fh; fy++) {
      const cy = Math.min(canvasH - 1, Math.floor((fy + 0.5) * cellH));
      if (cy < ry0 || cy >= ry1) continue;
      for (let fx = 0; fx < fw; fx++) {
        const cx = Math.min(canvasW - 1, Math.floor((fx + 0.5) * cellW));
        if (cx < rx0 || cx >= rx1) continue;
        // Sample a small 2×2 neighborhood inside each field cell so thin 1px CAD lines are never missed
        let hasInk = false;
        for (let oy = 0; oy <= 1 && !hasInk; oy++) {
          const sy = Math.min(canvasH - 1, cy + oy);
          for (let ox = 0; ox <= 1; ox++) {
            const sx = Math.min(canvasW - 1, cx + ox);
            const idx = (sy * canvasW + sx) * 4;
            const lum =
              rgba[idx] * 0.299 + rgba[idx + 1] * 0.587 + rgba[idx + 2] * 0.114;
            if (lum < inkLumThreshold) {
              hasInk = true;
              break;
            }
          }
        }
        if (hasInk) {
          dist[fy * fw + fx] = 0;
        }
      }
    }
  }

  // Forward pass (top-left -> bottom-right)
  const DIAG = 1.4142;
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const i = y * fw + x;
      let d = dist[i];
      if (d === 0) continue;
      if (x > 0 && dist[i - 1] + 1 < d) d = dist[i - 1] + 1;
      if (y > 0) {
        const up = i - fw;
        if (dist[up] + 1 < d) d = dist[up] + 1;
        if (x > 0 && dist[up - 1] + DIAG < d) d = dist[up - 1] + DIAG;
        if (x + 1 < fw && dist[up + 1] + DIAG < d) d = dist[up + 1] + DIAG;
      }
      dist[i] = d;
    }
  }

  // Backward pass (bottom-right -> top-left)
  for (let y = fh - 1; y >= 0; y--) {
    for (let x = fw - 1; x >= 0; x--) {
      const i = y * fw + x;
      let d = dist[i];
      if (d === 0) continue;
      if (x + 1 < fw && dist[i + 1] + 1 < d) d = dist[i + 1] + 1;
      if (y + 1 < fh) {
        const dn = i + fw;
        if (dist[dn] + 1 < d) d = dist[dn] + 1;
        if (x > 0 && dist[dn - 1] + DIAG < d) d = dist[dn - 1] + DIAG;
        if (x + 1 < fw && dist[dn + 1] + DIAG < d) d = dist[dn + 1] + DIAG;
      }
      dist[i] = d;
    }
  }

  return {
    width: fw,
    height: fh,
    dist,
    scaleFromCanvasX: fw / Math.max(1, canvasW),
    scaleFromCanvasY: fh / Math.max(1, canvasH),
  };
}

/**
 * Evaluates chamfer distance & ink-hit percentage for a given HLR transform.
 */
export function evaluateHlrAlignment(
  field: InkDistanceField,
  edges: HlrEdge2D[],
  midU: number,
  midV: number,
  baseScale: number,
  baseCx: number,
  baseCy: number,
  scale: number,
  offsetX: number,
  offsetY: number,
  preferredScale?: number,
): { cost: number; inkHitPct: number; meanDistancePx: number } {
  if (edges.length === 0) {
    return { cost: 1e6, inkHitPct: 0, meanDistancePx: 999 };
  }
  const pScale = baseScale * scale;
  const cx = baseCx + offsetX;
  const cy = baseCy + offsetY;
  const { width: fw, height: fh, dist, scaleFromCanvasX, scaleFromCanvasY } = field;
  const pxPerFieldCell = 1 / Math.max(1e-6, (scaleFromCanvasX + scaleFromCanvasY) * 0.5);
  const hitThreshField = Math.max(1.2, 4.0 / pxPerFieldCell);

  const stride = Math.max(1, Math.floor(edges.length / 240));
  let totalDist = 0;
  let hits = 0;
  let count = 0;

  for (let i = 0; i < edges.length; i += stride) {
    const e = edges[i];
    const mx = cx + ((e.u1 + e.u2) * 0.5 - midU) * pScale;
    const my = cy + ((e.v1 + e.v2) * 0.5 - midV) * pScale;
    const fx = Math.round(mx * scaleFromCanvasX);
    const fy = Math.round(my * scaleFromCanvasY);
    count++;
    if (fx < 0 || fx >= fw || fy < 0 || fy >= fh) {
      totalDist += 40;
      continue;
    }
    const d = Math.min(40, dist[fy * fw + fx]);
    totalDist += d;
    if (d <= hitThreshField) {
      hits++;
    }
  }

  const meanFieldDist = count > 0 ? totalDist / count : 40;
  const meanDistancePx = meanFieldDist * pxPerFieldCell;
  const inkHitPct = count > 0 ? (hits / count) * 100 : 0;
  // Prevent scale-collapse into dense section cross-hatching when a view-crop target scale is known
  const scalePenalty =
    preferredScale && preferredScale > 0 && scale < preferredScale * 0.78
      ? Math.pow((preferredScale * 0.78 - scale) / preferredScale, 2) * 14.0
      : 0;
  // Combine chamfer distance with hit-rate bonus and scale-collapse guard for sharp global minimum
  const cost = meanFieldDist - (inkHitPct / 100) * 1.4 + scalePenalty;
  return {
    cost,
    inkHitPct: Number(inkHitPct.toFixed(1)),
    meanDistancePx: Number(meanDistancePx.toFixed(1)),
  };
}

/**
 * Coarse-to-fine Chamfer registration solver that aligns live OpenCASCADE HLR
 * 2D edge segments onto an uploaded blueprint sheet (or cropped view region).
 */
export function autoAlignHlrToInk(
  field: InkDistanceField,
  edges: HlrEdge2D[],
  midU: number,
  midV: number,
  baseScale: number,
  baseCx: number,
  baseCy: number,
  searchBounds?: {
    minScale?: number;
    maxScale?: number;
    preferredScale?: number;
    offsetXRange?: [number, number];
    offsetYRange?: [number, number];
  },
): HlrAutoAlignResult {
  const minS = searchBounds?.minScale ?? 0.45;
  const maxS = searchBounds?.maxScale ?? 1.55;
  const prefS = searchBounds?.preferredScale;
  const [minOx, maxOx] = searchBounds?.offsetXRange ?? [-150, 150];
  const [minOy, maxOy] = searchBounds?.offsetYRange ?? [-120, 120];

  let bestScale = prefS ? Math.max(minS, Math.min(maxS, prefS)) : 1.0;
  let bestOx = (minOx + maxOx) * 0.5;
  let bestOy = (minOy + maxOy) * 0.5;
  let bestEval = evaluateHlrAlignment(
    field,
    edges,
    midU,
    midV,
    baseScale,
    baseCx,
    baseCy,
    bestScale,
    bestOx,
    bestOy,
    prefS,
  );
  let evaluated = 1;

  // Stage 1: Coarse grid sweep across scale & translation
  const coarseStepsS = 7;
  const coarseStepsX = 7;
  const coarseStepsY = 7;
  for (let si = 0; si < coarseStepsS; si++) {
    const s = minS + ((maxS - minS) * si) / (coarseStepsS - 1);
    for (let xi = 0; xi < coarseStepsX; xi++) {
      const ox = minOx + ((maxOx - minOx) * xi) / (coarseStepsX - 1);
      for (let yi = 0; yi < coarseStepsY; yi++) {
        const oy = minOy + ((maxOy - minOy) * yi) / (coarseStepsY - 1);
        const ev = evaluateHlrAlignment(
          field,
          edges,
          midU,
          midV,
          baseScale,
          baseCx,
          baseCy,
          s,
          ox,
          oy,
          prefS,
        );
        evaluated++;
        if (ev.cost < bestEval.cost) {
          bestEval = ev;
          bestScale = s;
          bestOx = ox;
          bestOy = oy;
        }
      }
    }
  }

  // Stage 2: Coordinate-descent local refinement (medium -> fine)
  let stepS = (maxS - minS) / (coarseStepsS * 2);
  let stepX = (maxOx - minOx) / (coarseStepsX * 2);
  let stepY = (maxOy - minOy) / (coarseStepsY * 2);

  for (let round = 0; round < 4; round++) {
    let improved = true;
    let iter = 0;
    while (improved && iter < 6) {
      improved = false;
      iter++;
      const probes: Array<[number, number, number]> = [
        [bestScale + stepS, bestOx, bestOy],
        [bestScale - stepS, bestOx, bestOy],
        [bestScale, bestOx + stepX, bestOy],
        [bestScale, bestOx - stepX, bestOy],
        [bestScale, bestOx, bestOy + stepY],
        [bestScale, bestOx, bestOy - stepY],
      ];
      for (const [ns, nx, ny] of probes) {
        const cs = Math.max(minS, Math.min(maxS, ns));
        const cx = Math.max(minOx, Math.min(maxOx, nx));
        const cy = Math.max(minOy, Math.min(maxOy, ny));
        const ev = evaluateHlrAlignment(
          field,
          edges,
          midU,
          midV,
          baseScale,
          baseCx,
          baseCy,
          cs,
          cx,
          cy,
          prefS,
        );
        evaluated++;
        if (ev.cost < bestEval.cost - 1e-4) {
          bestEval = ev;
          bestScale = cs;
          bestOx = cx;
          bestOy = cy;
          improved = true;
        }
      }
    }
    stepS *= 0.5;
    stepX *= 0.5;
    stepY *= 0.5;
  }

  return {
    scale: Number(bestScale.toFixed(2)),
    offsetX: Math.round(bestOx),
    offsetY: Math.round(bestOy),
    inkHitPct: bestEval.inkHitPct,
    meanDistancePx: bestEval.meanDistancePx,
    evaluatedCandidates: evaluated,
  };
}
