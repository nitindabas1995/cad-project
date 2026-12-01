import { getFeatureMap } from './constraintSolver';
import { buildParametricTriangleMesh } from './meshBuilder';
import type { ExtractedBlueprintSpec, ToleranceEnvelope } from './types';

export type BuildAxis = 'Z_POS' | 'Z_NEG' | 'X_POS';

export interface StructuralThermalFeaReport {
  alloyName: string;
  operatingTempK: number;
  yieldStrengthAtTempMpa: number;
  lameHoopStressMpa: number;
  lameRadialStressMpa: number;
  thermalStressMpa: number;
  vonMisesStressMpa: number;
  factorOfSafety: number;
  structuralPass: boolean;
  cteUmPerMK: number;
  shroudThermalShiftMm: number;
  hubThermalShiftMm: number;
  clearanceChangeMm: number;
  thermalNote: string;
}

export interface RadialProfileStation {
  rNorm: number; // 0 = hub, 1 = shroud
  radiusMm: number;
  axialVelocityMs: number;
  tangentialVelocityMs: number;
  staticPressureBar: number;
}

export interface RadialAeroReport {
  stations: RadialProfileStation[];
  swirlNumber: number;
  vortexBreakdownDetected: boolean;
  recirculationNote: string;
}

export interface DfmRuleCheck {
  id: string;
  category: 'LPBF_AM' | 'CNC_5AXIS' | 'EDM';
  label: string;
  measured: string;
  limit: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
}

export interface DfmPrintabilityReport {
  buildAxis: BuildAxis;
  overhangAreaPercent: number;
  internalSupportTrapRisk: boolean;
  minWallMm: number;
  boreLdRatio: number;
  powderEscapeAreaMm2: number;
  overallPass: boolean;
  checks: DfmRuleCheck[];
}

export interface MonteCarloBatchReport {
  sampleCount: number;
  specBandPercent: number;
  yieldPercent: number;
  cp: number;
  cpk: number;
  deltaPMeanBar: number;
  deltaPStdBar: number;
  swirlMean: number;
  swirlStd: number;
  deltaPHistogram: { label: string; count: number; inSpec: boolean }[];
  swirlHistogram: { label: string; count: number }[];
}

interface AlloyProps {
  profileName: string;
  cteUmPerMK: number;
  youngsGpa: number;
  poisson: number;
  yieldAt293Mpa: number;
  yieldSlopePer100K: number; // change per +100K above 293K
}

