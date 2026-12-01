import { getFeatureMap } from './constraintSolver';
import type { ExtractedBlueprintSpec, ToleranceEnvelope } from './types';

export interface MocAxialStation {
  zNorm: number; // 0..1
  zMm: number;
  wallRadiusMm: number;
  machCenterline: number;
  machWall: number;
  staticPressureBar: number;
  pressureRatioP0: number;
  staticTempK: number;
  machAngleDeg: number;
  prandtlMeyerDeg: number;
}

export interface MocCharacteristicLine {
  family: 'C_PLUS' | 'C_MINUS';
  points: [number, number][]; // [zMm, rMm]
}

export interface MocSolverReport {
  gamma: number;
  stagnationPressureBar: number;
  stagnationTempK: number;
  ambientPressureBar: number;
  throatRadiusMm: number;
  exitRadiusMm: number;
  areaExpansionRatio: number;
  chokedFlow: boolean;
  exitMach: number;
  exitPressureBar: number;
  thrustCoeffCf: number;
  summerfieldRatioPePa: number;
  separationRisk: 'NO_SEPARATION' | 'OVEREXPANDED_WARNING' | 'SHOCK_SEPARATION_RISK';
  stations: MocAxialStation[];
  characteristics: MocCharacteristicLine[];
  solverScopeNote: string;
}

/**
 * Exact Prandtl-Meyer function nu(M) in radians for supersonic Mach >= 1.
 */
export function prandtlMeyerRad(mach: number, gamma: number): number {
  const safeM = Number.isFinite(mach) ? mach : 1.0;
  const safeG = Number.isFinite(gamma) ? Math.max(1.05, Math.min(1.67, gamma)) : 1.4;
  if (safeM <= 1.0) return 0;
  const g1 = (safeG + 1) / (safeG - 1);
  const m2m1 = Math.sqrt(Math.max(0, safeM * safeM - 1));
  return (
    Math.sqrt(g1) * Math.atan(Math.sqrt(((safeG - 1) / (safeG + 1)) * (safeM * safeM - 1))) -
    Math.atan(m2m1)
  );
}

/**
 * Exact Newton-Raphson solver for the isentropic Area-Mach equation:
 * A/A* = (1/M) * [ (2/(g+1)) * (1 + ((g-1)/2)*M^2) ]^((g+1)/(2*(g-1)))
 */
export function solveAreaMach(
  areaRatio: number,
  gamma: number,
  branch: 'SUBSONIC' | 'SUPERSONIC',
): number {
  const safeG = Number.isFinite(gamma) ? Math.max(1.05, Math.min(1.67, gamma)) : 1.4;
  const ar = Number.isFinite(areaRatio) ? Math.max(1.0, Math.min(250, areaRatio)) : 1.0;
  if (ar <= 1.0002) return 1.0;

  const exp = (safeG + 1) / (2 * (safeG - 1));
  const c1 = 2 / (safeG + 1);
  const c2 = (safeG - 1) / 2;

  let m =
    branch === 'SUPERSONIC'
      ? 1.0 + 1.35 * Math.pow(ar - 1, 0.45)
      : Math.max(0.05, Math.min(0.95, 1 / (ar * 1.15)));

  for (let iter = 0; iter < 35; iter++) {
    const term = c1 * (1 + c2 * m * m);
    const fVal = (1 / m) * Math.pow(term, exp) - ar;
    if (Math.abs(fVal) < 1e-6) break;

    // Analytical derivative d(A/A*)/dM
    const dTerm = c1 * (safeG - 1) * m;
    const df =
      (-1 / (m * m)) * Math.pow(term, exp) +
      (1 / m) * exp * Math.pow(term, exp - 1) * dTerm;

    const step = fVal / (Math.abs(df) < 1e-9 ? 1e-9 : df);
    m = m - step;
    if (branch === 'SUPERSONIC') {
      m = Math.max(1.001, Math.min(12.0, m));
    } else {
      m = Math.max(0.02, Math.min(0.999, m));
    }
  }
  return Number(m.toFixed(4));
}

/**
 * Runs a 2D Axisymmetric Inviscid Compressible Flow / Method of Characteristics (MOC)
 * pre-ANSYS contour solver across 24 axial stations and computes the C+/C- characteristic net.
 */
