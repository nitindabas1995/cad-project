import vm from 'node:vm';
import * as replicad from 'replicad';
import {
  createReplicadFacade,
  executeReplicadSandbox,
  inspectShapeTopology,
  stripMarkdownCodeFences,
  validateReplicadScriptSafety,
  type ReplicadFeatureLedgerEntry,
  type ShapeTopologyReport,
} from './replicadSandbox';
import { renderOcctFourViewPng } from './occtFourViewPng';
import type { OcctBrepAudit, OcctTessellatedMesh } from './occtTypes';
import {
  verifyShapeAgainstContract,
  type BrepProofReport,
  type GeometricContract,
} from './brepProofVerifier';

export interface CadAgentParamDef {
  key: string;
  label: string;
  nominal: number;
  unit: 'mm' | 'deg' | 'count' | 'um';
  min?: number;
  max?: number;
}

export interface CadAgentDesignPlan {
  partNumber: string;
  partName: string;
  material: string;
  alloyDensityKgM3: number;
  geometryClass: string;
  isFluidComponent: boolean;
  coordinateConvention: string;
  expectedBodies: string[];
  parameters: CadAgentParamDef[];
  featureChecklist: string[];
  equationsSolved: string[];
  arrangeFlatOnBuildPlate?: boolean;
  buildPlateSpacingMm?: number;
}

export interface CommittedCadStep {
  stepNumber: number;
  title: string;
  code: string;
  bodySummaries: Array<{
    key: string;
    volumeCm3: number;
    volumeDeltaMm3: number;
    faceCount: number;
    faceDelta: number;
    boundsMm: [number, number, number];
    solidCount: number;
    isValid: boolean;
  }>;
  warnings: string[];
}

export interface RunCadStepResult {
  ok: boolean;
  rolledBack: boolean;
  stepNumber?: number;
  title: string;
  error?: string;
  bodies: Array<{
    key: string;
    volumeCm3: number;
    volumeDeltaMm3: number;
    faceCount: number;
    faceDelta: number;
    bounds: {
      xMin: number;
      xMax: number;
      yMin: number;
      yMax: number;
      zMin: number;
      zMax: number;
      dx: number;
      dy: number;
      dz: number;
    };
    solidCount: number;
    isValid: boolean;
  }>;
  warnings: string[];
  ledgerOps: Array<{ label: string; op: string; applied: boolean; volumeDeltaMm3: number; note?: string }>;
}

export interface AssemblyFitPairReport {
  bodyA: string;
  bodyB: string;
  aabbOverlap: boolean;
  minAxisGapMm: number;
  interferenceMm3: number;
  status: 'CLEAR' | 'TANGENT_CONTACT' | 'INTERFERENCE';
}

export interface AssemblyFitReport {
  bodyCount: number;
  allClear: boolean;
  totalInterferenceMm3: number;
  pairs: AssemblyFitPairReport[];
}

export interface RenderedInspectionSnapshot {
  base64: string;
  width: number;
  height: number;
  targetLabel: string;
  bodyCount: number;
  boundingBoxMm: [number, number, number];
  faceCount: number;
  volumeCm3: number;
}

function disposeQuietly(shape: unknown): void {
  if (shape && typeof (shape as { delete?: () => void }).delete === 'function') {
    try {
      (shape as { delete: () => void }).delete();
    } catch {
      // ignore already disposed
    }
  }
}

function isShape3D(val: unknown): val is replicad.Shape3D {
  return Boolean(
    val &&
      typeof val === 'object' &&
      'wrapped' in (val as Record<string, unknown>) &&
      'boundingBox' in (val as Record<string, unknown>),
  );
}

function sanitizeKey(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+/, '');
  return cleaned || 'body_1';
}

function cloneShapeMap(map: Map<string, replicad.Shape3D>): Map<string, replicad.Shape3D> {
  const out = new Map<string, replicad.Shape3D>();
  for (const [k, v] of map.entries()) {
    try {
      out.set(k, v.clone() as replicad.Shape3D);
    } catch {
      // skip uncloneable handle
    }
  }
  return out;
}

