import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeApexEngineeringBrief,
  runApexAutonomousArchitect,
} from './apexCadArchitect';

test('Apex Brain analyzes & auto-repairs 5-body epicyclic planetary gearbox', async () => {
  // Deliberately request non-assemblable 17T sun + 48T ring (17 + 48 = 65; 65 % 3 !== 0)
  const prompt =
    'Design a 5-body planetary gearbox in 4140 steel with a 17-tooth sun gear and 48-tooth ring gear at module 2 mm transmitting 25 Nm torque';
  const brief = analyzeApexEngineeringBrief(prompt);
  assert.equal(brief.eligible, true);
  assert.equal(brief.archetype, 'PLANETARY_GEARBOX');
  assert.ok(
    brief.autoRepairs.length >= 1,
    'Should auto-repair non-assemblable planetary tooth sum (Z_s + Z_r) mod 3 !== 0',
  );
  assert.equal(
    (brief.solvedParams.sun_teeth + brief.solvedParams.ring_teeth) % 3,
    0,
    'Repaired planetary sun + ring tooth sum must be divisible by 3',
  );

  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.ok(result.winner);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.winner.built.audit.isValid, true);
  assert.equal(result.winner.summary.bodyCount, 5, 'Planetary gearbox must compile 5 distinct solids');
  assert.ok(
    result.winner.summary.pairwiseInterferenceMm3 <= 0.1,
    `Expected 0.0 mm³ interference, got ${result.winner.summary.pairwiseInterferenceMm3}`,
  );
  assert.equal(
    result.winner.built.bodyMeshes?.length,
    5,
    'Should emit 5 separate tessellated bodyMeshes for multi-material rendering & kinematics',
  );
  assert.ok(
    (result.winner.spec.kinematicJoints?.length ?? 0) >= 4,
    'Should emit kinematic joints for sun + 3 orbiting planets',
  );
});

test('Apex Brain compiles 3-body 16T:28T meshing spur gear train with 0.0 mm³ clash and exact -16/28 ratio', async () => {
  const prompt =
    'Design a meshing spur gear train in 4140 Alloy Steel: 16-tooth driver pinion meshing with a 28-tooth driven gear, module 2.5 mm, transmitting 18 Nm torque at FoS 2.2 on a precision bearing carrier base.';
  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.ok(result.winner);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.winner.built.audit.isValid, true);
  assert.equal(result.winner.summary.bodyCount, 3);
  assert.equal(result.winner.built.bodyMeshes?.length, 3);
  assert.ok(
    result.winner.summary.pairwiseInterferenceMm3 <= 0.1,
    `Expected 0.0 mm³ clash, got ${result.winner.summary.pairwiseInterferenceMm3}`,
  );

  const drivenJoint = result.winner.spec.kinematicJoints?.find((j) =>
    j.bodyName.toLowerCase().includes('driven'),
  );
  assert.ok(drivenJoint, 'Should emit driven gear revolute joint');
  assert.ok(
    Math.abs((drivenJoint.omegaRatio ?? 0) - -16 / 28) < 0.002,
    `Expected exact conjugate gear ratio -16/28, got ${drivenJoint.omegaRatio}`,
  );

  const baseline = result.candidates.find((c) => c.summary.id === 'BASELINE');
  const lightweight = result.candidates.find((c) => c.summary.id === 'LIGHTWEIGHT');
  const stiff = result.candidates.find((c) => c.summary.id === 'HIGH_STIFFNESS');
  assert.ok(baseline && lightweight && stiff);
  assert.ok(
    lightweight.summary.massGrams < baseline.summary.massGrams,
    'LIGHTWEIGHT variant must be lighter than BASELINE',
  );
  assert.ok(
    stiff.summary.massGrams > baseline.summary.massGrams,
    'HIGH_STIFFNESS variant must be stiffer/heavier than BASELINE',
  );
});

test('Apex Brain auto-hydrates NEMA 23 + SKF 6204 + ISO 4762 counterbores and repairs thin plate', async () => {
  const prompt =
    'Design a 4 mm thick NEMA 23 motor mount with an SKF 6204 ball bearing seat and M5 counterbored bolts in Al 6061-T6';
  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.ok(result.winner && result.report);
  assert.ok(
    result.report.standardsApplied.some((s) => s.designation.includes('NEMA 23')),
    'Must hydrate NEMA 23 motor standard',
  );
  assert.ok(
    result.report.standardsApplied.some((s) => s.designation.includes('6204')),
    'Must hydrate SKF 6204 bearing standard',
  );
  assert.ok(
    result.report.autoRepairs.length >= 1,
    'Must auto-repair 4 mm plate that is too thin for SKF 6204 bearing width & M5 counterbore',
  );
  assert.equal(result.winner.built.audit.isValid, true);
});

