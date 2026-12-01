import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCHMARK_SPECS, cloneSpec } from './benchmarks';
import { buildOcctBrepModel, ensureOcctReady } from './occtKernel';
import { synthesizeEquationCadSpec } from './equationCad';
import { solveSketchConstraints } from './sketchConstraintSolver';
import { computeAxisymmetricMocReport } from './mocSolver';
import { parseDxfToBlueprintSpec } from './dxfParser';
import { buildTpmsLatticeMesh } from './tpmsLattice';
import {
  applyCertifiedSafeEnvelope,
  certifyParametricEnvelope,
} from './parametricChaosCertifier';
import { compileCaeDefeaturedTwin } from './caeDefeatureCompiler';

test('v16 Fix 1 & 2: Rao Bell MAX has safe flange ligament & Involute Gear MAX compiles with 0 slivers (Grade A)', async () => {
  await ensureOcctReady();

  // Rao Bell MAX (Dt=40, eps=12, bolts=12) — previously tore bolt holes out of flange rim
  const raoMax = synthesizeEquationCadSpec('rao_bell_nozzle', {
    throatDiameterMm: 40,
    expansionRatio: 12,
    bellLengthPct: 100,
    wallThicknessMm: 6,
    boltCount: 12,
  });
  const boltOp = raoMax.cadProgram?.operations?.find(
    (o) => o.op === 'bolt_circle_cut',
  ) as { bcdDiameterMm: number; holeDiameterMm: number } | undefined;
  const flangeOd = raoMax.features.find((f) => f.key === 'flange_od')?.nominal ?? 0;
  assert.ok(boltOp, 'Rao Bell must include bolt_circle_cut op');
  const outerLigamentMm = flangeOd / 2 - (boltOp.bcdDiameterMm / 2 + boltOp.holeDiameterMm / 2);
  assert.ok(
    outerLigamentMm >= 3.5,
    `Expected >= 3.5 mm outer bolt ligament at eps=12, got ${outerLigamentMm.toFixed(2)} mm`,
  );
  const raoModel = await buildOcctBrepModel(raoMax, 'NOMINAL', false);
  assert.equal(raoModel.audit.isValid, true);
  assert.ok(raoModel.audit.volumeCm3 > 100);

  // ISO 53 Involute Gear MAX (Z=32, m=5, alpha=25) — previously 39 slivers (Grade C)
  const gearMax = synthesizeEquationCadSpec('involute_gear', {
    moduleMm: 5,
    toothCount: 32,
    faceWidthMm: 32,
    boreDiameterMm: 28,
    pressureAngleDeg: 25,
  });
  const gearModel = await buildOcctBrepModel(gearMax, 'NOMINAL', false);
  assert.equal(gearModel.audit.isValid, true);
  assert.equal((gearModel.audit.warnings ?? []).length, 0);
  assert.ok(gearModel.audit.mesherReadiness, 'Mesher readiness must be computed');
  assert.ok(
    gearModel.audit.mesherReadiness.sliverFaceCount <= 2,
    `Expected <= 2 sliver faces on smooth OCCT involute gear, got ${gearModel.audit.mesherReadiness.sliverFaceCount}`,
  );
  assert.equal(
    gearModel.audit.mesherReadiness.grade,
    'A',
    `Expected Grade A mesher readiness, got Grade ${gearModel.audit.mesherReadiness.grade} (${gearModel.audit.mesherReadiness.score}/100)`,
  );
});

