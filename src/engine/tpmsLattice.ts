import { getFeatureMap } from './constraintSolver';
import type { OcctTessellatedMesh } from './occtTypes';
import type { ExtractedBlueprintSpec, ToleranceEnvelope } from './types';

export type TpmsSurfaceType = 'GYROID' | 'SCHWARZ_D' | 'SCHWARZ_P';

export interface TpmsConfig {
  surfaceType: TpmsSurfaceType;
  cellSizeMm: number; // Unit cell wavelength L (mm)
  wallThicknessMm: number; // Implicit sheet wall thickness (mm)
  resolution?: number; // Grid cells per axis (default 20)
}

export interface TpmsLatticeMetrics {
  surfaceType: TpmsSurfaceType;
  cellSizeMm: number;
  wallThicknessMm: number;
  triangleCount: number;
  relativeDensityPct: number;
  porosityPct: number;
  massSavingsPct: number;
  heatTransferMultiplier: number;
  latticeSurfaceAreaCm2: number;
  latticeMassGrams: number;
  boundingEnvelopeMm: [number, number, number];
}

export interface TpmsLatticeResult {
  /** Interleaved XYZ positions in mm (native OCCT Z-up coordinate system) */
  vertices: Float32Array;
  /** Per-vertex unit normals */
  normals: Float32Array;
  metrics: TpmsLatticeMetrics;
}

// 6 tetrahedra decomposing a single unit voxel cube [0..7]
// Cube corner indices:
// 0:(0,0,0), 1:(1,0,0), 2:(1,1,0), 3:(0,1,0),
// 4:(0,0,1), 5:(1,0,1), 6:(1,1,1), 7:(0,1,1)
const CUBE_TETS: readonly [number, number, number, number][] = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
];

const CORNER_OFFSETS: readonly [number, number, number][] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];

function evalTpmsRaw(type: TpmsSurfaceType, kx: number, ky: number, kz: number): number {
  if (type === 'GYROID') {
    return (
      Math.sin(kx) * Math.cos(ky) +
      Math.sin(ky) * Math.cos(kz) +
      Math.sin(kz) * Math.cos(kx)
    );
  }
  if (type === 'SCHWARZ_D') {
    const sx = Math.sin(kx);
    const sy = Math.sin(ky);
    const sz = Math.sin(kz);
    const cx = Math.cos(kx);
    const cy = Math.cos(ky);
    const cz = Math.cos(kz);
    return sx * sy * sz + sx * cy * cz + cx * sy * cz + cx * cy * sz;
  }
  // SCHWARZ_P
  return Math.cos(kx) + Math.cos(ky) + Math.cos(kz);
}

/**
 * Generates a 3D Hybrid B-Rep + Implicit SDF TPMS Lattice mesh (visual & STL infill preview)
 * using Marching Tetrahedra aligned to the exact OCCT mesh center and axial Z bounds.
 */
