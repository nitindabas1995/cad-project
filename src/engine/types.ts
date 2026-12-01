import type { DetectedViewRegion } from './drawingViewCropper';
import type { BrepProofReport } from './brepProofVerifier';
export type { DetectedViewRegion, BrepProofReport };

export type PartFamily =
  | 'axial_swirler'
  | 'coaxial_injector'
  | 'cryogenic_flange'
  | 'precision_lathe_spool'
  | 'custom_program';

export interface CadRevolveSegment {
  kind: 'line' | 'arc';
  /** Target [radiusMm, zMm] in the XZ half-plane (radius >= 0) */
  to: [number, number];
  /** Optional intermediate point [radiusMm, zMm] when kind === 'arc' */
  via?: [number, number];
}

export interface CadLoftStation {
  /** Axial Z position of this cross-section station (mm) */
  zMm: number;
  /** Cross-section shape kind */
  shape: 'circle' | 'ellipse' | 'rect' | 'polygon';
  /** Radius in mm (for circle) */
  radiusMm?: number;
  /** Major/minor semi-axes in mm (for ellipse) */
  rxMm?: number;
  ryMm?: number;
  /** Width/height in mm (for rect) */
  widthMm?: number;
  heightMm?: number;
  /** Corner fillet radius in mm (optional for rect) */
  cornerRadiusMm?: number;
  /** Closed polygon vertices [xMm, yMm] (for polygon) */
  polygon?: [number, number][];
  /** Optional rotational twist in degrees around Z axis */
  twistDeg?: number;
}

export type CadMirrorMode = 'NONE' | 'X' | 'Y' | 'Z' | 'XY';

export type CadBooleanOp =
  | {
      op: 'cylinder_cut' | 'cylinder_add';
      label: string;
      radiusMm: number;
      lengthMm: number;
      originMm: [number, number, number];
      axis: 'Z' | 'X' | 'Y';
      mirror?: CadMirrorMode;
    }
  | {
      op: 'bolt_circle_cut';
      label: string;
      count: number;
      bcdDiameterMm: number;
      holeDiameterMm: number;
      zStartMm: number;
      depthMm: number;
      startAngleDeg?: number;
      /** Drilling axis (default 'Z'); when 'X' or 'Y', zStartMm is start coordinate along that axis */
      axis?: 'X' | 'Y' | 'Z';
      /** Optional 3D center offset [x, y, z] for off-origin bolt circles */
      centerMm?: [number, number, number];
    }
  | {
      op: 'polar_boss_array';
      label: string;
      count: number;
      bcdDiameterMm: number;
      bossDiameterMm: number;
      /** Drilling/extrusion axis (default 'Z') */
      axis?: 'X' | 'Y' | 'Z';
      /** Start coordinate along axis */
      axisStartMm: number;
      /** Length of boss along +axis */
      lengthMm: number;
      startAngleDeg?: number;
      /** Optional coaxial bolt hole drilled through each boss */
      holeDiameterMm?: number;
      /** Optional connecting web width back to center barrel (mm) so outer ears never float */
      webWidthMm?: number;
      centerMm?: [number, number, number];
    }
  | {
      op: 'box_cut' | 'box_add';
      label: string;
      widthMm: number;
      depthMm: number;
      heightMm: number;
      centerMm: [number, number, number];
      rotationZDeg?: number;
      mirror?: CadMirrorMode;
    }
  | {
      op: 'extrude_add' | 'extrude_cut';
      label: string;
      /** Sketch plane: 'XY' ([x,y] along +Z), 'XZ' ([x,z] along +Y), or 'YZ' ([y,z] along +X) */
      plane: 'XY' | 'XZ' | 'YZ';
      polygon: [number, number][];
      /** Optional arc-capable 2D contour (when provided, overrides straight-line polygon) */
      start?: [number, number];
      segments?: CadRevolveSegment[];
      offsetMm: number;
      thicknessMm: number;
      mirror?: CadMirrorMode;
    }
  | {
      op: 'revolve_add' | 'revolve_cut';
      label: string;
      /** Revolution axis (default 'Z'); sketch points are [radiusMm, axialMm] */
      axis?: 'X' | 'Y' | 'Z';
      originMm?: [number, number, number];
      start: [number, number];
      segments: CadRevolveSegment[];
      mirror?: CadMirrorMode;
    }
  | {
      op: 'rect_hole_pattern';
      label: string;
      /** Drilling axis along which through/blind holes are cut */
      axis: 'X' | 'Y' | 'Z';
      /** Pattern center [u, v] in plane perpendicular to axis: Z->[x,y], Y->[x,z], X->[y,z] */
      centerUVMm: [number, number];
      countU: number;
      countV: number;
      pitchUMm: number;
      pitchVMm: number;
      holeDiameterMm: number;
      /** Start coordinate along drilling axis */
      axisStartMm: number;
      /** Cut depth along +axis */
      depthMm: number;
      mirror?: CadMirrorMode;
    }
  | {
      op: 'loft_add' | 'loft_cut';
      label: string;
      stations: CadLoftStation[];
      ruled?: boolean;
    }
  | {
      op: 'polar_blade_array';
      label: string;
      mode?: 'add' | 'cut';
      count: number;
      innerRadiusMm: number;
      outerRadiusMm: number;
      zStartMm: number;
      zEndMm: number;
      thicknessMm: number;
      twistDeg?: number;
      startAngleDeg?: number;
    }
  | {
      op: 'fillet';
      label: string;
      radiusMm: number;
      edgeFilter?: 'ALL' | 'BOTTOM_PERIMETER' | 'TOP_PERIMETER' | 'VERTICAL' | 'HORIZONTAL' | 'OUTER';
    }
  | {
      op: 'chamfer';
      label: string;
      distanceMm: number;
      edgeFilter?: 'ALL' | 'BOTTOM_PERIMETER' | 'TOP_PERIMETER' | 'VERTICAL' | 'HORIZONTAL' | 'OUTER';
    }
  | {
      op: 'shell';
      label: string;
      /** Positive wall thickness in mm (hollowed inward) */
      thicknessMm: number;
      /** Which outer axial end face(s) to remove */
      openFace: 'TOP' | 'BOTTOM' | 'BOTH';
    };

