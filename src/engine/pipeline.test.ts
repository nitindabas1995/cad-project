import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCHMARK_SPECS, cloneSpec } from './benchmarks';
import {
  evaluateConstraints,
  getFeatureValue,
  resolveAmbiguity,
  updateFeatureNominal,
} from './constraintSolver';
import { parseDxfToBlueprintSpec } from './dxfParser';
import { applyClosedLoopPatch, computeMetrologyAudit } from './metrology';
import { computeAeroThermalReport } from './aerothermal';
import { buildAllEngineeringArtifacts } from './exporters';

test('Zero-Guesswork Gate locks CAD until all ambiguities are explicitly resolved into audit log', () => {
  const initial = cloneSpec(BENCHMARK_SPECS[0]);
  const report1 = evaluateConstraints(initial);
  assert.equal(report1.unresolvedAmbiguities, 2);
  assert.equal(report1.canUnlockCad, false);
  assert.equal(report1.dofStatus, 'UNDER_CONSTRAINED');

  const afterFirst = resolveAmbiguity(initial, 'F-07', 42.0, 'Verified against Revision C redline');
  const report2 = evaluateConstraints(afterFirst);
  assert.equal(report2.unresolvedAmbiguities, 1);
  assert.equal(report2.canUnlockCad, false);
  assert.equal(afterFirst.resolutionAuditLog.length, 1);

  const afterSecond = resolveAmbiguity(afterFirst, 'F-08', 2.2, 'Confirmed via micrometer gauge note');
  const report3 = evaluateConstraints(afterSecond);
  assert.equal(report3.unresolvedAmbiguities, 0);
  assert.equal(report3.canUnlockCad, true);
  assert.equal(report3.dofStatus, 'FULLY_CONSTRAINED');
  assert.equal(afterSecond.resolutionAuditLog.length, 2);
  assert.equal(afterSecond.resolutionAuditLog[0].featureId, 'F-08');
});

test('Constraint DAG detects over-constrained thin wall violations and calculates MMC/LMC correctly', () => {
  let spec = cloneSpec(BENCHMARK_SPECS[0]);
  spec = resolveAmbiguity(spec, 'F-07', 42.0, 'OK');
  spec = resolveAmbiguity(spec, 'F-08', 2.2, 'OK');

  // External feature: MMC > Nominal > LMC
  const odNom = getFeatureValue(spec, 'shroud_od', 'NOMINAL');
  const odMmc = getFeatureValue(spec, 'shroud_od', 'MMC');
  const odLmc = getFeatureValue(spec, 'shroud_od', 'LMC');
  assert.ok(odMmc > odNom && odNom > odLmc);

  // Internal bore: MMC < Nominal < LMC
  const idNom = getFeatureValue(spec, 'shroud_id', 'NOMINAL');
  const idMmc = getFeatureValue(spec, 'shroud_id', 'MMC');
  const idLmc = getFeatureValue(spec, 'shroud_id', 'LMC');
  assert.ok(idMmc < idNom && idNom < idLmc);

  // Force an impossible wall thickness (shroud_id almost equal to shroud_od)
  const broken = updateFeatureNominal(spec, 'shroud_id', 82.0);
  const brokenReport = evaluateConstraints(broken);
  assert.equal(brokenReport.dofStatus, 'OVER_CONSTRAINED');
  assert.equal(brokenReport.canUnlockCad, false);
});

test('Deterministic DXF vector parser extracts exact concentric diameters and angle text', () => {
  const sampleDxf = [
    '0', 'SECTION',
    '2', 'ENTITIES',
    '0', 'CIRCLE', '40', '55.0',
    '0', 'CIRCLE', '40', '44.0',
    '0', 'CIRCLE', '40', '34.0',
    '0', 'CIRCLE', '40', '18.0',
    '0', 'CIRCLE', '40', '9.5',
    '0', 'TEXT', '1', '14 VANES AT 38 DEG SWIRL',
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');

  const parsed = parseDxfToBlueprintSpec(sampleDxf, 'custom_swirler.dxf');
  assert.deepEqual(parsed.extractedDiametersMm, [110, 88, 68, 36, 19]);
  assert.equal(getFeatureValue(parsed.spec, 'flange_od'), 110);
  assert.equal(getFeatureValue(parsed.spec, 'shroud_od'), 88);
  assert.equal(getFeatureValue(parsed.spec, 'shroud_id'), 68);
  assert.equal(getFeatureValue(parsed.spec, 'vane_count'), 14);
  assert.equal(getFeatureValue(parsed.spec, 'vane_exit_angle'), 38);
});

test('Closed-loop metrology auto-patch localizes clocking error and converges Section/HLR IoU above 0.99', () => {
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  const before = computeMetrologyAudit(spec, 'SECTION_A_A', 0.96, 'NOMINAL');
  assert.equal(before.overallPass, false);
  assert.ok(before.autoPatch !== null);
  assert.ok(before.sectionEdgeIou < 0.96);

  const patched = applyClosedLoopPatch(spec);
  const after = computeMetrologyAudit(patched, 'SECTION_A_A', 0.96, 'NOMINAL');
  assert.equal(after.clockingDeltaDeg, 0);
  assert.ok(after.sectionEdgeIou >= 0.99);
  assert.equal(after.overallPass, true);
  assert.equal(after.autoPatch, null);
  assert.equal(patched.resolutionAuditLog[0].action, 'AUTO_PATCH_APPLIED');
});

test('Aero-thermal UQ sweep captures MMC vs LMC flow area & pressure drop sensitivity and generates valid exports', () => {
  let spec = cloneSpec(BENCHMARK_SPECS[0]);
  spec = resolveAmbiguity(spec, 'F-07', 42.0, 'OK');
  spec = resolveAmbiguity(spec, 'F-08', 2.2, 'OK');
  spec = applyClosedLoopPatch(spec);

  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'OPENFOAM' as const,
  };
  const aero = computeAeroThermalReport(spec, meshCfg);

  // LMC yields larger passage area -> lower pressure drop than MMC
  assert.ok(aero.lmc.effectiveFlowAreaMm2 > aero.nominal.effectiveFlowAreaMm2);
  assert.ok(aero.nominal.effectiveFlowAreaMm2 > aero.mmc.effectiveFlowAreaMm2);
  assert.ok(aero.mmc.pressureDropBar > aero.lmc.pressureDropBar);
  assert.ok(aero.nominal.swirlNumber > 0.5 && aero.nominal.swirlNumber < 1.2);
  assert.equal(aero.patches.length, 6);
  assert.equal(aero.mesh.gatePassed, true);

  const constraints = evaluateConstraints(spec);
  const metrology = computeMetrologyAudit(spec, 'SECTION_A_A', 0.96, 'NOMINAL');
  const artifacts = buildAllEngineeringArtifacts(
    spec,
    constraints,
    metrology,
    aero,
    meshCfg,
    'NOMINAL',
  );
  assert.equal(artifacts.length, 18);
  assert.ok(artifacts.some((a) => a.path.endsWith('.step') && a.content.includes('ISO-10303-21')));
  assert.ok(artifacts.some((a) => a.path.endsWith('.stl') && a.content.includes('endsolid')));
  assert.ok(artifacts.some((a) => a.path.endsWith('.obj') && a.content.includes('g vane_pressure_side')));
  assert.ok(artifacts.some((a) => a.path.endsWith('.py') && a.content.includes('import cadquery as cq')));
  assert.ok(artifacts.some((a) => a.path.endsWith('.geo') && a.content.includes('BoundaryLayer')));
});