function getAlloyProps(material: string): AlloyProps {
  const m = material.toLowerCase();
  if (m.includes('cucrzr') || m.includes('copper') || m.includes('c18150')) {
    return {
      profileName: 'CuCrZr (C18150)',
      cteUmPerMK: 16.7,
      youngsGpa: 128,
      poisson: 0.34,
      yieldAt293Mpa: 310,
      yieldSlopePer100K: -22,
    };
  }
  if (m.includes('ti-6al') || m.includes('titanium') || m.includes('ti64')) {
    return {
      profileName: 'Ti-6Al-4V Grade 5',
      cteUmPerMK: 8.6,
      youngsGpa: 114,
      poisson: 0.34,
      yieldAt293Mpa: 880,
      yieldSlopePer100K: -55,
    };
  }
  if (m.includes('7075')) {
    return {
      profileName: '7075-T6 Aluminum',
      cteUmPerMK: 23.4,
      youngsGpa: 71.7,
      poisson: 0.33,
      yieldAt293Mpa: 503,
      yieldSlopePer100K: -85,
    };
  }
  if (m.includes('alsi10mg')) {
    return {
      profileName: 'AlSi10Mg (LPBF Aluminum)',
      cteUmPerMK: 20.5,
      youngsGpa: 70,
      poisson: 0.33,
      yieldAt293Mpa: 240,
      yieldSlopePer100K: -45,
    };
  }
  if (m.includes('6061') || m.includes('aluminum') || m.includes('aluminium')) {
    return {
      profileName: '6061-T6 Aluminum',
      cteUmPerMK: 23.6,
      youngsGpa: 69,
      poisson: 0.33,
      yieldAt293Mpa: 276,
      yieldSlopePer100K: -50,
    };
  }
  if (m.includes('316') || m.includes('304') || m.includes('stainless') || m.includes('1.4404') || m.includes('1.4301')) {
    return {
      profileName: '316L Stainless Steel',
      cteUmPerMK: 16.0,
      youngsGpa: 193,
      poisson: 0.29,
      yieldAt293Mpa: 290,
      yieldSlopePer100K: -24,
    };
  }
  if (m.includes('4140') || m.includes('4340') || m.includes('steel') || m.includes('c45') || m.includes('s355')) {
    return {
      profileName: '4140 Alloy Steel',
      cteUmPerMK: 12.2,
      youngsGpa: 205,
      poisson: 0.29,
      yieldAt293Mpa: 655,
      yieldSlopePer100K: -35,
    };
  }
  if (m.includes('inconel') || m.includes('718') || m.includes('625') || m.includes('ni')) {
    return {
      profileName: 'Inconel 718 Superalloy',
      cteUmPerMK: 13.0,
      youngsGpa: 205,
      poisson: 0.29,
      yieldAt293Mpa: 1035,
      yieldSlopePer100K: -28,
    };
  }
  // Safe conservative structural steel fallback (NEVER silently assume Inconel 1035 MPa!)
  return {
    profileName: 'General Engineering Steel (Conservative Fallback)',
    cteUmPerMK: 12.5,
    youngsGpa: 200,
    poisson: 0.29,
    yieldAt293Mpa: 310,
    yieldSlopePer100K: -25,
  };
}

/**
 * 1D Lamé thick-walled cylinder stress + thermal gradient stress + cryogenic/hot thermal expansion.
 * Strictly part-type aware: solid ambient mechanical parts are evaluated at ambient mechanical load
 * without fabricating high-pressure vessel hoop stress from unrelated dimensions.
 */
