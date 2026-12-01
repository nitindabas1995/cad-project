import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady, buildOcctAssemblyModel } from './occtKernel';
import {
  solveSketchConstraints,
  solveTangentLinkProfile,
} from './sketchConstraintSolver';
import {
  computeSheetMetalFlatPattern,
  lookupIsoBearingFromPrompt,
  lookupStandardFlangeFromPrompt,
} from './engineeringStandards';
import { evaluateMeshingSpurGearKinematics } from './kinematicAssemblySolver';
import { runClosedLoopPhysicsOptimizer } from './closedLoopPhysicsOptimizer';
import { compileSymbolicCad } from './symbolicCadCompiler';
import type { ExtractedBlueprintSpec } from './types';

function makeSpecFromSymbolic(prompt: string): ExtractedBlueprintSpec {
  const res = compileSymbolicCad(prompt);
  assert.equal(res.eligible, true, `Expected symbolic eligible for: ${prompt} (${res.reason})`);
  assert.equal(res.verified, true, `Expected symbolic verified for: ${prompt} (${res.reason})`);
  assert.ok(res.plan && res.script && res.params);

  return {
    schemaVersion: '3.0.0',
    id: `spec-test-${Date.now()}`,
    partNumber: res.plan.partNumber,
    partName: res.plan.partName,
    material: res.plan.material,
    alloyDensityKgM3: res.plan.alloyDensityKgM3,
    partFamily: 'custom_program',
    draftingStandard: 'ASME_Y14_5_2018',
    projectionAngle: 'THIRD_ANGLE',
    units: 'mm',
    revision: 'A',
    titleBlockNotes: [],
    operatingConditions: {
      fluidMedium: 'Air',
      fluidDensityKgM3: 1.225,
      dynamicViscosityPaS: 1.81e-5,
      inletTempK: 300,
      designPressureBar: 20,
      massFlowKgS: 0.1,
      targetYPlus: 1,
      surfaceRoughnessUm: 1.6,
    },
    reconstructionClockingOffsetDeg: 0,
    replicadScript: res.script,
    features: res.plan.parameters.map((p, idx) => ({
      id: `f_${idx}`,
      key: p.key,
      label: p.label,
      unit: p.unit,
      nominal: p.nominal,
      min: Math.max(0.5, p.nominal * 0.25),
      max: p.nominal * 3,
      step: p.unit === 'count' ? 1 : 0.5,
      tolPlus: 0.1,
      tolMinus: 0.1,
      materialSense: 'NEUTRAL',
      sourceView: 'TOP',
      bboxNorm: [0.1, 0.1, 0.2, 0.1],
      confidence: 0.99,
      status: 'VERIFIED',
      semanticFaceTag: p.key,
    })),
    datums: [],
    resolutionAuditLog: [],
    sourceKind: 'PROMPT_SYNTHESIS',
  };
}

// ============================================================================
// PILLAR 1: 2D GEOMETRIC CONSTRAINT SKETCH SOLVER & C1-TANGENT LINKAGE B-REP
// ============================================================================

test('Pillar 1: 2D LM Constraint Solver converges with DOF=0 and <1e-4 mm residual', () => {
  const report = solveSketchConstraints(
    [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 52, y: 4 },
      { id: 'p2', x: 48, y: 34 },
      { id: 'p3', x: -3, y: 28 },
    ],
    [],
    [
      { id: 'c1', kind: 'HORIZONTAL', a: 'p0', b: 'p1' },
      { id: 'c2', kind: 'DISTANCE', a: 'p0', b: 'p1', value: 60 },
      { id: 'c3', kind: 'VERTICAL', a: 'p0', b: 'p3' },
      { id: 'c4', kind: 'DISTANCE', a: 'p0', b: 'p3', value: 40 },
      { id: 'c5', kind: 'HORIZONTAL', a: 'p3', b: 'p2' },
      { id: 'c6', kind: 'VERTICAL', a: 'p1', b: 'p2' },
    ],
  );

  assert.equal(report.converged, true);
  assert.equal(report.status, 'FULLY_CONSTRAINED');
  assert.equal(report.degreesOfFreedom, 0);
  assert.ok(report.maxResidualMm < 1e-4, `Expected residual < 1e-4, got ${report.maxResidualMm}`);
  assert.ok(Math.abs(report.points.p2.x - 60) < 1e-3);
  assert.ok(Math.abs(report.points.p2.y - 40) < 1e-3);
});