export interface CadProgramIR {
  version: '1.0' | '2.0' | '2.5' | '3.0';
  summary: string;
  base:
    | {
        kind: 'revolve';
        /** Revolution axis (default 'Z'); profile points are [radiusMm >= 0, axialMm] */
        axis?: 'X' | 'Y' | 'Z';
        start: [number, number];
        segments: CadRevolveSegment[];
      }
    | {
        kind: 'extrude';
        /** Sketch plane: 'XY' (default, [x,y] along +Z), 'XZ' ([x,z] along +Y), or 'YZ' ([y,z] along +X) */
        plane?: 'XY' | 'XZ' | 'YZ';
        /** Closed 2D polygon vertices [uMm, vMm] in the chosen sketch plane */
        polygon: [number, number][];
        /** Optional arc-capable 2D contour (overrides polygon when present) */
        start?: [number, number];
        segments?: CadRevolveSegment[];
        thicknessMm: number;
        /** Start coordinate along the extrusion axis (+Z for XY, +Y for XZ, +X for YZ) */
        offsetMm?: number;
        zStartMm?: number;
      }
    | {
        kind: 'loft';
        /** Ordered axial cross-section stations along Z (>= 2 stations) */
        stations: CadLoftStation[];
        ruled?: boolean;
      };
  operations: CadBooleanOp[];
  namedSelections?: { name: string; role: 'INLET' | 'OUTLET' | 'WALL' | 'SUPPORT' | 'LOAD' | 'DATUM' }[];
}

export type DraftingStandard = 'ASME_Y14_5_2018' | 'ISO_GPS_1101' | 'GOST_2_308';
export type ProjectionAngle = 'THIRD_ANGLE' | 'FIRST_ANGLE';
export type ToleranceEnvelope = 'NOMINAL' | 'MMC' | 'LMC';
export type FeatureStatus = 'VERIFIED' | 'AMBIGUOUS' | 'CONFLICTING' | 'RESOLVED';

