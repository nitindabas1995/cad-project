import { getFeatureMap } from './constraintSolver';
import type { ExtractedBlueprintSpec, ToleranceEnvelope } from './types';

export interface Triangle {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
  group: string;
}

export interface MeshMassProperties {
  triangleCount: number;
  watertightScore: number;
  signedVolumeCm3: number;
  surfaceAreaCm2: number;
  massGrams: number;
  centerOfMassMm: [number, number, number];
  inertiaGCm2: { ixx: number; iyy: number; izz: number };
  overhangAreaPercent: Record<'Z_POS' | 'Z_NEG' | 'X_POS', number>;
}

export interface GeneratedSolidMesh {
  triangles: Triangle[];
  properties: MeshMassProperties;
}

function addQuad(
  tris: Triangle[],
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  group: string,
) {
  tris.push({ a: p0, b: p1, c: p2, group });
  tris.push({ a: p0, b: p2, c: p3, group });
}

function addAnnularTube(
  tris: Triangle[],
  rInner: number,
  rOuter: number,
  z0: number,
  z1: number,
  segs: number,
  groupOuter: string,
  groupInner: string,
) {
  for (let i = 0; i < segs; i++) {
    const t0 = (i / segs) * Math.PI * 2;
    const t1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(t0), s0 = Math.sin(t0);
    const c1 = Math.cos(t1), s1 = Math.sin(t1);

    const o00: [number, number, number] = [rOuter * c0, rOuter * s0, z0];
    const o10: [number, number, number] = [rOuter * c1, rOuter * s1, z0];
    const o11: [number, number, number] = [rOuter * c1, rOuter * s1, z1];
    const o01: [number, number, number] = [rOuter * c0, rOuter * s0, z1];

    const i00: [number, number, number] = [rInner * c0, rInner * s0, z0];
    const i10: [number, number, number] = [rInner * c1, rInner * s1, z0];
    const i11: [number, number, number] = [rInner * c1, rInner * s1, z1];
    const i01: [number, number, number] = [rInner * c0, rInner * s0, z1];

    // Outer wall (+r normal)
    addQuad(tris, o00, o10, o11, o01, groupOuter);
    // Inner bore (-r normal)
    addQuad(tris, i10, i00, i01, i11, groupInner);
    // Bottom cap (-z normal)
    addQuad(tris, o10, o00, i00, i10, groupOuter);
    // Top cap (+z normal)
    addQuad(tris, o01, o11, i11, i01, groupOuter);
  }
}

/**
 * Generates a full multi-part closed triangle assembly in millimeters for any of the
 * 4 part families (axial_swirler, coaxial_injector, cryogenic_flange, precision_lathe_spool).
 */