test('Pillar 1: External Tangent Link Profile solves exact C1 tangency and compiles in OCCT 8.0', async () => {
  await ensureOcctReady();
  const sol = solveTangentLinkProfile(20, 12, 75);
  assert.equal(sol.solveReport.converged, true);
  assert.equal(sol.solveReport.degreesOfFreedom, 0);
  assert.ok(sol.solveReport.maxResidualMm < 1e-4);

  // Check geometric tangency: radius vector perpendicular to tangent line
  const r1Vec = [sol.topA[0] - sol.c1[0], sol.topA[1] - sol.c1[1]];
  const tVec = [sol.topB[0] - sol.topA[0], sol.topB[1] - sol.topA[1]];
  const dot = r1Vec[0] * tVec[0] + r1Vec[1] * tVec[1];
  assert.ok(Math.abs(Math.hypot(r1Vec[0], r1Vec[1]) - 20) < 1e-2);
  assert.ok(Math.abs(dot) < 0.05, `Expected perpendicular radius & tangent, dot=${dot}`);

  const prompt =
    'Create a tangent crank arm with 40 mm drive hub and 24 mm end hub, 75 mm center-to-center, 12 mm thick, with 20 mm and 10 mm bores';
  const compiled = compileSymbolicCad(prompt);
  assert.equal(compiled.eligible, true, compiled.reason);
  assert.equal(compiled.verified, true, compiled.reason);
  assert.equal(compiled.contract.baseKind, 'TANGENT_LINK');
  assert.ok(compiled.equationsSolved.some((eq) => eq.includes('2D LM Sketch Solver')));
});

// ============================================================================
// PILLAR 2: ENGINEERING STANDARDS LIBRARY & SHEET-METAL K-FACTOR ENGINE
// ============================================================================

test('Pillar 2: ASME B16.5 & DIN 2576 Standard Flanges auto-hydrate and pass 100% OCCT B-Rep Proof', async () => {
  await ensureOcctReady();

  const asme = lookupStandardFlangeFromPrompt('Create an ASME B16.5 NPS 2" Class 150 flange');
  assert.ok(asme);
  assert.equal(asme.outerDiameterMm, 152.4);
  assert.equal(asme.boltCount, 4);
  assert.equal(asme.pcdMm, 120.7);

  const asmeCompiled = compileSymbolicCad('Create an ASME B16.5 NPS 2 inch Class 150 flange');
  assert.equal(asmeCompiled.eligible, true, asmeCompiled.reason);
  assert.equal(asmeCompiled.verified, true, asmeCompiled.reason);
  assert.equal(asmeCompiled.proof?.score, 100);
  assert.ok(asmeCompiled.plan?.partName.includes('ASME B16.5'));

  const dinCompiled = compileSymbolicCad('Create a DIN 2576 DN80 PN10 flange');
  assert.equal(dinCompiled.eligible, true, dinCompiled.reason);
  assert.equal(dinCompiled.verified, true, dinCompiled.reason);
  assert.equal(dinCompiled.proof?.score, 100);
  assert.equal(dinCompiled.params?.outer_diameter, 200);
  assert.equal(dinCompiled.params?.bolt_count, 8);
  assert.equal(dinCompiled.params?.bolt_circle_dia, 160);
});