export type GdtSymbol =
  | 'position'
  | 'cylindricity'
  | 'concentricity'
  | 'flatness'
  | 'perpendicularity'
  | 'runout'
  | 'profile_surface';

export interface GdtFrame {
  symbol: GdtSymbol;
  toleranceZone: number;
  diameterPrefix?: boolean;
  materialModifier?: 'M' | 'L' | 'S';
  datums: string[];
}

export interface ParametricFeature {
  id: string;
  key: string;
  label: string;
  unit: 'mm' | 'deg' | 'count' | 'um';
  nominal: number;
  min: number;
  max: number;
  step: number;
  tolPlus: number;
  tolMinus: number;
  /** Whether larger value corresponds to more solid material (for MMC/LMC envelope derivation) */
  materialSense: 'EXTERNAL' | 'INTERNAL' | 'NEUTRAL';
  gdt?: GdtFrame;
  sourceView: 'FRONT' | 'SECTION_A_A' | 'DETAIL_B' | 'TOP';
  /** Normalized [x, y, w, h] box on the blueprint sheet (0..1) */
  bboxNorm: [number, number, number, number];
  confidence: number;
  status: FeatureStatus;
  candidates?: number[];
  reason?: string;
  crossViewDeltaMm?: number;
  semanticFaceTag: string;
}

export interface DatumDefinition {
  id: 'A' | 'B' | 'C';
  type: 'plane' | 'axis';
  feature: string;
  description: string;
}

export interface OperatingConditions {
  fluidMedium: string;
  fluidDensityKgM3: number;
  dynamicViscosityPaS: number;
  inletTempK: number;
  designPressureBar: number;
  massFlowKgS: number;
  targetYPlus: number;
  surfaceRoughnessUm: number;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  featureId: string;
  featureLabel: string;
  previousValue: number;
  resolvedValue: number;
  action: 'AMBIGUITY_RESOLVED' | 'CONFLICT_RESOLVED' | 'AUTO_PATCH_APPLIED' | 'MANUAL_EDIT';
  rationale: string;
  engineer: string;
}

export interface CadAgentTraceItem {
  id: string;
  turn: number;
  kind: 'PLAN' | 'STEP' | 'INSPECT' | 'FIT_CHECK' | 'VISUAL_CHECK' | 'ROLLBACK' | 'FINALIZE' | 'NOTE';
  title: string;
  status: 'OK' | 'WARN' | 'ROLLED_BACK';
  detail: string;
  volumeDeltaMm3?: number;
  faceCount?: number;
  bodyCount?: number;
  timestampMs: number;
}

export interface CadAgentSummaryInfo {
  mode: 'PROMPT_TO_CAD' | 'BLUEPRINT_2D_TO_3D' | 'PAPER_PDF' | 'NEURO_SYMBOLIC_VERIFIED';
  modelUsed: string;
  degradedFallback: boolean;
  turns: number;
  stepsCommitted: number;
  rollbacks: number;
  visualChecks: number;
  fitChecks: number;
  durationMs: number;
}

