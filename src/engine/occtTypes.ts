import type {
  FeatureHistoryConfig,
  FeatureLedgerEntry,
  FeatureStepStatus,
} from './featureHistory';

export type { FeatureHistoryConfig, FeatureLedgerEntry, FeatureStepStatus };

export type BrepFaceGeomType =
  | 'PLANAR'
  | 'CYLINDRICAL'
  | 'CONICAL'
  | 'TOROIDAL'
  | 'SPHERICAL'
  | 'BSPLINE'
  | 'OTHER';

export type CncFaceAccessClass =
  | 'TOP_Z'
  | 'FLIP_NEG_Z'
  | 'SIDE_SETUP'
  | 'DEEP_LD_RISK'
  | 'UNDERCUT_5AXIS';

export interface OcctBrepFaceInfo {
  id: number;
  geomType: BrepFaceGeomType;
  areaMm2: number;
  centerMm: [number, number, number];
  normal: [number, number, number];
  boundsMm: [number, number, number, number, number, number];
  diameterMm?: number;
  isInternalBore?: boolean;
  depthMm?: number;
  bodyName?: string;
  cncAccess: CncFaceAccessClass;
  defaultNamedSelection: string;
  /** Persistent Semantic B-Rep DNA hash surviving face-index renumbering across edits */
  dnaHash?: string;
  semanticRole?: string;
  dnaSnapshot?: {
    dnaHash: string;
    semanticRole: string;
    bodyName: string;
    geomType: BrepFaceGeomType;
    isInternalBore: boolean;
    relCenter: [number, number, number];
    normal: [number, number, number];
    relAreaFrac: number;
    relDiaFrac: number;
  };
}

export interface CncReachabilityAudit {
  recommendedProcess:
    | '3-Axis CNC (1-Setup)'
    | '3-Axis CNC (2-Setup Flip)'
    | '3+2 Indexing CNC'
    | '5-Axis CNC / LPBF AM';
  setupCount: number;
  topAccessiblePct: number;
  multiSetupPct: number;
  deepLdRiskCount: number;
  undercutFaceCount: number;
  maxHoleLdRatio: number;
  estimatedCncCostUsd: number;
  estimatedLpbfCostUsd: number;
  findings: string[];
}

export type ExternalBoundaryKind =
  | 'INLET'
  | 'OUTLET'
  | 'WALL_NO_SLIP'
  | 'FIXED_SUPPORT'
  | 'FORCE_LOAD'
  | 'PRESSURE_LOAD'
  | 'THERMAL_FLUX'
  | 'SYMMETRY'
  | 'CONTACT_PAIR';

export interface SolverBoundaryTag {
  id: string;
  faceId: number;
  patchName: string;
  kind: ExternalBoundaryKind;
  geomType: BrepFaceGeomType;
  areaMm2: number;
  centerMm: [number, number, number];
  normal: [number, number, number];
  magnitude?: number;
  unit?: string;
  /** Semantic B-Rep DNA for persistent topological naming across parametric/morph edits */
  dnaHash?: string;
  dnaSnapshot?: OcctBrepFaceInfo['dnaSnapshot'];
  dnaConfidence?: number;
  rebindCount?: number;
}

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
  /** Per-body breakdown for multi-body assemblies compiled via Replicad Sandbox */
  bodies?: Array<{
    name: string;
    volumeCm3: number;
    faceCount: number;
    boundingBoxMm: [number, number, number];
    isValid: boolean;
  }>;
  /** Pairwise Boolean interference volume across multi-body assemblies (0 = clash-free) */
  pairwiseInterferenceMm3?: number;
  engineMode?: 'OCCT_IR' | 'OCCT_REPLICAD_CODE' | 'OCCT_PARAMETRIC';
  /** Per-feature B-Rep manifestation ledger (exact volume delta + rollback/suppression status per op) */
  featureLedger?: FeatureLedgerEntry[];
  /** Real OpenCASCADE 8.0 analytical B-Rep face catalog for Spatial Copilot & External Solver BC tagging */
  faceCatalog?: OcctBrepFaceInfo[];
  /** Live 3-axis / 5-axis CNC tool reachability & should-cost audit */
  cncReachability?: CncReachabilityAudit;
  /** External CFD/FEM pre-meshing B-Rep topology health & sizing audit (Gmsh/OpenFOAM/CalculiX/ANSYS) */
  mesherReadiness?: import('./meshabilityAudit').ExternalMesherReadinessAudit;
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

export interface OcctClientState {
  status: 'IDLE' | 'COMPILING' | 'READY' | 'ERROR';
  audit: OcctBrepAudit | null;
  solidMesh: OcctTessellatedMesh | null;
  fluidMesh: OcctTessellatedMesh | null;
  bodyMeshes?: OcctNamedBodyMesh[] | null;
  solidStep: string | null;
  fluidStep: string | null;
  error: string | null;
}

