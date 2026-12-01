import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';
import { inspectOcctBrepFeatures } from './brepProofVerifier';
import {
  compileSymbolicCad,
  tryDeterministicParametricEdit,
} from './symbolicCadCompiler';
import type { ExtractedBlueprintSpec } from './types';

const USER_EXACT_PLATE_PROMPT =
  'Create a flat base plate 120 mm long, 80 mm wide, and 8 mm thick. Cut four 6.6 mm diameter through-holes located 10 mm inset from each of the four corners. Cut a rectangular slot 40 mm long by 15 mm wide dead center through the plate.';

const USER_EXACT_FLANGE_PROMPT =
  'Create a circular flange 120 mm in outer diameter and 12 mm thick, with a 50 mm central bore. Add six 8 mm bolt holes equally spaced on a 90 mm pitch circle diameter (PCD)';

test('compileSymbolicCad compiles and proves user EXACT circular flange (Ø120×12, Ø50 bore, 6× Ø8 on Ø90 PCD) + live bolt_count slider', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(USER_EXACT_FLANGE_PROMPT);

  assert.equal(res.eligible, true, `Expected eligible=true, got reason=${res.reason}`);
  assert.equal(res.verified, true, `Expected verified=true, got reason=${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.equal(res.proof.detected.holeCount, 7); // 1 center bore + 6 bolt holes
  assert.deepEqual(res.proof.detected.boundingBoxMm, [120, 120, 12]);
  assert.ok(Math.abs(res.proof.detected.volumeCm3 - 108.54) < 0.25);

  assert.equal(res.params?.outer_diameter, 120);
  assert.equal(res.params?.plate_thickness, 12);
  assert.equal(res.params?.center_bore_dia, 50);
  assert.equal(res.params?.hole_diameter, 8);
  assert.equal(res.params?.bolt_circle_dia, 90);
  assert.equal(res.params?.bolt_count, 6);

  // Verify LIVE parametric slider update: change bolt_count to 8 and bolt_circle_dia to 96 mm!
  const updated = executeReplicadSandbox(
    res.script!,
    { ...res.params!, bolt_count: 8, bolt_circle_dia: 96 },
    1.0,
  );
  try {
    const det = inspectOcctBrepFeatures(updated.solid);
    assert.equal(det.holes.length, 9); // 1 center bore + 8 bolt holes
    const boltHoles = det.holes.filter((h) => Math.abs(h.diameterMm - 8) < 0.2);
    assert.equal(boltHoles.length, 8);
    assert.ok(
      boltHoles.every((h) => Math.abs(Math.hypot(h.centerMm[0], h.centerMm[1]) - 48) < 0.25),
      'All 8 updated bolt holes must sit on Ø96 PCD (r = 48 mm)',
    );
  } finally {
    updated.solid.delete();
    updated.fluidCavity.delete();
  }
});

test('compileSymbolicCad compiles and formally proves user exact base plate with live parametric sliders', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(USER_EXACT_PLATE_PROMPT);

  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Expected verified=true, got reason=${res.reason}`);
  assert.ok(res.script && res.script.includes('function build(rc, params)'));
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.equal(res.params?.plate_length, 120);
  assert.equal(res.params?.plate_width, 80);
  assert.equal(res.params?.plate_thickness, 8);
  assert.equal(res.params?.hole_diameter, 6.6);
  assert.equal(res.params?.corner_inset, 10);
  assert.equal(res.params?.slot_length, 40);
  assert.equal(res.params?.slot_width, 15);

  const resized = executeReplicadSandbox(
    res.script!,
    { ...res.params!, plate_length: 140, slot_length: 50 },
    1.0,
  );
  try {
    const det = inspectOcctBrepFeatures(resized.solid);
    assert.equal(det.bounds.dx, 140);
    assert.equal(det.bounds.dy, 80);
    assert.equal(det.bounds.dz, 8);
    assert.equal(det.holes.length, 4);
    assert.ok(det.holes.every((h) => Math.abs(Math.abs(h.centerMm[0]) - 60) < 0.2));
    assert.equal(det.slots.length, 1);
    assert.equal(det.slots[0].lengthMm, 50);
  } finally {
    resized.solid.delete();
    resized.fluidCavity.delete();
  }
});

test('compileSymbolicCad handles counterbored plate at 100% OCCT proof', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create a flat base plate 100 mm long, 80 mm wide, and 12 mm thick. Cut four 6.6 mm diameter through-holes 12 mm inset from each corner, counterbored to 11 mm x 4 mm deep.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Counterbore plate failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.equal(res.params?.counterbore_dia, 11);
  assert.equal(res.params?.counterbore_depth, 4);
});

