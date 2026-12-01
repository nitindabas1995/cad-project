import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';
import { CadAgentSession } from './cadAgentSession';
import { runCadAgent, type CadAgentTraceEntry } from './cadAgentRunner';

test('CadAgentSession: transactional auto-rollback, undo, and rollbackToStep preserve OCCT B-Rep state', async () => {
  await ensureOcctReady();
  const session = new CadAgentSession();
  try {
    session.defineDesignPlan({
      partNumber: 'TEST-TXN-01',
      partName: 'Stepped Test Block',
      material: 'Al 6061-T6',
      alloyDensityKgM3: 2710,
      geometryClass: 'BRACKET',
      isFluidComponent: false,
      coordinateConvention: 'Z-up mm',
      expectedBodies: ['Main Block'],
      parameters: [
        { key: 'length', label: 'Block Length', nominal: 80, unit: 'mm' },
        { key: 'width', label: 'Block Width', nominal: 40, unit: 'mm' },
        { key: 'height', label: 'Block Height', nominal: 24, unit: 'mm' },
        { key: 'bore_d', label: 'Center Bore Diameter', nominal: 16, unit: 'mm' },
      ],
      featureChecklist: ['Base rectangular block', 'Center through-bore'],
    });

    const step1 = session.runCadStep(
      'Create base block',
      `bodies.block = rc.makeBox(params.length, params.width, params.height).translate([0, 0, params.height / 2]);`,
    );
    assert.equal(step1.ok, true, `Step 1 should succeed: ${step1.error}`);
    assert.equal(step1.stepNumber, 1);
    assert.equal(step1.bodies.length, 1);
    assert.ok(Math.abs(step1.bodies[0].volumeCm3 - 76.8) < 0.2, `Expected ~76.8 cm³, got ${step1.bodies[0].volumeCm3}`);

    // Failing step: throws mid-mutation after modifying bodies.block — MUST auto-rollback cleanly!
    const badStep = session.runCadStep(
      'Broken intermediate mutation',
      `bodies.block = rc.makeBox(10, 10, 10);
       throw new Error('Intentional mid-step failure');`,
    );
    assert.equal(badStep.ok, false);
    assert.equal(badStep.rolledBack, true);
    assert.equal(session.committedSteps.length, 1);
    assert.equal(session.rollbackCount, 1);
    assert.ok(
      Math.abs(badStep.bodies[0].volumeCm3 - 76.8) < 0.2,
      'Workspace volume must be restored to 76.8 cm³ after auto-rollback',
    );

    // Step 2: drill center through-bore
    const step2 = session.runCadStep(
      'Drill center bore',
      `const bore = rc.makeCylinder(params.bore_d / 2, params.height + 6, [0, 0, -3], [0, 0, 1]);
       bodies.block = rc.safeCut(bodies.block, bore, 'center_bore');`,
    );
    assert.equal(step2.ok, true, `Step 2 should succeed: ${step2.error}`);
    assert.equal(step2.stepNumber, 2);
    assert.ok(step2.bodies[0].volumeDeltaMm3 < -4500, `Bore should remove ~4825 mm³, delta=${step2.bodies[0].volumeDeltaMm3}`);

    // Step 3: add an extra boss, then explicitly rollbackToStep(2)
    const step3 = session.runCadStep(
      'Temporary top boss',
      `const boss = rc.makeCylinder(10, 12, [20, 0, params.height - 2], [0, 0, 1]);
       bodies.block = rc.safeFuse(bodies.block, boss, 'temp_boss');`,
    );
    assert.equal(step3.ok, true);
    assert.equal(session.committedSteps.length, 3);

    const rb = session.rollbackToStep(2);
    assert.equal(rb.ok, true);
    assert.equal(session.committedSteps.length, 2);
    assert.ok(
      Math.abs(rb.bodies[0].bounds.zMax - 24) < 0.1,
      `After rollback to step 2, zMax must return to 24 mm, got ${rb.bodies[0].bounds.zMax}`,
    );
  } finally {
    session.dispose();
  }
});

