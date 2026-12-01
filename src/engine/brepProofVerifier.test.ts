import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';
import {
  extractGeometricContract,
  inspectOcctBrepFeatures,
  normalizeEngineeringUnits,
  verifyShapeAgainstContract,
} from './brepProofVerifier';

const USER_EXACT_PLATE_PROMPT =
  'Create a flat base plate 120 mm long, 80 mm wide, and 8 mm thick. Cut four 6.6 mm diameter through-holes located 10 mm inset from each of the four corners. Cut a rectangular slot 40 mm long by 15 mm wide dead center through the plate.';

const USER_EXACT_FLANGE_PROMPT =
  'Create a circular flange 120 mm in outer diameter and 12 mm thick, with a 50 mm central bore. Add six 8 mm bolt holes equally spaced on a 90 mm pitch circle diameter (PCD)';

test('normalizeEngineeringUnits converts inches and cm to exact mm', () => {
  const norm = normalizeEngineeringUnits('4 inch x 2" x 0.5 in plate with 1 cm hole');
  assert.match(norm, /101\.6 mm/);
  assert.match(norm, /50\.8 mm/);
  assert.match(norm, /12\.7 mm/);
  assert.match(norm, /10 mm/);
});

test('extractGeometricContract parses user plate, corner-inset holes, and center rectangular slot accurately', () => {
  const contract = extractGeometricContract(USER_EXACT_PLATE_PROMPT);
  assert.equal(contract.baseKind, 'RECT_PLATE');
  assert.equal(contract.envelope.lengthMm, 120);
  assert.equal(contract.envelope.widthMm, 80);
  assert.equal(contract.envelope.thicknessMm, 8);
  assert.equal(contract.forbidUnrequestedCornerChamfers, true);
  assert.equal(contract.forbidUnrequestedCenterBore, true);

  assert.equal(contract.holes.length, 1);
  assert.equal(contract.holes[0].count, 4);
  assert.equal(contract.holes[0].diameterMm, 6.6);
  assert.equal(contract.holes[0].through, true);
  assert.equal(contract.holes[0].insetMm, 10);
  assert.deepEqual(contract.holes[0].expectedCentersXY, [
    [50, 30],
    [-50, 30],
    [-50, -30],
    [50, -30],
  ]);

  assert.equal(contract.slots.length, 1);
  assert.equal(contract.slots[0].lengthMm, 40);
  assert.equal(contract.slots[0].widthMm, 15);
  assert.equal(contract.slots[0].roundedEnds, false);
  assert.equal(contract.slots[0].through, true);
  assert.deepEqual(contract.slots[0].centerXY, [0, 0]);

  const expectedVol = 120 * 80 * 8 - 4 * Math.PI * 3.3 * 3.3 * 8 - 40 * 15 * 8;
  assert.ok(contract.expectedVolumeMm3 !== undefined);
  assert.ok(Math.abs(contract.expectedVolumeMm3 - expectedVol) < 2);
});

test('extractGeometricContract parses user exact circular flange with central bore and 6-bolt PCD accurately', () => {
  const contract = extractGeometricContract(USER_EXACT_FLANGE_PROMPT);
  assert.equal(contract.baseKind, 'CYLINDER_FLANGE');
  assert.equal(contract.envelope.outerDiameterMm, 120);
  assert.equal(contract.envelope.thicknessMm, 12);
  assert.equal(contract.forbidUnrequestedStep, true);

  assert.equal(contract.holes.length, 2);
  const centerBore = contract.holes.find((h) => h.placement === 'CENTER');
  const pcdHoles = contract.holes.find((h) => h.placement === 'BOLT_CIRCLE');
  assert.ok(centerBore, 'Expected central bore');
  assert.equal(centerBore.diameterMm, 50);
  assert.equal(centerBore.count, 1);
  assert.equal(centerBore.through, true);

  assert.ok(pcdHoles, 'Expected bolt circle holes');
  assert.equal(pcdHoles.count, 6);
  assert.equal(pcdHoles.diameterMm, 8);
  assert.equal(pcdHoles.bcdMm, 90);
  assert.equal(pcdHoles.through, true);

  // Exact analytical volume: pi * (60^2 - 25^2 - 6 * 4^2) * 12 = 108,535.74 mm³
  const expectedVol = Math.PI * (60 * 60 - 25 * 25 - 6 * 4 * 4) * 12;
  assert.ok(contract.expectedVolumeMm3 !== undefined);
  assert.ok(Math.abs(contract.expectedVolumeMm3 - expectedVol) < 2);
});

