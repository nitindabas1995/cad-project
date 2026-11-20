import { getFeatureMap } from './constraintSolver';
import type {
  ExtractedBlueprintSpec,
  MetrologyViewMode,
  ToleranceEnvelope,
} from './types';

export interface RasterDiffResult {
  gridSize: number;
  mmPerPixel: number;
  pixelIou: number;
  intersectionCount: number;
  unionCount: number;
  excessCount: number;
  missingCount: number;
  chamferMeanMm: number;
  hausdorff95Mm: number;
  hausdorffMaxMm: number;
}

export interface OptimizerIteration {
  iteration: number;
  clockingOffsetDeg: number;
  pixelIou: number;
  hausdorffMm: number;
  stepDeltaDeg: number;
}

export interface ClosedLoopOptimizationTrace {
  initialOffsetDeg: number;
  finalOffsetDeg: number;
  initialIou: number;
  finalIou: number;
  iterations: OptimizerIteration[];
}

function drawDisk(grid: Uint8Array, size: number, cx: number, cy: number, r: number, val: number) {
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(size - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(size - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy2 = (y - cy) * (y - cy);
    for (let x = x0; x <= x1; x++) {
      if ((x - cx) * (x - cx) + dy2 <= r2) {
        grid[y * size + x] = val;
      }
    }
  }
}

function drawThickSegment(
  grid: Uint8Array,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  halfWidth: number,
) {
  const steps = Math.max(8, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    drawDisk(grid, size, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, halfWidth, 1);
  }
}

function drawRect(
  grid: Uint8Array,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  val: number,
) {
  const xa = Math.max(0, Math.floor(Math.min(x0, x1)));
  const xb = Math.min(size - 1, Math.ceil(Math.max(x0, x1)));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1)));
  const yb = Math.min(size - 1, Math.ceil(Math.max(y0, y1)));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      grid[y * size + x] = val;
    }
  }
}

/**
 * Rasterizes the 2D projection mask of the part into a binary 128x128 pixel grid
 * for exact set-intersection IoU and 2D Chamfer Distance Transform calculations.
 */
function rasterizeProjectionMask(
  spec: ExtractedBlueprintSpec,
  viewMode: MetrologyViewMode,
  clockingDeg: number,
  envelope: ToleranceEnvelope,
  size = 128,
): { mask: Uint8Array; mmPerPixel: number } {
  const f = getFeatureMap(spec, envelope);
  const mask = new Uint8Array(size * size);
  const spanMm = Math.max(f.flange_od, f.axial_length * 1.6) * 1.25;
  const mmPerPixel = spanMm / size;
  const px = (mm: number) => mm / mmPerPixel;
  const cx = size / 2;
  const cy = size / 2;

  const rFlange = px(f.flange_od / 2);
  const rShroudO = px(f.shroud_od / 2);
  const rShroudI = px(f.shroud_id / 2);
  const rHubO = px(f.hub_od / 2);
  const rHubI = px(f.hub_bore / 2);
  const boltPcdR = px((f.flange_od + f.shroud_od) / 4);
  const vanes = Math.max(4, Math.round(f.vane_count));
  const bolts = Math.max(4, Math.round(f.bolt_count));
  const rad = (clockingDeg * Math.PI) / 180;

  if (viewMode === 'FRONT' || viewMode === 'TOP') {
    // Solid flange + shroud minus inner bore + hub minus pilot bore
    drawDisk(mask, size, cx, cy, rFlange, 1);
    drawDisk(mask, size, cx, cy, rShroudI, 0);
    drawDisk(mask, size, cx, cy, rHubO, 1);
    drawDisk(mask, size, cx, cy, rHubI, 0);

    // Bolt holes subtracted from flange
    for (let i = 0; i < bolts; i++) {
      const a = rad + (i / bolts) * Math.PI * 2 + Math.PI / bolts;
      drawDisk(mask, size, cx + Math.cos(a) * boltPcdR, cy + Math.sin(a) * boltPcdR, Math.max(2, px(3.4)), 0);
    }

    // Swirl vanes bridging hub to shroud
    const twist = (f.vane_exit_angle * Math.PI) / 180 * 0.34;
    const vaneW = Math.max(1.2, px(f.vane_thickness) * 0.55);
    for (let i = 0; i < vanes; i++) {
      const a0 = rad + (i / vanes) * Math.PI * 2;
      drawThickSegment(
        mask,
        size,
        cx + Math.cos(a0) * rHubO,
        cy + Math.sin(a0) * rHubO,
        cx + Math.cos(a0 + twist) * rShroudI,
        cy + Math.sin(a0 + twist) * rShroudI,
        vaneW,
      );
    }

    // Datum C keyway notch
    const kx = cx + Math.cos(rad) * (rFlange - px(2));
    const ky = cy + Math.sin(rad) * (rFlange - px(2));
    drawDisk(mask, size, kx, ky, Math.max(2, px(3)), 0);
  } else {
    // Section A-A or HLR Composite: axial cut exposing internal vane helical phase
    const lenPx = px(f.axial_length * 1.45);
    const x0 = cx - lenPx / 2;
    const flangeT = Math.max(5, lenPx * 0.22);

    // Top & bottom shroud + flange walls
    for (const sign of [-1, 1]) {
      drawRect(mask, size, x0, cy + sign * rFlange, x0 + flangeT, cy + sign * rShroudI, 1);
      drawRect(mask, size, x0 + flangeT, cy + sign * rShroudO, x0 + lenPx, cy + sign * rShroudI, 1);
      drawRect(mask, size, x0, cy + sign * rHubO, x0 + lenPx, cy + sign * rHubI, 1);

      // Internal helical vane intersection curve (directly shifts axially with clocking phase)
      const shiftPx = (clockingDeg / 360) * lenPx * (viewMode === 'HLR_COMPOSITE' ? 6.5 : 5.2);
      const vx0 = x0 + flangeT * 0.6 + shiftPx;
      const vx1 = x0 + lenPx - 3 + shiftPx;
      const vy0 = cy + sign * rHubO;
      const vy1 = cy + sign * rShroudI;
      drawThickSegment(mask, size, vx0, vy0, vx1, vy1, Math.max(1.5, px(f.vane_thickness) * 0.75));
      if (viewMode === 'HLR_COMPOSITE') {
        drawThickSegment(
          mask,
          size,
          x0 + flangeT * 0.8 - shiftPx * 0.8,
          cy + sign * (rHubO + 2),
          x0 + lenPx - 5 - shiftPx * 0.8,
          cy + sign * (rShroudI - 2),
          1.4,
        );
      }
    }
  }

  return { mask, mmPerPixel };
}