test('Multi-family triangle mesh builder computes Divergence-Theorem mass, inertia, and overhangs across all 3 aerospace parts', async () => {
  const { buildParametricTriangleMesh } = await import('./meshBuilder');
  for (const bench of BENCHMARK_SPECS) {
    const mesh = buildParametricTriangleMesh(bench, 'NOMINAL');
    assert.ok(mesh.triangles.length > 500, `${bench.id} should produce full multi-part triangles`);
    assert.ok(mesh.properties.signedVolumeCm3 > 10);
    assert.ok(mesh.properties.massGrams > 100);
    assert.ok(mesh.properties.inertiaGCm2.izz > 0);
  }
});

test('Pixel-buffer raster diff & multi-iteration coordinate-descent optimizer converge clocking error to 0 deg', async () => {
  const { computeRasterPixelDiff, runClosedLoopOptimizer } = await import('./pixelDiff');
  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  const initialDiff = computeRasterPixelDiff(spec, 'SECTION_A_A', 'NOMINAL');
  assert.ok(initialDiff.pixelIou < 0.96, `Expected offset pixel IoU < 0.96, got ${initialDiff.pixelIou}`);
  assert.ok(initialDiff.excessCount > 0 && initialDiff.missingCount > 0);

  const trace = runClosedLoopOptimizer(spec, 'SECTION_A_A', 'NOMINAL');
  assert.ok(trace.iterations.length >= 2);
  assert.ok(trace.finalIou > initialDiff.pixelIou);
  assert.ok(Math.abs(trace.finalOffsetDeg) <= 0.25);
});

test('Coupled structural-thermal FEA, DFM printability, and 1,000-sample Monte Carlo Cpk yield compute valid physics', async () => {
  const {
    computeDfmAudit,
    computeRadialAeroProfile,
    computeStructuralThermalFea,
    runMonteCarloYield,
  } = await import('./structuralDfm');

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const cryo = cloneSpec(BENCHMARK_SPECS[2]);

  const feaHot = computeStructuralThermalFea(swirler, 'NOMINAL');
  const feaCryo = computeStructuralThermalFea(cryo, 'NOMINAL');
  assert.ok(feaHot.vonMisesStressMpa > 0 && feaHot.factorOfSafety > 1.5);
  assert.ok(feaHot.shroudThermalShiftMm > 0, 'Hot gas swirler must expand');
  assert.ok(feaCryo.shroudThermalShiftMm < 0, 'Cryogenic LN2 flange must contract');

  const radial = computeRadialAeroProfile(swirler, 'NOMINAL');
  assert.equal(radial.stations.length, 11);
  assert.equal(radial.vortexBreakdownDetected, true);

  const dfm = computeDfmAudit(swirler, 'Z_POS', 'NOMINAL');
  assert.equal(dfm.checks.length, 5);

  const mc = runMonteCarloYield(swirler, 1000, 3.0);
  assert.equal(mc.sampleCount, 1000);
  assert.ok(mc.yieldPercent > 50 && mc.yieldPercent <= 100);
  assert.ok(mc.cpk > 0);
  assert.equal(mc.deltaPHistogram.reduce((s, b) => s + b.count, 0), 1000);
});

test('OpenCASCADE 8.0 WASM analytical B-Rep kernel builds valid solids, Boolean fluid cavities, and genuine AP242 STEP across all 5 parts including lathe spool and custom_program IR plate', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  for (const bench of BENCHMARK_SPECS) {
    const built = await buildOcctBrepModel(bench, 'NOMINAL');
    assert.equal(built.audit.isValid, true, `${bench.partNumber} BRepCheck must be VALID`);
    assert.ok(built.audit.faceCount >= 18, `${bench.partNumber} faceCount=${built.audit.faceCount}`);
    assert.ok(built.audit.edgeCount >= 40, `${bench.partNumber} edgeCount=${built.audit.edgeCount}`);
    assert.ok(built.audit.volumeCm3 > 10, `${bench.partNumber} volumeCm3=${built.audit.volumeCm3}`);
    assert.ok(built.audit.fluidVolumeCm3 > 10, `${bench.partNumber} fluidVolumeCm3=${built.audit.fluidVolumeCm3}`);
    assert.ok(built.solidMesh.vertices.length > 300);
    assert.ok(built.solidMesh.edgeLines.length > 300);
    assert.ok(built.fluidMesh.vertices.length > 300);
    assert.ok(built.solidStep && built.solidStep.includes('ISO-10303-21;'));
    assert.ok(built.solidStep.includes('AP242_MANAGED_MODEL'));
    assert.ok(built.solidStep.includes('MANIFOLD_SOLID_BREP'));
    assert.ok(built.fluidStep && built.fluidStep.includes('MANIFOLD_SOLID_BREP'));
  }

  // Also verify buildAllEngineeringArtifacts embeds real AP242 STEP + Boolean fluid STEP (13 files)
  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const built = await buildOcctBrepModel(swirler, 'NOMINAL');
  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'OPENFOAM' as const,
  };
  const artifacts = buildAllEngineeringArtifacts(
    swirler,
    evaluateConstraints(swirler),
    computeMetrologyAudit(swirler, 'SECTION_A_A', 0.96, 'NOMINAL'),
    computeAeroThermalReport(swirler, meshCfg),
    meshCfg,
    'NOMINAL',
    {
      solidStep: built.solidStep,
      fluidStep: built.fluidStep,
      audit: built.audit,
    },
  );
  assert.equal(artifacts.length, 19);
  assert.ok(artifacts.some((a) => a.label.includes('OpenCASCADE 8.0 B-Rep STEP')));
  assert.ok(artifacts.some((a) => a.label.includes('OpenCASCADE Boolean Fluid STEP')));
  assert.ok(artifacts.some((a) => a.path === 'cae/ansys_preprocess.py'));
  assert.ok(artifacts.some((a) => a.path === 'cae/lsdyna_setup.k'));
  assert.ok(artifacts.some((a) => a.path === 'cae/comsol_setup.java'));
});

test('Arbitrary custom_program CadProgramIR compiles valid OpenCASCADE 8.0 B-Rep solids with AP242 Named Selections and meshability metrics', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { generateCadQueryScript } = await import('./exporters');

  const bracketSpec = cloneSpec(BENCHMARK_SPECS[0]);
  bracketSpec.id = 'custom-bracket-test';
  bracketSpec.partNumber = 'BRK-900-CUSTOM';
  bracketSpec.partName = 'Custom CNC Mounting Bracket';
  bracketSpec.partFamily = 'custom_program';
  bracketSpec.cadProgram = {
    version: '1.0',
    summary: 'Custom L-profile plate with central bore, bolt circle, and milled pocket',
    base: {
      kind: 'extrude',
      polygon: [
        [-35, -25],
        [35, -25],
        [35, 15],
        [10, 25],
        [-35, 25],
      ],
      thicknessMm: 12,
      zStartMm: -6,
    },
    operations: [
      {
        op: 'cylinder_cut',
        label: 'Central Bearing Bore',
        radiusMm: 8,
        lengthMm: 18,
        originMm: [0, 0, -9],
        axis: 'Z',
      },
      {
        op: 'bolt_circle_cut',
        label: '4xM5 Bolt Circle',
        count: 4,
        bcdDiameterMm: 36,
        holeDiameterMm: 5.5,
        zStartMm: -9,
        depthMm: 18,
        startAngleDeg: 45,
      },
      {
        op: 'box_cut',
        label: 'Keyway Relief Pocket',
        widthMm: 12,
        depthMm: 8,
        heightMm: 6,
        centerMm: [-20, 0, 5],
      },
    ],
    namedSelections: [
      { name: 'datum_a_base_face', role: 'SUPPORT' },
      { name: 'central_bearing_bore', role: 'DATUM' },
      { name: 'bolt_circle_faces', role: 'LOAD' },
    ],
  };

  const built = await buildOcctBrepModel(bracketSpec, 'NOMINAL');
  assert.equal(built.audit.isValid, true);
  assert.ok(built.audit.volumeCm3 > 25 && built.audit.volumeCm3 < 45);
  assert.ok(built.audit.minEdgeLengthMm > 0);
  assert.ok(built.solidStep && built.solidStep.includes('MANIFOLD_SOLID_BREP(\'BRK-900-CUSTOM_SOLID_NOMINAL\''));
  assert.ok(built.solidStep.includes('ADVANCED_FACE(\'datum_a_base_face\''));
  assert.ok(built.fluidStep && built.fluidStep.includes('MANIFOLD_SOLID_BREP'));

  const cq = generateCadQueryScript(bracketSpec, 'NOMINAL');
  assert.ok(cq.includes('def build_custom_part'));
  assert.ok(cq.includes('.polyline(poly)'));
});