test('OCCT B-Rep Proof Gate REJECTS stepped 4-bolt fallback flange from user screenshot', async () => {
  await ensureOcctReady();
  const contract = extractGeometricContract(USER_EXACT_FLANGE_PROMPT);

  // Recreate the exact broken stepped 2-diameter 4-bolt flange produced by the old fallback
  const wrongSteppedFlange = `function build(rc, params) {
    const flange = rc.makeCylinder(60, 12, [0, 0, 0], [0, 0, 1]);
    const hub = rc.makeCylinder(45.6, 32, [0, 0, 12], [0, 0, 1]);
    let p = rc.safeFuse(flange, hub, 'wrong_step');
    p = rc.safeCut(p, rc.makeCylinder(25, 48, [0, 0, -2], [0, 0, 1]), 'bore');
    for (let i = 0; i < 4; i++) {
      const a = (i * 90 * Math.PI) / 180;
      p = rc.safeCut(p, rc.makeCylinder(4, 16, [52 * Math.cos(a), 52 * Math.sin(a), -2], [0, 0, 1]), 'b');
    }
    return p;
  }`;

  const built = executeReplicadSandbox(wrongSteppedFlange, {}, 1.0);
  try {
    const proof = verifyShapeAgainstContract(built.solid, contract);
    assert.equal(proof.passed, false);
    assert.ok(proof.score < 50, `Expected low proof score on wrong stepped flange, got ${proof.score}`);
    const joined = proof.counterexamples.join('\n');
    assert.match(joined, /ENVELOPE FAIL/i);
    assert.match(joined, /FLAT FLANGE FAIL/i);
    assert.match(joined, /HOLE FAIL/i);
    assert.match(joined, /VOLUME FAIL/i);
  } finally {
    built.solid.delete();
    built.fluidCavity.delete();
  }
});

test('OCCT B-Rep Proof Gate REJECTS wrong chamfered circular-bore plate with exact counterexamples', async () => {
  await ensureOcctReady();
  const contract = extractGeometricContract(USER_EXACT_PLATE_PROMPT);

  const wrongScript = `function build(rc, params) {
    const hw = 48, hd = 36, ch = 6, t = 12;
    let p = rc.draw([-hw + ch, -hd])
      .lineTo([hw - ch, -hd]).lineTo([hw, -hd + ch]).lineTo([hw, hd - ch])
      .lineTo([hw - ch, hd]).lineTo([-hw + ch, hd]).lineTo([-hw, hd - ch]).lineTo([-hw, -hd + ch])
      .close().sketchOnPlane('XY', 0).extrude(t);
    p = rc.safeCut(p, rc.makeCylinder(12, t + 4, [0, 0, -2], [0, 0, 1]), 'wrong_bore');
    for (const [cx, cy] of [[33.6, 25.2], [-33.6, 25.2], [-33.6, -25.2], [33.6, -25.2]]) {
      p = rc.safeCut(p, rc.makeCylinder(3.3, t + 4, [cx, cy, -2], [0, 0, 1]), 'hole');
    }
    return p;
  }`;

  const built = executeReplicadSandbox(wrongScript, {}, 1.0);
  try {
    const proof = verifyShapeAgainstContract(built.solid, contract);
    assert.equal(proof.passed, false);
    assert.ok(proof.score < 50, `Expected low proof score on wrong geometry, got ${proof.score}`);
    const joined = proof.counterexamples.join('\n');
    assert.match(joined, /ENVELOPE FAIL/i);
    assert.match(joined, /CORNER FAIL/i);
    assert.match(joined, /HOLE FAIL/i);
    assert.match(joined, /SLOT FAIL/i);
    assert.match(joined, /UNREQUESTED FEATURE FAIL/i);
  } finally {
    built.solid.delete();
    built.fluidCavity.delete();
  }
});

test('OCCT B-Rep Proof Gate PASSES (100%) on exact plate with 4 corner holes and center rectangular slot', async () => {
  await ensureOcctReady();
  const contract = extractGeometricContract(USER_EXACT_PLATE_PROMPT);

  const exactScript = `function build(rc, params) {
    let p = rc.makeBoxAt(-60, 60, -40, 40, 0, 8);
    for (const [cx, cy] of [[50, 30], [-50, 30], [-50, -30], [50, -30]]) {
      p = rc.safeCut(p, rc.makeCylinder(3.3, 12, [cx, cy, -2], [0, 0, 1]), 'hole');
    }
    p = rc.safeCut(p, rc.makeBoxAt(-20, 20, -7.5, 7.5, -2, 10), 'slot');
    return p;
  }`;

  const built = executeReplicadSandbox(exactScript, {}, 1.0);
  try {
    const features = inspectOcctBrepFeatures(built.solid);
    assert.equal(features.cornerChamferFaces, 0);
    assert.equal(features.holes.length, 4);
    assert.equal(features.slots.length, 1);
    assert.equal(features.slots[0].lengthMm, 40);
    assert.equal(features.slots[0].widthMm, 15);
    assert.equal(features.slots[0].roundedEnds, false);

    const proof = verifyShapeAgainstContract(built.solid, contract);
    assert.equal(proof.passed, true, `Expected 100% pass, got counterexamples: ${proof.counterexamples.join(' | ')}`);
    assert.equal(proof.score, 100);
    assert.equal(proof.counterexamples.length, 0);
  } finally {
    built.solid.delete();
    built.fluidCavity.delete();
  }
});
