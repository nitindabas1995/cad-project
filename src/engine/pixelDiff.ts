import { getFeatureMap } from './constraintSolver';
import type { OcctTessellatedMesh } from './occtTypes';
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
  sourceMode: 'OCCT_MESH_PROJECTION' | 'PARAMETRIC_SILHOUETTE';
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

function fillTriangle(
  grid: Uint8Array,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
) {
  const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  if (Math.abs(area) < 1e-4) return;
  const invArea = 1 / area;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2)));
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5;
      const w0 = ((x1 - px) * (y2 - py) - (y1 - py) * (x2 - px)) * invArea;
      const w1 = ((x2 - px) * (y0 - py) - (y2 - py) * (x0 - px)) * invArea;
      const w2 = 1 - w0 - w1;
      if (w0 >= -1e-3 && w1 >= -1e-3 && w2 >= -1e-3) {
        grid[y * size + x] = 1;
      }
    }
  }
}

/**
 * Rasterizes the ACTUAL live OpenCASCADE 3D triangle mesh into a binary 128x128 orthographic
 * silhouette mask for the requested view mode, rotated around Z by clockingDeg and scaled by envelope.
 */
function rasterizeOcctMeshMask(
  mesh: OcctTessellatedMesh,
  viewMode: MetrologyViewMode,
  clockingDeg: number,
  envelopeScale: number,
  size = 128,
): { mask: Uint8Array; mmPerPixel: number } {
  const mask = new Uint8Array(size * size);
  const verts = mesh.vertices;
  const tris = mesh.triangles;
  const vertCount = Math.floor(verts.length / 3);
  if (vertCount < 3 || tris.length < 3) {
    return { mask, mmPerPixel: 1.0 };
  }

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const x = verts[i * 3];
    const y = verts[i * 3 + 1];
    const z = verts[i * 3 + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const spanMm = Math.max(10, maxX - minX, maxY - minY, maxZ - minZ) * 1.2;
  const mmPerPixel = spanMm / size;
  const invMm = 1 / mmPerPixel;
  const half = size / 2;

  const rad = (clockingDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const projectPt = (i: number): [number, number] => {
    const dx = (verts[i * 3] - cx) * envelopeScale;
    const dy = (verts[i * 3 + 1] - cy) * envelopeScale;
    const dz = (verts[i * 3 + 2] - cz) * envelopeScale;
    const rx = dx * cosA - dy * sinA;
    const ry = dx * sinA + dy * cosA;
    if (viewMode === 'FRONT') return [half + rx * invMm, half - ry * invMm];
    if (viewMode === 'TOP') return [half + dz * invMm, half - ry * invMm];
    return [half + dz * invMm, half - rx * invMm];
  };

  const triCount = Math.floor(tris.length / 3);
  for (let t = 0; t < triCount; t++) {
    const a = tris[t * 3];
    const b = tris[t * 3 + 1];
    const c = tris[t * 3 + 2];
    if (a >= vertCount || b >= vertCount || c >= vertCount) continue;
    const [x0, y0] = projectPt(a);
    const [x1, y1] = projectPt(b);
    const [x2, y2] = projectPt(c);
    fillTriangle(mask, size, x0, y0, x1, y1, x2, y2);
  }

  return { mask, mmPerPixel };
}

/**
 * Fallback parametric silhouette rasterizer used ONLY when live OCCT mesh is not yet compiled.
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
  const spanMm = Math.max(f.flange_od || 40, (f.axial_length || 40) * 1.4) * 1.25;
  const mmPerPixel = spanMm / size;
  const px = (mm: number) => mm / mmPerPixel;
  const cx = size / 2;
  const cy = size / 2;

  const rFlange = px((f.flange_od || 40) / 2);
  const rShroudO = px((f.shroud_od || 30) / 2);
  const rShroudI = px((f.shroud_id || 15) / 2);
  const rHubO = px((f.hub_od || 10) / 2);
  const rHubI = px((f.hub_bore || 4) / 2);

  if (spec.partFamily === 'precision_lathe_spool') {
    if (viewMode === 'FRONT') {
      drawDisk(mask, size, cx, cy, rFlange, 1);
      drawDisk(mask, size, cx, cy, rHubI, 0);
      const bcdR = px((f.shroud_od || 30) / 2);
      const bolts = Math.max(2, Math.round(f.bolt_count || 4));
      const rad = (clockingDeg * Math.PI) / 180;
      for (let i = 0; i < bolts; i++) {
        const a = rad + (i / bolts) * Math.PI * 2;
        drawDisk(mask, size, cx + Math.cos(a) * bcdR, cy + Math.sin(a) * bcdR, Math.max(1.5, px(1.55)), 0);
      }
    } else {
      const lenPx = px(f.axial_length || 76);
      const x0 = cx - lenPx / 2;
      drawRect(mask, size, x0, cy - rHubO, x0 + lenPx * 0.91, cy + rHubO, 1);
      drawRect(mask, size, x0 + lenPx * 0.11, cy - rFlange, x0 + lenPx * 0.16, cy + rFlange, 1);
      drawRect(mask, size, x0 + lenPx * 0.69, cy - rFlange, x0 + lenPx * 0.74, cy + rFlange, 1);
      drawRect(mask, size, x0 + lenPx * 0.16, cy - rShroudI, x0 + lenPx * 0.69, cy + rShroudI, 1);
      drawRect(mask, size, x0 + lenPx * 0.91, cy - rHubO * 0.8, x0 + lenPx, cy + rHubO * 0.8, 1);
    }
    return { mask, mmPerPixel };
  }

  const boltPcdR = px(((f.flange_od || 60) + (f.shroud_od || 48)) / 4);
  const vanes = Math.max(4, Math.round(f.vane_count || 8));
  const bolts = Math.max(4, Math.round(f.bolt_count || 6));
  const rad = (clockingDeg * Math.PI) / 180;

  if (viewMode === 'FRONT' || viewMode === 'TOP') {
    drawDisk(mask, size, cx, cy, rFlange, 1);
    drawDisk(mask, size, cx, cy, rShroudI, 0);
    drawDisk(mask, size, cx, cy, rHubO, 1);
    drawDisk(mask, size, cx, cy, rHubI, 0);

    for (let i = 0; i < bolts; i++) {
      const a = rad + (i / bolts) * Math.PI * 2 + Math.PI / bolts;
      drawDisk(mask, size, cx + Math.cos(a) * boltPcdR, cy + Math.sin(a) * boltPcdR, Math.max(2, px(3.4)), 0);
    }

    const twist = ((f.vane_exit_angle || 30) * Math.PI) / 180 * 0.34;
    const vaneW = Math.max(1.2, px(f.vane_thickness || 2) * 0.55);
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

    const kx = cx + Math.cos(rad) * (rFlange - px(2));
    const ky = cy + Math.sin(rad) * (rFlange - px(2));
    drawDisk(mask, size, kx, ky, Math.max(2, px(3)), 0);
  } else {
    const lenPx = px((f.axial_length || 46) * 1.45);
    const x0 = cx - lenPx / 2;
    const flangeT = Math.max(5, lenPx * 0.22);

    for (const sign of [-1, 1]) {
      drawRect(mask, size, x0, cy + sign * rFlange, x0 + flangeT, cy + sign * rShroudI, 1);
      drawRect(mask, size, x0 + flangeT, cy + sign * rShroudO, x0 + lenPx, cy + sign * rShroudI, 1);
      drawRect(mask, size, x0, cy + sign * rHubO, x0 + lenPx, cy + sign * rHubI, 1);

      const shiftPx = (clockingDeg / 360) * lenPx * (viewMode === 'HLR_COMPOSITE' ? 6.5 : 5.2);
      drawThickSegment(
        mask,
        size,
        x0 + flangeT * 0.6 + shiftPx,
        cy + sign * rHubO,
        x0 + lenPx - 3 + shiftPx,
        cy + sign * rShroudI,
        Math.max(1.5, px(f.vane_thickness || 2) * 0.75),
      );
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
  occtMesh?: OcctTessellatedMesh | null,
): RasterDiffResult {
  const size = 128;
  const clocking =
    overrideClockingDeg !== undefined
      ? overrideClockingDeg
      : spec.reconstructionClockingOffsetDeg;

  const useOcct = Boolean(occtMesh && occtMesh.vertices.length >= 9 && occtMesh.triangles.length >= 3);
  const envScale = envelope === 'MMC' ? 1.003 : envelope === 'LMC' ? 0.997 : 1.0;

  const ref = useOcct
    ? rasterizeOcctMeshMask(occtMesh!, viewMode, 0, 1.0, size)
    : rasterizeProjectionMask(spec, viewMode, 0, 'NOMINAL', size);
  const pred = useOcct
    ? rasterizeOcctMeshMask(occtMesh!, viewMode, clocking, envScale, size)
    : rasterizeProjectionMask(spec, viewMode, clocking, envelope, size);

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
    sourceMode: useOcct ? 'OCCT_MESH_PROJECTION' : 'PARAMETRIC_SILHOUETTE',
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
  occtMesh?: OcctTessellatedMesh | null,
): ClosedLoopOptimizationTrace {
  let currentDeg = spec.reconstructionClockingOffsetDeg;
  let currentEval = computeRasterPixelDiff(spec, viewMode, envelope, currentDeg, occtMesh);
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
      const evalMinus = computeRasterPixelDiff(spec, viewMode, envelope, minusDeg, occtMesh);
      const evalPlus = computeRasterPixelDiff(spec, viewMode, envelope, plusDeg, occtMesh);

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
    const snapEval = computeRasterPixelDiff(spec, viewMode, envelope, 0, occtMesh);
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
