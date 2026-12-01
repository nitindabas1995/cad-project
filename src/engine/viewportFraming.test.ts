import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCenteredSectionConstant,
  computeOptimalCameraFrame,
  pickNiceScaleBarMm,
} from './viewportFraming';

test('computeOptimalCameraFrame handles micro (2 mm) through massive (10,000 mm) CAD models without clipping', () => {
  // 1. Micro MEMS gear: 2 mm × 2 mm × 0.8 mm (in world units S=0.1 -> 0.2 × 0.2 × 0.08)
  const micro = computeOptimalCameraFrame(
    { min: { x: -0.1, y: -0.1, z: -0.04 }, max: { x: 0.1, y: 0.1, z: 0.04 } },
    'ISO',
    40,
    1.6,
    0.1,
  );
  assert.ok(micro.distance < 2.0, `Expected micro part camera close (<2 units), got ${micro.distance}`);
  assert.ok(micro.near < micro.distance * 0.1, 'Near plane must stay well in front of micro part');
  assert.ok(micro.far > micro.distance + micro.radius * 4, 'Far plane must enclose micro part');
  assert.equal(micro.scaleBarMm, 0.5);

  // 2. Massive aerospace wing rib: 4,000 mm × 1,200 mm × 400 mm (world units 400 × 120 × 40)
  const huge = computeOptimalCameraFrame(
    { min: { x: -200, y: -60, z: -20 }, max: { x: 200, y: 60, z: 20 } },
    'ISO',
    40,
    1.6,
    0.1,
  );
  assert.ok(huge.distance > 300, `Expected huge part camera pulled back (>300 units), got ${huge.distance}`);
  assert.ok(huge.far > huge.distance + huge.radius * 4, 'Far plane must never clip huge CAD assemblies');
  assert.ok(huge.maxDistance > huge.distance * 4, 'Orbit maxDistance must allow zooming out past huge parts');
  assert.equal(huge.scaleBarLabel, '1 m');
});

test('computeOptimalCameraFrame centers accurately on off-origin vehicle/STEP coordinates', () => {
  // Automotive bracket exported in full-vehicle coordinates: X[2400..2600], Y[-950..-850], Z[500..620] mm
  const offOrigin = computeOptimalCameraFrame(
    {
      min: { x: 240, y: -95, z: 50 },
      max: { x: 260, y: -85, z: 62 },
    },
    'ISO',
    40,
    1.5,
    0.1,
  );
  assert.equal(offOrigin.center.x, 250);
  assert.equal(offOrigin.center.y, -90);
  assert.equal(offOrigin.center.z, 56);
  const actualDist = Math.hypot(
    offOrigin.cameraPosition.x - offOrigin.center.x,
    offOrigin.cameraPosition.y - offOrigin.center.y,
    offOrigin.cameraPosition.z - offOrigin.center.z,
  );
  assert.ok(
    Math.abs(actualDist - offOrigin.distance) < 1e-4,
    'Camera must orbit exact off-origin model center',
  );
  assert.ok(offOrigin.floorY < -95, 'Grid floor must sit strictly beneath lowest Y vertex');
});

test('computeCenteredSectionConstant slices cleanly through off-origin parts across 0..100%', () => {
  const box = { min: { x: 100, y: -50, z: 20 }, max: { x: 200, y: 10, z: 80 } };
  const start = computeCenteredSectionConstant(box, 'X', 0);
  const mid = computeCenteredSectionConstant(box, 'X', 50);
  const end = computeCenteredSectionConstant(box, 'X', 100);
  assert.ok(start > 200, 'At 0% cut plane must sit past max.x');
  assert.ok(mid > 140 && mid < 160, `At 50% cut plane should bisect [100..200], got ${mid}`);
  assert.ok(end < 102, 'At 100% cut plane must sweep near min.x');
});

test('pickNiceScaleBarMm formats micrometers, millimeters, and meters cleanly', () => {
  assert.equal(pickNiceScaleBarMm(1.6).label, '500 µm');
  assert.equal(pickNiceScaleBarMm(195).label, '50 mm');
  assert.equal(pickNiceScaleBarMm(2400).label, '500 mm');
  assert.equal(pickNiceScaleBarMm(8000).label, '2 m');
});