test('CadAgentSession: topological face inspection, slice/Z-probe, and new mechanical primitives', async () => {
  await ensureOcctReady();
  const session = new CadAgentSession();
  try {
    session.defineDesignPlan({
      partNumber: 'TEST-REV-02',
      partName: 'Revolved Flanged Hub',
      material: '316L Stainless',
      alloyDensityKgM3: 7900,
      geometryClass: 'HOUSING',
      isFluidComponent: false,
      coordinateConvention: 'Z-up axis of revolution',
      expectedBodies: ['Hub'],
      parameters: [
        { key: 'flange_r', label: 'Flange Radius', nominal: 36, unit: 'mm' },
        { key: 'hub_r', label: 'Hub Outer Radius', nominal: 20, unit: 'mm' },
        { key: 'bore_r', label: 'Inner Bore Radius', nominal: 10, unit: 'mm' },
      ],
      featureChecklist: ['Revolved stepped flanged hub', '6x polar bolt holes'],
    });

    const step1 = session.runCadStep(
      'Revolve stepped hollow hub with polar bolt holes',
      `let hub = rc.makeRevolve([
         [params.bore_r, 0],
         [params.flange_r, 0],
         [params.flange_r, 8],
         [params.hub_r, 8],
         [params.hub_r, 34],
         [params.bore_r, 34],
       ], 'Z');
       const holes = rc.polarPattern(
         rc.makeCylinder(3, 14, [28, 0, -2], [0, 0, 1]),
         6,
         360,
         'Z'
       );
       hub = rc.safeCut(hub, holes, 'bolt_circle_6x');
       bodies.hub = hub;`,
    );
    assert.equal(step1.ok, true, `Revolve + polarPattern failed: ${step1.error}`);

    const report = session.inspectBody('hub', {
      maxFaces: 16,
      sliceAxis: 'Z',
      sliceAt: 20,
      probeXY: [15, 0],
    });
    assert.equal(report.found, true, 'inspectBody should find hub');
    assert.ok(report.topology, 'Expected topology report');
    assert.equal(report.topology.isValid, true);
    assert.ok(report.topology.faceCount >= 10, `Expected >=10 faces, got ${report.topology.faceCount}`);
    const geomTypes = new Set(report.topology.topFaces.map((f) => f.geomType));
    assert.ok(geomTypes.has('PLANE'), 'Expected planar faces in topology catalog');
    assert.ok(geomTypes.has('CYLINDER'), 'Expected cylindrical faces in topology catalog');
    const slice = report.slice as { exists?: boolean; dx?: number } | undefined;
    assert.ok(slice && slice.exists, 'Expected valid Z=20 cross-section slice');
    assert.ok(Math.abs((slice.dx ?? 0) - 40) < 0.6, `At Z=20 hub OD should be ~40 mm, got ${slice.dx}`);
    const probe = report.surfaceProbe as { exists?: boolean; zMax?: number } | undefined;
    assert.ok(probe && probe.exists, 'Expected surface Z probe hit at (15, 0)');
    assert.ok(
      Math.abs((probe.zMax ?? 0) - 34) < 0.5,
      `Surface Z at (15,0) should be ~34 mm, got ${probe.zMax}`,
    );
  } finally {
    session.dispose();
  }
});

test('CadAgentSession: checkAssemblyFit detects real Boolean interference and confirms clearance', async () => {
  await ensureOcctReady();
  const session = new CadAgentSession();
  try {
    session.defineDesignPlan({
      partNumber: 'TEST-FIT-03',
      partName: 'Dual Block Fit Check',
      expectedBodies: ['Left', 'Right'],
      parameters: [{ key: 'gap', label: 'Clearance Gap', nominal: 4, unit: 'mm' }],
    });

    // Step 1: Intentionally create two overlapping blocks (overlap = 10 x 20 x 20 = 4000 mm³)
    const s1 = session.runCadStep(
      'Create overlapping bodies',
      `bodies.left = rc.makeBox(30, 20, 20).translate([0, 0, 10]);
       bodies.right = rc.makeBox(30, 20, 20).translate([20, 0, 10]);`,
    );
    assert.equal(s1.ok, true);

    const clashReport = session.checkAssemblyFit();
    assert.equal(clashReport.bodyCount, 2);
    assert.equal(clashReport.allClear, false);
    assert.ok(
      clashReport.totalInterferenceMm3 > 3800 && clashReport.totalInterferenceMm3 < 4200,
      `Expected ~4000 mm³ overlap, got ${clashReport.totalInterferenceMm3}`,
    );
    assert.equal(clashReport.pairs[0].status, 'INTERFERENCE');

    // Step 2: Separate body right by exact parametric gap
    const s2 = session.runCadStep(
      'Shift right body clear by params.gap',
      `bodies.right = bodies.right.translate([10 + params.gap, 0, 0]);`,
    );
    assert.equal(s2.ok, true);

    const clearReport = session.checkAssemblyFit();
    assert.equal(clearReport.allClear, true);
    assert.equal(clearReport.totalInterferenceMm3, 0);
    assert.equal(clearReport.pairs[0].status, 'CLEAR');
    assert.ok(Math.abs(clearReport.pairs[0].minAxisGapMm - 4) < 0.1);
  } finally {
    session.dispose();
  }
});