function extractBoundaryPixels(mask: Uint8Array, size: number): [number, number][] {
  const pts: [number, number][] = [];
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const idx = y * size + x;
      if (mask[idx] === 1) {
        if (
          mask[idx - 1] === 0 ||
          mask[idx + 1] === 0 ||
          mask[idx - size] === 0 ||
          mask[idx + size] === 0
        ) {
          pts.push([x, y]);
        }
      }
    }
  }
  return pts;
}

/**
 * Computes two-pass 2D Chamfer Distance Transform (in pixels) from a binary mask's boundary.
 */
function computeDistanceField(mask: Uint8Array, size: number): Float32Array {
  const INF = 1e6;
  const dist = new Float32Array(size * size);
  dist.fill(INF);

  const boundary = extractBoundaryPixels(mask, size);
  for (const [x, y] of boundary) {
    dist[y * size + x] = 0;
  }

  // Forward pass
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const idx = y * size + x;
      let d = dist[idx];
      d = Math.min(d, dist[idx - 1] + 1);
      d = Math.min(d, dist[idx - size] + 1);
      d = Math.min(d, dist[idx - size - 1] + 1.414);
      d = Math.min(d, dist[idx - size + 1] + 1.414);
      dist[idx] = d;
    }
  }
  // Backward pass
  for (let y = size - 2; y >= 1; y--) {
    for (let x = size - 2; x >= 1; x--) {
      const idx = y * size + x;
      let d = dist[idx];
      d = Math.min(d, dist[idx + 1] + 1);
      d = Math.min(d, dist[idx + size] + 1);
      d = Math.min(d, dist[idx + size + 1] + 1.414);
      d = Math.min(d, dist[idx + size - 1] + 1.414);
      dist[idx] = d;
    }
  }

  return dist;
}

/**
 * Runs genuine pixel-by-pixel binary mask intersection & 2D Chamfer Distance Transform
 * comparing the ground-truth blueprint (clocking 0 deg) vs the reconstructed 3D solid.
 */