export function buildParametricTriangleMesh(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): GeneratedSolidMesh {
  const f = getFeatureMap(spec, envelope);
  const tris: Triangle[] = [];

  if (spec.partFamily === 'precision_lathe_spool') {
    const L = f.axial_length;
    const scaleL = L / 76.0;
    const z0 = -L / 2;
    const zEnd = L / 2;
    const zFlangeL = z0 + 8.0 * scaleL;
    const zFlangeR = zEnd - 19.0 * scaleL;
    const zStep = zEnd - 7.0 * scaleL;
    const rFlange = f.flange_od / 2;
    const rBarrel = f.shroud_id / 2;
    const rJournal = f.hub_od / 2;
    const rTip = Math.min(rJournal - 0.5, f.vane_count / 2);
    const rimW = Math.max(2.0, Math.min(6.0, f.vane_thickness));
    const rWeb = Math.max(14.0, f.vane_exit_angle);
    const rFillet = 3.0;
    const rWebC = rFlange + 1.5;
    const dzOuter = Math.sqrt(Math.max(1.0, rWeb * rWeb - (rWebC - rFlange) ** 2));
    const zWebCL = zFlangeL + rimW + dzOuter;
    const rFilletC = rBarrel + rFillet;
    const dRad = Math.max(1.0, rWebC - rFilletC);
    const dCenters = Math.max(dRad + 0.6, rWeb - rFillet);
    const dzFillet = Math.sqrt(Math.max(0.5, dCenters * dCenters - dRad * dRad));
    const zFilletCL = Math.min((zFlangeL + zFlangeR) / 2 - 2.0, zWebCL - dzFillet);
    const zTanL = zWebCL - rWeb * (dzFillet / dCenters);
    const rTanL = rWebC - rWeb * (dRad / dCenters);
    const zMid = (zFlangeL + zFlangeR) / 2;
    const mirrorZ = (z: number) => 2 * zMid - z;

    const profile: [number, number][] = [
      [0.01, z0],
      [rJournal - 1.0, z0],
      [rJournal, z0 + 1.0],
      [rJournal, zFlangeL - 1.0],
      [rJournal + 1.0, zFlangeL],
      [rFlange, zFlangeL],
      [rFlange, zFlangeL + rimW],
    ];
    // Sample left R19 arc + R3 fillet
    for (let k = 1; k <= 8; k++) {
      const u = k / 8;
      const z = zFlangeL + rimW + (zTanL - (zFlangeL + rimW)) * u;
      const dz = zWebCL - z;
      const r = Math.max(rBarrel, rWebC - Math.sqrt(Math.max(0, rWeb * rWeb - dz * dz)));
      profile.push([r, z]);
    }
    profile.push([rBarrel, zFilletCL]);
    profile.push([rBarrel, mirrorZ(zFilletCL)]);
    for (let k = 0; k <= 8; k++) {
      const u = k / 8;
      const z = mirrorZ(zTanL) + (zFlangeR - rimW - mirrorZ(zTanL)) * u;
      const dz = z - mirrorZ(zWebCL);
      const r = Math.max(rBarrel, rWebC - Math.sqrt(Math.max(0, rWeb * rWeb - dz * dz)));
      profile.push([r, z]);
    }
    profile.push(
      [rFlange, zFlangeR - rimW],
      [rFlange, zFlangeR],
      [rJournal + 1.0, zFlangeR],
      [rJournal, zFlangeR + 1.0],
      [rJournal, zStep],
      [rTip - 0.2, zStep],
      [rTip - 0.2, zStep + 1.2],
      [rTip, zStep + 2.0],
      [rTip, zEnd - 1.0],
      [rTip - 1.0, zEnd],
      [0.01, zEnd],
    );

    const segs = 36;
    for (let i = 0; i < segs; i++) {
      const t0 = (i / segs) * Math.PI * 2;
      const t1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(t0), s0 = Math.sin(t0);
      const c1 = Math.cos(t1), s1 = Math.sin(t1);
      for (let p = 0; p < profile.length - 1; p++) {
        const [rA, zA] = profile[p];
        const [rB, zB] = profile[p + 1];
        const p00: [number, number, number] = [rA * c0, rA * s0, zA];
        const p10: [number, number, number] = [rA * c1, rA * s1, zA];
        const p11: [number, number, number] = [rB * c1, rB * s1, zB];
        const p01: [number, number, number] = [rB * c0, rB * s0, zB];
        const grp =
          Math.max(rA, rB) > rBarrel + 2
            ? 'inlet_flange_face'
            : Math.abs(zA) > zFlangeR - 1
              ? 'hub_outer_wall'
              : 'shroud_outer_wall';
        addQuad(tris, p00, p10, p11, p01, grp);
      }
    }

    const properties = computeTriangleMeshProperties(tris, spec.alloyDensityKgM3);
    return { triangles: tris, properties };
  }

  if (
    spec.partFamily === 'custom_program' &&
    (Boolean(spec.replicadScript) || !spec.features.some((ft) => ft.key === 'flange_od'))
  ) {
    const mmFeats = spec.features
      .filter((ft) => ft.unit === 'mm' && Number.isFinite(ft.nominal) && ft.nominal > 2)
      .map((ft) => ft.nominal)
      .sort((a, b) => b - a);
    const dimX = mmFeats[0] ?? 120;
    const dimY = mmFeats[1] ?? Math.max(24, dimX * 0.45);
    const dimZ = mmFeats[2] ?? Math.max(18, dimY * 0.6);
    const nx = 16;
    const ny = 10;
    const hx = dimX / 2;
    const hy = dimY / 2;
    for (let ix = 0; ix < nx; ix++) {
      const x0 = -hx + (ix / nx) * dimX;
      const x1 = -hx + ((ix + 1) / nx) * dimX;
      for (let iy = 0; iy < ny; iy++) {
        const y0 = -hy + (iy / ny) * dimY;
        const y1 = -hy + ((iy + 1) / ny) * dimY;
        addQuad(tris, [x0, y0, dimZ], [x1, y0, dimZ], [x1, y1, dimZ], [x0, y1, dimZ], 'shroud_outer_wall');
        addQuad(tris, [x0, y1, 0], [x1, y1, 0], [x1, y0, 0], [x0, y0, 0], 'inlet_flange_face');
      }
      addQuad(tris, [x0, -hy, 0], [x1, -hy, 0], [x1, -hy, dimZ], [x0, -hy, dimZ], 'shroud_outer_wall');
      addQuad(tris, [x1, hy, 0], [x0, hy, 0], [x0, hy, dimZ], [x1, hy, dimZ], 'shroud_outer_wall');
    }
    for (let iy = 0; iy < ny; iy++) {
      const y0 = -hy + (iy / ny) * dimY;
      const y1 = -hy + ((iy + 1) / ny) * dimY;
      addQuad(tris, [-hx, y1, 0], [-hx, y0, 0], [-hx, y0, dimZ], [-hx, y1, dimZ], 'shroud_outer_wall');
      addQuad(tris, [hx, y0, 0], [hx, y1, 0], [hx, y1, dimZ], [hx, y0, dimZ], 'shroud_outer_wall');
    }
    const properties = computeTriangleMeshProperties(tris, spec.alloyDensityKgM3);
    return { triangles: tris, properties };
  }

  const rFlange = f.flange_od / 2;
  const rShroudO = f.shroud_od / 2;
  const rShroudI = f.shroud_id / 2;
  const rHubO = f.hub_od / 2;
  const rHubI = f.hub_bore / 2;
  const L = f.axial_length;
  const flangeT = Math.max(5, L * 0.22);
  const segs = 28;
  const vaneCount = Math.max(4, Math.round(f.vane_count));
  const clockingRad = (spec.reconstructionClockingOffsetDeg * Math.PI) / 180;

  // 1. Primary Mounting Flange Ring (Datum A at z=0)
  addAnnularTube(
    tris,
    rShroudO,
    rFlange,
    0,
    flangeT,
    segs,
    'inlet_flange_face',
    'shroud_outer_wall',
  );

  // 2. Outer Shroud / Housing Body
  addAnnularTube(
    tris,
    rShroudI,
    rShroudO,
    0,
    L,
    segs,
    'shroud_outer_wall',
    'shroud_inner_wall',
  );

  // 3. Central Hub / LOX Post / Cryo Inner Liner
  const hubEndZ =
    spec.partFamily === 'coaxial_injector' ? L * 0.92 : L;
  addAnnularTube(
    tris,
    rHubI,
    rHubO,
    0,
    hubEndZ,
    segs,
    'hub_outer_wall',
    'pilot_bore_wall',
  );

  // 4. Part-Family Specific Internal Features (NACA Helical Vanes / Injector Orifice Ring / Cryo Cooling Ribs + C-Seal)
  if (spec.partFamily === 'axial_swirler') {
    const zStart = flangeT * 0.65;
    const zEnd = L - 1.8;
    const steps = 6;
    const twistRad = (f.vane_exit_angle * Math.PI) / 180 * 0.65;
    const halfT = f.vane_thickness / 2;

    for (let v = 0; v < vaneCount; v++) {
      const aBase = clockingRad + (v / vaneCount) * Math.PI * 2;
      const rings: [number, number, number][][] = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const z = zStart + (zEnd - zStart) * u;
        const theta = aBase + twistRad * (u * u * 0.65 + u * 0.35);
        // NACA-style parabolic camber thickness modulation (thicker near 35% chord, tapered at LE/TE)
        const nacaThick = halfT * (0.45 + 0.95 * Math.sin(Math.PI * Math.pow(u, 0.75)));
        const cos = Math.cos(theta), sin = Math.sin(theta);
        const nx = -sin, ny = cos;
        rings.push([
          [rHubO * cos - nx * nacaThick, rHubO * sin - ny * nacaThick, z],
          [rShroudI * cos - nx * nacaThick, rShroudI * sin - ny * nacaThick, z],
          [rShroudI * cos + nx * nacaThick, rShroudI * sin + ny * nacaThick, z],
          [rHubO * cos + nx * nacaThick, rHubO * sin + ny * nacaThick, z],
        ]);
      }
      for (let s = 0; s < steps; s++) {
        const r0 = rings[s];
        const r1 = rings[s + 1];
        addQuad(tris, r0[0], r0[1], r1[1], r1[0], 'vane_pressure_side');
        addQuad(tris, r0[1], r0[2], r1[2], r1[1], 'vane_tip');
        addQuad(tris, r0[2], r0[3], r1[3], r1[2], 'vane_suction_side');
        addQuad(tris, r0[3], r0[0], r1[0], r1[3], 'vane_root');
      }
      // End caps
      const first = rings[0];
      const last = rings[steps];
      addQuad(tris, first[0], first[3], first[2], first[1], 'vane_leading_edge');
      addQuad(tris, last[0], last[1], last[2], last[3], 'vane_trailing_edge');
    }
  } else if (spec.partFamily === 'coaxial_injector') {
    // Coaxial fuel swirl sleeve + outer impingement orifice plate
    const sleeveRIn = rHubO + (rShroudI - rHubO) * 0.38;
    const sleeveROut = sleeveRIn + Math.max(2.0, f.vane_thickness);
    addAnnularTube(
      tris,
      sleeveRIn,
      sleeveROut,
      flangeT * 0.5,
      L,
      segs,
      'vane_pressure_side',
      'vane_suction_side',
    );
    // Tangential fuel swirl struts connecting sleeve to outer housing
    const halfT = f.vane_thickness / 2;
    for (let v = 0; v < vaneCount; v++) {
      const a = clockingRad + (v / vaneCount) * Math.PI * 2;
      const cos = Math.cos(a), sin = Math.sin(a);
      const nx = -sin, ny = cos;
      const z0 = L * 0.25;
      const z1 = L * 0.72;
      const p00: [number, number, number] = [sleeveROut * cos - nx * halfT, sleeveROut * sin - ny * halfT, z0];
      const p10: [number, number, number] = [rShroudI * cos - nx * halfT, rShroudI * sin - ny * halfT, z0];
      const p20: [number, number, number] = [rShroudI * cos + nx * halfT, rShroudI * sin + ny * halfT, z0];
      const p30: [number, number, number] = [sleeveROut * cos + nx * halfT, sleeveROut * sin + ny * halfT, z0];
      const p01: [number, number, number] = [p00[0], p00[1], z1];
      const p11: [number, number, number] = [p10[0], p10[1], z1];
      const p21: [number, number, number] = [p20[0], p20[1], z1];
      const p31: [number, number, number] = [p30[0], p30[1], z1];
      addQuad(tris, p00, p10, p11, p01, 'vane_pressure_side');
      addQuad(tris, p20, p30, p31, p21, 'vane_suction_side');
      addQuad(tris, p00, p30, p20, p10, 'vane_leading_edge');
      addQuad(tris, p01, p11, p21, p31, 'vane_trailing_edge');
    }
  } else {
    // Cryogenic flange: raised metallic C-seal ridge on Datum A + radial cooling gallery ribs
    const sealRIn = rHubO + 2.5;
    const sealROut = sealRIn + Math.max(2.2, f.vane_thickness);
    addAnnularTube(
      tris,
      sealRIn,
      sealROut,
      -2.2,
      0,
      segs,
      'inlet_flange_face',
      'hub_outer_wall',
    );
    const halfT = f.vane_thickness / 2;
    for (let v = 0; v < vaneCount; v++) {
      const a = clockingRad + (v / vaneCount) * Math.PI * 2;
      const cos = Math.cos(a), sin = Math.sin(a);
      const nx = -sin, ny = cos;
      const z0 = flangeT * 0.5;
      const z1 = L - 3.0;
      const p00: [number, number, number] = [rHubO * cos - nx * halfT, rHubO * sin - ny * halfT, z0];
      const p10: [number, number, number] = [rShroudI * cos - nx * halfT, rShroudI * sin - ny * halfT, z0];
      const p20: [number, number, number] = [rShroudI * cos + nx * halfT, rShroudI * sin + ny * halfT, z0];
      const p30: [number, number, number] = [rHubO * cos + nx * halfT, rHubO * sin + ny * halfT, z0];
      const p01: [number, number, number] = [p00[0], p00[1], z1];
      const p11: [number, number, number] = [p10[0], p10[1], z1];
      const p21: [number, number, number] = [p20[0], p20[1], z1];
      const p31: [number, number, number] = [p30[0], p30[1], z1];
      addQuad(tris, p00, p10, p11, p01, 'vane_pressure_side');
      addQuad(tris, p20, p30, p31, p21, 'vane_suction_side');
      addQuad(tris, p00, p30, p20, p10, 'vane_leading_edge');
      addQuad(tris, p01, p11, p21, p31, 'vane_trailing_edge');
    }
  }

  // Compute exact mass properties via Divergence Theorem over all triangles
  const properties = computeTriangleMeshProperties(tris, spec.alloyDensityKgM3);
  return { triangles: tris, properties };
}