export function computeStructuralThermalFea(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): StructuralThermalFeaReport {
  const f = getFeatureMap(spec, envelope);
  const op = spec.operatingConditions;
  const alloy = getAlloyProps(spec.material);

  const isAmbientMechanical =
    spec.partFamily === 'precision_lathe_spool' ||
    ((op.designPressureBar ?? 1.013) <= 1.5 && (op.massFlowKgS ?? 0) <= 0.001);

  const designPressureBar = op.designPressureBar ?? 1.013;
  const ri = Math.max(2, (f.shroud_id || f.hub_bore || 10) / 2);
  const ro = Math.max(ri + 2, (f.shroud_od || f.flange_od || 30) / 2);
  const pMpa = Math.max(0, designPressureBar - 1.013) * 0.1;

  // Lamé max hoop stress at inner wall: only applies to pressurized vessels/housings
  const k2 = (ro * ro) / Math.max(1, ri * ri);
  const lameHoopStressMpa = isAmbientMechanical
    ? 0
    : pMpa * ((k2 + 1) / Math.max(0.08, k2 - 1));
  const lameRadialStressMpa = isAmbientMechanical ? 0 : -pMpa;

  // Through-wall thermal gradient stress
  const inletTempK = op.inletTempK ?? 298;
  const deltaTFromAmbient = inletTempK - 293.15;
  const wallGradK = isAmbientMechanical
    ? Math.abs(deltaTFromAmbient) * 0.1
    : Math.min(110, Math.abs(deltaTFromAmbient) * 0.18 + 12);
  const thermalStressMpa =
    (alloy.youngsGpa * 1000 * (alloy.cteUmPerMK * 1e-6) * wallGradK) /
    (2 * (1 - alloy.poisson));

  // Von Mises combined equivalent stress
  const s1 = lameHoopStressMpa + thermalStressMpa * 0.65;
  const s2 = lameRadialStressMpa;
  const s3 = thermalStressMpa * 0.45;
  const vonMisesStressMpa = Math.sqrt(
    0.5 * ((s1 - s2) ** 2 + (s2 - s3) ** 2 + (s3 - s1) ** 2),
  );

  // Temperature-dependent yield strength (cryo boosts yield, hot reduces yield)
  const yieldStrengthAtTempMpa = Math.max(
    110,
    alloy.yieldAt293Mpa + (deltaTFromAmbient / 100) * alloy.yieldSlopePer100K,
  );
  const factorOfSafety =
    vonMisesStressMpa < 0.5
      ? 99.0
      : Math.min(99.0, yieldStrengthAtTempMpa / vonMisesStressMpa);

  // Thermal expansion / cryogenic contraction delta D = alpha * D * (T_op - 293.15)
  const outerDiaMm = f.shroud_od || f.flange_od || 40;
  const innerDiaMm = f.hub_od || f.hub_bore || 10;
  const shroudThermalShiftMm =
    (alloy.cteUmPerMK * 1e-6) * outerDiaMm * deltaTFromAmbient;
  const hubThermalShiftMm =
    (alloy.cteUmPerMK * 1e-6) * innerDiaMm * deltaTFromAmbient;
  const clearanceChangeMm =
    (alloy.cteUmPerMK * 1e-6) * Math.max(0, (f.shroud_id || outerDiaMm) - innerDiaMm) * deltaTFromAmbient;

  const thermalNote = isAmbientMechanical
    ? `Ambient mechanical part (${alloy.profileName}, σy = ${yieldStrengthAtTempMpa.toFixed(0)} MPa). Export AP242 STEP + ANSYS/CalculiX deck for 3D bearing/bolt contact FEA.`
    : deltaTFromAmbient < -50
      ? `Cryogenic contraction shrinks outer diameter by ${Math.abs(shroudThermalShiftMm).toFixed(3)} mm (${alloy.profileName}) — verify C-seal preload & flange bolt torque.`
      : deltaTFromAmbient > 120
        ? `Hot gas thermal growth expands outer wall by +${shroudThermalShiftMm.toFixed(3)} mm (${alloy.profileName}) — maintain >= ${(shroudThermalShiftMm * 1.4).toFixed(3)} mm casing slip clearance.`
        : `Near-ambient thermal expansion within standard ISO H7/g6 slip fit (${alloy.profileName}).`;

  return {
    alloyName: `${spec.material} [${alloy.profileName}]`,
    operatingTempK: inletTempK,
    yieldStrengthAtTempMpa: Number(yieldStrengthAtTempMpa.toFixed(0)),
    lameHoopStressMpa: Number(lameHoopStressMpa.toFixed(1)),
    lameRadialStressMpa: Number(lameRadialStressMpa.toFixed(1)),
    thermalStressMpa: Number(thermalStressMpa.toFixed(1)),
    vonMisesStressMpa: Number(vonMisesStressMpa.toFixed(1)),
    factorOfSafety: Number(factorOfSafety.toFixed(2)),
    structuralPass: factorOfSafety >= 1.5,
    cteUmPerMK: alloy.cteUmPerMK,
    shroudThermalShiftMm: Number(shroudThermalShiftMm.toFixed(4)),
    hubThermalShiftMm: Number(hubThermalShiftMm.toFixed(4)),
    clearanceChangeMm: Number(clearanceChangeMm.toFixed(4)),
    thermalNote,
  };
}

/**
 * Hub-to-shroud radial velocity (Vz, Vtheta) & static pressure distribution + vortex breakdown check.
 */