export function buildTpmsLatticeMesh(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope,
  config: TpmsConfig,
  occtBboxMm?: [number, number, number] | null,
  occtMesh?: OcctTessellatedMesh | null,
): TpmsLatticeResult {
  const f = getFeatureMap(spec, envelope);
  const shroudOd = f.shroud_od ?? f.flange_od ?? 64;
  const hubBore = f.hub_bore ?? 14;
  const axialLen = f.axial_length ?? 46;

  // Derive exact center & Z bounds from actual OCCT mesh when available
  let centerX = 0;
  let centerY = 0;
  let centerZ = 0;
  let meshDx = occtBboxMm ? Math.max(12, occtBboxMm[0]) : shroudOd;
  let meshDy = occtBboxMm ? Math.max(12, occtBboxMm[1]) : shroudOd;
  let meshDz = occtBboxMm ? Math.max(8, occtBboxMm[2]) : axialLen;

  if (occtMesh && occtMesh.vertices.length >= 9) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const v = occtMesh.vertices;
    for (let i = 0; i < v.length; i += 3) {
      if (v[i] < x0) x0 = v[i];
      if (v[i] > x1) x1 = v[i];
      if (v[i + 1] < y0) y0 = v[i + 1];
      if (v[i + 1] > y1) y1 = v[i + 1];
      if (v[i + 2] < z0) z0 = v[i + 2];
      if (v[i + 2] > z1) z1 = v[i + 2];
    }
    if (Number.isFinite(x0) && x1 > x0) {
      centerX = (x0 + x1) / 2;
      centerY = (y0 + y1) / 2;
      centerZ = (z0 + z1) / 2;
      meshDx = Math.max(8, x1 - x0);
      meshDy = Math.max(8, y1 - y0);
      meshDz = Math.max(6, z1 - z0);
    }
  }

  const rOuter = Math.max(6, Math.min(shroudOd * 0.46, Math.min(meshDx, meshDy) * 0.42));
  const rInner = Math.max(2.5, Math.min(rOuter * 0.56, hubBore * 0.52));
  const halfH = Math.max(4.0, meshDz * 0.44);

  const cellSize = Math.max(
    4,
    Math.min(24, Number.isFinite(config.cellSizeMm) ? config.cellSizeMm : 10),
  );
  const wallT = Math.max(
    0.6,
    Math.min(cellSize * 0.35, Number.isFinite(config.wallThicknessMm) ? config.wallThicknessMm : 1.2),
  );
  const k = (2 * Math.PI) / cellSize;

  const gradScale = config.surfaceType === 'SCHWARZ_P' ? 1.15 : 1.35;
  const isoThreshold = Math.min(1.15, Math.max(0.18, 0.5 * wallT * gradScale * k));

  const resXY = Math.max(
    14,
    Math.min(26, Number.isFinite(config.resolution) ? (config.resolution as number) : 20),
  );
  const resZ = Math.max(10, Math.min(22, Math.round(resXY * Math.min(1.1, halfH / rOuter + 0.35))));

  const nx = resXY + 1;
  const ny = resXY + 1;
  const nz = resZ + 1;

  const pad = 1.06;
  const minX = centerX - rOuter * pad;
  const maxX = centerX + rOuter * pad;
  const minY = centerY - rOuter * pad;
  const maxY = centerY + rOuter * pad;
  const minZ = centerZ - halfH * pad;
  const maxZ = centerZ + halfH * pad;

  const dx = (maxX - minX) / resXY;
  const dy = (maxY - minY) / resXY;
  const dz = (maxZ - minZ) / resZ;

  // Evaluate scalar field: <= 0 is INSIDE the TPMS solid wall AND inside annular cavity
  const field = new Float32Array(nx * ny * nz);
  let insideVoxels = 0;
  let cavityVoxels = 0;

  const idx = (ix: number, iy: number, iz: number) => (iz * ny + iy) * nx + ix;

  for (let iz = 0; iz < nz; iz++) {
    const z = minZ + iz * dz;
    const sdfZ = Math.abs(z - centerZ) - halfH;
    for (let iy = 0; iy < ny; iy++) {
      const y = minY + iy * dy;
      for (let ix = 0; ix < nx; ix++) {
        const x = minX + ix * dx;
        const r = Math.hypot(x - centerX, y - centerY);
        const sdfOuter = r - rOuter;
        const sdfInner = rInner - r;
        const sdfCavity = Math.max(sdfOuter, sdfInner, sdfZ);

        if (sdfCavity <= 0) cavityVoxels++;

        const phi = evalTpmsRaw(config.surfaceType, k * x, k * y, k * z);
        const sdfTpms = (Math.abs(phi) - isoThreshold) / (gradScale * k);
        const val = Math.max(sdfTpms, sdfCavity);
        field[idx(ix, iy, iz)] = val;

        if (val <= 0) insideVoxels++;
      }
    }
  }

  const posOut: number[] = [];
  const normOut: number[] = [];
  let totalAreaMm2 = 0;

  const cornerPos: [number, number, number][] = new Array(8);
  const cornerVal = new Float32Array(8);

  const interp = (
    p1: [number, number, number],
    p2: [number, number, number],
    v1: number,
    v2: number,
  ): [number, number, number] => {
    const denom = v2 - v1;
    const t = Math.abs(denom) < 1e-8 ? 0.5 : Math.max(0, Math.min(1, -v1 / denom));
    return [
      p1[0] + t * (p2[0] - p1[0]),
      p1[1] + t * (p2[1] - p1[1]),
      p1[2] + t * (p2[2] - p1[2]),
    ];
  };

  const pushTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
  ) => {
    // Native OCCT / Three.js viewport orientation: Z is the part's revolve/axial centerline
    const ax = a[0], ay = a[1], az = a[2];
    const bx = b[0], by = b[1], bz = b[2];
    const cx = c[0], cy = c[1], cz = c[2];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nxv = uy * vz - uz * vy;
    const nyv = uz * vx - ux * vz;
    const nzv = ux * vy - uy * vx;
    const len = Math.hypot(nxv, nyv, nzv);
    if (len < 1e-7) return;
    totalAreaMm2 += 0.5 * len;

    const inv = 1 / len;
    const fnx = nxv * inv, fny = nyv * inv, fnz = nzv * inv;

    posOut.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normOut.push(fnx, fny, fnz, fnx, fny, fnz, fnx, fny, fnz);
  };

  for (let iz = 0; iz < resZ; iz++) {
    const z0 = minZ + iz * dz;
    for (let iy = 0; iy < resXY; iy++) {
      const y0 = minY + iy * dy;
      for (let ix = 0; ix < resXY; ix++) {
        const x0 = minX + ix * dx;

        let allPos = true;
        let allNeg = true;
        for (let c = 0; c < 8; c++) {
          const [ox, oy, oz] = CORNER_OFFSETS[c];
          const v = field[idx(ix + ox, iy + oy, iz + oz)];
          cornerVal[c] = v;
          if (v <= 0) allPos = false;
          if (v > 0) allNeg = false;
          cornerPos[c] = [x0 + ox * dx, y0 + oy * dy, z0 + oz * dz];
        }
        if (allPos || allNeg) continue;

        for (let t = 0; t < 6; t++) {
          const tet = CUBE_TETS[t];
          const inside: number[] = [];
          const outside: number[] = [];
          for (let kIdx = 0; kIdx < 4; kIdx++) {
            const ci = tet[kIdx];
            if (cornerVal[ci] <= 0) inside.push(ci);
            else outside.push(ci);
          }

          if (inside.length === 1 && outside.length === 3) {
            const i0 = inside[0];
            const p0 = interp(cornerPos[i0], cornerPos[outside[0]], cornerVal[i0], cornerVal[outside[0]]);
            const p1 = interp(cornerPos[i0], cornerPos[outside[1]], cornerVal[i0], cornerVal[outside[1]]);
            const p2 = interp(cornerPos[i0], cornerPos[outside[2]], cornerVal[i0], cornerVal[outside[2]]);
            pushTri(p0, p1, p2);
          } else if (inside.length === 3 && outside.length === 1) {
            const o0 = outside[0];
            const p0 = interp(cornerPos[o0], cornerPos[inside[0]], cornerVal[o0], cornerVal[inside[0]]);
            const p1 = interp(cornerPos[o0], cornerPos[inside[1]], cornerVal[o0], cornerVal[inside[1]]);
            const p2 = interp(cornerPos[o0], cornerPos[inside[2]], cornerVal[o0], cornerVal[inside[2]]);
            pushTri(p0, p2, p1);
          } else if (inside.length === 2 && outside.length === 2) {
            const i0 = inside[0], i1 = inside[1];
            const o0 = outside[0], o1 = outside[1];
            const p00 = interp(cornerPos[i0], cornerPos[o0], cornerVal[i0], cornerVal[o0]);
            const p01 = interp(cornerPos[i0], cornerPos[o1], cornerVal[i0], cornerVal[o1]);
            const p10 = interp(cornerPos[i1], cornerPos[o0], cornerVal[i1], cornerVal[o0]);
            const p11 = interp(cornerPos[i1], cornerPos[o1], cornerVal[i1], cornerVal[o1]);
            pushTri(p00, p01, p11);
            pushTri(p00, p11, p10);
          }
        }
      }
    }
  }

  const cavityVolCm3 = (Math.PI * (rOuter ** 2 - rInner ** 2) * (halfH * 2)) / 1000;
  const relDensity =
    cavityVoxels > 0 ? Math.max(0.12, Math.min(0.75, insideVoxels / cavityVoxels)) : 0.28;
  const relativeDensityPct = Number((relDensity * 100).toFixed(1));
  const porosityPct = Number((100 - relativeDensityPct).toFixed(1));
  const massSavingsPct = Number(Math.max(15, Math.min(82, porosityPct * 0.85)).toFixed(1));
  const latticeMassGrams = Number(
    (cavityVolCm3 * relDensity * (spec.alloyDensityKgM3 / 1000)).toFixed(1),
  );
  const baselineSurfaceCm2 =
    (2 * Math.PI * (rOuter + rInner) * (halfH * 2)) / 100;
  const latticeSurfaceAreaCm2 = Number((totalAreaMm2 / 100).toFixed(1));
  const heatTransferMultiplier = Number(
    Math.max(1.4, Math.min(8.5, latticeSurfaceAreaCm2 / Math.max(8, baselineSurfaceCm2))).toFixed(2),
  );

  return {
    vertices: new Float32Array(posOut),
    normals: new Float32Array(normOut),
    metrics: {
      surfaceType: config.surfaceType,
      cellSizeMm: cellSize,
      wallThicknessMm: wallT,
      triangleCount: Math.floor(posOut.length / 9),
      relativeDensityPct,
      porosityPct,
      massSavingsPct,
      heatTransferMultiplier,
      latticeSurfaceAreaCm2,
      latticeMassGrams,
      boundingEnvelopeMm: [
        Number((rOuter * 2).toFixed(1)),
        Number((rOuter * 2).toFixed(1)),
        Number((halfH * 2).toFixed(1)),
      ],
    },
  };
}

