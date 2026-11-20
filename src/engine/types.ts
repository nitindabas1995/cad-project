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

export type CadBooleanOp =
  | {
      op: 'cylinder_cut' | 'cylinder_add';
      label: string;
      radiusMm: number;
      lengthMm: number;
      originMm: [number, number, number];
      axis: 'Z' | 'X' | 'Y';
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
    }
  | {
      op: 'box_cut' | 'box_add';
      label: string;
      widthMm: number;
      depthMm: number;
      heightMm: number;
      centerMm: [number, number, number];
      rotationZDeg?: number;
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
    }
  | {
      op: 'chamfer';
      label: string;
      distanceMm: number;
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
  version: '1.0' | '2.0';
  summary: string;
  base:
    | {
        kind: 'revolve';
        start: [number, number];
        segments: CadRevolveSegment[];
      }
    | {
        kind: 'extrude';
        /** Closed 2D polygon vertices [xMm, yMm] in XY plane */
        polygon: [number, number][];
        thicknessMm: number;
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
  /** Optional arbitrary compositional B-Rep CAD program synthesized from vision, DXF, prompt, or PDF paper */
  cadProgram?: CadProgramIR;
  /** Optional engineering equations, paper citations, or AI synthesis notes */
  synthesisNotes?: string[];
  sourceKind: 'BENCHMARK' | 'VISION_EXTRACT' | 'DXF_VECTOR' | 'PROMPT_SYNTHESIS' | 'PAPER_PDF';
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