test('DXF LWPOLYLINE contour parser converts an arbitrary mounting plate with 4 holes into a valid OpenCASCADE custom_program solid', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const plateDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE',
    '10', '0', '20', '0',
    '10', '80', '20', '0',
    '10', '80', '20', '50',
    '10', '0', '20', '50',
    '0', 'CIRCLE', '10', '12', '20', '12', '40', '4.0',
    '0', 'CIRCLE', '10', '68', '20', '12', '40', '4.0',
    '0', 'CIRCLE', '10', '68', '20', '38', '40', '4.0',
    '0', 'CIRCLE', '10', '12', '20', '38', '40', '4.0',
    '0', 'TEXT', '1', 'THK 12mm AL6061',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const parsed = parseDxfToBlueprintSpec(plateDxf, 'motor_mount_plate.dxf');
  assert.equal(parsed.spec.partFamily, 'custom_program');
  assert.equal(parsed.contourVertexCount, 4);
  assert.equal(parsed.spec.cadProgram?.operations.length, 4);

  const built = await buildOcctBrepModel(parsed.spec, 'NOMINAL');
  assert.equal(built.audit.isValid, true);
  // Exact analytical volume = (80*50 - 4*pi*4^2) * 12 / 1000 = 45.59 cm^3
  assert.ok(
    Math.abs(built.audit.volumeCm3 - 45.59) < 0.25,
    `Expected ~45.59 cm³, got ${built.audit.volumeCm3} cm³`,
  );
});

test('CAE pre-processor decks (ANSYS PyMechanical, LS-DYNA .k, COMSOL .java) embed exact material, BCs, and AP242 Named Selections', async () => {
  const {
    generateAnsysPreprocessScript,
    generateComsolImportScript,
    generateLsDynaKeywordDeck,
  } = await import('./exporters');
  const lathe = cloneSpec(BENCHMARK_SPECS[3]);
  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS' as const,
  };
  const aero = computeAeroThermalReport(lathe, meshCfg);

  const ansys = generateAnsysPreprocessScript(lathe, aero, meshCfg);
  const lsdyna = generateLsDynaKeywordDeck(lathe, aero);
  const comsol = generateComsolImportScript(lathe, aero);

  assert.ok(ansys.includes('outputs/XOM-LATHE-V2.step'));
  assert.ok(ansys.includes('NAMED_SELECTIONS'));
  assert.ok(lsdyna.includes('*MAT_PLASTIC_KINEMATIC'));
  assert.ok(lsdyna.includes('*BOUNDARY_SPC_SET'));
  assert.ok(comsol.includes('SolidMechanics'));
  assert.ok(comsol.includes('outputs/XOM-LATHE-V2.step'));
});

test('CadProgramIR v2.0 (NURBS loft, polar_blade_array, loft_cut, shell, fillet, chamfer) compiles watertight in OpenCASCADE 8.0 and exports runnable CadQuery 2.x', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { generateCadQueryScript } = await import('./exporters');

  // 1. Built-in 6th benchmark: RKT-NOZ-LAVAL De Laval Supersonic Rocket Nozzle
  const nozzle = BENCHMARK_SPECS.find((b) => b.id === 'rkt-noz-laval');
  assert.ok(nozzle, 'Expected rkt-noz-laval benchmark to exist');
  assert.equal(nozzle.partFamily, 'custom_program');
  assert.equal(nozzle.cadProgram?.version, '2.0');
  assert.equal(nozzle.cadProgram?.base.kind, 'loft');

  const nozzleBuilt = await buildOcctBrepModel(nozzle, 'NOMINAL');
  assert.equal(nozzleBuilt.audit.isValid, true, 'RKT-NOZ-LAVAL must be a watertight B-Rep');
  assert.ok(nozzleBuilt.audit.volumeCm3 > 15, `Expected nozzle metal volume > 15 cm³, got ${nozzleBuilt.audit.volumeCm3}`);
  assert.ok(nozzleBuilt.audit.faceCount >= 20, `Expected nozzle faceCount >= 20, got ${nozzleBuilt.audit.faceCount}`);
  assert.ok(nozzleBuilt.solidStep && nozzleBuilt.solidStep.includes('ISO-10303-21'), 'RKT-NOZ-LAVAL must emit valid STEP AP214/AP242');

  const nozzleCq = generateCadQueryScript(nozzle, 'NOMINAL');
  assert.ok(nozzleCq.includes('.loft('), 'CadQuery export must emit .loft(...) for v2.0 lofted base/cuts');
  assert.ok(nozzleCq.includes('blades/fins') && nozzleCq.includes('for k in range(12):'), 'CadQuery export must include 12-fin polar blade array loop');

  // 2. Standalone v2.0 thin-walled lofted housing exercising shell + fillet + chamfer
  const housingSpec = cloneSpec(nozzle);
  housingSpec.id = 'test-v2-shell-housing';
  housingSpec.partNumber = 'HSG-V2-LOFT';
  housingSpec.cadProgram = {
    version: '2.0',
    summary: 'Thin-walled shelled lofted housing test',
    base: {
      kind: 'loft',
      ruled: false,
      stations: [
        { zMm: 0, shape: 'rect', widthMm: 50, heightMm: 50, cornerRadiusMm: 8 },
        { zMm: 22, shape: 'circle', radiusMm: 22 },
        { zMm: 44, shape: 'circle', radiusMm: 18 },
      ],
    },
    operations: [
      { op: 'shell', label: 'Hollow Wall Shell', thicknessMm: 3.5, openFace: 'TOP' },
      { op: 'fillet', label: 'Blend Fillet', radiusMm: 1.2 },
      { op: 'chamfer', label: 'Rim Chamfer', distanceMm: 0.5 },
    ],
  };

  const housingBuilt = await buildOcctBrepModel(housingSpec, 'NOMINAL');
  assert.equal(housingBuilt.audit.isValid, true, 'Shelled + filleted loft housing must be valid B-Rep');
  // Hollow shelled volume must be strictly smaller than solid ~75 cm^3
  assert.ok(
    housingBuilt.audit.volumeCm3 > 10 && housingBuilt.audit.volumeCm3 < 45,
    `Expected hollow shelled volume in (10, 45) cm³, got ${housingBuilt.audit.volumeCm3} cm³`,
  );

  const housingCq = generateCadQueryScript(housingSpec, 'NOMINAL');
  assert.ok(housingCq.includes('.shell('), 'CadQuery export must emit .shell(...)');
  assert.ok(housingCq.includes('.fillet('), 'CadQuery export must emit .fillet(...)');
  assert.ok(housingCq.includes('.chamfer('), 'CadQuery export must emit .chamfer(...)');
});

