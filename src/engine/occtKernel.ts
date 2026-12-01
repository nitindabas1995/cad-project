import path from 'path';
import initOC from 'replicad-opencascadejs';
import * as replicad from 'replicad';
import { getFeatureMap } from './constraintSolver';
import {
  makeHistoryCacheSuffix,
  shouldApplyFeatureStep,
  type FeatureHistoryConfig,
  type FeatureLedgerEntry,
} from './featureHistory';
import { applySafeFilletOrChamfer, executeReplicadSandbox } from './replicadSandbox';
import {
  buildFeatureDrivenKinematicAssembly,
  type KinematicMateConstraint,
} from './kinematicAssemblySolver';
import {
  analyzeCncReachabilityFromFaces,
  classifyFaceCncAccess,
} from './spatialBrepCopilot';
import { attachSemanticDnaToCatalog } from './semanticBrepDna';
import {
  computeExternalMesherReadiness,
  type ExternalMesherReadinessAudit,
} from './meshabilityAudit';
import type {
  BrepFaceGeomType,
  CncReachabilityAudit,
  OcctBrepFaceInfo,
} from './occtTypes';
import type {
  CadLoftStation,
  CadProgramIR,
  ExtractedBlueprintSpec,
  ToleranceEnvelope,
} from './types';

export interface OcctBrepAudit {
  kernel: string;
  schema: string;
  isValid: boolean;
  solidCount: number;
  shellCount: number;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  volumeCm3: number;
  surfaceAreaCm2: number;
  massGrams: number;
  fluidVolumeCm3: number;
  boundingBoxMm: [number, number, number];
  buildTimeMs: number;
  solidStepBytes: number;
  fluidStepBytes: number;
  minEdgeLengthMm: number;
  sliverFaceCount: number;
  meshabilityGrade: 'SOLVER_READY' | 'MINOR_SLIVERS' | 'NEEDS_HEALING';
  namedSelections: string[];
  warnings?: string[];
  operationStats?: {
    total: number;
    applied: number;
    skipped: number;
    noopCuts: number;
    disconnectedAdds: number;
  };
  bodies?: Array<{
    name: string;
    volumeCm3: number;
    faceCount: number;
    boundingBoxMm: [number, number, number];
    isValid: boolean;
  }>;
  pairwiseInterferenceMm3?: number;
  engineMode?: 'OCCT_IR' | 'OCCT_REPLICAD_CODE' | 'OCCT_PARAMETRIC';
  featureLedger?: FeatureLedgerEntry[];
  faceCatalog?: OcctBrepFaceInfo[];
  cncReachability?: CncReachabilityAudit;
  mesherReadiness?: ExternalMesherReadinessAudit;
}

export interface OcctTessellatedMesh {
  vertices: number[];
  normals: number[];
  triangles: number[];
  edgeLines: number[];
}

export interface OcctNamedBodyMesh {
  name: string;
  colorHex: string;
  mesh: OcctTessellatedMesh;
}

export interface OcctBuildResult {
  cacheKey: string;
  audit: OcctBrepAudit;
  solidMesh: OcctTessellatedMesh;
  fluidMesh: OcctTessellatedMesh;
  bodyMeshes?: OcctNamedBodyMesh[];
  solidStep: string | null;
  fluidStep: string | null;
}

// Singleton OpenCASCADE WASM instance + LRU cache
let ocInstancePromise: Promise<unknown> | null = null;
const buildCache = new Map<string, OcctBuildResult>();
const MAX_CACHE_ENTRIES = 12;

export async function ensureOcctReady(): Promise<void> {
  if (!ocInstancePromise) {
    ocInstancePromise = (async () => {
      const wasmPath = path.resolve(
        process.cwd(),
        'node_modules/replicad-opencascadejs/dist/replicad_single.wasm',
      );
      const oc = await initOC({
        locateFile: () => wasmPath,
      });
      replicad.setOC(oc);
      return oc;
    })();
  }
  await ocInstancePromise;
}

function makeCacheKey(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope,
  historyConfig?: FeatureHistoryConfig | null,
): string {
  const f = getFeatureMap(spec, envelope);
  const n = (v: number | undefined) => (Number.isFinite(v) ? (v as number) : 0);
  return JSON.stringify({
    fam: spec.partFamily,
    env: envelope,
    hist: makeHistoryCacheSuffix(historyConfig),
    clk: Number(n(spec.reconstructionClockingOffsetDeg).toFixed(2)),
    rho: spec.alloyDensityKgM3,
    f: {
      so: Number(n(f.shroud_od).toFixed(2)),
      si: Number(n(f.shroud_id).toFixed(2)),
      ho: Number(n(f.hub_od).toFixed(2)),
      hb: Number(n(f.hub_bore).toFixed(2)),
      L: Number(n(f.axial_length).toFixed(2)),
      fo: Number(n(f.flange_od).toFixed(2)),
      vc: Math.round(n(f.vane_count)),
      va: Number(n(f.vane_exit_angle).toFixed(1)),
      vt: Number(n(f.vane_thickness).toFixed(2)),
      bc: Math.round(n(f.bolt_count)),
    },
    prog: spec.cadProgram ? JSON.stringify(spec.cadProgram) : null,
    script: spec.replicadScript ?? null,
    fluidScript: spec.fluidReplicadScript ?? null,
    rParams: spec.replicadParams ?? null,
    customF: spec.replicadScript
      ? spec.features.map((ft) => `${ft.key}:${Number(n(f[ft.key]).toFixed(3))}`).join('|')
      : null,
  });
}

/**
 * Builds an analytical OpenCASCADE B-Rep multi-station NURBS loft along Z
 * from circle, ellipse, rounded-rect, or arbitrary polygon cross-sections.
 */
function buildLoftSolidOcct(
  stations: CadLoftStation[],
  s: number,
  ruled = false,
): replicad.Shape3D {
  if (!Array.isArray(stations) || stations.length < 2) {
    throw new Error('Loft requires at least 2 axial cross-section stations.');
  }
  const ordered = [...stations].sort((a, b) => a.zMm - b.zMm);
  const sketches: replicad.Sketch[] = ordered.map((st) => {
    const z = st.zMm * s;
    const twist = st.twistDeg ?? 0;
    let drawing: replicad.Drawing;
    if (st.shape === 'ellipse') {
      const rx = Math.max(0.5, (st.rxMm ?? st.radiusMm ?? 10) * s);
      const ry = Math.max(0.5, (st.ryMm ?? rx * 0.7) * s);
      drawing = replicad.drawEllipse(rx, ry);
    } else if (st.shape === 'rect') {
      const w = Math.max(1.0, (st.widthMm ?? 20) * s);
      const h = Math.max(1.0, (st.heightMm ?? w) * s);
      const cr = st.cornerRadiusMm ? Math.min(w * 0.4, h * 0.4, st.cornerRadiusMm * s) : 0;
      drawing =
        cr > 0.05 ? replicad.drawRoundedRectangle(w, h, cr) : replicad.drawRectangle(w, h);
    } else if (st.shape === 'polygon' && Array.isArray(st.polygon) && st.polygon.length >= 3) {
      const pts = st.polygon.map(([x, y]): [number, number] => [x * s, y * s]);
      let pen = replicad.draw(pts[0]);
      let prev = pts[0];
      for (let i = 1; i < pts.length; i++) {
        if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) < 1e-4) continue;
        pen = pen.lineTo(pts[i]);
        prev = pts[i];
      }
      drawing = pen.close();
    } else {
      const r = Math.max(0.5, (st.radiusMm ?? 10) * s);
      drawing = replicad.drawCircle(r);
    }
    if (Math.abs(twist) > 0.01) {
      drawing = drawing.rotate(twist, [0, 0]);
    }
    return drawing.sketchOnPlane('XY', z) as replicad.Sketch;
  });

  const [first, ...rest] = sketches;
  return first.loftWith(rest, { ruled }) as replicad.Shape3D;
}

/**
 * Executes an arbitrary compositional CadProgramIR v2.0 (synthesized from any uploaded 2D drawing,
 * research paper PDF, text prompt, or vector DXF contour) inside OpenCASCADE 8.0.
 */