test('CadAgentSession: finalizeAssembly compiles standalone live-parametric script that scales with sliders', async () => {
  await ensureOcctReady();
  const session = new CadAgentSession();
  try {
    session.defineDesignPlan({
      partNumber: 'TEST-PARAM-04',
      partName: 'Parametric Mounting Bracket',
      expectedBodies: ['Bracket'],
      parameters: [
        { key: 'length', label: 'Length', nominal: 60, unit: 'mm' },
        { key: 'width', label: 'Width', nominal: 30, unit: 'mm' },
        { key: 'height', label: 'Height', nominal: 12, unit: 'mm' },
      ],
    });

    const s1 = session.runCadStep(
      'Base plate',
      `bodies.bracket = rc.makeBox(params.length, params.width, params.height).translate([0, 0, params.height / 2]);`,
    );
    assert.equal(s1.ok, true);

    const s2 = session.runCadStep(
      'Corner mounting holes',
      `const dx = params.length / 2 - 8;
       const dy = params.width / 2 - 6;
       for (const sx of [-1, 1]) {
         for (const sy of [-1, 1]) {
           const hole = rc.makeCylinder(2.5, params.height + 6, [sx * dx, sy * dy, -3], [0, 0, 1]);
           bodies.bracket = rc.safeCut(bodies.bracket, hole, 'mount_hole');
         }
       }`,
    );
    assert.equal(s2.ok, true);

    const fin = session.finalizeAssembly({ bodyNames: { bracket: 'Mounting Bracket' } });
    assert.equal(fin.ok, true, `finalizeAssembly failed: ${fin.error}`);
    assert.match(fin.script, /function build\(rc, params\)/);

    // Re-execute compiled standalone script with a DIFFERENT length slider value (60 -> 100 mm)
    const resized = executeReplicadSandbox(fin.script, { length: 100, width: 30, height: 12 }, 1.0);
    try {
      const [[x0], [x1]] = resized.solid.boundingBox.bounds;
      assert.ok(Math.abs((x1 - x0) - 100) < 0.5, `Resized standalone script should span 100 mm in X, got ${x1 - x0}`);
      assert.ok(resized.bodies[0].volumeCm3 > fin.volumeCm3 * 1.5, 'Resized solid volume should scale up proportionally');
    } finally {
      resized.solid.delete();
      if (resized.fluidCavity) resized.fluidCavity.delete();
    }
  } finally {
    session.dispose();
  }
});

