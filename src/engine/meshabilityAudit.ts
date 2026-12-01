/**
 * HelixCAD Aero v15.0 — External-Solver Pre-Meshing Topology Health Auditor
 *
 * Inspects the REAL OpenCASCADE 8.0 analytical B-Rep face catalog and tessellated
 * surface triangulation to detect geometry defects that crash external CFD/FEM meshers
 * (Gmsh, OpenFOAM snappyHexMesh, CalculiX/Netgen, ANSYS Meshing):
 *   1. Sliver B-Rep faces (high bounding-box diagonal² / area aspect ratio)
 *   2. Micro-faces (< 0.15 mm²) that cause extreme cell-count explosions
 *   3. Degenerate / high-aspect-ratio surface triangles (negative Jacobian risk)
 *   4. Extreme feature-size grading ratios across the bounding envelope
 *
 * Also computes solver-ready Gmsh CharacteristicLengthMin/Max, OpenFOAM snappyHexMesh
 * refinement levels, and CalculiX quadratic tet (C3D10) sizing recommendations.
 */

import type {
  OcctBrepFaceInfo,
  OcctTessellatedMesh,
} from './occtTypes';

export interface ExternalMesherReadinessAudit {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  readiness: 'MESHER_READY' | 'NEEDS_DEFEATURING' | 'MESH_RISK';
  totalFaces: number;
  sliverFaceCount: number;
  sliverFaceIds: string[];
  microFaceCount: number;
  microFaceIds: string[];
  triangleCount: number;
  degenerateTriangleCount: number;
  worstTriangleAspectRatio: number;
  featureGradingRatio: number;
  characteristicSpanMm: number;
  recommendedGmshMinMm: number;
  recommendedGmshMaxMm: number;
  recommendedSnappyLevels: [number, number];
  recommendedCalculixElement: 'C3D10' | 'C3D4';
  estimatedExternalVolumeCells: number;
  findings: string[];
}

function triangleMetrics(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): { area: number; aspectRatio: number } {
  const ab = Math.hypot(bx - ax, by - ay, bz - az);
  const bc = Math.hypot(cx - bx, cy - by, cz - bz);
  const ca = Math.hypot(ax - cx, ay - cy, az - cz);
  const maxEdge = Math.max(ab, bc, ca);
  const s = 0.5 * (ab + bc + ca);
  const heronSq = s * (s - ab) * (s - bc) * (s - ca);
  const area = heronSq > 1e-12 ? Math.sqrt(heronSq) : 0;
  if (area <= 1e-8 || maxEdge <= 1e-6) {
    return { area: 0, aspectRatio: 999 };
  }
  // Standard finite-element triangle aspect ratio: R_circum / (2 * r_inscribed) = (a*b*c)/(8*(s-a)*(s-b)*(s-c))
  // Normalized so equilateral triangle = 1.0
  const denom = 8 * (s - ab) * (s - bc) * (s - ca);
  const ar = denom > 1e-12 ? (ab * bc * ca) / denom : 999;
  return { area, aspectRatio: Math.min(999, ar) };
}