export interface ExtractedBlueprintSpec {
  schemaVersion: string;
  id: string;
  partNumber: string;
  partName: string;
  partFamily: PartFamily;
  draftingStandard: DraftingStandard;
  projectionAngle: ProjectionAngle;
  units: 'mm';
  material: string;
  alloyDensityKgM3: number;
  revision: string;
  titleBlockNotes: string[];
  datums: DatumDefinition[];
  features: ParametricFeature[];
  operatingConditions: OperatingConditions;
  resolutionAuditLog: AuditLogEntry[];
  /** Simulated initial geometric reconstruction clocking error before Stage 3 closed-loop patch */
  reconstructionClockingOffsetDeg: number;
  /** Optional uploaded image data URL for custom blueprints */
  uploadedImageUrl?: string;
  /** Optional multi-scale orthographic view regions detected on uploaded 2D blueprint */
  detectedViewRegions?: DetectedViewRegion[];
  /** Optional arbitrary compositional B-Rep CAD program synthesized from vision, DXF, prompt, or PDF paper */
  cadProgram?: CadProgramIR;
  /** Optional sandboxed parametric Replicad/OpenCASCADE 8.0 JS script for complex curved/truss/multi-body CAD */
  replicadScript?: string;
  /** Optional complementary wet fluid-domain Replicad script (from Inverse Fluid-First Co-Design) */
  fluidReplicadScript?: string;
  /** Optional explicit numeric parameter overrides passed into Replicad `build(rc, params)` */
  replicadParams?: Record<string, number>;
  /** Optional target manufacturing process (updated by Real-Time Process Morphing Compiler) */
  manufacturingProcess?: string;
  /** Optional extraction/co-design engineering notes */
  extractionNotes?: string[];
  /** Optional metadata for multi-body Replicad code assemblies */
  replicadEngineMeta?: {
    multiBody: boolean;
    bodyNames: string[];
    scriptSummary: string;
  };
  /** Optional engineering equations, paper citations, or AI synthesis notes */
  synthesisNotes?: string[];
  /** Optional tool-calling incremental CAD agent execution trace */
  agentTrace?: CadAgentTraceItem[];
  /** Optional summary metrics from the incremental CAD agent run */
  agentSummary?: CadAgentSummaryInfo;
  /** Optional formal OpenCASCADE 8.0 B-Rep Proof verification scorecard against prompt requirements */
  brepProof?: BrepProofReport;
  /** Optional real 3D kinematic joints for live multi-body mechanism simulation */
  kinematicJoints?: KinematicJointSpec[];
  /** Optional Apex Autonomous Engineering Brain report & competing OCCT tournament variants */
  apexBrain?: ApexBrainReport;
  sourceKind: 'BENCHMARK' | 'VISION_EXTRACT' | 'DXF_VECTOR' | 'PROMPT_SYNTHESIS' | 'PAPER_PDF';
}

export interface KinematicJointSpec {
  bodyName: string;
  kind: 'REVOLUTE' | 'PRISMATIC' | 'FIXED';
  /** World-space pivot point in mm for REVOLUTE joints */
  pivotMm: [number, number, number];
  /** Unit axis for REVOLUTE rotation or unit vector for PRISMATIC stroke */
  axis: [number, number, number];
  /** Angular velocity multiplier relative to driver (e.g. +1.0 driver, -16/28 driven gear) */
  omegaRatio?: number;
  /** Initial phase angle in degrees for conjugate gear tooth meshing */
  phaseOffsetDeg?: number;
  /** Peak stroke distance in mm for PRISMATIC joints */
  strokeMm?: number;
  /** Optional orbital parent center for planetary gear revolution */
  orbitPivotMm?: [number, number, number];
  /** Optional orbital angular ratio around orbitPivotMm (planetary carrier) */
  orbitOmegaRatio?: number;
  /** Human-readable kinematic law */
  lawLabel: string;
}

export interface ApexStandardCitation {
  standard: string;
  designation: string;
  appliedRule: string;
}

export interface ApexAutoRepairNote {
  issue: string;
  before: string;
  after: string;
  physicsBasis: string;
}

export interface ApexDesignCandidateSummary {
  id: 'BASELINE' | 'LIGHTWEIGHT' | 'HIGH_STIFFNESS';
  label: string;
  tagline: string;
  strategyNotes: string[];
  replicadScript: string;
  params: Record<string, number>;
  massGrams: number;
  volumeCm3: number;
  faceCount: number;
  bodyCount: number;
  pairwiseInterferenceMm3: number;
  estimatedFos: number;
  dfmGrade: 'A' | 'B' | 'C';
  engineeringScore: number;
  massDeltaPct: number;
  isWinner: boolean;
  kinematicJoints?: KinematicJointSpec[];
}

export interface ApexBrainReport {
  archetype: string;
  archetypeLabel: string;
  summary: string;
  targetLoadDesc: string;
  targetFos: number;
  alloyName: string;
  yieldMpa: number;
  standardsApplied: ApexStandardCitation[];
  physicsEquations: string[];
  autoRepairs: ApexAutoRepairNote[];
  candidates: ApexDesignCandidateSummary[];
  activeCandidateId: 'BASELINE' | 'LIGHTWEIGHT' | 'HIGH_STIFFNESS';
  totalCompileTimeMs: number;
}