test('Parametric DOE Sweep computes 7 design variants, valid Pareto frontier, and balanced optimal recommendation', async () => {
  const { runParametricDoeSweep } = await import('./doeSweep');
  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS' as const,
  };

  const report = runParametricDoeSweep(swirler, 'shroud_od', meshCfg, 7);
  assert.equal(report.variants.length, 7);
  assert.ok(report.paretoCount >= 1, 'Expected at least 1 Pareto optimal point');
  assert.ok(report.recommendedIndex >= 0 && report.recommendedIndex < 7);
  assert.equal(report.variants[3].isBaseline, true);
  assert.ok(
    report.variants[6].massGrams > report.variants[0].massGrams,
    'Larger shroud_od variant must have greater alloy mass',
  );
  assert.ok(report.summaryNote.includes('Optimal'));
});

test('Deterministic Parametric NLP Synthesizer (Impeller & Hollow Valve Body) and Conversational B-Rep Edit compile watertight in OpenCASCADE 8.0', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { applyConversationalCadEdit, synthesizeCadProgramFromPrompt } = await import(
    './cadNlpCompiler'
  );

  // 1. 7-blade shrouded centrifugal impeller
  const imp = synthesizeCadProgramFromPrompt(
    'Design a 7-blade centrifugal pump impeller in Ti-6Al-4V: Ø72 mm outer diameter, Ø18 mm shaft bore, 26 mm hub height, 35 deg sweep, 4 lightening holes.',
  );
  assert.equal(imp.spec.partFamily, 'custom_program');
  assert.ok(imp.equationsSolved.length >= 3);
  const impBuilt = await buildOcctBrepModel(imp.spec, 'NOMINAL');
  assert.equal(impBuilt.audit.isValid, true, 'Synthesized 7-blade impeller must be watertight in OCCT 8.0');
  assert.ok(impBuilt.audit.volumeCm3 > 10, `Expected impeller volume > 10 cm³, got ${impBuilt.audit.volumeCm3}`);
  assert.ok(impBuilt.solidStep && impBuilt.solidStep.includes('ISO-10303-21'));

  // 2. Hollow manifold valve body with shell + X-axis cross-port
  const vlv = synthesizeCadProgramFromPrompt(
    'Design a hollow cylindrical manifold valve body in 316L Stainless Steel: Ø58 mm outer body, 64 mm height, 3.5 mm wall, Ø22 mm side cross-port, 4×M6 base flange.',
  );
  const vlvBuilt = await buildOcctBrepModel(vlv.spec, 'NOMINAL');
  assert.equal(vlvBuilt.audit.isValid, true, 'Synthesized hollow valve body must be watertight in OCCT 8.0');
  assert.ok(vlvBuilt.audit.volumeCm3 > 15, `Expected valve volume > 15 cm³, got ${vlvBuilt.audit.volumeCm3}`);

  // 3. Multi-turn conversational edit on the synthesized valve body
  const edited = applyConversationalCadEdit(
    vlv.spec,
    'Update bolt circle to 8×M5 bolts and apply 0.8 mm edge chamfer',
  );
  assert.ok(edited.changeSummary.includes('8×M5'));
  assert.ok(edited.changeSummary.includes('chamfer'));
  const editBuilt = await buildOcctBrepModel(edited.nextSpec, 'NOMINAL');
  assert.equal(editBuilt.audit.isValid, true, 'Conversationally edited B-Rep must remain watertight in OCCT 8.0');
});

test('OpenCASCADE 8.0 watertight ASCII STL exporter emits valid facets matching solidMesh triangle count and integrates into Stage 5 bundle', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { generateOcctAsciiStl } = await import('./exporters');

  const nozzle = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'rkt-noz-laval')!);
  const built = await buildOcctBrepModel(nozzle, 'NOMINAL');
  const expectedFacets = Math.floor(built.solidMesh.triangles.length / 3);
  assert.ok(expectedFacets > 100, `Expected >100 OCCT triangles, got ${expectedFacets}`);

  const stl = generateOcctAsciiStl(built.solidMesh, `${nozzle.partNumber}_NOMINAL`);
  assert.ok(stl.startsWith('solid RKT-NOZ-LAVAL_NOMINAL'));
  assert.ok(stl.trimEnd().endsWith('endsolid RKT-NOZ-LAVAL_NOMINAL'));
  const facetMatches = stl.match(/facet normal /g) ?? [];
  assert.equal(facetMatches.length, expectedFacets);

  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS' as const,
  };
  const artifacts = buildAllEngineeringArtifacts(
    nozzle,
    evaluateConstraints(nozzle),
    computeMetrologyAudit(nozzle, 'SECTION_A_A', 0.96, 'NOMINAL'),
    computeAeroThermalReport(nozzle, meshCfg),
    meshCfg,
    'NOMINAL',
    {
      solidStep: built.solidStep,
      fluidStep: built.fluidStep,
      solidMesh: built.solidMesh,
      audit: built.audit,
    },
  );
  const stlArt = artifacts.find((a) => a.path === 'outputs/RKT-NOZ-LAVAL.stl');
  assert.ok(stlArt, 'Expected RKT-NOZ-LAVAL.stl artifact');
  assert.equal(stlArt.label, 'OpenCASCADE 8.0 Watertight Mesh (STL)');
  assert.ok(stlArt.content.includes('solid RKT-NOZ-LAVAL_NOMINAL'));
});

test('Parametric updateFeatureNominal live-syncs custom_program CadProgramIR geometry in OCCT 8.0 and synthesized parts carry part-accurate feature labels', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { synthesizeCadProgramFromPrompt } = await import('./cadNlpCompiler');

  const imp = synthesizeCadProgramFromPrompt(
    'Design a 7-blade centrifugal impeller in Ti-6Al-4V: Ø72 mm outer diameter, Ø18 mm shaft bore, 26 mm hub height, 35 deg sweep, 4 lightening holes.',
  );

  // Verify synthesized impeller has accurate impeller labels (not leftover nozzle labels)
  const allLabels = imp.spec.features.map((f) => f.label).join(' | ');
  assert.ok(allLabels.includes('Impeller Backplate OD'), `Expected impeller label, got: ${allLabels}`);
  assert.ok(!allLabels.includes('Sonic Throat'), `Impeller labels must not leak rocket nozzle labels: ${allLabels}`);

  const baseBuilt = await buildOcctBrepModel(imp.spec, 'NOMINAL');
  assert.equal(baseBuilt.audit.isValid, true);

  // Update blade count (7 -> 10) and axial length (26 -> 32) via standard parametric slider helper
  let updated = updateFeatureNominal(imp.spec, 'vane_count', 10);
  updated = updateFeatureNominal(updated, 'axial_length', 32);

  const bladeOp = updated.cadProgram?.operations.find((o) => o.op === 'polar_blade_array');
  assert.ok(bladeOp && bladeOp.op === 'polar_blade_array' && bladeOp.count === 10);

  const updatedBuilt = await buildOcctBrepModel(updated, 'NOMINAL');
  assert.equal(updatedBuilt.audit.isValid, true, 'Updated custom_program must remain watertight in OCCT 8.0');
  assert.ok(
    updatedBuilt.audit.volumeCm3 > baseBuilt.audit.volumeCm3,
    `Expected taller 10-blade impeller volume (${updatedBuilt.audit.volumeCm3}) > base (${baseBuilt.audit.volumeCm3})`,
  );
  assert.ok(
    updatedBuilt.audit.faceCount > baseBuilt.audit.faceCount,
    `Expected 10-blade impeller faces (${updatedBuilt.audit.faceCount}) > 7-blade (${baseBuilt.audit.faceCount})`,
  );
});