/**
 * Exports a generated TPMS implicit gyroid/diamond/primitive lattice mesh
 * to standard ASCII STL ready for LPBF metal additive slicers.
 */
export function generateTpmsAsciiStl(
  lattice: TpmsLatticeResult,
  solidName: string,
): string {
  const safeName = solidName.replace(/[^A-Za-z0-9_-]/g, '_');
  const lines: string[] = [`solid ${safeName}_TPMS_${lattice.metrics.surfaceType}`];
  const v = lattice.vertices;
  const n = lattice.normals;
  const triCount = Math.floor(v.length / 9);
  for (let t = 0; t < triCount; t++) {
    const b = t * 9;
    lines.push(
      `  facet normal ${n[b].toFixed(5)} ${n[b + 1].toFixed(5)} ${n[b + 2].toFixed(5)}`,
    );
    lines.push('    outer loop');
    lines.push(
      `      vertex ${v[b].toFixed(4)} ${v[b + 1].toFixed(4)} ${v[b + 2].toFixed(4)}`,
    );
    lines.push(
      `      vertex ${v[b + 3].toFixed(4)} ${v[b + 4].toFixed(4)} ${v[b + 5].toFixed(4)}`,
    );
    lines.push(
      `      vertex ${v[b + 6].toFixed(4)} ${v[b + 7].toFixed(4)} ${v[b + 8].toFixed(4)}`,
    );
    lines.push('    endloop');
    lines.push('  endfacet');
  }
  lines.push(`endsolid ${safeName}_TPMS_${lattice.metrics.surfaceType}`);
  return lines.join('\n') + '\n';
}