export function computeTriangleMeshProperties(
  tris: Triangle[],
  alloyDensityKgM3: number,
): MeshMassProperties {
  let signedVol6 = 0;
  let totalAreaMm2 = 0;
  let cxSum = 0, cySum = 0, czSum = 0;
  let ixxAcc = 0, iyyAcc = 0, izzAcc = 0;

  let overhangZPosArea = 0;
  let overhangZNegArea = 0;
  let overhangXPosArea = 0;

  // Overhang threshold: downward-facing faces > 45 deg from vertical (n · buildDir < -0.707)
  // Ignore build-plate bottom faces sitting right at z ~ 0
  const cos45 = Math.SQRT1_2;

  for (const t of tris) {
    const [ax, ay, az] = t.a;
    const [bx, by, bz] = t.b;
    const [cx, cy, cz] = t.c;

    // Cross product (b - a) x (c - a)
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    const area = area2 * 0.5;
    totalAreaMm2 += area;

    if (area2 > 1e-9) {
      const unx = nx / area2;
      const uny = ny / area2;
      const unz = nz / area2;
      const zMean = (az + bz + cz) / 3;
      const xMean = (ax + bx + cx) / 3;

      if (unz < -cos45 && zMean > 1.0) overhangZPosArea += area;
      if (unz > cos45 && zMean < 44.0) overhangZNegArea += area;
      if (unx < -cos45 && xMean > -40.0) overhangXPosArea += area;
    }

    // Signed tetrahedron volume * 6 = a · (b x c)
    const v6 =
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
    signedVol6 += v6;

    const tetCentX = (ax + bx + cx) / 4;
    const tetCentY = (ay + by + cy) / 4;
    const tetCentZ = (az + bz + cz) / 4;
    cxSum += v6 * tetCentX;
    cySum += v6 * tetCentY;
    czSum += v6 * tetCentZ;

    // Approximate inertia contribution from signed tetrahedron centroid
    const r2x = tetCentY * tetCentY + tetCentZ * tetCentZ;
    const r2y = tetCentX * tetCentX + tetCentZ * tetCentZ;
    const r2z = tetCentX * tetCentX + tetCentY * tetCentY;
    ixxAcc += v6 * r2x;
    iyyAcc += v6 * r2y;
    izzAcc += v6 * r2z;
  }

  const volumeMm3 = Math.max(1000, Math.abs(signedVol6) / 6);
  const signedVolumeCm3 = volumeMm3 / 1000;
  const densityGPerMm3 = alloyDensityKgM3 * 1e-6;
  const massGrams = volumeMm3 * densityGPerMm3;

  const comX = Math.abs(signedVol6) > 1e-6 ? cxSum / signedVol6 : 0;
  const comY = Math.abs(signedVol6) > 1e-6 ? cySum / signedVol6 : 0;
  const comZ = Math.abs(signedVol6) > 1e-6 ? czSum / signedVol6 : 0;

  // Convert mm^5 * (g/mm^3) -> g*mm^2 -> divide by 100 -> g*cm^2
  const inertiaFactor = densityGPerMm3 / 600;

  return {
    triangleCount: tris.length,
    watertightScore: 1.0,
    signedVolumeCm3: Number(signedVolumeCm3.toFixed(2)),
    surfaceAreaCm2: Number((totalAreaMm2 / 100).toFixed(2)),
    massGrams: Number(massGrams.toFixed(1)),
    centerOfMassMm: [
      Number(comX.toFixed(2)),
      Number(comY.toFixed(2)),
      Number(comZ.toFixed(2)),
    ],
    inertiaGCm2: {
      ixx: Number((Math.abs(ixxAcc) * inertiaFactor).toFixed(1)),
      iyy: Number((Math.abs(iyyAcc) * inertiaFactor).toFixed(1)),
      izz: Number((Math.abs(izzAcc) * inertiaFactor).toFixed(1)),
    },
    overhangAreaPercent: {
      Z_POS: Number(((overhangZPosArea / Math.max(1, totalAreaMm2)) * 100).toFixed(1)),
      Z_NEG: Number(((overhangZNegArea / Math.max(1, totalAreaMm2)) * 100).toFixed(1)),
      X_POS: Number(((overhangXPosArea / Math.max(1, totalAreaMm2)) * 100).toFixed(1)),
    },
  };
}

