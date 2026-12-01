import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import { ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';
import {
  buildBlueprintPlanPromptBlock,
  critiqueRenderedCadVsBlueprint,
  deconstructBlueprintToEngineeringPlan,
  evaluateVisualCriticGate,
  validateTopologyAgainstBlueprintPlan,
  type BlueprintReconstructionPlan,
} from './blueprintVisionArchitect';
import { resetPrimaryQuotaCooldown } from './geminiRetry';
import { runCadAgent } from './cadAgentRunner';

const SAMPLE_ACTUATOR_PLAN: BlueprintReconstructionPlan = {
  partName: 'Hyper-Precision Multi-Stage Actuator & Sensor Manifold',
  partNumber: 'HP-ACT-MNF-01',
  material: '316L Stainless Steel',
  alloyDensityKgM3: 7990,
  projectionStandard: 'THIRD_ANGLE',
  complexityTier: 'MULTI_STAGE_ASSEMBLY',
  overallEnvelopeMm: [125, 74, 58],
  coordinateConvention: 'X = length [-62..+63], Y = width [-37..+37], Z = height [0..58]',
  minRequiredFaces: 38,
  minRequiredSteps: 4,
  primaryBodySummary:
    'Prismatic CNC manifold block with 4 bolted corner mounting ears, central stepped turret & coaxial internal bore, stepped right-side actuator sleeve, counterbored side sensor ports, and external drive spur gear.',
  mandatoryFeatures: [
    {
      id: 'F1',
      name: 'Main Prismatic Manifold Block',
      category: 'MAIN_HOUSING',
      axis: 'MULTI',
      approxDimensionsMm: '92×66×44 mm',
      placementHint: 'Centered on X=0, Y=0, Z=[0..44]',
    },
    {
      id: 'F2',
      name: 'Four Corner Bolted Mounting Ears',
      category: 'MOUNTING_EARS',
      axis: 'Z',
      approxDimensionsMm: 'R9 ears with Ø6.6 holes, 12 mm thick',
      placementHint: 'Base Z=[0..12] at all 4 block corners',
    },
    {
      id: 'F3',
      name: 'Upper Stepped Actuator Turret & Coaxial Bore',
      category: 'TOP_TURRET',
      axis: 'Z',
      approxDimensionsMm: 'Ø46×10 base + Ø34×8 collar, stepped Ø26/Ø16 through bore',
      placementHint: 'Top face Z=44',
    },
    {
      id: 'F4',
      name: 'Right-Side Stepped Output Sleeve',
      category: 'PROTRUDING_SLEEVE',
      axis: 'X',
      approxDimensionsMm: 'Ø32×14 + Ø22×16 with Ø12 coaxial bore',
      placementHint: '+X face at X=46, Y=0, Z=22',
    },
    {
      id: 'F5',
      name: 'Side Counterbored Sensor & Hydraulic Ports',
      category: 'SIDE_PORTS',
      axis: 'Y',
      approxDimensionsMm: '2× Ø8 thru / Ø14×4 cbore on -Y face',
      placementHint: 'Front face Y=-33',
    },
    {
      id: 'F6',
      name: 'Internal Drive Spur Gear Cartridge',
      category: 'GEAR_OR_SPLINE',
      axis: 'Z',
      approxDimensionsMm: '16T m=1.5 × 8 mm with Ø10 bore',
      placementHint: 'Concentric with main turret',
    },
  ],
  orderedBuildSteps: [
    'Build prismatic manifold block with rc.makeBoxAt',
    'Add 4 bolted corner mounting ears via rc.addCornerMountingEars',
    'Fuse upper stepped turret and right-side stepped actuator sleeve via rc.makeSteppedCylinder',
    'Cut coaxial stepped vertical and horizontal fluid bores + side counterbored sensor ports via rc.cutCounterboredPort',
    'Add external drive spur gear via rc.makeSpurGear and edge chamfers',
  ],
  ocrCautionNotes: ['Visual aspect ratios prioritized over dense micro-dimension labels'],
};

test('v9.0 Sandbox Builders: makeSteppedCylinder, addCornerMountingEars, cutCounterboredPort, makeSpurGear compile a watertight OCCT 8.0 Actuator Manifold', async () => {
  await ensureOcctReady();

  const script = `
function build(rc, params) {
  let block = rc.makeBoxAt(-46, 46, -32, 32, 0, 44);
  block = rc.addCornerMountingEars(block, {
    xMin: -46, xMax: 46, yMin: -32, yMax: 32,
    z0: 0, thickness: 12, earRadius: 9, holeDia: 6.6, protrusion: 6
  });
  const topTurret = rc.makeSteppedCylinder(
    [{ dia: 46, len: 10 }, { dia: 34, len: 8 }],
    'Z',
    [0, 0, 43.5]
  );
  block = rc.safeFuse(block, topTurret, 'top_turret');
  const sideSleeve = rc.makeSteppedCylinder(
    [{ dia: 32, len: 14 }, { dia: 22, len: 14 }],
    'X',
    [45.5, 0, 22]
  );
  block = rc.safeFuse(block, sideSleeve, 'side_sleeve');
  const steppedBore = rc.makeSteppedCylinder(
    [{ dia: 26, len: 24 }, { dia: 16, len: 46 }],
    '-Z',
    [0, 0, 64]
  );
  block = rc.safeCut(block, steppedBore, 'central_stepped_bore');
  block = rc.cutCounterboredPort(block, {
    origin: [-20, -32, 22], axis: 'Y', thruDia: 8, cboreDia: 14, cboreDepth: 4, totalDepth: 36
  });
  block = rc.cutCounterboredPort(block, {
    origin: [20, -32, 22], axis: 'Y', thruDia: 8, cboreDia: 14, cboreDepth: 4, totalDepth: 36
  });
  const driveGear = rc.makeSpurGear({
    teeth: 16, moduleMm: 1.4, thicknessMm: 7, boreDiaMm: 12, origin: [0, 0, 61], axis: 'Z'
  });
  return [
    { name: 'Manifold Housing', shape: block },
    { name: 'Actuator Drive Gear', shape: driveGear }
  ];
}`;

  const res = executeReplicadSandbox(script, {});
  try {
    assert.equal(res.bodies.length, 2, 'Should produce 2 valid mechanical bodies');
    assert.equal(res.bodies[0].isValid, true, 'Manifold housing must be OCCT-valid');
    assert.equal(res.bodies[1].isValid, true, 'Spur gear must be OCCT-valid');
    assert.ok(
      res.bodies[0].faceCount >= 40,
      `Expected rich manifold topology >= 40 faces, got ${res.bodies[0].faceCount}`,
    );
    assert.ok(
      res.bodies[1].faceCount >= 50,
      `Expected toothed 16T spur gear >= 50 faces, got ${res.bodies[1].faceCount}`,
    );
    assert.ok(res.bodies[0].volumeCm3 > 150, `Expected manifold volume > 150 cm³, got ${res.bodies[0].volumeCm3}`);
  } finally {
    res.solid.delete();
    res.fluidCavity.delete();
  }
});

test('v9.0 Anti-Crude Topological Gate rejects bare box+pipe placeholder and accepts detailed actuator manifold', () => {
  // Crude 9-face flat plate + pipe (exact failure mode from user screenshot!)
  const crudeCheck = validateTopologyAgainstBlueprintPlan(SAMPLE_ACTUATOR_PLAN, {
    faceCount: 9,
    stepCount: 2,
    bodyCount: 1,
    boundingBoxMm: [120, 60, 80],
  });
  assert.equal(crudeCheck.passed, false, 'Crude 9-face box+pipe MUST be rejected');
  assert.ok(
    crudeCheck.reasons.some((r) => r.includes('UNDER-DETAILED TOPOLOGY')),
    'Must explicitly flag UNDER-DETAILED TOPOLOGY',
  );
  assert.ok(
    crudeCheck.reasons.some((r) => r.includes('INSUFFICIENT INCREMENTAL BUILD DEPTH')),
    'Must explicitly flag INSUFFICIENT INCREMENTAL BUILD DEPTH',
  );

  // Authentic multi-feature manifold passes cleanly
  const goodCheck = validateTopologyAgainstBlueprintPlan(SAMPLE_ACTUATOR_PLAN, {
    faceCount: 64,
    stepCount: 5,
    bodyCount: 2,
    boundingBoxMm: [124, 72, 62],
  });
  assert.equal(goodCheck.passed, true, `Detailed manifold should pass gate: ${goodCheck.reasons.join('; ')}`);

  const promptBlock = buildBlueprintPlanPromptBlock(SAMPLE_ACTUATOR_PLAN);
  assert.ok(promptBlock.includes('MULTI_STAGE_ASSEMBLY'));
  assert.ok(promptBlock.includes('Four Corner Bolted Mounting Ears'));
});

test('v9.0 Visual Critic Gate forces repair on low fidelity score and accepts >= 76/100', () => {
  const rejectGate = evaluateVisualCriticGate(
    {
      fidelityScore: 22,
      silhouetteMatch: 25,
      internalSectionMatch: 10,
      featureCoveragePct: 18,
      verdict: 'REJECT_CRUDE',
      matchedFeatures: ['Rectangular block'],
      missingFeatures: ['4 corner mounting ears', 'Stepped right-side sleeve', 'Internal stepped bore'],
      proportionErrors: ['Main slab too thin vertically'],
      surgicalRepairPlan: ['Use rc.addCornerMountingEars', 'Fuse right-side stepped sleeve'],
      summary: 'Crude slab + cylinder missing 80% of manifold features.',
    },
    0,
    2,
  );
  assert.equal(rejectGate.accept, false);
  assert.equal(rejectGate.shouldRepair, true);
  assert.ok(rejectGate.feedbackPrompt.includes('4 corner mounting ears'));

  const passGate = evaluateVisualCriticGate(
    {
      fidelityScore: 84,
      silhouetteMatch: 86,
      internalSectionMatch: 80,
      featureCoveragePct: 85,
      verdict: 'PASS',
      matchedFeatures: ['Block', '4 corner ears', 'Stepped turret', 'Side sleeve', 'Sensor ports'],
      missingFeatures: [],
      proportionErrors: [],
      surgicalRepairPlan: [],
      summary: 'High visual fidelity across orthographic & cutaway views.',
    },
    1,
    2,
  );
  assert.equal(passGate.accept, true);
  assert.equal(passGate.shouldRepair, false);
});

test('v9.0 Closed-Loop CAD Agent enforces Gate 1 (Render), Gate 2 (Anti-Crude), and Gate 3 (Visual Critic repair loop)', async () => {
  await ensureOcctReady();

  let agentTurnIdx = 0;
  let criticCallCount = 0;

  const mockAi = {
    models: {
      generateContent: async (req: { config?: { responseMimeType?: string } }) => {
        // Distinguish Independent Visual Critic JSON calls from CAD Agent tool-calling turns
        if (req?.config?.responseMimeType === 'application/json') {
          criticCallCount++;
          if (criticCallCount === 1) {
            return {
              text: JSON.stringify({
                fidelityScore: 48,
                silhouetteMatch: 55,
                internalSectionMatch: 40,
                featureCoveragePct: 45,
                verdict: 'NEEDS_REFINEMENT',
                matchedFeatures: ['Main housing block', 'Corner ears'],
                missingFeatures: ['Side counterbored sensor ports', 'Right-side stepped sleeve'],
                proportionErrors: [],
                surgicalRepairPlan: ['Add side counterbored sensor ports with rc.cutCounterboredPort'],
                summary: 'Missing side ports and sleeve.',
              }),
            };
          }
          return {
            text: JSON.stringify({
              fidelityScore: 86,
              silhouetteMatch: 88,
              internalSectionMatch: 84,
              featureCoveragePct: 85,
              verdict: 'PASS',
              matchedFeatures: ['Main housing block', 'Corner ears', 'Stepped turret', 'Side sleeve', 'Sensor ports'],
              missingFeatures: [],
              proportionErrors: [],
              surgicalRepairPlan: [],
              summary: 'Blueprint geometry verified across all views.',
            }),
          };
        }

        agentTurnIdx++;
        if (agentTurnIdx === 1) {
          // Turn 1: Agent tries to be lazy — builds ONLY a crude box + pipe and immediately calls finalize_assembly WITHOUT render_inspection_views!
          return {
            candidates: [{ content: { role: 'model', parts: [] } }],
            functionCalls: [
              {
                name: 'define_design_plan',
                args: {
                  partName: 'Actuator Manifold',
                  coordinateConvention: 'Z-up',
                  expectedBodies: ['manifold'],
                  parameters: [{ key: 'block_len', label: 'Block Length', nominal: 92, unit: 'mm' }],
                  featureChecklist: ['Main block', 'Corner ears', 'Stepped bore', 'Side ports'],
                },
              },
              {
                name: 'run_cad_step',
                args: {
                  title: 'Crude slab and pipe',
                  code: `bodies.manifold = rc.safeFuse(rc.makeBoxAt(-46, 46, -32, 32, 0, 14), rc.makeCylinder(12, 60, [0, 0, -10]), 'pipe');`,
                },
              },
              {
                name: 'finalize_assembly',
                args: { summaryNote: 'Done early' },
              },
            ],
          };
        }

        if (agentTurnIdx === 2) {
          // Gate 1 blocked finalize -> agent renders inspection views and tries to finalize crude model again (will hit Gate 2 Anti-Crude!)
          return {
            candidates: [{ content: { role: 'model', parts: [] } }],
            functionCalls: [
              { name: 'render_inspection_views', args: {} },
              { name: 'finalize_assembly', args: { summaryNote: 'Still crude' } },
            ],
          };
        }

        if (agentTurnIdx === 3) {
          // Gate 2 Anti-Crude blocked finalize -> agent rolls back and builds a real 4-step manifold!
          return {
            candidates: [{ content: { role: 'model', parts: [] } }],
            functionCalls: [
              { name: 'rollback_to_step', args: { stepNumber: 0, reason: 'Replace crude slab with full manifold block' } },
              {
                name: 'run_cad_step',
                args: {
                  title: 'Step 1: Prismatic CNC manifold block',
                  code: `const L = params.block_len || 92; bodies.manifold = rc.makeBoxAt(-L/2, L/2, -32, 32, 0, 44);`,
                },
              },
              {
                name: 'run_cad_step',
                args: {
                  title: 'Step 2: 4 bolted corner mounting ears',
                  code: `bodies.manifold = rc.addCornerMountingEars(bodies.manifold, { thickness: 12, earRadius: 9, holeDia: 6.6, protrusion: 6 });`,
                },
              },
              {
                name: 'run_cad_step',
                args: {
                  title: 'Step 3: Upper stepped turret & central bore',
                  code: `bodies.manifold = rc.safeFuse(bodies.manifold, rc.makeSteppedCylinder([{ dia: 46, len: 10 }, { dia: 34, len: 8 }], 'Z', [0, 0, 43.5]), 'turret');`,
                },
              },
              {
                name: 'run_cad_step',
                args: {
                  title: 'Step 4: Stepped central bore',
                  code: `bodies.manifold = rc.safeCut(bodies.manifold, rc.makeSteppedCylinder([{ dia: 26, len: 24 }, { dia: 16, len: 48 }], '-Z', [0, 0, 64]), 'bore');`,
                },
              },
              { name: 'render_inspection_views', args: {} },
              { name: 'finalize_assembly', args: { summaryNote: 'First detailed pass' } },
            ],
          };
        }

        // Turn 4: Gate 3 Visual Critic rejected at 48/100 -> agent adds missing side ports & sleeve, re-renders, and passes at 86/100!
        return {
          candidates: [{ content: { role: 'model', parts: [] } }],
          functionCalls: [
            {
              name: 'run_cad_step',
              args: {
                title: 'Step 5: Side stepped sleeve & counterbored sensor ports',
                code: `bodies.manifold = rc.safeFuse(bodies.manifold, rc.makeSteppedCylinder([{ dia: 32, len: 14 }, { dia: 22, len: 14 }], 'X', [45.5, 0, 22]), 'sleeve');
bodies.manifold = rc.cutCounterboredPort(bodies.manifold, { origin: [-20, -32, 22], axis: 'Y', thruDia: 8, cboreDia: 14, cboreDepth: 4, totalDepth: 34 });
bodies.manifold = rc.cutCounterboredPort(bodies.manifold, { origin: [20, -32, 22], axis: 'Y', thruDia: 8, cboreDia: 14, cboreDepth: 4, totalDepth: 34 });`,
              },
            },
            { name: 'render_inspection_views', args: {} },
            { name: 'finalize_assembly', args: { summaryNote: 'Visual critic certified' } },
          ],
        };
      },
    },
  } as unknown as Pick<GoogleGenAI, 'models'>;

  const result = await runCadAgent({
    ai: mockAi,
    mode: 'BLUEPRINT_2D_TO_3D',
    userPrompt: 'Reconstruct actuator manifold from blueprint',
    blueprintPlan: SAMPLE_ACTUATOR_PLAN,
    referenceImages: [{ mimeType: 'image/png', data: 'AAAA', label: 'Test sheet' }],
    enableVisualCritic: true,
    maxTurns: 8,
  });

  assert.equal(result.ok, true, 'Agent must converge to verified manifold');
  assert.equal(criticCallCount, 2, 'Visual Critic must have audited twice (reject 48 -> repair -> pass 86)');
  assert.ok(result.visualFidelity, 'Result must include visualFidelity scorecard');
  assert.equal(result.visualFidelity.fidelityScore, 86);
  assert.equal(result.brepProof?.passed, true, 'B-Rep visual proof must pass');
  assert.ok(
    result.trace.some((t) => t.title.includes('Blocked finalize — 6-view visual render required')),
    'Gate 1 must block finalize before visual render',
  );
  assert.ok(
    result.trace.some((t) => t.title.includes('Anti-Crude Gate rejected')),
    'Gate 2 must reject crude 9-face slab+pipe',
  );
  assert.ok(
    result.trace.some((t) => t.title.includes('Visual Fidelity Critic: 48/100')),
    'Gate 3 must log initial rejection from Visual Critic',
  );
  assert.ok(
    result.trace.some((t) => t.title.includes('Visual Fidelity Critic: 86/100')),
    'Gate 3 must log passing score after repair',
  );
});

test('v9.0 Vision Architect & Visual Critic fail over seamlessly to gemini-3.1-flash-lite on 429 quota exhaustion and honor shared cooldown', async () => {
  resetPrimaryQuotaCooldown();
  const calledModels: string[] = [];

  const mockAi = {
    models: {
      generateContent: async (req: { model: string; contents: unknown }) => {
        calledModels.push(req.model);
        if (req.model === 'gemini-4-hydrogen') {
          throw new Error(
            '{"error":{"code":429,"message":"Quota exceeded for metric: generate_content_free_tier_requests, limit: 20, model: gemini-4-hydrogen, Generate content requests per day limit exceeded on Free Tier.","status":"RESOURCE_EXHAUSTED"}}',
          );
        }
        const serialized = JSON.stringify(req.contents);
        if (serialized.includes('IMAGE B')) {
          return {
            text: JSON.stringify({
              fidelityScore: 84,
              silhouetteMatch: 86,
              internalSectionMatch: 82,
              featureCoveragePct: 85,
              verdict: 'PASS',
              matchedFeatures: ['Housing block', 'Corner ears', 'Side sleeve'],
              missingFeatures: [],
              proportionErrors: [],
              surgicalRepairPlan: [],
              summary: 'Fallback critic verified high fidelity.',
            }),
          };
        }
        return {
          text: JSON.stringify(SAMPLE_ACTUATOR_PLAN),
        };
      },
    },
  } as unknown as Pick<GoogleGenAI, 'models'>;

  const plan = await deconstructBlueprintToEngineeringPlan(
    mockAi,
    [{ mimeType: 'image/jpeg', data: 'AAAA', label: 'Full sheet' }],
    'actuator.jpg',
  );
  assert.equal(plan.partName, SAMPLE_ACTUATOR_PLAN.partName);
  assert.equal(plan.complexityTier, 'MULTI_STAGE_ASSEMBLY');

  // Second call (Visual Critic) must skip gemini-4-hydrogen immediately because shared daily cooldown is active!
  const critique = await critiqueRenderedCadVsBlueprint(
    mockAi,
    [{ mimeType: 'image/jpeg', data: 'AAAA', label: 'Full sheet' }],
    'BBBB',
    plan,
    { faceCount: 120, stepCount: 4, bodyCount: 2, boundingBoxMm: [125, 74, 58] },
  );
  assert.equal(critique.fidelityScore, 84);
  assert.equal(critique.verdict, 'PASS');
  assert.deepEqual(
    calledModels,
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite'],
    'Must hit primary once, fail over to flash-lite, and skip primary while daily quota cooldown is active',
  );

  resetPrimaryQuotaCooldown();
});