test('Strict 80-column IGES 5.3 (.igs) exporter emits valid S/G/D/P/T sections, Type 128 NURBS patches, Type 110 edges, and Stage 5 artifact', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { generateIges53 } = await import('./igesExporter');

  const nozzle = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'rkt-noz-laval')!);
  const built = await buildOcctBrepModel(nozzle, 'NOMINAL');
  const igs = generateIges53(built.solidMesh, nozzle.partNumber, nozzle.material);

  const lines = igs.trimEnd().split('\n');
  assert.ok(lines.length > 40, `Expected >40 IGES lines, got ${lines.length}`);
  for (let i = 0; i < Math.min(lines.length, 250); i++) {
    assert.equal(lines[i].length, 80, `IGES line ${i + 1} must be strictly 80 columns, got ${lines[i].length}`);
    assert.ok(
      /^[SGPDT]$/.test(lines[i][72]),
      `IGES line ${i + 1} col 73 must be S/G/D/P/T, got "${lines[i][72]}"`,
    );
  }
  assert.ok(lines[0][72] === 'S', 'IGES must start with Start (S) section');
  assert.ok(lines[lines.length - 1][72] === 'T', 'IGES must end with Terminate (T) section');
  assert.ok(igs.includes('128,'), 'IGES must contain Type 128 NURBS surface entities');
  assert.ok(igs.includes('110,'), 'IGES must contain Type 110 3D B-Rep edge line entities');

  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS' as const,
  };
  const artifacts = buildAllEngineeringArtifacts(
    nozzle,
    evaluateConstraints(nozzle),
    computeMetrologyAudit(nozzle, 'SECTION_A_A', 0.96, 'NOMINAL'),
    computeAeroThermalReport(nozzle, meshCfg),
    meshCfg,
    'NOMINAL',
    {
      solidStep: built.solidStep,
      fluidStep: built.fluidStep,
      solidMesh: built.solidMesh,
      audit: built.audit,
    },
  );
  const igsArt = artifacts.find((a) => a.path === 'outputs/RKT-NOZ-LAVAL.igs');
  assert.ok(igsArt, 'Expected outputs/RKT-NOZ-LAVAL.igs in Stage 5 deliverables');
  assert.equal(igsArt.language, 'igs');
});

test('OpenCASCADE 8.0 Multi-Body Assembly engine compiles 4 component groups, detects clash vs clearance accurately, and exports compound AP242 STEP', async () => {
  const { buildOcctAssemblyModel } = await import('./occtKernel');

  const nozzle = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'rkt-noz-laval')!);

  // 1. Clean fit with +0.5 mm axial clearance
  const cleanAsm = await buildOcctAssemblyModel(nozzle, 'NOMINAL', 0.5);
  assert.equal(cleanAsm.audit.componentGroups, 4);
  assert.equal(cleanAsm.components.length, 4);
  assert.ok(cleanAsm.audit.bodyCount >= 7, `Expected >=7 solid bodies, got ${cleanAsm.audit.bodyCount}`);
  assert.equal(cleanAsm.audit.clashStatus, 'CLASH_FREE');
  assert.equal(cleanAsm.audit.interferenceVolumeMm3, 0);
  assert.ok(cleanAsm.audit.minClearanceMm > 0.3, `Expected minClearanceMm > 0.3, got ${cleanAsm.audit.minClearanceMm}`);
  assert.ok(cleanAsm.assemblyStep.includes('ISO-10303-21;'));
  assert.ok(cleanAsm.assemblyStep.includes('MANIFOLD_SOLID_BREP'));

  // 2. Deliberate -1.5 mm overlap -> must detect real BRepAlgoAPI_Common interference volume
  const clashAsm = await buildOcctAssemblyModel(nozzle, 'NOMINAL', -1.5);
  assert.equal(clashAsm.audit.clashStatus, 'INTERFERENCE_DETECTED');
  assert.ok(
    clashAsm.audit.interferenceVolumeMm3 > 100,
    `Expected interferenceVolumeMm3 > 100 mm³, got ${clashAsm.audit.interferenceVolumeMm3}`,
  );
});

test('Native OpenCASCADE 8.0 STEP Decompiler imports an AP242 STEP solid, classifies faces & cylindrical bores, and compiles editable CadProgramIR v2.0', async () => {
  const { buildOcctBrepModel, decompileStepToBlueprintSpec } = await import('./occtKernel');

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const built = await buildOcctBrepModel(swirler, 'NOMINAL');
  assert.ok(built.solidStep && built.solidStep.includes('ISO-10303-21'));

  const { spec, decompileSummary } = await decompileStepToBlueprintSpec(
    built.solidStep,
    'vendor_swirler.step',
  );
  assert.equal(spec.partFamily, 'custom_program');
  assert.ok(spec.cadProgram && spec.cadProgram.base, 'Decompiled STEP must produce editable CadProgramIR');
  assert.equal(decompileSummary.isValid, true);
  assert.ok(decompileSummary.faceCount > 10, `Expected >10 faces, got ${decompileSummary.faceCount}`);
  assert.ok(decompileSummary.cylinders >= 2, `Expected >=2 cylindrical faces, got ${decompileSummary.cylinders}`);
  assert.ok(decompileSummary.detectedBores >= 1, 'Expected at least 1 detected cylindrical bore');
  assert.ok(decompileSummary.exactVolumeCm3 > 5, `Expected volume > 5 cm³, got ${decompileSummary.exactVolumeCm3}`);
});

test('True 3D OpenCASCADE 8.0 Boolean Revision Diff computes exact added/removed volumes, mass delta, and tessellated diff meshes between Rev A and Rev B', async () => {
  const { buildOcctRevisionDiff } = await import('./occtKernel');

  const revA = cloneSpec(BENCHMARK_SPECS[0]);
  const revB = updateFeatureNominal(revA, 'shroud_od', revA.features.find((f) => f.key === 'shroud_od')!.nominal + 4.0);

  const diff = await buildOcctRevisionDiff(revA, revB, 'NOMINAL');
  assert.equal(diff.audit.hasGeometryChange, true);
  assert.ok(diff.audit.addedVolumeCm3 > 5.0, `Expected addedVolumeCm3 > 5.0 cm³, got ${diff.audit.addedVolumeCm3}`);
  assert.ok(diff.audit.deltaMassGrams > 20.0, `Expected deltaMassGrams > 20 g, got ${diff.audit.deltaMassGrams}`);
  assert.ok(diff.audit.volBCm3 > diff.audit.volACm3);
  assert.ok(diff.addedMesh && diff.addedMesh.triangles.length > 30, 'Added Boolean solid mesh must be tessellated');
  assert.ok(diff.unchangedMesh && diff.unchangedMesh.triangles.length > 30, 'Unchanged core mesh must be tessellated');
});