export type AssemblyComponentRole =
  | 'PRIMARY'
  | 'MATING_FLANGE'
  | 'GASKET'
  | 'FASTENERS';

export interface OcctAssemblyComponentMesh {
  id: string;
  name: string;
  role: AssemblyComponentRole;
  material: string;
  colorHex: string;
  qty: number;
  volumeCm3: number;
  massGrams: number;
  explodeOffsetMm: [number, number, number];
  mesh: OcctTessellatedMesh;
}

export interface OcctAssemblyAudit {
  kernel: string;
  matingMode?: 'BOLTED_FLANGE' | 'BEARING_HOUSING' | 'FIXTURE_PLATE';
  note?: string;
  mates?: Array<{
    id: string;
    kind: 'COAXIAL' | 'PLANAR_FLUSH' | 'CONCENTRIC_BORE' | 'GEAR_MESH';
    partA: string;
    partB: string;
    datumDesc: string;
    residualMm: number;
    dofRemoved: number;
    satisfied: boolean;
  }>;
  bodyCount: number;
  componentGroups: number;
  totalVolumeCm3: number;
  totalMassGrams: number;
  matingGapMm: number;
  minClearanceMm: number;
  interferenceVolumeMm3: number;
  clashStatus: 'CLASH_FREE' | 'LINE_CONTACT' | 'INTERFERENCE_DETECTED';
  buildTimeMs: number;
  assemblyStepBytes: number;
  bom: Array<{
    id: string;
    name: string;
    role: AssemblyComponentRole;
    qty: number;
    material: string;
    massGrams: number;
  }>;
}

export interface OcctAssemblyClientState {
  status: 'IDLE' | 'COMPILING' | 'READY' | 'ERROR';
  audit: OcctAssemblyAudit | null;
  components: OcctAssemblyComponentMesh[];
  assemblyStep: string | null;
  error: string | null;
}

export interface OcctDiffAudit {
  kernel: string;
  revALabel: string;
  revBLabel: string;
  volACm3: number;
  volBCm3: number;
  addedVolumeCm3: number;
  removedVolumeCm3: number;
  deltaVolumeCm3: number;
  deltaMassGrams: number;
  percentChanged: number;
  hasGeometryChange: boolean;
  buildTimeMs: number;
}

export interface OcctDiffClientState {
  status: 'IDLE' | 'COMPILING' | 'READY' | 'ERROR';
  audit: OcctDiffAudit | null;
  addedMesh: OcctTessellatedMesh | null;
  removedMesh: OcctTessellatedMesh | null;
  unchangedMesh: OcctTessellatedMesh | null;
  error: string | null;
}

export interface StepDecompileSummary {
  fileName: string;
  isValid: boolean;
  faceCount: number;
  planes: number;
  cylinders: number;
  cones: number;
  tori: number;
  bsplines: number;
  detectedBores: number;
  boundingBoxMm: [number, number, number];
  exactVolumeCm3: number;
  reconstructedVolumeCm3: number;
  volumeMatchPercent: number;
  bodyClass: 'REVOLVED_CYLINDRICAL' | 'PRISMATIC_BLOCK';
}

export type ExternalSolverKind =
  | 'ANSYS_MECHANICAL'
  | 'ANSYS_FLUENT'
  | 'CALCULIX'
  | 'COMSOL'
  | 'LS_DYNA'
  | 'OPENFOAM'
  | 'CUSTOM_CSV_VTK';

export type ExternalFieldType =
  | 'VON_MISES_MPA'
  | 'FLOW_SEPARATION_INDEX'
  | 'TEMPERATURE_K'
  | 'PLASTIC_STRAIN_PCT';

export interface ExternalSolverHotspot {
  id: string;
  xMm: number;
  yMm: number;
  zMm: number;
  value: number;
  unit: string;
  severity: 'CRITICAL' | 'WARNING' | 'NOMINAL';
  regionLabel: string;
  /** Exact OpenCASCADE B-Rep face projected from 3D external-solver hotspot coordinates */
  matchedFaceId?: number;
  matchedFaceDna?: string;
  matchedBodyName?: string;
  matchedGeomType?: BrepFaceGeomType;
  distanceToFaceMm?: number;
}

export interface ExternalSolverReport {
  sourceFileName: string;
  solverKind: ExternalSolverKind;
  fieldType: ExternalFieldType;
  fieldLabel: string;
  unit: string;
  nodeCount: number;
  minVal: number;
  meanVal: number;
  maxVal: number;
  allowableLimit: number;
  verdict: 'PASS' | 'REDESIGN_REQUIRED';
  hotspots: ExternalSolverHotspot[];
  /** Number of peak hotspots successfully projected onto exact OCCT B-Rep faces */
  projectedFaceCount?: number;
  redesignAction: {
    summary: string;
    rationale: string;
    targetFeatureKey: string;
    recommendedValue: number;
    copilotInstruction: string;
    projectedFaceId?: number;
    projectedFaceDna?: string;
  };
}