test('Apex Brain solves cantilever bending physics & evolves 3 valid Al 7075 bracket variants', async () => {
  const prompt =
    'Design an aerospace cantilever L-bracket in Al 7075-T6 supporting a 5000 N vertical load at 90 mm cantilever reach with 4× M6 mounting bolts and FoS 2.5';
  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.ok(result.winner && result.report);
  assert.equal(result.candidates.length, 3);
  assert.ok(
    result.report.physicsEquations.some((eq) => /bending|beam|moment/i.test(eq)),
    'Must record solved cantilever beam bending equation',
  );
  for (const c of result.candidates) {
    assert.equal(c.built.audit.isValid, true, `${c.summary.id} must be BRepCheck VALID`);
    assert.ok(c.summary.volumeCm3 > 10, `${c.summary.id} must have non-trivial solid volume`);
  }
  const base = result.candidates.find((c) => c.summary.id === 'BASELINE')!;
  const light = result.candidates.find((c) => c.summary.id === 'LIGHTWEIGHT')!;
  const stiff = result.candidates.find((c) => c.summary.id === 'HIGH_STIFFNESS')!;
  assert.ok(light.summary.massGrams < base.summary.massGrams);
  assert.ok(stiff.summary.massGrams > base.summary.massGrams);
});

test('Apex Brain auto-repairs colliding flange PCD/OD and cuts AS568 O-ring face-seal groove', async () => {
  const prompt =
    'Design a 100 mm OD pressure flange in 316L Stainless Steel rated for 80 bar with a 65 mm central bore, six M8 bolts on 75 mm PCD, and an AS568 O-ring face seal groove';
  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.ok(result.winner && result.report);
  assert.ok(
    result.report.autoRepairs.length >= 2,
    'Should auto-repair both colliding PCD and insufficient rim OD edge distance',
  );
  assert.ok(
    result.report.standardsApplied.some((s) => s.standard.includes('AS568')),
    'Should hydrate AS568 static face seal gland standard',
  );
  assert.equal(result.winner.built.audit.isValid, true);
});

test('Apex Brain compiles 2-body bolted hydraulic manifold with 0.0 mm³ clash and PRISMATIC cover joint', async () => {
  const prompt =
    'Design a 2-body bolted hydraulic manifold assembly with removable seal cover and AS568 O-ring gland in Al 7075-T6 rated for 140 bar';
  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.ok(result.winner);
  assert.equal(result.winner.built.audit.isValid, true);
  assert.equal(result.winner.summary.bodyCount, 2);
  assert.ok(result.winner.summary.pairwiseInterferenceMm3 <= 0.1);
  assert.ok(
    result.winner.spec.kinematicJoints?.some((j) => j.kind === 'PRISMATIC'),
    'Bolted manifold cover should have a PRISMATIC reciprocating kinematic joint',
  );
});

test('Apex Brain composes 6-body NEMA 23 + SKF 6204 Actuator Drivetrain with custom bridged housing and 0.0 mm³ clash', async () => {
  const prompt =
    'Design a complete NEMA 23 actuator drivetrain with SKF 6204 output bearing, flexible jaw shaft coupling, stepped drive shaft, CNC bridged housing, and bolted retainer cap for 12 Nm torque in Al 7075';
  const result = await runApexAutonomousArchitect(prompt);
  assert.equal(result.eligible, true);
  assert.equal(result.brief.archetype, 'COMPOSABLE_ACTUATOR_DRIVETRAIN');
  assert.ok(result.winner && result.report);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.winner.built.audit.isValid, true);
  assert.equal(result.winner.summary.bodyCount, 6);
  assert.equal(result.winner.built.bodyMeshes?.length, 6, 'Expected 6 distinct per-body tessellated meshes');
  assert.ok(
    result.winner.summary.pairwiseInterferenceMm3 <= 0.1,
    `Expected 0.0 mm³ clash across 6 mated bodies, got ${result.winner.summary.pairwiseInterferenceMm3}`,
  );
  assert.ok(
    (result.winner.spec.kinematicJoints?.filter((j) => j.kind === 'REVOLUTE').length ?? 0) >= 3,
    'Expected rotating coupling, drive shaft, and bearing cage REVOLUTE joints',
  );
});