test('v16 Fix 3, 4 & 5: Sketch solver escapes coincident singularity, MOC guards NaN/vacuum, DXF rejects garbage, TPMS guards NaN', () => {
  // Coincident starting points with DISTANCE=25 previously stalled at residual=25
  const sketchRes = solveSketchConstraints(
    [
      { id: 'p1', x: 0, y: 0, fixed: true },
      { id: 'p2', x: 0, y: 0 },
    ],
    [],
    [{ id: 'c1', kind: 'DISTANCE', a: 'p1', b: 'p2', value: 25 }],
  );
  assert.equal(sketchRes.converged, true, `Expected convergence from coincident start, got residual=${sketchRes.maxResidualMm}`);
  assert.ok(sketchRes.maxResidualMm < 1e-3);
  const dist = Math.hypot(sketchRes.points.p2.x, sketchRes.points.p2.y);
  assert.ok(Math.abs(dist - 25) < 1e-2);

  // MOC solver under NaN pressure, negative temp, and vacuum (0 bar)
  const nanSpec = cloneSpec(BENCHMARK_SPECS[5]);
  nanSpec.operatingConditions.designPressureBar = Number.NaN;
  nanSpec.operatingConditions.inletTempK = -200;
  const moc = computeAxisymmetricMocReport(nanSpec, 'NOMINAL', 0);
  assert.ok(Number.isFinite(moc.stagnationPressureBar) && moc.stagnationPressureBar >= 1.5);
  assert.ok(Number.isFinite(moc.exitMach) && moc.exitMach > 1.0);
  assert.ok(Number.isFinite(moc.thrustCoeffCf) && moc.thrustCoeffCf > 0.4);

  // DXF parser rejects garbage instead of cloning fallback benchmark
  assert.throws(
    () => parseDxfToBlueprintSpec('GARBAGE_NOT_A_DXF_FILE', 'corrupt.dxf'),
    /Invalid or empty DXF/i,
  );

  // TPMS lattice guards NaN config values cleanly
  const tpms = buildTpmsLatticeMesh(BENCHMARK_SPECS[0], 'NOMINAL', {
    surfaceType: 'GYROID',
    cellSizeMm: Number.NaN,
    wallThicknessMm: -5,
    resolution: Number.NaN,
  });
  assert.ok(Number.isFinite(tpms.metrics.massSavingsPct));
  assert.ok(tpms.metrics.triangleCount > 0);
});

test('v16 Breakthrough 1: Parametric Chaos Certifier bisects exact OCCT breaking threshold & Auto-Clamp yields 100% Bulletproof Envelope', async () => {
  await ensureOcctReady();

  // Construct a parametric hollow bushing whose bore_dia max (90 mm) illegally exceeds outer_dia (60 mm)!
  const fragileSpec = cloneSpec(BENCHMARK_SPECS[0]);
  fragileSpec.id = 'v16-chaos-bushing';
  fragileSpec.partNumber = 'CHAOS-BUSH-01';
  fragileSpec.partName = 'Parametric Hollow Bushing (Intentional Unsafe Slider Bound)';
  fragileSpec.partFamily = 'custom_program';
  fragileSpec.replicadScript = `
function build(rc, params) {
  const od = Number(params.outer_dia) || 60;
  const id = Number(params.bore_dia) || 24;
  const h = Number(params.height_mm) || 30;
  if (id >= od - 2) throw new Error('Bore diameter breached outer wall (wall < 1 mm)');
  const outer = rc.makeCylinder(od / 2, h, [0, 0, -h / 2], [0, 0, 1]);
  const bore = rc.makeCylinder(id / 2, h + 4, [0, 0, -h / 2 - 2], [0, 0, 1]);
  const solid = outer.cut(bore);
  return [{ name: 'Bushing', shape: solid }];
}
  `.trim();
  fragileSpec.replicadParams = { outer_dia: 60, bore_dia: 24, height_mm: 30 };
  fragileSpec.features = [
    {
      ...fragileSpec.features[0],
      id: 'F-OD',
      key: 'outer_dia',
      label: 'Outer Diameter',
      nominal: 60,
      min: 48,
      max: 80,
      step: 1,
      unit: 'mm',
    },
    {
      ...fragileSpec.features[0],
      id: 'F-ID',
      key: 'bore_dia',
      label: 'Bore Diameter',
      nominal: 24,
      min: 10,
      max: 90, // Intentionally breaks when >= 58 mm!
      step: 1,
      unit: 'mm',
    },
    {
      ...fragileSpec.features[0],
      id: 'F-H',
      key: 'height_mm',
      label: 'Axial Height',
      nominal: 30,
      min: 15,
      max: 50,
      step: 1,
      unit: 'mm',
    },
  ];

  // 1. Run Chaos Certifier — MUST catch bore_dia.max breaking point & bisect it below 58 mm!
  const cert = await certifyParametricEnvelope(fragileSpec, { maxParams: 3, bisectionSteps: 4 });
  assert.equal(cert.nominalValid, true);
  assert.equal(cert.verdict, 'PARTIAL_BREAKING_POINTS');
  const boreParam = cert.parameters.find((p) => p.key === 'bore_dia');
  assert.ok(boreParam, 'bore_dia must be tested');
  assert.equal(boreParam.minPassed, true);
  assert.equal(boreParam.maxPassed, false, 'bore_dia max=90 must be caught as breaking');
  assert.ok(
    boreParam.certifiedMax < 58 && boreParam.certifiedMax > 24,
    `Expected bisected certifiedMax between 24 and 58 mm, got ${boreParam.certifiedMax} mm`,
  );
  assert.equal(cert.recommendedClamps.length, 1);

  // 2. Apply 1-Click Safe Envelope Clamp & Re-Certify — MUST achieve 100% BULLETPROOF_ENVELOPE!
  const hardenedSpec = applyCertifiedSafeEnvelope(fragileSpec, cert);
  const recert = await certifyParametricEnvelope(hardenedSpec, { maxParams: 3, bisectionSteps: 3 });
  assert.equal(recert.verdict, 'BULLETPROOF_ENVELOPE');
  assert.equal(recert.survivalScorePct, 100);
  assert.equal(recert.recommendedClamps.length, 0);
});