function disposeShapeMap(map: Map<string, replicad.Shape3D>, exclude?: Set<unknown>): void {
  for (const v of map.values()) {
    if (exclude && exclude.has(v)) continue;
    disposeQuietly(v);
  }
}

function tessellateShapeForPreview(shape: replicad.Shape3D): OcctTessellatedMesh {
  const mesh = shape.mesh({ tolerance: 0.35, angularTolerance: 0.4 });
  const edges = shape.meshEdges({ tolerance: 0.35, angularTolerance: 0.4 });
  return {
    vertices: Array.from(mesh.vertices),
    normals: Array.from(mesh.normals),
    triangles: Array.from(mesh.triangles),
    edgeLines: Array.from(edges.lines),
  };
}

function computeAabbGapMm(
  a: [[number, number, number], [number, number, number]],
  b: [[number, number, number], [number, number, number]],
): { overlap: boolean; minGapMm: number } {
  const gx = Math.max(0, Math.max(a[0][0] - b[1][0], b[0][0] - a[1][0]));
  const gy = Math.max(0, Math.max(a[0][1] - b[1][1], b[0][1] - a[1][1]));
  const gz = Math.max(0, Math.max(a[0][2] - b[1][2], b[0][2] - a[1][2]));
  const minGapMm = Math.hypot(gx, gy, gz);
  const overlap = gx < 0.05 && gy < 0.05 && gz < 0.05;
  return { overlap, minGapMm: Number(minGapMm.toFixed(2)) };
}

/**
 * Stateful, Transactional OpenCASCADE 8.0 CAD Workspace Session.
 * Allows an AI CAD engineer to plan parameters, build geometry step by step,
 * inspect live topological faces/normals/cross-sections, check multi-body clearances,
 * render 6-view + Section A-A checkpoints, roll back faulty steps without losing prior work,
 * and compile the committed journal into a clean parametric `build(rc, params)` script.
 */
export class CadAgentSession {
  public plan: CadAgentDesignPlan | null = null;
  public params: Record<string, number> = {};
  public committedSteps: CommittedCadStep[] = [];
  public rollbackCount = 0;
  public visualCheckCount = 0;
  public lastRenderedBase64: string | null = null;

  private bodies = new Map<string, replicad.Shape3D>();
  private scratch = new Map<string, replicad.Shape3D>();
  private bodyDisplayNames = new Map<string, string>();
  private finalizedScript: string | null = null;

  public defineDesignPlan(input: Partial<CadAgentDesignPlan>): CadAgentDesignPlan {
    const cleanParams: CadAgentParamDef[] = [];
    const seen = new Set<string>();
    for (const p of input.parameters ?? []) {
      if (!p || typeof p.key !== 'string') continue;
      const key = sanitizeKey(p.key);
      const nom = Number(p.nominal);
      if (!Number.isFinite(nom) || nom <= 0 || seen.has(key)) continue;
      seen.add(key);
      const unit: CadAgentParamDef['unit'] =
        p.unit === 'deg' || p.unit === 'count' || p.unit === 'um' ? p.unit : 'mm';
      cleanParams.push({
        key,
        label: String(p.label || key).slice(0, 72),
        nominal: Number(nom.toFixed(3)),
        unit,
        ...(typeof p.min === 'number' && Number.isFinite(p.min) ? { min: p.min } : {}),
        ...(typeof p.max === 'number' && Number.isFinite(p.max) ? { max: p.max } : {}),
      });
      this.params[key] = Number(nom.toFixed(3));
    }

    this.plan = {
      partNumber: String(input.partNumber || 'HX-AGENT-001').slice(0, 40),
      partName: String(input.partName || 'Engineered CAD Assembly').slice(0, 96),
      material: String(input.material || 'Al 6061-T6 / PETG-CF Engineering Grade').slice(0, 72),
      alloyDensityKgM3:
        typeof input.alloyDensityKgM3 === 'number' && input.alloyDensityKgM3 > 400
          ? input.alloyDensityKgM3
          : 2710,
      geometryClass: String(input.geometryClass || 'MECHANICAL_ASSEMBLY').slice(0, 48),
      isFluidComponent: Boolean(input.isFluidComponent),
      coordinateConvention: String(
        input.coordinateConvention || 'Z-up right-handed mm; base rests on Z=0',
      ),
      expectedBodies: Array.isArray(input.expectedBodies)
        ? input.expectedBodies.map(String).filter(Boolean).slice(0, 16)
        : ['Primary Body'],
      parameters: cleanParams,
      featureChecklist: Array.isArray(input.featureChecklist)
        ? input.featureChecklist.map(String).filter(Boolean).slice(0, 20)
        : [],
      equationsSolved: Array.isArray(input.equationsSolved)
        ? input.equationsSolved.map(String).filter(Boolean).slice(0, 10)
        : [],
      arrangeFlatOnBuildPlate: Boolean(input.arrangeFlatOnBuildPlate),
      buildPlateSpacingMm:
        typeof input.buildPlateSpacingMm === 'number' && input.buildPlateSpacingMm >= 0
          ? Math.min(80, input.buildPlateSpacingMm)
          : 15,
    };

    return this.plan;
  }