test('External Solver Results parser ingests ANSYS CSV, Fluent CSV, LS-DYNA CSV, and ASCII VTK, maps 3D hotspots, and applies guided CAD redesign', async () => {
  const {
    applySolverRedesignToSpec,
    generateSampleSolverExport,
    parseExternalSolverResults,
  } = await import('./solverFeedback');

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);

  // 1. ANSYS Mechanical Stress CSV -> triggers wall thickening redesign
  const ansysSample = generateSampleSolverExport(swirler, 'ANSYS_STRESS');
  const ansysReport = parseExternalSolverResults(ansysSample.content, ansysSample.fileName, swirler);
  assert.equal(ansysReport.solverKind, 'ANSYS_MECHANICAL');
  assert.equal(ansysReport.fieldType, 'VON_MISES_MPA');
  assert.equal(ansysReport.verdict, 'REDESIGN_REQUIRED');
  assert.ok(ansysReport.hotspots.length >= 3);
  assert.ok(ansysReport.redesignAction, 'Critical ANSYS stress must emit a concrete redesignAction');

  const redesigned = applySolverRedesignToSpec(swirler, ansysReport);
  const oldOd = swirler.features.find((f) => f.key === 'shroud_od')!.nominal;
  const newOd = redesigned.features.find((f) => f.key === 'shroud_od')!.nominal;
  assert.ok(newOd > oldOd, `Expected redesigned shroud_od (${newOd}) > baseline (${oldOd})`);
  assert.ok(redesigned.resolutionAuditLog.some((e) => e.featureId === 'EXT-SOLVER'));

  // 2. Fluent Flow Separation CSV -> triggers vane exit angle smoothing
  const fluentSample = generateSampleSolverExport(swirler, 'FLUENT_SEPARATION');
  const fluentReport = parseExternalSolverResults(fluentSample.content, fluentSample.fileName, swirler);
  assert.equal(fluentReport.solverKind, 'ANSYS_FLUENT');
  assert.equal(fluentReport.fieldType, 'FLOW_SEPARATION_INDEX');
  assert.equal(fluentReport.verdict, 'REDESIGN_REQUIRED');

  // 3. Legacy ASCII VTK (OpenFOAM / ParaView / COMSOL)
  const vtkText = `# vtk DataFile Version 3.0
OpenFOAM thermal stress export
ASCII
DATASET UNSTRUCTURED_GRID
POINTS 3 float
18.5 4.2 -10.0
21.0 0.0 0.0
14.2 -8.5 12.0
POINT_DATA 3
SCALARS VonMises_MPa float 1
LOOKUP_TABLE default
965.4
420.1
310.8
`;
  const vtkReport = parseExternalSolverResults(vtkText, 'openfoam_stress.vtk', swirler);
  assert.equal(vtkReport.nodeCount, 3);
  assert.equal(vtkReport.maxVal, 965.4);
  assert.equal(vtkReport.hotspots[0].xMm, 18.5);
});

test('Automated 2D Production Drawing generator emits ISO A3 SVG and AutoCAD DXF from OCCT B-Rep edges and registers both in Stage 5 export manifest', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { generateProductionDrawingDxf, generateProductionDrawingSvg } = await import(
    './drawingExporter'
  );

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const built = await buildOcctBrepModel(swirler, 'NOMINAL');

  const svg = generateProductionDrawingSvg(swirler, built.solidMesh, built.audit, 'NOMINAL');
  assert.ok(svg.startsWith('<?xml') && svg.includes('<svg') && svg.includes('</svg>'));
  assert.ok(svg.includes('FRONT ELEVATION (Z–X)'));
  assert.ok(svg.includes('AXIAL END VIEW (X–Y)'));
  assert.ok(svg.includes('ISOMETRIC REFERENCE (3D B-REP)'));
  assert.ok(svg.includes(swirler.partNumber));

  const dxf = generateProductionDrawingDxf(swirler, built.solidMesh, built.audit, 'NOMINAL');
  assert.ok(dxf.includes('SECTION\n2\nENTITIES'));
  assert.ok(dxf.includes('LINE'));
  assert.ok(dxf.includes('TITLEBLOCK'));
  assert.ok(dxf.trimEnd().endsWith('EOF'));

  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS' as const,
  };
  const artifacts = buildAllEngineeringArtifacts(
    swirler,
    evaluateConstraints(swirler),
    computeMetrologyAudit(swirler, 'SECTION_A_A', 0.96, 'NOMINAL'),
    computeAeroThermalReport(swirler, meshCfg),
    meshCfg,
    'NOMINAL',
    {
      solidStep: built.solidStep,
      fluidStep: built.fluidStep,
      solidMesh: built.solidMesh,
      audit: built.audit,
    },
  );
  assert.ok(artifacts.some((a) => a.path === `outputs/${swirler.partNumber}_drawing.svg`));
  assert.ok(artifacts.some((a) => a.path === `outputs/${swirler.partNumber}_drawing.dxf`));
});

test('Research-Paper Equation CAD Compiler (Rao Bell Nozzle, ISO 53 Involute Gear) and multi-family NLP prompts compile watertight in OCCT 8.0 without mixing old vault parts', async () => {
  const { synthesizeEquationCadSpec } = await import('./equationCad');
  const { synthesizeCadProgramFromPrompt } = await import('./cadNlpCompiler');
  const { buildOcctBrepModel } = await import('./occtKernel');

  // 1. Rao Parabolic Bell Nozzle
  const raoSpec = synthesizeEquationCadSpec('rao_bell_nozzle', {
    throatDiameterMm: 18,
    expansionRatio: 5.0,
    bellLengthPct: 80,
    wallThicknessMm: 3.0,
    boltCount: 6,
  });
  assert.equal(raoSpec.partFamily, 'custom_program');
  assert.ok(raoSpec.partNumber.startsWith('RAO-NOZ-'));
  const raoBuilt = await buildOcctBrepModel(raoSpec, 'NOMINAL');
  assert.equal(raoBuilt.audit.isValid, true);
  assert.ok(raoBuilt.audit.volumeCm3 > 10, `Expected Rao nozzle volume > 10 cm3, got ${raoBuilt.audit.volumeCm3}`);

  // 2. ISO 53 Involute Spur Gear
  const gearSpec = synthesizeEquationCadSpec('involute_gear', {
    moduleMm: 2.5,
    toothCount: 16,
    faceWidthMm: 14,
    boreDiameterMm: 12,
    pressureAngleDeg: 20,
  });
  assert.ok(gearSpec.partNumber.startsWith('ISO53-'));
  const gearBuilt = await buildOcctBrepModel(gearSpec, 'NOMINAL');
  assert.equal(gearBuilt.audit.isValid, true);
  assert.ok(gearBuilt.audit.volumeCm3 > 5, `Expected gear volume > 5 cm3, got ${gearBuilt.audit.volumeCm3}`);

  // 3. Prompt for a mounting plate or bracket MUST NOT fall back to the vault De Laval nozzle!
  const plateRes = synthesizeCadProgramFromPrompt('Design a 100x80 mm mounting plate 12 mm thick with center bore 24 mm in Al 6061');
  assert.ok(plateRes.spec.partNumber.startsWith('PLT-'), `Expected PLT- prefix, got ${plateRes.spec.partNumber}`);
  assert.equal(plateRes.spec.features.filter((f) => f.status === 'AMBIGUOUS').length, 0);
  const plateBuilt = await buildOcctBrepModel(plateRes.spec, 'NOMINAL');
  assert.equal(plateBuilt.audit.isValid, true);

  const brkRes = synthesizeCadProgramFromPrompt('Design a 90x60 mm structural bracket 10 mm thick with 20 mm bore');
  assert.ok(brkRes.spec.partNumber.startsWith('BRK-'), `Expected BRK- prefix, got ${brkRes.spec.partNumber}`);

  const gearPrompt = synthesizeCadProgramFromPrompt('Design a 20 teeth spur gear module 2 width 14 bore 12');
  assert.ok(gearPrompt.spec.partNumber.startsWith('ISO53-'));
});

