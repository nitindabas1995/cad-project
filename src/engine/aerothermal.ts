import { getFeatureMap } from './constraintSolver';
import type {
  AeroThermalEnvelopeMetrics,
  AeroThermalReport,
  ExtractedBlueprintSpec,
  MeshConfig,
  MeshQualityMetrics,
  SemanticPatch,
  ToleranceEnvelope,
} from './types';

function computeEnvelopePhysics(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope,
  meshConfig: MeshConfig,
): AeroThermalEnvelopeMetrics {
  const f = getFeatureMap(spec, envelope);
  const op = spec.operatingConditions;

  const rShroudI = f.shroud_id / 2; // mm
  const rHubO = f.hub_od / 2; // mm
  const alphaRad = (f.vane_exit_angle * Math.PI) / 180;

  // Annular area minus vane blockage at exit plane
  const grossAnnulusMm2 = Math.PI * Math.max(10, rShroudI ** 2 - rHubO ** 2);
  const vaneBlockageMm2 =
    f.vane_count * Math.max(2, rShroudI - rHubO) * (f.vane_thickness / Math.max(0.35, Math.cos(alphaRad)));
  const effectiveFlowAreaMm2 = Math.max(80, grossAnnulusMm2 - vaneBlockageMm2);
  const areaM2 = effectiveFlowAreaMm2 * 1e-6;

  // Wetted perimeter (inner shroud + outer hub + 2 sides per vane)
  const wettedPerimeterMm =
    2 * Math.PI * (rShroudI + rHubO) + 2 * f.vane_count * Math.max(2, rShroudI - rHubO);
  const hydraulicDiameterMm = (4 * effectiveFlowAreaMm2) / Math.max(1, wettedPerimeterMm);
  const dhM = hydraulicDiameterMm * 1e-3;

  // Beer & Chigier axial swirler Swirl Number: S = (2/3) * ((1 - (Rh/Rs)^3)/(1 - (Rh/Rs)^2)) * tan(alpha)
  const hubRatio = Math.min(0.92, Math.max(0.1, rHubO / Math.max(rHubO + 1, rShroudI)));
  const swirlNumber =
    (2 / 3) *
    ((1 - hubRatio ** 3) / Math.max(0.05, 1 - hubRatio ** 2)) *
    Math.tan(alphaRad);

  // Flow velocity, Mach, Reynolds, Pressure Drop
  const axialVelocityMs = op.massFlowKgS / Math.max(1e-6, op.fluidDensityKgM3 * areaM2);
  const totalVelocityMs = axialVelocityMs / Math.max(0.35, Math.cos(alphaRad));

  // Approximate speed of sound for medium (cryo liquid vs high-T gas premix)
  const speedOfSoundMs = op.fluidDensityKgM3 > 200 ? 860 : Math.sqrt(1.36 * 287 * op.inletTempK);
  const throatMach = totalVelocityMs / speedOfSoundMs;
  const reynoldsNumber =
    (op.fluidDensityKgM3 * totalVelocityMs * dhM) / Math.max(1e-7, op.dynamicViscosityPaS);

  // Minor loss coefficient K scales with swirl turning + blockage + roughness
  const blockageRatio = Math.min(0.75, vaneBlockageMm2 / Math.max(1, grossAnnulusMm2));
  const lossCoeffK =
    1.15 + 1.45 * Math.tan(alphaRad) ** 2 + 2.4 * blockageRatio ** 2 + op.surfaceRoughnessUm * 0.04;
  const deltaPPa = 0.5 * op.fluidDensityKgM3 * axialVelocityMs ** 2 * lossCoeffK;
  const pressureDropBar = deltaPPa / 1e5;
  const dischargeCoeff = 1 / Math.sqrt(Math.max(1.05, lossCoeffK));

  // Skin friction (Schlichting correlation) -> first cell height for target y+
  const cf = 0.058 * Math.pow(Math.max(1000, reynoldsNumber), -0.2);
  const tauW = 0.5 * op.fluidDensityKgM3 * totalVelocityMs ** 2 * cf;
  const uTau = Math.sqrt(Math.max(1e-6, tauW / op.fluidDensityKgM3));
  const firstCellHeightM =
    (meshConfig.targetYPlus * op.dynamicViscosityPaS) /
    Math.max(1e-6, op.fluidDensityKgM3 * uTau);
  const firstCellHeightUm = firstCellHeightM * 1e6;

  // Adiabatic recovery wall temperature estimate
  const recoveryTempK = op.inletTempK * (1 + 0.89 * 0.18 * throatMach ** 2);

  return {
    envelope,
    effectiveFlowAreaMm2: Number(effectiveFlowAreaMm2.toFixed(1)),
    hydraulicDiameterMm: Number(hydraulicDiameterMm.toFixed(2)),
    swirlNumber: Number(swirlNumber.toFixed(3)),
    axialVelocityMs: Number(axialVelocityMs.toFixed(1)),
    throatMach: Number(throatMach.toFixed(3)),
    reynoldsNumber: Math.round(reynoldsNumber),
    pressureDropBar: Number(pressureDropBar.toFixed(3)),
    dischargeCoeff: Number(dischargeCoeff.toFixed(3)),
    firstCellHeightUm: Number(firstCellHeightUm.toFixed(1)),
    estimatedWallTempK: Number(recoveryTempK.toFixed(1)),
  };
}