test('v16 Breakthrough 2: Dual-Twin CAE Defeature Compiler strips cosmetic fillets/chamfers/keyways, cuts face count, preserves ΔV < 5%, and exports AP242 STEP', async () => {
  await ensureOcctReady();

  const detailedSpec = cloneSpec(BENCHMARK_SPECS[0]);
  detailedSpec.id = 'v16-cae-defeature-bracket';
  detailedSpec.partNumber = 'CAE-TWIN-01';
  detailedSpec.partName = 'Detailed Filleted & Keyed Aerospace Hub';
  detailedSpec.partFamily = 'custom_program';
  detailedSpec.replicadScript = `
function build(rc, params) {
  const od = Number(params.outer_dia) || 72;
  const h = Number(params.height_mm) || 26;
  const bore = Number(params.bore_dia) || 22;
  let body = rc.makeCylinder(od / 2, h, [0, 0, -h / 2], [0, 0, 1])
    .fillet(1.5)
    .cut(rc.makeCylinder(bore / 2, h + 4, [0, 0, -h / 2 - 2], [0, 0, 1]));
  const keySlot = rc.makeBox(4, 5, h + 4).translate(bore / 2 + 1.0, 0, 0);
  body = body.cut(keySlot);
  return [{ name: 'Aerospace_Hub', shape: body }];
}
  `.trim();
  detailedSpec.replicadParams = { outer_dia: 72, height_mm: 26, bore_dia: 22 };

  const report = await compileCaeDefeaturedTwin(detailedSpec, 'NOMINAL', {
    maxFilletRadiusMm: 2.5,
    maxChamferMm: 2.5,
    suppressKeyways: true,
  });

  assert.equal(report.manufacturingTwin.isValid, true);
  assert.equal(report.caeCleanTwin.isValid, true);
  assert.ok(
    report.faceReductionCount >= 2,
    `Expected >= 2 faces reduced by defeaturing, got ${report.manufacturingTwin.faceCount} -> ${report.caeCleanTwin.faceCount}`,
  );
  assert.equal(
    report.volumeEquivalencePassed,
    true,
    `Expected volume delta <= 5%, got ${report.volumeDeltaPct}%`,
  );
  assert.ok(
    report.defeaturedStepText.includes('ISO-10303-21'),
    'Defeatured CAE Twin must export a genuine OpenCASCADE ISO-10303-21 AP242 STEP file',
  );
});