test('Multi-Process DFM Should-Cost Router & Fanuc CNC Roughing G-Code compute Buy-to-Fly, volume curves, and valid NC cycles', async () => {
  const { computeManufacturingCostReport, generateCncRoughingGcode } = await import(
    './manufacturingEngine'
  );
  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const cost10 = computeManufacturingCostReport(swirler, null, 162.4, 10, 'NOMINAL');
  assert.ok(cost10.buyToFlyRatio >= 1.2);
  assert.equal(cost10.quotes.length, 3);
  assert.equal(cost10.volumeCurve.length, 5);
  assert.ok(
    cost10.volumeCurve[0].cncUnitUsd > cost10.volumeCurve[4].cncUnitUsd,
    'Unit cost should decrease with volume amortization',
  );

  const gcode = generateCncRoughingGcode(swirler, null, 'NOMINAL');
  assert.ok(gcode.includes('O1001'));
  assert.ok(gcode.includes('G71'));
  assert.ok(gcode.includes('G83'));
  assert.ok(gcode.includes('M30'));
});

test('ISO 286 / VDI 2230 Assembly Tolerance Stack-Up & ECO Design Dossier compute Cpk, Pareto variance, bolt preload SF, and Stage 5 artifacts', async () => {
  const { computeAssemblyToleranceStackup, generateEcoDesignDossierMarkdown } = await import(
    './toleranceStackup'
  );
  const { computeManufacturingCostReport } = await import('./manufacturingEngine');

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const baseStack = computeAssemblyToleranceStackup(swirler, 'NOMINAL');
  assert.ok(baseStack.gasketCompression.nominal > 15 && baseStack.gasketCompression.nominal < 25);
  assert.ok(baseStack.vdi2230Joint.jointSeparationSafetyFactor > 1.0);
  const shareSum = baseStack.contributors.reduce((s, c) => s + c.varianceSharePct, 0);
  assert.ok(Math.abs(shareSum - 100) < 1.0, `Expected variance shares ~100%, got ${shareSum}`);

  // Tightening the dominant contributor (groove_depth) strictly improves Cpk
  const tightened = computeAssemblyToleranceStackup(swirler, 'NOMINAL', { groove_depth: 0.03 });
  assert.ok(tightened.gasketCompression.cpk > baseStack.gasketCompression.cpk);

  const meshCfg = {
    density: 'MEDIUM' as const,
    boundaryLayers: 6,
    growthRate: 1.2,
    targetYPlus: 30,
    solverFormat: 'ANSYS' as const,
  };
  const metrology = computeMetrologyAudit(swirler, 'SECTION_A_A', 0.96, 'NOMINAL');
  const costRep = computeManufacturingCostReport(swirler, null, 162.4, 10, 'NOMINAL');
  const dossier = generateEcoDesignDossierMarkdown({
    spec: swirler,
    envelope: 'NOMINAL',
    occtAudit: null,
    metrology,
    stackup: baseStack,
    costReport: costRep,
  });
  assert.ok(dossier.includes('VDI 2230 Bolted Flange Joint'));
  assert.ok(dossier.includes('Buy-to-Fly Ratio'));

  const artifacts = buildAllEngineeringArtifacts(
    swirler,
    evaluateConstraints(swirler),
    metrology,
    computeAeroThermalReport(swirler, meshCfg),
    meshCfg,
    'NOMINAL',
  );
  assert.ok(artifacts.some((a) => a.path === `cam/${swirler.partNumber}_roughing.nc`));
  assert.ok(artifacts.some((a) => a.path === 'outputs/manufacturing_should_cost.json'));
  assert.ok(artifacts.some((a) => a.path === `outputs/${swirler.partNumber}_eco_design_dossier.md`));
});

test('NSGA-II Inverse Physics-to-B-Rep Optimizer evaluates 500+ candidates, builds Pareto front, and compiles MIN_MASS winner watertight in OCCT 8.0', async () => {
  const { runInversePhysicsOptimization } = await import('./inversePhysicsOptimizer');
  const { buildOcctBrepModel } = await import('./occtKernel');

  const result = runInversePhysicsOptimization({
    archetype: 'rao_bell_nozzle',
    alloy: 'INCONEL_718',
    designPressureBar: 45,
    massFlowKgS: 1.2,
    targetRatio: 5.5,
    minFos: 1.8,
    maxMassGrams: 550,
    maxOverhangPct: 25,
  });

  assert.ok(result.evaluatedCount >= 500, `Expected >=500 candidates, got ${result.evaluatedCount}`);
  assert.ok(result.paretoFront.length >= 2, `Expected >=2 Pareto points, got ${result.paretoFront.length}`);
  assert.equal(result.winners.length, 3);

  const minMass = result.winners.find((w) => w.role === 'MIN_MASS')!;
  const maxFos = result.winners.find((w) => w.role === 'MAX_FOS')!;
  assert.ok(minMass && maxFos);
  assert.ok(
    minMass.point.massGrams <= maxFos.point.massGrams,
    `Expected MIN_MASS (${minMass.point.massGrams} g) <= MAX_FOS (${maxFos.point.massGrams} g)`,
  );

  const built = await buildOcctBrepModel(minMass.spec, 'NOMINAL');
  assert.equal(built.audit.isValid, true, 'NSGA-II MIN_MASS winner B-Rep must compile watertight in OCCT 8.0');
  assert.ok(built.audit.volumeCm3 > 5, `Expected positive OCCT volume, got ${built.audit.volumeCm3}`);
});

test('Hybrid B-Rep + Implicit SDF TPMS Gyroid & Schwarz-D Marching Tetrahedra engine extracts valid lattice mesh, mass savings, and ASCII STL', async () => {
  const { buildTpmsLatticeMesh, generateTpmsAsciiStl } = await import('./tpmsLattice');
  const swirler = cloneSpec(BENCHMARK_SPECS[0]);

  const gyroid = buildTpmsLatticeMesh(swirler, 'NOMINAL', {
    surfaceType: 'GYROID',
    cellSizeMm: 10,
    wallThicknessMm: 1.4,
    resolution: 18,
  });
  assert.ok(gyroid.metrics.triangleCount > 200, `Expected >200 Gyroid triangles, got ${gyroid.metrics.triangleCount}`);
  assert.ok(gyroid.metrics.massSavingsPct > 20, `Expected >20% mass savings, got ${gyroid.metrics.massSavingsPct}`);
  assert.ok(gyroid.metrics.heatTransferMultiplier > 1.3, `Expected heat transfer multiplier >1.3, got ${gyroid.metrics.heatTransferMultiplier}`);

  const schwarzD = buildTpmsLatticeMesh(swirler, 'NOMINAL', {
    surfaceType: 'SCHWARZ_D',
    cellSizeMm: 10,
    wallThicknessMm: 1.4,
    resolution: 18,
  });
  assert.ok(schwarzD.metrics.triangleCount > 200, `Expected >200 Schwarz-D triangles, got ${schwarzD.metrics.triangleCount}`);

  const stl = generateTpmsAsciiStl(gyroid, swirler.partNumber);
  assert.ok(stl.startsWith(`solid ${swirler.partNumber}_TPMS_GYROID`));
  assert.ok(stl.trimEnd().endsWith(`endsolid ${swirler.partNumber}_TPMS_GYROID`));
});

