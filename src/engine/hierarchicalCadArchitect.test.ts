import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrepProofFromPromptVisualCritique,
  classifyPromptComplexity,
  evaluatePromptVisualCriticGate,
  runComplexAssemblyArchitect,
  validateTopologyAgainstPromptGraph,
  type HierarchicalAssemblyGraph,
} from './hierarchicalCadArchitect';

test('classifyPromptComplexity distinguishes simple parts vs complex NURBS/helical assemblies', () => {
  const simple = classifyPromptComplexity('Make a 50x40x10 mm aluminum spacer block');
  assert.equal(simple.tier, 'SIMPLE_PART');

  const turbo = classifyPromptComplexity(
    'Design a centrifugal turbocharger impeller inside a spiral volute casing with ceramic ball bearings',
  );
  assert.equal(turbo.tier, 'COMPLEX_ASSEMBLY');
  assert.ok(turbo.recommendedPrimitives.includes('rc.makeImpellerWheel'));
  assert.ok(turbo.recommendedPrimitives.includes('rc.makeSpiralVolute'));
  assert.ok(turbo.recommendedPrimitives.includes('rc.mateToPort'));

  const coil = classifyPromptComplexity(
    'Design a 4-body helical coil heat exchanger with curved manifold pipes and bolted flange cover',
  );
  assert.equal(coil.tier, 'COMPLEX_ASSEMBLY');
  assert.ok(coil.recommendedPrimitives.includes('rc.makeHelixSpring'));
  assert.ok(coil.recommendedPrimitives.includes('rc.makeCurvedPipe'));
  assert.ok(coil.minRequiredBodies >= 4);
});

test('validateTopologyAgainstPromptGraph rejects primitive 12-face boxes and accepts rich multi-body B-Reps', () => {
  const graph: HierarchicalAssemblyGraph = {
    partName: 'Centrifugal Turbopump',
    partNumber: 'HCA-900',
    complexityTier: 'COMPLEX_ASSEMBLY',
    architectureSummary: 'Impeller + volute + backplate',
    overallEnvelopeMm: [140, 140, 90],
    subsystems: [
      { key: 'volute', displayName: 'Volute', role: 'HOUSING', recommendedPrimitives: [], ports: [], keyFeatures: ['spiral'] },
      { key: 'impeller', displayName: 'Impeller', role: 'ROTOR', recommendedPrimitives: [], ports: [], keyFeatures: ['blades'] },
      { key: 'backplate', displayName: 'Backplate', role: 'FASTENER_HARDWARE', recommendedPrimitives: [], ports: [], keyFeatures: ['bolts'] },
    ],
    mateGraph: [],
    recommendedPrimitives: ['rc.makeImpellerWheel', 'rc.makeSpiralVolute'],
    orderedBuildRecipe: ['Step 1', 'Step 2', 'Step 3'],
    minRequiredFaces: 45,
    minRequiredBodies: 3,
    minRequiredSteps: 3,
    source: 'HEURISTIC_FALLBACK',
  };

  const crude = validateTopologyAgainstPromptGraph(graph, { faceCount: 12, bodyCount: 1, stepCount: 1 });
  assert.equal(crude.passed, false);
  assert.equal(crude.reasons.length, 3);

  const rich = validateTopologyAgainstPromptGraph(graph, { faceCount: 140, bodyCount: 3, stepCount: 4 });
  assert.equal(rich.passed, true);
  assert.equal(rich.reasons.length, 0);
});

test('evaluatePromptVisualCriticGate & buildBrepProofFromPromptVisualCritique enforce CADSmith quality bar', () => {
  const failCritique = {
    overallScore: 52,
    silhouetteMatch: 48,
    mechanicalDetailScore: 45,
    assemblyCoherenceScore: 60,
    featureCoveragePct: 50,
    verdict: 'FAIL' as const,
    matchedFeatures: ['main cylinder'],
    missingFeatures: ['twisted impeller blades', 'tangential spiral volute'],
    proportionErrors: [],
    surgicalRepairPlan: ['Use rc.makeImpellerWheel and rc.makeSpiralVolute'],
    summary: 'Too primitive',
  };
  const gateFail = evaluatePromptVisualCriticGate(failCritique, 0, 2);
  assert.equal(gateFail.shouldRepair, true);
  assert.match(gateFail.feedbackPrompt, /CADSMITH VISUAL JUDGE REJECTED/i);

  const passCritique = {
    overallScore: 88,
    silhouetteMatch: 86,
    mechanicalDetailScore: 90,
    assemblyCoherenceScore: 89,
    featureCoveragePct: 85,
    verdict: 'PASS' as const,
    matchedFeatures: ['helical coil', 'ASME flange', 'cap bolts'],
    missingFeatures: [],
    proportionErrors: [],
    surgicalRepairPlan: [],
    summary: 'High-fidelity multi-body assembly',
  };
  const gatePass = evaluatePromptVisualCriticGate(passCritique, 0, 2);
  assert.equal(gatePass.shouldRepair, false);

  const proof = buildBrepProofFromPromptVisualCritique(passCritique, {
    faceCount: 112,
    bodyCount: 5,
    volumeCm3: 220,
    boundingBoxMm: [152, 152, 185],
  });
  assert.equal(proof.passed, true);
  assert.equal(proof.passedCount, 4);
  assert.equal(proof.detected.solidCount, 5);
});