export function computeRasterPixelDiff(
  spec: ExtractedBlueprintSpec,
  viewMode: MetrologyViewMode,
  envelope: ToleranceEnvelope = 'NOMINAL',
  overrideClockingDeg?: number,
): RasterDiffResult {
  const size = 128;
  const clocking =
    overrideClockingDeg !== undefined
      ? overrideClockingDeg
      : spec.reconstructionClockingOffsetDeg;

  const ref = rasterizeProjectionMask(spec, viewMode, 0, 'NOMINAL', size);
  const pred = rasterizeProjectionMask(spec, viewMode, clocking, envelope, size);

  let intersection = 0;
  let union = 0;
  let excess = 0;
  let missing = 0;

  for (let i = 0; i < size * size; i++) {
    const a = ref.mask[i];
    const b = pred.mask[i];
    if (a === 1 && b === 1) intersection++;
    if (a === 1 || b === 1) union++;
    if (a === 0 && b === 1) excess++;
    if (a === 1 && b === 0) missing++;
  }

  const pixelIou = union > 0 ? intersection / union : 1;

  // Symmetric Chamfer & Hausdorff distance on boundary contours
  const distRef = computeDistanceField(ref.mask, size);
  const distPred = computeDistanceField(pred.mask, size);
  const ptsPred = extractBoundaryPixels(pred.mask, size);
  const ptsRef = extractBoundaryPixels(ref.mask, size);

  const edgeDists: number[] = [];
  for (const [x, y] of ptsPred) edgeDists.push(distRef[y * size + x] * ref.mmPerPixel);
  for (const [x, y] of ptsRef) edgeDists.push(distPred[y * size + x] * ref.mmPerPixel);
  edgeDists.sort((a, b) => a - b);

  const chamferMeanMm =
    edgeDists.length > 0
      ? edgeDists.reduce((s, v) => s + v, 0) / edgeDists.length
      : 0;
  const hausdorff95Mm =
    edgeDists.length > 0
      ? edgeDists[Math.min(edgeDists.length - 1, Math.floor(edgeDists.length * 0.95))]
      : 0;
  const hausdorffMaxMm =
    edgeDists.length > 0 ? edgeDists[edgeDists.length - 1] : 0;

  return {
    gridSize: size,
    mmPerPixel: Number(ref.mmPerPixel.toFixed(3)),
    pixelIou: Number(pixelIou.toFixed(4)),
    intersectionCount: intersection,
    unionCount: union,
    excessCount: excess,
    missingCount: missing,
    chamferMeanMm: Number(chamferMeanMm.toFixed(3)),
    hausdorff95Mm: Number(hausdorff95Mm.toFixed(3)),
    hausdorffMaxMm: Number(hausdorffMaxMm.toFixed(3)),
  };
}

/**
 * Multi-iteration coordinate-descent optimizer maximizing exact pixel-level raster IoU
 * over Datum C rotational clocking phase.
 */
export function runClosedLoopOptimizer(
  spec: ExtractedBlueprintSpec,
  viewMode: MetrologyViewMode,
  envelope: ToleranceEnvelope = 'NOMINAL',
): ClosedLoopOptimizationTrace {
  let currentDeg = spec.reconstructionClockingOffsetDeg;
  let currentEval = computeRasterPixelDiff(spec, viewMode, envelope, currentDeg);
  const initialIou = currentEval.pixelIou;

  const iterations: OptimizerIteration[] = [
    {
      iteration: 0,
      clockingOffsetDeg: Number(currentDeg.toFixed(2)),
      pixelIou: currentEval.pixelIou,
      hausdorffMm: currentEval.hausdorff95Mm,
      stepDeltaDeg: 0,
    },
  ];

  // Adaptive step coordinate descent over the real raster IoU objective
  const stepSchedule = [2.0, 1.0, 0.5, 0.25, 0.1];
  let iter = 1;

  for (const step of stepSchedule) {
    let improved = true;
    let guard = 0;
    while (improved && guard < 4) {
      improved = false;
      guard++;
      const minusDeg = Number((currentDeg - step).toFixed(3));
      const plusDeg = Number((currentDeg + step).toFixed(3));
      const evalMinus = computeRasterPixelDiff(spec, viewMode, envelope, minusDeg);
      const evalPlus = computeRasterPixelDiff(spec, viewMode, envelope, plusDeg);

      if (evalMinus.pixelIou > currentEval.pixelIou + 1e-4 && evalMinus.pixelIou >= evalPlus.pixelIou) {
        currentDeg = minusDeg;
        currentEval = evalMinus;
        iterations.push({
          iteration: iter++,
          clockingOffsetDeg: Number(currentDeg.toFixed(2)),
          pixelIou: currentEval.pixelIou,
          hausdorffMm: currentEval.hausdorff95Mm,
          stepDeltaDeg: -step,
        });
        improved = true;
      } else if (evalPlus.pixelIou > currentEval.pixelIou + 1e-4) {
        currentDeg = plusDeg;
        currentEval = evalPlus;
        iterations.push({
          iteration: iter++,
          clockingOffsetDeg: Number(currentDeg.toFixed(2)),
          pixelIou: currentEval.pixelIou,
          hausdorffMm: currentEval.hausdorff95Mm,
          stepDeltaDeg: step,
        });
        improved = true;
      }
    }
  }

  // Final snap to 0.00 if within 0.2 deg of exact Datum C lock
  if (Math.abs(currentDeg) <= 0.2 && Math.abs(currentDeg) > 0) {
    const snapEval = computeRasterPixelDiff(spec, viewMode, envelope, 0);
    if (snapEval.pixelIou >= currentEval.pixelIou) {
      iterations.push({
        iteration: iter++,
        clockingOffsetDeg: 0,
        pixelIou: snapEval.pixelIou,
        hausdorffMm: snapEval.hausdorff95Mm,
        stepDeltaDeg: Number((-currentDeg).toFixed(2)),
      });
      currentDeg = 0;
      currentEval = snapEval;
    }
  }

  return {
    initialOffsetDeg: spec.reconstructionClockingOffsetDeg,
    finalOffsetDeg: Number(currentDeg.toFixed(2)),
    initialIou,
    finalIou: currentEval.pixelIou,
    iterations: iterations.slice(0, 8),
  };
}
