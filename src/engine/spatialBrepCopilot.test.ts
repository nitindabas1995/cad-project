import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOcctBrepModel, ensureOcctReady } from './occtKernel';
import { runApexAutonomousArchitect } from './apexCadArchitect';
import {
  applyFaceAnchoredEdit,
  generateExternalSolverDeckFiles,
  matchClickedPointToBrepFace,
} from './spatialBrepCopilot';
import type { SolverBoundaryTag } from './occtTypes';

test('OCCT 8.0 extracts analytical B-Rep face catalog & CNC reachability audit on real solid', async () => {
  await ensureOcctReady();
  const apex = await runApexAutonomousArchitect(
    'Design a NEMA 23 motor mount plate with an SKF 6204 bearing bore and ISO 4762 M6 counterbores in Al 6061',
  );
  assert.ok(apex.winner, 'Expected NEMA 23 + SKF 6204 Apex winner');
  const { audit } = apex.winner.built;
  assert.ok(audit.faceCatalog && audit.faceCatalog.length >= 6, 'Expected populated B-Rep face catalog');
  assert.ok(audit.cncReachability, 'Expected CNC reachability audit');
  assert.ok(audit.cncReachability.setupCount >= 1, 'Expected >= 1 CNC setup');
  assert.ok(audit.cncReachability.estimatedCncCostUsd > 0, 'Expected positive CNC cost');
  assert.ok(audit.cncReachability.estimatedLpbfCostUsd > 0, 'Expected positive LPBF cost');

  const planarFaces = audit.faceCatalog.filter((f) => f.geomType === 'PLANAR');
  const cylFaces = audit.faceCatalog.filter((f) => f.geomType === 'CYLINDRICAL');
  assert.ok(planarFaces.length >= 2, 'Expected planar faces in catalog');
  assert.ok(cylFaces.length >= 2, 'Expected cylindrical faces in catalog');

  // Verify 3D click matching locates a top planar face accurately
  const topFace = planarFaces.find((f) => f.normal[2] > 0.9);
  assert.ok(topFace, 'Expected +Z top planar face');
  const matched = matchClickedPointToBrepFace(topFace.centerMm, [0, 0, 1], audit.faceCatalog);
  assert.ok(matched, 'Expected click match');
  assert.equal(matched.geomType, 'PLANAR');
  assert.ok(matched.normal[2] > 0.85, 'Expected matched face to be +Z planar');
});

test('Spatial B-Rep Copilot applies deterministic face-anchored edits (boss, bore, CNC pass) & compiles watertight in OCCT', async () => {
  await ensureOcctReady();
  const apex = await runApexAutonomousArchitect(
    'Design a structural cantilever L-bracket in Al 7075 for 5000 N vertical load with FoS 2.5',
  );
  assert.ok(apex.winner, 'Expected bracket winner');
  const baseSpec = apex.winner.spec;
  const baseVol = apex.winner.built.audit.volumeCm3;
  const topFace = apex.winner.built.audit.faceCatalog?.find(
    (f) => f.geomType === 'PLANAR' && f.normal[2] > 0.9,
  );
  assert.ok(topFace, 'Expected +Z planar face on bracket');

  // 1. Add cylindrical boss on clicked face via natural language -> volume must increase
  const bossEdit = applyFaceAnchoredEdit(baseSpec, topFace, {
    kind: 'NATURAL_LANGUAGE',
    commandText: 'add 16 mm boss 10 mm tall',
  });
  assert.equal(bossEdit.appliedOpKind, 'ADD_BOSS');
  const specAfterBoss = { ...baseSpec, id: `${baseSpec.id}-boss`, replicadScript: bossEdit.script };
  const builtBoss = await buildOcctBrepModel(specAfterBoss, 'NOMINAL', false);
  assert.equal(builtBoss.audit.isValid, true, 'Boss-edited B-Rep must remain valid');
  assert.ok(
    builtBoss.audit.volumeCm3 > baseVol + 0.5,
    `Expected boss to add volume (${builtBoss.audit.volumeCm3} > ${baseVol})`,
  );

  // 2. Cut coaxial bore through the boss face -> volume must decrease
  const boreEdit = applyFaceAnchoredEdit(specAfterBoss, topFace, {
    kind: 'CUT_BORE',
    diameterMm: 8,
    depthMm: 30,
  });
  const specAfterBore = { ...baseSpec, id: `${baseSpec.id}-bore`, replicadScript: boreEdit.script };
  const builtBore = await buildOcctBrepModel(specAfterBore, 'NOMINAL', false);
  assert.equal(builtBore.audit.isValid, true, 'Bore-edited B-Rep must remain valid');
  assert.ok(
    builtBore.audit.volumeCm3 < builtBoss.audit.volumeCm3 - 0.1,
    `Expected bore to remove volume (${builtBore.audit.volumeCm3} < ${builtBoss.audit.volumeCm3})`,
  );
});

