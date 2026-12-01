import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady, buildPrimaryOcctSolidForAudit } from './occtKernel';
import { compileSymbolicCad } from './symbolicCadCompiler';
import {
  autoHealDfmViolations,
  runOcctDfmAudit,
} from './dfmManufacturabilityEngine';
import { exploreGenerativeParetoFrontier } from './generativeDesignExplorer';
import { solveTangentLinkProfile } from './sketchConstraintSolver';
import type { ExtractedBlueprintSpec } from './types';

function makeSpecFromSymbolic(prompt: string): ExtractedBlueprintSpec {
  const res = compileSymbolicCad(prompt);
  assert.equal(res.eligible, true, `Expected symbolic eligible for: ${prompt} (${res.reason})`);
  assert.equal(res.verified, true, `Expected symbolic verified for: ${prompt} (${res.reason})`);
  assert.ok(res.plan && res.script && res.params);

  return {
    schemaVersion: '3.0.0',
    id: `spec-v8-test-${Date.now()}`,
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
      designPressureBar: 25,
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

test('v8.0 Breakthrough 1: Live OCCT 8.0 DFM Audit detects unsafe thin wall + tight hole tear-out ligament and 1-Click Auto-Heal certifies Grade A', async () => {
  await ensureOcctReady();

  // Start with a valid flange, then inject an unsafe 1.2 mm thin wall + dangerously tight outer edge ligament
  const spec = makeSpecFromSymbolic(
    'Create a circular flange 120 mm in outer diameter and 12 mm thick, with a 50 mm central bore. Add six 8 mm bolt holes equally spaced on a 90 mm pitch circle diameter (PCD)',
  );
  const fThick = spec.features.find((f) => f.key === 'plate_thickness' || f.key === 'wall_thickness');
  const fPcd = spec.features.find((f) => f.key === 'bolt_circle_dia');
  assert.ok(fThick && fPcd, 'Flange spec must expose plate_thickness and bolt_circle_dia');
  fThick.nominal = 1.2; // Below CNC 1.5 mm minimum wall
  fPcd.nominal = 109; // Outer ligament = (60 - 54.5) - 4 = 1.5 mm (< 0.85 * 8 = 6.8 mm!)

  const solid = await buildPrimaryOcctSolidForAudit(spec);
  try {
    const beforeReport = runOcctDfmAudit(solid, spec);
    assert.ok(
      beforeReport.failCount >= 1 || beforeReport.warnCount >= 1,
      `Expected DFM violations on unsafe flange, got score ${beforeReport.overallScore}`,
    );
    assert.ok(
      beforeReport.autoHealableCount >= 1,
      `Expected at least 1 auto-healable DFM violation, got ${beforeReport.autoHealableCount}`,
    );
    assert.ok(beforeReport.cost.buyToFlyRatio >= 1.0, 'Buy-to-Fly ratio must be >= 1.0');
    assert.ok(
      beforeReport.cost.unitCostQty1Usd > beforeReport.cost.unitCostQty100Usd,
      'Qty 1 CNC unit cost must amortize setup above Qty 100 unit cost',
    );
  } finally {
    solid.delete();
  }

  // Run 1-Click Auto-Heal in live OCCT 8.0
  const healed = autoHealDfmViolations(spec);
  assert.equal(healed.healed, true, 'Auto-Heal must repair DFM violations');
  assert.ok(healed.fixesApplied.length >= 1, 'Auto-Heal must report concrete fixes applied');
  assert.ok(
    healed.afterScore > healed.beforeScore,
    `Expected score improvement (${healed.beforeScore} -> ${healed.afterScore})`,
  );
  assert.ok(
    healed.afterScore >= 85,
    `Expected healed DFM score >= 85, got ${healed.afterScore}`,
  );
});

test('v8.0 Breakthrough 1B: Live OCCT 8.0 DFM Audit detects sharp 90° rectangular slot corners and computes authentic billet Buy-to-Fly & CNC pricing', async () => {
  await ensureOcctReady();

  const spec = makeSpecFromSymbolic(
    'Create a flat base plate 120 mm long, 80 mm wide, and 8 mm thick. Cut four 6.6 mm diameter through-holes located 10 mm inset from each of the four corners. Cut a rectangular slot 40 mm long by 15 mm wide dead center through the plate.',
  );

  const solid = await buildPrimaryOcctSolidForAudit(spec);
  try {
    const report = runOcctDfmAudit(solid, spec);
    assert.ok(report.checks.length >= 4, 'Must evaluate at least 4 live OCCT DFM rules');
    const pocketCheck = report.checks.find((c) => c.id === 'dfm_pocket_corners');
    assert.ok(pocketCheck, 'Must include internal pocket corner accessibility check');
    assert.equal(
      pocketCheck.status,
      'WARN',
      `Rectangular slot with sharp 90° corners should trigger WARN, got ${pocketCheck.status}`,
    );
    assert.ok(report.cost.partVolumeCm3 > 50 && report.cost.partVolumeCm3 < 85);
    assert.ok(report.cost.billetVolumeCm3 > report.cost.partVolumeCm3);
    assert.ok(report.cost.cncCycleTimeMin > 1);
  } finally {
    solid.delete();
  }
});

test('v8.0 Breakthrough 2: Live OCCT 8.0 Multi-Candidate Generative Pareto Explorer synthesizes 4 verified B-Rep variants with monotonic mass trade-off', async () => {
  await ensureOcctReady();

  const spec = makeSpecFromSymbolic(
    'Design a DIN 2576 PN10 DN80 slip-on flange in 316L stainless steel',
  );

  const report = exploreGenerativeParetoFrontier(spec, {
    mode: 'PRESSURE_BAR',
    magnitude: 35,
    targetFos: 2.0,
  });

  assert.equal(report.candidates.length, 4, 'Must synthesize all 4 generative archetypes');
  assert.ok(report.paretoCount >= 1, 'At least 1 candidate must be Pareto-optimal');

  const ultraLight = report.candidates.find((c) => c.id === 'ULTRA_LIGHT');
  const heavyDuty = report.candidates.find((c) => c.id === 'HEAVY_DUTY');
  const lowCost = report.candidates.find((c) => c.id === 'LOW_COST_DFM');
  assert.ok(ultraLight && heavyDuty && lowCost, 'Expected ULTRA_LIGHT, HEAVY_DUTY, LOW_COST_DFM');

  for (const cand of report.candidates) {
    assert.equal(cand.occtVerified, true, `${cand.id} must be live OCCT-verified`);
    assert.ok(cand.volumeCm3 > 0 && cand.massGrams > 0, `${cand.id} must have positive B-Rep mass`);
    assert.ok(cand.faceCount >= 6, `${cand.id} must have valid B-Rep topology`);
    assert.ok(cand.unitCostQty100Usd > 0, `${cand.id} must compute real CNC unit cost`);
  }

  assert.ok(
    ultraLight.massGrams <= heavyDuty.massGrams,
    `Ultra-Light (${ultraLight.massGrams}g) should not exceed Heavy-Duty (${heavyDuty.massGrams}g)`,
  );
  assert.ok(
    heavyDuty.factorOfSafety >= ultraLight.factorOfSafety - 0.05,
    `Heavy-Duty FoS (${heavyDuty.factorOfSafety}) should be >= Ultra-Light FoS (${ultraLight.factorOfSafety})`,
  );
});

test('v8.0 Breakthrough 3: Interactive 2D LM Constraint Sketch Lab preset math converges to DOF=0 and C1 tangency', () => {
  const solved = solveTangentLinkProfile(24, 14, 110);
  assert.equal(solved.solveReport.converged, true, 'LM solver must converge');
  assert.equal(solved.solveReport.degreesOfFreedom, 0, 'Solved tangent link must have DOF=0 (fully constrained)');
  assert.ok(
    solved.solveReport.maxResidualMm < 1e-6,
    `Expected machine-precision residual, got ${solved.solveReport.maxResidualMm}`,
  );
  // Verify tangency orthogonality at both contact points (normalized cosine = 0 for exact 90°)
  const dx = solved.topB[0] - solved.topA[0];
  const dy = solved.topB[1] - solved.topA[1];
  const tangLen = Math.hypot(dx, dy);
  const cos1 = ((solved.topA[0] - 0) * dx + (solved.topA[1] - 0) * dy) / (24 * tangLen);
  const cos2 = ((solved.topB[0] - 110) * dx + (solved.topB[1] - 0) * dy) / (14 * tangLen);
  assert.ok(Math.abs(cos1) < 1e-5, `Big boss C1 tangency violated: cos1=${cos1}`);
  assert.ok(Math.abs(cos2) < 1e-5, `Small boss C1 tangency violated: cos2=${cos2}`);
});