test('2D Axisymmetric Method of Characteristics (MOC) solver computes choked Mach contour, C+/C- characteristic web, Cf, and Summerfield separation', async () => {
  const { computeAxisymmetricMocReport, prandtlMeyerRad, solveAreaMach } = await import('./mocSolver');
  const nozzle = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'rkt-noz-laval')!);

  assert.ok(solveAreaMach(4.0, 1.22, 'SUPERSONIC') > 2.5);
  assert.ok(prandtlMeyerRad(2.5, 1.22) > 0.5);

  const seaLevel = computeAxisymmetricMocReport(nozzle, 'NOMINAL', 1.013);
  const altitude = computeAxisymmetricMocReport(nozzle, 'NOMINAL', 0.1);

  assert.equal(seaLevel.chokedFlow, true);
  assert.ok(seaLevel.exitMach > 2.0, `Expected supersonic exitMach > 2.0, got ${seaLevel.exitMach}`);
  assert.ok(seaLevel.characteristics.length >= 4, `Expected >=4 C+/C- lines, got ${seaLevel.characteristics.length}`);
  assert.ok(seaLevel.thrustCoeffCf > 1.0, `Expected Cf > 1.0, got ${seaLevel.thrustCoeffCf}`);
  assert.ok(
    altitude.thrustCoeffCf >= seaLevel.thrustCoeffCf,
    `Altitude Cf (${altitude.thrustCoeffCf}) should be >= sea-level Cf (${seaLevel.thrustCoeffCf})`,
  );
});

test('OpenCASCADE Orthographic HLR Projection Pack renders Front XY & Side XZ SVGs with finite aspect ratios for closed-loop visual metrology', async () => {
  const { buildOcctBrepModel } = await import('./occtKernel');
  const { buildOcctHlrProjectionPack } = await import('./hlrVisualDiff');

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const built = await buildOcctBrepModel(swirler, 'NOMINAL');
  const pack = buildOcctHlrProjectionPack(built.solidMesh, built.audit);

  assert.ok(pack.frontSvg.includes('<svg') && pack.frontSvg.includes('<line'));
  assert.ok(pack.sideSvg.includes('<svg') && pack.sideSvg.includes('<line'));
  assert.ok(pack.projectedSegmentCount > 50, `Expected >50 HLR segments, got ${pack.projectedSegmentCount}`);
  assert.ok(Number.isFinite(pack.aspectXY) && pack.aspectXY > 0);
  assert.ok(Number.isFinite(pack.aspectXZ) && pack.aspectXZ > 0);
});

test('AI JSON Sanitizer parses fenced, trailing-comma, double-encoded, and truncated JSON and normalizes CadProgramIR aliases cleanly', async () => {
  const { normalizeCadProgramIR, safeParseAiJson } = await import('./cadJsonSanitizer');
  const { buildOcctBrepModel } = await import('./occtKernel');

  // 1. Markdown fence + trailing comma + prose wrapper
  const fenced = `Here is your extracted JSON:\n\`\`\`json\n{"partNumber": "FLG-99", "flangeOdMm": 84,}\n\`\`\`\nDone!`;
  const p1 = safeParseAiJson<{ partNumber: string; flangeOdMm: number }>(fenced);
  assert.equal(p1.partNumber, 'FLG-99');
  assert.equal(p1.flangeOdMm, 84);

  // 2. Double-encoded JSON string
  const doubleEncoded = JSON.stringify(JSON.stringify({ ok: true, count: 6 }));
  const p2 = safeParseAiJson<{ ok: boolean; count: number }>(doubleEncoded);
  assert.equal(p2.ok, true);
  assert.equal(p2.count, 6);

  // 3. Revolve `profile` shorthand + unsorted loft stations + missing operations array
  const messyProgram = JSON.stringify({
    cadProgram: {
      base: {
        kind: 'revolved',
        profile: [
          [10, -20],
          [32, -20],
          [32, -10],
          [22, -10],
          [22, 20],
          [10, 20],
        ],
      },
      operations: [
        { op: 'bolt_circle_cut', count: 6, bcdDiameterMm: 52, holeDiameterMm: 5.5, zStartMm: -22, depthMm: 14 },
      ],
    },
  });
  const norm = normalizeCadProgramIR(messyProgram);
  assert.equal(norm.version, '2.0');
  assert.equal(norm.base.kind, 'revolve');

  const spec = cloneSpec(BENCHMARK_SPECS[0]);
  spec.partFamily = 'custom_program';
  spec.cadProgram = norm;
  const built = await buildOcctBrepModel(spec, 'NOMINAL');
  assert.equal(built.audit.isValid, true, 'Normalized CadProgramIR must compile watertight in OCCT 8.0');
  assert.ok(built.audit.volumeCm3 > 15);
});

test('Dimension-faithful Vision fallback compiler builds watertight OpenCASCADE 8.0 solids from extracted drawing specs even when Vision omits cadProgramJson', async () => {
  const { synthesizeCadProgramFromExtractedBlueprint } = await import('./cadJsonSanitizer');
  const { buildOcctBrepModel } = await import('./occtKernel');

  // 1. Stepped flange drawing with extracted dimensions only
  const flangeProg = synthesizeCadProgramFromExtractedBlueprint({
    partName: 'High-Pressure Actuator Flange',
    flangeOdMm: 96,
    shroudOdMm: 62,
    hubBoreMm: 28,
    axialLengthMm: 48,
    boltCount: 6,
    material: '316L Stainless Steel',
  });
  const flangeSpec = cloneSpec(BENCHMARK_SPECS[0]);
  flangeSpec.partFamily = 'custom_program';
  flangeSpec.cadProgram = flangeProg;
  const builtFlange = await buildOcctBrepModel(flangeSpec, 'NOMINAL');
  assert.equal(builtFlange.audit.isValid, true, 'Fallback flange must compile watertight in OCCT 8.0');
  assert.ok(Math.abs(builtFlange.audit.boundingBoxMm[0] - 96) < 2.0);
  assert.ok(
    builtFlange.audit.boundingBoxMm.some((dim) => Math.abs(dim - 48) < 2.0),
    `Expected axial length ~48 mm in bbox ${builtFlange.audit.boundingBoxMm.join('×')}`,
  );

  // 2. Mounting bracket drawing with extracted dimensions only
  const bracketProg = synthesizeCadProgramFromExtractedBlueprint({
    partName: 'Servo Mounting Plate Bracket',
    flangeOdMm: 90,
    hubBoreMm: 22,
    axialLengthMm: 12,
    boltCount: 4,
    material: 'Al 6061-T6',
  });
  const brkSpec = cloneSpec(BENCHMARK_SPECS[0]);
  brkSpec.partFamily = 'custom_program';
  brkSpec.cadProgram = bracketProg;
  const builtBrk = await buildOcctBrepModel(brkSpec, 'NOMINAL');
  assert.equal(builtBrk.audit.isValid, true, 'Fallback mounting bracket must compile watertight in OCCT 8.0');
});