test('Pillar 2: ISO 15 Ball Bearing housing seat (6204 H7) & Sheet-Metal K-Factor Flat-Pattern B-Rep', async () => {
  await ensureOcctReady();

  const brg = lookupIsoBearingFromPrompt('Pillow block housing for a 6204 ball bearing');
  assert.ok(brg);
  assert.equal(brg.outerDiameterMm, 47);

  const pbCompiled = compileSymbolicCad(
    'Create a pillow block bearing housing for a 6204 ball bearing, 130 mm long, 36 mm wide, 16 mm base thickness',
  );
  assert.equal(pbCompiled.eligible, true, pbCompiled.reason);
  assert.equal(pbCompiled.verified, true, pbCompiled.reason);
  assert.equal(pbCompiled.params?.bearing_bore_dia, 47);
  assert.ok(pbCompiled.equationsSolved.some((e) => e.includes('6204') && e.includes('H7')));

  const smMetrics = computeSheetMetalFlatPattern({
    profileKind: 'U_CHANNEL',
    webWidthMm: 100,
    flangeHeightMm: 40,
    extrudeLengthMm: 80,
    thicknessMm: 2,
    innerRadiusMm: 3,
    kFactor: 0.42,
  });
  // BA = (pi/2) * (3 + 0.42*2) = 6.0319 mm; OSSB = 5 mm; BD = 10 - 6.032 = 3.968 mm
  assert.ok(Math.abs(smMetrics.bendAllowanceMm - 6.032) < 0.02);
  assert.ok(Math.abs(smMetrics.bendDeductionMm - 3.968) < 0.02);
  assert.ok(Math.abs(smMetrics.developedFlatWidthMm - (180 - 2 * 3.968)) < 0.05);

  const smCompiled = compileSymbolicCad(
    'Create a 2 mm thick sheet-metal U-channel 100 mm wide, 40 mm flange height, 80 mm long with 3 mm inner bend radius and K-factor 0.42',
  );
  assert.equal(smCompiled.eligible, true, smCompiled.reason);
  assert.equal(smCompiled.verified, true, smCompiled.reason);
  assert.equal(smCompiled.contract.baseKind, 'SHEET_METAL');
  assert.ok(smCompiled.equationsSolved.some((e) => e.includes('Developed Flat-Pattern')));
});

// ============================================================================
// PILLAR 3: LIVE OCCT FEATURE-DRIVEN KINEMATIC ASSEMBLY & CONJUGATE GEAR MESH
// ============================================================================

test('Pillar 3: Live OCCT Assembly auto-discovers 6× Ø8 holes & Ø50 bore, solves mates, and verifies 0 clash', async () => {
  await ensureOcctReady();
  const flangeSpec = makeSpecFromSymbolic(
    'Create a circular flange 120 mm in outer diameter and 12 mm thick, with a 50 mm central bore. Add six 8 mm bolt holes equally spaced on a 90 mm pitch circle diameter (PCD)',
  );

  const asm = await buildOcctAssemblyModel(flangeSpec, 'NOMINAL', 0);
  assert.equal(asm.audit.matingMode, 'BOLTED_FLANGE');
  assert.equal(asm.audit.clashStatus, 'CLASH_FREE');
  assert.equal(asm.audit.interferenceVolumeMm3, 0);
  assert.ok(asm.audit.mates && asm.audit.mates.length >= 3, 'Expected >= 3 solved kinematic mates');
  assert.ok(asm.audit.mates.some((m) => m.kind === 'CONCENTRIC_BORE' && m.satisfied));
  assert.ok(asm.audit.mates.some((m) => m.kind === 'PLANAR_FLUSH' && m.satisfied));
  assert.ok(asm.audit.mates.some((m) => m.kind === 'COAXIAL' && m.satisfied && m.residualMm === 0));
  assert.equal(asm.components.length, 4);
  assert.equal(asm.components[3].qty, 6);
});

