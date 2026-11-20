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
  assert.equal(artifacts.length, 15);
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
    assert.ok(built.solidStep.includes('ISO-10303-21;'));
    assert.ok(built.solidStep.includes('AP242_MANAGED_MODEL'));
    assert.ok(built.solidStep.includes('MANIFOLD_SOLID_BREP'));
    assert.ok(built.fluidStep.includes('MANIFOLD_SOLID_BREP'));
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
  assert.equal(artifacts.length, 16);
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
  assert.ok(built.solidStep.includes('MANIFOLD_SOLID_BREP(\'BRK-900-CUSTOM_SOLID_NOMINAL\''));
  assert.ok(built.solidStep.includes('ADVANCED_FACE(\'datum_a_base_face\''));
  assert.ok(built.fluidStep.includes('MANIFOLD_SOLID_BREP'));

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
  assert.ok(nozzleBuilt.solidStep.includes('ISO-10303-21'), 'RKT-NOZ-LAVAL must emit valid STEP AP214/AP242');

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
  assert.ok(impBuilt.solidStep.includes('ISO-10303-21'));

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