function buildCustomProgramOcct(
  program: CadProgramIR,
  envelopeScale: number,
  historyConfig?: FeatureHistoryConfig | null,
): {
  solid: replicad.Shape3D;
  fluidCavity: replicad.Shape3D;
  warnings: string[];
  operationStats: {
    total: number;
    applied: number;
    skipped: number;
    noopCuts: number;
    disconnectedAdds: number;
  };
  featureLedger: FeatureLedgerEntry[];
} {
  const s = Math.max(0.95, Math.min(1.05, envelopeScale));
  let solid: replicad.Shape3D;
  const featureLedger: FeatureLedgerEntry[] = [];

  const disposeShape = (shape: { delete?: () => void } | null | undefined) => {
    try {
      shape?.delete?.();
    } catch {
      // already disposed
    }
  };

  const buildRevolveSolidOnAxis = (
    rawStart: [number, number],
    rawSegments: { kind: 'line' | 'arc'; to: [number, number]; via?: [number, number] }[],
    axis: 'X' | 'Y' | 'Z' = 'Z',
    origin: [number, number, number] = [0, 0, 0],
  ): replicad.Shape3D => {
    const start: [number, number] = [Math.max(0, rawStart[0] * s), rawStart[1] * s];
    let pen = replicad.draw(start);
    let lastPt = start;
    for (const seg of rawSegments) {
      const to: [number, number] = [Math.max(0, seg.to[0] * s), seg.to[1] * s];
      if (Math.hypot(to[0] - lastPt[0], to[1] - lastPt[1]) < 1e-4) continue;
      if (seg.kind === 'arc' && seg.via) {
        const via: [number, number] = [Math.max(0, seg.via[0] * s), seg.via[1] * s];
        try {
          pen = pen.threePointsArcTo(to, via);
        } catch {
          pen = pen.lineTo(to);
        }
      } else {
        pen = pen.lineTo(to);
      }
      lastPt = to;
    }
    let rev = pen.close().sketchOnPlane('XZ').revolve([0, 0, 1]) as replicad.Shape3D;
    if (axis === 'X') {
      const rot = rev.rotate(90, [0, 0, 0], [0, 1, 0]) as replicad.Shape3D;
      disposeShape(rev);
      rev = rot;
    } else if (axis === 'Y') {
      const rot = rev.rotate(-90, [0, 0, 0], [1, 0, 0]) as replicad.Shape3D;
      disposeShape(rev);
      rev = rot;
    }
    if (Math.hypot(origin[0], origin[1], origin[2]) > 1e-4) {
      const tr = rev.translate(origin[0] * s, origin[1] * s, origin[2] * s) as replicad.Shape3D;
      disposeShape(rev);
      rev = tr;
    }
    return rev;
  };

  const extrudeContourOnPlane = (
    poly: [number, number][],
    plane: 'XY' | 'XZ' | 'YZ',
    offset: number,
    thick: number,
    arcStart?: [number, number],
    arcSegments?: { kind: 'line' | 'arc'; to: [number, number]; via?: [number, number] }[],
  ): replicad.Shape3D => {
    let closed: replicad.Drawing;
    if (arcStart && Array.isArray(arcSegments) && arcSegments.length >= 2) {
      const st: [number, number] = [arcStart[0] * s, arcStart[1] * s];
      let pen = replicad.draw(st);
      let prev = st;
      for (const seg of arcSegments) {
        const to: [number, number] = [seg.to[0] * s, seg.to[1] * s];
        if (Math.hypot(to[0] - prev[0], to[1] - prev[1]) < 1e-4) continue;
        if (seg.kind === 'arc' && seg.via) {
          const via: [number, number] = [seg.via[0] * s, seg.via[1] * s];
          try {
            pen = pen.threePointsArcTo(to, via);
          } catch {
            pen = pen.lineTo(to);
          }
        } else {
          pen = pen.lineTo(to);
        }
        prev = to;
      }
      closed = pen.close();
    } else {
      if (poly.length < 3) {
        throw new Error('Extrusion polygon requires at least 3 vertices.');
      }
      let pen = replicad.draw(poly[0]);
      let prev = poly[0];
      for (let i = 1; i < poly.length; i++) {
        const pt = poly[i];
        if (Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) < 1e-4) continue;
        pen = pen.lineTo(pt);
        prev = pt;
      }
      closed = pen.close();
    }
    if (plane === 'YZ') {
      // YZ plane: u=Y, v=Z, normal=+X -> X in [offset, offset + thick]
      return closed.sketchOnPlane('YZ', offset).extrude(thick) as replicad.Shape3D;
    }
    if (plane === 'XZ') {
      // replicad XZ plane normal is -Y; negating offset & extrude depth yields exact Y in [offset, offset + thick]
      return closed.sketchOnPlane('XZ', -offset).extrude(-thick) as replicad.Shape3D;
    }
    // XY plane: u=X, v=Y, normal=+Z -> Z in [offset, offset + thick]
    return closed.sketchOnPlane('XY', offset).extrude(thick) as replicad.Shape3D;
  };

  const createMirroredInstances = (
    makeBase: () => replicad.Shape3D,
    mirror?: 'NONE' | 'X' | 'Y' | 'Z' | 'XY',
  ): { shape: replicad.Shape3D; makeExpanded?: () => replicad.Shape3D }[] => {
    const out: { shape: replicad.Shape3D; mirrorOp?: (s: replicad.Shape3D) => replicad.Shape3D }[] = [
      { shape: makeBase() },
    ];
    if (!mirror || mirror === 'NONE') return out;
    try {
      // Note: replicad's shape.mirror() consumes/deletes the source WASM handle in-place,
      // so every mirrored instance MUST be constructed from a fresh makeBase() handle.
      if (mirror === 'X') {
        out.push({
          shape: makeBase().mirror('YZ') as replicad.Shape3D,
          mirrorOp: (sh) => sh.mirror('YZ') as replicad.Shape3D,
        });
      } else if (mirror === 'Y') {
        out.push({
          shape: makeBase().mirror('XZ') as replicad.Shape3D,
          mirrorOp: (sh) => sh.mirror('XZ') as replicad.Shape3D,
        });
      } else if (mirror === 'Z') {
        out.push({
          shape: makeBase().mirror('XY') as replicad.Shape3D,
          mirrorOp: (sh) => sh.mirror('XY') as replicad.Shape3D,
        });
      } else if (mirror === 'XY') {
        out.push(
          {
            shape: makeBase().mirror('YZ') as replicad.Shape3D,
            mirrorOp: (sh) => sh.mirror('YZ') as replicad.Shape3D,
          },
          {
            shape: makeBase().mirror('XZ') as replicad.Shape3D,
            mirrorOp: (sh) => sh.mirror('XZ') as replicad.Shape3D,
          },
          {
            shape: (makeBase().mirror('YZ') as replicad.Shape3D).mirror('XZ') as replicad.Shape3D,
            mirrorOp: (sh) => (sh.mirror('YZ') as replicad.Shape3D).mirror('XZ') as replicad.Shape3D,
          },
        );
      }
    } catch {
      // Fallback to already-created instances if mirror fails
    }
    return out;
  };

  if (program.base.kind === 'revolve') {
    solid = buildRevolveSolidOnAxis(
      program.base.start,
      program.base.segments,
      program.base.axis ?? 'Z',
    );
  } else if (program.base.kind === 'loft') {
    solid = buildLoftSolidOcct(program.base.stations, s, Boolean(program.base.ruled));
  } else {
    const poly = program.base.polygon.map(([u, v]): [number, number] => [u * s, v * s]);
    const thick = Math.max(1.0, program.base.thicknessMm * s);
    const plane = program.base.plane ?? 'XY';
    const rawOffset = program.base.offsetMm ?? program.base.zStartMm ?? -program.base.thicknessMm / 2;
    const offset = rawOffset * s;
    solid = extrudeContourOnPlane(
      poly,
      plane,
      offset,
      thick,
      program.base.start,
      program.base.segments,
    );
  }

  const warnings: string[] = [];
  const operationStats = {
    total: (program.operations ?? []).length,
    applied: 0,
    skipped: 0,
    noopCuts: 0,
    disconnectedAdds: 0,
  };

  const formatBounds = (shape: replicad.Shape3D): string => {
    const [[x0, y0, z0], [x1, y1, z1]] = shape.boundingBox.bounds;
    return `X[${x0.toFixed(1)}..${x1.toFixed(1)}] Y[${y0.toFixed(1)}..${y1.toFixed(1)}] Z[${z0.toFixed(1)}..${z1.toFixed(1)}]`;
  };

  const getSolidCount = (shape: replicad.Shape3D): number => {
    const maybeSolids = (shape as unknown as { solids?: unknown[] }).solids;
    return Array.isArray(maybeSolids) ? maybeSolids.length : 1;
  };

  const applyCheckedCut = (tool: replicad.Shape3D, opDesc: string): boolean => {
    const prevVol = replicad.measureVolume(solid);
    const nextSolid = solid.cut(tool);
    if (!nextSolid) {
      warnings.push(`Skipped ${opDesc}: Boolean cut returned empty shape.`);
      return false;
    }
    const nextVol = replicad.measureVolume(nextSolid);
    if (nextVol <= 0.05) {
      disposeShape(nextSolid);
      warnings.push(`Skipped ${opDesc}: Boolean cut consumed entire solid.`);
      return false;
    }
    const removedMm3 = prevVol - nextVol;
    if (removedMm3 < 0.5) {
      disposeShape(nextSolid);
      operationStats.noopCuts++;
      warnings.push(
        `NOOP_CUT: ${opDesc} removed ${removedMm3.toFixed(2)} mm³ (tool missed solid bounds ${formatBounds(solid)}).`,
      );
      return false;
    }
    disposeShape(solid);
    solid = nextSolid;
    return true;
  };

  const applyCheckedAdd = (
    tool: replicad.Shape3D,
    opDesc: string,
    retryExpandedTool?: () => replicad.Shape3D,
  ): boolean => {
    const prevVol = replicad.measureVolume(solid);
    let nextSolid = solid.fuse(tool);
    let nextVol = nextSolid ? replicad.measureVolume(nextSolid) : 0;
    let nextCount = nextSolid ? getSolidCount(nextSolid) : 0;

    // Auto-heal coplanar flush touching faces with a tiny 0.08 mm overlap tolerance
    if (retryExpandedTool && (!nextSolid || nextVol <= prevVol + 0.5 || nextCount > 1)) {
      disposeShape(nextSolid);
      const expanded = retryExpandedTool();
      nextSolid = solid.fuse(expanded);
      disposeShape(expanded);
      nextVol = nextSolid ? replicad.measureVolume(nextSolid) : 0;
      nextCount = nextSolid ? getSolidCount(nextSolid) : 0;
    }

    if (!nextSolid || nextVol <= 0.05) {
      disposeShape(nextSolid);
      warnings.push(`Skipped ${opDesc}: Boolean fuse resulted in zero-volume solid.`);
      return false;
    }
    if (nextVol - prevVol < 0.5) {
      disposeShape(nextSolid);
      warnings.push(
        `NOOP_ADD: ${opDesc} added only ${(nextVol - prevVol).toFixed(2)} mm³ (completely enclosed inside existing solid).`,
      );
      return false;
    }
    disposeShape(solid);
    solid = nextSolid;
    if (nextCount > 1) {
      operationStats.disconnectedAdds++;
      warnings.push(
        `DISCONNECTED_SOLID: ${opDesc} produced ${nextCount} separate solids (not touching base bounds ${formatBounds(solid)}).`,
      );
    }
    return true;
  };

  const applyMirroredBoolean = (
    isCut: boolean,
    makeBase: () => replicad.Shape3D,
    mirror: 'NONE' | 'X' | 'Y' | 'Z' | 'XY' | undefined,
    opDesc: string,
    makeExpandedBase?: () => replicad.Shape3D,
  ): boolean => {
    const instances = createMirroredInstances(makeBase, mirror);
    let anyApplied = false;
    for (let idx = 0; idx < instances.length; idx++) {
      const entry = instances[idx] as {
        shape: replicad.Shape3D;
        mirrorOp?: (s: replicad.Shape3D) => replicad.Shape3D;
      };
      const inst = entry.shape;
      const tag = instances.length > 1 ? `${opDesc} [${idx + 1}/${instances.length}]` : opDesc;
      const expandedFn = makeExpandedBase
        ? () => (entry.mirrorOp ? entry.mirrorOp(makeExpandedBase()) : makeExpandedBase())
        : undefined;
      const ok = isCut
        ? applyCheckedCut(inst, tag)
        : applyCheckedAdd(inst, tag, expandedFn);
      if (ok) anyApplied = true;
      disposeShape(inst);
    }
    return anyApplied;
  };

  const mapIrOpToLedgerOp = (opName: string): FeatureLedgerEntry['op'] => {
    if (opName === 'fillet') return 'FILLET';
    if (opName === 'chamfer') return 'CHAMFER';
    if (opName === 'shell') return 'CAVITY';
    if (opName.includes('add') || opName === 'polar_boss_array' || opName === 'polar_blade_array') return 'FUSE';
    return 'CUT';
  };

  for (let opIdx = 0; opIdx < (program.operations ?? []).length; opIdx++) {
    const op = program.operations[opIdx];
    const stepIndex = opIdx + 1;
    const ledgerOp = mapIrOpToLedgerOp(op.op);
    const stepLabel = op.label || `${op.op} #${stepIndex}`;
    const histAction = shouldApplyFeatureStep(stepIndex, historyConfig);
    if (histAction !== 'APPLY') {
      featureLedger.push({
        stepIndex,
        label: stepLabel,
        op: ledgerOp,
        applied: false,
        status: histAction,
        volumeDeltaMm3: 0,
        note: histAction === 'SUPPRESSED' ? 'Suppressed by engineer' : 'Rolled back in feature tree',
      });
      continue;
    }
    const prevOpVol = replicad.measureVolume(solid);
    const opDesc = `${op.op}${op.label ? ` (${op.label})` : ` #${opIdx + 1}`}`;
    let opSuccess = false;
    try {
      if (op.op === 'cylinder_cut' || op.op === 'cylinder_add') {
        const r = Math.max(0.25, op.radiusMm * s);
        const len = Math.max(0.5, op.lengthMm * s);
        const orig: [number, number, number] = [
          op.originMm[0] * s,
          op.originMm[1] * s,
          op.originMm[2] * s,
        ];
        const dir: [number, number, number] =
          op.axis === 'X' ? [1, 0, 0] : op.axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
        opSuccess = applyMirroredBoolean(
          op.op === 'cylinder_cut',
          () => replicad.makeCylinder(r, len, orig, dir),
          op.mirror,
          opDesc,
          () =>
            replicad.makeCylinder(
              r,
              len + 0.16,
              [orig[0] - dir[0] * 0.08, orig[1] - dir[1] * 0.08, orig[2] - dir[2] * 0.08],
              dir,
            ),
        );
      } else if (op.op === 'bolt_circle_cut') {
        const count = Math.max(1, Math.min(24, Math.round(op.count)));
        const bcdR = (op.bcdDiameterMm / 2) * s;
        const holeR = Math.max(0.25, (op.holeDiameterMm / 2) * s);
        const axisStart = op.zStartMm * s;
        const depth = Math.max(1.0, op.depthMm * s);
        const a0 = op.startAngleDeg ?? 0;
        const axis = op.axis ?? 'Z';
        const ctr = op.centerMm
          ? [op.centerMm[0] * s, op.centerMm[1] * s, op.centerMm[2] * s]
          : [0, 0, 0];
        const dir: [number, number, number] =
          axis === 'X' ? [1, 0, 0] : axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
        let missed = 0;
        let cutCount = 0;
        for (let i = 0; i < count; i++) {
          const rad = ((a0 + (i / count) * 360) * Math.PI) / 180;
          const u = Math.cos(rad) * bcdR;
          const v = Math.sin(rad) * bcdR;
          const orig: [number, number, number] =
            axis === 'X'
              ? [axisStart, ctr[1] + u, ctr[2] + v]
              : axis === 'Y'
                ? [ctr[0] + u, axisStart, ctr[2] + v]
                : [ctr[0] + u, ctr[1] + v, axisStart];
          const hole = replicad.makeCylinder(holeR, depth, orig, dir);
          const prevVol = replicad.measureVolume(solid);
          const nextSolid = solid.cut(hole);
          disposeShape(hole);
          const nextVol = nextSolid ? replicad.measureVolume(nextSolid) : 0;
          if (nextSolid && nextVol > 0.05 && prevVol - nextVol >= 0.5) {
            disposeShape(solid);
            solid = nextSolid;
            cutCount++;
          } else {
            disposeShape(nextSolid);
            missed++;
          }
        }
        opSuccess = cutCount > 0;
        if (missed > 0) {
          operationStats.noopCuts++;
          warnings.push(
            `NOOP_CUT: ${missed}/${count} holes in ${opDesc} missed the solid (bounds ${formatBounds(solid)}).`,
          );
        }
      } else if (op.op === 'polar_boss_array') {
        const count = Math.max(2, Math.min(24, Math.round(op.count)));
        const bcdR = (op.bcdDiameterMm / 2) * s;
        const bossR = Math.max(1.5, (op.bossDiameterMm / 2) * s);
        const axisStart = op.axisStartMm * s;
        const len = Math.max(1.5, op.lengthMm * s);
        const a0 = op.startAngleDeg ?? 45;
        const axis = op.axis ?? 'Z';
        const ctr = op.centerMm
          ? [op.centerMm[0] * s, op.centerMm[1] * s, op.centerMm[2] * s]
          : [0, 0, 0];
        const dir: [number, number, number] =
          axis === 'X' ? [1, 0, 0] : axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
        const webW = Math.max(bossR * 1.35, (op.webWidthMm ?? op.bossDiameterMm * 0.85) * s);
        let addedAny = false;

        for (let i = 0; i < count; i++) {
          const deg = a0 + (i / count) * 360;
          const rad = (deg * Math.PI) / 180;
          const u = Math.cos(rad) * bcdR;
          const v = Math.sin(rad) * bcdR;
          const orig: [number, number, number] =
            axis === 'X'
              ? [axisStart, ctr[1] + u, ctr[2] + v]
              : axis === 'Y'
                ? [ctr[0] + u, axisStart, ctr[2] + v]
                : [ctr[0] + u, ctr[1] + v, axisStart];
          const bossCyl = replicad.makeCylinder(bossR, len, orig, dir);

          // Build a radial connecting web reaching inward so outer lugs always fuse into the barrel
          let lugShape: replicad.Shape3D = bossCyl;
          const innerReach = Math.max(4, bcdR * 0.45);
          const webSpan = Math.max(2, bcdR - innerReach);
          const webMid = innerReach + webSpan / 2;
          try {
            const web2d = replicad
              .drawRectangle(webSpan, webW)
              .translate(webMid, 0)
              .rotate(deg, [0, 0]);
            let web3d: replicad.Shape3D;
            if (axis === 'X') {
              web3d = web2d
                .translate(ctr[1], ctr[2])
                .sketchOnPlane('YZ', axisStart)
                .extrude(len) as replicad.Shape3D;
            } else if (axis === 'Y') {
              web3d = web2d
                .translate(ctr[0], ctr[2])
                .sketchOnPlane('XZ', -axisStart)
                .extrude(-len) as replicad.Shape3D;
            } else {
              web3d = web2d
                .translate(ctr[0], ctr[1])
                .sketchOnPlane('XY', axisStart)
                .extrude(len) as replicad.Shape3D;
            }
            const fusedLug = bossCyl.fuse(web3d);
            disposeShape(web3d);
            if (fusedLug && replicad.measureVolume(fusedLug) > 0) {
              disposeShape(bossCyl);
              lugShape = fusedLug;
            } else {
              disposeShape(fusedLug);
            }
          } catch {
            // keep standalone boss cylinder if web fails
          }

          if (applyCheckedAdd(lugShape, `${opDesc} lug #${i + 1}`)) {
            addedAny = true;
          }
          disposeShape(lugShape);
        }

        // Drill coaxial bolt holes through every boss cleanly after fusing
        if (op.holeDiameterMm && op.holeDiameterMm >= 0.8) {
          const holeR = Math.max(0.4, (op.holeDiameterMm / 2) * s);
          for (let i = 0; i < count; i++) {
            const rad = ((a0 + (i / count) * 360) * Math.PI) / 180;
            const u = Math.cos(rad) * bcdR;
            const v = Math.sin(rad) * bcdR;
            const holeOrig: [number, number, number] =
              axis === 'X'
                ? [axisStart - 2, ctr[1] + u, ctr[2] + v]
                : axis === 'Y'
                  ? [ctr[0] + u, axisStart - 2, ctr[2] + v]
                  : [ctr[0] + u, ctr[1] + v, axisStart - 2];
            const hole = replicad.makeCylinder(holeR, len + 4, holeOrig, dir);
            applyCheckedCut(hole, `${opDesc} hole #${i + 1}`);
            disposeShape(hole);
          }
        }
        opSuccess = addedAny;
      } else if (op.op === 'rect_hole_pattern') {
        const countU = Math.max(1, Math.min(12, Math.round(op.countU)));
        const countV = Math.max(1, Math.min(12, Math.round(op.countV)));
        const pitchU = op.pitchUMm * s;
        const pitchV = op.pitchVMm * s;
        const holeR = Math.max(0.25, (op.holeDiameterMm / 2) * s);
        const axisStart = op.axisStartMm * s;
        const depth = Math.max(1.0, op.depthMm * s);
        const cu = op.centerUVMm[0] * s;
        const cv = op.centerUVMm[1] * s;
        const dir: [number, number, number] =
          op.axis === 'X' ? [1, 0, 0] : op.axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
        const total = countU * countV;
        let missed = 0;
        let cutCount = 0;
        for (let iu = 0; iu < countU; iu++) {
          const u = cu + (iu - (countU - 1) / 2) * pitchU;
          for (let iv = 0; iv < countV; iv++) {
            const v = cv + (iv - (countV - 1) / 2) * pitchV;
            const orig: [number, number, number] =
              op.axis === 'Z'
                ? [u, v, axisStart]
                : op.axis === 'Y'
                  ? [u, axisStart, v]
                  : [axisStart, u, v];
            const holeInstances = createMirroredInstances(
              () => replicad.makeCylinder(holeR, depth, orig, dir),
              op.mirror,
            );
            for (const entry of holeInstances) {
              const hole = entry.shape;
              const prevVol = replicad.measureVolume(solid);
              const nextSolid = solid.cut(hole);
              disposeShape(hole);
              const nextVol = nextSolid ? replicad.measureVolume(nextSolid) : 0;
              if (nextSolid && nextVol > 0.05 && prevVol - nextVol >= 0.5) {
                disposeShape(solid);
                solid = nextSolid;
                cutCount++;
              } else {
                disposeShape(nextSolid);
                missed++;
              }
            }
          }
        }
        opSuccess = cutCount > 0;
        if (missed > 0) {
          operationStats.noopCuts++;
          warnings.push(
            `NOOP_CUT: ${missed}/${total} holes in ${opDesc} (axis=${op.axis}) missed the solid (bounds ${formatBounds(solid)}).`,
          );
        }
      } else if (op.op === 'box_cut' || op.op === 'box_add') {
        const w = Math.max(0.5, op.widthMm * s);
        const d = Math.max(0.5, op.depthMm * s);
        const h = Math.max(0.5, op.heightMm * s);
        const [cx, cy, cz] = [
          op.centerMm[0] * s,
          op.centerMm[1] * s,
          op.centerMm[2] * s,
        ];
        const makeBox = (pad: number) =>
          replicad
            .drawRectangle(w + pad * 2, d + pad * 2)
            .rotate(op.rotationZDeg ?? 0, [0, 0])
            .translate(cx, cy)
            .sketchOnPlane('XY', cz - (h + pad * 2) / 2)
            .extrude(h + pad * 2) as replicad.Shape3D;
        opSuccess = applyMirroredBoolean(
          op.op === 'box_cut',
          () => makeBox(0),
          op.mirror,
          opDesc,
          () => makeBox(0.08),
        );
      } else if (op.op === 'extrude_add' || op.op === 'extrude_cut') {
        const poly = op.polygon.map(([u, v]): [number, number] => [u * s, v * s]);
        const thick = Math.max(0.5, op.thicknessMm * s);
        const offset = op.offsetMm * s;
        opSuccess = applyMirroredBoolean(
          op.op === 'extrude_cut',
          () => extrudeContourOnPlane(poly, op.plane, offset, thick, op.start, op.segments),
          op.mirror,
          opDesc,
          () =>
            extrudeContourOnPlane(
              poly,
              op.plane,
              offset - 0.08,
              thick + 0.16,
              op.start,
              op.segments,
            ),
        );
      } else if (op.op === 'revolve_add' || op.op === 'revolve_cut') {
        const axis = op.axis ?? 'Z';
        const origin = op.originMm ?? [0, 0, 0];
        opSuccess = applyMirroredBoolean(
          op.op === 'revolve_cut',
          () => buildRevolveSolidOnAxis(op.start, op.segments, axis, origin),
          op.mirror,
          opDesc,
        );
      } else if (op.op === 'loft_add' || op.op === 'loft_cut') {
        const loftSolid = buildLoftSolidOcct(op.stations, s, Boolean(op.ruled));
        opSuccess =
          op.op === 'loft_cut'
            ? applyCheckedCut(loftSolid, opDesc)
            : applyCheckedAdd(loftSolid, opDesc);
        disposeShape(loftSolid);
      } else if (op.op === 'polar_blade_array') {
        const count = Math.max(2, Math.min(24, Math.round(op.count)));
        const rIn = Math.max(0.5, op.innerRadiusMm * s);
        const rOut = Math.max(rIn + 1.5, op.outerRadiusMm * s);
        const z0 = op.zStartMm * s;
        const z1 = Math.max(z0 + 1.0, op.zEndMm * s);
        const thick = Math.max(0.6, op.thicknessMm * s);
        const twist = op.twistDeg ?? 0;
        const a0 = op.startAngleDeg ?? 0;
        const span = rOut - rIn;
        const rMid = (rIn + rOut) / 2;
        let appliedBlades = 0;
        for (let i = 0; i < count; i++) {
          const baseAng = a0 + (i / count) * 360;
          let blade: replicad.Shape3D;
          if (Math.abs(twist) > 0.5) {
            const sk0 = replicad
              .drawRectangle(span, thick)
              .translate(rMid, 0)
              .rotate(baseAng, [0, 0])
              .sketchOnPlane('XY', z0) as replicad.Sketch;
            const sk1 = replicad
              .drawRectangle(span, thick)
              .translate(rMid, 0)
              .rotate(baseAng + twist, [0, 0])
              .sketchOnPlane('XY', z1) as replicad.Sketch;
            blade = sk0.loftWith([sk1], { ruled: true }) as replicad.Shape3D;
          } else {
            blade = replicad
              .drawRectangle(span, thick)
              .translate(rMid, 0)
              .rotate(baseAng, [0, 0])
              .sketchOnPlane('XY', z0)
              .extrude(z1 - z0) as replicad.Shape3D;
          }
          const nextSolid = op.mode === 'cut' ? solid.cut(blade) : solid.fuse(blade);
          disposeShape(blade);
          if (nextSolid && replicad.measureVolume(nextSolid) > 0) {
            disposeShape(solid);
            solid = nextSolid;
            appliedBlades++;
          } else {
            disposeShape(nextSolid);
            warnings.push(`Skipped blade #${i + 1} in ${opDesc}: empty boolean result.`);
          }
        }
        opSuccess = appliedBlades > 0;
      } else if (op.op === 'fillet') {
        const r = Math.max(0.15, Math.min(8.0, op.radiusMm * s));
        const res = applySafeFilletOrChamfer(solid, 'fillet', r, op.edgeFilter ?? 'OUTER', op.label);
        if (res.applied && res.shape !== solid) {
          disposeShape(solid);
          solid = res.shape;
          opSuccess = true;
        } else if (res.warning) {
          warnings.push(res.warning);
        }
      } else if (op.op === 'chamfer') {
        const d = Math.max(0.15, Math.min(8.0, op.distanceMm * s));
        const res = applySafeFilletOrChamfer(
          solid,
          'chamfer',
          d,
          op.edgeFilter ?? 'BOTTOM_PERIMETER',
          op.label,
        );
        if (res.applied && res.shape !== solid) {
          disposeShape(solid);
          solid = res.shape;
          opSuccess = true;
        } else if (res.warning) {
          warnings.push(res.warning);
        }
      } else if (op.op === 'shell') {
        const t = Math.max(0.5, Math.min(12.0, op.thicknessMm * s));
        const bbCur = solid.boundingBox;
        const [[, , zLo], [, , zHi]] = bbCur.bounds;
        const candidate = solid.shell(-t, (finder) => {
          if (op.openFace === 'TOP') return finder.inPlane('XY', zHi);
          if (op.openFace === 'BOTTOM') return finder.inPlane('XY', zLo);
          return finder.inPlane('XY', zHi).either([(f) => f.inPlane('XY', zLo)]);
        }) as replicad.Shape3D;
        if (candidate && replicad.measureVolume(candidate) > 0) {
          disposeShape(solid);
          solid = candidate;
          opSuccess = true;
        } else {
          disposeShape(candidate);
          warnings.push(`Skipped ${opDesc}: wall thickness ${t.toFixed(2)} mm self-intersects.`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'kernel exception';
      warnings.push(`Operation ${opDesc} failed and was skipped: ${msg.slice(0, 90)}`);
    }
    if (opSuccess) operationStats.applied++;
    else operationStats.skipped++;
    const nextOpVol = replicad.measureVolume(solid);
    featureLedger.push({
      stepIndex,
      label: stepLabel,
      op: ledgerOp,
      applied: opSuccess,
      status: opSuccess ? 'APPLIED' : 'SKIPPED',
      volumeDeltaMm3: Number((nextOpVol - prevOpVol).toFixed(1)),
    });
  }

  // If intermediate additive sub-features (e.g., mounting feet created before their gusset webs)
  // were successfully bridged into a single unified manifold solid by subsequent operations,
  // clear the transient DISCONNECTED_SOLID warnings so valid multi-step castings aren't penalized.
  if (getSolidCount(solid) === 1 && operationStats.disconnectedAdds > 0) {
    operationStats.disconnectedAdds = 0;
    for (let i = warnings.length - 1; i >= 0; i--) {
      if (warnings[i].startsWith('DISCONNECTED_SOLID:')) {
        warnings.splice(i, 1);
      }
    }
  }

  // Extract a clean pierced bounding fluid enclosure (single MANIFOLD_SOLID_BREP)
  const bb = solid.boundingBox;
  const [[xMin, yMin, zMin], [xMax, yMax, zMax]] = bb.bounds;
  const padXY = Math.max(4, Math.max(xMax - xMin, yMax - yMin) * 0.14);
  const zSpan = Math.max(4, zMax - zMin);
  // Inset slightly on Z so solid end faces pierce the fluid domain cleanly (single MANIFOLD_SOLID_BREP)
  const zInset = Math.min(0.6, zSpan * 0.05);
  const envBox = replicad
    .drawRectangle(xMax - xMin + padXY * 2, yMax - yMin + padXY * 2)
    .translate((xMin + xMax) / 2, (yMin + yMax) / 2)
    .sketchOnPlane('XY', zMin + zInset)
    .extrude(Math.max(2, zSpan - zInset * 2)) as replicad.Shape3D;
  const fluidCavity = envBox.cut(solid);
  disposeShape(envBox);

  return { solid, fluidCavity, warnings, operationStats, featureLedger };
}

/**
 * Geometrically classifies each OpenCASCADE B-Rep face by its analytical surface type,
 * Z-extent, and radial bounds so AP242 STEP Named Selections match real physical faces
 * (not arbitrary round-robin indices).
 */
function classifyOcctFacesGeometrically(
  shape: replicad.Shape3D,
  mode: 'SOLID' | 'FLUID',
  declaredSelections?: { name: string; role: string }[],
): string[] {
  const faces = shape.faces ?? [];
  if (faces.length === 0) return [];
  const [[xMin, yMin, zMin], [xMax, yMax, zMax]] = shape.boundingBox.bounds;
  const cx = (xMin + xMax) / 2;
  const cy = (yMin + yMax) / 2;
  const outerR = Math.max(1, Math.max(xMax - xMin, yMax - yMin) / 2);
  const zTol = Math.max(0.25, (zMax - zMin) * 0.015);

  const pickDeclared = (
    namePattern: RegExp,
    fallbackRoles: string[],
    defaultTag: string,
  ): string => {
    if (mode !== 'SOLID' || !declaredSelections || declaredSelections.length === 0) {
      return defaultTag;
    }
    const byName = declaredSelections.find((ns) => namePattern.test(ns.name));
    if (byName) return byName.name;
    const byRole = declaredSelections.find((ns) => fallbackRoles.includes(ns.role));
    return byRole ? byRole.name : defaultTag;
  };

  const bottomTag = pickDeclared(/datum_a|base|bottom|support/i, ['SUPPORT'], 'datum_a_bottom_face');
  const topTag = pickDeclared(/top|outlet|cap/i, [], 'datum_top_end_face');
  const boreTag = pickDeclared(/bore|pilot|journal|datum_b|shaft/i, ['DATUM'], 'inner_cylindrical_wall');
  const boltTag = pickDeclared(/bolt|hole|fastener|load/i, ['LOAD'], 'bore_or_bolt_hole_wall');

  return faces.map((face) => {
    const gt = String(face.geomType || '').toUpperCase();
    const [[fx0, fy0, fz0], [fx1, fy1, fz1]] = face.boundingBox.bounds;
    const fzSpan = fz1 - fz0;
    const fRadMax = Math.max(
      Math.hypot(fx0 - cx, fy0 - cy),
      Math.hypot(fx1 - cx, fy0 - cy),
      Math.hypot(fx0 - cx, fy1 - cy),
      Math.hypot(fx1 - cx, fy1 - cy),
    );
    const fRadSpan = Math.max(fx1 - fx0, fy1 - fy0) / 2;

    if (gt.includes('PLANE') && fzSpan <= zTol) {
      if (Math.abs(fz0 - zMin) <= zTol) {
        return mode === 'FLUID' ? 'fluid_inlet' : bottomTag;
      }
      if (Math.abs(fz1 - zMax) <= zTol) {
        return mode === 'FLUID' ? 'fluid_outlet' : topTag;
      }
      return mode === 'FLUID' ? 'wetted_step_wall' : 'shoulder_step_face';
    }
    if (gt.includes('CYL')) {
      if (fRadMax >= outerR * 0.92 && fRadSpan >= outerR * 0.85) {
        return mode === 'FLUID' ? 'outer_housing_wall' : 'outer_envelope_wall';
      }
      if (fRadSpan < outerR * 0.32) {
        return mode === 'FLUID' ? 'wetted_port_wall' : boltTag;
      }
      return mode === 'FLUID' ? 'wetted_annulus_wall' : boreTag;
    }
    if (gt.includes('CONE')) {
      return mode === 'FLUID' ? 'wetted_conical_wall' : 'chamfer_or_taper_face';
    }
    if (gt.includes('TOR')) {
      return mode === 'FLUID' ? 'wetted_fillet_wall' : 'fillet_blend_face';
    }
    if (gt.includes('SPLINE') || gt.includes('BSPLINE')) {
      return mode === 'FLUID' ? 'wetted_blade_wall' : 'sculpted_freeform_face';
    }
    return mode === 'FLUID' ? 'wetted_wall_adiabatic' : 'planar_side_face';
  });
}

function mapOcctGeomType(raw: string): BrepFaceGeomType {
  const g = raw.toUpperCase();
  if (g.includes('PLANE')) return 'PLANAR';
  if (g.includes('CYL')) return 'CYLINDRICAL';
  if (g.includes('CONE')) return 'CONICAL';
  if (g.includes('TOR')) return 'TOROIDAL';
  if (g.includes('SPHERE')) return 'SPHERICAL';
  if (g.includes('SPLINE') || g.includes('BSPLINE') || g.includes('BEZIER')) return 'BSPLINE';
  return 'OTHER';
}

/**
 * Extracts a structured OpenCASCADE B-Rep face catalog with exact analytical surface
 * classification, cylinder bore/boss diameters, outward normals, CNC tool reachability,
 * and multi-body ownership for Spatial B-Rep Copilot & External Solver BC tagging.
 */
function extractOcctFaceCatalog(
  solid: replicad.Shape3D,
  solidBoundsMm: [number, number, number, number, number, number],
  solidFaceTags: string[],
  bodyShapes?: Array<{ name: string; shape: replicad.Shape3D }>,
): OcctBrepFaceInfo[] {
  const faces = solid.faces ?? [];
  if (faces.length === 0) return [];

  // Pre-compute body bounding boxes once for fast O(B) multi-body face ownership lookup
  const bodyBoxes = (bodyShapes ?? []).map((b) => {
    try {
      const [[x0, y0, z0], [x1, y1, z1]] = b.shape.boundingBox.bounds;
      return { name: b.name, x0, y0, z0, x1, y1, z1 };
    } catch {
      return { name: b.name, x0: 0, y0: 0, z0: 0, x1: 0, y1: 0, z1: 0 };
    }
  });

  const catalog: OcctBrepFaceInfo[] = [];
  const maxFaces = Math.min(faces.length, 240);

  for (let i = 0; i < maxFaces; i++) {
    const face = faces[i] as replicad.Face & {
      pointOnSurface?: (u?: number, v?: number) => { x: number; y: number; z: number } | [number, number, number];
    };
    try {
      const geomType = mapOcctGeomType(String(face.geomType || ''));
      const [[fx0, fy0, fz0], [fx1, fy1, fz1]] = face.boundingBox.bounds;
      const boundsMm: [number, number, number, number, number, number] = [
        Number(fx0.toFixed(2)),
        Number(fy0.toFixed(2)),
        Number(fz0.toFixed(2)),
        Number(fx1.toFixed(2)),
        Number(fy1.toFixed(2)),
        Number(fz1.toFixed(2)),
      ];
      const rawArea = replicad.measureArea(face as unknown as replicad.Shape3D);
      const areaMm2 = Number((Number.isFinite(rawArea) ? rawArea : 0).toFixed(2));
      if (areaMm2 < 0.05) continue;

      let cx = (fx0 + fx1) / 2;
      let cy = (fy0 + fy1) / 2;
      let cz = (fz0 + fz1) / 2;
      try {
        const fc = face.center;
        if (fc && typeof fc.x === 'number' && Number.isFinite(fc.x)) {
          cx = fc.x;
          cy = fc.y;
          cz = fc.z;
        }
      } catch {
        // use bounding box center
      }

      let nx = 0;
      let ny = 0;
      let nz = 1;
      try {
        const nVec = face.normalAt();
        if (nVec && typeof nVec.x === 'number') {
          const len = Math.hypot(nVec.x, nVec.y, nVec.z) || 1;
          nx = nVec.x / len;
          ny = nVec.y / len;
          nz = nVec.z / len;
        }
      } catch {
        // fallback normal
      }

      let diameterMm: number | undefined;
      let depthMm: number | undefined;
      let isInternalBore: boolean | undefined;

      if (geomType === 'CYLINDRICAL') {
        const dx = fx1 - fx0;
        const dy = fy1 - fy0;
        const dz = fz1 - fz0;
        // Infer cylinder axis from normal orthogonality or symmetric bounding box extents
        const absNx = Math.abs(nx);
        const absNy = Math.abs(ny);
        const absNz = Math.abs(nz);
        let axis: [number, number, number] = [0, 0, 1];
        if (absNz < 0.25 && Math.abs(dx - dy) <= Math.max(dx, dy) * 0.35) {
          axis = [0, 0, 1];
          diameterMm = Number((((dx + dy) / 2)).toFixed(2));
          depthMm = Number(dz.toFixed(2));
        } else if (absNx < 0.25 && Math.abs(dy - dz) <= Math.max(dy, dz) * 0.35) {
          axis = [1, 0, 0];
          diameterMm = Number((((dy + dz) / 2)).toFixed(2));
          depthMm = Number(dx.toFixed(2));
        } else if (absNy < 0.25 && Math.abs(dx - dz) <= Math.max(dx, dz) * 0.35) {
          axis = [0, 1, 0];
          diameterMm = Number((((dx + dz) / 2)).toFixed(2));
          depthMm = Number(dy.toFixed(2));
        } else {
          // General fallback: largest 2 equal spans define diameter
          const sorted = [dx, dy, dz].sort((a, b) => a - b);
          diameterMm = Number(((sorted[0] + sorted[1]) / 2).toFixed(2));
          depthMm = Number(sorted[2].toFixed(2));
        }
        // Determine concave bore vs convex boss from surface point relative to cylinder center
        try {
          if (typeof face.pointOnSurface === 'function') {
            const pSurf = face.pointOnSurface(0.5, 0.5);
            const sx = Array.isArray(pSurf) ? pSurf[0] : pSurf.x;
            const sy = Array.isArray(pSurf) ? pSurf[1] : pSurf.y;
            const sz = Array.isArray(pSurf) ? pSurf[2] : pSurf.z;
            const radDot = (sx - cx) * nx + (sy - cy) * ny + (sz - cz) * nz;
            isInternalBore = radDot < 0;
          }
        } catch {
          isInternalBore = (diameterMm ?? 20) < Math.max(solidBoundsMm[3] - solidBoundsMm[0], solidBoundsMm[4] - solidBoundsMm[1]) * 0.55;
        }
        // Store axis unit vector in normal for CYLINDRICAL faces so direct-modeling ops align coaxially!
        nx = axis[0];
        ny = axis[1];
        nz = axis[2];
      }

      const centerMm: [number, number, number] = [
        Number(cx.toFixed(2)),
        Number(cy.toFixed(2)),
        Number(cz.toFixed(2)),
      ];
      const normal: [number, number, number] = [
        Number(nx.toFixed(4)),
        Number(ny.toFixed(4)),
        Number(nz.toFixed(4)),
      ];

      let bodyName: string | undefined;
      if (bodyBoxes.length > 1) {
        let bestBodyDist = Number.POSITIVE_INFINITY;
        for (const bb of bodyBoxes) {
          const dxB = cx < bb.x0 ? bb.x0 - cx : cx > bb.x1 ? cx - bb.x1 : 0;
          const dyB = cy < bb.y0 ? bb.y0 - cy : cy > bb.y1 ? cy - bb.y1 : 0;
          const dzB = cz < bb.z0 ? bb.z0 - cz : cz > bb.z1 ? cz - bb.z1 : 0;
          const d = Math.hypot(dxB, dyB, dzB);
          if (d < bestBodyDist) {
            bestBodyDist = d;
            bodyName = bb.name;
          }
        }
      }

      const cncAccess = classifyFaceCncAccess(
        { geomType, normal, boundsMm, diameterMm, isInternalBore, depthMm },
        solidBoundsMm,
      );

      catalog.push({
        id: i + 1,
        geomType,
        areaMm2,
        centerMm,
        normal,
        boundsMm,
        ...(typeof diameterMm === 'number' ? { diameterMm } : {}),
        ...(typeof isInternalBore === 'boolean' ? { isInternalBore } : {}),
        ...(typeof depthMm === 'number' ? { depthMm } : {}),
        ...(bodyName ? { bodyName } : {}),
        cncAccess,
        defaultNamedSelection: solidFaceTags[i] ?? `face_${i + 1}`,
      });
    } catch {
      // skip degenerate face
    }
  }

  return catalog;
}

/**
 * Stamps real ISO 10303-21 AP242 semantic names onto PRODUCT, MANIFOLD_SOLID_BREP,
 * and ADVANCED_FACE entities using exact geometric face tags (1-to-1 per face).
 */
function injectStepNamedSelections(
  stepText: string,
  partTag: string,
  perFaceTags: string[],
): string {
  const safePart = partTag.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'HELIXCAD_PART';
  let out = stepText.replace(
    /MANIFOLD_SOLID_BREP\(\s*'[^']*'/g,
    `MANIFOLD_SOLID_BREP('${safePart}'`,
  );
  out = out.replace(
    /PRODUCT\(\s*'[^']*'\s*,\s*'[^']*'/g,
    `PRODUCT('${safePart}','${safePart}'`,
  );
  if (perFaceTags.length > 0) {
    let idx = 0;
    out = out.replace(/ADVANCED_FACE\(\s*''\s*,/g, () => {
      const rawTag = perFaceTags[idx] ?? perFaceTags[perFaceTags.length - 1] ?? 'brep_face';
      const tag = rawTag.replace(/[^A-Za-z0-9_-]/g, '_');
      idx++;
      return `ADVANCED_FACE('${tag}',`;
    });
  }
  return out;
}

/**
 * Builds an analytical OpenCASCADE B-Rep revolved solid from 2D (radius, z) profile points
 * revolved 360 deg around the Z axis (Datum B).
 */
function revolveProfileZ(pts: [number, number][]): replicad.Shape3D {
  const [p0, ...rest] = pts;
  let pen = replicad.draw(p0);
  for (const pt of rest) {
    pen = pen.lineTo(pt);
  }
  return pen.close().sketchOnPlane('XZ').revolve([0, 0, 1]) as replicad.Shape3D;
}

/**
 * Builds an analytical OpenCASCADE B-Rep helical twisted vane by lofting
 * 3 rotated cross-section profiles from z0 to z1 (exact NURBS loft surface).
 */
function buildOcctHelicalVane(
  rIn: number,
  rOut: number,
  z0: number,
  z1: number,
  thickness: number,
  exitAngleDeg: number,
  baseAngleDeg: number,
): replicad.Shape3D {
  const span = Math.max(2, rOut - rIn + 1.4);
  const rMid = (rIn + rOut) / 2;
  const twistDeg = Math.max(4, Math.min(54, exitAngleDeg * 0.65));
  const stations = [0, 1.0];

  const sketches = stations.map((u) => {
    const z = z0 + (z1 - z0) * u;
    const angle = baseAngleDeg + twistDeg * u;
    const localT = Math.max(0.9, thickness);
    return replicad
      .drawRectangle(span, localT)
      .translate(rMid, 0)
      .rotate(angle, [0, 0])
      .sketchOnPlane('XY', z);
  });

  const [first, ...rest] = sketches as replicad.Sketch[];
  return first.loftWith(rest, { ruled: true }) as replicad.Shape3D;
}

/**
 * Builds the exact analytical OpenCASCADE 8.0 B-Rep model for the uploaded
 * CNC Precision Lathe Spool (`xometry_lathe_sample_v2.0 (1)`):
 * - Total length 76 mm (Left Ø10 H7 × 8 mm stub, 49 mm twin-flange concave spool, Right 19 mm stepped shaft)
 * - Exact analytical R19 concave spool webs + R3 barrel fillets + R1 journal fillets + 1×45° chamfers + R0.3 rim breaks
 * - Detail C: DIN 509 Form E 0.4×0.2 mm relief undercut (2 mm wide, 15° runout) at Ø10/Ø8 step
 * - Section A-A: Left M4×12 mm bore (0.5×45° chamfer) + Right Ø4×12 mm bore (0.5×45° chamfer)
 * - Right View (2 Places): 4 × Ø3+0.1 mm axial through-holes on Ø30 BCD through both Ø40 flanges
 */
function buildPrecisionLatheSpoolOcct(
  spec: ExtractedBlueprintSpec,
  f: Record<string, number>,
): { solid: replicad.Shape3D; fluidCavity: replicad.Shape3D } {
  const L = f.axial_length; // 76.0 mm nominal
  const scaleL = L / 76.0;
  const z0 = -L / 2; // -38.0 mm
  const zEnd = L / 2; // +38.0 mm

  const leftStubL = 8.0 * scaleL;
  const rightShaftL = 19.0 * scaleL;
  const rightTipL = 7.0 * scaleL;

  const zFlangeL = z0 + leftStubL; // -30.0
  const zFlangeR = zEnd - rightShaftL; // +19.0
  const zStep = zEnd - rightTipL; // +31.0

  const rFlange = f.flange_od / 2; // 20.0 mm
  const rBcd = f.shroud_od / 2; // 15.0 mm (Ø30 BCD)
  const rBarrel = f.shroud_id / 2; // 7.5 mm (Ø15)
  const rJournal = f.hub_od / 2; // 5.0 mm (Ø10 H7)
  const rTip = Math.min(rJournal - 0.5, f.vane_count / 2); // 4.0 mm (Ø8)
  const rRightBore = Math.min(rTip - 0.8, f.hub_bore / 2); // 2.0 mm (Ø4)
  const rLeftTapDrill = Math.max(1.2, rRightBore * 0.825); // 1.65 mm (M4 tap drill Ø3.3)
  const boreDepth = Math.min(leftStubL + 4.0, 12.0 * scaleL);

  const rimW = Math.max(2.0, Math.min(6.0, f.vane_thickness)); // 3.0 mm
  const rWeb = Math.max(14.0, f.vane_exit_angle); // R19.0 mm
  const rFillet = 3.0; // R3.0 mm
  const rShoulder = 1.0; // R1.0 mm

  // Exact analytical tangency between R19 concave web (center radial offset rFlange + 1.5) and R3 fillet onto Ø15 barrel
  const rWebC = rFlange + 1.5; // 21.5 mm
  const dzOuter = Math.sqrt(Math.max(1.0, rWeb * rWeb - (rWebC - rFlange) ** 2)); // 18.941 mm
  const zWebCL = zFlangeL + rimW + dzOuter; // zFlangeL + 21.94 mm
  const rFilletC = rBarrel + rFillet; // 10.5 mm
  const dRad = Math.max(1.0, rWebC - rFilletC); // 11.0 mm
  const dCenters = Math.max(dRad + 0.6, rWeb - rFillet); // 16.0 mm
  const dzFillet = Math.sqrt(Math.max(0.5, dCenters * dCenters - dRad * dRad)); // 11.619 mm

  const zFilletCL = Math.min((zFlangeL + zFlangeR) / 2 - 2.0, zWebCL - dzFillet);
  const zTanL = zWebCL - rWeb * (dzFillet / dCenters);
  const rTanL = rWebC - rWeb * (dRad / dCenters);

  // Mirror exact spool web points around spool axial midpoint
  const zSpoolMid = (zFlangeL + zFlangeR) / 2;
  const mirrorZ = (z: number) => 2 * zSpoolMid - z;

  const zWebCR = mirrorZ(zWebCL);
  const zFilletCR = mirrorZ(zFilletCL);
  const zTanR = mirrorZ(zTanL);
  const rTanR = rTanL;

  // Helper to compute exact arc midpoint on circle (rC, zC, R) between two angles
  const arcMid = (
    rC: number,
    zC: number,
    rad: number,
    pA: [number, number],
    pB: [number, number],
  ): [number, number] => {
    let a0 = Math.atan2(pA[1] - zC, pA[0] - rC);
    let a1 = Math.atan2(pB[1] - zC, pB[0] - rC);
    let da = a1 - a0;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    const am = a0 + da / 2;
    return [rC + Math.cos(am) * rad, zC + Math.sin(am) * rad];
  };

  // Left concave R19 arc & R3 fillet midpoints (in XZ coordinates: [r, z])
  const pRimL: [number, number] = [rFlange, zFlangeL + rimW];
  const pTanL: [number, number] = [rTanL, zTanL];
  const pBarrelL: [number, number] = [rBarrel, zFilletCL];
  const midWebL = arcMid(rWebC, zWebCL, rWeb, pRimL, pTanL);
  const midFilletL = arcMid(rFilletC, zFilletCL, rFillet, pTanL, pBarrelL);

  // Right R3 fillet & concave R19 arc midpoints
  const pBarrelR: [number, number] = [rBarrel, zFilletCR];
  const pTanR: [number, number] = [rTanR, zTanR];
  const pRimR: [number, number] = [rFlange, zFlangeR - rimW];
  const midFilletR = arcMid(rFilletC, zFilletCR, rFillet, pBarrelR, pTanR);
  const midWebR = arcMid(rWebC, zWebCR, rWeb, pTanR, pRimR);

  // Shoulder R1 fillet midpoints
  const midShL = arcMid(
    rJournal + rShoulder,
    zFlangeL - rShoulder,
    rShoulder,
    [rJournal, zFlangeL - rShoulder],
    [rJournal + rShoulder, zFlangeL],
  );
  const midShR = arcMid(
    rJournal + rShoulder,
    zFlangeR + rShoulder,
    rShoulder,
    [rJournal + rShoulder, zFlangeR],
    [rJournal, zFlangeR + rShoulder],
  );

  // Detail C (4:1): DIN 509 Form E 0.4×0.2 undercut at zStep (width 2.0 mm, radial depth 0.2 mm -> rTip - 0.2)
  const rGroove = Math.max(rRightBore + 0.6, rTip - 0.2);
  const zGrooveEnd = Math.min(zEnd - 1.8, zStep + 2.0);
  const zGrooveFlatEnd = Math.max(zStep + 0.4, zGrooveEnd - 0.2 / Math.tan((15 * Math.PI) / 180));

  // Build single exact analytical closed XZ profile with circular arcs + DIN 509 undercut + end bores
  // Avoids r=0 degenerate edge warnings by staying at tiny axis epsilon (0.001 mm) or clean closed axis segment
  let pen = replicad
    .draw([0, z0 + boreDepth])
    .lineTo([rLeftTapDrill, z0 + boreDepth])
    .lineTo([rLeftTapDrill, z0 + 0.5])
    .lineTo([rLeftTapDrill + 0.5, z0]) // Left M4 0.5×45° chamfer
    .lineTo([rJournal - 1.0, z0])
    .lineTo([rJournal, z0 + 1.0]) // Left 1×45° end chamfer (Balloon 21)
    .lineTo([rJournal, zFlangeL - rShoulder])
    .threePointsArcTo([rJournal + rShoulder, zFlangeL], midShL) // Left R1 fillet (Balloon 23)
    .lineTo([rFlange - 0.3, zFlangeL])
    .lineTo([rFlange, zFlangeL + 0.3]) // Outer rim R0.3 break (Balloon 3)
    .lineTo(pRimL) // 3 mm flat flange rim (Balloon 20)
    .threePointsArcTo(pTanL, midWebL) // Exact analytical R19 concave web (Balloon 4)
    .threePointsArcTo(pBarrelL, midFilletL) // Exact analytical R3 fillet (Balloon 5)
    .lineTo(pBarrelR) // Ø15 central spool barrel (Balloon 6)
    .threePointsArcTo(pTanR, midFilletR) // Right R3 fillet (Balloon 18)
    .threePointsArcTo(pRimR, midWebR) // Right analytical R19 concave web (Balloon 19)
    .lineTo([rFlange, zFlangeR - 0.3])
    .lineTo([rFlange - 0.3, zFlangeR]) // Right rim R0.3 break (Balloon 16)
    .lineTo([rJournal + rShoulder, zFlangeR])
    .threePointsArcTo([rJournal, zFlangeR + rShoulder], midShR) // Right R1 fillet (Balloon 11)
    .lineTo([rJournal, zStep]) // Right Ø10 H7 bearing journal (Balloon 8)
    .lineTo([rGroove, zStep]) // DIN 509 Form E 0.4×0.2 undercut shoulder (Detail C)
    .lineTo([rGroove, zGrooveFlatEnd])
    .lineTo([rTip, zGrooveEnd]) // 15° DIN 509 exit ramp
    .lineTo([rTip, zEnd - 1.0]) // Right Ø8 stepped tip (Balloon 12)
    .lineTo([rTip - 1.0, zEnd]) // Right 1×45° end chamfer (Balloon 13)
    .lineTo([rRightBore + 0.5, zEnd])
    .lineTo([rRightBore, zEnd - 0.5]) // Right Ø4 0.5×45° chamfer (Balloon 32)
    .lineTo([rRightBore, zEnd - boreDepth])
    .lineTo([0, zEnd - boreDepth]);

  let solid = pen.close().sketchOnPlane('XZ').revolve([0, 0, 1]) as replicad.Shape3D;

  // Cut 4 × Ø3+0.1 (Ø3.05 mid-tol) axial through-holes on Ø30 BCD through BOTH flanges ("2 PLACES THIS VIEW")
  const holeCount = Math.max(2, Math.min(8, Math.round(f.bolt_count)));
  const clockingDeg = spec.reconstructionClockingOffsetDeg;
  for (let i = 0; i < holeCount; i++) {
    const deg = clockingDeg + (i / holeCount) * 360;
    const rad = (deg * Math.PI) / 180;
    const hx = Math.cos(rad) * rBcd;
    const hy = Math.sin(rad) * rBcd;
    const drillCyl = replicad.makeCylinder(
      1.525,
      zFlangeR - zFlangeL + 8,
      [hx, hy, zFlangeL - 4],
    );
    solid = solid.cut(drillCyl);
  }

  // External cooling / lubrication housing fluid domain (shaft bearing journals pierce both housing end faces -> single MANIFOLD_SOLID_BREP)
  const housingEnv = replicad.makeCylinder(
    rFlange + 5.0,
    L - 2.0,
    [0, 0, z0 + 1.0],
  );
  const fluidCavity = housingEnv.cut(solid);

  return { solid, fluidCavity };
}

/**
 * Shared OpenCASCADE 8.0 primary solid + negative fluid cavity builder used by BOTH
 * single-part B-Rep compilation AND Multi-Body Assembly compilation (preserving 100% of
 * swirl vanes, injector struts, cooling ribs, and keyway slots).
 */
function buildPrimarySolidAndFluidOcct(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope,
  historyConfig?: FeatureHistoryConfig | null,
): {
  solid: replicad.Shape3D;
  fluidCavity: replicad.Shape3D;
  warnings: string[];
  operationStats?: OcctBrepAudit['operationStats'];
  bodies?: OcctBrepAudit['bodies'];
  bodyShapes?: Array<{ name: string; shape: replicad.Shape3D }>;
  pairwiseInterferenceMm3?: number;
  engineMode?: OcctBrepAudit['engineMode'];
  featureLedger?: OcctBrepAudit['featureLedger'];
} {
  const f = getFeatureMap(spec, envelope);
  if (spec.partFamily === 'custom_program' && spec.replicadScript) {
    const envScale = envelope === 'MMC' ? 1.003 : envelope === 'LMC' ? 0.997 : 1.0;
    const mergedParams = spec.replicadParams ? { ...f, ...spec.replicadParams } : f;
    const sb = executeReplicadSandbox(spec.replicadScript, mergedParams, envScale, historyConfig);
    let exactFluidCavity = sb.fluidCavity;
    if (spec.fluidReplicadScript) {
      try {
        const fluidSb = executeReplicadSandbox(spec.fluidReplicadScript, mergedParams, envScale);
        exactFluidCavity = fluidSb.solid;
        try {
          if (fluidSb.fluidCavity && fluidSb.fluidCavity !== fluidSb.solid) {
            (fluidSb.fluidCavity as { delete?: () => void }).delete?.();
          }
        } catch {
          // ignore cleanup
        }
      } catch {
        // Fallback to sb.fluidCavity if custom fluid script fails
      }
    }
    return {
      solid: sb.solid,
      fluidCavity: exactFluidCavity,
      warnings: sb.warnings,
      bodies: sb.bodies,
      bodyShapes: sb.bodyShapes,
      pairwiseInterferenceMm3: sb.pairwiseInterferenceMm3,
      engineMode: 'OCCT_REPLICAD_CODE',
      featureLedger: sb.featureLedger,
    };
  }
  if (spec.partFamily === 'custom_program' && spec.cadProgram) {
    const envScale = envelope === 'MMC' ? 1.003 : envelope === 'LMC' ? 0.997 : 1.0;
    return {
      ...buildCustomProgramOcct(spec.cadProgram, envScale, historyConfig),
      engineMode: 'OCCT_IR',
    };
  }
  if (spec.partFamily === 'precision_lathe_spool') {
    const builtLathe = buildPrecisionLatheSpoolOcct(spec, f);
    return { ...builtLathe, warnings: [], engineMode: 'OCCT_PARAMETRIC' };
  }
  const rFlange = f.flange_od / 2;
  const rShroudO = f.shroud_od / 2;
  const rShroudI = f.shroud_id / 2;
  const rHubO = f.hub_od / 2;
  const rHubI = f.hub_bore / 2;
  const L = f.axial_length;
  const flangeT = Math.max(5.0, L * 0.22);
  const boltPcdR = (rFlange + rShroudO) / 2;
  const vaneCount = Math.max(4, Math.min(18, Math.round(f.vane_count)));
  const boltCount = Math.max(4, Math.min(12, Math.round(f.bolt_count)));
  const clockingDeg = spec.reconstructionClockingOffsetDeg;

  const zMin = -L / 2;
  const zMax = L / 2;

  let outerBody: replicad.Shape3D;
  let innerHub: replicad.Shape3D;
  const internalFeatures: replicad.Shape3D[] = [];

  if (spec.partFamily === 'coaxial_injector') {
    outerBody = revolveProfileZ([
      [rShroudI, zMin],
      [rFlange, zMin],
      [rFlange, zMin + flangeT],
      [rShroudO, zMin + flangeT],
      [rShroudO, zMax - L * 0.22],
      [Math.max(rShroudI + 1.8, rShroudO - 3.2), zMax],
      [rShroudI, zMax],
    ]);

    const zRecess = zMax - 4.5;
    innerHub = revolveProfileZ([
      [rHubI, zMin],
      [rHubO, zMin],
      [rHubO, zRecess - 6.0],
      [rHubI + (rHubO - rHubI) * 0.42, zRecess],
      [rHubI, zRecess],
    ]);

    const strutZ0 = zMin + flangeT * 0.55;
    const strutZ1 = strutZ0 + L * 0.44;
    const strutT = Math.max(1.4, f.vane_thickness);
    for (let i = 0; i < vaneCount; i++) {
      const aDeg = clockingDeg + (i / vaneCount) * 360;
      internalFeatures.push(
        buildOcctHelicalVane(
          rHubO - 0.5,
          rShroudI + 0.5,
          strutZ0,
          strutZ1,
          strutT,
          f.vane_exit_angle * 0.55,
          aDeg,
        ),
      );
    }
  } else if (spec.partFamily === 'cryogenic_flange') {
    const sealR = (rShroudO + boltPcdR) * 0.48;
    outerBody = revolveProfileZ([
      [rShroudI, zMin],
      [sealR - 2.0, zMin],
      [sealR - 2.0, zMin - 2.0],
      [sealR + 2.0, zMin - 2.0],
      [sealR + 2.0, zMin],
      [rFlange, zMin],
      [rFlange, zMin + flangeT],
      [rShroudO + 2.2, zMin + flangeT],
      [rShroudO + 2.2, zMin + flangeT * 1.45],
      [rShroudO, zMin + flangeT * 1.65],
      [rShroudO, zMax - 1.2],
      [rShroudO - 1.2, zMax],
      [rShroudI, zMax],
    ]);

    innerHub = revolveProfileZ([
      [rHubI, zMin],
      [rHubO, zMin],
      [rHubO, zMax - 1.6],
      [rHubO - 1.2, zMax],
      [rHubI, zMax],
    ]);

    const ribZ0 = zMin + flangeT * 0.45;
    const ribH = L * 0.72;
    const ribSpan = rShroudI - rHubO + 1.6;
    const ribMid = (rHubO + rShroudI) / 2;
    const ribT = Math.max(1.6, f.vane_thickness);
    for (let i = 0; i < vaneCount; i++) {
      const aDeg = clockingDeg + (i / vaneCount) * 360;
      internalFeatures.push(
        replicad
          .drawRectangle(ribSpan, ribT)
          .translate(ribMid, 0)
          .rotate(aDeg, [0, 0])
          .sketchOnPlane('XY', ribZ0)
          .extrude(ribH) as replicad.Shape3D,
      );
    }
  } else {
    outerBody = revolveProfileZ([
      [rShroudI, zMin],
      [rFlange, zMin],
      [rFlange, zMin + flangeT],
      [rShroudO, zMin + flangeT],
      [rShroudO, zMax - 1.4],
      [rShroudO - 1.2, zMax],
      [rShroudI + 0.8, zMax],
      [rShroudI, zMax - 0.8],
    ]);

    innerHub = revolveProfileZ([
      [rHubI, zMin],
      [rHubO, zMin],
      [rHubO, zMax - 3.5],
      [Math.max(rHubI + 1.2, (rHubO + rHubI) * 0.54), zMax + 2.5],
      [rHubI, zMax + 2.5],
    ]);

    const vaneZ0 = zMin + flangeT * 0.55;
    const vaneZ1 = zMax - 2.0;
    for (let i = 0; i < vaneCount; i++) {
      const aDeg = clockingDeg + (i / vaneCount) * 360;
      internalFeatures.push(
        buildOcctHelicalVane(
          rHubO,
          rShroudI,
          vaneZ0,
          vaneZ1,
          Math.max(1.2, f.vane_thickness),
          f.vane_exit_angle,
          aDeg,
        ),
      );
    }
  }

  for (let i = 0; i < boltCount; i++) {
    const deg = clockingDeg + (i / boltCount) * 360 + 180 / boltCount;
    const rad = (deg * Math.PI) / 180;
    const bx = Math.cos(rad) * boltPcdR;
    const by = Math.sin(rad) * boltPcdR;
    const hole = replicad.makeCylinder(3.3, flangeT + 6, [bx, by, zMin - 3]);
    outerBody = outerBody.cut(hole);
    hole.delete();
  }

  const keySlot = replicad
    .drawRectangle(6.0, 4.0)
    .translate(rFlange - 2.2, 0)
    .rotate(clockingDeg, [0, 0])
    .sketchOnPlane('XY', zMin - 3)
    .extrude(flangeT + 6) as replicad.Shape3D;
  outerBody = outerBody.cut(keySlot);
  keySlot.delete();

  let solid = outerBody.fuse(innerHub);
  outerBody.delete();
  innerHub.delete();
  if (internalFeatures.length > 0) {
    try {
      const featureCompound = replicad.makeCompound(internalFeatures);
      const fused = solid.fuse(featureCompound as unknown as replicad.Shape3D);
      solid.delete();
      solid = fused;
      featureCompound.delete();
    } catch {
      for (const feat of internalFeatures) {
        const fused = solid.fuse(feat);
        solid.delete();
        solid = fused;
        feat.delete();
      }
    }
  }

  const fluidEnvelope = replicad
    .makeCylinder(rShroudI - 0.05, L - 0.1, [0, 0, zMin + 0.05])
    .cut(replicad.makeCylinder(rHubI, L + 1, [0, 0, zMin - 0.5]));
  const fluidCavity = fluidEnvelope.cut(solid);
  fluidEnvelope.delete();

  return { solid, fluidCavity, warnings: [] };
}

/**
 * Builds and returns the live OpenCASCADE 8.0 primary solid for any spec (Replicad, CadProgramIR, or Benchmark)
 * for direct topological inspection (e.g. DFM & machinability analysis). Caller must delete() the returned solid.
 */
export async function buildPrimaryOcctSolidForAudit(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): Promise<replicad.Shape3D> {
  await ensureOcctReady();
  const { solid, fluidCavity } = buildPrimarySolidAndFluidOcct(spec, envelope);
  try {
    fluidCavity.delete();
  } catch {
    // ignore cleanup error
  }
  return solid;
}

/**
 * Builds a real analytical OpenCASCADE 8.0 B-Rep Solid & Boolean Negative Fluid Cavity.
 * When includeStep is false, skips expensive AP242 STEP serialization for fast interactive previews.
 */
export async function buildOcctBrepModel(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
  includeStep = true,
  historyConfig?: FeatureHistoryConfig | null,
  customNamedSelections?: Array<{ faceId: number; patchName: string }>,
): Promise<OcctBuildResult> {
  const customTagSuffix =
    customNamedSelections && customNamedSelections.length > 0
      ? `|NS:${customNamedSelections.map((c) => `${c.faceId}=${c.patchName}`).join(',')}`
      : '';
  const cacheKey = `${makeCacheKey(spec, envelope, historyConfig)}${customTagSuffix}`;
  const cached = buildCache.get(cacheKey);
  if (cached && (!includeStep || cached.solidStep !== null)) {
    return cached;
  }

  await ensureOcctReady();
  const t0 = performance.now();

  const {
    solid,
    fluidCavity,
    warnings,
    operationStats,
    bodies,
    bodyShapes,
    pairwiseInterferenceMm3,
    engineMode,
    featureLedger,
  } = buildPrimarySolidAndFluidOcct(spec, envelope, historyConfig);


  // 5. Genuine OpenCASCADE Topology Validity (`BRepCheck_Analyzer`) & Analytical `BRepGProp`
  const oc = replicad.getOC();
  const analyzer = new oc.BRepCheck_Analyzer(solid.wrapped, true, false);
  const isValid = Boolean(analyzer.IsValid());
  analyzer.delete();

  const solidCount = solid.solids?.length ?? 1;
  const shellCount = (solid as unknown as { shells?: unknown[] }).shells?.length ?? solidCount;
  const faceCount = solid.faces?.length ?? 0;
  const edgeCount = solid.edges?.length ?? 0;
  let vertexCount = Math.max(0, edgeCount - faceCount + 2);
  try {
    const vExp = new oc.TopExp_Explorer(
      solid.wrapped,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    let rawVertCount = 0;
    while (vExp.More()) {
      rawVertCount++;
      vExp.Next();
    }
    vExp.delete();
    if (rawVertCount > 0) {
      vertexCount = Math.max(vertexCount, Math.round(rawVertCount / 3));
    }
  } catch {
    // Fallback to Euler-consistent vertex estimate
  }

  const volumeCm3 = Number((replicad.measureVolume(solid) / 1000).toFixed(2));
  const surfaceAreaCm2 = Number((replicad.measureArea(solid) / 100).toFixed(2));
  const massGrams = Number(((volumeCm3 * spec.alloyDensityKgM3) / 1000).toFixed(1));
  const fluidVolumeCm3 = Number((replicad.measureVolume(fluidCavity) / 1000).toFixed(2));
  const bbox = solid.boundingBox;
  const [[bbX0, bbY0, bbZ0], [bbX1, bbY1, bbZ1]] = bbox.bounds;
  // Exact Cartesian [X, Y, Z] extents in mm (never use replicad's swapped width/depth/height)
  const boundingBoxMm: [number, number, number] = [
    Number((bbX1 - bbX0).toFixed(2)),
    Number((bbY1 - bbY0).toFixed(2)),
    Number((bbZ1 - bbZ0).toFixed(2)),
  ];

  // Real OpenCASCADE B-Rep Meshability Audit (detects micro-edges & sliver faces before ANSYS/COMSOL meshing)
  let minEdgeLengthMm = 999;
  let sliverFaceCount = 0;
  try {
    for (const edge of solid.edges ?? []) {
      const len = typeof edge.length === 'number' ? edge.length : 0;
      if (len > 1e-4 && len < minEdgeLengthMm) {
        minEdgeLengthMm = len;
      }
    }
    for (const face of solid.faces ?? []) {
      const area = replicad.measureArea(face as unknown as replicad.Shape3D);
      if (Number.isFinite(area) && area > 1e-5 && area < 0.35) {
        sliverFaceCount++;
      }
    }
  } catch {
    minEdgeLengthMm = 0.5;
  }
  if (!Number.isFinite(minEdgeLengthMm) || minEdgeLengthMm > 500) {
    minEdgeLengthMm = 0.5;
  }
  minEdgeLengthMm = Number(minEdgeLengthMm.toFixed(3));
  const meshabilityGrade: OcctBrepAudit['meshabilityGrade'] = !isValid
    ? 'NEEDS_HEALING'
    : sliverFaceCount === 0 && minEdgeLengthMm >= 0.12
      ? 'SOLVER_READY'
      : 'MINOR_SLIVERS';

  const solidFaceTags = classifyOcctFacesGeometrically(
    solid,
    'SOLID',
    spec.cadProgram?.namedSelections,
  );
  // Apply any user-tagged external CFD/FEM Named Selections onto exact 1-based OCCT face indices
  if (customNamedSelections && customNamedSelections.length > 0) {
    for (const tag of customNamedSelections) {
      const idx = Math.round(tag.faceId) - 1;
      if (idx >= 0 && idx < solidFaceTags.length && tag.patchName.trim()) {
        solidFaceTags[idx] = tag.patchName.trim().replace(/[^A-Za-z0-9_-]/g, '_');
      }
    }
  }
  const fluidFaceTags = classifyOcctFacesGeometrically(fluidCavity, 'FLUID');
  const namedSelections = Array.from(new Set(solidFaceTags));

  // Extract real OpenCASCADE B-Rep face catalog & live 3-axis/5-axis CNC reachability audit
  const solidBoundsMm: [number, number, number, number, number, number] = [
    bbX0,
    bbY0,
    bbZ0,
    bbX1,
    bbY1,
    bbZ1,
  ];
  const rawFaceCatalog = extractOcctFaceCatalog(solid, solidBoundsMm, solidFaceTags, bodyShapes);
  const faceCatalog = attachSemanticDnaToCatalog(rawFaceCatalog, boundingBoxMm);
  const cncReachability = analyzeCncReachabilityFromFaces(
    faceCatalog,
    volumeCm3,
    boundingBoxMm,
    massGrams,
  );

  // 6. Tessellate Exact B-Rep Solid & Analytical Edges for Three.js Viewport & Stage 3 HLR
  const rawSolidMesh = solid.mesh({ tolerance: 0.45, angularTolerance: 0.5 });
  const rawSolidEdges = solid.meshEdges({ tolerance: 0.45, angularTolerance: 0.5 });
  const rawFluidMesh = fluidCavity.mesh({ tolerance: 0.55, angularTolerance: 0.6 });

  const BODY_ALLOY_PALETTE = [
    '#C4D0E0', // Brushed Ti / Al alloy
    '#D4A359', // Hardened bronze / brass gear
    '#7AB4D9', // Anodized aerospace blue-steel
    '#94A3B8', // Bead-blasted stainless housing
    '#B88664', // Copper-alloy bearing / ring
    '#A5B4FC', // Hard-coat anodized carrier
  ];
  let bodyMeshes: OcctNamedBodyMesh[] | undefined;
  if (bodyShapes && bodyShapes.length > 1) {
    bodyMeshes = [];
    for (let i = 0; i < bodyShapes.length; i++) {
      const b = bodyShapes[i];
      try {
        const bm = b.shape.mesh({ tolerance: 0.45, angularTolerance: 0.5 });
        const be = b.shape.meshEdges({ tolerance: 0.45, angularTolerance: 0.5 });
        bodyMeshes.push({
          name: b.name,
          colorHex: BODY_ALLOY_PALETTE[i % BODY_ALLOY_PALETTE.length],
          mesh: {
            vertices: Array.from(bm.vertices),
            normals: Array.from(bm.normals),
            triangles: Array.from(bm.triangles),
            edgeLines: Array.from(be.lines),
          },
        });
      } catch {
        // skip degenerate sub-body mesh
      } finally {
        try {
          b.shape.delete();
        } catch {
          // ignore
        }
      }
    }
  }

  // 7. Export Genuine ISO 10303-21 AP242 B-Rep STEP Files ONLY when requested (lazy on Stage 5 / export)
  let solidStep: string | null = null;
  let fluidStep: string | null = null;
  if (includeStep) {
    const rawSolidStep = await solid.blobSTEP().text();
    const rawFluidStep = await fluidCavity.blobSTEP().text();
    solidStep = injectStepNamedSelections(
      rawSolidStep,
      `${spec.partNumber}_SOLID_${envelope}`,
      solidFaceTags,
    );
    fluidStep = injectStepNamedSelections(
      rawFluidStep,
      `${spec.partNumber}_FLUID_DOMAIN_${envelope}`,
      fluidFaceTags,
    );
  }

  const buildTimeMs = Math.round(performance.now() - t0);

  solid.delete();
  fluidCavity.delete();

  const solidMeshOut = {
    vertices: Array.from(rawSolidMesh.vertices),
    normals: Array.from(rawSolidMesh.normals),
    triangles: Array.from(rawSolidMesh.triangles),
    edgeLines: Array.from(rawSolidEdges.lines),
  };
  const mesherReadiness = computeExternalMesherReadiness({
    isValid,
    boundingBoxMm,
    volumeCm3,
    surfaceAreaCm2,
    faceCatalog,
    solidMesh: solidMeshOut,
  });

  const result: OcctBuildResult = {
    cacheKey,
    audit: {
      kernel: 'OpenCASCADE Technology 8.0 (WASM B-Rep)',
      schema: 'ISO 10303-21 AP242',
      isValid,
      solidCount,
      shellCount,
      faceCount,
      edgeCount,
      vertexCount,
      volumeCm3,
      surfaceAreaCm2,
      massGrams,
      fluidVolumeCm3,
      boundingBoxMm,
      buildTimeMs,
      solidStepBytes: solidStep?.length ?? 0,
      fluidStepBytes: fluidStep?.length ?? 0,
      minEdgeLengthMm,
      sliverFaceCount,
      meshabilityGrade,
      namedSelections,
      warnings,
      ...(operationStats ? { operationStats } : {}),
      ...(bodies ? { bodies } : {}),
      ...(typeof pairwiseInterferenceMm3 === 'number' ? { pairwiseInterferenceMm3 } : {}),
      ...(engineMode ? { engineMode } : {}),
      ...(featureLedger && featureLedger.length > 0 ? { featureLedger } : {}),
      ...(faceCatalog.length > 0 ? { faceCatalog } : {}),
      cncReachability,
      mesherReadiness,
    },
    solidMesh: solidMeshOut,
    fluidMesh: {
      vertices: Array.from(rawFluidMesh.vertices),
      normals: Array.from(rawFluidMesh.normals),
      triangles: Array.from(rawFluidMesh.triangles),
      edgeLines: [],
    },
    ...(bodyMeshes && bodyMeshes.length > 1 ? { bodyMeshes } : {}),
    solidStep,
    fluidStep,
  };

  if (buildCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = buildCache.keys().next().value;
    if (oldestKey) buildCache.delete(oldestKey);
  }
  buildCache.set(cacheKey, result);
  return result;
}

export interface OcctAssemblyBuildResult {
  audit: import('./occtTypes').OcctAssemblyAudit;
  components: import('./occtTypes').OcctAssemblyComponentMesh[];
  assemblyStep: string;
}

/**
 * Builds a real Multi-Body OpenCASCADE 8.0 Mechanical Assembly around the active part:
 *   1. Primary Component (compiled live in OpenCASCADE 8.0)
 *   2. Mating Counter-Flange / Manifold Housing aligned to Datum A with matching BCD bolt holes
 *   3. Metallic C-Seal Compression Gasket seated between Primary Datum A and Counter-Flange
 *   4. Socket-Head Cap Fastener Ring spanning the bolt circle
 * Executes real OpenCASCADE `BRepExtrema_DistShapeShape` (analytical minimum clearance) and
 * `BRepAlgoAPI_Common` (3D Boolean interference volume), and exports a multi-body ISO 10303-21 AP242 STEP.
 */
export async function buildOcctAssemblyModel(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
  matingGapMm = 0.0,
): Promise<OcctAssemblyBuildResult> {
  await ensureOcctReady();
  const t0 = performance.now();
  const f = getFeatureMap(spec, envelope);

  // 1. Build FULL-FIDELITY primary OpenCASCADE solid (preserving 100% of vanes, struts, ribs, keyways)
  const { solid: primarySolid, fluidCavity: unusedFluid } = buildPrimarySolidAndFluidOcct(
    spec,
    envelope,
  );
  try {
    unusedFluid.delete();
  } catch {
    // ignore
  }

  const bb = primarySolid.boundingBox;
  const [[xMin, yMin, zMin], [xMax, yMax, zMax]] = bb.bounds;
  const dx = Math.max(4, xMax - xMin);
  const dy = Math.max(4, yMax - yMin);
  const outerR = Math.max(10, Math.max(dx, dy) / 2);

  const customBoltOp =
    spec.partFamily === 'custom_program' && spec.cadProgram
      ? spec.cadProgram.operations.find((o) => o.op === 'bolt_circle_cut')
      : undefined;

  const isBoltedFlange =
    spec.partFamily === 'axial_swirler' ||
    spec.partFamily === 'coaxial_injector' ||
    spec.partFamily === 'cryogenic_flange' ||
    Boolean(customBoltOp);

  let matingMode: NonNullable<import('./occtTypes').OcctAssemblyAudit['matingMode']> = isBoltedFlange
    ? 'BOLTED_FLANGE'
    : spec.partFamily === 'precision_lathe_spool'
      ? 'BEARING_HOUSING'
      : 'FIXTURE_PLATE';

  let matingPart: replicad.Shape3D;
  let secondaryPart: replicad.Shape3D;
  let tertiaryCompound: replicad.Shape3D;
  let matingName = '';
  let matingMat = '316L Stainless Steel (AMS 5653)';
  let matingDensity = 8000;
  let secondaryName = '';
  let secondaryMat = 'OFHC Copper / Silver Plate';
  let secondaryDensity = 8940;
  let tertiaryName = '';
  let tertiaryMat = 'A286 Aerospace Alloy (AMS 5731)';
  let tertiaryDensity = 7920;
  let tertiaryQty = 1;
  let axialBroadPhaseGap = matingGapMm;
  let assemblyNote = '';
  let solvedMates: KinematicMateConstraint[] | undefined;
  let explodeMating: [number, number, number] = [0, 0, -30];
  let explodeSecondary: [number, number, number] = [0, 0, -15];
  let explodeTertiary: [number, number, number] = [0, 0, -50];

  const useFeatureDrivenKinematicMate =
    Boolean(spec.replicadScript?.trim()) ||
    (spec.partFamily === 'custom_program' && !customBoltOp);

  if (useFeatureDrivenKinematicMate) {
    const kin = buildFeatureDrivenKinematicAssembly(primarySolid, spec.partName, matingGapMm);
    matingMode = kin.matingMode;
    matingPart = kin.matingPart;
    secondaryPart = kin.secondaryPart;
    tertiaryCompound = kin.tertiaryCompound;
    matingName = kin.matingName;
    matingMat = kin.matingMaterial;
    matingDensity = kin.matingDensityKgM3;
    secondaryName = kin.secondaryName;
    secondaryMat = kin.secondaryMaterial;
    secondaryDensity = kin.secondaryDensityKgM3;
    tertiaryName = kin.tertiaryName;
    tertiaryMat = kin.tertiaryMaterial;
    tertiaryDensity = kin.tertiaryDensityKgM3;
    tertiaryQty = kin.fastenerCount;
    axialBroadPhaseGap = matingGapMm < 0 ? matingGapMm : matingGapMm + 2.0;
    assemblyNote = kin.assemblyNote;
    solvedMates = kin.mates;
    explodeMating = [0, 0, -32];
    explodeSecondary = [0, 0, -16];
    explodeTertiary = [0, 0, 28];
  } else if (matingMode === 'BOLTED_FLANGE') {
    let boltCount = Math.max(4, Math.min(12, Math.round(f.bolt_count || 6)));
    let boltPcdR = Math.max(outerR * 0.72, (f.flange_od + f.shroud_od) / 4);
    let holeR = 3.3;
    let boltStartAngleDeg = spec.reconstructionClockingOffsetDeg + 180 / boltCount;
    let boreR = Math.max(5, Math.min(outerR * 0.48, (f.shroud_id || f.hub_bore || 18) / 2));

    if (customBoltOp && customBoltOp.op === 'bolt_circle_cut') {
      boltCount = Math.max(3, Math.min(16, Math.round(customBoltOp.count)));
      boltPcdR = customBoltOp.bcdDiameterMm / 2;
      holeR = Math.max(1.5, customBoltOp.holeDiameterMm / 2);
      boltStartAngleDeg = customBoltOp.startAngleDeg ?? 0;
      boreR = Math.max(4, Math.min(boltPcdR - holeR - 4.0, boreR));
    }

    const counterFlangeThick = 10.0;
    const gasketThick = 1.6;
    const counterFlangeOuterR = Math.max(outerR + 2.5, boltPcdR + holeR + 5.0);
    const gasketOuterR = Math.max(boreR + 4.0, boltPcdR - holeR - 2.2);
    const gasketInnerR = Math.max(boreR + 0.6, gasketOuterR - 4.5);

    const zGasketStart = zMin - gasketThick - Math.max(0, matingGapMm * 0.5);
    const zCounterTop = matingGapMm < 0 ? zMin - matingGapMm : zMin - gasketThick - matingGapMm;
    const zCounterStart = zCounterTop - counterFlangeThick;
    axialBroadPhaseGap = zMin - zCounterTop;

    let matingFlange = replicad
      .makeCylinder(counterFlangeOuterR, counterFlangeThick, [0, 0, zCounterStart])
      .cut(replicad.makeCylinder(boreR, counterFlangeThick + 4, [0, 0, zCounterStart - 2]));

    for (let i = 0; i < boltCount; i++) {
      const rad = ((boltStartAngleDeg + (i / boltCount) * 360) * Math.PI) / 180;
      const hole = replicad.makeCylinder(holeR, counterFlangeThick + 4, [
        Math.cos(rad) * boltPcdR,
        Math.sin(rad) * boltPcdR,
        zCounterStart - 2,
      ]);
      matingFlange = matingFlange.cut(hole);
      hole.delete();
    }

    const gasket = replicad
      .makeCylinder(gasketOuterR, gasketThick, [0, 0, zGasketStart])
      .cut(replicad.makeCylinder(gasketInnerR, gasketThick + 2, [0, 0, zGasketStart - 1]));

    const boltShankR = Math.max(1.2, holeR - 0.35);
    const boltHeadR = boltShankR * 1.65;
    const boltHeadH = Math.max(3.2, boltShankR * 1.5);
    const boltShankL = counterFlangeThick + gasketThick + 10.5;
    const boltShapes: replicad.Shape3D[] = [];
    for (let i = 0; i < boltCount; i++) {
      const rad = ((boltStartAngleDeg + (i / boltCount) * 360) * Math.PI) / 180;
      const bx = Math.cos(rad) * boltPcdR;
      const by = Math.sin(rad) * boltPcdR;
      const shank = replicad.makeCylinder(boltShankR, boltShankL, [bx, by, zCounterStart - 1.5]);
      const head = replicad.makeCylinder(boltHeadR, boltHeadH, [
        bx,
        by,
        zCounterStart - 1.5 - boltHeadH,
      ]);
      boltShapes.push(shank.fuse(head));
      shank.delete();
      head.delete();
    }

    matingPart = matingFlange;
    secondaryPart = gasket;
    tertiaryCompound = replicad.makeCompound(boltShapes) as unknown as replicad.Shape3D;
    matingName = `Mating Counter-Flange (Ø${(counterFlangeOuterR * 2).toFixed(0)} × ${counterFlangeThick} mm)`;
    secondaryName = `Metallic C-Seal Gasket (Ø${(gasketOuterR * 2).toFixed(0)} × ${gasketThick} mm)`;
    tertiaryName = `Socket-Head Cap Bolts (${boltCount}× on Ø${(boltPcdR * 2).toFixed(0)} BCD)`;
    tertiaryQty = boltCount;
    assemblyNote = `Bolted flange assembly matched to Datum A & ${boltCount}× Ø${(boltPcdR * 2).toFixed(1)} BCD.`;
  } else if (matingMode === 'BEARING_HOUSING') {
    // Precision bearing journal housing seated on the left Ø10 H7 bearing journal (not an arbitrary bolted flange)
    const rJournal = Math.max(3.5, f.hub_od / 2);
    const bearingBoreR = rJournal + 0.04; // H7/g6 precision sliding clearance
    const bearingOdR = Math.max(rJournal + 8.0, f.flange_od * 0.38);
    const L = zMax - zMin;
    const leftStubLen = Math.max(5.0, (8.0 * L) / 76.0);
    const zFlangeFace = zMin + leftStubLen;
    const washerT = 1.2;
    const housingL = Math.max(5.5, leftStubLen - washerT - 0.5);
    const zHousingTop = matingGapMm < 0 ? zFlangeFace - matingGapMm : zFlangeFace - washerT - matingGapMm;
    const zHousingStart = zHousingTop - housingL;
    axialBroadPhaseGap = zFlangeFace - zHousingTop;

    const housing = replicad
      .makeCylinder(bearingOdR, housingL, [0, 0, zHousingStart])
      .cut(replicad.makeCylinder(bearingBoreR, housingL + 4, [0, 0, zHousingStart - 2]));

    const washer = replicad
      .makeCylinder(rJournal + 4.2, washerT, [0, 0, zFlangeFace - washerT - Math.max(0, matingGapMm * 0.4)])
      .cut(replicad.makeCylinder(rJournal + 0.15, washerT + 2, [0, 0, zFlangeFace - washerT - 1]));

    // Retaining shaft collar on right bearing journal
    const rightCollarL = 5.0;
    const zCollarStart = zMax - (7.0 * L) / 76.0 - rightCollarL - 1.5;
    const collar = replicad
      .makeCylinder(rJournal + 4.8, rightCollarL, [0, 0, zCollarStart])
      .cut(replicad.makeCylinder(bearingBoreR, rightCollarL + 2, [0, 0, zCollarStart - 1]));

    matingPart = housing;
    secondaryPart = washer;
    tertiaryCompound = collar;
    matingName = `H7 Bearing Journal Sleeve (ID Ø${(bearingBoreR * 2).toFixed(2)} mm)`;
    matingMat = '52100 Bearing Steel (HRC 60)';
    matingDensity = 7810;
    secondaryName = `Bronze Thrust Shim Washer (${washerT} mm)`;
    secondaryMat = 'C93200 Bearing Bronze';
    secondaryDensity = 8850;
    tertiaryName = `Right Journal Retaining Collar`;
    tertiaryMat = '304 Stainless Steel';
    tertiaryDensity = 8000;
    tertiaryQty = 1;
    explodeMating = [0, 0, -24];
    explodeSecondary = [0, 0, -12];
    explodeTertiary = [0, 0, 26];
    assemblyNote = `Turned-shaft bearing housing matched to Ø${(rJournal * 2).toFixed(1)} H7 journals with H7/g6 radial clearance.`;
  } else {
    // Datum Fixture Baseplate + 2x Alignment Dowel Pins for non-flanged prismatic/custom parts
    const plateW = dx + 18;
    const plateD = dy + 18;
    const plateH = 10.0;
    const padT = 1.5;
    const zPlateTop = matingGapMm < 0 ? zMin - matingGapMm : zMin - padT - matingGapMm;
    const zPlateStart = zPlateTop - plateH;
    axialBroadPhaseGap = zMin - zPlateTop;

    const plate = replicad
      .drawRectangle(plateW, plateD)
      .translate((xMin + xMax) / 2, (yMin + yMax) / 2)
      .sketchOnPlane('XY', zPlateStart)
      .extrude(plateH) as replicad.Shape3D;

    const pad = replicad
      .drawRectangle(Math.max(8, dx * 0.78), Math.max(8, dy * 0.78))
      .translate((xMin + xMax) / 2, (yMin + yMax) / 2)
      .sketchOnPlane('XY', zMin - padT - Math.max(0, matingGapMm * 0.5))
      .extrude(padT) as replicad.Shape3D;

    const pinR = 2.5;
    const pinH = plateH + 6.0;
    const pinOffsetX = dx / 2 + 4.5;
    const cx = (xMin + xMax) / 2;
    const cy = (yMin + yMax) / 2;
    const p1 = replicad.makeCylinder(pinR, pinH, [cx - pinOffsetX, cy, zPlateStart]);
    const p2 = replicad.makeCylinder(pinR, pinH, [cx + pinOffsetX, cy, zPlateStart]);

    matingPart = plate;
    secondaryPart = pad;
    tertiaryCompound = replicad.makeCompound([p1, p2]) as unknown as replicad.Shape3D;
    matingName = `Datum Fixture Plate (${plateW.toFixed(0)} × ${plateD.toFixed(0)} × ${plateH} mm)`;
    matingMat = '6061-T6 Anodized Tooling Plate';
    matingDensity = 2700;
    secondaryName = `Elastomer Isolation Shim (${padT} mm)`;
    secondaryMat = 'Viton / PTFE Isolation Pad';
    secondaryDensity = 2150;
    tertiaryName = `Precision Locating Dowel Pins (2× Ø5 mm)`;
    tertiaryMat = 'Hardened Tool Steel (ISO 8734)';
    tertiaryDensity = 7850;
    tertiaryQty = 2;
    explodeMating = [0, 0, -28];
    explodeSecondary = [0, 0, -14];
    explodeTertiary = [0, 0, -44];
    assemblyNote = `No bolt circle detected on primary part — mounted onto Datum A precision tooling fixture.`;
  }

  // 5. Real OpenCASCADE 8.0 Interference (`BRepAlgoAPI_Common`) & Clearance (`BRepExtrema_DistShapeShape`)
  const oc = replicad.getOC();
  let interferenceVolumeMm3 = 0;
  let minClearanceMm = Number(Math.max(0, axialBroadPhaseGap).toFixed(3));

  if (axialBroadPhaseGap < 0.05 || matingMode === 'BEARING_HOUSING') {
    try {
      const commonShape = primarySolid.clone().intersect(matingPart.clone());
      if (commonShape) {
        const volMm3 = replicad.measureVolume(commonShape);
        if (Number.isFinite(volMm3) && volMm3 > 0.01) {
          interferenceVolumeMm3 = Number(volMm3.toFixed(2));
        }
        commonShape.delete();
      }
    } catch {
      interferenceVolumeMm3 = 0;
    }

    if (interferenceVolumeMm3 > 0.01) {
      minClearanceMm = 0;
    } else {
      try {
        const ocRuntime = oc as unknown as {
          BRepExtrema_DistShapeShape_2?: new (
            s1: unknown,
            s2: unknown,
            flag: unknown,
            algo: unknown,
            progress: unknown,
          ) => { IsDone(): boolean; Value(): number; delete(): void };
          Extrema_ExtFlag?: { Extrema_ExtFlag_MINMAX: unknown };
          Extrema_ExtAlgo?: { Extrema_ExtAlgo_Grad: unknown };
          Message_ProgressRange_1?: new () => unknown;
        };
        if (
          ocRuntime.BRepExtrema_DistShapeShape_2 &&
          ocRuntime.Extrema_ExtFlag &&
          ocRuntime.Extrema_ExtAlgo &&
          ocRuntime.Message_ProgressRange_1
        ) {
          const extrema = new ocRuntime.BRepExtrema_DistShapeShape_2(
            primarySolid.wrapped,
            matingPart.wrapped,
            ocRuntime.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
            ocRuntime.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad,
            new ocRuntime.Message_ProgressRange_1(),
          );
          if (extrema.IsDone()) {
            const d = extrema.Value();
            if (Number.isFinite(d) && d >= 0) {
              minClearanceMm = Number(d.toFixed(3));
            }
          }
          extrema.delete();
        }
      } catch {
        minClearanceMm = Number(Math.max(0, axialBroadPhaseGap).toFixed(3));
      }
    }
  }

  const clashStatus: import('./occtTypes').OcctAssemblyAudit['clashStatus'] =
    interferenceVolumeMm3 > 0.25
      ? 'INTERFERENCE_DETECTED'
      : minClearanceMm <= 0.05
        ? 'LINE_CONTACT'
        : 'CLASH_FREE';

  const primVolCm3 = Number((replicad.measureVolume(primarySolid) / 1000).toFixed(2));
  const primMassG = Number(((primVolCm3 * spec.alloyDensityKgM3) / 1000).toFixed(1));

  const matingVolCm3 = Number((replicad.measureVolume(matingPart) / 1000).toFixed(2));
  const matingMassG = Number(((matingVolCm3 * matingDensity) / 1000).toFixed(1));

  const secVolCm3 = Number((replicad.measureVolume(secondaryPart) / 1000).toFixed(2));
  const secMassG = Number(((secVolCm3 * secondaryDensity) / 1000).toFixed(1));

  const tertVolCm3 = Number((replicad.measureVolume(tertiaryCompound) / 1000).toFixed(2));
  const tertMassG = Number(((tertVolCm3 * tertiaryDensity) / 1000).toFixed(1));

  const tessellate = (shape: {
    mesh: (o: { tolerance: number; angularTolerance: number }) => { vertices: number[]; normals: number[]; triangles: number[] };
    meshEdges?: (o: { tolerance: number; angularTolerance: number }) => { lines: number[] };
  }) => {
    const m = shape.mesh({ tolerance: 0.55, angularTolerance: 0.55 });
    const e = shape.meshEdges ? shape.meshEdges({ tolerance: 0.55, angularTolerance: 0.55 }) : { lines: [] };
    return {
      vertices: Array.from(m.vertices),
      normals: Array.from(m.normals),
      triangles: Array.from(m.triangles),
      edgeLines: Array.from(e.lines),
    };
  };

  const components: import('./occtTypes').OcctAssemblyComponentMesh[] = [
    {
      id: 'ASM-01',
      name: `${spec.partNumber} (Full Primary Body)`,
      role: 'PRIMARY',
      material: spec.material,
      colorHex: '#9BA8B8',
      qty: 1,
      volumeCm3: primVolCm3,
      massGrams: primMassG,
      explodeOffsetMm: [0, 0, 0],
      mesh: tessellate(primarySolid),
    },
    {
      id: 'ASM-02',
      name: matingName,
      role: 'MATING_FLANGE',
      material: matingMat,
      colorHex: '#475569',
      qty: 1,
      volumeCm3: matingVolCm3,
      massGrams: matingMassG,
      explodeOffsetMm: explodeMating,
      mesh: tessellate(matingPart),
    },
    {
      id: 'ASM-03',
      name: secondaryName,
      role: 'GASKET',
      material: secondaryMat,
      colorHex: '#D97706',
      qty: 1,
      volumeCm3: secVolCm3,
      massGrams: secMassG,
      explodeOffsetMm: explodeSecondary,
      mesh: tessellate(secondaryPart),
    },
    {
      id: 'ASM-04',
      name: tertiaryName,
      role: 'FASTENERS',
      material: tertiaryMat,
      colorHex: '#334155',
      qty: tertiaryQty,
      volumeCm3: tertVolCm3,
      massGrams: tertMassG,
      explodeOffsetMm: explodeTertiary,
      mesh: tessellate(tertiaryCompound),
    },
  ];

  const fullAssembly = replicad.makeCompound([
    primarySolid.clone(),
    matingPart.clone(),
    secondaryPart.clone(),
    tertiaryCompound.clone(),
  ]);
  const rawAsmStep = await fullAssembly.blobSTEP().text();
  const assemblyStep = injectStepNamedSelections(
    rawAsmStep,
    `${spec.partNumber}_ASSEMBLY_${envelope}`,
    ['primary_body', 'mating_housing_or_flange', 'seal_or_shim', 'fasteners_or_retainers'],
  );

  const buildTimeMs = Math.round(performance.now() - t0);

  const safeDelete = (s: { delete?: () => void }) => {
    try {
      s.delete?.();
    } catch {
      // already freed
    }
  };
  safeDelete(fullAssembly);
  safeDelete(tertiaryCompound);
  safeDelete(secondaryPart);
  safeDelete(matingPart);
  safeDelete(primarySolid);

  const totalVolumeCm3 = Number((primVolCm3 + matingVolCm3 + secVolCm3 + tertVolCm3).toFixed(2));
  const totalMassGrams = Number((primMassG + matingMassG + secMassG + tertMassG).toFixed(1));

  return {
    audit: {
      kernel: 'OpenCASCADE Technology 8.0 (Multi-Body Assembly)',
      matingMode,
      note: assemblyNote,
      bodyCount: 3 + tertiaryQty,
      componentGroups: 4,
      totalVolumeCm3,
      totalMassGrams,
      matingGapMm,
      minClearanceMm,
      interferenceVolumeMm3,
      clashStatus,
      buildTimeMs,
      assemblyStepBytes: assemblyStep.length,
      mates: solvedMates,
      bom: components.map((c) => ({
        id: c.id,
        name: c.name,
        role: c.role,
        qty: c.qty,
        material: c.material,
        massGrams: c.massGrams,
      })),
    },
    components,
    assemblyStep,
  };
}

/**
 * Native OpenCASCADE 8.0 STEP Decompiler:
 * Imports any external vendor .STEP solid via replicad.importSTEP, extracts exact face
 * types (PLANES, CYLINDERS, CONES, TORI, BSPLINES), detects internal cylindrical bores,
 * and synthesizes an editable parametric CadProgramIR v2.0 so dumb STEP files become editable.
 */
export async function decompileStepToBlueprintSpec(
  stepContent: string,
  fileName: string,
): Promise<{
  spec: ExtractedBlueprintSpec;
  decompileSummary: import('./occtTypes').StepDecompileSummary;
  buildResult: OcctBuildResult;
}> {
  await ensureOcctReady();

  const blob = new Blob([stepContent], { type: 'application/step' });
  const imported = await replicad.importSTEP(blob);
  if (!imported) {
    throw new Error('OpenCASCADE could not parse any 3D solid from this STEP file.');
  }

  const bbox = imported.boundingBox;
  const [[x0, y0, z0], [x1, y1, z1]] = bbox.bounds;
  const dx = Math.max(1, x1 - x0);
  const dy = Math.max(1, y1 - y0);
  const dz = Math.max(1, z1 - z0);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const cz = (z0 + z1) / 2;

  const exactVolumeCm3 = Number(
    (Math.max(0.01, replicad.measureVolume(imported as replicad.Shape3D)) / 1000).toFixed(2),
  );
  const oc = replicad.getOC();
  const checker = new oc.BRepCheck_Analyzer(imported.wrapped, true, false);
  const isValid = Boolean(checker.IsValid());
  checker.delete();

  // Classify every analytical B-Rep face via OpenCASCADE surface types & extract multi-step outer profile + 3-axis bores
  const faces = imported.faces ?? [];
  let planes = 0;
  let cylinders = 0;
  let cones = 0;
  let tori = 0;
  let bsplines = 0;

  interface DetectedHole {
    axis: 'X' | 'Y' | 'Z';
    origin: [number, number, number];
    radiusMm: number;
    lengthMm: number;
  }
  const detectedHoles: DetectedHole[] = [];
  const axialEnvelopeSteps: Array<{ zLo: number; zHi: number; rOut: number }> = [];

  for (const face of faces) {
    const gt = String(face.geomType || '').toUpperCase();
    const [[fx0, fy0, fz0], [fx1, fy1, fz1]] = face.boundingBox.bounds;
    const fdx = fx1 - fx0;
    const fdy = fy1 - fy0;
    const fdz = fz1 - fz0;

    if (gt.includes('PLANE')) {
      planes++;
    } else if (gt.includes('CYL')) {
      cylinders++;
      const fcx = (fx0 + fx1) / 2 - cx;
      const fcy = (fy0 + fy1) / 2 - cy;
      const fcz = (fz0 + fz1) / 2 - cz;

      // Determine principal axis of this cylindrical face from its 3D bounding box ratios
      const isZAxis = Math.abs(fdx - fdy) < Math.max(fdx, fdy) * 0.18 && fdz > 0.5;
      const isXAxis = !isZAxis && Math.abs(fdy - fdz) < Math.max(fdy, fdz) * 0.18 && fdx > 0.5;
      const isYAxis = !isZAxis && !isXAxis && Math.abs(fdx - fdz) < Math.max(fdx, fdz) * 0.18 && fdy > 0.5;

      if (isZAxis) {
        const rEst = (fdx + fdy) / 4;
        const radialOffset = Math.hypot(fcx, fcy);
        const outerSpan = Math.min(dx, dy);
        // Coaxial outer stepped surface -> record in multi-step revolve profile
        if (radialOffset < outerSpan * 0.08 && rEst >= outerSpan * 0.12) {
          axialEnvelopeSteps.push({
            zLo: fz0 - cz,
            zHi: fz1 - cz,
            rOut: rEst,
          });
        }
        // Internal bore or off-axis bolt hole along Z
        if (rEst >= 0.7 && rEst * 2 < outerSpan * 0.84 && fdz > dz * 0.15) {
          const isLikelyOuterStep = radialOffset < outerSpan * 0.06 && fdz < dz * 0.85 && rEst > outerSpan * 0.28;
          if (!isLikelyOuterStep) {
            const already = detectedHoles.some(
              (h) =>
                h.axis === 'Z' &&
                Math.hypot(h.origin[0] - fcx, h.origin[1] - fcy) < 1.2 &&
                Math.abs(h.radiusMm - rEst) < 1.0,
            );
            if (!already) {
              detectedHoles.push({
                axis: 'Z',
                origin: [Number(fcx.toFixed(2)), Number(fcy.toFixed(2)), Number((fz0 - cz - 1).toFixed(2))],
                radiusMm: Number(rEst.toFixed(2)),
                lengthMm: Number((fdz + 2).toFixed(2)),
              });
            }
          }
        }
      } else if (isXAxis) {
        const rEst = (fdy + fdz) / 4;
        if (rEst >= 0.7 && rEst * 2 < Math.min(dy, dz) * 0.8) {
          const already = detectedHoles.some(
            (h) => h.axis === 'X' && Math.hypot(h.origin[1] - fcy, h.origin[2] - fcz) < 1.2,
          );
          if (!already) {
            detectedHoles.push({
              axis: 'X',
              origin: [Number((fx0 - cx - 1).toFixed(2)), Number(fcy.toFixed(2)), Number(fcz.toFixed(2))],
              radiusMm: Number(rEst.toFixed(2)),
              lengthMm: Number((fdx + 2).toFixed(2)),
            });
          }
        }
      } else if (isYAxis) {
        const rEst = (fdx + fdz) / 4;
        if (rEst >= 0.7 && rEst * 2 < Math.min(dx, dz) * 0.8) {
          const already = detectedHoles.some(
            (h) => h.axis === 'Y' && Math.hypot(h.origin[0] - fcx, h.origin[2] - fcz) < 1.2,
          );
          if (!already) {
            detectedHoles.push({
              axis: 'Y',
              origin: [Number(fcx.toFixed(2)), Number((fy0 - cy - 1).toFixed(2)), Number(fcz.toFixed(2))],
              radiusMm: Number(rEst.toFixed(2)),
              lengthMm: Number((fdy + 2).toFixed(2)),
            });
          }
        }
      }
    } else if (gt.includes('CONE')) {
      cones++;
      const rEst = Math.max(fdx, fdy) / 2;
      if (Math.hypot((fx0 + fx1) / 2 - cx, (fy0 + fy1) / 2 - cy) < Math.min(dx, dy) * 0.1 && fdz > 0.5) {
        axialEnvelopeSteps.push({ zLo: fz0 - cz, zHi: fz1 - cz, rOut: rEst });
      }
    } else if (gt.includes('TOR')) {
      tori++;
    } else if (gt.includes('SPLINE')) {
      bsplines++;
    }
  }

  // Decide whether outer silhouette is cylindrical/revolved or prismatic block
  const aspectXY = Math.max(dx, dy) / Math.max(1, Math.min(dx, dy));
  const cylVolumeEstCm3 = (Math.PI * Math.pow((dx + dy) / 4, 2) * dz) / 1000;
  const boxVolumeEstCm3 = (dx * dy * dz) / 1000;
  const isCylindrical =
    aspectXY < 1.08 &&
    cylinders >= 1 &&
    (planes <= 6 ||
      axialEnvelopeSteps.length >= 2 ||
      Math.abs(exactVolumeCm3 - cylVolumeEstCm3) < Math.abs(exactVolumeCm3 - boxVolumeEstCm3));

  const bodyClass: import('./occtTypes').StepDecompileSummary['bodyClass'] = isCylindrical
    ? 'REVOLVED_CYLINDRICAL'
    : 'PRISMATIC_BLOCK';

  const halfX = Number((dx / 2).toFixed(2));
  const halfY = Number((dy / 2).toFixed(2));
  const halfZ = Number((dz / 2).toFixed(2));
  const outerR = Number(((dx + dy) / 4).toFixed(2));

  // Build multi-step revolved profile by slicing Z into axial intervals from detected coaxial cylindrical/conical steps
  let revolveBase: Extract<import('./types').CadProgramIR['base'], { kind: 'revolve' }> | null = null;
  if (isCylindrical) {
    const zBreakpoints = new Set<number>([-halfZ, halfZ]);
    for (const st of axialEnvelopeSteps) {
      if (st.zLo > -halfZ + 0.4 && st.zLo < halfZ - 0.4) zBreakpoints.add(Number(st.zLo.toFixed(2)));
      if (st.zHi > -halfZ + 0.4 && st.zHi < halfZ - 0.4) zBreakpoints.add(Number(st.zHi.toFixed(2)));
    }
    const sortedZ = Array.from(zBreakpoints).sort((a, b) => a - b);
    const segments: Array<{ kind: 'line'; to: [number, number] }> = [];
    let prevR = 0;

    for (let i = 0; i < sortedZ.length - 1; i++) {
      const zA = sortedZ[i];
      const zB = sortedZ[i + 1];
      if (zB - zA < 0.25) continue;
      const zMid = (zA + zB) / 2;
      let maxR = 0;
      for (const st of axialEnvelopeSteps) {
        if (zMid >= st.zLo - 0.15 && zMid <= st.zHi + 0.15 && st.rOut > maxR) {
          maxR = st.rOut;
        }
      }
      const stepR = Number((maxR > 1.0 ? maxR : outerR).toFixed(2));
      if (i === 0 || Math.abs(stepR - prevR) > 0.15) {
        segments.push({ kind: 'line', to: [stepR, Number(zA.toFixed(2))] });
      }
      segments.push({ kind: 'line', to: [stepR, Number(zB.toFixed(2))] });
      prevR = stepR;
    }

    if (segments.length >= 2) {
      segments.push({ kind: 'line', to: [0.001, halfZ] });
      revolveBase = {
        kind: 'revolve',
        start: [0.001, -halfZ],
        segments,
      };
    } else {
      revolveBase = {
        kind: 'revolve',
        start: [0.001, -halfZ],
        segments: [
          { kind: 'line', to: [outerR, -halfZ] },
          { kind: 'line', to: [outerR, halfZ] },
          { kind: 'line', to: [0.001, halfZ] },
        ],
      };
    }
  }

  const operations: import('./types').CadProgramIR['operations'] = detectedHoles
    .slice(0, 16)
    .map((h, i) => ({
      op: 'cylinder_cut',
      label: `Decompiled ${h.axis}-Bore #${i + 1} (Ø${(h.radiusMm * 2).toFixed(1)} mm)`,
      radiusMm: h.radiusMm,
      lengthMm: h.lengthMm,
      originMm: h.origin,
      axis: h.axis,
    }));

  const cadProgram: import('./types').CadProgramIR = {
    version: '2.0',
    summary: `Decompiled from external STEP (${fileName}): ${dx.toFixed(1)}×${dy.toFixed(1)}×${dz.toFixed(1)} mm ${isCylindrical ? `revolved (${axialEnvelopeSteps.length} axial steps)` : 'prismatic'} B-Rep (${faces.length} faces, ${detectedHoles.length} detected bore${detectedHoles.length === 1 ? '' : 's'})`,
    base:
      revolveBase ?? {
        kind: 'extrude',
        polygon: [
          [-halfX, -halfY],
          [halfX, -halfY],
          [halfX, halfY],
          [-halfX, halfY],
        ],
        thicknessMm: Number(dz.toFixed(2)),
        zStartMm: -halfZ,
      },
    operations,
    namedSelections: [
      { name: 'datum_a_bottom_face', role: 'SUPPORT' },
      { name: 'outer_envelope_wall', role: 'WALL' },
      ...(detectedHoles.length > 0 ? [{ name: 'decompiled_bore_walls', role: 'DATUM' as const }] : []),
    ],
  };

  try {
    imported.delete();
  } catch {
    // ignore
  }

  const cleanPartNum =
    fileName
      .replace(/\.(step|stp)$/i, '')
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '-')
      .slice(0, 22) || 'STEP-IMPORT-01';

  const primaryBoreDia = detectedHoles[0]
    ? Number((detectedHoles[0].radiusMm * 2).toFixed(2))
    : Number((Math.min(dx, dy) * 0.25).toFixed(2));

  // Build a completely clean, isolated ExtractedBlueprintSpec (never clone rocket/swirler benchmark metadata)
  const makeFeature = (
    id: string,
    key: string,
    label: string,
    nominal: number,
    unit: import('./types').ParametricFeature['unit'],
    materialSense: import('./types').ParametricFeature['materialSense'],
    semanticFaceTag: string,
  ): import('./types').ParametricFeature => ({
    id,
    key,
    label,
    nominal: Number(nominal.toFixed(2)),
    unit,
    tolPlus: unit === 'mm' ? 0.1 : 0,
    tolMinus: unit === 'mm' ? 0.1 : 0,
    min: unit === 'count' ? 0 : Math.max(0.5, Number((nominal * 0.45).toFixed(1))),
    max: unit === 'count' ? 24 : Number((nominal * 1.85).toFixed(1)),
    step: unit === 'count' ? 1 : 0.5,
    materialSense,
    status: 'VERIFIED',
    confidence: 0.99,
    sourceView: 'FRONT',
    bboxNorm: [0.5, 0.5, 0.08, 0.04],
    semanticFaceTag,
  });

  const spec: ExtractedBlueprintSpec = {
    schemaVersion: '2.0.0',
    id: `step-decompiled-${Date.now()}`,
    partNumber: cleanPartNum,
    partName: `Decompiled STEP — ${fileName}`,
    partFamily: 'custom_program',
    sourceKind: 'DXF_VECTOR',
    cadProgram,
    draftingStandard: 'ISO_GPS_1101',
    projectionAngle: 'THIRD_ANGLE',
    units: 'mm',
    revision: 'A',
    material: '316L Stainless Steel (AMS 5653)',
    alloyDensityKgM3: 8000,
    operatingConditions: {
      fluidMedium: 'Ambient Air (Mechanical Component)',
      fluidDensityKgM3: 1.225,
      dynamicViscosityPaS: 1.81e-5,
      inletTempK: 298,
      designPressureBar: 1.013,
      massFlowKgS: 0,
      targetYPlus: 1.0,
      surfaceRoughnessUm: 1.6,
    },
    datums: [
      {
        id: 'A',
        type: 'plane',
        feature: 'Bottom Mounting Plane (Z-Min)',
        description: 'Primary seating plane extracted from imported STEP B-Rep',
      },
      {
        id: 'B',
        type: 'axis',
        feature: 'Principal Geometric Axis (Z)',
        description: 'Centerline datum axis',
      },
    ],
    features: [
      makeFeature('STP-01', 'flange_od', 'Outer Envelope X / OD', Math.max(dx, dy), 'mm', 'EXTERNAL', 'outer_envelope_wall'),
      makeFeature('STP-02', 'shroud_od', 'Outer Envelope Y / Body', Math.min(dx, dy), 'mm', 'EXTERNAL', 'outer_envelope_wall'),
      makeFeature('STP-03', 'axial_length', 'Overall Axial Height (Z)', dz, 'mm', 'EXTERNAL', 'datum_top_end_face'),
      makeFeature('STP-04', 'hub_bore', 'Primary Detected Bore Ø', primaryBoreDia, 'mm', 'INTERNAL', 'bore_or_bolt_hole_wall'),
      makeFeature('STP-05', 'bolt_count', 'Detected Cylindrical Bores', detectedHoles.length, 'count', 'NEUTRAL', 'bore_or_bolt_hole_wall'),
    ],
    titleBlockNotes: [],
    resolutionAuditLog: [],
    reconstructionClockingOffsetDeg: 0,
  };

  // Verify reconstructed editable CadProgramIR inside OpenCASCADE 8.0 (skip STEP blob for fast import response)
  const rebuilt = await buildOcctBrepModel(spec, 'NOMINAL', false);
  const volDiffRatio =
    exactVolumeCm3 > 0
      ? Math.max(0, 1 - Math.abs(rebuilt.audit.volumeCm3 - exactVolumeCm3) / exactVolumeCm3)
      : 1;
  const volumeMatchPercent = Number((volDiffRatio * 100).toFixed(1));

  spec.titleBlockNotes = [
    `DECOMPILED FROM EXTERNAL STEP: ${fileName}`,
    `OCCT 8.0 FACE GRAPH: ${planes} PLANES · ${cylinders} CYLINDERS · ${cones} CONES · ${tori} TORI · ${bsplines} BSPLINES`,
    `EXACT STEP VOL: ${exactVolumeCm3} CM³ | RECONSTRUCTED EDITABLE IR VOL: ${rebuilt.audit.volumeCm3} CM³ (${volumeMatchPercent}% MATCH)`,
  ];
  spec.resolutionAuditLog = [
    {
      id: `AUD-STP-${Date.now().toString().slice(-4)}`,
      timestamp: new Date().toISOString(),
      featureId: 'STEP-DECOMPILE',
      featureLabel: fileName,
      previousValue: exactVolumeCm3,
      resolvedValue: rebuilt.audit.volumeCm3,
      action: 'AMBIGUITY_RESOLVED',
      rationale: `Decompiled external STEP (${faces.length} faces, ${axialEnvelopeSteps.length} axial steps, ${detectedHoles.length} bores) into editable CadProgramIR v2.0 (${volumeMatchPercent}% volume fidelity).`,
      engineer: 'HelixCAD STEP Decompiler',
    },
  ];

  return {
    spec,
    buildResult: rebuilt,
    decompileSummary: {
      fileName,
      isValid,
      faceCount: faces.length,
      planes,
      cylinders,
      cones,
      tori,
      bsplines,
      detectedBores: detectedHoles.length,
      boundingBoxMm: [Number(dx.toFixed(2)), Number(dy.toFixed(2)), Number(dz.toFixed(2))],
      exactVolumeCm3,
      reconstructedVolumeCm3: rebuilt.audit.volumeCm3,
      volumeMatchPercent,
      bodyClass,
    },
  };
}

/**
 * True 3D OpenCASCADE 8.0 Boolean Revision Diff ("Git for Hardware"):
 * Computes Added Material (RevB \ RevA), Removed Material (RevA \ RevB),
 * and Unchanged Core (RevA ∩ RevB) plus exact ECN mass/volume deltas.
 */
export async function buildOcctRevisionDiff(
  specA: ExtractedBlueprintSpec,
  specB: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): Promise<{
  audit: import('./occtTypes').OcctDiffAudit;
  addedMesh: OcctTessellatedMesh | null;
  removedMesh: OcctTessellatedMesh | null;
  unchangedMesh: OcctTessellatedMesh | null;
}> {
  await ensureOcctReady();
  const t0 = performance.now();

  const fA = getFeatureMap(specA, envelope);
  const fB = getFeatureMap(specB, envelope);
  const sameStandardFamily =
    specA.partFamily === specB.partFamily &&
    specA.partFamily !== 'custom_program' &&
    specA.partFamily !== 'precision_lathe_spool';
  const vanesUnchanged =
    sameStandardFamily &&
    Math.round(fA.vane_count) === Math.round(fB.vane_count) &&
    Math.abs(fA.vane_exit_angle - fB.vane_exit_angle) < 0.05 &&
    Math.abs(fA.vane_thickness - fB.vane_thickness) < 0.05 &&
    Math.abs(fA.shroud_id - fB.shroud_id) < 0.05 &&
    Math.abs(fA.hub_od - fB.hub_od) < 0.05 &&
    Math.abs(fA.axial_length - fB.axial_length) < 0.05 &&
    Math.abs(specA.reconstructionClockingOffsetDeg - specB.reconstructionClockingOffsetDeg) < 0.05;

  const buildOne = (s: ExtractedBlueprintSpec, includeVanes = true): replicad.Shape3D => {
    const f = getFeatureMap(s, envelope);
    if (s.partFamily === 'custom_program' && s.replicadScript) {
      const envScale = envelope === 'MMC' ? 1.003 : envelope === 'LMC' ? 0.997 : 1.0;
      const sb = executeReplicadSandbox(s.replicadScript, f, envScale);
      try {
        sb.fluidCavity.delete();
      } catch {
        // ignore
      }
      return sb.solid;
    }
    if (s.partFamily === 'custom_program' && s.cadProgram) {
      const envScale = envelope === 'MMC' ? 1.003 : envelope === 'LMC' ? 0.997 : 1.0;
      const built = buildCustomProgramOcct(s.cadProgram, envScale);
      try {
        built.fluidCavity.delete();
      } catch {
        // ignore
      }
      return built.solid;
    }
    if (s.partFamily === 'precision_lathe_spool') {
      const built = buildPrecisionLatheSpoolOcct(s, f);
      try {
        built.fluidCavity.delete();
      } catch {
        // ignore
      }
      return built.solid;
    }

    const rFlange = f.flange_od / 2;
    const rShroudO = f.shroud_od / 2;
    const rShroudI = f.shroud_id / 2;
    const rHubO = f.hub_od / 2;
    const rHubI = f.hub_bore / 2;
    const L = f.axial_length;
    const flangeT = Math.max(5.0, L * 0.22);
    const boltPcdR = (rFlange + rShroudO) / 2;
    const vaneCount = Math.max(4, Math.min(18, Math.round(f.vane_count)));
    const boltCount = Math.max(4, Math.min(12, Math.round(f.bolt_count)));
    const clockingDeg = s.reconstructionClockingOffsetDeg;
    const zMin = -L / 2;
    const zMax = L / 2;

    let outerBody: replicad.Shape3D;
    let innerHub: replicad.Shape3D;
    const internalFeatures: replicad.Shape3D[] = [];

    if (s.partFamily === 'coaxial_injector') {
      outerBody = revolveProfileZ([
        [rShroudI, zMin],
        [rFlange, zMin],
        [rFlange, zMin + flangeT],
        [rShroudO, zMin + flangeT],
        [rShroudO, zMax - L * 0.22],
        [Math.max(rShroudI + 1.8, rShroudO - 3.2), zMax],
        [rShroudI, zMax],
      ]);
      const zRecess = zMax - 4.5;
      innerHub = revolveProfileZ([
        [rHubI, zMin],
        [rHubO, zMin],
        [rHubO, zRecess - 6.0],
        [rHubI + (rHubO - rHubI) * 0.42, zRecess],
        [rHubI, zRecess],
      ]);
      if (includeVanes) {
        const strutZ0 = zMin + flangeT * 0.55;
        const strutZ1 = strutZ0 + L * 0.44;
        for (let i = 0; i < vaneCount; i++) {
          internalFeatures.push(
            buildOcctHelicalVane(
              rHubO - 0.5,
              rShroudI + 0.5,
              strutZ0,
              strutZ1,
              Math.max(1.4, f.vane_thickness),
              f.vane_exit_angle * 0.55,
              clockingDeg + (i / vaneCount) * 360,
            ),
          );
        }
      }
    } else if (s.partFamily === 'cryogenic_flange') {
      const sealR = (rShroudO + boltPcdR) * 0.48;
      outerBody = revolveProfileZ([
        [rShroudI, zMin],
        [sealR - 2.0, zMin],
        [sealR - 2.0, zMin - 2.0],
        [sealR + 2.0, zMin - 2.0],
        [sealR + 2.0, zMin],
        [rFlange, zMin],
        [rFlange, zMin + flangeT],
        [rShroudO + 2.2, zMin + flangeT],
        [rShroudO + 2.2, zMin + flangeT * 1.45],
        [rShroudO, zMin + flangeT * 1.65],
        [rShroudO, zMax - 1.2],
        [rShroudO - 1.2, zMax],
        [rShroudI, zMax],
      ]);
      innerHub = revolveProfileZ([
        [rHubI, zMin],
        [rHubO, zMin],
        [rHubO, zMax - 1.6],
        [rHubO - 1.2, zMax],
        [rHubI, zMax],
      ]);
      if (includeVanes) {
        const ribZ0 = zMin + flangeT * 0.45;
        const ribH = L * 0.72;
        const ribSpan = rShroudI - rHubO + 1.6;
        const ribMid = (rHubO + rShroudI) / 2;
        const ribT = Math.max(1.6, f.vane_thickness);
        for (let i = 0; i < vaneCount; i++) {
          internalFeatures.push(
            replicad
              .drawRectangle(ribSpan, ribT)
              .translate(ribMid, 0)
              .rotate(clockingDeg + (i / vaneCount) * 360, [0, 0])
              .sketchOnPlane('XY', ribZ0)
              .extrude(ribH) as replicad.Shape3D,
          );
        }
      }
    } else {
      outerBody = revolveProfileZ([
        [rShroudI, zMin],
        [rFlange, zMin],
        [rFlange, zMin + flangeT],
        [rShroudO, zMin + flangeT],
        [rShroudO, zMax - 1.4],
        [rShroudO - 1.2, zMax],
        [rShroudI + 0.8, zMax],
        [rShroudI, zMax - 0.8],
      ]);
      innerHub = revolveProfileZ([
        [rHubI, zMin],
        [rHubO, zMin],
        [rHubO, zMax - 3.5],
        [Math.max(rHubI + 1.2, (rHubO + rHubI) * 0.54), zMax + 2.5],
        [rHubI, zMax + 2.5],
      ]);
      if (includeVanes) {
        const vaneZ0 = zMin + flangeT * 0.55;
        const vaneZ1 = zMax - 2.0;
        for (let i = 0; i < vaneCount; i++) {
          internalFeatures.push(
            buildOcctHelicalVane(
              rHubO,
              rShroudI,
              vaneZ0,
              vaneZ1,
              Math.max(1.2, f.vane_thickness),
              f.vane_exit_angle,
              clockingDeg + (i / vaneCount) * 360,
            ),
          );
        }
      }
    }

    for (let i = 0; i < boltCount; i++) {
      const deg = clockingDeg + (i / boltCount) * 360 + 180 / boltCount;
      const rad = (deg * Math.PI) / 180;
      outerBody = outerBody.cut(
        replicad.makeCylinder(3.3, flangeT + 6, [
          Math.cos(rad) * boltPcdR,
          Math.sin(rad) * boltPcdR,
          zMin - 3,
        ]),
      );
    }

    const keySlot = replicad
      .drawRectangle(6.0, 4.0)
      .translate(rFlange - 2.2, 0)
      .rotate(clockingDeg, [0, 0])
      .sketchOnPlane('XY', zMin - 3)
      .extrude(flangeT + 6) as replicad.Shape3D;
    outerBody = outerBody.cut(keySlot);

    let result = outerBody.fuse(innerHub);
    if (internalFeatures.length > 0) {
      try {
        const comp = replicad.makeCompound(internalFeatures);
        result = result.fuse(comp as unknown as replicad.Shape3D);
        comp.delete();
      } catch {
        for (const feat of internalFeatures) {
          result = result.fuse(feat);
        }
      }
    }
    return result;
  };

  // When identical helical NURBS vanes are unchanged between Rev A and Rev B, run exact OCCT Boolean diff on the analytic shells (~20x faster!)
  const solidA = buildOne(specA, !vanesUnchanged);
  const solidB = buildOne(specB, !vanesUnchanged);

  const volACm3 = Number((Math.max(0, replicad.measureVolume(solidA)) / 1000).toFixed(2));
  const volBCm3 = Number((Math.max(0, replicad.measureVolume(solidB)) / 1000).toFixed(2));

  const tess = (shape: replicad.Shape3D | null): OcctTessellatedMesh | null => {
    if (!shape) return null;
    try {
      const m = shape.mesh({ tolerance: 0.55, angularTolerance: 0.55 });
      if (!m || m.triangles.length === 0) return null;
      const e = shape.meshEdges
        ? shape.meshEdges({ tolerance: 0.55, angularTolerance: 0.55 })
        : { lines: [] };
      return {
        vertices: Array.from(m.vertices),
        normals: Array.from(m.normals),
        triangles: Array.from(m.triangles),
        edgeLines: Array.from(e.lines),
      };
    } catch {
      return null;
    }
  };

  let addedShape: replicad.Shape3D | null = null;
  let removedShape: replicad.Shape3D | null = null;
  let unchangedShape: replicad.Shape3D | null = null;
  let addedVolumeCm3 = 0;
  let removedVolumeCm3 = 0;

  try {
    addedShape = solidB.clone().cut(solidA.clone());
    const v = replicad.measureVolume(addedShape) / 1000;
    addedVolumeCm3 = Number((Number.isFinite(v) && v > 0.005 ? v : 0).toFixed(2));
  } catch {
    addedShape = null;
  }

  try {
    removedShape = solidA.clone().cut(solidB.clone());
    const v = replicad.measureVolume(removedShape) / 1000;
    removedVolumeCm3 = Number((Number.isFinite(v) && v > 0.005 ? v : 0).toFixed(2));
  } catch {
    removedShape = null;
  }

  try {
    unchangedShape = solidA.clone().intersect(solidB.clone());
  } catch {
    unchangedShape = solidA.clone();
  }

  const addedMesh = addedVolumeCm3 > 0.005 ? tess(addedShape) : null;
  const removedMesh = removedVolumeCm3 > 0.005 ? tess(removedShape) : null;
  const unchangedMesh = tess(unchangedShape) ?? tess(solidB);

  const safeDel = (s: { delete?: () => void } | null) => {
    try {
      s?.delete?.();
    } catch {
      // ignore
    }
  };
  safeDel(addedShape);
  safeDel(removedShape);
  safeDel(unchangedShape);
  safeDel(solidA);
  safeDel(solidB);

  const deltaVolumeCm3 = Number((volBCm3 - volACm3).toFixed(2));
  const deltaMassGrams = Number(((deltaVolumeCm3 * specB.alloyDensityKgM3) / 1000).toFixed(1));
  const percentChanged = Number(
    (volACm3 > 0 ? ((addedVolumeCm3 + removedVolumeCm3) / volACm3) * 100 : 0).toFixed(1),
  );

  return {
    audit: {
      kernel: 'OpenCASCADE Technology 8.0 (3D Boolean Diff)',
      revALabel: `${specA.partNumber} (Rev A Baseline)`,
      revBLabel: `${specB.partNumber} (Rev B Current)`,
      volACm3,
      volBCm3,
      addedVolumeCm3,
      removedVolumeCm3,
      deltaVolumeCm3,
      deltaMassGrams,
      percentChanged,
      hasGeometryChange: addedVolumeCm3 > 0.005 || removedVolumeCm3 > 0.005,
      buildTimeMs: Math.round(performance.now() - t0),
    },
    addedMesh,
    removedMesh,
    unchangedMesh,
  };
}