test('Complex Assembly 1: 5-Body Centrifugal Turbocharger Impeller & Spiral Volute compiles with 0.0 mm³ clash', async () => {
  const res = await runComplexAssemblyArchitect(
    'Design a 5-body centrifugal turbocharger compressor with twisted splitter-blade impeller and 345° spiral volute in Al 7075-T6',
  );
  assert.equal(res.eligible, true);
  assert.ok(res.winner && res.report);
  assert.equal(res.candidates.length, 3);
  const audit = res.winner.built.audit;
  console.log(
    `[Turbocharger] ${res.report.totalCompileTimeMs}ms | bodies=${audit.bodies?.length} | faces=${audit.faceCount} | vol=${audit.volumeCm3} cm³ | clash=${audit.pairwiseInterferenceMm3} mm³ | valid=${audit.isValid}`,
  );
  assert.equal(audit.isValid, true);
  assert.equal(audit.bodies?.length, 5);
  assert.equal(audit.pairwiseInterferenceMm3, 0, `Turbocharger clash: ${audit.warnings?.join('; ')}`);
  for (const c of res.candidates) {
    assert.equal(c.built.audit.pairwiseInterferenceMm3, 0, `Turbocharger variant ${c.summary.label} clash: ${c.built.audit.warnings?.join('; ')}`);
  }
  assert.ok(audit.faceCount >= 120, `Expected >= 120 faces, got ${audit.faceCount}`);
  assert.ok((res.winner.spec.kinematicJoints?.length ?? 0) >= 2);
});

test('Complex Assembly 2: 8-Body Articulated Robotic Parallel Gripper (Helical Pinion) compiles with 0.0 mm³ clash', async () => {
  const res = await runComplexAssemblyArchitect(
    'Design an 8-body articulated dual-jaw robotic parallel gripper with helical pinion drive and ISO 9409-1 flange in Al 7075-T6',
  );
  assert.equal(res.eligible, true);
  assert.ok(res.winner && res.report);
  assert.equal(res.candidates.length, 3);
  const audit = res.winner.built.audit;
  console.log(
    `[Robotic Gripper] ${res.report.totalCompileTimeMs}ms | bodies=${audit.bodies?.length} | faces=${audit.faceCount} | vol=${audit.volumeCm3} cm³ | clash=${audit.pairwiseInterferenceMm3} mm³ | valid=${audit.isValid}`,
  );
  assert.equal(audit.isValid, true);
  assert.equal(audit.bodies?.length, 8);
  assert.equal(audit.pairwiseInterferenceMm3, 0, `Gripper clash: ${audit.warnings?.join('; ')}`);
  for (const c of res.candidates) {
    assert.equal(c.built.audit.pairwiseInterferenceMm3, 0, `Gripper variant ${c.summary.label} clash: ${c.built.audit.warnings?.join('; ')}`);
  }
  assert.ok(audit.faceCount >= 120, `Expected >= 120 faces, got ${audit.faceCount}`);
  assert.equal(res.winner.spec.kinematicJoints?.length, 5);
});

test('Complex Assembly 3: 5-Body Helical Coil Heat Exchanger & ASME Pressure Vessel compiles with 0.0 mm³ clash', async () => {
  const res = await runComplexAssemblyArchitect(
    'Design a 5-body aerospace helical coil heat exchanger and ASME pressure vessel in 316L Stainless Steel rated for 45 bar',
  );
  assert.equal(res.eligible, true);
  assert.ok(res.winner && res.report);
  assert.equal(res.candidates.length, 3);
  const audit = res.winner.built.audit;
  console.log(
    `[Heat Exchanger] ${res.report.totalCompileTimeMs}ms | bodies=${audit.bodies?.length} | faces=${audit.faceCount} | vol=${audit.volumeCm3} cm³ | clash=${audit.pairwiseInterferenceMm3} mm³ | valid=${audit.isValid}`,
  );
  assert.equal(audit.isValid, true);
  assert.equal(audit.bodies?.length, 5);
  assert.equal(audit.pairwiseInterferenceMm3, 0, `Heat Exchanger clash: ${audit.warnings?.join('; ')}`);
  for (const c of res.candidates) {
    assert.equal(c.built.audit.pairwiseInterferenceMm3, 0, `Heat Exchanger variant ${c.summary.label} clash: ${c.built.audit.warnings?.join('; ')}`);
  }
  assert.ok(audit.faceCount >= 90, `Expected >= 90 faces, got ${audit.faceCount}`);
});