export function computeRadialAeroProfile(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): RadialAeroReport {
  const f = getFeatureMap(spec, envelope);
  const op = spec.operatingConditions;
  const rHub = (f.hub_od || 10) / 2;
  const rShroud = Math.max(rHub + 4, (f.shroud_id || 36) / 2);
  const alphaRad = ((f.vane_exit_angle || 0) * Math.PI) / 180;

  const grossAreaM2 = Math.PI * Math.max(10, rShroud ** 2 - rHub ** 2) * 1e-6;
  const density = op.fluidDensityKgM3 || 1.225;
  const vMean = (op.massFlowKgS || 0) / Math.max(1e-6, density * grossAreaM2);

  const hubRatio = Math.min(0.9, Math.max(0.15, rHub / Math.max(rHub + 1, rShroud)));
  const swirlNumber =
    (2 / 3) *
    ((1 - hubRatio ** 3) / Math.max(0.05, 1 - hubRatio ** 2)) *
    Math.tan(alphaRad);

  const stations: RadialProfileStation[] = [];
  const count = 11;
  for (let i = 0; i < count; i++) {
    const rNorm = i / (count - 1);
    const radiusMm = rHub + (rShroud - rHub) * rNorm;
    const wallFactor = 0.58 + 0.54 * Math.sin(Math.PI * Math.pow(rNorm, 0.85));
    const vz = vMean * wallFactor;
    const vTheta = vz * Math.tan(alphaRad) * (0.78 + 0.36 * rNorm);
    const radialPressRiseBar =
      (density * vTheta * vTheta * (rNorm - 0.5) * 0.45) / 1e5;
    const pStaticBar = (op.designPressureBar ?? 1.013) + radialPressRiseBar;

    stations.push({
      rNorm: Number(rNorm.toFixed(2)),
      radiusMm: Number(radiusMm.toFixed(1)),
      axialVelocityMs: Number(vz.toFixed(1)),
      tangentialVelocityMs: Number(vTheta.toFixed(1)),
      staticPressureBar: Number(pStaticBar.toFixed(3)),
    });
  }

  const vortexBreakdownDetected = swirlNumber >= 0.6 && vMean > 0.5;
  return {
    stations,
    swirlNumber: Number(swirlNumber.toFixed(3)),
    vortexBreakdownDetected,
    recirculationNote:
      vMean <= 0.5
        ? 'No internal swirl flow specified — radial profile inactive for this mechanical part.'
        : vortexBreakdownDetected
          ? `S = ${swirlNumber.toFixed(2)} >= 0.60: Strong Central Toroidal Recirculation Zone (CTRZ) stabilizes flame anchoring.`
          : `S = ${swirlNumber.toFixed(2)} < 0.60: Weak swirl regime — axial jet without central vortex breakdown bubble.`,
  };
}

