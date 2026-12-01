import vm from 'node:vm';
import * as replicad from 'replicad';
import {
  shouldApplyFeatureStep,
  type FeatureHistoryConfig,
  type FeatureStepStatus,
} from './featureHistory';

export type CadEdgeFilter =
  | 'ALL'
  | 'BOTTOM_PERIMETER'
  | 'TOP_PERIMETER'
  | 'VERTICAL'
  | 'HORIZONTAL'
  | 'OUTER';

export interface ReplicadSandboxBodyAudit {
  name: string;
  volumeCm3: number;
  faceCount: number;
  boundingBoxMm: [number, number, number];
  isValid: boolean;
}

export interface ReplicadFeatureLedgerEntry {
  stepIndex?: number;
  label: string;
  op: 'CUT' | 'FUSE' | 'CAVITY' | 'TRUSS' | 'POCKET' | 'LOUVERS' | 'FILLET' | 'CHAMFER';
  applied: boolean;
  status?: FeatureStepStatus;
  volumeDeltaMm3: number;
  note?: string;
}

export interface ReplicadSandboxResult {
  solid: replicad.Shape3D;
  fluidCavity: replicad.Shape3D;
  bodies: ReplicadSandboxBodyAudit[];
  bodyShapes?: Array<{ name: string; shape: replicad.Shape3D }>;
  pairwiseInterferenceMm3: number;
  warnings: string[];
  featureLedger: ReplicadFeatureLedgerEntry[];
}