test('External Solver Pre-Processor generates OpenFOAM, CalculiX/Abaqus .inp, PyANSYS, and custom AP242 STEP Named Selections', async () => {
  await ensureOcctReady();
  const apex = await runApexAutonomousArchitect(
    'Design a circular flange 120 mm OD, 14 mm thick, 45 mm bore with an AS568 O-ring groove for 80 bar hydraulic pressure in 316L Stainless',
  );
  assert.ok(apex.winner, 'Expected flange winner');
  const spec = apex.winner.spec;
  const faces = apex.winner.built.audit.faceCatalog ?? [];
  assert.ok(faces.length >= 4, 'Expected face catalog');

  const tags: SolverBoundaryTag[] = [
    {
      id: 'BC-1',
      faceId: faces[0].id,
      patchName: 'HYDRAULIC_INLET_80BAR',
      kind: 'INLET',
      geomType: faces[0].geomType,
      areaMm2: faces[0].areaMm2,
      centerMm: faces[0].centerMm,
      normal: faces[0].normal,
      magnitude: 12,
      unit: 'm/s',
    },
    {
      id: 'BC-2',
      faceId: faces[1].id,
      patchName: 'BOLTED_DATUM_A_FIXED',
      kind: 'FIXED_SUPPORT',
      geomType: faces[1].geomType,
      areaMm2: faces[1].areaMm2,
      centerMm: faces[1].centerMm,
      normal: faces[1].normal,
    },
    {
      id: 'BC-3',
      faceId: faces[2].id,
      patchName: 'PRESSURE_FACE_80BAR',
      kind: 'PRESSURE_LOAD',
      geomType: faces[2].geomType,
      areaMm2: faces[2].areaMm2,
      centerMm: faces[2].centerMm,
      normal: faces[2].normal,
      magnitude: 80,
      unit: 'bar',
    },
  ];

  // Build STEP with custom Named Selections embedded directly in AP242 ADVANCED_FACE entities
  const builtWithStep = await buildOcctBrepModel(
    spec,
    'NOMINAL',
    true,
    null,
    tags.map((t) => ({ faceId: t.faceId, patchName: t.patchName })),
  );
  assert.ok(builtWithStep.solidStep, 'Expected AP242 STEP payload');
  assert.ok(
    builtWithStep.solidStep.includes('HYDRAULIC_INLET_80BAR'),
    'AP242 STEP must contain user-tagged HYDRAULIC_INLET_80BAR Named Selection',
  );
  assert.ok(
    builtWithStep.solidStep.includes('BOLTED_DATUM_A_FIXED'),
    'AP242 STEP must contain user-tagged BOLTED_DATUM_A_FIXED Named Selection',
  );

  const deck = generateExternalSolverDeckFiles(
    spec,
    builtWithStep.audit,
    tags,
    builtWithStep.solidStep,
    builtWithStep.fluidStep,
  );

  assert.ok(deck['README_SOLVER_HANDOFF.md'].includes('HYDRAULIC_INLET_80BAR'));
  assert.ok(deck['openfoam/0/U'].includes('HYDRAULIC_INLET_80BAR'));
  assert.ok(deck['openfoam/system/snappyHexMeshDict'].includes('snappyHexMeshDict'));
  assert.ok(deck['ansys_pyansys/setup_fluent_mechanical.py'].includes('BOLTED_DATUM_A_FIXED'));
  const ccxKey = Object.keys(deck).find((k) => k.endsWith('_static_fem.inp'));
  assert.ok(ccxKey, 'Expected CalculiX/Abaqus .inp FEM deck');
  assert.ok(deck[ccxKey].includes('*BOUNDARY'));
  assert.ok(deck[ccxKey].includes('PRESSURE_FACE_80BAR'));
});