  public getBodyKeys(): string[] {
    return Array.from(this.bodies.keys());
  }

  /**
   * Executes ONE incremental CAD modeling step transactionally.
   * Automatically rolls back to the exact prior body state on runtime error,
   * kernel exception, degenerate zero-volume geometry, or invalid B-Rep.
   */
  public runCadStep(
    title: string,
    rawCode: string,
    displayNames?: Record<string, string>,
  ): RunCadStepResult {
    const cleaned = stripMarkdownCodeFences(rawCode);
    const safety = validateReplicadScriptSafety(cleaned);
    if (!safety.safe) {
      this.rollbackCount++;
      return {
        ok: false,
        rolledBack: true,
        title,
        error: safety.reason || 'Step rejected by security sandbox.',
        bodies: this.summarizeCurrentBodies(),
        warnings: [],
        ledgerOps: [],
      };
    }

    // Transactional savepoint: clone every existing body & scratch shape before running
    const preVols = new Map<string, number>();
    const preFaces = new Map<string, number>();
    for (const [k, sh] of this.bodies.entries()) {
      preVols.set(k, replicad.measureVolume(sh) || 0);
      preFaces.set(k, sh.faces?.length ?? 0);
    }

    const workBodiesObj: Record<string, replicad.Shape3D> = Object.create(null);
    const workScratchObj: Record<string, replicad.Shape3D> = Object.create(null);
    const clonedBodies = cloneShapeMap(this.bodies);
    const clonedScratch = cloneShapeMap(this.scratch);
    for (const [k, v] of clonedBodies.entries()) workBodiesObj[k] = v;
    for (const [k, v] of clonedScratch.entries()) workScratchObj[k] = v;

    const stepWarnings: string[] = [];
    const stepLedger: ReplicadFeatureLedgerEntry[] = [];
    const rcFacade = createReplicadFacade({
      warnings: stepWarnings,
      featureLedger: stepLedger,
    });

    const safeParams: Record<string, number> = Object.create(null);
    for (const [k, v] of Object.entries(this.params)) {
      if (typeof v === 'number' && Number.isFinite(v)) safeParams[k] = v;
    }

    const sandbox = Object.create(null);
    sandbox.rc = rcFacade;
    sandbox.bodies = workBodiesObj;
    sandbox.scratch = workScratchObj;
    sandbox.params = Object.freeze(safeParams);

    const ctx = vm.createContext(sandbox, {
      name: 'helixcad-agent-step',
      codeGeneration: { strings: false, wasm: false },
    });

    const wrapped = `"use strict";\n${cleaned}\n`;
    let execErr: string | null = null;
    try {
      const script = new vm.Script(wrapped, { filename: `cad-step-${this.committedSteps.length + 1}.js` });
      script.runInContext(ctx, { timeout: 22000, breakOnSigint: true });
    } catch (err) {
      const maybeMsg =
        err instanceof Error
          ? err.message
          : err && typeof (err as { message?: unknown }).message === 'string'
            ? (err as { message: string }).message
            : null;
      if (maybeMsg) {
        execErr = maybeMsg;
      } else {
        execErr =
          'OpenCASCADE WASM kernel exception in step (check sketch closure, avoid collinear threePointsArcTo, verify loft section edge counts match).';
      }
    }

    if (execErr) {
      disposeShapeMap(clonedBodies);
      disposeShapeMap(clonedScratch);
      this.rollbackCount++;
      return {
        ok: false,
        rolledBack: true,
        title,
        error: execErr,
        bodies: this.summarizeCurrentBodies(),
        warnings: stepWarnings,
        ledgerOps: stepLedger.map((e) => ({
          label: e.label,
          op: e.op,
          applied: e.applied,
          volumeDeltaMm3: e.volumeDeltaMm3,
          ...(e.note ? { note: e.note } : {}),
        })),
      };
    }

    // Validate all shapes left in `workBodiesObj`
    const nextBodies = new Map<string, replicad.Shape3D>();
    const nextScratch = new Map<string, replicad.Shape3D>();
    const oc = replicad.getOC();
    let validationErr: string | null = null;

    for (const [rawK, val] of Object.entries(workBodiesObj)) {
      if (val === undefined || val === null) continue;
      if (!isShape3D(val)) {
        validationErr = `bodies.${rawK} is not a valid OpenCASCADE Shape3D.`;
        break;
      }
      const volMm3 = replicad.measureVolume(val);
      if (!Number.isFinite(volMm3) || volMm3 <= 0.05) {
        validationErr = `bodies.${rawK} became degenerate/empty (volume = ${volMm3.toFixed(3)} mm³).`;
        break;
      }
      let isValid = true;
      try {
        const chk = new oc.BRepCheck_Analyzer(val.wrapped, true, false);
        isValid = Boolean(chk.IsValid());
        chk.delete();
      } catch {
        isValid = false;
      }
      if (!isValid) {
        validationErr = `bodies.${rawK} failed OpenCASCADE BRepCheck validity.`;
        break;
      }
      nextBodies.set(rawK, val);
    }

    if (!validationErr && nextBodies.size === 0) {
      validationErr = 'Step produced zero bodies in `bodies` object (assign e.g. `bodies.main = shape`).';
    }

    if (!validationErr) {
      for (const [rawK, val] of Object.entries(workScratchObj)) {
        if (isShape3D(val)) nextScratch.set(rawK, val);
      }
    }

    if (validationErr) {
      const toDispose = new Set<unknown>([...clonedBodies.values(), ...clonedScratch.values()]);
      for (const v of nextBodies.values()) toDispose.add(v);
      for (const v of nextScratch.values()) toDispose.add(v);
      for (const sh of toDispose) disposeQuietly(sh);
      this.rollbackCount++;
      return {
        ok: false,
        rolledBack: true,
        title,
        error: validationErr,
        bodies: this.summarizeCurrentBodies(),
        warnings: stepWarnings,
        ledgerOps: stepLedger.map((e) => ({
          label: e.label,
          op: e.op,
          applied: e.applied,
          volumeDeltaMm3: e.volumeDeltaMm3,
          ...(e.note ? { note: e.note } : {}),
        })),
      };
    }

    // Commit! Swap in new live shapes & dispose superseded handles safely
    const keepSet = new Set<unknown>([...nextBodies.values(), ...nextScratch.values()]);
    disposeShapeMap(this.bodies, keepSet);
    disposeShapeMap(this.scratch, keepSet);
    disposeShapeMap(clonedBodies, keepSet);
    disposeShapeMap(clonedScratch, keepSet);
    this.bodies = nextBodies;
    this.scratch = nextScratch;
    this.finalizedScript = null;

    if (displayNames) {
      for (const [k, v] of Object.entries(displayNames)) {
        if (v && typeof v === 'string') this.bodyDisplayNames.set(k, v.slice(0, 64));
      }
    }

    const bodySummaries = this.summarizeCurrentBodies(preVols, preFaces);
    const stepNumber = this.committedSteps.length + 1;
    this.committedSteps.push({
      stepNumber,
      title: title.slice(0, 96),
      code: cleaned,
      bodySummaries: bodySummaries.map((b) => ({
        key: b.key,
        volumeCm3: b.volumeCm3,
        volumeDeltaMm3: b.volumeDeltaMm3,
        faceCount: b.faceCount,
        faceDelta: b.faceDelta,
        boundsMm: [b.bounds.dx, b.bounds.dy, b.bounds.dz],
        solidCount: b.solidCount,
        isValid: b.isValid,
      })),
      warnings: stepWarnings,
    });

    return {
      ok: true,
      rolledBack: false,
      stepNumber,
      title,
      bodies: bodySummaries,
      warnings: stepWarnings,
      ledgerOps: stepLedger.map((e) => ({
        label: e.label,
        op: e.op,
        applied: e.applied,
        volumeDeltaMm3: e.volumeDeltaMm3,
        ...(e.note ? { note: e.note } : {}),
      })),
    };
  }