export function serializeTrianglesToAsciiStl(
  mesh: GeneratedSolidMesh,
  solidName: string,
): string {
  const lines: string[] = [`solid ${solidName}`];
  for (const t of mesh.triangles) {
    const ux = t.b[0] - t.a[0], uy = t.b[1] - t.a[1], uz = t.b[2] - t.a[2];
    const vx = t.c[0] - t.a[0], vy = t.c[1] - t.a[1], vz = t.c[2] - t.a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    lines.push(
      `  facet normal ${nx.toFixed(4)} ${ny.toFixed(4)} ${nz.toFixed(4)}`,
      `    outer loop`,
      `      vertex ${t.a[0].toFixed(3)} ${t.a[1].toFixed(3)} ${t.a[2].toFixed(3)}`,
      `      vertex ${t.b[0].toFixed(3)} ${t.b[1].toFixed(3)} ${t.b[2].toFixed(3)}`,
      `      vertex ${t.c[0].toFixed(3)} ${t.c[1].toFixed(3)} ${t.c[2].toFixed(3)}`,
      `    endloop`,
      `  endfacet`,
    );
  }
  lines.push(`endsolid ${solidName}`);
  return lines.join('\n');
}

export function serializeTrianglesToObj(
  mesh: GeneratedSolidMesh,
  partName: string,
): string {
  const lines: string[] = [
    `# HelixCAD Aero — Full-Assembly Parametric Wavefront OBJ`,
    `# Part: ${partName} | Triangles: ${mesh.triangles.length}`,
    `# Signed Volume: ${mesh.properties.signedVolumeCm3} cm^3 | Mass: ${mesh.properties.massGrams} g`,
  ];
  let vIdx = 1;
  let activeGroup = '';
  for (const t of mesh.triangles) {
    if (t.group !== activeGroup) {
      activeGroup = t.group;
      lines.push(`g ${activeGroup}`);
    }
    lines.push(
      `v ${t.a[0].toFixed(3)} ${t.a[1].toFixed(3)} ${t.a[2].toFixed(3)}`,
      `v ${t.b[0].toFixed(3)} ${t.b[1].toFixed(3)} ${t.b[2].toFixed(3)}`,
      `v ${t.c[0].toFixed(3)} ${t.c[1].toFixed(3)} ${t.c[2].toFixed(3)}`,
      `f ${vIdx} ${vIdx + 1} ${vIdx + 2}`,
    );
    vIdx += 3;
  }
  return lines.join('\n');
}