export function computeExternalMesherReadiness(params: {
  isValid: boolean;
  boundingBoxMm: [number, number, number];
  volumeCm3: number;
  surfaceAreaCm2: number;
  faceCatalog?: OcctBrepFaceInfo[];
  solidMesh?: OcctTessellatedMesh | null;
}): ExternalMesherReadinessAudit {
  const faces = params.faceCatalog ?? [];
  const [dx, dy, dz] = params.boundingBoxMm;
  const characteristicSpanMm = Math.max(1, Math.hypot(dx, dy, dz));

  const sliverFaceIds: string[] = [];
  const microFaceIds: string[] = [];
  let minFeatureLenMm = characteristicSpanMm;
  let maxFeatureLenMm = 1;

  for (const f of faces) {
    const area = Math.max(0, Number(f.areaMm2) || 0);
    const bdx = f.boundsMm ? Math.abs(f.boundsMm[3] - f.boundsMm[0]) : 0;
    const bdy = f.boundsMm ? Math.abs(f.boundsMm[4] - f.boundsMm[1]) : 0;
    const bdz = f.boundsMm ? Math.abs(f.boundsMm[5] - f.boundsMm[2]) : 0;
    const diag = Math.hypot(bdx, bdy, bdz);
    const faceLabel = `F-${f.id}`;

    if (area < 0.15) {
      microFaceIds.push(faceLabel);
    }
    // For curved/planar faces: a true sliver has large span diagonal relative to area
    // (Exclude full cylindrical/toroidal sleeves where diag is diameter and area = pi*D*h)
    if (area > 0 && diag > 1.5) {
      const shapeFactor = (diag * diag) / area;
      const sliverThreshold = f.geomType === 'PLANAR' ? 55 : 95;
      if (shapeFactor > sliverThreshold) {
        sliverFaceIds.push(faceLabel);
      }
    }

    if (area > 0.25) {
      const equivLen = Math.sqrt(area);
      if (equivLen < minFeatureLenMm) minFeatureLenMm = equivLen;
      if (equivLen > maxFeatureLenMm) maxFeatureLenMm = equivLen;
    }
  }

  let triangleCount = 0;
  let degenerateTriangleCount = 0;
  let worstTriangleAspectRatio = 1.0;

  if (params.solidMesh && params.solidMesh.triangles.length >= 3) {
    const v = params.solidMesh.vertices;
    const t = params.solidMesh.triangles;
    triangleCount = Math.floor(t.length / 3);
    // Sample up to 6000 triangles uniformly for sub-millisecond performance
    const stride = Math.max(1, Math.floor(triangleCount / 6000));
    for (let i = 0; i < triangleCount; i += stride) {
      const i0 = t[i * 3] * 3;
      const i1 = t[i * 3 + 1] * 3;
      const i2 = t[i * 3 + 2] * 3;
      if (i0 + 2 >= v.length || i1 + 2 >= v.length || i2 + 2 >= v.length) continue;
      const m = triangleMetrics(
        v[i0], v[i0 + 1], v[i0 + 2],
        v[i1], v[i1 + 1], v[i1 + 2],
        v[i2], v[i2 + 1], v[i2 + 2],
      );
      if (m.area <= 1e-6 || m.aspectRatio > 60) {
        degenerateTriangleCount += stride;
      }
      if (m.aspectRatio > worstTriangleAspectRatio && m.aspectRatio < 999) {
        worstTriangleAspectRatio = m.aspectRatio;
      }
    }
  }

  const featureGradingRatio = Number(
    (maxFeatureLenMm / Math.max(0.25, minFeatureLenMm)).toFixed(1),
  );

  // Recommended external mesher sizing (Gmsh / snappyHexMesh / CalculiX)
  const recommendedGmshMinMm = Number(
    Math.max(0.25, Math.min(2.5, minFeatureLenMm * 0.45)).toFixed(2),
  );
  const recommendedGmshMaxMm = Number(
    Math.max(recommendedGmshMinMm * 2.5, Math.min(12, characteristicSpanMm / 18)).toFixed(2),
  );
  const snappyMaxLevel = featureGradingRatio > 25 ? 4 : featureGradingRatio > 10 ? 3 : 2;
  const recommendedSnappyLevels: [number, number] = [Math.max(1, snappyMaxLevel - 1), snappyMaxLevel];

  const volMm3 = Math.max(10, params.volumeCm3 * 1000);
  const avgH = 0.5 * (recommendedGmshMinMm + recommendedGmshMaxMm);
  const estimatedExternalVolumeCells = Math.round(
    Math.max(2500, Math.min(4_500_000, volMm3 / (0.118 * Math.pow(avgH, 3)))),
  );

  // Scoring
  let score = 100;
  const findings: string[] = [];

  if (!params.isValid) {
    score -= 45;
    findings.push('CRITICAL: B-Rep shell failed OCCT BRepCheck_Analyzer validity — external meshers may fail watertight volume fill.');
  }
  if (microFaceIds.length > 0) {
    const penalty = Math.min(22, microFaceIds.length * 4);
    score -= penalty;
    findings.push(
      `${microFaceIds.length} micro-face(s) (< 0.15 mm²) detected (${microFaceIds.slice(0, 4).join(', ')}) — enable Gmsh Mesh.ToleranceInitialDelaunay or defeaturing.`,
    );
  }
  if (sliverFaceIds.length > 0) {
    const penalty = Math.min(24, sliverFaceIds.length * 3);
    score -= penalty;
    findings.push(
      `${sliverFaceIds.length} high-aspect sliver face(s) detected (${sliverFaceIds.slice(0, 4).join(', ')}) — use quadratic C3D10 / snappyHexMesh feature edge snapping.`,
    );
  }
  const degenPct = triangleCount > 0 ? (degenerateTriangleCount / triangleCount) * 100 : 0;
  if (degenPct > 1.5) {
    score -= Math.min(18, Math.round(degenPct * 2.5));
    findings.push(
      `${degenPct.toFixed(1)}% high-aspect surface facets (max AR ${worstTriangleAspectRatio.toFixed(1)}) — tighten STEP angular deflection before meshing.`,
    );
  }
  if (featureGradingRatio > 35) {
    score -= 8;
    findings.push(
      `High feature-size grading ratio (${featureGradingRatio}:1) — apply local refinement zones in Gmsh/snappyHexMesh.`,
    );
  }
  if (findings.length === 0) {
    findings.push(
      `Clean watertight B-Rep manifold (${faces.length} faces, 0 slivers, 0 micro-faces). Ready for direct OpenFOAM / CalculiX / ANSYS / Gmsh ingestion.`,
    );
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade: ExternalMesherReadinessAudit['grade'] =
    score >= 90 ? 'A' : score >= 78 ? 'B' : score >= 65 ? 'C' : score >= 50 ? 'D' : 'F';
  const readiness: ExternalMesherReadinessAudit['readiness'] =
    !params.isValid || score < 55
      ? 'MESH_RISK'
      : score < 82
        ? 'NEEDS_DEFEATURING'
        : 'MESHER_READY';

  return {
    score,
    grade,
    readiness,
    totalFaces: faces.length,
    sliverFaceCount: sliverFaceIds.length,
    sliverFaceIds: sliverFaceIds.slice(0, 12),
    microFaceCount: microFaceIds.length,
    microFaceIds: microFaceIds.slice(0, 12),
    triangleCount,
    degenerateTriangleCount,
    worstTriangleAspectRatio: Number(worstTriangleAspectRatio.toFixed(2)),
    featureGradingRatio,
    characteristicSpanMm: Number(characteristicSpanMm.toFixed(2)),
    recommendedGmshMinMm,
    recommendedGmshMaxMm,
    recommendedSnappyLevels,
    recommendedCalculixElement: sliverFaceIds.length > 0 || featureGradingRatio > 12 ? 'C3D10' : 'C3D10',
    estimatedExternalVolumeCells,
    findings,
  };
}