export interface ConstraintRelation {
  id: string;
  expression: string;
  expectedValue: number;
  actualValue: number;
  residualMm: number;
  status: 'SATISFIED' | 'OVER_CONSTRAINED' | 'WARNING';
  involvedKeys: string[];
  description: string;
}

export interface ToleranceStackupResult {
  name: string;
  nominalMm: number;
  worstCasePlusMinusMm: number;
  rssPlusMinusMm: number;
  mmcValueMm: number;
  lmcValueMm: number;
}

export interface ConstraintSolverReport {
  dofStatus: 'FULLY_CONSTRAINED' | 'OVER_CONSTRAINED' | 'UNDER_CONSTRAINED';
  unresolvedAmbiguities: number;
  unresolvedConflicts: number;
  canUnlockCad: boolean;
  relations: ConstraintRelation[];
  stackups: ToleranceStackupResult[];
}

export type MetrologyViewMode = 'FRONT' | 'SECTION_A_A' | 'TOP' | 'HLR_COMPOSITE';

export interface CmmFeatureCheck {
  featureId: string;
  label: string;
  nominal: number;
  measured: number;
  deviation: number;
  toleranceBand: number;
  unit: string;
  gdtSummary: string;
  pass: boolean;
}

export interface AutoPatchProposal {
  id: string;
  offendingFeatureKey: string;
  offendingFeatureLabel: string;
  diagnosis: string;
  currentValue: number;
  proposedValue: number;
  deltaLabel: string;
  predictedIouBefore: number;
  predictedIouAfter: number;
  predictedHausdorffAfterMm: number;
}

export interface MetrologyReport {
  viewMode: MetrologyViewMode;
  silhouetteIou: number;
  sectionEdgeIou: number;
  hausdorffErrorMm: number;
  chamferMeanMm: number;
  clockingDeltaDeg: number;
  iouThreshold: number;
  overallPass: boolean;
  topology: {
    watertight: boolean;
    twoManifold: boolean;
    solidCount: number;
    eulerCharacteristic: number;
    genus: number;
    volumeCm3: number;
    massGrams: number;
    minWallThicknessMm: number;
  };
  cmmChecks: CmmFeatureCheck[];
  autoPatch: AutoPatchProposal | null;
}

export type MeshDensity = 'COARSE' | 'MEDIUM' | 'FINE';

export interface MeshConfig {
  density: MeshDensity;
  boundaryLayers: number;
  growthRate: number;
  targetYPlus: number;
  solverFormat: 'ANSYS' | 'LS_DYNA' | 'COMSOL' | 'OPENFOAM' | 'SU2';
}

export interface SemanticPatch {
  name: string;
  type: 'INLET' | 'OUTLET' | 'WALL' | 'PERIODIC';
  colorHex: string;
  areaMm2: number;
  boundaryCondition: string;
  invariantRule: string;
}

export interface AeroThermalEnvelopeMetrics {
  envelope: ToleranceEnvelope;
  effectiveFlowAreaMm2: number;
  hydraulicDiameterMm: number;
  swirlNumber: number;
  axialVelocityMs: number;
  throatMach: number;
  reynoldsNumber: number;
  pressureDropBar: number;
  dischargeCoeff: number;
  firstCellHeightUm: number;
  estimatedWallTempK: number;
}

export interface MeshQualityMetrics {
  totalCells: number;
  tetCells: number;
  prismCells: number;
  minJacobian: number;
  maxSkewness: number;
  maxAspectRatio: number;
  minOrthoQuality: number;
  gatePassed: boolean;
  qualityHistogram: { bucket: string; percent: number; pass: boolean }[];
}

export interface AeroThermalReport {
  isFlowPart: boolean;
  hasVanes: boolean;
  nominal: AeroThermalEnvelopeMetrics;
  mmc: AeroThermalEnvelopeMetrics;
  lmc: AeroThermalEnvelopeMetrics;
  areaDriftPercent: number;
  swirlDrift: number;
  deltaPDriftBar: number;
  patches: SemanticPatch[];
  mesh: MeshQualityMetrics;
}

export type PipelineStage = 'blueprint' | 'cad' | 'metrology' | 'fluid' | 'export';