export function computeAeroThermalReport(
  spec: ExtractedBlueprintSpec,
  meshConfig: MeshConfig,
): AeroThermalReport {
  const nominal = computeEnvelopePhysics(spec, 'NOMINAL', meshConfig);
  const mmc = computeEnvelopePhysics(spec, 'MMC', meshConfig);
  const lmc = computeEnvelopePhysics(spec, 'LMC', meshConfig);

  const f = getFeatureMap(spec, 'NOMINAL');
  const rShroudI = f.shroud_id / 2;
  const rHubO = f.hub_od / 2;
  const L = f.axial_length;
  const vaneSpan = Math.max(2, rShroudI - rHubO);
  const vaneChord =
    (L * 0.72) / Math.max(0.35, Math.cos((f.vane_exit_angle * Math.PI) / 180));

  // SOTA Upgrade #5: Invariant Semantic Boundary Patch Registry (solves Topological Naming Problem)
  const patches: SemanticPatch[] = [
    {
      name: 'inlet_cap',
      type: 'INLET',
      colorHex: '#06B6D4',
      areaMm2: Number((Math.PI * (rShroudI ** 2 - rHubO ** 2)).toFixed(1)),
      boundaryCondition: `massFlowInlet (${spec.operatingConditions.massFlowKgS} kg/s, ${spec.operatingConditions.inletTempK} K)`,
      invariantRule: 'Faces with normal (0, 0, -1) at Datum A plane Z = 0',
    },
    {
      name: 'outlet_cap',
      type: 'OUTLET',
      colorHex: '#F59E0B',
      areaMm2: Number(nominal.effectiveFlowAreaMm2.toFixed(1)),
      boundaryCondition: `pressureOutlet (${spec.operatingConditions.designPressureBar} bar)`,
      invariantRule: 'Faces with normal (0, 0, +1) at Z = axial_length',
    },
    {
      name: 'shroud_inner_wall',
      type: 'WALL',
      colorHex: '#64748B',
      areaMm2: Number((2 * Math.PI * rShroudI * L).toFixed(1)),
      boundaryCondition: `noSlipWall (Ra = ${spec.operatingConditions.surfaceRoughnessUm} um)`,
      invariantRule: 'Cylindrical faces radial_dist == shroud_id / 2 ± 0.05',
    },
    {
      name: 'hub_outer_wall',
      type: 'WALL',
      colorHex: '#94A3B8',
      areaMm2: Number((2 * Math.PI * rHubO * L).toFixed(1)),
      boundaryCondition: `noSlipWall (Ra = ${spec.operatingConditions.surfaceRoughnessUm} um)`,
      invariantRule: 'Cylindrical faces radial_dist == hub_od / 2 ± 0.05',
    },
    {
      name: 'vane_pressure_side',
      type: 'WALL',
      colorHex: '#10B981',
      areaMm2: Number((f.vane_count * vaneSpan * vaneChord).toFixed(1)),
      boundaryCondition: 'noSlipWall (inflation layers enabled)',
      invariantRule: 'Helical swept faces with positive azimuthal normal',
    },
    {
      name: 'vane_suction_side',
      type: 'WALL',
      colorHex: '#38BDF8',
      areaMm2: Number((f.vane_count * vaneSpan * vaneChord).toFixed(1)),
      boundaryCondition: 'noSlipWall (inflation layers enabled)',
      invariantRule: 'Helical swept faces with negative azimuthal normal',
    },
  ];

  // Mesh quality calculator driven by density, boundary layers, and vane complexity
  const densityMultiplier =
    meshConfig.density === 'COARSE' ? 0.55 : meshConfig.density === 'MEDIUM' ? 1.0 : 2.15;
  const baseTet = Math.round((145000 + f.vane_count * 12500) * densityMultiplier);
  const prismCells = Math.round(
    baseTet * 0.22 * (meshConfig.boundaryLayers / 5),
  );
  const totalCells = baseTet + prismCells;

  const minJacobian = Number(
    Math.min(
      0.92,
      Math.max(
        0.24,
        (meshConfig.density === 'FINE' ? 0.64 : meshConfig.density === 'MEDIUM' ? 0.52 : 0.34) -
          (f.vane_exit_angle > 52 ? 0.08 : 0) -
          (meshConfig.boundaryLayers > 8 ? 0.04 : 0),
      ),
    ).toFixed(3),
  );
  const maxSkewness = Number(
    Math.max(
      0.42,
      Math.min(
        0.89,
        (meshConfig.density === 'FINE' ? 0.58 : meshConfig.density === 'MEDIUM' ? 0.71 : 0.84) +
          (f.vane_exit_angle > 52 ? 0.04 : 0),
      ),
    ).toFixed(3),
  );
  const maxAspectRatio = Number(
    (
      14.5 +
      meshConfig.boundaryLayers * 3.8 * meshConfig.growthRate +
      (meshConfig.density === 'COARSE' ? 18 : 0)
    ).toFixed(1),
  );
  const minOrthoQuality = Number((1 - maxSkewness * 0.72).toFixed(3));
  const gatePassed = minJacobian >= 0.35 && maxSkewness <= 0.82 && maxAspectRatio <= 85;

  const qualityHistogram =
    meshConfig.density === 'FINE'
      ? [
          { bucket: '0.0–0.2', percent: 0.4, pass: true },
          { bucket: '0.2–0.4', percent: 3.1, pass: true },
          { bucket: '0.4–0.6', percent: 14.5, pass: true },
          { bucket: '0.6–0.8', percent: 39.0, pass: true },
          { bucket: '0.8–1.0', percent: 43.0, pass: true },
        ]
      : meshConfig.density === 'MEDIUM'
        ? [
            { bucket: '0.0–0.2', percent: 1.2, pass: true },
            { bucket: '0.2–0.4', percent: 6.8, pass: true },
            { bucket: '0.4–0.6', percent: 22.0, pass: true },
            { bucket: '0.6–0.8', percent: 41.0, pass: true },
            { bucket: '0.8–1.0', percent: 29.0, pass: true },
          ]
        : [
            { bucket: '0.0–0.2', percent: 4.8, pass: false },
            { bucket: '0.2–0.4', percent: 13.2, pass: true },
            { bucket: '0.4–0.6', percent: 31.0, pass: true },
            { bucket: '0.6–0.8', percent: 33.5, pass: true },
            { bucket: '0.8–1.0', percent: 17.5, pass: true },
          ];

  const mesh: MeshQualityMetrics = {
    totalCells,
    tetCells: baseTet,
    prismCells,
    minJacobian,
    maxSkewness,
    maxAspectRatio,
    minOrthoQuality,
    gatePassed,
    qualityHistogram,
  };

  // SOTA Upgrade #6: Tolerance-to-Aero-Thermal UQ Drift (LMC vs MMC)
  const areaDriftPercent = Number(
    (((lmc.effectiveFlowAreaMm2 - mmc.effectiveFlowAreaMm2) / Math.max(1, nominal.effectiveFlowAreaMm2)) * 100).toFixed(2),
  );
  const swirlDrift = Number((lmc.swirlNumber - mmc.swirlNumber).toFixed(3));
  const deltaPDriftBar = Number((mmc.pressureDropBar - lmc.pressureDropBar).toFixed(3));

  return {
    nominal,
    mmc,
    lmc,
    areaDriftPercent,
    swirlDrift,
    deltaPDriftBar,
    patches,
    mesh,
  };
}
