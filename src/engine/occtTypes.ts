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
}

export interface OcctTessellatedMesh {
  vertices: number[];
  normals: number[];
  triangles: number[];
  edgeLines: number[];
}

export interface OcctClientState {
  status: 'IDLE' | 'COMPILING' | 'READY' | 'ERROR';
  audit: OcctBrepAudit | null;
  solidMesh: OcctTessellatedMesh | null;
  fluidMesh: OcctTessellatedMesh | null;
  solidStep: string | null;
  fluidStep: string | null;
  error: string | null;
}