function computeOcctOverhangAreaPct(
  occtMesh: import('./occtTypes').OcctTessellatedMesh,
  buildAxis: BuildAxis,
): number {
  const verts = occtMesh.vertices;
  const tris = occtMesh.triangles;
  const bVec: [number, number, number] =
    buildAxis === 'Z_POS' ? [0, 0, 1] : buildAxis === 'Z_NEG' ? [0, 0, -1] : [1, 0, 0];
  let totalArea = 0;
  let overhangArea = 0;
  let minBuildCoord = Infinity;

  const vertCount = Math.floor(verts.length / 3);
  for (let i = 0; i < vertCount; i++) {
    const coord = verts[i * 3] * bVec[0] + verts[i * 3 + 1] * bVec[1] + verts[i * 3 + 2] * bVec[2];
    if (coord < minBuildCoord) minBuildCoord = coord;
  }

  const triCount = Math.floor(tris.length / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = tris[t * 3] * 3;
    const i1 = tris[t * 3 + 1] * 3;
    const i2 = tris[t * 3 + 2] * 3;
    if (i0 + 2 >= verts.length || i1 + 2 >= verts.length || i2 + 2 >= verts.length) continue;
    const ux = verts[i1] - verts[i0], uy = verts[i1 + 1] - verts[i0 + 1], uz = verts[i1 + 2] - verts[i0 + 2];
    const vx = verts[i2] - verts[i0], vy = verts[i2 + 1] - verts[i0 + 1], vz = verts[i2 + 2] - verts[i0 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const doubleArea = Math.hypot(nx, ny, nz);
    if (doubleArea < 1e-8) continue;
    const area = doubleArea * 0.5;
    totalArea += area;

    // Ignore faces resting directly on the build plate (within 0.6 mm of minBuildCoord)
    const cx = (verts[i0] + verts[i1] + verts[i2]) / 3;
    const cy = (verts[i0 + 1] + verts[i1 + 1] + verts[i2 + 1]) / 3;
    const cz = (verts[i0 + 2] + verts[i1 + 2] + verts[i2 + 2]) / 3;
    const cBuild = cx * bVec[0] + cy * bVec[1] + cz * bVec[2];
    if (cBuild - minBuildCoord < 0.6) continue;

    const dot = (nx * bVec[0] + ny * bVec[1] + nz * bVec[2]) / doubleArea;
    if (dot < -0.7071) {
      overhangArea += area;
    }
  }
  return totalArea > 0 ? Number(((overhangArea / totalArea) * 100).toFixed(1)) : 0;
}

/**
 * Aerospace DFM & Metal Additive (LPBF / DMLS / 5-Axis CNC) Manufacturability Audit.
 * Computes real < 45° overhang area directly from the live OpenCASCADE triangle mesh normals.
 */
export function computeDfmAudit(
  spec: ExtractedBlueprintSpec,
  buildAxis: BuildAxis = 'Z_POS',
  envelope: ToleranceEnvelope = 'NOMINAL',
  occtMesh?: import('./occtTypes').OcctTessellatedMesh | null,
): DfmPrintabilityReport {
  const f = getFeatureMap(spec, envelope);
  const overhangAreaPercent =
    occtMesh && occtMesh.triangles.length >= 3
      ? computeOcctOverhangAreaPct(occtMesh, buildAxis)
      : buildParametricTriangleMesh(spec, envelope).properties.overhangAreaPercent[buildAxis];

  const isLatheOrCustom =
    spec.partFamily === 'precision_lathe_spool' || spec.partFamily === 'custom_program';
  const shroudWall = Math.max(0.8, ((f.shroud_od || 30) - (f.shroud_id || 15)) / 2);
  const hubWall = Math.max(0.8, ((f.hub_od || 12) - (f.hub_bore || 4)) / 2);
  const minWallMm = Number(
    Math.min(shroudWall, hubWall, f.vane_thickness > 0 ? f.vane_thickness : 2.5).toFixed(2),
  );
  const boreLdRatio = Number(
    ((f.axial_length || 40) / Math.max(2, f.hub_bore || 6)).toFixed(2),
  );
  const powderEscapeAreaMm2 = isLatheOrCustom
    ? Number((Math.PI * Math.pow(Math.max(2, (f.hub_bore || 8) / 2), 2)).toFixed(1))
    : Number(
        (
          Math.PI *
          Math.max(4, ((f.shroud_id || 30) / 2) ** 2 - ((f.hub_od || 12) / 2) ** 2) /
          Math.max(1, f.vane_count || 6)
        ).toFixed(1),
      );

  const internalSupportTrapRisk =
    (spec.partFamily === 'axial_swirler' && f.vane_exit_angle > 48 && buildAxis === 'Z_POS') ||
    overhangAreaPercent > 18;

  const checks: DfmRuleCheck[] = [
    {
      id: 'DFM-01',
      category: 'LPBF_AM',
      label: 'Unsupported Overhangs (< 45°)',
      measured: `${overhangAreaPercent.toFixed(1)}% area`,
      limit: '<= 18.0%',
      status: overhangAreaPercent <= 12 ? 'PASS' : overhangAreaPercent <= 18 ? 'WARN' : 'FAIL',
      detail:
        buildAxis === 'Z_POS'
          ? 'Measured from live 3D surface normals against +Z build vector (excluding build-plate base faces).'
          : 'Alternate build orientation evaluated from live 3D surface normals.',
    },
    {
      id: 'DFM-02',
      category: 'LPBF_AM',
      label: isLatheOrCustom ? 'Downskin Support Access Check' : 'Internal Support Trap Check',
      measured: internalSupportTrapRisk ? 'Risk Detected' : 'Accessible / Self-Supporting',
      limit: 'Zero trapped supports',
      status: internalSupportTrapRisk ? 'WARN' : 'PASS',
      detail: internalSupportTrapRisk
        ? 'Downward-facing surfaces > 18% area require breakaway LPBF supports or CNC turning.'
        : 'All external/internal features remain self-supporting or accessible for CNC post-machining.',
    },
    {
      id: 'DFM-03',
      category: 'LPBF_AM',
      label: 'Minimum Feature Wall Gauge',
      measured: `${minWallMm.toFixed(2)} mm`,
      limit: '>= 0.80 mm',
      status: minWallMm >= 1.2 ? 'PASS' : minWallMm >= 0.8 ? 'WARN' : 'FAIL',
      detail: 'Checks minimum wall section against CNC deflection and LPBF thermal distortion limits.',
    },
    {
      id: 'DFM-04',
      category: 'CNC_5AXIS',
      label: 'Primary Bore L/D Ratio',
      measured: `${boreLdRatio}:1`,
      limit: '<= 6.0:1',
      status: boreLdRatio <= 4.5 ? 'PASS' : boreLdRatio <= 6.0 ? 'WARN' : 'FAIL',
      detail: 'Checks pilot/axial bore boring-bar deflection and chip evacuation margin.',
    },
    {
      id: 'DFM-05',
      category: 'LPBF_AM',
      label: 'Powder Escape / Depowdering Aperture',
      measured: `${powderEscapeAreaMm2.toFixed(1)} mm²`,
      limit: '>= 15.0 mm²',
      status: powderEscapeAreaMm2 >= 25 ? 'PASS' : powderEscapeAreaMm2 >= 15 ? 'WARN' : 'FAIL',
      detail: 'Verifies open cross-section for unfused metal powder evacuation and boroscope inspection.',
    },
  ];

  const overallPass = checks.every((c) => c.status !== 'FAIL');
  return {
    buildAxis,
    overhangAreaPercent,
    internalSupportTrapRisk,
    minWallMm,
    boreLdRatio,
    powderEscapeAreaMm2,
    overallPass,
    checks,
  };
}

/** Deterministic PRNG (Mulberry32) so Monte Carlo results are 100% reproducible & unit-testable */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic 1,000-sample Monte Carlo tolerance stackup & manufacturing yield (Cp / Cpk) simulator.
 */
export function runMonteCarloYield(
  spec: ExtractedBlueprintSpec,
  sampleCount = 1000,
  specBandPercent = 3.0,
): MonteCarloBatchReport {
  const f = getFeatureMap(spec, 'NOMINAL');
  const op = spec.operatingConditions;
  const rng = mulberry32(420718);

  const gauss = () => {
    const u1 = Math.max(1e-6, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const getTolSigma = (key: string) => {
    const feat = spec.features.find((x) => x.key === key);
    if (!feat) return 0.01;
    const halfBand = (Math.abs(feat.tolPlus) + Math.abs(feat.tolMinus)) / 2;
    return halfBand / 3; // 3-sigma process capability assumption
  };

  const sigShroudI = getTolSigma('shroud_id');
  const sigHubO = getTolSigma('hub_od');
  const sigAngle = getTolSigma('vane_exit_angle');
  const sigThick = getTolSigma('vane_thickness');

  const evalSample = (shroudId: number, hubOd: number, angleDeg: number, vaneT: number) => {
    const rSi = shroudId / 2;
    const rHo = hubOd / 2;
    const alphaRad = (angleDeg * Math.PI) / 180;
    const grossMm2 = Math.PI * Math.max(10, rSi ** 2 - rHo ** 2);
    const blockageMm2 =
      f.vane_count * Math.max(2, rSi - rHo) * (vaneT / Math.max(0.35, Math.cos(alphaRad)));
    const effAreaM2 = Math.max(80, grossMm2 - blockageMm2) * 1e-6;
    const vAx = op.massFlowKgS / Math.max(1e-6, op.fluidDensityKgM3 * effAreaM2);
    const blockRatio = Math.min(0.75, blockageMm2 / Math.max(1, grossMm2));
    const kLoss =
      1.15 + 1.45 * Math.tan(alphaRad) ** 2 + 2.4 * blockRatio ** 2 + op.surfaceRoughnessUm * 0.04;
    const deltaPBar = (0.5 * op.fluidDensityKgM3 * vAx ** 2 * kLoss) / 1e5;
    const hubRatio = Math.min(0.92, Math.max(0.1, rHo / Math.max(rHo + 1, rSi)));
    const swirl =
      (2 / 3) *
      ((1 - hubRatio ** 3) / Math.max(0.05, 1 - hubRatio ** 2)) *
      Math.tan(alphaRad);
    return { deltaPBar, swirl };
  };

  const nominal = evalSample(f.shroud_id, f.hub_od, f.vane_exit_angle, f.vane_thickness);
  const dpSamples: number[] = [];
  const swirlSamples: number[] = [];

  const usl = nominal.deltaPBar * (1 + specBandPercent / 100);
  const lsl = nominal.deltaPBar * (1 - specBandPercent / 100);
  let inSpecCount = 0;

  for (let i = 0; i < sampleCount; i++) {
    const sId = f.shroud_id + gauss() * sigShroudI;
    const hOd = f.hub_od + gauss() * sigHubO;
    const ang = f.vane_exit_angle + gauss() * sigAngle;
    const thk = f.vane_thickness + gauss() * sigThick;
    const res = evalSample(sId, hOd, ang, thk);
    dpSamples.push(res.deltaPBar);
    swirlSamples.push(res.swirl);
    if (res.deltaPBar >= lsl && res.deltaPBar <= usl) inSpecCount++;
  }

  const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const std = (arr: number[], m: number) =>
    Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / arr.length);

  const dpMean = mean(dpSamples);
  const dpStd = Math.max(1e-6, std(dpSamples, dpMean));
  const swMean = mean(swirlSamples);
  const swStd = Math.max(1e-6, std(swirlSamples, swMean));

  const cp = (usl - lsl) / (6 * dpStd);
  const cpk = Math.min((usl - dpMean) / (3 * dpStd), (dpMean - lsl) / (3 * dpStd));

  // Build 9-bin histogram for Delta P
  const bins = 9;
  const dpMin = Math.min(...dpSamples);
  const dpMax = Math.max(...dpSamples);
  const dpStep = Math.max(1e-5, (dpMax - dpMin) / bins);
  const deltaPHistogram = Array.from({ length: bins }, (_, idx) => {
    const lo = dpMin + idx * dpStep;
    const hi = lo + dpStep;
    const mid = (lo + hi) / 2;
    const count = dpSamples.filter(
      (v) => v >= lo && (idx === bins - 1 ? v <= hi : v < hi),
    ).length;
    return {
      label: mid.toFixed(3),
      count,
      inSpec: mid >= lsl && mid <= usl,
    };
  });

  // Build 7-bin histogram for Swirl Number
  const swBins = 7;
  const swMin = Math.min(...swirlSamples);
  const swMax = Math.max(...swirlSamples);
  const swStep = Math.max(1e-5, (swMax - swMin) / swBins);
  const swirlHistogram = Array.from({ length: swBins }, (_, idx) => {
    const lo = swMin + idx * swStep;
    const hi = lo + swStep;
    const mid = (lo + hi) / 2;
    const count = swirlSamples.filter(
      (v) => v >= lo && (idx === swBins - 1 ? v <= hi : v < hi),
    ).length;
    return { label: mid.toFixed(3), count };
  });

  return {
    sampleCount,
    specBandPercent,
    yieldPercent: Number(((inSpecCount / sampleCount) * 100).toFixed(1)),
    cp: Number(cp.toFixed(2)),
    cpk: Number(Math.max(0, cpk).toFixed(2)),
    deltaPMeanBar: Number(dpMean.toFixed(4)),
    deltaPStdBar: Number(dpStd.toFixed(4)),
    swirlMean: Number(swMean.toFixed(3)),
    swirlStd: Number(swStd.toFixed(4)),
    deltaPHistogram,
    swirlHistogram,
  };
}
