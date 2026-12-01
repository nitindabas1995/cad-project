import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeInkDensityGrid,
  detectDrawingViewRegions,
} from './drawingViewCropper';

function makeSyntheticDrawingRgba(
  w: number,
  h: number,
  rects: Array<[number, number, number, number]>,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  rgba.fill(255); // White engineering sheet background
  // Draw crisp dark outer border line (should be ignored by view island detector)
  for (let x = 2; x < w - 2; x++) {
    for (const y of [2, h - 3]) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 20;
      rgba[idx + 1] = 20;
      rgba[idx + 2] = 20;
    }
  }
  for (const [rx, ry, rw, rh] of rects) {
    for (let y = ry; y < ry + rh && y < h; y++) {
      for (let x = rx; x < rx + rw && x < w; x++) {
        // Draw hollow view geometry + crosshairs (realistic dark linework)
        const onEdge =
          x - rx < 3 ||
          rx + rw - 1 - x < 3 ||
          y - ry < 3 ||
          ry + rh - 1 - y < 3 ||
          Math.abs(x - (rx + rw / 2)) < 2 ||
          Math.abs(y - (ry + rh / 2)) < 2;
        if (onEdge) {
          const idx = (y * w + x) * 4;
          rgba[idx] = 18;
          rgba[idx + 1] = 22;
          rgba[idx + 2] = 28;
        }
      }
    }
  }
  return rgba;
}

test('detectDrawingViewRegions isolates 3 distinct orthographic views on a multi-view blueprint', () => {
  const w = 640;
  const h = 480;
  // Front (top-left), Section A-A (top-right), Top Plan (bottom-left); bottom-right empty
  const rgba = makeSyntheticDrawingRgba(w, h, [
    [60, 50, 200, 150],
    [370, 50, 200, 150],
    [60, 270, 200, 150],
  ]);
  const grid = computeInkDensityGrid(rgba, w, h, 64, 48);
  const regions = detectDrawingViewRegions(grid, 4);

  assert.equal(regions.length, 3, `Expected 3 isolated view islands, got ${regions.length}`);
  assert.ok(regions[0].bboxNorm[0] < 0.2 && regions[0].bboxNorm[1] < 0.2, 'First crop should be Top-Left view');
  assert.ok(regions[1].bboxNorm[0] > 0.45 && regions[1].bboxNorm[1] < 0.2, 'Second crop should be Top-Right view');
  assert.ok(regions[2].bboxNorm[0] < 0.2 && regions[2].bboxNorm[1] > 0.45, 'Third crop should be Bottom-Left view');
  assert.ok(regions.every((r) => r.inkCoveragePct > 1.0));
});

test('detectDrawingViewRegions falls back cleanly to ink-bearing overlapping quadrants when views touch', () => {
  const w = 640;
  const h = 480;
  // Single massive dense connected block spanning 85% of sheet
  const rgba = makeSyntheticDrawingRgba(w, h, [[40, 40, 560, 400]]);
  const grid = computeInkDensityGrid(rgba, w, h, 64, 48);
  const regions = detectDrawingViewRegions(grid, 4);

  assert.equal(regions.length, 4, `Expected 4 overlapping quadrant crops for bridged sheet, got ${regions.length}`);
  assert.ok(regions[0].id.startsWith('quad-'));
});