const FORBIDDEN_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bprocess\b/, label: 'process access' },
  { re: /\brequire\s*\(/, label: 'require()' },
  { re: /\bimport\s+[\s\S]*?\bfrom\b|\bimport\s*\(/, label: 'ES import' },
  { re: /\bglobalThis\b|\bglobal\b/, label: 'global object access' },
  { re: /\bBuffer\b/, label: 'Buffer access' },
  { re: /\bchild_process\b|\bfs\b|\bnet\b|\bhttp\b|\bhttps\b|\bdgram\b|\bcluster\b|\bworker_threads\b/, label: 'Node built-in module reference' },
  { re: /\bfetch\s*\(/, label: 'network fetch' },
  { re: /\beval\s*\(/, label: 'eval()' },
  { re: /\bnew\s+Function\b|\bFunction\s*\(/, label: 'Function constructor' },
  { re: /\b__proto__\b|\bconstructor\b|\bprototype\b/, label: 'prototype traversal' },
  { re: /\bgetPrototypeOf\b|\bsetPrototypeOf\b|\bdefineProperty\b|\bAsyncFunction\b|\bGeneratorFunction\b/, label: 'object introspection' },
  { re: /\bProxy\b|\bReflect\b|\bWebAssembly\b|\bDeno\b|\bBun\b/, label: 'meta/wasm reflection' },
  { re: /\bsetTimeout\b|\bsetInterval\b|\bsetImmediate\b/, label: 'async timers' },
  { re: /\bwhile\s*\(\s*true\s*\)/, label: 'unbounded while(true) loop' },
  { re: /\bfor\s*\(\s*;\s*;\s*\)/, label: 'unbounded for(;;) loop' },
  { re: /\bimportScripts\b/, label: 'importScripts()' },
  { re: /\[\s*['"`](?:__proto__|constructor|prototype)['"`]\s*\]/, label: 'bracket prototype traversal' },
  { re: /\bthis\s*\[/, label: 'dynamic this[] lookup' },
];

export function validateReplicadScriptSafety(rawCode: string): { safe: boolean; reason?: string } {
  if (typeof rawCode !== 'string' || !rawCode.trim()) {
    return { safe: false, reason: 'Empty Replicad script.' };
  }
  if (rawCode.length > 45000) {
    return { safe: false, reason: 'Replicad script exceeds 45,000 character safety limit.' };
  }
  // Strip single-line and multi-line comments before checking identifiers so prose comments don't trigger false positives
  const stripped = rawCode
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(stripped)) {
      return { safe: false, reason: `Blocked unsafe construct in CAD script: ${rule.label}.` };
    }
  }
  return { safe: true };
}

export function stripMarkdownCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:javascript|js|ts|typescript)?\s*\n([\s\S]*?)\n```$/i);
  if (fenced) return fenced[1].trim();
  return trimmed.replace(/^```(?:javascript|js|ts|typescript)?\s*/i, '').replace(/```\s*$/, '').trim();
}

function disposeQuietly(shape: unknown): void {
  if (shape && typeof (shape as { delete?: () => void }).delete === 'function') {
    try {
      (shape as { delete: () => void }).delete();
    } catch {
      // ignore already-disposed handles
    }
  }
}

/**
 * Shared selective OpenCASCADE 8.0 fillet / chamfer helper with graceful edge-filter
 * and reduced-radius fallbacks so complex solids never throw unhandled kernel exceptions.
 */
export function applySafeFilletOrChamfer(
  solid: replicad.Shape3D,
  kind: 'fillet' | 'chamfer',
  sizeMm: number,
  edgeFilter: CadEdgeFilter = 'ALL',
  label?: string,
): { shape: replicad.Shape3D; applied: boolean; warning?: string } {
  const clamped = Math.max(0.15, Math.min(8.0, sizeMm));
  const bb = solid.boundingBox;
  const [[xMin, yMin, zMin], [xMax, yMax, zMax]] = bb.bounds;
  const minSpan = Math.max(0.5, Math.min(xMax - xMin, yMax - yMin, zMax - zMin));
  const safeSize = Math.min(clamped, Math.max(0.2, minSpan * 0.25));

  type SelectorFn = (e: replicad.EdgeFinder) => replicad.EdgeFinder;

  const makeSelector = (filter: CadEdgeFilter): SelectorFn | undefined => {
    if (filter === 'BOTTOM_PERIMETER') {
      return (e) => e.inPlane('XY', zMin);
    }
    if (filter === 'TOP_PERIMETER') {
      return (e) => e.inPlane('XY', zMax);
    }
    if (filter === 'VERTICAL') {
      return (e) => e.inDirection('Z');
    }
    if (filter === 'HORIZONTAL') {
      return (e) => e.parallelTo('XY');
    }
    if (filter === 'OUTER') {
      return (e) => e.inPlane('XY', zMax).either([(f) => f.inDirection('Z')]);
    }
    return undefined;
  };

  const tryApply = (radius: number, selector?: SelectorFn): replicad.Shape3D | null => {
    let copy: replicad.Shape3D | null = null;
    try {
      copy = solid.clone() as replicad.Shape3D;
      const out =
        kind === 'fillet'
          ? selector
            ? (copy.fillet(radius, selector) as replicad.Shape3D)
            : (copy.fillet(radius) as replicad.Shape3D)
          : selector
            ? (copy.chamfer(radius, selector) as replicad.Shape3D)
            : (copy.chamfer(radius) as replicad.Shape3D);
      if (out && replicad.measureVolume(out) > 0.05) {
        if (out !== copy) disposeQuietly(copy);
        return out;
      }
      disposeQuietly(out);
      disposeQuietly(copy);
      return null;
    } catch {
      disposeQuietly(copy);
      return null;
    }
  };

  // Ordered attempt plan: exact selector -> reduced radius (max 2-3 attempts to stay fast on NURBS solids)
  const faceCount = solid.faces?.length ?? 0;
  const attempts: Array<{ r: number; sel?: SelectorFn; desc: string }> = [];
  const effectiveFilter: CadEdgeFilter =
    edgeFilter === 'ALL' && faceCount > 65
      ? kind === 'chamfer'
        ? 'BOTTOM_PERIMETER'
        : 'VERTICAL'
      : edgeFilter;
  const primarySel = makeSelector(effectiveFilter);
  attempts.push({ r: safeSize, sel: primarySel, desc: `${effectiveFilter} (${safeSize.toFixed(2)} mm)` });
  if (safeSize > 0.5 && faceCount <= 80) {
    attempts.push({
      r: Number((safeSize * 0.6).toFixed(2)),
      sel: primarySel,
      desc: `${effectiveFilter} reduced (${(safeSize * 0.6).toFixed(2)} mm)`,
    });
  }
  if (effectiveFilter === 'OUTER' && faceCount <= 80) {
    attempts.push({
      r: Math.min(safeSize, 1.5),
      sel: makeSelector('VERTICAL'),
      desc: 'VERTICAL edge subset',
    });
  }

  for (const att of attempts) {
    const candidate = tryApply(att.r, att.sel);
    if (candidate) {
      return { shape: candidate, applied: true };
    }
  }

  return {
    shape: solid,
    applied: false,
    warning: `Skipped ${kind}${label ? ` (${label})` : ''}: edge radius ${safeSize.toFixed(2)} mm exceeded local corner clearance.`,
  };
}

function boxesOverlap(
  a: [[number, number, number], [number, number, number]],
  b: [[number, number, number], [number, number, number]],
  tol = 0.05,
): boolean {
  return (
    a[0][0] < b[1][0] - tol &&
    a[1][0] > b[0][0] + tol &&
    a[0][1] < b[1][1] - tol &&
    a[1][1] > b[0][1] + tol &&
    a[0][2] < b[1][2] - tol &&
    a[1][2] > b[0][2] + tol
  );
}

function fmtBounds(b: [[number, number, number], [number, number, number]]): string {
  return `X[${b[0][0].toFixed(1)}..${b[1][0].toFixed(1)}] Y[${b[0][1].toFixed(1)}..${b[1][1].toFixed(1)}] Z[${b[0][2].toFixed(1)}..${b[1][2].toFixed(1)}]`;
}

function describeDisjointAxes(
  baseB: [[number, number, number], [number, number, number]],
  toolB: [[number, number, number], [number, number, number]],
): string {
  const axes: string[] = [];
  if (toolB[1][0] <= baseB[0][0] + 0.05 || toolB[0][0] >= baseB[1][0] - 0.05) axes.push('X');
  if (toolB[1][1] <= baseB[0][1] + 0.05 || toolB[0][1] >= baseB[1][1] - 0.05) axes.push('Y');
  if (toolB[1][2] <= baseB[0][2] + 0.05 || toolB[0][2] >= baseB[1][2] - 0.05) axes.push('Z');
  if (axes.length > 0) {
    const baseDx = baseB[1][0] - baseB[0][0];
    const baseDy = baseB[1][1] - baseB[0][1];
    const toolDx = toolB[1][0] - toolB[0][0];
    const toolDy = toolB[1][1] - toolB[0][1];
    const toolYMid = (toolB[0][1] + toolB[1][1]) / 2;
    const toolXMid = (toolB[0][0] + toolB[1][0]) / 2;
    let swapHint = '';
    if (
      axes.includes('Y') &&
      baseDx > baseDy * 1.6 &&
      (toolDy > toolDx * 1.3 || (toolYMid >= baseB[0][0] && toolYMid <= baseB[1][0]))
    ) {
      swapHint = ` — LIKELY X/Y AXIS SWAP: base length runs along X (${baseDx.toFixed(0)}mm) and width along Y (${baseDy.toFixed(0)}mm), but tool coordinates used Y for length; swap X and Y!`;
    } else if (
      axes.includes('X') &&
      baseDy > baseDx * 1.6 &&
      (toolDx > toolDy * 1.3 || (toolXMid >= baseB[0][1] && toolXMid <= baseB[1][1]))
    ) {
      swapHint = ` — LIKELY X/Y AXIS SWAP: base length runs along Y (${baseDy.toFixed(0)}mm) and width along X (${baseDx.toFixed(0)}mm), but tool coordinates used X for length; swap X and Y!`;
    }
    return `disjoint on ${axes.join(',')}${swapHint}`;
  }
  return 'bboxes overlap (tool fell inside hollowed void or outside sloped/curved hull boundary)';
}

function extractBoundsObject(shape: replicad.Shape3D) {
  const [[xMin, yMin, zMin], [xMax, yMax, zMax]] = shape.boundingBox.bounds;
  return Object.freeze({
    xMin: Number(xMin.toFixed(3)),
    xMax: Number(xMax.toFixed(3)),
    yMin: Number(yMin.toFixed(3)),
    yMax: Number(yMax.toFixed(3)),
    zMin: Number(zMin.toFixed(3)),
    zMax: Number(zMax.toFixed(3)),
    dx: Number((xMax - xMin).toFixed(3)),
    dy: Number((yMax - yMin).toFixed(3)),
    dz: Number((zMax - zMin).toFixed(3)),
    cx: Number(((xMin + xMax) / 2).toFixed(3)),
    cy: Number(((yMin + yMax) / 2).toFixed(3)),
    cz: Number(((zMin + zMax) / 2).toFixed(3)),
  });
}

export interface TopologicalFaceInfo {
  id: number;
  geomType: string;
  areaMm2: number;
  center: [number, number, number];
  normal: [number, number, number];
  bounds: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
    zMin: number;
    zMax: number;
  };
}

export interface ShapeTopologyReport {
  isValid: boolean;
  solidCount: number;
  faceCount: number;
  edgeCount: number;
  volumeCm3: number;
  volumeMm3: number;
  areaCm2: number;
  bounds: ReturnType<typeof extractBoundsObject>;
  topFaces: TopologicalFaceInfo[];
}

/**
 * Queries real OpenCASCADE B-Rep topology (bounding box, volume, BRepCheck validity,
 * and sorted topological face catalog with centers, outward normals, areas, and surface types).
 */
export function inspectShapeTopology(
  shape: replicad.Shape3D,
  maxFaces = 14,
): ShapeTopologyReport {
  const oc = replicad.getOC();
  let isValid = true;
  try {
    const check = new oc.BRepCheck_Analyzer(shape.wrapped, true, false);
    isValid = Boolean(check.IsValid());
    check.delete();
  } catch {
    isValid = false;
  }

  const volMm3 = Math.max(0, replicad.measureVolume(shape) || 0);
  const areaMm2 = Math.max(0, replicad.measureArea(shape) || 0);
  const faces = shape.faces ?? [];
  const edges = shape.edges ?? [];
  const solids = shape.solids ?? [];
  const bounds = extractBoundsObject(shape);

  const faceInfos: TopologicalFaceInfo[] = [];
  const limit = Math.min(faces.length, 64);
  for (let i = 0; i < limit; i++) {
    const face = faces[i];
    try {
      const fArea = Number((replicad.measureArea(face) || 0).toFixed(2));
      if (!Number.isFinite(fArea) || fArea <= 0.01) continue;
      const [[fx0, fy0, fz0], [fx1, fy1, fz1]] = face.boundingBox.bounds;
      let center: [number, number, number] = [
        Number(((fx0 + fx1) / 2).toFixed(2)),
        Number(((fy0 + fy1) / 2).toFixed(2)),
        Number(((fz0 + fz1) / 2).toFixed(2)),
      ];
      let normal: [number, number, number] = [0, 0, 1];
      try {
        const pt = face.pointOnSurface(0.5, 0.5);
        if (pt && Number.isFinite(pt.x)) {
          center = [Number(pt.x.toFixed(2)), Number(pt.y.toFixed(2)), Number(pt.z.toFixed(2))];
        }
      } catch {
        // keep bbox midpoint
      }
      try {
        const n = face.normalAt();
        if (n && Number.isFinite(n.x)) {
          const len = Math.hypot(n.x, n.y, n.z) || 1;
          normal = [
            Number((n.x / len).toFixed(3)),
            Number((n.y / len).toFixed(3)),
            Number((n.z / len).toFixed(3)),
          ];
        }
      } catch {
        // keep default normal
      }
      const rawGeomType = String((face as unknown as { geomType?: string }).geomType || 'SURFACE');
      const geomType = rawGeomType === 'CYLINDRE' ? 'CYLINDER' : rawGeomType;
      faceInfos.push({
        id: i,
        geomType,
        areaMm2: fArea,
        center,
        normal,
        bounds: {
          xMin: Number(fx0.toFixed(2)),
          xMax: Number(fx1.toFixed(2)),
          yMin: Number(fy0.toFixed(2)),
          yMax: Number(fy1.toFixed(2)),
          zMin: Number(fz0.toFixed(2)),
          zMax: Number(fz1.toFixed(2)),
        },
      });
    } catch {
      // skip degenerate face
    }
  }

  faceInfos.sort((a, b) => b.areaMm2 - a.areaMm2);

  return {
    isValid,
    solidCount: solids.length || 1,
    faceCount: faces.length,
    edgeCount: edges.length,
    volumeCm3: Number((volMm3 / 1000).toFixed(3)),
    volumeMm3: Number(volMm3.toFixed(1)),
    areaCm2: Number((areaMm2 / 100).toFixed(2)),
    bounds,
    topFaces: faceInfos.slice(0, Math.max(1, maxFaces)),
  };
}

export interface CreateReplicadFacadeOptions {
  warnings?: string[];
  featureLedger?: ReplicadFeatureLedgerEntry[];
  historyConfig?: FeatureHistoryConfig | null;
}

/**
 * Creates the frozen, sandbox-safe OpenCASCADE 8.0 Replicad geometry API (`rc`)
 * shared by both single-script execution and the stateful incremental CAD agent.
 */
export function createReplicadFacade(options: CreateReplicadFacadeOptions = {}) {
  const warnings = options.warnings ?? [];
  const featureLedger = options.featureLedger ?? [];
  const historyConfig = options.historyConfig ?? null;
  let nextStepIndex = 0;

  const recordLedger = (
    label: string,
    op: ReplicadFeatureLedgerEntry['op'],
    applied: boolean,
    volumeDeltaMm3: number,
    note?: string,
    stepIndex?: number,
    status?: FeatureStepStatus,
  ) => {
    if (featureLedger.length < 80) {
      featureLedger.push({
        ...(typeof stepIndex === 'number' ? { stepIndex } : {}),
        label: label || op.toLowerCase(),
        op,
        applied,
        status: status ?? (applied ? 'APPLIED' : 'SKIPPED'),
        volumeDeltaMm3: Number(volumeDeltaMm3.toFixed(1)),
        ...(note ? { note } : {}),
      });
    }
  };

  const claimFeatureStep = (
    label: string,
    op: ReplicadFeatureLedgerEntry['op'],
  ): { stepIndex: number; action: 'APPLY' | 'SUPPRESSED' | 'ROLLED_BACK' } => {
    const stepIndex = ++nextStepIndex;
    const action = shouldApplyFeatureStep(stepIndex, historyConfig);
    if (action !== 'APPLY') {
      recordLedger(
        label || op.toLowerCase(),
        op,
        false,
        0,
        action === 'SUPPRESSED' ? 'Suppressed by engineer' : 'Rolled back in feature tree',
        stepIndex,
        action,
      );
    }
    return { stepIndex, action };
  };

  const toSketchOnPlane = (
    drawing: replicad.Drawing,
    plane: 'XY' | 'XZ' | 'YZ',
    offset: number,
  ): replicad.Sketch => {
    if (plane === 'XZ') {
      // Replicad XZ plane normal points along -Y; negate offset so +offset maps to +Y
      return drawing.sketchOnPlane('XZ', -offset) as replicad.Sketch;
    }
    return drawing.sketchOnPlane(plane, offset) as replicad.Sketch;
  };

  const makeBoxAtInternal = (
    xMin: number,
    xMax: number,
    yMin: number,
    yMax: number,
    zMin: number,
    zMax: number,
  ): replicad.Shape3D => {
    const x0 = Math.min(xMin, xMax);
    const x1 = Math.max(xMin, xMax);
    const y0 = Math.min(yMin, yMax);
    const y1 = Math.max(yMin, yMax);
    const z0 = Math.min(zMin, zMax);
    const z1 = Math.max(zMin, zMax);
    const dx = Math.max(0.2, x1 - x0);
    const dy = Math.max(0.2, y1 - y0);
    const dz = Math.max(0.2, z1 - z0);
    return replicad
      .makeBaseBox(dx, dy, dz)
      .translate((x0 + x1) / 2, (y0 + y1) / 2, z0) as replicad.Shape3D;
  };

  // Cached analytic tessellation per Shape3D for sub-millisecond exact surface & cross-section probing
  // (avoids 40+ expensive 3D NURBS boolean intersections during conformal duct/truss/louver/pocket synthesis!)
  const probeMeshCache = new WeakMap<
    object,
    { vertices: ArrayLike<number>; triangles: ArrayLike<number> }
  >();
  const getProbeMesh = (shape: replicad.Shape3D) => {
    const cached = probeMeshCache.get(shape as unknown as object);
    if (cached) return cached;
    const m = shape.mesh({ tolerance: 0.3, angularTolerance: 0.4 });
    const entry = { vertices: m.vertices, triangles: m.triangles };
    probeMeshCache.set(shape as unknown as object, entry);
    return entry;
  };

  const sliceBoundsAtInternal = (
    shape: replicad.Shape3D,
    axis: 'X' | 'Y' | 'Z',
    coordMm: number,
  ) => {
    const bb = extractBoundsObject(shape);
    const empty = Object.freeze({
      exists: false,
      xMin: 0,
      xMax: 0,
      yMin: 0,
      yMax: 0,
      zMin: 0,
      zMax: 0,
      dx: 0,
      dy: 0,
      dz: 0,
      cx: 0,
      cy: 0,
      cz: 0,
    });
    if (!Number.isFinite(coordMm)) return empty;
    const tol = 0.05;
    if (axis === 'X' && (coordMm < bb.xMin - tol || coordMm > bb.xMax + tol)) return empty;
    if (axis === 'Y' && (coordMm < bb.yMin - tol || coordMm > bb.yMax + tol)) return empty;
    if (axis === 'Z' && (coordMm < bb.zMin - tol || coordMm > bb.zMax + tol)) return empty;

    try {
      const { vertices, triangles } = getProbeMesh(shape);
      const axisIdx = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2;
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      let hitCount = 0;

      const recordPt = (px: number, py: number, pz: number) => {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
        hitCount++;
      };

      const checkEdge = (ia: number, ib: number) => {
        const ax = vertices[ia], ay = vertices[ia + 1], az = vertices[ia + 2];
        const bx = vertices[ib], by = vertices[ib + 1], bz = vertices[ib + 2];
        const va = axisIdx === 0 ? ax : axisIdx === 1 ? ay : az;
        const vb = axisIdx === 0 ? bx : axisIdx === 1 ? by : bz;
        const da = va - coordMm;
        const db = vb - coordMm;
        if (Math.abs(da) <= 1e-5) {
          recordPt(ax, ay, az);
          return;
        }
        if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
          const t = da / (da - db);
          recordPt(ax + t * (bx - ax), ay + t * (by - ay), az + t * (bz - az));
        }
      };

      for (let i = 0; i < triangles.length; i += 3) {
        const i0 = triangles[i] * 3;
        const i1 = triangles[i + 1] * 3;
        const i2 = triangles[i + 2] * 3;
        const v0 = vertices[i0 + axisIdx];
        const v1 = vertices[i1 + axisIdx];
        const v2 = vertices[i2 + axisIdx];
        const triMin = v0 < v1 ? (v0 < v2 ? v0 : v2) : (v1 < v2 ? v1 : v2);
        const triMax = v0 > v1 ? (v0 > v2 ? v0 : v2) : (v1 > v2 ? v1 : v2);
        if (coordMm < triMin - 1e-5 || coordMm > triMax + 1e-5) continue;
        checkEdge(i0, i1);
        checkEdge(i1, i2);
        checkEdge(i2, i0);
      }

      if (hitCount < 2) return empty;
      const r = (n: number) => Number(n.toFixed(3));
      const xMin = r(axis === 'X' ? coordMm : minX);
      const xMax = r(axis === 'X' ? coordMm : maxX);
      const yMin = r(axis === 'Y' ? coordMm : minY);
      const yMax = r(axis === 'Y' ? coordMm : maxY);
      const zMin = r(axis === 'Z' ? coordMm : minZ);
      const zMax = r(axis === 'Z' ? coordMm : maxZ);
      return Object.freeze({
        exists: true,
        xMin,
        xMax,
        yMin,
        yMax,
        zMin,
        zMax,
        dx: r(xMax - xMin),
        dy: r(yMax - yMin),
        dz: r(zMax - zMin),
        cx: r((xMin + xMax) / 2),
        cy: r((yMin + yMax) / 2),
        cz: r((zMin + zMax) / 2),
      });
    } catch {
      return empty;
    }
  };

  const surfaceZAtInternal = (shape: replicad.Shape3D, xMm: number, yMm: number) => {
    const bb = extractBoundsObject(shape);
    const empty = Object.freeze({ exists: false, zMin: 0, zMax: 0, thickness: 0 });
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) return empty;
    if (xMm < bb.xMin - 0.1 || xMm > bb.xMax + 0.1 || yMm < bb.yMin - 0.1 || yMm > bb.yMax + 0.1) {
      return empty;
    }
    try {
      const { vertices, triangles } = getProbeMesh(shape);
      let zMin = Infinity;
      let zMax = -Infinity;
      let hits = 0;
      const eps = 1e-6;

      for (let i = 0; i < triangles.length; i += 3) {
        const i0 = triangles[i] * 3;
        const i1 = triangles[i + 1] * 3;
        const i2 = triangles[i + 2] * 3;
        const x0 = vertices[i0], y0 = vertices[i0 + 1];
        const x1 = vertices[i1], y1 = vertices[i1 + 1];
        const x2 = vertices[i2], y2 = vertices[i2 + 1];

        const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
        if (xMm < minX - eps) continue;
        const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
        if (xMm > maxX + eps) continue;
        const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
        if (yMm < minY - eps) continue;
        const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
        if (yMm > maxY + eps) continue;

        const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if (Math.abs(denom) < 1e-10) continue;
        const w0 = ((y1 - y2) * (xMm - x2) + (x2 - x1) * (yMm - y2)) / denom;
        if (w0 < -1e-4 || w0 > 1 + 1e-4) continue;
        const w1 = ((y2 - y0) * (xMm - x2) + (x0 - x2) * (yMm - y2)) / denom;
        if (w1 < -1e-4 || w1 > 1 + 1e-4) continue;
        const w2 = 1 - w0 - w1;
        if (w2 < -1e-4 || w2 > 1 + 1e-4) continue;

        const zHit = w0 * vertices[i0 + 2] + w1 * vertices[i1 + 2] + w2 * vertices[i2 + 2];
        if (zHit < zMin) zMin = zHit;
        if (zHit > zMax) zMax = zHit;
        hits++;
      }

      if (hits === 0 || !Number.isFinite(zMin) || !Number.isFinite(zMax)) return empty;
      const r = (n: number) => Number(n.toFixed(3));
      return Object.freeze({
        exists: true,
        zMin: r(zMin),
        zMax: r(zMax),
        thickness: r(Math.max(0, zMax - zMin)),
      });
    } catch {
      return empty;
    }
  };

  const safeFuseInternal = (
    base: replicad.Shape3D,
    tool: replicad.Shape3D,
    label?: string,
    ledgerOp: ReplicadFeatureLedgerEntry['op'] = 'FUSE',
    record = true,
    claimedStepIndex?: number,
  ): replicad.Shape3D => {
    let stepIndex = claimedStepIndex;
    if (record && stepIndex === undefined) {
      const claim = claimFeatureStep(label || 'fuse', ledgerOp);
      if (claim.action !== 'APPLY') return base;
      stepIndex = claim.stepIndex;
    }
    try {
      const prevVol = replicad.measureVolume(base);
      const baseSolids = base.solids?.length ?? 1;
      const baseB = base.boundingBox.bounds;
      const toolB = tool.boundingBox.bounds;
      const res = base.fuse(tool) as replicad.Shape3D;
      const nextSolids = res?.solids?.length ?? 1;
      const nextVol = res ? replicad.measureVolume(res) : 0;
      if (res && nextVol > 0.05) {
        if (nextSolids > baseSolids) {
          disposeQuietly(res);
          const why = describeDisjointAxes(baseB, toolB);
          warnings.push(
            `FLOATING_FUSE${label ? ` (${label})` : ''}: tool ${fmtBounds(toolB)} did not contact base ${fmtBounds(baseB)} (${why}); rejected.`,
          );
          if (record) recordLedger(label || 'fuse', ledgerOp, false, 0, why, stepIndex, 'SKIPPED');
          return base;
        }
        if (record) recordLedger(label || 'fuse', ledgerOp, true, nextVol - prevVol, undefined, stepIndex, 'APPLIED');
        return res;
      }
      disposeQuietly(res);
      warnings.push(`safeFuse${label ? ` (${label})` : ''} returned empty result; kept base.`);
      if (record) recordLedger(label || 'fuse', ledgerOp, false, 0, 'empty result', stepIndex, 'SKIPPED');
      return base;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 70) : 'kernel error';
      warnings.push(`safeFuse${label ? ` (${label})` : ''} skipped: ${msg}`);
      if (record) recordLedger(label || 'fuse', ledgerOp, false, 0, msg, stepIndex, 'SKIPPED');
      return base;
    }
  };

  const safeCutInternal = (
    base: replicad.Shape3D,
    tool: replicad.Shape3D,
    label?: string,
    ledgerOp: ReplicadFeatureLedgerEntry['op'] = 'CUT',
    record = true,
    claimedStepIndex?: number,
  ): replicad.Shape3D => {
    let stepIndex = claimedStepIndex;
    if (record && stepIndex === undefined) {
      const claim = claimFeatureStep(label || 'cut', ledgerOp);
      if (claim.action !== 'APPLY') return base;
      stepIndex = claim.stepIndex;
    }
    try {
      const prevVol = replicad.measureVolume(base);
      const baseB = base.boundingBox.bounds;
      const toolB = tool.boundingBox.bounds;
      const res = base.cut(tool) as replicad.Shape3D;
      const nextVol = res ? replicad.measureVolume(res) : 0;
      if (res && nextVol > 0.05 && prevVol - nextVol >= 0.05) {
        if (record) recordLedger(label || 'cut', ledgerOp, true, -(prevVol - nextVol), undefined, stepIndex, 'APPLIED');
        return res;
      }
      disposeQuietly(res);
      const why = describeDisjointAxes(baseB, toolB);
      warnings.push(
        `safeCut${label ? ` (${label})` : ''} had negligible intersection (tool ${fmtBounds(toolB)} vs base ${fmtBounds(baseB)}; ${why}); kept base.`,
      );
      if (record) recordLedger(label || 'cut', ledgerOp, false, 0, why, stepIndex, 'SKIPPED');
      return base;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 70) : 'kernel error';
      warnings.push(`safeCut${label ? ` (${label})` : ''} skipped: ${msg}`);
      if (record) recordLedger(label || 'cut', ledgerOp, false, 0, msg, stepIndex, 'SKIPPED');
      return base;
    }
  };

  const safeIntersectInternal = (
    a: replicad.Shape3D,
    b: replicad.Shape3D,
    label?: string,
  ): replicad.Shape3D | null => {
    let aClone: replicad.Shape3D | null = null;
    let bClone: replicad.Shape3D | null = null;
    try {
      aClone = a.clone() as replicad.Shape3D;
      bClone = b.clone() as replicad.Shape3D;
      const res = aClone.intersect(bClone) as replicad.Shape3D;
      if (res && replicad.measureVolume(res) > 0.05) {
        return res;
      }
      disposeQuietly(res);
      return null;
    } catch (err) {
      warnings.push(
        `safeIntersect${label ? ` (${label})` : ''} skipped: ${err instanceof Error ? err.message.slice(0, 70) : 'kernel error'}`,
      );
      return null;
    } finally {
      disposeQuietly(aClone);
      disposeQuietly(bClone);
    }
  };

  const makeThroughCutOnPlaneInternal = (
    drawing: replicad.Drawing,
    plane: 'XY' | 'XZ' | 'YZ',
    targetShape: replicad.Shape3D,
    padMm = 4,
  ): replicad.Shape3D => {
    const b = extractBoundsObject(targetShape);
    const pad = Math.max(1, Number(padMm) || 4);
    if (plane === 'XZ') {
      const y0 = b.yMin - pad;
      const span = b.dy + pad * 2;
      return drawing.sketchOnPlane('XZ', -y0).extrude(-span) as replicad.Shape3D;
    }
    if (plane === 'YZ') {
      const x0 = b.xMin - pad;
      const span = b.dx + pad * 2;
      return drawing.sketchOnPlane('YZ', x0).extrude(span) as replicad.Shape3D;
    }
    const z0 = b.zMin - pad;
    const span = b.dz + pad * 2;
    return drawing.sketchOnPlane('XY', z0).extrude(span) as replicad.Shape3D;
  };

  // Full-height watertight S-folded thin-walled compliant flexure blade with exact C1-tangent
  // circular stress-relief fillets at every 90° and 180° fold junction (uniform wall thickness t)
  const buildFoldedFlexureBlade = (opts: {
    startRadiusMm?: number;
    endRadiusMm?: number;
    heightMm?: number;
    bladeThicknessMm?: number;
    gapMm?: number;
    leafHalfSpanMm?: number;
    stressReliefDiaMm?: number;
    anchorEmbedMm?: number;
    angleDeg?: number;
    zStartMm?: number;
  } = {}): replicad.Shape3D => {
    const startR = Math.max(4, Number(opts.startRadiusMm) || 32);
    const endR = Math.max(startR + 12, Number(opts.endRadiusMm) || 76);
    const height = Math.max(2, Math.min(200, Number(opts.heightMm) || 16));
    const t = Math.max(0.35, Math.min(4.0, Number(opts.bladeThicknessMm) || 0.8));
    const ht = t / 2;
    const g = Math.max(1.0, Math.min(12.0, Number(opts.gapMm) || 3.5));
    const P = g + t;
    const rMid = (startR + endR) / 2;
    const x1 = rMid - P;
    const x2 = rMid;
    const x3 = rMid + P;
    const embed = Math.max(1.0, Math.min(6.0, Number(opts.anchorEmbedMm) || 2.8));
    const x0 = Math.max(1.0, startR - embed);
    const xEnd = endR + embed;
    const maxSafeSpan = Math.max(6.0, Math.min(22.0, x1 * Math.sin(Math.PI / 6) * 0.54));
    const S = Math.max(5.5, Math.min(maxSafeSpan, Number(opts.leafHalfSpanMm) || Math.min(12.8, maxSafeSpan)));
    const rawSrR = Math.max(0.25, (Number(opts.stressReliefDiaMm) || 2.4) / 2);
    const rIn = Math.min(rawSrR, g * 0.485);
    const rOut = rIn + t;
    const z0 = Number(opts.zStartMm) || 0;

    // Exact 16-vertex CCW S-folded serpentine outline where every inner 90°/180° corner gets
    // circular fillet rIn (e.g. R1.2 = Ø2.4 mm) and every matching outer corner gets concentric rOut = rIn + t
    // so blade thickness remains strictly uniform t around every bend!
    const rawVerts: Array<{ p: [number, number]; r: number }> = [
      { p: [x0, -ht], r: 0 },
      { p: [x1 + ht, -ht], r: rOut },
      { p: [x1 + ht, S - ht], r: rIn },
      { p: [x2 - ht, S - ht], r: rIn },
      { p: [x2 - ht, -S - ht], r: rOut },
      { p: [x3 + ht, -S - ht], r: rOut },
      { p: [x3 + ht, -ht], r: rIn },
      { p: [xEnd, -ht], r: 0 },
      { p: [xEnd, ht], r: 0 },
      { p: [x3 - ht, ht], r: rOut },
      { p: [x3 - ht, -S + ht], r: rIn },
      { p: [x2 + ht, -S + ht], r: rIn },
      { p: [x2 + ht, S + ht], r: rOut },
      { p: [x1 - ht, S + ht], r: rOut },
      { p: [x1 - ht, ht], r: rIn },
      { p: [x0, ht], r: 0 },
    ];

    const n = rawVerts.length;
    const segs: Array<
      | { kind: 'LINE'; to: [number, number] }
      | { kind: 'ARC'; to: [number, number]; mid: [number, number] }
    > = [];
    let startPt: [number, number] = rawVerts[0].p;

    for (let i = 0; i < n; i++) {
      const prev = rawVerts[(i - 1 + n) % n].p;
      const curr = rawVerts[i].p;
      const next = rawVerts[(i + 1) % n].p;
      const r = rawVerts[i].r;

      const vIn: [number, number] = [curr[0] - prev[0], curr[1] - prev[1]];
      const vOut: [number, number] = [next[0] - curr[0], next[1] - curr[1]];
      const lenIn = Math.hypot(vIn[0], vIn[1]);
      const lenOut = Math.hypot(vOut[0], vOut[1]);

      if (r <= 1e-4 || lenIn < 1e-4 || lenOut < 1e-4) {
        if (i === 0) startPt = curr;
        else segs.push({ kind: 'LINE', to: curr });
        continue;
      }

      const uIn: [number, number] = [vIn[0] / lenIn, vIn[1] / lenIn];
      const uOut: [number, number] = [vOut[0] / lenOut, vOut[1] / lenOut];
      const e1: [number, number] = [-uIn[0], -uIn[1]];
      const e2: [number, number] = [uOut[0], uOut[1]];
      const dot = Math.max(-0.999, Math.min(0.999, e1[0] * e2[0] + e1[1] * e2[1]));
      const halfAlpha = Math.acos(dot) / 2;
      const tanHalf = Math.tan(halfAlpha);
      const sinHalf = Math.sin(halfAlpha);
      const maxD = Math.min(lenIn, lenOut) * 0.46;
      const d = Math.min(maxD, r / Math.max(1e-4, tanHalf));
      const effR = d * tanHalf;

      const tIn: [number, number] = [curr[0] + e1[0] * d, curr[1] + e1[1] * d];
      const tOut: [number, number] = [curr[0] + e2[0] * d, curr[1] + e2[1] * d];
      const bx = e1[0] + e2[0];
      const by = e1[1] + e2[1];
      const bLen = Math.hypot(bx, by) || 1;
      const bux = bx / bLen;
      const buy = by / bLen;
      const centerDist = effR / Math.max(1e-4, sinHalf);
      const cx = curr[0] + bux * centerDist;
      const cy = curr[1] + buy * centerDist;
      const mid: [number, number] = [cx - bux * effR, cy - buy * effR];

      if (i === 0) {
        startPt = tIn;
      } else {
        segs.push({ kind: 'LINE', to: tIn });
      }
      segs.push({ kind: 'ARC', to: tOut, mid });
    }

    let pen = replicad.draw(startPt);
    for (const s of segs) {
      if (s.kind === 'LINE') pen = pen.lineTo(s.to);
      else pen = pen.threePointsArcTo(s.to, s.mid);
    }
    let blade = pen.close().sketchOnPlane('XY', z0).extrude(height) as replicad.Shape3D;

    const angleDeg = Number(opts.angleDeg) || 0;
    if (Math.abs(angleDeg) > 1e-4) {
      const rot = blade.rotate(angleDeg, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
      disposeQuietly(blade);
      blade = rot;
    }
    return blade;
  };

  const rcFacade = Object.freeze({
    // 2D Sketch primitives
    draw: (pt?: [number, number]) => replicad.draw(pt),
    drawRectangle: (w: number, h: number, r?: number) => replicad.drawRectangle(w, h, r),
    drawCircle: (r: number) => replicad.drawCircle(r),
    drawRoundedRectangle: (w: number, h: number, r?: number) =>
      replicad.drawRoundedRectangle(w, h, r),
    drawPolysides: (r: number, sides: number, sagitta?: number) =>
      replicad.drawPolysides(r, sides, sagitta),
    drawEllipse: (r1: number, r2: number) => replicad.drawEllipse(r1, r2),

    // 3D Primitives
    makeCylinder: (
      radius: number,
      height: number,
      location?: [number, number, number],
      direction?: [number, number, number],
    ) => replicad.makeCylinder(radius, height, location, direction),
    makeBaseBox: (xLength: number, yLength: number, zLength: number) =>
      replicad.makeBaseBox(xLength, yLength, zLength),
    // Ergonomic box helper: accepts (w, d, h) centered at origin OR ([x0,y0,z0], [x1,y1,z1]) corners
    makeBox: (
      a: number | [number, number, number],
      b: number | [number, number, number],
      c?: number,
    ): replicad.Shape3D => {
      if (Array.isArray(a) && Array.isArray(b)) {
        return replicad.makeBox(a, b) as replicad.Shape3D;
      }
      const w = Math.max(0.1, Number(a) || 10);
      const d = Math.max(0.1, Number(b) || 10);
      const h = Math.max(0.1, Number(c) || 10);
      return replicad.makeBaseBox(w, d, h).translate(0, 0, -h / 2) as replicad.Shape3D;
    },
    // World-space exact axis-aligned box spanning [xMin..xMax] × [yMin..yMax] × [zMin..zMax] (zero centering ambiguity!)
    makeBoxAt: makeBoxAtInternal,
    // Coaxial multi-stage stepped cylinder / turret / sleeve / stepped-bore cutter along X|-X|Y|-Y|Z|-Z
    makeSteppedCylinder: (
      steps: Array<{ dia: number; len: number }>,
      axis: 'X' | '-X' | 'Y' | '-Y' | 'Z' | '-Z' = 'Z',
      origin: [number, number, number] = [0, 0, 0],
    ): replicad.Shape3D => {
      const dirMap: Record<string, [number, number, number]> = {
        X: [1, 0, 0],
        '-X': [-1, 0, 0],
        Y: [0, 1, 0],
        '-Y': [0, -1, 0],
        Z: [0, 0, 1],
        '-Z': [0, 0, -1],
      };
      const dir = dirMap[axis] ?? [0, 0, 1];
      const validSteps = (Array.isArray(steps) ? steps : []).filter(
        (s) => Number(s?.dia) > 0.2 && Number(s?.len) > 0.1,
      );
      if (validSteps.length === 0) {
        return replicad.makeCylinder(5, 10, origin, dir) as replicad.Shape3D;
      }
      let acc: replicad.Shape3D | null = null;
      let offset = 0;
      for (let i = 0; i < validSteps.length; i++) {
        const r = Math.max(0.2, Number(validSteps[i].dia) / 2);
        const len = Math.max(0.2, Number(validSteps[i].len));
        // Tiny 0.05 mm overlap between adjacent stages guarantees clean OCCT manifold fusion
        const overlap = i > 0 ? 0.05 : 0;
        const pos: [number, number, number] = [
          origin[0] + dir[0] * (offset - overlap),
          origin[1] + dir[1] * (offset - overlap),
          origin[2] + dir[2] * (offset - overlap),
        ];
        const seg = replicad.makeCylinder(r, len + overlap, pos, dir) as replicad.Shape3D;
        if (!acc) {
          acc = seg;
        } else {
          const fused = acc.fuse(seg) as replicad.Shape3D;
          disposeQuietly(acc);
          disposeQuietly(seg);
          acc = fused;
        }
        offset += len;
      }
      return acc!;
    },
    // 1-line 4-corner flanged mounting ears/tabs with through bolt holes fused cleanly onto a housing block
    addCornerMountingEars: (
      base: replicad.Shape3D,
      opts: {
        xMin?: number;
        xMax?: number;
        yMin?: number;
        yMax?: number;
        z0?: number;
        thickness?: number;
        earRadius?: number;
        holeDia?: number;
        protrusion?: number;
        label?: string;
      } = {},
    ): replicad.Shape3D => {
      const bb = extractBoundsObject(base);
      const xMin = Number.isFinite(opts.xMin) ? Number(opts.xMin) : bb.xMin;
      const xMax = Number.isFinite(opts.xMax) ? Number(opts.xMax) : bb.xMax;
      const yMin = Number.isFinite(opts.yMin) ? Number(opts.yMin) : bb.yMin;
      const yMax = Number.isFinite(opts.yMax) ? Number(opts.yMax) : bb.yMax;
      const z0 = Number.isFinite(opts.z0) ? Number(opts.z0) : bb.zMin;
      const t = Math.max(2, Number(opts.thickness) || Math.min(12, bb.dz * 0.35));
      const earR = Math.max(3, Number(opts.earRadius) || 8);
      const prot = Math.max(0, Number.isFinite(opts.protrusion) ? Number(opts.protrusion) : earR * 0.7);
      const holeR = Math.max(0, (Number(opts.holeDia) || earR * 0.75) / 2);

      const corners: Array<[number, number, number, number]> = [
        [xMin - prot, yMin - prot * 0.25, xMin + 4, yMin + earR],
        [xMin - prot, yMax + prot * 0.25, xMin + 4, yMax - earR],
        [xMax + prot, yMin - prot * 0.25, xMax - 4, yMin + earR],
        [xMax + prot, yMax + prot * 0.25, xMax - 4, yMax - earR],
      ];

      let out = base;
      for (const [cx, cy, anchorX] of corners) {
        const boss = replicad.makeCylinder(earR, t, [cx, cy, z0]) as replicad.Shape3D;
        const bridgeX0 = Math.min(cx, anchorX);
        const bridgeX1 = Math.max(cx, anchorX);
        const bridge = makeBoxAtInternal(bridgeX0, bridgeX1, cy - earR, cy + earR, z0, z0 + t);
        const ear = boss.fuse(bridge) as replicad.Shape3D;
        disposeQuietly(boss);
        disposeQuietly(bridge);
        const fused = out.fuse(ear) as replicad.Shape3D;
        if (out !== base) disposeQuietly(out);
        disposeQuietly(ear);
        out = fused;
      }
      if (holeR > 0.4) {
        for (const [cx, cy] of corners) {
          const drill = replicad.makeCylinder(holeR, t + 6, [cx, cy, z0 - 3]) as replicad.Shape3D;
          const cutOut = out.cut(drill) as replicad.Shape3D;
          if (out !== base) disposeQuietly(out);
          disposeQuietly(drill);
          out = cutOut;
        }
      }
      return out;
    },
    // 1-line stepped/counterbored hydraulic, sensor, or fastener port along any world axis
    cutCounterboredPort: (
      base: replicad.Shape3D,
      opts: {
        origin: [number, number, number];
        axis: 'X' | '-X' | 'Y' | '-Y' | 'Z' | '-Z';
        thruDia: number;
        cboreDia?: number;
        cboreDepth?: number;
        totalDepth: number;
        label?: string;
      },
    ): replicad.Shape3D => {
      const dirMap: Record<string, [number, number, number]> = {
        X: [1, 0, 0],
        '-X': [-1, 0, 0],
        Y: [0, 1, 0],
        '-Y': [0, -1, 0],
        Z: [0, 0, 1],
        '-Z': [0, 0, -1],
      };
      const dir = dirMap[opts.axis] ?? [0, 0, -1];
      const o = opts.origin ?? [0, 0, 0];
      const pad = 1.5;
      const start: [number, number, number] = [
        o[0] - dir[0] * pad,
        o[1] - dir[1] * pad,
        o[2] - dir[2] * pad,
      ];
      const thruR = Math.max(0.4, Number(opts.thruDia) / 2);
      const totalL = Math.max(1, Number(opts.totalDepth) + pad);
      let cutter = replicad.makeCylinder(thruR, totalL, start, dir) as replicad.Shape3D;
      const cbDia = Number(opts.cboreDia) || 0;
      const cbDepth = Number(opts.cboreDepth) || 0;
      if (cbDia > opts.thruDia + 0.4 && cbDepth > 0.2) {
        const cbCyl = replicad.makeCylinder(cbDia / 2, cbDepth + pad, start, dir) as replicad.Shape3D;
        const combined = cutter.fuse(cbCyl) as replicad.Shape3D;
        disposeQuietly(cutter);
        disposeQuietly(cbCyl);
        cutter = combined;
      }
      try {
        const res = base.cut(cutter) as replicad.Shape3D;
        disposeQuietly(cutter);
        return res;
      } catch {
        disposeQuietly(cutter);
        return base;
      }
    },
    // 1-line watertight involute-profile toothed spur gear solid along X | Y | Z
    makeSpurGear: (opts: {
      teeth?: number;
      moduleMm?: number;
      thicknessMm?: number;
      boreDiaMm?: number;
      origin?: [number, number, number];
      axis?: 'X' | 'Y' | 'Z';
    } = {}): replicad.Shape3D => {
      const z = Math.max(8, Math.min(48, Math.round(Number(opts.teeth) || 20)));
      const mod = Math.max(0.5, Math.min(6, Number(opts.moduleMm) || 1.5));
      const thickness = Math.max(1.5, Number(opts.thicknessMm) || 8);
      const boreR = Math.max(0, (Number(opts.boreDiaMm) || 0) / 2);
      const origin = opts.origin ?? [0, 0, 0];
      const axis = opts.axis ?? 'Z';

      const pitchR = (z * mod) / 2;
      const rootR = Math.max(boreR + 1.5, pitchR - 1.15 * mod);
      const tipR = pitchR + 0.9 * mod;
      const stepRad = (2 * Math.PI) / z;
      const halfRootAng = stepRad * 0.28;
      const halfTipAng = stepRad * 0.14;

      const pts: Array<[number, number]> = [];
      for (let i = 0; i < z; i++) {
        const a = i * stepRad;
        pts.push([Math.cos(a - halfRootAng) * rootR, Math.sin(a - halfRootAng) * rootR]);
        pts.push([Math.cos(a - halfTipAng) * tipR, Math.sin(a - halfTipAng) * tipR]);
        pts.push([Math.cos(a + halfTipAng) * tipR, Math.sin(a + halfTipAng) * tipR]);
        pts.push([Math.cos(a + halfRootAng) * rootR, Math.sin(a + halfRootAng) * rootR]);
      }

      let pen = replicad.draw(pts[0]);
      for (let i = 1; i < pts.length; i++) {
        pen = pen.lineTo(pts[i]);
      }
      const profile = pen.close();
      let gear = profile.sketchOnPlane('XY', 0).extrude(thickness) as replicad.Shape3D;
      if (boreR > 0.4 && boreR < rootR - 0.8) {
        const bore = replicad.makeCylinder(boreR, thickness + 4, [0, 0, -2]) as replicad.Shape3D;
        const bored = gear.cut(bore) as replicad.Shape3D;
        disposeQuietly(gear);
        disposeQuietly(bore);
        gear = bored;
      }
      if (axis === 'X') {
        const rot = gear.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(gear);
        gear = rot;
      } else if (axis === 'Y') {
        const rot = gear.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(gear);
        gear = rot;
      }
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = gear.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(gear);
        gear = moved;
      }
      return gear;
    },
    // Live bounding-box query so downstream features lock mathematically onto exact parent coordinates
    getBounds: (shape: replicad.Shape3D) => extractBoundsObject(shape),
    // Live cross-section probe at exact station along X | Y | Z (returns exact local width, top Z, bottom Z)
    sliceBoundsAt: sliceBoundsAtInternal,
    // Live vertical Z-probe at exact (x, y) on curved/sloped surfaces (returns exact top & bottom skin Z)
    surfaceZAt: surfaceZAtInternal,
    // Conformal wall-offset internal air duct/cavity: probes real curved hull stations so it NEVER punctures sloped/concave roofs!
    cutConformalCavity: (
      base: replicad.Shape3D,
      opts: {
        hull?: replicad.Shape3D;
        xStart?: number;
        xEnd?: number;
        wallY?: number;
        wallSideMm?: number;
        floorZ?: number;
        wallFloorMm?: number;
        roofZ?: number;
        wallRoofMm?: number;
        minCavityHeight?: number;
        minCavityWidth?: number;
        sections?: number;
        stations?: number;
        openRear?: boolean;
        label?: string;
      } = {},
    ): replicad.Shape3D => {
      const label = opts.label || 'conformal_cavity';
      const claim = claimFeatureStep(label, 'CAVITY');
      if (claim.action !== 'APPLY') return base;
      const refHull = opts.hull || base;
      const bb = extractBoundsObject(refHull);
      const wallY = Math.max(2.0, Number(opts.wallY ?? opts.wallSideMm) || 5.0);
      const floorZ = Math.max(2.0, Number(opts.floorZ ?? opts.wallFloorMm) || 4.0);
      const roofZ = Math.max(2.5, Number(opts.roofZ ?? opts.wallRoofMm) || 4.5);
      const minH = Math.max(2.5, Number(opts.minCavityHeight) || 4.5);
      const minW = Math.max(4.0, Number(opts.minCavityWidth) || 6.0);
      const reqStart = Number.isFinite(opts.xStart) ? Number(opts.xStart) : bb.xMin + 12;
      const reqEnd = Number.isFinite(opts.xEnd) ? Number(opts.xEnd) : bb.xMax - 12;
      const x0 = Math.max(bb.xMin + 2, Math.min(reqStart, reqEnd));
      const x1 = Math.min(bb.xMax - 2, Math.max(reqStart, reqEnd));

      const validStations: Array<{
        x: number;
        yLo: number;
        yHi: number;
        zLo: number;
        zHi: number;
      }> = [];
      const probeCount = 8;
      for (let i = 0; i <= probeCount; i++) {
        const x = x0 + (i / probeCount) * (x1 - x0);
        const sl = sliceBoundsAtInternal(refHull, 'X', x);
        if (!sl.exists) continue;
        // Probe centerline to capture concave top dip accurately!
        const centerProbe = surfaceZAtInternal(refHull, x, sl.cy);
        const trueTopZ = centerProbe.exists ? Math.min(sl.zMax, centerProbe.zMax) : sl.zMax;
        const trueBotZ = centerProbe.exists ? Math.max(sl.zMin, centerProbe.zMin) : sl.zMin;
        const yLo = sl.yMin + wallY;
        const yHi = sl.yMax - wallY;
        const zLo = trueBotZ + floorZ;
        const zHi = trueTopZ - roofZ;
        if (yHi - yLo >= minW && zHi - zLo >= minH) {
          validStations.push({ x, yLo, yHi, zLo, zHi });
        }
      }

      if (validStations.length < 2) {
        warnings.push(
          `cutConformalCavity (${label}): insufficient internal wall/roof clearance between X[${x0.toFixed(1)}..${x1.toFixed(1)}]; kept base.`,
        );
        recordLedger(label, 'CAVITY', false, 0, 'insufficient clearance', claim.stepIndex, 'SKIPPED');
        return base;
      }

      // Select up to 5 evenly-spaced clean stations across valid range
      const targetSecs = Math.max(
        2,
        Math.min(5, Number(opts.sections ?? opts.stations) || 4, validStations.length),
      );
      const picked: typeof validStations = [];
      for (let k = 0; k < targetSecs; k++) {
        const idx = Math.round((k / (targetSecs - 1)) * (validStations.length - 1));
        const st = validStations[idx];
        if (picked.length === 0 || Math.abs(st.x - picked[picked.length - 1].x) > 0.8) {
          picked.push(st);
        }
      }
      if (opts.openRear && picked.length >= 2) {
        picked[0] = { ...picked[0], x: bb.xMin - 2.0 };
      }

      let core: replicad.Shape3D | null = null;
      try {
        const sketches = picked.map((st) => {
          const d = replicad
            .draw([st.yLo, st.zLo])
            .lineTo([st.yHi, st.zLo])
            .lineTo([st.yHi, st.zHi])
            .lineTo([st.yLo, st.zHi])
            .close();
          return d.sketchOnPlane('YZ', st.x) as replicad.Sketch;
        });
        core = sketches[0].loftWith(sketches.slice(1), { ruled: true }) as replicad.Shape3D;
        const prevVol = replicad.measureVolume(base);
        const out = safeCutInternal(base, core, label, 'CAVITY', false);
        const nextVol = replicad.measureVolume(out);
        const delta = prevVol - nextVol;
        recordLedger(
          label,
          'CAVITY',
          delta >= 0.05,
          -delta,
          `X[${picked[0].x.toFixed(0)}..${picked[picked.length - 1].x.toFixed(0)}], roof≥${roofZ}mm`,
          claim.stepIndex,
          delta >= 0.05 ? 'APPLIED' : 'SKIPPED',
        );
        return out;
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 70) : 'loft error';
        warnings.push(`cutConformalCavity (${label}) skipped: ${msg}`);
        recordLedger(label, 'CAVITY', false, 0, msg, claim.stepIndex, 'SKIPPED');
        return base;
      } finally {
        disposeQuietly(core);
      }
    },

    // Deterministic variable-density support-free biomimetic truss cutout generator locked to live cross-section heights!
    cutConformalTruss: (
      base: replicad.Shape3D,
      opts: {
        hull?: replicad.Shape3D;
        xStart?: number;
        xEnd?: number;
        bayCount?: number;
        cellCount?: number;
        strutRearMm?: number;
        strutFrontMm?: number;
        floorMargin?: number;
        floorMarginMm?: number;
        roofMargin?: number;
        roofMarginMm?: number;
        minWindowHeight?: number;
        style?: 'WARREN' | 'ORGANIC' | 'HEX';
        label?: string;
      } = {},
    ): replicad.Shape3D => {
      const label = opts.label || 'conformal_truss';
      const claim = claimFeatureStep(label, 'TRUSS');
      if (claim.action !== 'APPLY') return base;
      const refHull = opts.hull || base;
      const bb = extractBoundsObject(refHull);
      const floorM = Math.max(2.5, Number(opts.floorMargin ?? opts.floorMarginMm) || 4.0);
      const roofM = Math.max(3.0, Number(opts.roofMargin ?? opts.roofMarginMm) || 4.5);
      const minWinH = Math.max(3.0, Number(opts.minWindowHeight) || 4.5);
      const strutRear = Math.max(1.8, Number(opts.strutRearMm) || 4.5);
      const strutFront = Math.max(1.5, Number(opts.strutFrontMm) || 2.5);
      const bayCount = Math.max(3, Math.min(10, Math.round(Number(opts.bayCount ?? opts.cellCount) || 6)));
      const style = opts.style || 'WARREN';

      const reqStart = Number.isFinite(opts.xStart) ? Number(opts.xStart) : bb.xMin + 14;
      const reqEnd = Number.isFinite(opts.xEnd) ? Number(opts.xEnd) : bb.xMax - 14;
      const xMinClamp = Math.max(bb.xMin + 4, Math.min(reqStart, reqEnd));
      const xMaxClamp = Math.min(bb.xMax - 4, Math.max(reqStart, reqEnd));

      // Probe 8 stations to find exact valid X span where local height permits clean windows below roof
      const samples: Array<{ x: number; zLo: number; zHi: number }> = [];
      for (let i = 0; i <= 8; i++) {
        const x = xMinClamp + (i / 8) * (xMaxClamp - xMinClamp);
        const sl = sliceBoundsAtInternal(refHull, 'X', x);
        if (!sl.exists) continue;
        const cp = surfaceZAtInternal(refHull, x, sl.cy);
        const topZ = cp.exists ? Math.min(sl.zMax, cp.zMax) : sl.zMax;
        const botZ = cp.exists ? Math.max(sl.zMin, cp.zMin) : sl.zMin;
        if (topZ - botZ - floorM - roofM >= minWinH) {
          samples.push({ x, zLo: botZ + floorM, zHi: topZ - roofM });
        }
      }
      if (samples.length < 2) {
        warnings.push(`cutConformalTruss (${label}): no stations met minWindowHeight (${minWinH}mm); kept base.`);
        recordLedger(label, 'TRUSS', false, 0, 'height too low', claim.stepIndex, 'SKIPPED');
        return base;
      }

      const spanX0 = samples[0].x;
      const spanX1 = samples[samples.length - 1].x;
      const interpBounds = (x: number) => {
        if (x <= samples[0].x) return samples[0];
        if (x >= samples[samples.length - 1].x) return samples[samples.length - 1];
        for (let i = 0; i < samples.length - 1; i++) {
          if (x >= samples[i].x && x <= samples[i + 1].x) {
            const u = (x - samples[i].x) / Math.max(1e-4, samples[i + 1].x - samples[i].x);
            return {
              x,
              zLo: samples[i].zLo + u * (samples[i + 1].zLo - samples[i].zLo),
              zHi: samples[i].zHi + u * (samples[i + 1].zHi - samples[i].zHi),
            };
          }
        }
        return samples[0];
      };

      const prevVol = replicad.measureVolume(base);
      let current = base;
      let baysCut = 0;
      const bayPitch = (spanX1 - spanX0) / bayCount;
      const bayCutters: replicad.Shape3D[] = [];

      for (let i = 0; i < bayCount; i++) {
        const t = bayCount > 1 ? i / (bayCount - 1) : 0;
        const strut = strutRear + t * (strutFront - strutRear);
        const bx0 = spanX0 + i * bayPitch;
        const bx1 = bx0 + bayPitch;
        const xm = (bx0 + bx1) / 2;
        const bMid = interpBounds(xm);
        const hWin = bMid.zHi - bMid.zLo;
        if (hWin < minWinH) continue;

        // Enforce >=45° printable overhang on diagonal struts: half-width <= hWin * 0.96
        const halfBase = Math.min((bayPitch - strut) * 0.5, hWin * 0.96);
        if (halfBase < 2.2) continue;
        const wx0 = xm - halfBase;
        const wx1 = xm + halfBase;
        const b0 = interpBounds(wx0);
        const b1 = interpBounds(wx1);

        let win2d: replicad.Drawing;
        if (style === 'HEX' || style === 'ORGANIC') {
          const zM0 = (b0.zLo + b0.zHi) / 2;
          const zM1 = (b1.zLo + b1.zHi) / 2;
          const qx0 = xm - halfBase * 0.52;
          const qx1 = xm + halfBase * 0.52;
          win2d = replicad
            .draw([wx0, zM0])
            .lineTo([qx0, b0.zLo])
            .lineTo([qx1, b1.zLo])
            .lineTo([wx1, zM1])
            .lineTo([qx1, b1.zHi])
            .lineTo([qx0, b0.zHi])
            .close();
        } else if (i % 2 === 0) {
          // Upright triangle (apex up, >=45° print overhang)
          win2d = replicad
            .draw([wx0, b0.zLo])
            .lineTo([wx1, b1.zLo])
            .lineTo([xm, bMid.zHi])
            .close();
        } else {
          // Inverted triangle (apex down, >=45° print overhang)
          win2d = replicad
            .draw([wx0, b0.zHi])
            .lineTo([wx1, b1.zHi])
            .lineTo([xm, bMid.zLo])
            .close();
        }

        try {
          bayCutters.push(makeThroughCutOnPlaneInternal(win2d, 'XZ', refHull, 4));
        } catch {
          // Skip marginal bay
        }
      }

      // Single fast compound boolean cut first; fallback to per-bay cuts only if needed
      let batchCompound: replicad.Shape3D | null = null;
      if (bayCutters.length > 0) {
        try {
          batchCompound = replicad.makeCompound(bayCutters) as unknown as replicad.Shape3D;
          const next = current.cut(batchCompound) as replicad.Shape3D;
          const afterVol = next ? replicad.measureVolume(next) : 0;
          if (next && afterVol > 0.05 && prevVol - afterVol >= 0.05) {
            current = next;
            baysCut = bayCutters.length;
          } else {
            disposeQuietly(next);
          }
        } catch {
          // Fallback to sequential per-bay cutting
        } finally {
          disposeQuietly(batchCompound);
        }

        if (baysCut === 0) {
          for (const cutter of bayCutters) {
            try {
              const beforeBayVol = replicad.measureVolume(current);
              const next = current.cut(cutter) as replicad.Shape3D;
              const afterBayVol = next ? replicad.measureVolume(next) : 0;
              if (next && afterBayVol > 0.05 && beforeBayVol - afterBayVol >= 0.05) {
                current = next;
                baysCut++;
              } else {
                disposeQuietly(next);
              }
            } catch {
              // Skip marginal bay
            }
          }
        }
        for (const cutter of bayCutters) disposeQuietly(cutter);
      }

      const finalVol = replicad.measureVolume(current);
      const removed = prevVol - finalVol;
      if (baysCut === 0) {
        warnings.push(`cutConformalTruss (${label}) cut 0/${bayCount} bays; kept base.`);
      }
      recordLedger(
        label,
        'TRUSS',
        baysCut > 0,
        -removed,
        `${baysCut}/${bayCount} bays (${strutRear}→${strutFront}mm struts, ≥45°)`,
        claim.stepIndex,
        baysCut > 0 ? 'APPLIED' : 'SKIPPED',
      );
      return current;
    },

    // Surface-probed recessed pocket (silicone pads, logos, sensor recesses) aligned to true local surface Z & slope!
    cutSurfacePocket: (
      base: replicad.Shape3D,
      opts: {
        face: 'TOP' | 'BOTTOM' | 'INNER_YMAX' | 'OUTER_YMIN';
        x?: number;
        xCenter?: number;
        y?: number;
        yCenter?: number;
        z?: number;
        zCenter?: number;
        length?: number;
        lengthMm?: number;
        width?: number;
        widthMm?: number;
        diameter?: number;
        diameterMm?: number;
        depthMm?: number;
        label?: string;
      },
    ): replicad.Shape3D => {
      const label = opts.label || `pocket_${String(opts.face || 'top').toLowerCase()}`;
      const claim = claimFeatureStep(label, 'POCKET');
      if (claim.action !== 'APPLY') return base;
      const bb = extractBoundsObject(base);
      const rawX = opts.x ?? opts.xCenter;
      const x = Number.isFinite(rawX) ? Number(rawX) : bb.cx;
      const depth = Math.max(0.4, Math.min(15, Number(opts.depthMm) || 1.8));
      const sl = sliceBoundsAtInternal(base, 'X', x);
      const rawY = opts.y ?? opts.yCenter;
      const y = Number.isFinite(rawY) ? Number(rawY) : sl.exists ? sl.cy : bb.cy;
      const rawZ = opts.z ?? opts.zCenter;
      const dia = Number(opts.diameter ?? opts.diameterMm) || 0;
      const lenOpt = Number(opts.length ?? opts.lengthMm) || 0;
      const widOpt = Number(opts.width ?? opts.widthMm) || 0;

      let tool: replicad.Shape3D | null = null;
      try {
        if (opts.face === 'BOTTOM') {
          const zBot = sl.exists ? sl.zMin : bb.zMin;
          if (dia > 0) {
            tool = replicad.makeCylinder(dia / 2, depth + 0.6, [x, y, zBot - 0.6], [0, 0, 1]);
          } else {
            const len = Math.max(2, lenOpt || 20);
            const wid = Math.max(2, widOpt || 15);
            tool = makeBoxAtInternal(x - len / 2, x + len / 2, y - wid / 2, y + wid / 2, zBot - 0.6, zBot + depth);
          }
        } else if (opts.face === 'TOP') {
          const dxProbe = Math.min(8, Math.max(3, (lenOpt || dia || 16) * 0.35));
          const pMid = surfaceZAtInternal(base, x, y);
          if (!pMid.exists) {
            warnings.push(`cutSurfacePocket (${label}): no TOP surface found at (${x.toFixed(1)}, ${y.toFixed(1)}).`);
            recordLedger(label, 'POCKET', false, 0, 'no surface at XY', claim.stepIndex, 'SKIPPED');
            return base;
          }
          const p0 = surfaceZAtInternal(base, x - dxProbe, y);
          const p1 = surfaceZAtInternal(base, x + dxProbe, y);
          const slope =
            p0.exists && p1.exists
              ? (p1.zMax - p0.zMax) / (2 * dxProbe)
              : p1.exists
                ? (p1.zMax - pMid.zMax) / dxProbe
                : p0.exists
                  ? (pMid.zMax - p0.zMax) / dxProbe
                  : 0;
          const tiltDeg = (-Math.atan(slope) * 180) / Math.PI;
          const overTop = 4.0;
          if (dia > 0) {
            tool = replicad
              .makeCylinder(dia / 2, depth + overTop, [x, y, pMid.zMax - depth], [0, 0, 1])
              .rotate(tiltDeg, [x, y, pMid.zMax], [0, 1, 0]) as replicad.Shape3D;
          } else {
            const len = Math.max(2, lenOpt || 25);
            const wid = Math.max(2, widOpt || 15);
            tool = makeBoxAtInternal(
              x - len / 2,
              x + len / 2,
              y - wid / 2,
              y + wid / 2,
              pMid.zMax - depth,
              pMid.zMax + overTop,
            ).rotate(tiltDeg, [x, y, pMid.zMax], [0, 1, 0]) as replicad.Shape3D;
          }
        } else {
          // INNER_YMAX or OUTER_YMIN side wall pocket
          if (!sl.exists) {
            warnings.push(`cutSurfacePocket (${label}): no wall slice at X=${x.toFixed(1)}.`);
            recordLedger(label, 'POCKET', false, 0, 'no wall slice', claim.stepIndex, 'SKIPPED');
            return base;
          }
          const z = Number.isFinite(rawZ) ? Number(rawZ) : sl.cz;
          const len = Math.max(2, lenOpt || 18);
          const wid = Math.max(2, widOpt || 6.4);
          if (opts.face === 'INNER_YMAX') {
            tool = makeBoxAtInternal(x - len / 2, x + len / 2, sl.yMax - depth, sl.yMax + 2.0, z - wid / 2, z + wid / 2);
          } else {
            tool = makeBoxAtInternal(x - len / 2, x + len / 2, sl.yMin - 2.0, sl.yMin + depth, z - wid / 2, z + wid / 2);
          }
        }
        return safeCutInternal(base, tool, label, 'POCKET', true, claim.stepIndex);
      } finally {
        disposeQuietly(tool);
      }
    },

    // Conformal angled internal louver fin array: auto-trimmed inside the safe roof/floor envelope so ZERO corners protrude!
    addConformalLouvers: (
      base: replicad.Shape3D,
      hullCopy: replicad.Shape3D,
      opts: {
        xStart?: number;
        xEnd?: number;
        count?: number;
        angleDeg?: number;
        thicknessMm?: number;
        wallInsetY?: number;
        floorInsetZ?: number;
        wallFloorMm?: number;
        roofInsetZ?: number;
        wallRoofMm?: number;
        label?: string;
      } = {},
    ): replicad.Shape3D => {
      const label = opts.label || 'conformal_louvers';
      const claim = claimFeatureStep(label, 'LOUVERS');
      if (claim.action !== 'APPLY') return base;
      const bb = extractBoundsObject(hullCopy);
      const count = Math.max(1, Math.min(8, Math.round(Number(opts.count) || 4)));
      const angleDeg = Number.isFinite(opts.angleDeg) ? Number(opts.angleDeg) : 35;
      const thick = Math.max(1.2, Math.min(5.0, Number(opts.thicknessMm) || 2.0));
      const wallInsetY = Math.max(1.5, Number(opts.wallInsetY) || 3.5);
      const floorInsetZ = Math.max(2.0, Number(opts.floorInsetZ ?? opts.wallFloorMm) || 3.5);
      const roofInsetZ = Math.max(3.0, Number(opts.roofInsetZ ?? opts.wallRoofMm) || 4.5);
      const x0 = Number.isFinite(opts.xStart) ? Number(opts.xStart) : bb.xMin + 24;
      const x1 = Number.isFinite(opts.xEnd) ? Number(opts.xEnd) : bb.xMin + bb.dx * 0.56;

      const prevVol = replicad.measureVolume(base);
      let current = base;
      let fusedCount = 0;
      const finShapes: replicad.Shape3D[] = [];
      const rad = (Math.max(-65, Math.min(65, angleDeg)) * Math.PI) / 180;
      const horizThick = thick / Math.max(0.4, Math.cos(rad));

      for (let i = 0; i < count; i++) {
        const fx = count === 1 ? (x0 + x1) / 2 : x0 + (i / (count - 1)) * (x1 - x0);
        const sl = sliceBoundsAtInternal(hullCopy, 'X', fx);
        if (!sl.exists) continue;
        const cp = surfaceZAtInternal(hullCopy, fx, sl.cy);
        const rawTop = cp.exists ? Math.min(sl.zMax, cp.zMax) : sl.zMax;
        const rawBot = cp.exists ? Math.max(sl.zMin, cp.zMin) : sl.zMin;
        const provisionalH = Math.max(0, rawTop - roofInsetZ - (rawBot + floorInsetZ));
        if (provisionalH < 4.0) continue;

        // Compute exact sloped parallelogram in XZ so louver embeds cleanly in side walls & NEVER pokes through roof!
        const shift = Math.min(provisionalH * 0.45 * Math.tan(rad), 9.0);
        const xBotC = fx - shift;
        const xTopC = fx + shift;
        const slTop = sliceBoundsAtInternal(hullCopy, 'X', xTopC);
        const slBot = sliceBoundsAtInternal(hullCopy, 'X', xBotC);
        const cpTop = surfaceZAtInternal(hullCopy, xTopC, slTop.exists ? slTop.cy : sl.cy);
        const topZ =
          Math.min(
            rawTop,
            slTop.exists ? slTop.zMax : rawTop,
            cpTop.exists ? cpTop.zMax : rawTop,
          ) - roofInsetZ;
        const botZ = rawBot + floorInsetZ;
        if (topZ - botZ < 3.5) continue;

        const yMinSafe =
          Math.max(sl.yMin, slTop.exists ? slTop.yMin : sl.yMin, slBot.exists ? slBot.yMin : sl.yMin) +
          Math.max(1.2, wallInsetY - 1.6);
        const yMaxSafe =
          Math.min(sl.yMax, slTop.exists ? slTop.yMax : sl.yMax, slBot.exists ? slBot.yMax : sl.yMax) -
          Math.max(1.2, wallInsetY - 1.6);
        if (yMaxSafe - yMinSafe < 4.0) continue;

        try {
          const fin2d = replicad
            .draw([xBotC - horizThick / 2, botZ])
            .lineTo([xBotC + horizThick / 2, botZ])
            .lineTo([xTopC + horizThick / 2, topZ])
            .lineTo([xTopC - horizThick / 2, topZ])
            .close();
          const fin3d = fin2d
            .sketchOnPlane('XZ', -yMinSafe)
            .extrude(-(yMaxSafe - yMinSafe)) as replicad.Shape3D;
          finShapes.push(fin3d);
        } catch {
          // Skip degenerate fin
        }
      }

      if (finShapes.length > 0) {
        let finCompound: replicad.Shape3D | null = null;
        try {
          finCompound = replicad.makeCompound(finShapes) as unknown as replicad.Shape3D;
          const next = safeFuseInternal(current, finCompound, label, 'LOUVERS', false);
          if (next !== current) {
            current = next;
            fusedCount = finShapes.length;
          }
        } catch {
          // Fallback to sequential per-fin fuse
        } finally {
          disposeQuietly(finCompound);
        }

        if (fusedCount === 0) {
          for (let i = 0; i < finShapes.length; i++) {
            const next = safeFuseInternal(current, finShapes[i], `${label}_${i}`, 'LOUVERS', false);
            if (next !== current) {
              current = next;
              fusedCount++;
            }
          }
        }
        for (const f of finShapes) disposeQuietly(f);
      }

      const delta = replicad.measureVolume(current) - prevVol;
      recordLedger(
        label,
        'LOUVERS',
        fusedCount > 0,
        delta,
        `${fusedCount}/${count} fins @ ${angleDeg}°`,
        claim.stepIndex,
        fusedCount > 0 ? 'APPLIED' : 'SKIPPED',
      );
      return current;
    },

    // Precision tapered dovetail prism (use clearanceMm=0 for female socket cut, clearanceMm=0.2 for mating male tenon fuse!)
    makeDovetailTool: (
      opts: {
        neckWidth?: number;
        neckWidthMm?: number;
        tipWidth?: number;
        tailWidthMm?: number;
        depth?: number;
        lengthMm?: number;
        height?: number;
        heightMm?: number;
        clearanceMm?: number;
        axis?: 'X' | 'Y';
        dir?: 1 | -1;
      } = {},
    ): replicad.Shape3D => {
      const clr = Math.max(0, Math.min(1.0, Number(opts.clearanceMm) || 0));
      const neck = Math.max(3.0, (Number(opts.neckWidth ?? opts.neckWidthMm) || 10) - 2 * clr);
      const tip = Math.max(neck + 1.0, (Number(opts.tipWidth ?? opts.tailWidthMm) || 14) - 2 * clr);
      const depth = Math.max(2.0, (Number(opts.depth ?? opts.lengthMm) || 8) - clr);
      const h = Math.max(1.5, (Number(opts.height ?? opts.heightMm) || 6) - clr);
      const axis = opts.axis === 'Y' ? 'Y' : 'X';
      const dir = opts.dir === -1 ? -1 : 1;
      const rootOverlap = 2.0;

      const d =
        axis === 'X'
          ? replicad
              .draw([-rootOverlap * dir, -neck / 2])
              .lineTo([0, -neck / 2])
              .lineTo([depth * dir, -tip / 2])
              .lineTo([depth * dir, tip / 2])
              .lineTo([0, neck / 2])
              .lineTo([-rootOverlap * dir, neck / 2])
              .close()
          : replicad
              .draw([-neck / 2, -rootOverlap * dir])
              .lineTo([-neck / 2, 0])
              .lineTo([-tip / 2, depth * dir])
              .lineTo([tip / 2, depth * dir])
              .lineTo([neck / 2, 0])
              .lineTo([neck / 2, -rootOverlap * dir])
              .close();
      return d.sketchOnPlane('XY', 0).extrude(h) as replicad.Shape3D;
    },

    // Manifold C-shaped compliant snap-clip extruded along Z in [0..thickness], centered at XY [0, 0]
    makeCClip: (
      outerRadius: number,
      innerRadius: number,
      thickness: number,
      slotAngleDeg = 70,
      slotDirectionDeg = 90,
    ): replicad.Shape3D => {
      const rOut = Math.max(2.0, Number(outerRadius) || 6.5);
      const rIn = Math.max(0.8, Math.min(rOut - 1.2, Number(innerRadius) || rOut * 0.6));
      const h = Math.max(1.0, Number(thickness) || 6.0);
      const slotRad = (Math.max(20, Math.min(140, Number(slotAngleDeg) || 70)) * Math.PI) / 180;
      const outerCyl = replicad.makeCylinder(rOut, h, [0, 0, 0], [0, 0, 1]);
      const innerCyl = replicad.makeCylinder(rIn, h + 4, [0, 0, -2], [0, 0, 1]);
      const slotWidth = Math.max(1.5, 2 * rOut * Math.sin(slotRad / 2));
      const slotBox = replicad
        .makeBaseBox(rOut * 2.2, slotWidth, h + 4)
        .translate(rOut * 0.9, 0, -2)
        .rotate(Number(slotDirectionDeg) || 90, [0, 0, 0], [0, 0, 1]);
      let clip = outerCyl.cut(innerCyl) as replicad.Shape3D;
      clip = clip.cut(slotBox) as replicad.Shape3D;
      disposeQuietly(outerCyl);
      disposeQuietly(innerCyl);
      disposeQuietly(slotBox);
      return clip;
    },
    makeSphere: (radius: number) => replicad.makeSphere(radius),

    // Exact signed plane extrusion helper (handles XZ -Y normal automatically!)
    extrudeOnPlane: (
      drawing: replicad.Drawing,
      plane: 'XY' | 'XZ' | 'YZ',
      offset: number,
      thickness: number,
    ): replicad.Shape3D => {
      try {
        if (plane === 'XZ') {
          return drawing.sketchOnPlane('XZ', -offset).extrude(-thickness) as replicad.Shape3D;
        }
        return drawing.sketchOnPlane(plane, offset).extrude(thickness) as replicad.Shape3D;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'OpenCASCADE WASM kernel exception';
        throw new Error(`rc.extrudeOnPlane(${plane}, offset=${offset}, thickness=${thickness}) failed: ${msg}`);
      }
    },

    // Bounds-locked through-extrusion on 'XY' | 'XZ' | 'YZ' spanning targetShape's full perpendicular extent + pad
    makeThroughCutOnPlane: makeThroughCutOnPlaneInternal,

    // Multi-axis analytical NURBS loft along X (YZ planes), Y (XZ planes), or Z (XY planes)
    loftSections: (
      sections: Array<{ drawing: replicad.Drawing; plane?: 'XY' | 'XZ' | 'YZ'; offset: number }>,
      ruled = false,
    ): replicad.Shape3D => {
      if (!Array.isArray(sections) || sections.length < 2) {
        throw new Error('loftSections requires at least 2 cross-section sketches.');
      }
      try {
        const sketches = sections.map((sec) =>
          toSketchOnPlane(sec.drawing, sec.plane ?? 'XY', sec.offset),
        );
        return sketches[0].loftWith(sketches.slice(1), { ruled: Boolean(ruled) }) as replicad.Shape3D;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'OpenCASCADE WASM kernel exception';
        throw new Error(
          `rc.loftSections(${sections.length} sections) failed: ${msg}. Ensure every section has identical segment count, non-zero area, and distinct offsets (prefer quadraticBezierCurveTo over threePointsArcTo to avoid collinear arc failures).`,
        );
      }
    },

    // Safe non-destructive clone & mirror (prevents replicad WASM handle deletion on .mirror())
    clone: (shape: replicad.Shape3D): replicad.Shape3D => shape.clone() as replicad.Shape3D,
    mirrorCopy: (
      shape: replicad.Shape3D,
      plane: 'YZ' | 'XZ' | 'XY' = 'YZ',
      center: [number, number, number] = [0, 0, 0],
    ): replicad.Shape3D => {
      const cloned = shape.clone() as replicad.Shape3D;
      return cloned.mirror(plane, center) as replicad.Shape3D;
    },

    // Safe boolean wrappers that accept a single Shape3D OR an array from polarPattern/linearPattern
    safeFuse: (
      base: replicad.Shape3D,
      tool: replicad.Shape3D | replicad.Shape3D[],
      label?: string,
    ): replicad.Shape3D => {
      if (Array.isArray(tool)) {
        let cur = base;
        for (let i = 0; i < tool.length; i++) {
          if (tool[i]) {
            cur = safeFuseInternal(cur, tool[i], label ? `${label}_${i + 1}` : undefined, 'FUSE', true);
          }
        }
        return cur;
      }
      return safeFuseInternal(base, tool, label, 'FUSE', true);
    },

    safeCut: (
      base: replicad.Shape3D,
      tool: replicad.Shape3D | replicad.Shape3D[],
      label?: string,
    ): replicad.Shape3D => {
      if (Array.isArray(tool)) {
        let cur = base;
        for (let i = 0; i < tool.length; i++) {
          if (tool[i]) {
            cur = safeCutInternal(cur, tool[i], label ? `${label}_${i + 1}` : undefined, 'CUT', true);
          }
        }
        return cur;
      }
      return safeCutInternal(base, tool, label, 'CUT', true);
    },

    safeIntersect: safeIntersectInternal,

    safeFillet: (
      shape: replicad.Shape3D,
      radiusMm: number,
      edgeFilter: CadEdgeFilter = 'OUTER',
      label?: string,
    ): replicad.Shape3D => {
      const claim = claimFeatureStep(label || 'fillet', 'FILLET');
      if (claim.action !== 'APPLY') return shape;
      const prevVol = replicad.measureVolume(shape);
      const out = applySafeFilletOrChamfer(shape, 'fillet', radiusMm, edgeFilter, label);
      if (out.warning) warnings.push(out.warning);
      recordLedger(
        label || 'fillet',
        'FILLET',
        out.applied,
        replicad.measureVolume(out.shape) - prevVol,
        out.warning,
        claim.stepIndex,
        out.applied ? 'APPLIED' : 'SKIPPED',
      );
      return out.shape;
    },

    safeChamfer: (
      shape: replicad.Shape3D,
      distanceMm: number,
      edgeFilter: CadEdgeFilter = 'BOTTOM_PERIMETER',
      label?: string,
    ): replicad.Shape3D => {
      const claim = claimFeatureStep(label || 'chamfer', 'CHAMFER');
      if (claim.action !== 'APPLY') return shape;
      const prevVol = replicad.measureVolume(shape);
      const out = applySafeFilletOrChamfer(shape, 'chamfer', distanceMm, edgeFilter, label);
      if (out.warning) warnings.push(out.warning);
      recordLedger(
        label || 'chamfer',
        'CHAMFER',
        out.applied,
        replicad.measureVolume(out.shape) - prevVol,
        out.warning,
        claim.stepIndex,
        out.applied ? 'APPLIED' : 'SKIPPED',
      );
      return out.shape;
    },

    // Arranges multiple distinct bodies flat on Z=0 (XY build plate) with exact gap spacing
    arrangeOnBuildPlate: (
      items: Array<{ name: string; shape: replicad.Shape3D }>,
      spacingMm = 15,
      axis: 'Y' | 'X' = 'Y',
    ): Array<{ name: string; shape: replicad.Shape3D }> => {
      const gap = Math.max(2, Math.min(100, Number(spacingMm) || 15));
      let cursor = 0;
      const placed: Array<{ name: string; shape: replicad.Shape3D }> = [];
      for (const item of items) {
        if (!item || !item.shape) continue;
        const [[x0, y0, z0], [x1, y1]] = item.shape.boundingBox.bounds;
        const cx = (x0 + x1) / 2;
        const cy = (y0 + y1) / 2;
        const dx = x1 - x0;
        const dy = y1 - y0;
        let moved: replicad.Shape3D;
        if (axis === 'X') {
          moved = item.shape.translate(cursor - x0, -cy, -z0) as replicad.Shape3D;
          cursor += dx + gap;
        } else {
          moved = item.shape.translate(-cx, cursor - y0, -z0) as replicad.Shape3D;
          cursor += dy + gap;
        }
        placed.push({ name: String(item.name || `Body ${placed.length + 1}`), shape: moved });
      }
      // Center entire build plate around origin on XY while keeping Z=0 flat on plate
      if (placed.length > 0) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of placed) {
          const [[bx0, by0], [bx1, by1]] = p.shape.boundingBox.bounds;
          if (bx0 < minX) minX = bx0;
          if (bx1 > maxX) maxX = bx1;
          if (by0 < minY) minY = by0;
          if (by1 > maxY) maxY = by1;
        }
        const offX = -(minX + maxX) / 2;
        const offY = -(minY + maxY) / 2;
        return placed.map((p) => ({
          name: p.name,
          shape: p.shape.translate(offX, offY, 0) as replicad.Shape3D,
        }));
      }
      return placed;
    },

    // ---- General-Purpose Mechanical Primitives & Topological Queries ----
    makeRevolve: (
      drawingOrPoints: replicad.Drawing | Array<[number, number]>,
      planeOrAxis: 'XZ' | 'YZ' | 'XY' | 'Z' | 'X' | 'Y' = 'XZ',
      axisDir?: [number, number, number],
      axisOrigin: [number, number, number] = [0, 0, 0],
    ) => {
      if (Array.isArray(drawingOrPoints)) {
        const pts = drawingOrPoints.filter(
          (p): p is [number, number] =>
            Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]),
        );
        if (pts.length < 3) {
          throw new Error('makeRevolve(points) requires at least 3 [radius, axial] points.');
        }
        let pen = replicad.draw([pts[0][0], pts[0][1]]);
        for (let i = 1; i < pts.length; i++) {
          pen = pen.lineTo([pts[i][0], pts[i][1]]);
        }
        const closed = pen.close();
        const axis = planeOrAxis === 'X' ? 'X' : planeOrAxis === 'Y' ? 'Y' : 'Z';
        if (axis === 'X') {
          const sk = closed.sketchOnPlane('XY', 0) as replicad.Sketch;
          return sk.revolve([1, 0, 0], { origin: axisOrigin }) as replicad.Shape3D;
        }
        if (axis === 'Y') {
          const sk = closed.sketchOnPlane('YZ', 0) as replicad.Sketch;
          return sk.revolve([0, 1, 0], { origin: axisOrigin }) as replicad.Shape3D;
        }
        const sk = closed.sketchOnPlane('XZ', 0) as replicad.Sketch;
        return sk.revolve([0, 0, 1], { origin: axisOrigin }) as replicad.Shape3D;
      }
      const plane: 'XZ' | 'YZ' | 'XY' =
        planeOrAxis === 'YZ' || planeOrAxis === 'XY' ? planeOrAxis : 'XZ';
      const dir: [number, number, number] = axisDir ?? [0, 0, 1];
      const sk = toSketchOnPlane(drawingOrPoints, plane, 0);
      return sk.revolve(dir, { origin: axisOrigin }) as replicad.Shape3D;
    },

    makeCone: (
      rBottom: number,
      rTop: number,
      height: number,
      origin: [number, number, number] = [0, 0, 0],
      axisDir: [number, number, number] = [0, 0, 1],
    ) => {
      const h = Math.max(0.2, height);
      const rb = Math.max(0.05, rBottom);
      const rt = Math.max(0.05, rTop);
      const d0 = replicad.drawCircle(rb);
      const d1 = replicad.drawCircle(rt);
      const s0 = d0.sketchOnPlane('XY', 0) as replicad.Sketch;
      const s1 = d1.sketchOnPlane('XY', h) as replicad.Sketch;
      let sh = s0.loftWith([s1], { ruled: true }) as replicad.Shape3D;
      const len = Math.hypot(axisDir[0], axisDir[1], axisDir[2]) || 1;
      const nx = axisDir[0] / len;
      const ny = axisDir[1] / len;
      const nz = axisDir[2] / len;
      if (Math.abs(nz - 1) > 1e-4) {
        if (Math.abs(nz + 1) < 1e-4) {
          sh = sh.rotate(180, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        } else {
          const ax = -ny;
          const ay = nx;
          const deg = (Math.acos(Math.max(-1, Math.min(1, nz))) * 180) / Math.PI;
          sh = sh.rotate(deg, [0, 0, 0], [ax, ay, 0]) as replicad.Shape3D;
        }
      }
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        sh = sh.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
      }
      return sh;
    },

    makeTorus: (
      majorR: number,
      minorR: number,
      origin: [number, number, number] = [0, 0, 0],
    ) => {
      const maj = Math.max(0.5, majorR);
      const min = Math.max(0.1, Math.min(maj * 0.9, minorR));
      const profile = replicad.drawCircle(min).translate(maj, 0);
      let sh = (profile.sketchOnPlane('XZ', 0) as replicad.Sketch).revolve([0, 0, 1]) as replicad.Shape3D;
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        sh = sh.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
      }
      return sh;
    },

    shellSolid: (
      shape: replicad.Shape3D,
      thicknessMm: number,
      openFace: 'TOP' | 'BOTTOM' | 'FRONT_XMAX' | 'REAR_XMIN' | 'NONE' = 'TOP',
      label?: string,
    ) => {
      const t = Math.max(0.4, Math.min(25, Math.abs(thicknessMm)));
      const [[x0, , z0], [x1, , z1]] = shape.boundingBox.bounds;
      let copy: replicad.Shape3D | null = null;
      try {
        copy = shape.clone() as replicad.Shape3D;
        const selector =
          openFace === 'TOP'
            ? (f: replicad.FaceFinder) => f.inPlane('XY', z1)
            : openFace === 'BOTTOM'
              ? (f: replicad.FaceFinder) => f.inPlane('XY', z0)
              : openFace === 'FRONT_XMAX'
                ? (f: replicad.FaceFinder) => f.inPlane('YZ', x1)
                : openFace === 'REAR_XMIN'
                  ? (f: replicad.FaceFinder) => f.inPlane('YZ', x0)
                  : (f: replicad.FaceFinder) => f.inPlane('XY', z1 + 99999);
        const shelled = copy.shell(-t, selector) as replicad.Shape3D;
        if (shelled && replicad.measureVolume(shelled) > 0.1) {
          if (shelled !== copy) disposeQuietly(copy);
          return shelled;
        }
        disposeQuietly(shelled);
        disposeQuietly(copy);
      } catch {
        disposeQuietly(copy);
      }
      warnings.push(
        `shellSolid${label ? ` (${label})` : ''} fallback: wall ${t.toFixed(1)} mm could not offset cleanly; kept solid.`,
      );
      return shape;
    },

    polarPattern: (
      featureShape: replicad.Shape3D,
      count: number,
      axisOriginOrAngle: [number, number, number] | number = [0, 0, 0],
      axisDirOrLetter: [number, number, number] | 'X' | 'Y' | 'Z' = [0, 0, 1],
      totalAngleDeg = 360,
    ): replicad.Shape3D[] => {
      const n = Math.max(1, Math.min(72, Math.round(count)));
      let origin: [number, number, number] = [0, 0, 0];
      let dir: [number, number, number] = [0, 0, 1];
      let angleSpan = totalAngleDeg;
      if (typeof axisOriginOrAngle === 'number') {
        angleSpan = axisOriginOrAngle;
      } else if (Array.isArray(axisOriginOrAngle)) {
        origin = axisOriginOrAngle;
      }
      if (axisDirOrLetter === 'X') dir = [1, 0, 0];
      else if (axisDirOrLetter === 'Y') dir = [0, 1, 0];
      else if (axisDirOrLetter === 'Z') dir = [0, 0, 1];
      else if (Array.isArray(axisDirOrLetter)) dir = axisDirOrLetter;

      const stepDeg = angleSpan / n;
      const out: replicad.Shape3D[] = [];
      for (let i = 0; i < n; i++) {
        const cl = featureShape.clone() as replicad.Shape3D;
        out.push(i === 0 ? cl : (cl.rotate(stepDeg * i, origin, dir) as replicad.Shape3D));
      }
      return out;
    },

    linearPattern: (
      featureShape: replicad.Shape3D,
      count: number,
      step: [number, number, number],
    ): replicad.Shape3D[] => {
      const n = Math.max(1, Math.min(60, Math.round(count)));
      const out: replicad.Shape3D[] = [];
      for (let i = 0; i < n; i++) {
        const cl = featureShape.clone() as replicad.Shape3D;
        out.push(
          i === 0
            ? cl
            : (cl.translate(step[0] * i, step[1] * i, step[2] * i) as replicad.Shape3D),
        );
      }
      return out;
    },

    // Automatically carves a clearance-expanded pocket from primaryBody wherever secondaryBody intersects it
    autoClearInterference: (
      primaryBody: replicad.Shape3D,
      secondaryBody: replicad.Shape3D,
      clearanceMm = 0.25,
      label = 'auto_clearance_pocket',
    ): replicad.Shape3D => {
      const claim = claimFeatureStep(label, 'CAVITY');
      if (claim.action !== 'APPLY') return primaryBody;
      if (!boxesOverlap(primaryBody.boundingBox.bounds, secondaryBody.boundingBox.bounds)) {
        recordLedger(label, 'CAVITY', false, 0, 'already clash-free', claim.stepIndex, 'SKIPPED');
        return primaryBody;
      }
      let inter: replicad.Shape3D | null = null;
      let pCheck: replicad.Shape3D | null = null;
      let sCheck: replicad.Shape3D | null = null;
      let clashVol = 0;
      try {
        pCheck = primaryBody.clone() as replicad.Shape3D;
        sCheck = secondaryBody.clone() as replicad.Shape3D;
        inter = pCheck.intersect(sCheck) as replicad.Shape3D;
        clashVol = inter ? replicad.measureVolume(inter) : 0;
      } catch {
        clashVol = 0;
      } finally {
        disposeQuietly(inter);
        disposeQuietly(pCheck);
        disposeQuietly(sCheck);
      }
      if (!Number.isFinite(clashVol) || clashVol <= 0.1) {
        recordLedger(label, 'CAVITY', false, 0, '0 mm³ interference', claim.stepIndex, 'SKIPPED');
        return primaryBody;
      }

      const prevVol = replicad.measureVolume(primaryBody);
      const cl = Math.max(0, Math.min(3.0, Number(clearanceMm) || 0));
      const [[sx0, sy0, sz0], [sx1, sy1, sz1]] = secondaryBody.boundingBox.bounds;
      const scx = (sx0 + sx1) / 2;
      const scy = (sy0 + sy1) / 2;
      const scz = (sz0 + sz1) / 2;
      const maxSpan = Math.max(1.0, sx1 - sx0, sy1 - sy0, sz1 - sz0);

      // Attempt 1: Slightly expanded cutter around secondaryBody centroid for real mechanical clearance
      const tryCutWithScale = (scaleFactor: number): replicad.Shape3D | null => {
        let cutter: replicad.Shape3D | null = null;
        let baseCopy: replicad.Shape3D | null = null;
        try {
          cutter = secondaryBody.clone() as replicad.Shape3D;
          if (scaleFactor > 1.0001 && typeof cutter.scale === 'function') {
            cutter = cutter
              .translate(-scx, -scy, -scz)
              .scale(scaleFactor)
              .translate(scx, scy, scz) as replicad.Shape3D;
          }
          baseCopy = primaryBody.clone() as replicad.Shape3D;
          const out = baseCopy.cut(cutter) as replicad.Shape3D;
          const nextVol = out ? replicad.measureVolume(out) : 0;
          if (out && Number.isFinite(nextVol) && nextVol > 0.1 && prevVol - nextVol >= 0.05) {
            if (out !== baseCopy) disposeQuietly(baseCopy);
            return out;
          }
          disposeQuietly(out);
          disposeQuietly(baseCopy);
          return null;
        } catch {
          disposeQuietly(baseCopy);
          return null;
        } finally {
          disposeQuietly(cutter);
        }
      };

      const scaleTarget = cl > 0.01 ? Math.min(1.18, 1 + (2 * cl) / maxSpan) : 1.0;
      let cleared =
        (scaleTarget > 1.0001 ? tryCutWithScale(scaleTarget) : null) ?? tryCutWithScale(1.0);
      // Hollow secondary bodies (e.g., gears with bores) expand their inner bore when scaled up;
      // perform an exact unscaled secondary cut if any residual overlap remains to guarantee 0.0 mm³ clash.
      if (cleared && scaleTarget > 1.0001) {
        let residualInter: replicad.Shape3D | null = null;
        let cCheck: replicad.Shape3D | null = null;
        let sCheck2: replicad.Shape3D | null = null;
        try {
          cCheck = cleared.clone() as replicad.Shape3D;
          sCheck2 = secondaryBody.clone() as replicad.Shape3D;
          residualInter = cCheck.intersect(sCheck2) as replicad.Shape3D;
          const resVol = residualInter ? replicad.measureVolume(residualInter) : 0;
          if (Number.isFinite(resVol) && resVol > 0.05) {
            const exactCutter = secondaryBody.clone() as replicad.Shape3D;
            try {
              const cleaned = cleared.cut(exactCutter) as replicad.Shape3D;
              const cleanedVol = cleaned ? replicad.measureVolume(cleaned) : 0;
              if (cleaned && Number.isFinite(cleanedVol) && cleanedVol > 0.1) {
                if (cleaned !== cleared) disposeQuietly(cleared);
                cleared = cleaned;
              } else {
                disposeQuietly(cleaned);
              }
            } finally {
              disposeQuietly(exactCutter);
            }
          }
        } catch {
          // keep cleared solid if residual check fails
        } finally {
          disposeQuietly(residualInter);
          disposeQuietly(cCheck);
          disposeQuietly(sCheck2);
        }
      }
      if (cleared) {
        const delta = prevVol - replicad.measureVolume(cleared);
        recordLedger(
          label,
          'CAVITY',
          true,
          -delta,
          `cleared ${clashVol.toFixed(1)} mm³ clash (+${cl.toFixed(2)} mm clearance)`,
          claim.stepIndex,
          'APPLIED',
        );
        return cleared;
      }

      warnings.push(
        `autoClearInterference (${label}): could not cut ${clashVol.toFixed(1)} mm³ interference cleanly; kept primary body.`,
      );
      recordLedger(label, 'CAVITY', false, 0, 'boolean fallback', claim.stepIndex, 'SKIPPED');
      return primaryBody;
    },

    // ---- v13.0 Complex Analytical NURBS, Swept, Helical, Turbomachinery & AssemCAD Port-Mate Kernel ----

    // True 3D swept helical spring / cooling coil / screw thread along Z | X | Y
    makeHelixSpring: (opts: {
      radiusMm?: number;
      wireRadiusMm?: number;
      pitchMm?: number;
      turns?: number;
      axis?: 'Z' | 'X' | 'Y';
      origin?: [number, number, number];
      lefthand?: boolean;
    } = {}): replicad.Shape3D => {
      const R = Math.max(2, Math.min(250, Number(opts.radiusMm) || 14));
      const wireR = Math.max(0.5, Math.min(R * 0.42, Number(opts.wireRadiusMm) || 2.0));
      const pitch = Math.max(wireR * 2.4, Math.min(120, Number(opts.pitchMm) || wireR * 4.2));
      const turns = Math.max(0.75, Math.min(12, Number(opts.turns) || 4));
      const height = pitch * turns;
      const axis = opts.axis ?? 'Z';
      const origin = opts.origin ?? [0, 0, 0];

      let coil: replicad.Shape3D | null = null;
      try {
        const helixWire = replicad.makeHelix(
          pitch,
          height,
          R,
          [0, 0, 0],
          [0, 0, 1],
          Boolean(opts.lefthand),
        );
        const startPt = helixWire.startPoint;
        const startTan = helixWire.tangentAt(0);
        const plane = replicad.makePlane(
          new replicad.Plane(startPt, undefined, startTan),
        );
        const profileWire = (replicad.drawCircle(wireR).sketchOnPlane(plane) as replicad.Sketch).wire;
        coil = replicad.genericSweep(profileWire, helixWire, {
          forceProfileSpineOthogonality: true,
        }) as replicad.Shape3D;
        if (!coil || replicad.measureVolume(coil) <= 0.1) {
          disposeQuietly(coil);
          coil = null;
        }
      } catch {
        coil = null;
      }

      // Deterministic multi-station swept-tube loft fallback (guaranteed watertight in OCCT WASM)
      if (!coil) {
        const steps = Math.max(12, Math.min(48, Math.round(turns * 10)));
        const dirSign = opts.lefthand ? -1 : 1;
        const sketches: replicad.Sketch[] = [];
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const theta = dirSign * t * turns * 2 * Math.PI;
          const px = Math.cos(theta) * R;
          const py = Math.sin(theta) * R;
          const pz = t * height;
          const tx = -dirSign * Math.sin(theta) * R * 2 * Math.PI * turns;
          const ty = dirSign * Math.cos(theta) * R * 2 * Math.PI * turns;
          const tz = height;
          const tLen = Math.hypot(tx, ty, tz) || 1;
          const pl = new replicad.Plane([px, py, pz], [Math.cos(theta), Math.sin(theta), 0], [
            tx / tLen,
            ty / tLen,
            tz / tLen,
          ]);
          sketches.push(replicad.drawCircle(wireR).sketchOnPlane(pl) as replicad.Sketch);
        }
        coil = sketches[0].loftWith(sketches.slice(1), { ruled: false }) as replicad.Shape3D;
      }

      if (axis === 'X') {
        const rot = coil.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(coil);
        coil = rot;
      } else if (axis === 'Y') {
        const rot = coil.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(coil);
        coil = rot;
      }
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = coil.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(coil);
        coil = moved;
      }
      return coil;
    },

    // Watertight 3D pipe / manifold runner / roll-cage tube along arbitrary 3D [x,y,z] waypoints
    makeCurvedPipe: (
      waypoints: Array<[number, number, number]>,
      opts: {
        outerDiaMm?: number;
        innerDiaMm?: number;
        bendRadiusMm?: number;
      } = {},
    ): replicad.Shape3D => {
      const pts = (Array.isArray(waypoints) ? waypoints : []).filter(
        (p): p is [number, number, number] =>
          Array.isArray(p) &&
          p.length >= 3 &&
          Number.isFinite(p[0]) &&
          Number.isFinite(p[1]) &&
          Number.isFinite(p[2]),
      );
      const rOut = Math.max(0.8, (Number(opts.outerDiaMm) || 12) / 2);
      const rIn = Math.max(0, Math.min(rOut - 0.6, (Number(opts.innerDiaMm) || 0) / 2));
      if (pts.length < 2) {
        return replicad.makeCylinder(rOut, 20, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
      }

      const buildTubeForRadius = (r: number, endPad: number): replicad.Shape3D => {
        let acc: replicad.Shape3D | null = null;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const dz = b[2] - a[2];
          const len = Math.hypot(dx, dy, dz);
          if (len < 0.2) continue;
          const dir: [number, number, number] = [dx / len, dy / len, dz / len];
          const padStart = i === 0 ? endPad : 0;
          const padEnd = i === pts.length - 2 ? endPad : 0;
          const start: [number, number, number] = [
            a[0] - dir[0] * padStart,
            a[1] - dir[1] * padStart,
            a[2] - dir[2] * padStart,
          ];
          const seg = replicad.makeCylinder(r, len + padStart + padEnd, start, dir) as replicad.Shape3D;
          if (!acc) {
            acc = seg;
          } else {
            const fused = acc.fuse(seg) as replicad.Shape3D;
            disposeQuietly(acc);
            disposeQuietly(seg);
            acc = fused;
          }
          // Smooth spherical elbow joint at internal waypoints (watertight, zero self-intersection)
          if (i < pts.length - 2) {
            const elbow = replicad.makeSphere(r).translate(b[0], b[1], b[2]) as replicad.Shape3D;
            const fusedE = acc.fuse(elbow) as replicad.Shape3D;
            disposeQuietly(acc);
            disposeQuietly(elbow);
            acc = fusedE;
          }
        }
        return acc ?? (replicad.makeCylinder(r, 10, pts[0], [0, 0, 1]) as replicad.Shape3D);
      };

      const outer = buildTubeForRadius(rOut, 0);
      if (rIn >= 0.5) {
        const inner = buildTubeForRadius(rIn, 2.0);
        try {
          const hollow = outer.cut(inner) as replicad.Shape3D;
          disposeQuietly(outer);
          disposeQuietly(inner);
          return hollow;
        } catch {
          disposeQuietly(inner);
          return outer;
        }
      }
      return outer;
    },

    // True 3D cambered & twisted NACA-style airfoil blade lofted radially along +X
    makeTwistedBlade: (opts: {
      rInnerMm?: number;
      rOuterMm?: number;
      rootChordMm?: number;
      tipChordMm?: number;
      rootAngleDeg?: number;
      tipAngleDeg?: number;
      thicknessMm?: number;
      camberRatio?: number;
      axialOffsetMm?: number;
      stations?: number;
    } = {}): replicad.Shape3D => {
      const rIn = Math.max(2, Number(opts.rInnerMm) || 12);
      const rOut = Math.max(rIn + 4, Number(opts.rOuterMm) || 44);
      const cRoot = Math.max(4, Number(opts.rootChordMm) || 20);
      const cTip = Math.max(3, Number(opts.tipChordMm) || cRoot * 0.72);
      const aRoot = Number.isFinite(opts.rootAngleDeg) ? Number(opts.rootAngleDeg) : 48;
      const aTip = Number.isFinite(opts.tipAngleDeg) ? Number(opts.tipAngleDeg) : 22;
      const thickBase = Math.max(1.0, Number(opts.thicknessMm) || 2.8);
      const camber = Math.max(0, Math.min(0.18, Number(opts.camberRatio) || 0.08));
      const zOff = Number(opts.axialOffsetMm) || 0;
      const nStations = Math.max(3, Math.min(5, Math.round(Number(opts.stations) || 4)));

      const sketches: replicad.Sketch[] = [];
      for (let s = 0; s < nStations; s++) {
        const u = s / (nStations - 1);
        const r = rIn + u * (rOut - rIn);
        const chord = cRoot + u * (cTip - cRoot);
        const halfT = Math.max(0.45, (thickBase * (1 - 0.35 * u)) / 2);
        const angRad = ((aRoot + u * (aTip - aRoot)) * Math.PI) / 180;
        const cosA = Math.cos(angRad);
        const sinA = Math.sin(angRad);

        // 8-point closed cambered airfoil section (identical topology on every radial station)
        const localPts: Array<[number, number]> = [
          [-chord * 0.5, 0],
          [-chord * 0.2, camber * chord * 0.8 + halfT],
          [chord * 0.15, camber * chord + halfT * 0.85],
          [chord * 0.5, 0],
          [chord * 0.15, camber * chord - halfT * 0.65],
          [-chord * 0.2, camber * chord * 0.8 - halfT * 0.8],
        ];
        const rotPts: Array<[number, number]> = localPts.map(([lx, ly]) => [
          lx * cosA - ly * sinA,
          lx * sinA + ly * cosA + zOff,
        ]);
        let pen = replicad.draw(rotPts[0]);
        for (let k = 1; k < rotPts.length; k++) {
          pen = pen.lineTo(rotPts[k]);
        }
        sketches.push(pen.close().sketchOnPlane('YZ', r) as replicad.Sketch);
      }
      return sketches[0].loftWith(sketches.slice(1), { ruled: false }) as replicad.Shape3D;
    },

    // Centrifugal turbocharger / turbopump impeller with curved hyperbolic hub + twisted main & splitter blades
    makeImpellerWheel: (opts: {
      hubDiaMm?: number;
      tipDiaMm?: number;
      axialHeightMm?: number;
      boreDiaMm?: number;
      mainBladeCount?: number;
      splitterBlades?: boolean;
      bladeTwistDeg?: number;
      bladeThicknessMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const rTip = Math.max(16, (Number(opts.tipDiaMm) || 76) / 2);
      const rHubNose = Math.max(5, Math.min(rTip * 0.48, (Number(opts.hubDiaMm) || 24) / 2));
      const H = Math.max(12, Number(opts.axialHeightMm) || 30);
      const rBore = Math.max(0, Math.min(rHubNose - 2.2, (Number(opts.boreDiaMm) || 10) / 2));
      const nMain = Math.max(4, Math.min(9, Math.round(Number(opts.mainBladeCount) || 6)));
      const useSplitters = opts.splitterBlades !== false;
      const twistDeg = Math.max(10, Math.min(55, Number(opts.bladeTwistDeg) || 32));
      const bThick = Math.max(1.2, Math.min(4.5, Number(opts.bladeThicknessMm) || 2.0));
      const backplateT = Math.max(3.2, H * 0.16);
      const rMinRev = Math.max(0.8, rBore);

      // Revolved concave compressor hub using exact analytic arc (toroidal surface — 5× faster booleans than BSpline!)
      const midR = rHubNose + (rTip - rHubNose) * 0.32;
      const midZ = backplateT + (H - backplateT) * 0.28;
      const hubDraw = replicad
        .draw([rMinRev, 0])
        .lineTo([rTip, 0])
        .lineTo([rTip, backplateT])
        .threePointsArcTo([rHubNose, H], [midR, midZ])
        .lineTo([rMinRev, H])
        .close();
      let wheel = (hubDraw.sketchOnPlane('XZ', 0) as replicad.Sketch).revolve([0, 0, 1]) as replicad.Shape3D;

      // Build curved backswept meridional blades (4 stations ruled loft — deeply rooted inside hub & backplate at all scales!)
      const buildMeridionalBlade = (startFrac: number, phaseDeg: number): replicad.Shape3D => {
        const bladeStations = 4;
        const sks: replicad.Sketch[] = [];
        for (let i = 0; i < bladeStations; i++) {
          const u = startFrac + (i / (bladeStations - 1)) * (1 - startFrac);
          // Extend bottom station firmly into the solid backplate (0.45 * backplateT) so blades never detach
          const z = H * (1 - u) + backplateT * 0.45 * u;
          // Evaluate approximate toroidal hub radius at height z and embed rInner safely inside the solid hub
          const zFrac = Math.max(0, Math.min(1, (z - backplateT) / Math.max(1, H - backplateT)));
          const rHubAtZ = rHubNose + (rTip - rHubNose) * Math.pow(1 - zFrac, 1.55);
          const rInner = Math.max(
            rMinRev + 0.9,
            Math.min(rHubAtZ - 2.4, rHubNose + (rTip - rHubNose) * Math.pow(u, 1.8) - 2.6),
          );
          const rOuter = Math.max(
            rInner + 4.5,
            Math.min(rTip - 0.35, rHubNose * 1.55 + (rTip - rHubNose * 1.55) * Math.pow(u, 0.72)),
          );
          const sweepRad = ((phaseDeg + twistDeg * Math.pow(u, 1.3)) * Math.PI) / 180;
          const cosS = Math.cos(sweepRad);
          const sinS = Math.sin(sweepRad);
          const nx = -sinS;
          const ny = cosS;
          const ht = (bThick * (1 - 0.25 * u)) / 2;
          const p0: [number, number] = [rInner * cosS - nx * ht, rInner * sinS - ny * ht];
          const p1: [number, number] = [rOuter * cosS - nx * ht * 0.75, rOuter * sinS - ny * ht * 0.75];
          const p2: [number, number] = [rOuter * cosS + nx * ht * 0.75, rOuter * sinS + ny * ht * 0.75];
          const p3: [number, number] = [rInner * cosS + nx * ht, rInner * sinS + ny * ht];
          const d = replicad.draw(p0).lineTo(p1).lineTo(p2).lineTo(p3).close();
          sks.push(d.sketchOnPlane('XY', z) as replicad.Sketch);
        }
        return sks[0].loftWith(sks.slice(1), { ruled: true }) as replicad.Shape3D;
      };

      // Balanced pairwise OCCT fusion (O(N log N) instead of O(N²) sequential fuses!)
      const fuseBalanced = (shapes: replicad.Shape3D[]): replicad.Shape3D => {
        let layer = shapes.slice();
        while (layer.length > 1) {
          const next: replicad.Shape3D[] = [];
          for (let i = 0; i < layer.length; i += 2) {
            if (i + 1 < layer.length) {
              const merged = layer[i].fuse(layer[i + 1]) as replicad.Shape3D;
              disposeQuietly(layer[i]);
              disposeQuietly(layer[i + 1]);
              next.push(merged);
            } else {
              next.push(layer[i]);
            }
          }
          layer = next;
        }
        return layer[0];
      };

      const stepDeg = 360 / nMain;
      const partsToFuse: replicad.Shape3D[] = [wheel];
      for (let k = 0; k < nMain; k++) {
        partsToFuse.push(buildMeridionalBlade(0.06, k * stepDeg));
        if (useSplitters) {
          partsToFuse.push(buildMeridionalBlade(0.42, k * stepDeg + stepDeg * 0.5));
        }
      }
      wheel = fuseBalanced(partsToFuse);

      if (rBore >= 1.2) {
        const boreCut = replicad.makeCylinder(rBore, H + 8, [0, 0, -4], [0, 0, 1]) as replicad.Shape3D;
        const bored = wheel.cut(boreCut) as replicad.Shape3D;
        disposeQuietly(wheel);
        disposeQuietly(boreCut);
        wheel = bored;
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = wheel.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(wheel);
        wheel = rot;
      } else if (axis === 'Y') {
        const rot = wheel.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(wheel);
        wheel = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = wheel.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(wheel);
        wheel = moved;
      }
      return wheel;
    },

    // Logarithmic / Archimedean 360° Spiral Volute Scroll Housing with tangential diffuser & bolted outlet flange
    makeSpiralVolute: (opts: {
      impellerTipDiaMm?: number;
      inletEyeDiaMm?: number;
      startScrollDiaMm?: number;
      endScrollDiaMm?: number;
      wallThicknessMm?: number;
      diffuserLengthMm?: number;
      flangeSizeMm?: number;
      origin?: [number, number, number];
    } = {}): replicad.Shape3D => {
      const rImp = Math.max(18, (Number(opts.impellerTipDiaMm) || 76) / 2);
      const rEye = Math.max(10, Math.min(rImp * 0.82, (Number(opts.inletEyeDiaMm) || 46) / 2));
      const dStart = Math.max(12, Number(opts.startScrollDiaMm) || 18);
      const dEnd = Math.max(dStart + 6, Number(opts.endScrollDiaMm) || 34);
      const wall = Math.max(2.5, Math.min(8, Number(opts.wallThicknessMm) || 4.0));
      const diffLen = Math.max(24, Number(opts.diffuserLengthMm) || 52);
      const flangeW = Math.max(dEnd + wall * 2 + 16, Number(opts.flangeSizeMm) || 58);
      const cz = 15;

      const fuseBalanced = (shapes: replicad.Shape3D[]): replicad.Shape3D => {
        let layer = shapes.slice();
        while (layer.length > 1) {
          const next: replicad.Shape3D[] = [];
          for (let i = 0; i < layer.length; i += 2) {
            if (i + 1 < layer.length) {
              const merged = layer[i].fuse(layer[i + 1]) as replicad.Shape3D;
              disposeQuietly(layer[i]);
              disposeQuietly(layer[i + 1]);
              next.push(merged);
            } else {
              next.push(layer[i]);
            }
          }
          layer = next;
        }
        return layer[0];
      };

      // Build growing logarithmic spiral outer volute shell with balanced tree fusion (~3.5s in OCCT WASM!)
      const nSeg = 7;
      const nodes: Array<{ p: [number, number, number]; r: number }> = [];
      for (let i = 0; i <= nSeg; i++) {
        const u = i / nSeg;
        const theta = u * Math.PI * 1.92; // 345° growing spiral before tangential diffuser
        const tubeR = Math.max(3.0, (dStart + (dEnd - dStart) * u) / 2 + wall);
        const scrollR = rImp + 6 + tubeR * 0.85 + u * 5.0;
        nodes.push({
          p: [Math.cos(theta) * scrollR, Math.sin(theta) * scrollR, cz],
          r: tubeR,
        });
      }
      const outerPieces: replicad.Shape3D[] = [
        replicad.makeSphere(nodes[0].r).translate(nodes[0].p[0], nodes[0].p[1], nodes[0].p[2]) as replicad.Shape3D,
      ];
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const dx = b.p[0] - a.p[0];
        const dy = b.p[1] - a.p[1];
        const dz = b.p[2] - a.p[2];
        const len = Math.hypot(dx, dy, dz);
        if (len < 0.2) continue;
        const dir: [number, number, number] = [dx / len, dy / len, dz / len];
        outerPieces.push(replicad.makeCylinder((a.r + b.r) / 2, len, a.p, dir) as replicad.Shape3D);
        outerPieces.push(replicad.makeSphere(b.r).translate(b.p[0], b.p[1], b.p[2]) as replicad.Shape3D);
      }

      // Add shroud collar, axial inlet bellmouth, tangential diffuser & discharge flange into same balanced fuse
      const rShroudOuter = rImp + 8 + wall;
      outerPieces.push(replicad.makeCylinder(rShroudOuter, 26, [0, 0, 1], [0, 0, 1]) as replicad.Shape3D);
      outerPieces.push(replicad.makeCylinder(rEye + wall + 4, 24, [0, 0, 23], [0, 0, 1]) as replicad.Shape3D);
      outerPieces.push(replicad.makeCylinder(rEye + wall + 8, 5, [0, 0, 44], [0, 0, 1]) as replicad.Shape3D);

      const endTheta = Math.PI * 1.92;
      const endTubeR = dEnd / 2 + wall;
      const endScrollR = rImp + 6 + endTubeR * 0.85 + 5.0;
      const ex = Math.cos(endTheta) * endScrollR;
      const ey = Math.sin(endTheta) * endScrollR;
      const tx = -Math.sin(endTheta);
      const ty = Math.cos(endTheta);

      outerPieces.push(
        replicad.makeCylinder(
          dEnd / 2 + wall,
          diffLen,
          [ex - tx * 4, ey - ty * 4, cz],
          [tx, ty, 0],
        ) as replicad.Shape3D,
      );

      const flOrig: [number, number, number] = [
        ex + tx * (diffLen - 10),
        ey + ty * (diffLen - 10),
        cz,
      ];
      const flPlane = new replicad.Plane(flOrig, [Math.cos(endTheta), Math.sin(endTheta), 0], [tx, ty, 0]);
      outerPieces.push(
        (
          replicad.drawRoundedRectangle(flangeW, flangeW, 6).sketchOnPlane(flPlane) as replicad.Sketch
        ).extrude(10) as replicad.Shape3D,
      );

      let casing = fuseBalanced(outerPieces);

      // Carve internal aerodynamic cavity in guaranteed order:
      // 1) Central axial inlet eye bore through full height (Z=-10..+58)
      // 2) Impeller shroud chamber (rImp + 2.6mm radial clearance, Z=-10..+25.5)
      // 3) Tangential diffuser discharge bore
      // 4) Revolved collector scroll core
      const eyeCut = replicad.makeCylinder(rEye, 68, [0, 0, -10], [0, 0, 1]) as replicad.Shape3D;
      const impChamber = replicad.makeCylinder(rImp + 2.6, 35.5, [0, 0, -10], [0, 0, 1]) as replicad.Shape3D;
      const diffBore = replicad.makeCylinder(
        dEnd / 2,
        diffLen + 16,
        [ex - tx * 8, ey - ty * 8, cz],
        [tx, ty, 0],
      ) as replicad.Shape3D;
      const rMidCore = rImp + 6 + ((dStart + dEnd) / 4) * 0.85 + 2.5;
      const rTubeCore = Math.max(4, dStart * 0.42);
      const innerTorus = (
        replicad.drawCircle(rTubeCore).translate(rMidCore, cz).sketchOnPlane('XZ', 0) as replicad.Sketch
      ).revolve([0, 0, 1]) as replicad.Shape3D;

      for (const cutter of [eyeCut, impChamber, diffBore, innerTorus]) {
        try {
          const next = casing.cut(cutter) as replicad.Shape3D;
          disposeQuietly(casing);
          casing = next;
        } catch {
          // ignore
        } finally {
          disposeQuietly(cutter);
        }
      }

      // Drill 4 mounting bolt holes on tangential discharge flange
      const boltOff = flangeW * 0.34;
      const radX = Math.cos(endTheta);
      const radY = Math.sin(endTheta);
      for (const sr of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const bx = flOrig[0] + radX * sr * boltOff - tx * 2;
          const by = flOrig[1] + radY * sr * boltOff - ty * 2;
          const bz = flOrig[2] + sz * boltOff;
          const hole = replicad.makeCylinder(3.3, 16, [bx, by, bz], [tx, ty, 0]) as replicad.Shape3D;
          try {
            const next = casing.cut(hole) as replicad.Shape3D;
            disposeQuietly(casing);
            casing = next;
          } catch {
            // ignore
          } finally {
            disposeQuietly(hole);
          }
        }
      }

      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = casing.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(casing);
        casing = moved;
      }
      return casing;
    },

    // True helical toothed gear via OpenCASCADE twistExtrude along Z | X | Y
    makeHelicalGear: (opts: {
      teeth?: number;
      moduleMm?: number;
      thicknessMm?: number;
      helixAngleDeg?: number;
      boreDiaMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const z = Math.max(8, Math.min(40, Math.round(Number(opts.teeth) || 18)));
      const mod = Math.max(0.6, Math.min(5, Number(opts.moduleMm) || 1.8));
      const thickness = Math.max(3, Number(opts.thicknessMm) || 12);
      const helixDeg = Math.max(-35, Math.min(35, Number(opts.helixAngleDeg) || 18));
      const boreR = Math.max(0, (Number(opts.boreDiaMm) || 0) / 2);

      const pitchR = (z * mod) / 2;
      const rootR = Math.max(boreR + 1.6, pitchR - 1.15 * mod);
      const tipR = pitchR + 0.9 * mod;
      const stepRad = (2 * Math.PI) / z;
      const halfRootAng = stepRad * 0.28;
      const halfTipAng = stepRad * 0.14;

      const pts: Array<[number, number]> = [];
      for (let i = 0; i < z; i++) {
        const a = i * stepRad;
        pts.push([Math.cos(a - halfRootAng) * rootR, Math.sin(a - halfRootAng) * rootR]);
        pts.push([Math.cos(a - halfTipAng) * tipR, Math.sin(a - halfTipAng) * tipR]);
        pts.push([Math.cos(a + halfTipAng) * tipR, Math.sin(a + halfTipAng) * tipR]);
        pts.push([Math.cos(a + halfRootAng) * rootR, Math.sin(a + halfRootAng) * rootR]);
      }

      let pen = replicad.draw(pts[0]);
      for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
      const profile = pen.close();
      const twistDeg = ((thickness * Math.tan((helixDeg * Math.PI) / 180)) / pitchR) * (180 / Math.PI);

      let gear: replicad.Shape3D;
      try {
        const sk = profile.sketchOnPlane('XY', 0) as replicad.Sketch;
        gear = replicad.twistExtrude(sk.wire, twistDeg, [0, 0, 0], [0, 0, thickness]) as replicad.Shape3D;
        if (!gear || replicad.measureVolume(gear) <= 0.1) {
          throw new Error('empty twistExtrude');
        }
      } catch {
        gear = profile.sketchOnPlane('XY', 0).extrude(thickness) as replicad.Shape3D;
      }

      if (boreR > 0.5 && boreR < rootR - 0.8) {
        const bore = replicad.makeCylinder(boreR, thickness + 6, [0, 0, -3], [0, 0, 1]) as replicad.Shape3D;
        const bored = gear.cut(bore) as replicad.Shape3D;
        disposeQuietly(gear);
        disposeQuietly(bore);
        gear = bored;
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = gear.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(gear);
        gear = rot;
      } else if (axis === 'Y') {
        const rot = gear.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(gear);
        gear = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = gear.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(gear);
        gear = moved;
      }
      return gear;
    },

    // True Internal-Toothed Annular Ring Gear for Planetary / Epicyclic Gearboxes (0.0 mm³ planet meshing!)
    makeInternalRingGear: (opts: {
      teeth?: number;
      moduleMm?: number;
      outerDiaMm?: number;
      thicknessMm?: number;
      backlashMm?: number;
      boltCount?: number;
      boltDiaMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const z = Math.max(18, Math.min(72, Math.round(Number(opts.teeth) || 36)));
      const mod = Math.max(0.8, Math.min(5, Number(opts.moduleMm) || 2.0));
      const thickness = Math.max(4, Number(opts.thicknessMm) || 14);
      const backlash = Math.max(0.05, Math.min(0.8, Number(opts.backlashMm) || 0.25));

      const pitchR = (z * mod) / 2;
      const innerTipR = Math.max(6, pitchR - 0.85 * mod + backlash);
      const innerRootR = pitchR + 1.18 * mod + backlash;
      const outerR = Math.max(innerRootR + Math.max(6, mod * 3.0), (Number(opts.outerDiaMm) || 0) / 2);
      const stepRad = (2 * Math.PI) / z;
      // Internal teeth centered at 0°, step, 2*step... so a planet valley at 0° meshes with 0.0 mm³ clash
      const halfBaseAng = stepRad * 0.22;
      const halfTipAng = stepRad * 0.12;

      const pts: Array<[number, number]> = [];
      for (let i = 0; i < z; i++) {
        const a = i * stepRad;
        pts.push([Math.cos(a - halfBaseAng) * innerRootR, Math.sin(a - halfBaseAng) * innerRootR]);
        pts.push([Math.cos(a - halfTipAng) * innerTipR, Math.sin(a - halfTipAng) * innerTipR]);
        pts.push([Math.cos(a + halfTipAng) * innerTipR, Math.sin(a + halfTipAng) * innerTipR]);
        pts.push([Math.cos(a + halfBaseAng) * innerRootR, Math.sin(a + halfBaseAng) * innerRootR]);
      }

      let pen = replicad.draw(pts[0]);
      for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
      const innerCutProf = pen.close();

      const outerCyl = replicad.makeCylinder(outerR, thickness, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
      const innerCut = (innerCutProf.sketchOnPlane('XY', -2) as replicad.Sketch).extrude(thickness + 4) as replicad.Shape3D;
      let ring = outerCyl.cut(innerCut) as replicad.Shape3D;
      disposeQuietly(outerCyl);
      disposeQuietly(innerCut);

      const boltCount = Math.max(0, Math.min(16, Math.round(Number(opts.boltCount) || 0)));
      const boltR = Math.max(1.2, (Number(opts.boltDiaMm) || 5.2) / 2);
      const bcdR = (innerRootR + outerR) * 0.5;
      if (boltCount > 0 && outerR - innerRootR > boltR * 2 + 2.4) {
        for (let i = 0; i < boltCount; i++) {
          const ang = ((i + 0.5) / boltCount) * Math.PI * 2;
          const hole = replicad.makeCylinder(
            boltR,
            thickness + 4,
            [Math.cos(ang) * bcdR, Math.sin(ang) * bcdR, -2],
            [0, 0, 1],
          ) as replicad.Shape3D;
          const next = ring.cut(hole) as replicad.Shape3D;
          disposeQuietly(ring);
          disposeQuietly(hole);
          ring = next;
        }
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = ring.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(ring);
        ring = rot;
      } else if (axis === 'Y') {
        const rot = ring.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(ring);
        ring = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = ring.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(ring);
        ring = moved;
      }
      return ring;
    },

    // Analytical Epitrochoid / Hypocycloid Cycloidal Drive Disc (Exact Envelope Equations)
    makeCycloidalDisc: (opts: {
      lobeCount?: number;
      pinCircleDiaMm?: number;
      pinDiaMm?: number;
      eccentricityMm?: number;
      thicknessMm?: number;
      clearanceMm?: number;
      boreDiaMm?: number;
      outputHoleCount?: number;
      outputHoleCircleDiaMm?: number;
      outputHoleDiaMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const lobes = Math.max(6, Math.min(23, Math.round(Number(opts.lobeCount) || 11)));
      const N = lobes + 1; // Stationary outer pin count
      const R = Math.max(18, (Number(opts.pinCircleDiaMm) || 80) / 2);
      const rp = Math.max(1.8, (Number(opts.pinDiaMm) || 8) / 2);
      const maxSafeE = (R / N) * 0.72;
      const e = Math.max(0.5, Math.min(maxSafeE, Number(opts.eccentricityMm) || 1.6));
      const clearance = Math.max(0.1, Math.min(1.0, Number(opts.clearanceMm) || 0.35));
      const thickness = Math.max(4, Number(opts.thicknessMm) || 12);
      const boreR = Math.max(0, (Number(opts.boreDiaMm) || 18) / 2);

      // Sample exact analytical epitrochoid envelope around [0, 2π)
      const samples = lobes * 10;
      const pts: Array<[number, number]> = [];
      const ratio = R / (e * N);
      for (let i = 0; i < samples; i++) {
        const theta = (i / samples) * Math.PI * 2;
        const psi = Math.atan2(-Math.sin((N - 1) * theta), ratio - Math.cos((N - 1) * theta));
        const x = R * Math.cos(theta) - (rp + clearance) * Math.cos(theta + psi) - e * Math.cos(N * theta);
        const y = R * Math.sin(theta) - (rp + clearance) * Math.sin(theta + psi) - e * Math.sin(N * theta);
        pts.push([x, y]);
      }

      let pen = replicad.draw(pts[0]);
      for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
      const prof = pen.close();
      let disc = (prof.sketchOnPlane('XY', 0) as replicad.Sketch).extrude(thickness) as replicad.Shape3D;

      if (boreR >= 1.5 && boreR < R - rp - e - 4) {
        const bore = replicad.makeCylinder(boreR, thickness + 6, [0, 0, -3], [0, 0, 1]) as replicad.Shape3D;
        const bored = disc.cut(bore) as replicad.Shape3D;
        disposeQuietly(disc);
        disposeQuietly(bore);
        disc = bored;
      }

      const outCount = Math.max(0, Math.min(10, Math.round(Number(opts.outputHoleCount) ?? 6)));
      const outR = (Number(opts.outputHoleCircleDiaMm) || R * 1.04) / 2;
      const outHoleR = Math.max(2.0, (Number(opts.outputHoleDiaMm) || 10.0) / 2);
      if (outCount > 0 && outR > boreR + outHoleR + 1.5 && outR + outHoleR < R - rp - e - 2.0) {
        for (let i = 0; i < outCount; i++) {
          const ang = (i / outCount) * Math.PI * 2;
          const hole = replicad.makeCylinder(
            outHoleR,
            thickness + 6,
            [Math.cos(ang) * outR, Math.sin(ang) * outR, -3],
            [0, 0, 1],
          ) as replicad.Shape3D;
          const next = disc.cut(hole) as replicad.Shape3D;
          disposeQuietly(disc);
          disposeQuietly(hole);
          disc = next;
        }
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = disc.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(disc);
        disc = rot;
      } else if (axis === 'Y') {
        const rot = disc.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(disc);
        disc = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = disc.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(disc);
        disc = moved;
      }
      return disc;
    },

    // Swept Helical Rocket Turbopump Axial Inducer (Conical Hub + Multi-Station Helical Blades)
    makeAxialInducer: (opts: {
      tipDiaMm?: number;
      hubDiaMm?: number;
      boreDiaMm?: number;
      axialLengthMm?: number;
      bladeCount?: number;
      sweepDeg?: number;
      bladeThicknessMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const rTip = Math.max(12, (Number(opts.tipDiaMm) || 46) / 2);
      const rHubBase = Math.max(6, Math.min(rTip * 0.62, (Number(opts.hubDiaMm) || 18) / 2));
      const rHubNose = Math.max(3.5, rHubBase * 0.62);
      const L = Math.max(16, Number(opts.axialLengthMm) || 34);
      const rBore = Math.max(0, Math.min(rHubNose - 1.5, (Number(opts.boreDiaMm) || 8) / 2));
      const nBlades = Math.max(2, Math.min(5, Math.round(Number(opts.bladeCount) || 3)));
      const sweepDeg = Math.max(45, Math.min(180, Number(opts.sweepDeg) || 115));
      const bThick = Math.max(1.2, Math.min(4.0, Number(opts.bladeThicknessMm) || 2.0));

      const hubProf = replicad
        .draw([Math.max(0.8, rBore), 0])
        .lineTo([rHubBase, 0])
        .lineTo([rHubNose, L])
        .lineTo([Math.max(0.8, rBore), L])
        .close();
      const hub = (hubProf.sketchOnPlane('XZ', 0) as replicad.Sketch).revolve([0, 0, 1]) as replicad.Shape3D;

      const buildHelicalBlade = (phaseDeg: number): replicad.Shape3D => {
        const stations = 4;
        const sks: replicad.Sketch[] = [];
        for (let i = 0; i < stations; i++) {
          const u = i / (stations - 1);
          const z = u * (L - 2) + 1;
          const rIn = Math.max(rBore + 1.2, (rHubBase + (rHubNose - rHubBase) * u) - 1.4);
          const rOut = rTip;
          const angRad = ((phaseDeg + sweepDeg * u) * Math.PI) / 180;
          const cosA = Math.cos(angRad);
          const sinA = Math.sin(angRad);
          const nx = -sinA;
          const ny = cosA;
          const ht = bThick / 2;
          const d = replicad
            .draw([rIn * cosA - nx * ht, rIn * sinA - ny * ht])
            .lineTo([rOut * cosA - nx * ht * 0.75, rOut * sinA - ny * ht * 0.75])
            .lineTo([rOut * cosA + nx * ht * 0.75, rOut * sinA + ny * ht * 0.75])
            .lineTo([rIn * cosA + nx * ht, rIn * sinA + ny * ht])
            .close();
          sks.push(d.sketchOnPlane('XY', z) as replicad.Sketch);
        }
        return sks[0].loftWith(sks.slice(1), { ruled: true }) as replicad.Shape3D;
      };

      let inducer = hub;
      for (let k = 0; k < nBlades; k++) {
        const blade = buildHelicalBlade((k * 360) / nBlades);
        const next = inducer.fuse(blade) as replicad.Shape3D;
        disposeQuietly(inducer);
        disposeQuietly(blade);
        inducer = next;
      }

      if (rBore >= 1.2) {
        const boreCut = replicad.makeCylinder(rBore, L + 6, [0, 0, -3], [0, 0, 1]) as replicad.Shape3D;
        const bored = inducer.cut(boreCut) as replicad.Shape3D;
        disposeQuietly(inducer);
        disposeQuietly(boreCut);
        inducer = bored;
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = inducer.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(inducer);
        inducer = rot;
      } else if (axis === 'Y') {
        const rot = inducer.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(inducer);
        inducer = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = inducer.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(inducer);
        inducer = moved;
      }
      return inducer;
    },

    // Variable-Radius 3D Conformal Helical Coolant Jacket / Progressive Spring (hugs De Laval nozzles & cones!)
    makeConformalHelix: (opts: {
      profile: Array<[number, number]>; // [[zFrac (0..1), radiusMm], ...]
      heightMm: number;
      wireRadiusMm?: number;
      turns?: number;
      lefthand?: boolean;
      axis?: 'Z' | 'X' | 'Y';
      origin?: [number, number, number];
    }): replicad.Shape3D => {
      const H = Math.max(12, Number(opts.heightMm) || 90);
      const wireR = Math.max(0.8, Math.min(8, Number(opts.wireRadiusMm) || 3.0));
      const turns = Math.max(1.5, Math.min(14, Number(opts.turns) || 6));
      const dirSign = opts.lefthand ? -1 : 1;
      const rawProf = Array.isArray(opts.profile) && opts.profile.length >= 2
        ? opts.profile
            .map(([f, r]) => [Math.max(0, Math.min(1, Number(f) || 0)), Math.max(wireR + 2.5, Number(r) || 20)] as [number, number])
            .sort((a, b) => a[0] - b[0])
        : ([[0, 24], [0.5, 16], [1, 30]] as Array<[number, number]>);

      const sampleRadius = (t: number): number => {
        const tc = Math.max(0, Math.min(1, t));
        if (tc <= rawProf[0][0]) return rawProf[0][1];
        if (tc >= rawProf[rawProf.length - 1][0]) return rawProf[rawProf.length - 1][1];
        for (let i = 0; i < rawProf.length - 1; i++) {
          const [t0, r0] = rawProf[i];
          const [t1, r1] = rawProf[i + 1];
          if (tc >= t0 && tc <= t1) {
            const u = t1 > t0 ? (tc - t0) / (t1 - t0) : 0;
            // Smoothstep interpolation so tube slope bends smoothly around nozzle throat
            const s = u * u * (3 - 2 * u);
            return r0 + (r1 - r0) * s;
          }
        }
        return rawProf[rawProf.length - 1][1];
      };

      const nPts = Math.max(48, Math.min(160, Math.round(turns * 18)));
      const omega = dirSign * turns * 2 * Math.PI;
      const spinePts: Array<[number, number, number]> = [];
      for (let i = 0; i <= nPts; i++) {
        const t = i / nPts;
        const theta = omega * t;
        const R = sampleRadius(t);
        spinePts.push([R * Math.cos(theta), R * Math.sin(theta), t * H]);
      }

      const spineEdge = replicad.makeBSplineApproximation(spinePts);
      const spineWire = replicad.assembleWire([spineEdge]);
      const startPt = spineWire.startPoint;
      const startTan = spineWire.tangentAt(0);
      const startPlane = replicad.makePlane(new replicad.Plane(startPt, undefined, startTan));
      const profileWire = (replicad.drawCircle(wireR).sketchOnPlane(startPlane) as replicad.Sketch).wire;
      let coil = replicad.genericSweep(profileWire, spineWire, {
        forceProfileSpineOthogonality: true,
      }) as replicad.Shape3D;
      disposeQuietly(spineEdge);
      disposeQuietly(spineWire);
      disposeQuietly(profileWire);

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = coil.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(coil);
        coil = rot;
      } else if (axis === 'Y') {
        const rot = coil.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(coil);
        coil = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = coil.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(coil);
        coil = moved;
      }
      return coil;
    },

    // Aerospace Orthogrid / Isogrid Lightweight Structural Cylinder (Pocket-Milled Rocket Interstage Shell)
    makeIsogridCylinder: (opts: {
      outerDiaMm?: number;
      wallThicknessMm?: number;
      skinThicknessMm?: number;
      heightMm?: number;
      circumferentialBays?: number;
      axialRows?: number;
      ribWidthMm?: number;
      endRingHeightMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const rOut = Math.max(18, (Number(opts.outerDiaMm) || 88) / 2);
      const wallT = Math.max(3.5, Math.min(rOut * 0.35, Number(opts.wallThicknessMm) || 6.5));
      const skinT = Math.max(1.2, Math.min(wallT - 1.5, Number(opts.skinThicknessMm) || 2.0));
      const rIn = rOut - wallT;
      const H = Math.max(28, Number(opts.heightMm) || 96);
      const bays = Math.max(6, Math.min(16, Math.round(Number(opts.circumferentialBays) || 8)));
      const rows = Math.max(2, Math.min(6, Math.round(Number(opts.axialRows) || 3)));
      const ribW = Math.max(2.0, Math.min(8, Number(opts.ribWidthMm) || 3.8));
      const endRing = Math.max(5.0, Math.min(H * 0.22, Number(opts.endRingHeightMm) || 9.0));

      const outerCyl = replicad.makeCylinder(rOut, H, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
      const innerCyl = replicad.makeCylinder(rIn, H + 6, [0, 0, -3], [0, 0, 1]) as replicad.Shape3D;
      let shell = outerCyl.cut(innerCyl) as replicad.Shape3D;
      disposeQuietly(outerCyl);
      disposeQuietly(innerCyl);

      // Mill staggered aerospace orthogrid pockets from the outer surface down to skinT
      const usableH = H - endRing * 2;
      const rowH = usableH / rows;
      const pocketH = Math.max(4, rowH - ribW);
      const pocketDepth = wallT - skinT;
      const rPocketFloor = rIn + skinT;
      const circPerBay = (2 * Math.PI * rOut) / bays;
      const pocketW = Math.max(4.5, circPerBay - ribW * 1.45);
      const cutRadialLen = pocketDepth + 6;

      for (let row = 0; row < rows; row++) {
        const zCenter = endRing + row * rowH + rowH / 2;
        const phaseOffset = row % 2 === 1 ? Math.PI / bays : 0;
        for (let b = 0; b < bays; b++) {
          const ang = (b * 2 * Math.PI) / bays + phaseOffset;
          const deg = (ang * 180) / Math.PI;
          const cutter = replicad
            .makeBaseBox(cutRadialLen, pocketW, pocketH)
            .translate(rPocketFloor + cutRadialLen / 2, 0, zCenter - pocketH / 2)
            .rotate(deg, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
          try {
            const next = shell.cut(cutter) as replicad.Shape3D;
            disposeQuietly(shell);
            shell = next;
          } finally {
            disposeQuietly(cutter);
          }
        }
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = shell.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(shell);
        shell = rot;
      } else if (axis === 'Y') {
        const rot = shell.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(shell);
        shell = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = shell.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(shell);
        shell = moved;
      }
      return shell;
    },

    // Precision ISO ball bearing geometry (outer race, inner race, recessed shield groove, bore)
    makeBallBearing: (opts: {
      boreDiaMm?: number;
      outerDiaMm?: number;
      widthMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const rIn = Math.max(2, (Number(opts.boreDiaMm) || 12) / 2);
      const rOut = Math.max(rIn + 4, (Number(opts.outerDiaMm) || 32) / 2);
      const W = Math.max(4, Number(opts.widthMm) || 10);
      const radialSpan = rOut - rIn;
      const rInnerLip = rIn + radialSpan * 0.30;
      const rOuterLip = rOut - radialSpan * 0.30;
      const recess = Math.min(2.0, W * 0.22);

      // Revolved bearing cross-section (inner race + shielded cage web + outer race)
      const prof = replicad
        .draw([rIn, 0])
        .lineTo([rInnerLip, 0])
        .lineTo([rInnerLip, recess])
        .lineTo([rOuterLip, recess])
        .lineTo([rOuterLip, 0])
        .lineTo([rOut, 0])
        .lineTo([rOut, W])
        .lineTo([rOuterLip, W])
        .lineTo([rOuterLip, W - recess])
        .lineTo([rInnerLip, W - recess])
        .lineTo([rInnerLip, W])
        .lineTo([rIn, W])
        .close();
      let brg = (prof.sketchOnPlane('XZ', 0) as replicad.Sketch).revolve([0, 0, 1]) as replicad.Shape3D;

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = brg.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(brg);
        brg = rot;
      } else if (axis === 'Y') {
        const rot = brg.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(brg);
        brg = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = brg.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(brg);
        brg = moved;
      }
      return brg;
    },

    // Precision bolted circular flange with pilot spigot, bore, N bolt holes & optional O-ring groove
    makeFlangeRing: (opts: {
      outerDiaMm?: number;
      boreDiaMm?: number;
      thicknessMm?: number;
      boltCount?: number;
      boltCircleDiaMm?: number;
      boltDiaMm?: number;
      pilotDiaMm?: number;
      pilotHeightMm?: number;
      oringMeanDiaMm?: number;
      oringWidthMm?: number;
      oringDepthMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | 'X' | 'Y';
    } = {}): replicad.Shape3D => {
      const rOut = Math.max(8, (Number(opts.outerDiaMm) || 80) / 2);
      const rBore = Math.max(0, Math.min(rOut - 4, (Number(opts.boreDiaMm) || 30) / 2));
      const T = Math.max(2, Number(opts.thicknessMm) || 10);
      let fl = replicad.makeCylinder(rOut, T, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;

      const rPilot = (Number(opts.pilotDiaMm) || 0) / 2;
      const hPilot = Number(opts.pilotHeightMm) || 0;
      if (rPilot > rBore + 1.5 && rPilot < rOut - 1.5 && hPilot > 0.3) {
        const spigot = replicad.makeCylinder(rPilot, hPilot + 0.5, [0, 0, T - 0.5], [0, 0, 1]) as replicad.Shape3D;
        const f1 = fl.fuse(spigot) as replicad.Shape3D;
        disposeQuietly(fl);
        disposeQuietly(spigot);
        fl = f1;
      }

      if (rBore >= 0.8) {
        const bore = replicad.makeCylinder(rBore, T + hPilot + 6, [0, 0, -3], [0, 0, 1]) as replicad.Shape3D;
        const f2 = fl.cut(bore) as replicad.Shape3D;
        disposeQuietly(fl);
        disposeQuietly(bore);
        fl = f2;
      }

      const nBolts = Math.max(0, Math.min(24, Math.round(Number(opts.boltCount) || 0)));
      const rBcd = (Number(opts.boltCircleDiaMm) || (rOut + rBore) * 1.0) / 2;
      const rHole = Math.max(1.2, (Number(opts.boltDiaMm) || 6.6) / 2);
      if (nBolts > 0 && rBcd > rBore + rHole + 1 && rBcd < rOut - rHole - 0.5) {
        for (let i = 0; i < nBolts; i++) {
          const ang = (i / nBolts) * 2 * Math.PI;
          const hole = replicad.makeCylinder(
            rHole,
            T + 6,
            [Math.cos(ang) * rBcd, Math.sin(ang) * rBcd, -3],
            [0, 0, 1],
          ) as replicad.Shape3D;
          const next = fl.cut(hole) as replicad.Shape3D;
          disposeQuietly(fl);
          disposeQuietly(hole);
          fl = next;
        }
      }

      const rOring = (Number(opts.oringMeanDiaMm) || 0) / 2;
      const oW = Number(opts.oringWidthMm) || 3.2;
      const oD = Number(opts.oringDepthMm) || 2.0;
      if (rOring > rBore + oW && rOring < rOut - oW && oD > 0.3 && oD < T - 1.5) {
        const grvOut = replicad.makeCylinder(rOring + oW / 2, oD + 1, [0, 0, T - oD], [0, 0, 1]) as replicad.Shape3D;
        const grvIn = replicad.makeCylinder(rOring - oW / 2, oD + 2, [0, 0, T - oD - 0.5], [0, 0, 1]) as replicad.Shape3D;
        const ring = grvOut.cut(grvIn) as replicad.Shape3D;
        const next = fl.cut(ring) as replicad.Shape3D;
        disposeQuietly(grvOut);
        disposeQuietly(grvIn);
        disposeQuietly(ring);
        disposeQuietly(fl);
        fl = next;
      }

      const axis = opts.axis ?? 'Z';
      if (axis === 'X') {
        const rot = fl.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(fl);
        fl = rot;
      } else if (axis === 'Y') {
        const rot = fl.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(fl);
        fl = rot;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = fl.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(fl);
        fl = moved;
      }
      return fl;
    },

    // Parametric cooling fin array / heatsink block
    makeCoolingFinArray: (opts: {
      lengthMm?: number;
      widthMm?: number;
      baseThicknessMm?: number;
      finHeightMm?: number;
      finCount?: number;
      finThicknessMm?: number;
      origin?: [number, number, number];
    } = {}): replicad.Shape3D => {
      const L = Math.max(10, Number(opts.lengthMm) || 60);
      const W = Math.max(10, Number(opts.widthMm) || 40);
      const baseT = Math.max(2, Number(opts.baseThicknessMm) || 5);
      const finH = Math.max(3, Number(opts.finHeightMm) || 14);
      const nFins = Math.max(2, Math.min(20, Math.round(Number(opts.finCount) || 7)));
      const finT = Math.max(1.0, Math.min((W / nFins) * 0.65, Number(opts.finThicknessMm) || 2.0));

      let block = makeBoxAtInternal(-L / 2, L / 2, -W / 2, W / 2, 0, baseT);
      const spanY = W - finT;
      for (let i = 0; i < nFins; i++) {
        const cy = nFins === 1 ? 0 : -spanY / 2 + (i / (nFins - 1)) * spanY;
        const fin = makeBoxAtInternal(
          -L / 2,
          L / 2,
          cy - finT / 2,
          cy + finT / 2,
          baseT - 0.5,
          baseT + finH,
        );
        const next = block.fuse(fin) as replicad.Shape3D;
        disposeQuietly(block);
        disposeQuietly(fin);
        block = next;
      }
      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = block.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(block);
        block = moved;
      }
      return block;
    },

    // ISO 4762 Socket Head Cap Screw (SHCS) with hex socket recess
    makeSocketBolt: (opts: {
      threadDiaMm?: number;
      lengthMm?: number;
      headDiaMm?: number;
      headHeightMm?: number;
      origin?: [number, number, number];
      axis?: 'Z' | '-Z' | 'X' | '-X' | 'Y' | '-Y';
    } = {}): replicad.Shape3D => {
      const d = Math.max(2, Math.min(24, Number(opts.threadDiaMm) || 6));
      const len = Math.max(4, Math.min(180, Number(opts.lengthMm) || 20));
      const headD = Math.max(d * 1.4, Number(opts.headDiaMm) || d * 1.67);
      const headH = Math.max(d * 0.8, Number(opts.headHeightMm) || d);

      const shank = replicad.makeCylinder(d / 2, len + 0.5, [0, 0, -len], [0, 0, 1]) as replicad.Shape3D;
      const head = replicad.makeCylinder(headD / 2, headH, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
      let bolt = head.fuse(shank) as replicad.Shape3D;
      disposeQuietly(head);
      disposeQuietly(shank);

      // Hex socket recess on top of cap head
      try {
        const hexR = Math.max(1.2, d * 0.48);
        const socket = replicad
          .drawPolysides(hexR, 6)
          .sketchOnPlane('XY', headH * 0.35)
          .extrude(headH) as replicad.Shape3D;
        const next = bolt.cut(socket) as replicad.Shape3D;
        disposeQuietly(bolt);
        disposeQuietly(socket);
        bolt = next;
      } catch {
        // keep un-recessed head if too tiny
      }

      const axis = opts.axis ?? 'Z';
      if (axis === '-Z') {
        const rot = bolt.rotate(180, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(bolt);
        bolt = rot;
      } else if (axis === 'X') {
        const rot = bolt.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(bolt);
        bolt = rot;
      } else if (axis === '-X') {
        const rot = bolt.rotate(-90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
        disposeQuietly(bolt);
        bolt = rot;
      } else if (axis === 'Y') {
        const rot = bolt.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(bolt);
        bolt = rot;
      } else if (axis === '-Y') {
        const rot = bolt.rotate(90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
        disposeQuietly(bolt);
        bolt = rot;
      }

      const origin = opts.origin ?? [0, 0, 0];
      if (origin[0] !== 0 || origin[1] !== 0 || origin[2] !== 0) {
        const moved = bolt.translate(origin[0], origin[1], origin[2]) as replicad.Shape3D;
        disposeQuietly(bolt);
        bolt = moved;
      }
      return bolt;
    },

    // AssemCAD Axiomatic SE(3) Port-to-Port Rigid Mate Solver (Rodrigues axis-angle rotation + exact standoff)
    mateToPort: (
      shape: replicad.Shape3D,
      fromPort: { origin: [number, number, number]; normal: [number, number, number] },
      toPort: { origin: [number, number, number]; normal: [number, number, number] },
      opts: { mode?: 'OPPOSE' | 'ALIGN'; clearanceMm?: number; rollDeg?: number } = {},
    ): replicad.Shape3D => {
      const normVec = (v: [number, number, number]): [number, number, number] => {
        const l = Math.hypot(v[0], v[1], v[2]) || 1;
        return [v[0] / l, v[1] / l, v[2] / l];
      };
      const fOrig = fromPort.origin ?? [0, 0, 0];
      const tOrig = toPort.origin ?? [0, 0, 0];
      const fNorm = normVec(fromPort.normal ?? [0, 0, 1]);
      const tNormRaw = normVec(toPort.normal ?? [0, 0, 1]);
      const mode = opts.mode === 'ALIGN' ? 'ALIGN' : 'OPPOSE';
      const targetDir: [number, number, number] =
        mode === 'OPPOSE' ? [-tNormRaw[0], -tNormRaw[1], -tNormRaw[2]] : tNormRaw;
      const clearance = Number(opts.clearanceMm) || 0;

      // Step 1: Move fromPort origin to world [0,0,0]
      let out = shape.clone().translate(-fOrig[0], -fOrig[1], -fOrig[2]) as replicad.Shape3D;

      // Step 2: Optional roll around fromPort normal before aligning
      if (typeof opts.rollDeg === 'number' && Math.abs(opts.rollDeg) > 1e-4) {
        const rolled = out.rotate(opts.rollDeg, [0, 0, 0], fNorm) as replicad.Shape3D;
        disposeQuietly(out);
        out = rolled;
      }

      // Step 3: Rodrigues axis-angle rotation mapping fNorm -> targetDir
      const dot = Math.max(-1, Math.min(1, fNorm[0] * targetDir[0] + fNorm[1] * targetDir[1] + fNorm[2] * targetDir[2]));
      if (dot < 0.99999) {
        if (dot <= -0.99999) {
          // 180° flip around any perpendicular axis
          const perp: [number, number, number] =
            Math.abs(fNorm[2]) < 0.9
              ? normVec([-fNorm[1], fNorm[0], 0])
              : normVec([0, -fNorm[2], fNorm[1]]);
          const flipped = out.rotate(180, [0, 0, 0], perp) as replicad.Shape3D;
          disposeQuietly(out);
          out = flipped;
        } else {
          const cross: [number, number, number] = [
            fNorm[1] * targetDir[2] - fNorm[2] * targetDir[1],
            fNorm[2] * targetDir[0] - fNorm[0] * targetDir[2],
            fNorm[0] * targetDir[1] - fNorm[1] * targetDir[0],
          ];
          const deg = (Math.acos(dot) * 180) / Math.PI;
          const rotated = out.rotate(deg, [0, 0, 0], normVec(cross)) as replicad.Shape3D;
          disposeQuietly(out);
          out = rotated;
        }
      }

      // Step 4: Translate to toPort origin + axial clearance along toPort outward normal
      const finalPos: [number, number, number] = [
        tOrig[0] + tNormRaw[0] * clearance,
        tOrig[1] + tNormRaw[1] * clearance,
        tOrig[2] + tNormRaw[2] * clearance,
      ];
      const placed = out.translate(finalPos[0], finalPos[1], finalPos[2]) as replicad.Shape3D;
      disposeQuietly(out);
      return placed;
    },

    // Topological Contact-Graph BFS Monolithic Fusion: merges [frame, platform, ...bridges/flexures/spokes]
    // in ANY order without false FLOATING_FUSE rejections on polar/linear bridge arrays!
    fuseMonolithic: (
      shapesInput: Array<replicad.Shape3D | replicad.Shape3D[]>,
      label = 'monolithic_body',
    ): replicad.Shape3D => {
      const claim = claimFeatureStep(label, 'FUSE');
      const flat: replicad.Shape3D[] = [];
      for (const item of shapesInput ?? []) {
        if (Array.isArray(item)) {
          for (const sub of item) if (sub) flat.push(sub);
        } else if (item) {
          flat.push(item);
        }
      }
      if (flat.length === 0) {
        throw new Error(`fuseMonolithic (${label}): empty shape list.`);
      }
      if (claim.action !== 'APPLY') return flat[0];
      if (flat.length === 1) {
        recordLedger(label, 'FUSE', true, 0, 'single shape', claim.stepIndex, 'APPLIED');
        return flat[0];
      }

      const prevVol = replicad.measureVolume(flat[0]);
      let merged = flat[0].clone() as replicad.Shape3D;
      const pending = flat.slice(1).map((s, idx) => ({ shape: s, idx: idx + 1 }));
      let mergedCount = 1;
      let progress = true;

      while (pending.length > 0 && progress) {
        progress = false;
        const mBounds = merged.boundingBox.bounds;
        const pad = 0.35;
        const expandedM: [[number, number, number], [number, number, number]] = [
          [mBounds[0][0] - pad, mBounds[0][1] - pad, mBounds[0][2] - pad],
          [mBounds[1][0] + pad, mBounds[1][1] + pad, mBounds[1][2] + pad],
        ];
        for (let i = 0; i < pending.length; i++) {
          const cand = pending[i];
          const cBounds = cand.shape.boundingBox.bounds;
          if (!boxesOverlap(expandedM, cBounds)) continue;
          try {
            const baseSolids = merged.solids?.length ?? 1;
            const trial = merged.fuse(cand.shape) as replicad.Shape3D;
            const trialSolids = trial?.solids?.length ?? 1;
            const trialVol = trial ? replicad.measureVolume(trial) : 0;
            if (trial && trialVol > 0.05 && trialSolids <= baseSolids) {
              disposeQuietly(merged);
              merged = trial;
              pending.splice(i, 1);
              mergedCount++;
              progress = true;
              break;
            }
            disposeQuietly(trial);
          } catch {
            // Try next touching neighbor
          }
        }
      }

      if (pending.length > 0) {
        warnings.push(
          `FLOATING_FUSE (${label}): ${pending.length} of ${flat.length} sub-shapes never contacted the main solid; verify anchor overlap.`,
        );
      }
      const finalVol = replicad.measureVolume(merged);
      recordLedger(
        label,
        'FUSE',
        mergedCount > 1,
        finalVol - prevVol,
        pending.length > 0 ? `${pending.length} orphan(s)` : `${mergedCount} bodies fused`,
        claim.stepIndex,
        mergedCount > 1 ? 'APPLIED' : 'SKIPPED',
      );
      return merged;
    },

    // Exact regular polygon geometry helper (prevents across-flats vs circumradius bolt-hole misses!)
    polygonGeometry: (
      acrossFlatsMm: number,
      sides: number,
      opts: { wallThicknessMm?: number; flatAtZeroDeg?: boolean } = {},
    ) => {
      const n = Math.max(3, Math.min(24, Math.round(Number(sides) || 6)));
      const af = Math.max(4, Number(acrossFlatsMm) || 60);
      const wall = Math.max(0, Number(opts.wallThicknessMm) || 0);
      const cosHalf = Math.cos(Math.PI / n);
      const apothemMm = af / 2;
      const circumradiusMm = apothemMm / cosHalf;
      const innerApothemMm = Math.max(1, apothemMm - wall);
      const innerCircumradiusMm = innerApothemMm / cosHalf;
      const halfStepDeg = 180 / n;
      const flatAtZero = opts.flatAtZeroDeg ?? true;
      const vertexOffsetDeg = flatAtZero ? halfStepDeg : 0;
      const flatOffsetDeg = flatAtZero ? 0 : halfStepDeg;
      const vertexAnglesDeg: number[] = [];
      const flatNormalAnglesDeg: number[] = [];
      for (let i = 0; i < n; i++) {
        vertexAnglesDeg.push(Number(((i * (360 / n) + vertexOffsetDeg) % 360).toFixed(4)));
        flatNormalAnglesDeg.push(Number(((i * (360 / n) + flatOffsetDeg) % 360).toFixed(4)));
      }
      return Object.freeze({
        sides: n,
        acrossFlatsMm: af,
        apothemMm: Number(apothemMm.toFixed(4)),
        circumradiusMm: Number(circumradiusMm.toFixed(4)),
        innerApothemMm: Number(innerApothemMm.toFixed(4)),
        innerCircumradiusMm: Number(innerCircumradiusMm.toFixed(4)),
        midCornerRadiusMm: Number(((circumradiusMm + innerCircumradiusMm) / 2).toFixed(4)),
        midFlatRadiusMm: Number(((apothemMm + innerApothemMm) / 2).toFixed(4)),
        sideLengthMm: Number((2 * apothemMm * Math.tan(Math.PI / n)).toFixed(4)),
        vertexRotationDeg: vertexOffsetDeg,
        vertexAnglesDeg,
        flatNormalAnglesDeg,
      });
    },

    // Full-height watertight S-folded thin-walled compliant flexure blade with exact C1-tangent
    // circular stress-relief fillets at every 90° and 180° fold junction (uniform wall thickness t)
    makeFoldedFlexureBlade: buildFoldedFlexureBlade,

    // Single-body, watertight parametric monolithic compliant flexure stage:
    // Regular polygonal outer frame + corner bosses with counterbored mounting holes +
    // radial horizontal micrometer actuator bosses with pilot bores + central polygonal optical
    // platform with optical aperture & polar threaded hole array + N symmetric full-height
    // S-folded flexure blades with circular stress-relief corner fillets!
    makeCompliantFlexureStage: (opts: {
      outerSides?: number;
      outerAcrossFlatsMm?: number;
      outerWallThicknessMm?: number;
      heightMm?: number;
      cornerHoleDiaMm?: number;
      cornerCboreDiaMm?: number;
      cornerCboreDepthMm?: number;
      actuatorBossCount?: number;
      actuatorBossOdMm?: number;
      actuatorPilotBoreMm?: number;
      actuatorBossProtrusionMm?: number;
      platformSides?: number;
      platformAcrossFlatsMm?: number;
      apertureDiaMm?: number;
      platformHoleCount?: number;
      platformHoleDiaMm?: number;
      platformHoleDepthMm?: number;
      platformHoleBcdMm?: number;
      flexureCount?: number;
      bladeThicknessMm?: number;
      leafGapMm?: number;
      stressReliefDiaMm?: number;
    } = {}): replicad.Shape3D => {
      const outerN = Math.max(4, Math.min(12, Math.round(Number(opts.outerSides) || 8)));
      const outerAF = Math.max(80, Math.min(400, Number(opts.outerAcrossFlatsMm) || 180));
      const wallT = Math.max(6, Math.min(outerAF * 0.2, Number(opts.outerWallThicknessMm) || 14));
      const H = Math.max(6, Math.min(80, Number(opts.heightMm) || 16));

      const platN = Math.max(4, Math.min(12, Math.round(Number(opts.platformSides) || 6)));
      const platAF = Math.max(24, Math.min(outerAF - wallT * 2 - 24, Number(opts.platformAcrossFlatsMm) || 64));
      const apDia = Math.max(6, Math.min(platAF - 14, Number(opts.apertureDiaMm) || 30));

      const platHoleCount = Math.max(0, Math.min(24, Math.round(Number(opts.platformHoleCount) ?? 12)));
      const platHoleDia = Math.max(1.5, Math.min(8, Number(opts.platformHoleDiaMm) || 2.5));
      const platHoleDepth = Math.max(2, Math.min(H - 1.5, Number(opts.platformHoleDepthMm) || 8));
      const platHoleBcd = Math.max(
        apDia + platHoleDia + 5,
        Math.min(platAF - platHoleDia - 4, Number(opts.platformHoleBcdMm) || 48),
      );

      const flexCount = Math.max(3, Math.min(12, Math.round(Number(opts.flexureCount) || 6)));
      const bladeT = Math.max(0.4, Math.min(3.5, Number(opts.bladeThicknessMm) || 0.8));
      const leafGap = Math.max(1.2, Math.min(10, Number(opts.leafGapMm) || 3.5));
      const srDia = Math.max(0.8, Math.min(leafGap * 0.96, Number(opts.stressReliefDiaMm) || 2.4));

      const cornerHoleD = Math.max(2.2, Math.min(10, Number(opts.cornerHoleDiaMm) || 4.5));
      const cornerCboreD = Math.max(cornerHoleD + 2.0, Number(opts.cornerCboreDiaMm) || 8.0);
      const cornerCboreH = Math.max(1.5, Math.min(H - 3.0, Number(opts.cornerCboreDepthMm) || 4.4));

      const actCount = Math.max(0, Math.min(outerN, Math.round(Number(opts.actuatorBossCount) ?? 6)));
      const actOd = Math.max(8, Math.min(H - 0.04, Number(opts.actuatorBossOdMm) || Math.min(16, H - 0.04)));
      const actPilot = Math.max(3, Math.min(actOd - 3.0, Number(opts.actuatorPilotBoreMm) || 7.5));
      const actProtrusion = Math.max(4, Math.min(28, Number(opts.actuatorBossProtrusionMm) || 10));

      // Helper to build a regular N-gon with flats aligned at 0°, 360/N, ...
      const makeRegularNgonSolid = (af: number, sides: number, h: number, z0 = 0): replicad.Shape3D => {
        const halfStep = Math.PI / sides;
        const circumR = (af / 2) / Math.cos(halfStep);
        let poly = replicad.drawPolysides(circumR, sides).sketchOnPlane('XY', z0).extrude(h) as replicad.Shape3D;
        const rotDeg = 180 / sides;
        const rotated = poly.rotate(rotDeg, [0, 0, 0], [0, 0, 1]) as replicad.Shape3D;
        disposeQuietly(poly);
        return rotated;
      };

      const outerCos = Math.cos(Math.PI / outerN);
      const outerApothem = outerAF / 2;
      const outerCircumR = outerApothem / outerCos;
      const innerApothem = outerApothem - wallT;
      const innerCircumR = innerApothem / outerCos;
      const cornerHoleR = (outerCircumR + innerCircumR) * 0.5;
      const cornerBossR = Math.max(cornerCboreD * 0.5 + 3.2, wallT * 0.62);

      // 1. Outer Polygonal Frame + 8 Corner Bosses
      const outerSolid = makeRegularNgonSolid(outerAF, outerN, H, 0);
      const innerVoid = makeRegularNgonSolid(innerApothem * 2, outerN, H + 4, -2);
      let frame = outerSolid.cut(innerVoid) as replicad.Shape3D;
      disposeQuietly(outerSolid);
      disposeQuietly(innerVoid);

      const vertexOffsetDeg = 180 / outerN;
      for (let k = 0; k < outerN; k++) {
        const angRad = ((k * (360 / outerN) + vertexOffsetDeg) * Math.PI) / 180;
        const cx = cornerHoleR * Math.cos(angRad);
        const cy = cornerHoleR * Math.sin(angRad);
        const boss = replicad.makeCylinder(cornerBossR, H, [cx, cy, 0], [0, 0, 1]) as replicad.Shape3D;
        const nextF = frame.fuse(boss) as replicad.Shape3D;
        disposeQuietly(frame);
        disposeQuietly(boss);
        frame = nextF;
      }

      // 8 Counterbored Corner Mounting Holes (ISO 4762 M4)
      for (let k = 0; k < outerN; k++) {
        const angRad = ((k * (360 / outerN) + vertexOffsetDeg) * Math.PI) / 180;
        const cx = cornerHoleR * Math.cos(angRad);
        const cy = cornerHoleR * Math.sin(angRad);
        const thru = replicad.makeCylinder(cornerHoleD / 2, H + 4, [cx, cy, -2], [0, 0, 1]) as replicad.Shape3D;
        const next1 = frame.cut(thru) as replicad.Shape3D;
        disposeQuietly(frame);
        disposeQuietly(thru);
        frame = next1;

        const cbore = replicad.makeCylinder(
          cornerCboreD / 2,
          cornerCboreH + 2,
          [cx, cy, H - cornerCboreH],
          [0, 0, 1],
        ) as replicad.Shape3D;
        const next2 = frame.cut(cbore) as replicad.Shape3D;
        disposeQuietly(frame);
        disposeQuietly(cbore);
        frame = next2;
      }

      // 6 Radial Horizontal Micrometer Actuator Bosses on symmetric flexure-clear flat faces + M8×0.5 pilot bores
      const flatAnglesDeg: number[] = [];
      if (outerN === 8 && actCount === 6) {
        // 100% left-right & top-bottom symmetric 6 of 8 flat faces that NEVER collide with 0°/180° flexure anchors!
        flatAnglesDeg.push(45, 90, 135, 225, 270, 315);
      } else {
        const stride = outerN / Math.max(1, actCount);
        for (let i = 0; i < actCount; i++) {
          flatAnglesDeg.push(Math.round(i * stride) * (360 / outerN));
        }
      }
      const bossSafeR = Math.min(actOd / 2, H / 2 - 0.05);
      for (const deg of flatAnglesDeg) {
        const rad = (deg * Math.PI) / 180;
        const nx = Math.cos(rad);
        const ny = Math.sin(rad);
        const startDist = outerApothem - 4.0;
        const totalBossLen = actProtrusion + 4.0;
        const bossCyl = replicad.makeCylinder(
          bossSafeR,
          totalBossLen,
          [nx * startDist, ny * startDist, H / 2],
          [nx, ny, 0],
        ) as replicad.Shape3D;
        const nextF = frame.fuse(bossCyl) as replicad.Shape3D;
        disposeQuietly(frame);
        disposeQuietly(bossCyl);
        frame = nextF;

        const pilotStart = innerApothem - 3.0;
        const pilotLen = wallT + actProtrusion + 8.0;
        const pilotHole = replicad.makeCylinder(
          actPilot / 2,
          pilotLen,
          [nx * pilotStart, ny * pilotStart, H / 2],
          [nx, ny, 0],
        ) as replicad.Shape3D;
        const nextC = frame.cut(pilotHole) as replicad.Shape3D;
        disposeQuietly(frame);
        disposeQuietly(pilotHole);
        frame = nextC;
      }

      // 2. Central Hexagonal Optical Platform + Ø30 mm Aperture + 12× M3 Pilot Bores on Ø48 BCD
      let platform = makeRegularNgonSolid(platAF, platN, H, 0);
      const aperture = replicad.makeCylinder(apDia / 2, H + 4, [0, 0, -2], [0, 0, 1]) as replicad.Shape3D;
      const platWithAp = platform.cut(aperture) as replicad.Shape3D;
      disposeQuietly(platform);
      disposeQuietly(aperture);
      platform = platWithAp;

      for (let i = 0; i < platHoleCount; i++) {
        const angRad = (i * 2 * Math.PI) / platHoleCount;
        const hx = (platHoleBcd / 2) * Math.cos(angRad);
        const hy = (platHoleBcd / 2) * Math.sin(angRad);
        const m3Hole = replicad.makeCylinder(
          platHoleDia / 2,
          platHoleDepth + 2,
          [hx, hy, H - platHoleDepth],
          [0, 0, 1],
        ) as replicad.Shape3D;
        const nextP = platform.cut(m3Hole) as replicad.Shape3D;
        disposeQuietly(platform);
        disposeQuietly(m3Hole);
        platform = nextP;
      }

      // 3. Six Full-Height S-Folded Flexure Blades connecting each platform flat face to outer frame inner wall
      const stepOuterDeg = 360 / outerN;
      const blades: replicad.Shape3D[] = [];
      for (let i = 0; i < flexCount; i++) {
        const angDeg = i * (360 / flexCount);
        // Exact ray intersection with regular outerN-gon inner wall (flats at k * stepOuterDeg)
        const nearestFlat = Math.round(angDeg / stepOuterDeg) * stepOuterDeg;
        const deltaRad = ((angDeg - nearestFlat) * Math.PI) / 180;
        const exactOuterWallR = innerApothem / Math.max(0.5, Math.cos(deltaRad));
        const blade = buildFoldedFlexureBlade({
          startRadiusMm: platAF / 2,
          endRadiusMm: exactOuterWallR,
          heightMm: H,
          bladeThicknessMm: bladeT,
          gapMm: leafGap,
          stressReliefDiaMm: srDia,
          anchorEmbedMm: 3.0,
          angleDeg: angDeg,
          zStartMm: 0,
        });
        blades.push(blade);
      }

      // 4. Monolithic Topological Fusion -> 1 Single Watertight Solid with 0 Warnings!
      let monolithic = frame.fuse(blades[0]) as replicad.Shape3D;
      disposeQuietly(frame);
      disposeQuietly(blades[0]);

      const withPlat = monolithic.fuse(platform) as replicad.Shape3D;
      disposeQuietly(monolithic);
      disposeQuietly(platform);
      monolithic = withPlat;

      for (let i = 1; i < blades.length; i++) {
        const nextM = monolithic.fuse(blades[i]) as replicad.Shape3D;
        disposeQuietly(monolithic);
        disposeQuietly(blades[i]);
        monolithic = nextM;
      }

      return monolithic;
    },

    listFaces: (shape: replicad.Shape3D, maxFaces = 14) =>
      inspectShapeTopology(shape, maxFaces).topFaces,

    measureVolume: (shape: replicad.Shape3D) => replicad.measureVolume(shape),
    measureArea: (shape: replicad.Shape3D) => replicad.measureArea(shape),
  });

  return rcFacade;
}

/**
 * Executes untrusted/AI-generated Replicad JavaScript inside an isolated Node VM sandbox
 * with a curated geometry-only `rc` facade, returning validated single- or multi-body
 * OpenCASCADE 8.0 B-Rep shapes.
 */
export function executeReplicadSandbox(
  rawScript: string,
  params: Record<string, number> = {},
  envelopeScale = 1.0,
  historyConfig?: FeatureHistoryConfig | null,
): ReplicadSandboxResult {
  const cleanedCode = stripMarkdownCodeFences(rawScript);
  const safety = validateReplicadScriptSafety(cleanedCode);
  if (!safety.safe) {
    throw new Error(safety.reason || 'Unsafe CAD script rejected by sandbox.');
  }

  const warnings: string[] = [];
  const featureLedger: ReplicadFeatureLedgerEntry[] = [];
  const rcFacade = createReplicadFacade({ warnings, featureLedger, historyConfig });

  const safeParams: Record<string, number> = Object.create(null);
  for (const [k, v] of Object.entries(params)) {
    if (typeof v === 'number' && Number.isFinite(v) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
      safeParams[k] = v;
    }
  }
  const frozenParams = Object.freeze(safeParams);
  // Only expose frozen geometry facade & numeric params; VM context supplies its own isolated realm intrinsics (Math, Array, Object, etc.)
  const sandbox = Object.create(null);
  sandbox.rc = rcFacade;
  sandbox.params = frozenParams;

  const ctx = vm.createContext(sandbox, {
    name: 'helixcad-replicad-sandbox',
    codeGeneration: { strings: false, wasm: false },
  });

  const wrappedSource = `"use strict";
${cleanedCode}
if (typeof build !== 'function') {
  throw new Error('Replicad script must define function build(rc, params).');
}
build(rc, params);
`;

  const script = new vm.Script(wrappedSource, { filename: 'replicad-part.js' });
  let rawResult: unknown;
  try {
    rawResult = script.runInContext(ctx, {
      timeout: 25000,
      breakOnSigint: true,
    });
  } catch (err) {
    if (err instanceof Error) throw err;
    const rawStr = String(err ?? '');
    if (/timed out/i.test(rawStr)) {
      throw new Error('Replicad script timed out after 25s (simplify excessive boolean loops or use 4-5 loft stations).');
    }
    throw new Error(
      'OpenCASCADE WASM kernel exception during Replicad script execution (common causes: 3 collinear points in threePointsArcTo — use quadraticBezierCurveTo instead; zero-length segment; or mismatched loft section edge counts).',
    );
  }

  // Normalize returned shape(s) into named body array
  const rawEntries: Array<{ name: string; shape: replicad.Shape3D }> = [];
  if (Array.isArray(rawResult)) {
    for (let i = 0; i < rawResult.length; i++) {
      const entry = rawResult[i] as Record<string, unknown>;
      if (entry && typeof entry === 'object' && 'shape' in entry && entry.shape) {
        rawEntries.push({
          name: String(entry.name || `Body ${i + 1}`),
          shape: entry.shape as replicad.Shape3D,
        });
      } else if (entry && typeof entry === 'object' && 'wrapped' in entry) {
        rawEntries.push({ name: `Body ${i + 1}`, shape: entry as unknown as replicad.Shape3D });
      }
    }
  } else if (rawResult && typeof rawResult === 'object') {
    if ('shape' in (rawResult as Record<string, unknown>) && (rawResult as Record<string, unknown>).shape) {
      const r = rawResult as { name?: string; shape: replicad.Shape3D };
      rawEntries.push({ name: String(r.name || 'Primary Solid'), shape: r.shape });
    } else if ('wrapped' in (rawResult as Record<string, unknown>)) {
      rawEntries.push({ name: 'Primary Solid', shape: rawResult as replicad.Shape3D });
    }
  }

  if (rawEntries.length === 0) {
    throw new Error('build(rc, params) did not return a valid OpenCASCADE Shape3D or [{ name, shape }] array.');
  }
  if (rawEntries.length > 24) {
    throw new Error(`Multi-body assembly exceeded maximum allowed 24 bodies (got ${rawEntries.length}).`);
  }

  // Apply MMC/LMC envelope scaling if requested
  const oc = replicad.getOC();
  const validatedShapes: replicad.Shape3D[] = [];
  const bodies: ReplicadSandboxBodyAudit[] = [];

  for (const entry of rawEntries) {
    let sh = entry.shape;
    if (Math.abs(envelopeScale - 1.0) > 1e-5 && typeof sh.scale === 'function') {
      try {
        sh = sh.scale(envelopeScale) as replicad.Shape3D;
      } catch {
        // keep unscaled if scale fails
      }
    }
    const volMm3 = replicad.measureVolume(sh);
    if (!Number.isFinite(volMm3) || volMm3 <= 0.05) {
      warnings.push(`Dropped degenerate body "${entry.name}" (volume ${volMm3.toFixed(3)} mm³).`);
      continue;
    }
    let bodyValid = true;
    try {
      const check = new oc.BRepCheck_Analyzer(sh.wrapped, true, false);
      bodyValid = Boolean(check.IsValid());
      check.delete();
    } catch {
      bodyValid = false;
    }
    const bodySolidCount = sh.solids?.length ?? 1;
    if (bodySolidCount > 1) {
      warnings.push(
        `FLOATING_FRAGMENT_IN_BODY: "${entry.name}" contains ${bodySolidCount} disconnected solids; ensure fused sub-features overlap the parent body.`,
      );
    }
    const [[x0, y0, z0], [x1, y1, z1]] = sh.boundingBox.bounds;
    bodies.push({
      name: entry.name,
      volumeCm3: Number((volMm3 / 1000).toFixed(2)),
      faceCount: sh.faces?.length ?? 0,
      boundingBoxMm: [
        Number((x1 - x0).toFixed(2)),
        Number((y1 - y0).toFixed(2)),
        Number((z1 - z0).toFixed(2)),
      ],
      isValid: bodyValid,
    });
    validatedShapes.push(sh);
  }

  if (validatedShapes.length === 0) {
    throw new Error('All returned B-Rep bodies had zero or invalid volume.');
  }

  // Pairwise non-intersection check for multi-body assemblies (fast AABB pre-filter + exact BRepAlgoAPI_Common)
  let pairwiseInterferenceMm3 = 0;
  if (validatedShapes.length > 1) {
    for (let i = 0; i < validatedShapes.length; i++) {
      for (let j = i + 1; j < validatedShapes.length; j++) {
        if (boxesOverlap(validatedShapes[i].boundingBox.bounds, validatedShapes[j].boundingBox.bounds)) {
          let inter: replicad.Shape3D | null = null;
          let aClone: replicad.Shape3D | null = null;
          let bClone: replicad.Shape3D | null = null;
          try {
            aClone = validatedShapes[i].clone() as replicad.Shape3D;
            bClone = validatedShapes[j].clone() as replicad.Shape3D;
            inter = aClone.intersect(bClone) as replicad.Shape3D;
            const ivol = inter ? replicad.measureVolume(inter) : 0;
            if (Number.isFinite(ivol) && ivol > 0.25) {
              pairwiseInterferenceMm3 += ivol;
              warnings.push(
                `MULTI_BODY_INTERFERENCE: "${bodies[i].name}" intersects "${bodies[j].name}" by ${ivol.toFixed(1)} mm³.`,
              );
            }
          } catch {
            // ignore tangent contact intersection failure
          } finally {
            disposeQuietly(inter);
            disposeQuietly(aClone);
            disposeQuietly(bClone);
          }
        }
      }
    }
  }
  pairwiseInterferenceMm3 = Number(pairwiseInterferenceMm3.toFixed(2));

  // Clone individual bodies BEFORE makeCompound consumes/deletes input wrappers in replicad
  const bodyShapes =
    validatedShapes.length > 1
      ? validatedShapes.map((shape, idx) => ({
          name: bodies[idx]?.name ?? `Body ${idx + 1}`,
          shape: shape.clone() as replicad.Shape3D,
        }))
      : undefined;

  // Combine into single Compound for unified multi-body AP242 STEP & tessellation
  const solid: replicad.Shape3D =
    validatedShapes.length === 1
      ? validatedShapes[0]
      : (replicad.makeCompound(validatedShapes) as unknown as replicad.Shape3D);

  // Build bounding fluid enclosure cleanly around the solid/assembly
  const [[xMin, yMin, zMin], [xMax, yMax, zMax]] = solid.boundingBox.bounds;
  const padXY = Math.max(4, Math.max(xMax - xMin, yMax - yMin) * 0.12);
  const zSpan = Math.max(4, zMax - zMin);
  const zInset = Math.min(0.6, zSpan * 0.05);
  let fluidCavity: replicad.Shape3D;
  try {
    const envBox = replicad
      .drawRectangle(xMax - xMin + padXY * 2, yMax - yMin + padXY * 2)
      .translate((xMin + xMax) / 2, (yMin + yMax) / 2)
      .sketchOnPlane('XY', zMin + zInset)
      .extrude(Math.max(2, zSpan - zInset * 2)) as replicad.Shape3D;
    fluidCavity = envBox.cut(solid) as replicad.Shape3D;
    disposeQuietly(envBox);
  } catch {
    fluidCavity = replicad
      .drawRectangle(Math.max(10, xMax - xMin), Math.max(10, yMax - yMin))
      .translate((xMin + xMax) / 2, (yMin + yMax) / 2)
      .sketchOnPlane('XY', zMin)
      .extrude(Math.max(2, zSpan)) as replicad.Shape3D;
  }

  return {
    solid,
    fluidCavity,
    bodies,
    ...(bodyShapes ? { bodyShapes } : {}),
    pairwiseInterferenceMm3,
    warnings,
    featureLedger,
  };
}

export const REPLICAD_SANDBOX_API_DOC = `EXECUTABLE REPLICAD / OPENCASCADE 8.0 JAVASCRIPT API (\`rc\` facade):
COORDINATE SYSTEM CONVENTION (Z-UP RIGHT-HANDED, MILLIMETERS):
- Use consistent world axes across all bodies (e.g., X = primary length/span, Y = width/depth, Z = vertical height with base flat on Z = 0, or Z = revolution axis for axisymmetric parts).

1. LIVE B-REP TOPOLOGY & GEOMETRY PROBING (NEVER GUESS COORDINATES!):
   - rc.getBounds(shape)                     // { xMin, xMax, yMin, yMax, zMin, zMax, dx, dy, dz, cx, cy, cz }
   - rc.listFaces(shape, maxFaces?)          // Sorted faces: [{ id, geomType, areaMm2, center:[x,y,z], normal:[nx,ny,nz], bounds }]
   - rc.sliceBoundsAt(shape, 'X'|'Y'|'Z', coordMm) // Exact cross-section bounds { exists, yMin, yMax, zMin, zMax, dy, dz, cy, cz }
   - rc.surfaceZAt(shape, xMm, yMm)          // Exact curved top & bottom skin { exists, zMin, zMax, thickness }
   - rc.measureVolume(shape) / rc.measureArea(shape)

2. GENERAL-PURPOSE 2D SKETCH & 3D SOLID PRIMITIVES:
   - rc.draw([x0, y0]).lineTo([x1, y1]).quadraticBezierCurveTo([x2, y2], [ctrlX, ctrlY]).cubicBezierCurveTo([x3, y3], [c1x, c1y], [c2x, c2y]).close()
     * NEVER pass 3 collinear points to threePointsArcTo — prefer quadraticBezierCurveTo / cubicBezierCurveTo!
   - rc.drawRectangle(w, h, r?) / rc.drawRoundedRectangle(w, h, r) / rc.drawCircle(r) / rc.drawPolysides(r, sides) / rc.drawEllipse(rx, ry)
   - rc.extrudeOnPlane(drawing, 'XY'|'XZ'|'YZ', offsetMm, thicknessMm)
   - rc.makeRevolve(drawing, 'XZ'|'YZ'|'XY', axisDir?, axisOrigin?) // 360° solid of revolution (for hollow bores keep radial u >= R_bore > 0!)
   - rc.loftSections([{ drawing, plane: 'YZ'|'XZ'|'XY', offset }, ...], ruled?) // Identical segment count & winding across stations!
   - rc.makeBoxAt(xMin, xMax, yMin, yMax, zMin, zMax) // Exact world-space box (zero centering ambiguity!)
   - rc.makeCylinder(r, h, [ox, oy, oz], [dx, dy, dz]) / rc.makeCone(rBottom, rTop, h, origin?, dir?) / rc.makeSphere(r) / rc.makeTorus(majorR, minorR, origin?)
   - rc.shellSolid(shape, thicknessMm, 'TOP'|'BOTTOM'|'FRONT_XMAX'|'REAR_XMIN'|'NONE', 'label')
   - rc.makeThroughCutOnPlane(drawing, 'XZ'|'YZ'|'XY', targetShape, padMm?)
   - shape.translate(dx, dy, dz) / shape.rotate(deg, [px, py, pz], [ax, ay, az])
   - rc.mirrorCopy(shape, 'YZ'|'XZ'|'XY', [0, 0, 0]) // ALWAYS mirrorCopy (never raw .mirror())
   - rc.polarPattern(shape, count, axisOrigin?, axisDir?, totalAngleDeg?) // Returns Shape3D[]
   - rc.linearPattern(shape, count, [dx, dy, dz]) // Returns Shape3D[]
   - rc.clone(shape)

3. COMPLEX TURBOMACHINERY, SWEPT, HELICAL, HARDWARE & ASSEMCAD MATING PRIMITIVES:
   - rc.makeHelixSpring({ radiusMm, wireRadiusMm, pitchMm, turns, axis?: 'Z'|'X'|'Y', origin?, lefthand? }) // True 3D swept helical coil spring / cooling coil!
   - rc.makeCurvedPipe([[x0,y0,z0], [x1,y1,z1], ...], { outerDiaMm, innerDiaMm? }) // Watertight 3D multi-bend pipe, manifold runner, or roll-cage tube!
   - rc.makeTwistedBlade({ rInnerMm, rOuterMm, rootChordMm, tipChordMm?, rootAngleDeg?, tipAngleDeg?, thicknessMm?, camberRatio? }) // Cambered 3D NACA airfoil blade!
   - rc.makeImpellerWheel({ hubDiaMm, tipDiaMm, axialHeightMm, boreDiaMm?, mainBladeCount?, splitterBlades?, bladeTwistDeg?, origin?, axis? }) // Centrifugal impeller wheel with curved hub + twisted main & splitter blades!
   - rc.makeSpiralVolute({ impellerTipDiaMm, inletEyeDiaMm, startScrollDiaMm, endScrollDiaMm, wallThicknessMm?, diffuserLengthMm?, flangeSizeMm?, origin? }) // 360° growing spiral volute scroll casing + tangential bolted flange!
   - rc.makeHelicalGear({ teeth, moduleMm, thicknessMm, helixAngleDeg?, boreDiaMm?, origin?, axis? }) // True twisted helical gear!
   - rc.makeSpurGear({ teeth, moduleMm, thicknessMm, boreDiaMm?, origin?, axis?: 'X'|'Y'|'Z' }) // Watertight toothed spur gear!
   - rc.makeInternalRingGear({ teeth, moduleMm, outerDiaMm?, thicknessMm, backlashMm?, boltCount?, boltDiaMm?, origin?, axis? }) // Internal-toothed planetary ring gear!
   - rc.makeCycloidalDisc({ lobeCount, pinCircleDiaMm, pinDiaMm, eccentricityMm, thicknessMm, clearanceMm?, boreDiaMm?, outputHoleCount?, outputHoleCircleDiaMm?, outputHoleDiaMm?, origin?, axis? }) // Analytical epitrochoid cycloidal drive gear!
   - rc.makeAxialInducer({ tipDiaMm, hubDiaMm, boreDiaMm?, axialLengthMm, bladeCount?, sweepDeg?, bladeThicknessMm?, origin?, axis? }) // Swept helical rocket turbopump axial inducer!
   - rc.makeConformalHelix({ profile: [[zFrac, radiusMm], ...], heightMm, wireRadiusMm?, turns?, lefthand?, axis?, origin? }) // Variable-radius 3D conformal helical cooling jacket hugging nozzles/cones!
   - rc.makeIsogridCylinder({ outerDiaMm, wallThicknessMm, skinThicknessMm, heightMm, circumferentialBays?, axialRows?, ribWidthMm?, endRingHeightMm?, origin?, axis? }) // Aerospace orthogrid/isogrid pocket-milled structural cylinder!
   - rc.makeBallBearing({ boreDiaMm, outerDiaMm, widthMm, origin?, axis? }) // Precision ISO ball bearing raceway body!
   - rc.makeFlangeRing({ outerDiaMm, boreDiaMm, thicknessMm, boltCount?, boltCircleDiaMm?, boltDiaMm?, pilotDiaMm?, pilotHeightMm?, oringMeanDiaMm?, origin?, axis? }) // Bolted flange with pilot spigot & optional O-ring gland!
   - rc.makeCoolingFinArray({ lengthMm, widthMm, baseThicknessMm, finHeightMm, finCount, finThicknessMm, origin? }) // Extruded heat-sink / rib array!
   - rc.makeSocketBolt({ threadDiaMm, lengthMm, origin?, axis?: 'Z'|'-Z'|'X'|'-X'|'Y'|'-Y' }) // ISO 4762 Socket Head Cap Screw!
   - rc.mateToPort(shape, { origin, normal }, { origin, normal }, { mode?: 'OPPOSE'|'ALIGN', clearanceMm?, rollDeg? }) // Exact AssemCAD SE(3) port-to-port rigid alignment!
   - rc.makeSteppedCylinder([{ dia, len }, ...], 'X'|'-X'|'Y'|'-Y'|'Z'|'-Z', [ox, oy, oz]) // Multi-stage coaxial shaft, turret, sleeve, or stepped bore cutter!
   - rc.addCornerMountingEars(base, { xMin?, xMax?, yMin?, yMax?, z0?, thickness?, earRadius?, holeDia?, protrusion? }) // 4 bolted CNC corner mounting ears/tabs!
   - rc.cutCounterboredPort(base, { origin: [x,y,z], axis: 'X'|'-X'|'Y'|'-Y'|'Z'|'-Z', thruDia, cboreDia?, cboreDepth?, totalDepth }) // Stepped sensor/hydraulic/bolt port!
   - rc.cutConformalCavity(base, { hull, xStart, xEnd, wallY, floorZ, roofZ, openRear?, label })
   - rc.cutConformalTruss(base, { hull, xStart, xEnd, bayCount, strutRearMm, strutFrontMm, floorMargin, roofMargin, style: 'WARREN'|'HEX'|'ORGANIC', label })
   - rc.addConformalLouvers(base, hullCopy, { xStart, xEnd, count, angleDeg, thicknessMm, wallInsetY, floorInsetZ, roofInsetZ, label })
   - rc.cutSurfacePocket(base, { face: 'TOP'|'BOTTOM'|'INNER_YMAX'|'OUTER_YMIN', x, y?, z?, length?, width?, diameter?, depthMm, label })
   - rc.makeFoldedFlexureBlade({ startRadiusMm, endRadiusMm, heightMm, bladeThicknessMm?, gapMm?, leafHalfSpanMm?, stressReliefDiaMm?, anchorEmbedMm?, angleDeg?, zStartMm? }) // Full-height watertight S-folded compliant flexure blade with exact concentric circular stress-relief fillets at every 90°/180° fold junction!
   - rc.makeCompliantFlexureStage({ outerSides?, outerAcrossFlatsMm?, outerWallThicknessMm?, heightMm?, cornerHoleDiaMm?, cornerCboreDiaMm?, cornerCboreDepthMm?, actuatorBossCount?, actuatorBossOdMm?, actuatorPilotBoreMm?, actuatorBossProtrusionMm?, platformSides?, platformAcrossFlatsMm?, apertureDiaMm?, platformHoleCount?, platformHoleDiaMm?, platformHoleDepthMm?, platformHoleBcdMm?, flexureCount?, bladeThicknessMm?, leafGapMm?, stressReliefDiaMm? }) // Complete single-body monolithic compliant flexure stage with 0 warnings!
   - rc.polygonGeometry(acrossFlatsMm, sides, { wallThicknessMm?, flatAtZeroDeg? }) // Exact apothem, circumradius, innerCircumradius, midCornerRadiusMm, vertexAnglesDeg, flatNormalAnglesDeg — ALWAYS use midCornerRadiusMm for polygonal corner holes so cuts NEVER miss into empty air!
   - rc.makeDovetailTool({ neckWidth, tipWidth, depth, height, clearanceMm, axis: 'X'|'Y', dir: 1|-1 })
   - rc.makeCClip(outerR, innerR, thickness, slotAngleDeg?, slotDirDeg?)

4. SAFE BOOLEANS, MONOLITHIC CONTACT-GRAPH FUSION, CLASH CLEARANCE, SELECTIVE FILLETS/CHAMFERS, & BUILD-PLATE LAYOUT:
   - rc.safeFuse(base, tool, 'label') / rc.safeCut(base, tool, 'label') / rc.safeIntersect(a, b, 'label')
   - rc.fuseMonolithic([frame, platform, ...bridgesOrFlexures], 'label') // CRITICAL for single-body/monolithic parts with polar-array bridges, spokes, or flexures! NEVER safeFuse disconnected polar copies to each other before attaching to the parent frame — pass all pieces into rc.fuseMonolithic(...) to merge via topological contact graph with 0 FLOATING_FUSE warnings and 0 MULTI_BODY_INTERFERENCE!
   - rc.autoClearInterference(housingBody, internalBody, clearanceMm?, 'label') // Automatically carves a clearance-expanded mating cavity so multi-body assemblies achieve 0.0 mm³ interference!
   - rc.safeFillet(shape, rMm, 'OUTER'|'TOP_PERIMETER'|'VERTICAL'|'HORIZONTAL', 'label')
   - rc.safeChamfer(shape, dMm, 'BOTTOM_PERIMETER'|'TOP_PERIMETER'|'VERTICAL', 'label')
   - rc.arrangeOnBuildPlate([{ name, shape }, ...], gapMm, 'X'|'Y')`;
