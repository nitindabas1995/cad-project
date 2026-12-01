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

export function isInternalFlowPart(spec: ExtractedBlueprintSpec): boolean {
  if (spec.partFamily === 'precision_lathe_spool') return false;
  if (
    spec.partFamily === 'axial_swirler' ||
    spec.partFamily === 'coaxial_injector' ||
    spec.partFamily === 'cryogenic_flange'
  ) {
    return true;
  }
  // Custom programs: check operating conditions, named selections, or keywords
  const op = spec.operatingConditions;
  if ((op.massFlowKgS ?? 0) > 0.005 || (op.designPressureBar ?? 1.013) > 2.0) {
    return true;
  }
  const hasFlowSelection = (spec.cadProgram?.namedSelections ?? []).some(
    (ns) => ns.role === 'INLET' || ns.role === 'OUTLET',
  );
  if (hasFlowSelection) return true;
  const text = `${spec.partName} ${spec.cadProgram?.summary ?? ''}`.toLowerCase();
  return /nozzle|swirler|injector|diffuser|venturi|impeller|turbine|valve|manifold|pipe|duct|flange|combustor/.test(
    text,
  );
}

export function hasInternalVanes(spec: ExtractedBlueprintSpec): boolean {
  if (spec.partFamily === 'axial_swirler' || spec.partFamily === 'coaxial_injector') {
    return true;
  }
  if (spec.partFamily === 'precision_lathe_spool' || spec.partFamily === 'cryogenic_flange') {
    return false;
  }
  return (spec.cadProgram?.operations ?? []).some((op) => op.op === 'polar_blade_array');
}