test('compileSymbolicCad handles stepped rotational shaft at 100% OCCT proof', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create a stepped shaft with 3 sections: 30 mm dia x 40 mm, 20 mm dia x 50 mm, and 12 mm dia x 25 mm.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Stepped shaft failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.deepEqual(res.proof.detected.boundingBoxMm, [30, 30, 115]);
});

test('compileSymbolicCad handles finned heatsink at 100% OCCT proof', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create an aluminum heatsink 80 mm long by 60 mm wide with a 6 mm thick base and 8 cooling fins 20 mm tall and 2 mm thick.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Heatsink failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.deepEqual(res.proof.detected.boundingBoxMm, [80, 60, 26]);
  assert.equal(res.params?.fin_count, 8);
});

test('compileSymbolicCad handles hollow electronics enclosure at 100% OCCT proof', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create a hollow rectangular enclosure 100 x 70 x 40 mm with 3 mm wall thickness.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Enclosure failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.deepEqual(res.proof.detected.boundingBoxMm, [100, 70, 40]);
});

test('compileSymbolicCad handles L-bracket with triangular gusset rib at 100% OCCT proof', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create an L-bracket with legs of 80 mm and 60 mm, 50 mm wide, 8 mm thick, with a 6 mm thick central gusset rib.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `L-bracket with gusset failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed);
  assert.equal(res.params?.gusset_thickness, 6);
});

test('compileSymbolicCad handles hexagonal standoff prism with central bore at 100% OCCT proof', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create a hexagonal standoff 24 mm across flats and 30 mm tall with a 10 mm central through-bore.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Hex standoff failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.equal(res.proof.detected.holeCount, 1);
});

test('compileSymbolicCad handles imperial inch units automatically', async () => {
  await ensureOcctReady();
  const res = compileSymbolicCad(
    'Create a flat base plate 4 inch long, 3 inch wide, and 0.5 inch thick. Cut four 0.25 inch diameter through-holes 0.5 inch inset from each corner.',
  );
  assert.equal(res.eligible, true);
  assert.equal(res.verified, true, `Imperial plate failed: ${res.reason}`);
  assert.ok(res.proof && res.proof.passed && res.proof.score === 100);
  assert.equal(res.params?.plate_length, 101.6);
  assert.equal(res.params?.plate_width, 76.2);
  assert.equal(res.params?.plate_thickness, 12.7);
});

test('tryDeterministicParametricEdit updates flange bolt count, PCD, and thickness deterministically', async () => {
  await ensureOcctReady();
  const compiled = compileSymbolicCad(USER_EXACT_FLANGE_PROMPT);
  assert.ok(compiled.verified && compiled.script && compiled.plan);

  const mockSpec = {
    partNumber: compiled.plan.partNumber,
    partName: compiled.plan.partName,
    material: compiled.plan.material,
    replicadScript: compiled.script,
    features: compiled.plan.parameters.map((p, idx) => ({
      id: `f_${idx}`,
      key: p.key,
      label: p.label,
      nominal: p.nominal,
      tolerancePlus: 0.1,
      toleranceMinus: 0.1,
      unit: p.unit,
      confidence: 1,
      status: 'VERIFIED' as const,
    })),
    resolutionAuditLog: [],
  } as unknown as ExtractedBlueprintSpec;

  const edited = tryDeterministicParametricEdit(
    mockSpec,
    'Change bolt count to 8, increase PCD to 96 mm, and make flange thickness 16 mm',
  );
  assert.equal(edited.matched, true);
  assert.ok(edited.nextSpec && edited.changeSummary);
  assert.equal(edited.nextSpec.features.find((f) => f.key === 'bolt_count')?.nominal, 8);
  assert.equal(edited.nextSpec.features.find((f) => f.key === 'bolt_circle_dia')?.nominal, 96);
  assert.equal(edited.nextSpec.features.find((f) => f.key === 'plate_thickness')?.nominal, 16);
});

test('compileSymbolicCad declines complex sculptural/multi-body prompts so they route to Stateful CAD Agent', () => {
  const res = compileSymbolicCad(
    'Design a multi-body ergonomic dual-wedge laptop cooling stand with 3 separate bodies, curved lofted profile, internal air duct, 4 angled louver fins, Warren truss lattice cutouts, dovetail cross-brace tie-bar, and C-shaped cable clips.',
  );
  assert.equal(res.eligible, false);
  assert.equal(res.verified, false);
});