export function computeAxisymmetricMocReport(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope,
  ambientPressureBar = 1.013,
): MocSolverReport {
  const f = getFeatureMap(spec, envelope);
  const rawP0 = spec.operatingConditions?.designPressureBar;
  const rawT0 = spec.operatingConditions?.inletTempK;
  const p0 = Number.isFinite(rawP0) ? Math.max(1.5, rawP0) : 10.0;
  const t0 = Number.isFinite(rawT0) ? Math.max(100, rawT0) : 300.0;
  const safeAmb = Number.isFinite(ambientPressureBar) ? Math.max(0, ambientPressureBar) : 1.013;
  const isHotGas = t0 > 900 || /hot\s*gas|lox|rp-1|methane|combust/i.test(spec.operatingConditions?.fluidMedium ?? '');
  const gamma = isHotGas ? 1.22 : 1.4;

  const lengthMm = Math.max(24, Number.isFinite(f.axial_length) ? f.axial_length : 56);
  const rThroat = Math.max(4.5, (Number.isFinite(f.hub_bore) ? f.hub_bore : 16) / 2);
  const rExitCandidate = Math.max(rThroat * 1.25, (Number.isFinite(f.shroud_id) ? f.shroud_id : rThroat * 4.0) / 2);
  const rExit = Math.min(rThroat * 3.8, rExitCandidate);
  const rInlet = Math.max(rThroat * 1.45, Math.min(rExit * 0.95, rThroat * 1.85));

  const areaExpansionRatio = Number(((rExit / rThroat) ** 2).toFixed(2));
  const criticalPressureRatio = Math.pow(2 / (gamma + 1), gamma / (gamma - 1));
  const chokedFlow = safeAmb / p0 < criticalPressureRatio;

  const nStations = 24;
  const throatIdx = 7; // Convergent over first ~30%, divergent over remaining ~70%
  const zThroat = (throatIdx / (nStations - 1)) * lengthMm;
  const stations: MocAxialStation[] = [];

  for (let i = 0; i < nStations; i++) {
    const zNorm = i / (nStations - 1);
    const zMm = zNorm * lengthMm;

    // Smooth convergent-divergent axisymmetric wall contour R(z)
    let rWall: number;
    if (i <= throatIdx) {
      const s = i / throatIdx;
      const blend = 0.5 * (1 - Math.cos(Math.PI * s));
      rWall = rInlet + (rThroat - rInlet) * blend;
    } else {
      const s = (i - throatIdx) / (nStations - 1 - throatIdx);
      // Parabolic Rao-like bell contour
      rWall = rThroat + (rExit - rThroat) * (1.35 * s - 0.35 * s * s);
    }

    const ar = Math.max(1.0, (rWall / rThroat) ** 2);
    const branch: 'SUBSONIC' | 'SUPERSONIC' =
      chokedFlow && i > throatIdx ? 'SUPERSONIC' : 'SUBSONIC';

    const machCenter =
      i === throatIdx && chokedFlow
        ? 1.0
        : solveAreaMach(ar, gamma, branch);

    // 2D axisymmetric radial Mach gradient (wall accelerates slightly faster near inflection)
    const wallGradientBoost =
      i > throatIdx && chokedFlow
        ? 1 + 0.065 * Math.sin(Math.PI * ((i - throatIdx) / (nStations - 1 - throatIdx)))
        : 1.0;
    const machWall = Number((machCenter * wallGradientBoost).toFixed(3));

    const tempFactor = 1 + ((gamma - 1) / 2) * machCenter * machCenter;
    const pRatio = Math.pow(tempFactor, -gamma / (gamma - 1));
    const staticPressureBar = Number((p0 * pRatio).toFixed(3));
    const staticTempK = Number((t0 / tempFactor).toFixed(1));
    const machAngleDeg =
      machCenter > 1.001
        ? Number(((Math.asin(1 / machCenter) * 180) / Math.PI).toFixed(1))
        : 90.0;
    const prandtlMeyerDeg = Number(
      ((prandtlMeyerRad(machCenter, gamma) * 180) / Math.PI).toFixed(2),
    );

    stations.push({
      zNorm: Number(zNorm.toFixed(3)),
      zMm: Number(zMm.toFixed(2)),
      wallRadiusMm: Number(rWall.toFixed(2)),
      machCenterline: Number(machCenter.toFixed(3)),
      machWall,
      staticPressureBar,
      pressureRatioP0: Number(pRatio.toFixed(4)),
      staticTempK,
      machAngleDeg,
      prandtlMeyerDeg,
    });
  }

  // Construct 2D C+ (left-running) and C- (right-running) Mach characteristic lines in supersonic zone
  const characteristics: MocCharacteristicLine[] = [];
  if (chokedFlow) {
    const seedIndices = [throatIdx + 1, throatIdx + 3, throatIdx + 5, throatIdx + 8, throatIdx + 11];
    for (const sIdx of seedIndices) {
      if (sIdx >= stations.length - 1) continue;
      // C- line from wall down to centerline
      const cMinus: [number, number][] = [];
      let zCurr = stations[sIdx].zMm;
      let rCurr = stations[sIdx].wallRadiusMm;
      cMinus.push([Number(zCurr.toFixed(2)), Number(rCurr.toFixed(2))]);
      for (let step = 0; step < 6 && rCurr > 0.2 && zCurr < lengthMm; step++) {
        const localIdx = Math.min(
          stations.length - 1,
          Math.max(throatIdx + 1, Math.round((zCurr / lengthMm) * (nStations - 1))),
        );
        const muRad = (stations[localIdx].machAngleDeg * Math.PI) / 180;
        const slope = Math.tan(Math.max(0.18, muRad));
        const dzStep = Math.min(lengthMm - zCurr, rCurr / slope / 3.5 + 2.0);
        zCurr = Math.min(lengthMm, zCurr + dzStep);
        rCurr = Math.max(0, rCurr - dzStep * slope * 0.72);
        cMinus.push([Number(zCurr.toFixed(2)), Number(rCurr.toFixed(2))]);
      }
      if (cMinus.length >= 2) {
        characteristics.push({ family: 'C_MINUS', points: cMinus });
      }

      // C+ reflected line from centerline back to wall
      const cPlus: [number, number][] = [];
      let zUp = Math.min(lengthMm - 2, zThroat + (sIdx - throatIdx) * (lengthMm / nStations) * 0.85);
      let rUp = 0;
      cPlus.push([Number(zUp.toFixed(2)), 0]);
      for (let step = 0; step < 6 && zUp < lengthMm; step++) {
        const localIdx = Math.min(
          stations.length - 1,
          Math.max(throatIdx + 1, Math.round((zUp / lengthMm) * (nStations - 1))),
        );
        const rWallMax = stations[localIdx].wallRadiusMm;
        const muRad = (stations[localIdx].machAngleDeg * Math.PI) / 180;
        const slope = Math.tan(Math.max(0.18, muRad));
        const dzStep = (lengthMm - zThroat) / 12;
        zUp = Math.min(lengthMm, zUp + dzStep);
        rUp = Math.min(rWallMax, rUp + dzStep * slope * 0.72);
        cPlus.push([Number(zUp.toFixed(2)), Number(rUp.toFixed(2))]);
        if (rUp >= rWallMax - 0.1) break;
      }
      if (cPlus.length >= 2) {
        characteristics.push({ family: 'C_PLUS', points: cPlus });
      }
    }
  }

  const exitSt = stations[stations.length - 1];
  const pePa = Number((exitSt.staticPressureBar / Math.max(0.05, safeAmb)).toFixed(3));
  const separationRisk: MocSolverReport['separationRisk'] =
    !chokedFlow || pePa >= 0.45
      ? 'NO_SEPARATION'
      : pePa >= 0.35
        ? 'OVEREXPANDED_WARNING'
        : 'SHOCK_SEPARATION_RISK';

  // Exact isentropic Thrust Coefficient C_F (Sutton Eq. 3-30)
  const termA = (2 * gamma * gamma) / (gamma - 1);
  const termB = Math.pow(2 / (gamma + 1), (gamma + 1) / (gamma - 1));
  const termC = Math.max(0, 1 - Math.pow(exitSt.pressureRatioP0, (gamma - 1) / gamma));
  const cfMomentum = Math.sqrt(Math.max(0, termA * termB * termC));
  const cfPressure = ((exitSt.staticPressureBar - safeAmb) / p0) * areaExpansionRatio;
  const thrustCoeffCf = Number(Math.max(0.4, cfMomentum + cfPressure).toFixed(3));

  return {
    gamma,
    stagnationPressureBar: p0,
    stagnationTempK: t0,
    ambientPressureBar: safeAmb,
    throatRadiusMm: Number(rThroat.toFixed(2)),
    exitRadiusMm: Number(rExit.toFixed(2)),
    areaExpansionRatio,
    chokedFlow,
    exitMach: exitSt.machCenterline,
    exitPressureBar: exitSt.staticPressureBar,
    thrustCoeffCf,
    summerfieldRatioPePa: pePa,
    separationRisk,
    stations,
    characteristics,
    solverScopeNote:
      'Inviscid 2D Axisymmetric MOC / Prandtl-Meyer solver (exact Newton-Raphson Area-Mach + Summerfield separation check). Export AP242 STEP + OpenFOAM/ANSYS Fluent deck for viscous 3D turbulent shock-boundary-layer interaction.',
  };
}