function computeEnvelopePhysics(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope,
  meshConfig: MeshConfig,
  flowPart: boolean,
  vaned: boolean,
): AeroThermalEnvelopeMetrics {
  const f = getFeatureMap(spec, envelope);
  const op = spec.operatingConditions;

  if (!flowPart) {
    return {
      envelope,
      effectiveFlowAreaMm2: 0,
      hydraulicDiameterMm: 0,
      swirlNumber: 0,
      axialVelocityMs: 0,
      throatMach: 0,
      reynoldsNumber: 0,
      pressureDropBar: 0,
      dischargeCoeff: 0,
      firstCellHeightUm: 0,
      estimatedWallTempK: Number((op.inletTempK || 298).toFixed(1)),
    };
  }

  const rShroudI = Math.max(3, (f.shroud_id || f.hub_bore || 24) / 2); // mm
  const rHubO = vaned ? Math.min(rShroudI - 2, (f.hub_od || 10) / 2) : 0; // mm
  const alphaRad = vaned ? ((f.vane_exit_angle || 0) * Math.PI) / 180 : 0;
  const vaneCount = vaned ? Math.max(0, f.vane_count || 0) : 0;

  // Annular / circular area minus vane blockage at exit plane
  const grossAnnulusMm2 = Math.PI * Math.max(10, rShroudI ** 2 - rHubO ** 2);
  const vaneBlockageMm2 = vaned
    ? vaneCount *
      Math.max(2, rShroudI - rHubO) *
      ((f.vane_thickness || 1.5) / Math.max(0.35, Math.cos(alphaRad)))
    : 0;
  const effectiveFlowAreaMm2 = Math.max(20, grossAnnulusMm2 - vaneBlockageMm2);
  const areaM2 = effectiveFlowAreaMm2 * 1e-6;

  // Wetted perimeter (inner shroud + optional outer hub + 2 sides per vane)
  const wettedPerimeterMm =
    2 * Math.PI * (rShroudI + rHubO) + 2 * vaneCount * Math.max(0, rShroudI - rHubO);
  const hydraulicDiameterMm = (4 * effectiveFlowAreaMm2) / Math.max(1, wettedPerimeterMm);
  const dhM = hydraulicDiameterMm * 1e-3;

  // Beer & Chigier axial swirler Swirl Number (0 for unvaned pipes/nozzles/flanges)
  const hubRatio = vaned
    ? Math.min(0.92, Math.max(0.1, rHubO / Math.max(rHubO + 1, rShroudI)))
    : 0;
  const swirlNumber = vaned
    ? (2 / 3) *
      ((1 - hubRatio ** 3) / Math.max(0.05, 1 - hubRatio ** 2)) *
      Math.tan(alphaRad)
    : 0;

  // Flow velocity, Mach, Reynolds, Pressure Drop
  const massFlow = Math.max(0.001, op.massFlowKgS || 0.05);
  const rho = Math.max(0.1, op.fluidDensityKgM3 || 1.225);
  const mu = Math.max(1e-7, op.dynamicViscosityPaS || 1.81e-5);
  const axialVelocityMs = massFlow / Math.max(1e-6, rho * areaM2);
  const totalVelocityMs = axialVelocityMs / Math.max(0.35, Math.cos(alphaRad));

  // Approximate speed of sound for medium (cryo liquid vs high-T gas premix)
  const speedOfSoundMs = rho > 200 ? 860 : Math.sqrt(1.36 * 287 * Math.max(80, op.inletTempK || 300));
  const throatMach = totalVelocityMs / speedOfSoundMs;
  const reynoldsNumber = (rho * totalVelocityMs * dhM) / mu;

  // Minor loss coefficient K scales with swirl turning + blockage + roughness
  const blockageRatio = Math.min(0.75, vaneBlockageMm2 / Math.max(1, grossAnnulusMm2));
  const lossCoeffK =
    (vaned ? 1.15 : 0.45) +
    1.45 * Math.tan(alphaRad) ** 2 +
    2.4 * blockageRatio ** 2 +
    (op.surfaceRoughnessUm || 3.2) * 0.04;
  const deltaPPa = 0.5 * rho * axialVelocityMs ** 2 * lossCoeffK;
  const pressureDropBar = deltaPPa / 1e5;
  const dischargeCoeff = 1 / Math.sqrt(Math.max(1.05, lossCoeffK));

  // Skin friction (Schlichting correlation) -> first cell height for target y+
  const cf = 0.058 * Math.pow(Math.max(1000, reynoldsNumber), -0.2);
  const tauW = 0.5 * rho * totalVelocityMs ** 2 * cf;
  const uTau = Math.sqrt(Math.max(1e-6, tauW / rho));
  const firstCellHeightM =
    (meshConfig.targetYPlus * mu) / Math.max(1e-6, rho * uTau);
  const firstCellHeightUm = firstCellHeightM * 1e6;

  // Adiabatic recovery wall temperature estimate
  const recoveryTempK = (op.inletTempK || 300) * (1 + 0.89 * 0.18 * throatMach ** 2);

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
  const flowPart = isInternalFlowPart(spec);
  const vaned = hasInternalVanes(spec);

  const nominal = computeEnvelopePhysics(spec, 'NOMINAL', meshConfig, flowPart, vaned);
  const mmc = computeEnvelopePhysics(spec, 'MMC', meshConfig, flowPart, vaned);
  const lmc = computeEnvelopePhysics(spec, 'LMC', meshConfig, flowPart, vaned);

  const f = getFeatureMap(spec, 'NOMINAL');
  const rOuter = Math.max(5, (f.flange_od || f.shroud_od || 40) / 2);
  const rShroudI = Math.max(3, (f.shroud_id || f.hub_bore || 24) / 2);
  const rHubO = vaned ? Math.min(rShroudI - 2, (f.hub_od || 10) / 2) : 0;
  const L = Math.max(5, f.axial_length || 40);

  let patches: SemanticPatch[];

  if (!flowPart) {
    // Structural / Mechanical part: honest FEA boundary selections (no fabricated CFD inlet/outlet/vanes)
    const endFaceArea = Number((Math.PI * rOuter * rOuter).toFixed(1));
    const outerCylArea = Number((2 * Math.PI * rOuter * L).toFixed(1));
    const boreR = Math.max(0, (f.hub_bore || 0) / 2);
    patches = [
      {
        name: 'datum_a_fixed_support',
        type: 'INLET',
        colorHex: '#06B6D4',
        areaMm2: endFaceArea,
        boundaryCondition: 'Fixed Support / Axial Seating Face (Z = Z_min)',
        invariantRule: 'Planar face with normal (0, 0, -1) at Datum A plane',
      },
      {
        name: 'datum_top_load_face',
        type: 'OUTLET',
        colorHex: '#F59E0B',
        areaMm2: endFaceArea,
        boundaryCondition: 'Applied Axial / Bearing Load Face (Z = Z_max)',
        invariantRule: 'Planar face with normal (0, 0, +1) at opposite axial end',
      },
      {
        name: 'outer_envelope_wall',
        type: 'WALL',
        colorHex: '#64748B',
        areaMm2: outerCylArea,
        boundaryCondition: `Ambient Convection (298 K, Ra = ${spec.operatingConditions.surfaceRoughnessUm} um)`,
        invariantRule: 'Outer cylindrical / planar envelope faces',
      },
    ];
    if (boreR > 1.5) {
      patches.push({
        name: 'central_bore_bearing_seat',
        type: 'WALL',
        colorHex: '#94A3B8',
        areaMm2: Number((2 * Math.PI * boreR * L).toFixed(1)),
        boundaryCondition: 'Cylindrical Support / Shaft Interference Contact',
        invariantRule: `Internal coaxial cylindrical faces R == ${(boreR).toFixed(1)} ± 0.1 mm`,
      });
    }
  } else {
    // Internal flow part: emit flow patches and ONLY include vane patches when vanes actually exist
    const vaneSpan = Math.max(2, rShroudI - rHubO);
    const vaneChord =
      (L * 0.72) / Math.max(0.35, Math.cos(((f.vane_exit_angle || 0) * Math.PI) / 180));

    patches = [
      {
        name: 'inlet_cap',
        type: 'INLET',
        colorHex: '#06B6D4',
        areaMm2: Number((Math.PI * Math.max(10, rShroudI ** 2 - rHubO ** 2)).toFixed(1)),
        boundaryCondition: `massFlowInlet (${spec.operatingConditions.massFlowKgS} kg/s, ${spec.operatingConditions.inletTempK} K)`,
        invariantRule: 'Faces with normal (0, 0, -1) at Datum A plane Z = Z_min',
      },
      {
        name: 'outlet_cap',
        type: 'OUTLET',
        colorHex: '#F59E0B',
        areaMm2: Number(nominal.effectiveFlowAreaMm2.toFixed(1)),
        boundaryCondition: `pressureOutlet (${spec.operatingConditions.designPressureBar} bar)`,
        invariantRule: 'Faces with normal (0, 0, +1) at Z = Z_max',
      },
      {
        name: 'internal_flow_wall',
        type: 'WALL',
        colorHex: '#64748B',
        areaMm2: Number((2 * Math.PI * rShroudI * L).toFixed(1)),
        boundaryCondition: `noSlipWall (Ra = ${spec.operatingConditions.surfaceRoughnessUm} um)`,
        invariantRule: 'Internal wetted bore / shroud wall faces',
      },
    ];

    if (vaned) {
      patches.push(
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
          areaMm2: Number(((f.vane_count || 8) * vaneSpan * vaneChord).toFixed(1)),
          boundaryCondition: 'noSlipWall (inflation layers enabled)',
          invariantRule: 'Helical swept faces with positive azimuthal normal',
        },
        {
          name: 'vane_suction_side',
          type: 'WALL',
          colorHex: '#38BDF8',
          areaMm2: Number(((f.vane_count || 8) * vaneSpan * vaneChord).toFixed(1)),
          boundaryCondition: 'noSlipWall (inflation layers enabled)',
          invariantRule: 'Helical swept faces with negative azimuthal normal',
        },
      );
    }
  }

  // Mesh sizing target estimate driven by density, boundary layers, and actual feature complexity
  const densityMultiplier =
    meshConfig.density === 'COARSE' ? 0.55 : meshConfig.density === 'MEDIUM' ? 1.0 : 2.15;
  const effectiveVaneCount = vaned ? f.vane_count || 8 : 0;
  const baseTet = Math.round((85000 + (flowPart ? 60000 : 0) + effectiveVaneCount * 12500) * densityMultiplier);
  const prismCells = flowPart
    ? Math.round(baseTet * 0.22 * (meshConfig.boundaryLayers / 5))
    : 0;
  const totalCells = baseTet + prismCells;

  const minJacobian = Number(
    Math.min(
      0.92,
      Math.max(
        0.24,
        (meshConfig.density === 'FINE' ? 0.64 : meshConfig.density === 'MEDIUM' ? 0.52 : 0.34) -
          (vaned && (f.vane_exit_angle || 0) > 52 ? 0.08 : 0) -
          (flowPart && meshConfig.boundaryLayers > 8 ? 0.04 : 0),
      ),
    ).toFixed(3),
  );
  const maxSkewness = Number(
    Math.max(
      0.42,
      Math.min(
        0.89,
        (meshConfig.density === 'FINE' ? 0.58 : meshConfig.density === 'MEDIUM' ? 0.71 : 0.84) +
          (vaned && (f.vane_exit_angle || 0) > 52 ? 0.04 : 0),
      ),
    ).toFixed(3),
  );
  const maxAspectRatio = Number(
    (
      14.5 +
      (flowPart ? meshConfig.boundaryLayers * 3.8 * meshConfig.growthRate : 6.0) +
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

  // Tolerance-to-Aero-Thermal UQ Drift (LMC vs MMC)
  const areaDriftPercent = flowPart
    ? Number(
        (((lmc.effectiveFlowAreaMm2 - mmc.effectiveFlowAreaMm2) / Math.max(1, nominal.effectiveFlowAreaMm2)) * 100).toFixed(2),
      )
    : 0;
  const swirlDrift = vaned ? Number((lmc.swirlNumber - mmc.swirlNumber).toFixed(3)) : 0;
  const deltaPDriftBar = flowPart ? Number((mmc.pressureDropBar - lmc.pressureDropBar).toFixed(3)) : 0;

  return {
    isFlowPart: flowPart,
    hasVanes: vaned,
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