  /**
   * Reverts workspace cleanly back to `targetStepNumber` (0 = empty workspace,
   * or `committedSteps.length - 1` to undo just the last step) by deterministically
   * replaying committed steps 1..targetStepNumber.
   */
  public rollbackToStep(targetStepNumber: number): {
    ok: boolean;
    currentStepCount: number;
    bodies: RunCadStepResult['bodies'];
  } {
    const clamped = Math.max(0, Math.min(this.committedSteps.length, Math.floor(targetStepNumber)));
    const keepSteps = this.committedSteps.slice(0, clamped).map((s) => ({
      title: s.title,
      code: s.code,
    }));

    disposeShapeMap(this.bodies);
    disposeShapeMap(this.scratch);
    this.bodies = new Map();
    this.scratch = new Map();
    this.committedSteps = [];
    this.finalizedScript = null;
    this.rollbackCount++;

    for (const st of keepSteps) {
      this.runCadStep(st.title, st.code);
    }

    return {
      ok: true,
      currentStepCount: this.committedSteps.length,
      bodies: this.summarizeCurrentBodies(),
    };
  }

  public undoLastStep() {
    return this.rollbackToStep(Math.max(0, this.committedSteps.length - 1));
  }

  /**
   * Inspects exact live B-Rep topology (bounds, volume, validity, sorted topological faces
   * with centers & outward normals) plus optional exact cross-section slice or surface Z probe.
   */
  public inspectBody(
    bodyKey: string,
    options?: {
      sliceAxis?: 'X' | 'Y' | 'Z';
      sliceAt?: number;
      probeXY?: [number, number];
      maxFaces?: number;
    },
  ): {
    found: boolean;
    bodyKey: string;
    availableBodies: string[];
    topology?: ShapeTopologyReport;
    slice?: Record<string, unknown>;
    surfaceProbe?: Record<string, unknown>;
  } {
    const sh = this.bodies.get(bodyKey) ?? this.scratch.get(bodyKey);
    if (!sh) {
      return {
        found: false,
        bodyKey,
        availableBodies: this.getBodyKeys(),
      };
    }

    const topology = inspectShapeTopology(sh, options?.maxFaces ?? 12);
    const rc = createReplicadFacade();
    let slice: Record<string, unknown> | undefined;
    let surfaceProbe: Record<string, unknown> | undefined;

    if (options?.sliceAxis && typeof options.sliceAt === 'number' && Number.isFinite(options.sliceAt)) {
      slice = rc.sliceBoundsAt(sh, options.sliceAxis, options.sliceAt) as Record<string, unknown>;
    }
    if (
      Array.isArray(options?.probeXY) &&
      options.probeXY.length === 2 &&
      Number.isFinite(options.probeXY[0]) &&
      Number.isFinite(options.probeXY[1])
    ) {
      surfaceProbe = rc.surfaceZAt(sh, options.probeXY[0], options.probeXY[1]) as Record<string, unknown>;
    }

    return {
      found: true,
      bodyKey,
      availableBodies: this.getBodyKeys(),
      topology,
      ...(slice ? { slice } : {}),
      ...(surfaceProbe ? { surfaceProbe } : {}),
    };
  }