test('Pillar 3: Conjugate Meshing Spur Gear Kinematics proves 0 mm³ tooth clash across rotation angles', async () => {
  await ensureOcctReady();
  for (const angle of [0, 15, 37]) {
    const gearReport = evaluateMeshingSpurGearKinematics({
      moduleMm: 2.5,
      z1: 18,
      z2: 24,
      faceWidthMm: 10,
      driverAngleDeg: angle,
    });
    assert.equal(gearReport.centerDistanceMm, 52.5);
    assert.equal(gearReport.gearRatio, Number((24 / 18).toFixed(4)));
    assert.equal(
      gearReport.meshStatus,
      'CLEAR',
      `Gear tooth clash detected at ${angle}°: ${gearReport.interferenceVolumeMm3} mm³`,
    );
    assert.equal(gearReport.interferenceVolumeMm3, 0);
  }
});

// ============================================================================
// PILLAR 4: GENERAL-PURPOSE CLOSED-LOOP PHYSICS-DRIVEN AUTO-OPTIMIZER
// ============================================================================

test('Pillar 4: Closed-Loop Optimizer thickens under-designed flange and slims over-engineered flange in live OCCT', async () => {
  await ensureOcctReady();

  // Case A: Under-designed thin flange (5 mm Al 6061 under 50 bar pressure, target FoS 2.0) -> MUST thicken
  const thinSpec = makeSpecFromSymbolic(
    'Create a circular flange 140 mm in outer diameter and 5 mm thick, with a 50 mm central bore. Add six 8 mm bolt holes equally spaced on a 105 mm pitch circle diameter (PCD)',
  );
  const optThick = runClosedLoopPhysicsOptimizer(thinSpec, {
    mode: 'PRESSURE_BAR',
    magnitude: 50,
    targetFos: 2.0,
  });
  assert.equal(optThick.occtVerified, true);
  assert.equal(optThick.feasible, true);
  assert.ok(optThick.baseline.factorOfSafety < 2.0, `Expected thin baseline FoS < 2.0, got ${optThick.baseline.factorOfSafety}`);
  assert.ok(optThick.optimized.factorOfSafety >= 2.0, `Expected optimized FoS >= 2.0, got ${optThick.optimized.factorOfSafety}`);
  const tAfterThick = optThick.nextSpec.features.find((f) => f.key === 'plate_thickness')?.nominal ?? 0;
  assert.ok(tAfterThick > 5, `Expected thickness to increase > 5 mm, got ${tAfterThick}`);

  // Case B: Over-engineered thick flange (24 mm under 5 bar, target FoS 2.0) -> MUST slim down & save mass
  const heavySpec = makeSpecFromSymbolic(
    'Create a circular flange 120 mm in outer diameter and 24 mm thick, with a 50 mm central bore. Add six 8 mm bolt holes equally spaced on a 90 mm pitch circle diameter (PCD)',
  );
  const optLight = runClosedLoopPhysicsOptimizer(heavySpec, {
    mode: 'PRESSURE_BAR',
    magnitude: 5,
    targetFos: 2.0,
  });
  assert.equal(optLight.occtVerified, true);
  assert.equal(optLight.feasible, true);
  assert.ok(optLight.optimized.factorOfSafety >= 2.0);
  assert.ok(
    optLight.optimized.estimatedMassGrams < optLight.baseline.estimatedMassGrams,
    `Expected mass savings: ${optLight.baseline.estimatedMassGrams}g -> ${optLight.optimized.estimatedMassGrams}g`,
  );

  // Case C: Finned Heatsink Thermal Optimization (45 W, T_j <= 85 °C)
  const hsSpec = makeSpecFromSymbolic(
    'Create an aluminum heatsink 80 mm long, 60 mm wide, 4 mm base thickness with 6 parallel cooling fins 12 mm tall and 2 mm thick',
  );
  const optThermal = runClosedLoopPhysicsOptimizer(hsSpec, {
    mode: 'THERMAL_WATTS',
    magnitude: 45,
    targetFos: 1.5,
    maxJunctionTempC: 85,
    ambientTempC: 25,
  });
  assert.equal(optThermal.occtVerified, true);
  assert.equal(optThermal.feasible, true);
  assert.ok(
    (optThermal.optimized.junctionTempC ?? 999) <= 85.1,
    `Expected T_j <= 85 C, got ${optThermal.optimized.junctionTempC}`,
  );
});