test('runCadAgent: full multi-turn tool-calling loop with auto-rollback, 6-view multimodal injection, fit check & finalize', async () => {
  await ensureOcctReady();
  let callIndex = 0;
  let sawInjectedSixViewPng = false;
  let sawThoughtSignaturePreserved = false;

  const scriptedTurns = [
    // Turn 1: Plan
    {
      role: 'model',
      parts: [
        {
          thoughtSignature: 'sig-turn-1',
          functionCall: {
            id: 'fc-1',
            name: 'define_design_plan',
            args: {
              partNumber: 'AGT-DEMO-10',
              partName: 'Two-Piece Clamping Collar',
              material: 'Al 7075-T6',
              alloyDensityKgM3: 2810,
              geometryClass: 'MULTI_BODY_ASSEMBLY',
              isFluidComponent: false,
              coordinateConvention: 'Z-up mm',
              expectedBodies: ['Base Plate', 'Top Cap'],
              arrangeFlatOnBuildPlate: false,
              parameters: [
                { key: 'plate_w', label: 'Plate Width', nominal: 50, unit: 'mm' },
                { key: 'plate_t', label: 'Plate Thickness', nominal: 10, unit: 'mm' },
              ],
              featureChecklist: ['Base plate with through-bore', 'Non-overlapping top cap'],
            },
          },
        },
      ],
    },
    // Turn 2: Step 1 (Base plate)
    {
      role: 'model',
      parts: [
        {
          functionCall: {
            id: 'fc-2',
            name: 'run_cad_step',
            args: {
              title: 'Build base plate',
              code: `bodies.base_plate = rc.makeBox(params.plate_w, params.plate_w, params.plate_t).translate([0, 0, params.plate_t / 2]);`,
            },
          },
        },
      ],
    },
    // Turn 3: Inspect + intentionally failing step to verify auto-rollback in agent loop
    {
      role: 'model',
      parts: [
        {
          functionCall: {
            id: 'fc-3a',
            name: 'inspect_body',
            args: { bodyKey: 'base_plate', maxFaces: 10 },
          },
        },
        {
          functionCall: {
            id: 'fc-3b',
            name: 'run_cad_step',
            args: {
              title: 'Bad experimental cut',
              code: `throw new Error('Bad parameter math');`,
            },
          },
        },
      ],
    },
    // Turn 4: Corrected Step 2 (bore + clear top cap) + fit check + render 6-view PNG
    {
      role: 'model',
      parts: [
        {
          functionCall: {
            id: 'fc-4a',
            name: 'run_cad_step',
            args: {
              title: 'Drill bore and add mating top cap',
              code: `const bore = rc.makeCylinder(10, params.plate_t + 6, [0, 0, -3], [0, 0, 1]);
                     bodies.base_plate = rc.safeCut(bodies.base_plate, bore, 'center_bore');
                     bodies.top_cap = rc.makeCylinder(18, 8, [0, 0, params.plate_t + 2], [0, 0, 1]);`,
            },
          },
        },
        {
          functionCall: {
            id: 'fc-4b',
            name: 'check_assembly_fit',
            args: {},
          },
        },
        {
          functionCall: {
            id: 'fc-4c',
            name: 'render_inspection_views',
            args: { target: 'ALL' },
          },
        },
      ],
    },
    // Turn 5: Finalize after seeing injected 6-view PNG
    {
      role: 'model',
      parts: [
        {
          functionCall: {
            id: 'fc-5',
            name: 'finalize_assembly',
            args: {
              arrangeFlatOnBuildPlate: false,
              bodyNames: { base_plate: 'Base Plate', top_cap: 'Top Cap' },
            },
          },
        },
      ],
    },
  ];

  const mockAi = {
    models: {
      generateContent: async (req: { contents?: Array<{ role?: string; parts?: Array<Record<string, unknown>> }> }) => {
        const contents = req.contents ?? [];
        for (const msg of contents) {
          for (const part of msg.parts ?? []) {
            if (part.thoughtSignature === 'sig-turn-1') {
              sawThoughtSignaturePreserved = true;
            }
            const inline = part.inlineData as { mimeType?: string; data?: string } | undefined;
            if (inline && inline.mimeType === 'image/png' && (inline.data?.length ?? 0) > 500) {
              sawInjectedSixViewPng = true;
            }
          }
        }
        const turnContent = scriptedTurns[Math.min(callIndex, scriptedTurns.length - 1)];
        callIndex++;
        const fnCalls = turnContent.parts
          .map((p) => ('functionCall' in p ? p.functionCall : null))
          .filter(Boolean);
        return {
          candidates: [{ content: turnContent }],
          functionCalls: fnCalls,
          text: '',
        };
      },
    },
  };

  const liveTrace: CadAgentTraceEntry[] = [];
  const result = await runCadAgent({
    ai: mockAi as unknown as Parameters<typeof runCadAgent>[0]['ai'],
    mode: 'PROMPT_TO_CAD',
    userPrompt: 'Build a two-piece clamping collar with a center bore and mating top cap.',
    maxTurns: 8,
    onTrace: (entry) => liveTrace.push(entry),
  });

  assert.equal(result.ok, true, 'Agent run should succeed');
  assert.equal(result.summary.stepsCommitted, 2);
  assert.equal(result.summary.rollbacks, 1, 'Expected 1 auto-rollback recorded');
  assert.equal(result.summary.visualChecks, 1, 'Expected 1 visual check recorded');
  assert.equal(result.summary.fitChecks, 1, 'Expected 1 fit check recorded');
  assert.equal(result.summary.degradedFallback, false);
  assert.equal(sawThoughtSignaturePreserved, true, 'Exact candidates[0].content thoughtSignature must be preserved');
  assert.equal(sawInjectedSixViewPng, true, '6-view rendered PNG must be injected back into Gemini conversation');
  assert.ok(result.lastPreviewBase64 && result.lastPreviewBase64.length > 500, 'Expected lastPreviewBase64 PNG');
  assert.ok(liveTrace.length >= 6, `Expected >=6 live trace events, got ${liveTrace.length}`);
  assert.match(result.script, /function build\(rc, params\)/);
});