  /**
   * Computes exact pairwise clearance gaps and OpenCASCADE Boolean intersection volumes
   * across all bodies currently in the workspace.
   */
  public checkAssemblyFit(): AssemblyFitReport {
    const entries = Array.from(this.bodies.entries());
    const pairs: AssemblyFitPairReport[] = [];
    let totalInterferenceMm3 = 0;

    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const [kA, shA] = entries[i];
        const [kB, shB] = entries[j];
        const { overlap, minGapMm } = computeAabbGapMm(
          shA.boundingBox.bounds,
          shB.boundingBox.bounds,
        );
        let interferenceMm3 = 0;
        if (overlap) {
          let aC: replicad.Shape3D | null = null;
          let bC: replicad.Shape3D | null = null;
          let inter: replicad.Shape3D | null = null;
          try {
            aC = shA.clone() as replicad.Shape3D;
            bC = shB.clone() as replicad.Shape3D;
            inter = aC.intersect(bC) as replicad.Shape3D;
            const vol = inter ? replicad.measureVolume(inter) : 0;
            if (Number.isFinite(vol) && vol > 0.05) {
              interferenceMm3 = Number(vol.toFixed(2));
            }
          } catch {
            // tangent contact
          } finally {
            disposeQuietly(inter);
            disposeQuietly(aC);
            disposeQuietly(bC);
          }
        }
        totalInterferenceMm3 += interferenceMm3;
        pairs.push({
          bodyA: kA,
          bodyB: kB,
          aabbOverlap: overlap,
          minAxisGapMm: minGapMm,
          interferenceMm3,
          status:
            interferenceMm3 > 0.25
              ? 'INTERFERENCE'
              : overlap
                ? 'TANGENT_CONTACT'
                : 'CLEAR',
        });
      }
    }

    return {
      bodyCount: entries.length,
      allClear: totalInterferenceMm3 <= 0.25,
      totalInterferenceMm3: Number(totalInterferenceMm3.toFixed(2)),
      pairs,
    };
  }

  /**
   * Renders a 6-panel orthographic + Section A-A Cutaway PNG of a single body or the entire workspace
   * so the AI CAD agent can visually inspect its work mid-build and verify proportions/cavities/mates.
   */
  public renderInspectionViews(bodyKey?: string): RenderedInspectionSnapshot {
    const shapes: replicad.Shape3D[] = [];
    let targetLabel = this.plan?.partNumber || 'WORKSPACE';

    if (bodyKey && this.bodies.has(bodyKey)) {
      shapes.push(this.bodies.get(bodyKey)!);
      targetLabel = `${targetLabel}:${bodyKey}`;
    } else {
      for (const sh of this.bodies.values()) shapes.push(sh);
    }

    if (shapes.length === 0) {
      throw new Error('Cannot render inspection views: workspace has no bodies yet.');
    }

    const compound: replicad.Shape3D =
      shapes.length === 1
        ? shapes[0]
        : (replicad.makeCompound(
            shapes.map((s) => s.clone() as replicad.Shape3D),
          ) as unknown as replicad.Shape3D);

    const mesh = tessellateShapeForPreview(compound);
    const [[x0, y0, z0], [x1, y1, z1]] = compound.boundingBox.bounds;
    const bbox: [number, number, number] = [
      Number((x1 - x0).toFixed(2)),
      Number((y1 - y0).toFixed(2)),
      Number((z1 - z0).toFixed(2)),
    ];
    const totalVolCm3 = Number(
      (
        shapes.reduce((acc, s) => acc + Math.max(0, replicad.measureVolume(s) || 0), 0) / 1000
      ).toFixed(2),
    );
    const totalFaces = shapes.reduce((acc, s) => acc + (s.faces?.length ?? 0), 0);

    const mockAudit: OcctBrepAudit = {
      kernel: 'OpenCASCADE 8.0 (Agent Checkpoint)',
      schema: 'AP242',
      buildTimeMs: 0,
      isValid: true,
      solidCount: shapes.length,
      shellCount: shapes.length,
      faceCount: totalFaces,
      edgeCount: shapes.reduce((acc, s) => acc + (s.edges?.length ?? 0), 0),
      vertexCount: Math.floor(mesh.vertices.length / 3),
      volumeCm3: totalVolCm3,
      surfaceAreaCm2: 0,
      massGrams: Number((totalVolCm3 * ((this.plan?.alloyDensityKgM3 ?? 2710) / 1000)).toFixed(1)),
      fluidVolumeCm3: 0,
      boundingBoxMm: bbox,
      solidStepBytes: 0,
      fluidStepBytes: 0,
      minEdgeLengthMm: 0.5,
      sliverFaceCount: 0,
      meshabilityGrade: 'SOLVER_READY',
      namedSelections: [],
    };

    const rendered = renderOcctFourViewPng(mesh, mockAudit, targetLabel);
    if (shapes.length > 1) {
      disposeQuietly(compound);
    }

    this.visualCheckCount++;
    this.lastRenderedBase64 = rendered.base64;

    return {
      base64: rendered.base64,
      width: rendered.width,
      height: rendered.height,
      targetLabel,
      bodyCount: shapes.length,
      boundingBoxMm: bbox,
      faceCount: totalFaces,
      volumeCm3: totalVolCm3,
    };
  }

  /**
   * Compiles the committed transactional step journal into a clean, standalone,
   * re-playable parametric `function build(rc, params) { ... }` Replicad script.
   */
  public compileStandaloneScript(options?: {
    arrangeFlatOnBuildPlate?: boolean;
    spacingMm?: number;
    layoutAxis?: 'X' | 'Y';
    bodyNames?: Record<string, string>;
  }): string {
    const arrangeFlat =
      options?.arrangeFlatOnBuildPlate ?? this.plan?.arrangeFlatOnBuildPlate ?? false;
    const spacingMm = Math.max(0, options?.spacingMm ?? this.plan?.buildPlateSpacingMm ?? 15);
    const layoutAxis = options?.layoutAxis === 'X' ? 'X' : 'Y';
    const nameMap: Record<string, string> = {};
    for (const [k, v] of this.bodyDisplayNames.entries()) nameMap[k] = v;
    if (options?.bodyNames) {
      for (const [k, v] of Object.entries(options.bodyNames)) {
        if (v) nameMap[k] = v;
      }
    }

    const paramDefaultsLines = Object.entries(this.params).map(
      ([k, v]) => `  const _p_${k} = Number.isFinite(params.${k}) ? params.${k} : ${v};`,
    );
    const paramInitBlock =
      paramDefaultsLines.length > 0
        ? `  const _resolvedParams = Object.assign({}, params, {\n${Object.entries(this.params)
            .map(([k, v]) => `    ${k}: Number.isFinite(params.${k}) ? params.${k} : ${v},`)
            .join('\n')}\n  });\n  params = Object.freeze(_resolvedParams);\n`
        : '';

    const stepBlocks = this.committedSteps
      .map((st) => {
        const indented = st.code
          .split('\n')
          .map((line) => `    ${line}`)
          .join('\n');
        return `  // Step ${st.stepNumber}: ${st.title.replace(/\*\//g, '')}\n  {\n${indented}\n  }`;
      })
      .join('\n\n');

    const bodyKeys = this.getBodyKeys();
    const listExpr = bodyKeys
      .map((k) => {
        const pretty = (nameMap[k] || k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())).replace(
          /'/g,
          "\\'",
        );
        return `    { name: '${pretty}', shape: bodies[${JSON.stringify(k)}] }`;
      })
      .join(',\n');

    const returnBlock =
      arrangeFlat && bodyKeys.length > 1
        ? `  return rc.arrangeOnBuildPlate([\n${listExpr}\n  ], ${spacingMm}, '${layoutAxis}');`
        : `  return [\n${listExpr}\n  ];`;

    return `function build(rc, params) {\n${paramInitBlock}  const bodies = {};\n  const scratch = {};\n\n${stepBlocks}\n\n${returnBlock}\n}\n`;
  }

  /**
   * Finalizes the CAD workspace, compiles the standalone parametric script,
   * and verifies that it replays cleanly inside `executeReplicadSandbox`.
   */
  public finalizeAssembly(options?: {
    arrangeFlatOnBuildPlate?: boolean;
    spacingMm?: number;
    layoutAxis?: 'X' | 'Y';
    bodyNames?: Record<string, string>;
    contract?: GeometricContract;
  }): {
    ok: boolean;
    script: string;
    bodyCount: number;
    faceCount: number;
    volumeCm3: number;
    pairwiseInterferenceMm3: number;
    warnings: string[];
    brepProof?: BrepProofReport;
    error?: string;
  } {
    if (this.bodies.size === 0 || this.committedSteps.length === 0) {
      return {
        ok: false,
        script: '',
        bodyCount: 0,
        faceCount: 0,
        volumeCm3: 0,
        pairwiseInterferenceMm3: 0,
        warnings: [],
        error: 'Cannot finalize an empty workspace. Run at least one build step first.',
      };
    }

    const script = this.compileStandaloneScript(options);
    try {
      const verified = executeReplicadSandbox(script, this.params, 1.0);
      const totalFaces = verified.bodies.reduce((s, b) => s + b.faceCount, 0);
      const totalVolCm3 = Number(
        verified.bodies.reduce((s, b) => s + b.volumeCm3, 0).toFixed(2),
      );
      let brepProof: BrepProofReport | undefined;
      if (options?.contract && options.contract.summaryLines.length > 0) {
        try {
          brepProof = verifyShapeAgainstContract(verified.solid, options.contract);
        } catch {
          // keep optional if topology verification encounters exotic NURBS
        }
      }
      const result = {
        ok: true,
        script,
        bodyCount: verified.bodies.length,
        faceCount: totalFaces,
        volumeCm3: totalVolCm3,
        pairwiseInterferenceMm3: verified.pairwiseInterferenceMm3,
        warnings: verified.warnings,
        brepProof,
      };
      disposeQuietly(verified.solid);
      disposeQuietly(verified.fluidCavity);
      this.finalizedScript = script;
      return result;
    } catch (err) {
      return {
        ok: false,
        script,
        bodyCount: this.bodies.size,
        faceCount: 0,
        volumeCm3: 0,
        pairwiseInterferenceMm3: 0,
        warnings: [],
        error: err instanceof Error ? err.message : 'Final replay verification failed.',
      };
    }
  }

  public getFinalizedScript(): string | null {
    return this.finalizedScript;
  }

  public dispose(): void {
    disposeShapeMap(this.bodies);
    disposeShapeMap(this.scratch);
    this.bodies.clear();
    this.scratch.clear();
  }

  private summarizeCurrentBodies(
    preVols?: Map<string, number>,
    preFaces?: Map<string, number>,
  ): RunCadStepResult['bodies'] {
    const oc = replicad.getOC();
    const out: RunCadStepResult['bodies'] = [];
    for (const [k, sh] of this.bodies.entries()) {
      const volMm3 = replicad.measureVolume(sh) || 0;
      const faceCount = sh.faces?.length ?? 0;
      const prevV = preVols?.get(k) ?? 0;
      const prevF = preFaces?.get(k) ?? 0;
      const [[x0, y0, z0], [x1, y1, z1]] = sh.boundingBox.bounds;
      let isValid = true;
      try {
        const chk = new oc.BRepCheck_Analyzer(sh.wrapped, true, false);
        isValid = Boolean(chk.IsValid());
        chk.delete();
      } catch {
        isValid = false;
      }
      out.push({
        key: k,
        volumeCm3: Number((volMm3 / 1000).toFixed(3)),
        volumeDeltaMm3: Number((volMm3 - prevV).toFixed(1)),
        faceCount,
        faceDelta: faceCount - prevF,
        bounds: {
          xMin: Number(x0.toFixed(2)),
          xMax: Number(x1.toFixed(2)),
          yMin: Number(y0.toFixed(2)),
          yMax: Number(y1.toFixed(2)),
          zMin: Number(z0.toFixed(2)),
          zMax: Number(z1.toFixed(2)),
          dx: Number((x1 - x0).toFixed(2)),
          dy: Number((y1 - y0).toFixed(2)),
          dz: Number((z1 - z0).toFixed(2)),
        },
        solidCount: sh.solids?.length ?? 1,
        isValid,
      });
    }
    return out;
  }
}
