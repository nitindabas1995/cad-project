import assert from 'node:assert/strict';
import test from 'node:test';
import {
  autoAlignHlrToInk,
  buildInkDistanceField,
  type HlrEdge2D,
} from './hlrAutoAlign';

function drawRectBlueprintRgba(
  w: number,
  h: number,
  cx: number,
  cy: number,
  rectW: number,
  rectH: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  rgba.fill(255);
  const x0 = Math.round(cx - rectW / 2);
  const x1 = Math.round(cx + rectW / 2);
  const y0 = Math.round(cy - rectH / 2);
  const y1 = Math.round(cy + rectH / 2);
  const paint = (x: number, y: number) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const px = x + dx;
        const py = y + dy;
        if (px >= 0 && px < w && py >= 0 && py < h) {
          const idx = (py * w + px) * 4;
          rgba[idx] = 15;
          rgba[idx + 1] = 20;
          rgba[idx + 2] = 25;
        }
      }
    }
  };
  for (let x = x0; x <= x1; x++) {
    paint(x, y0);
    paint(x, y1);
  }
  for (let y = y0; y <= y1; y++) {
    paint(x0, y);
    paint(x1, y);
  }
  return rgba;
}

test('autoAlignHlrToInk recovers known scale + translation shift against blueprint ink with >90% hit rate', () => {
  const W = 720;
  const H = 540;
  const baseCx = W * 0.5;
  const baseCy = H * 0.5;
  const baseScale = 2.0;

  // Ground truth: part rectangle (100 × 60 mm) drawn at scale=0.80, offset=(+72px, -48px)
  const trueScale = 0.8;
  const trueOx = 72;
  const trueOy = -48;
  const rgba = drawRectBlueprintRgba(
    W,
    H,
    baseCx + trueOx,
    baseCy + trueOy,
    100 * baseScale * trueScale,
    60 * baseScale * trueScale,
  );

  // Build dense HLR edge segments for the 100 × 60 mm rectangle centered at (0,0)
  const edges: HlrEdge2D[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = -50 + i * 5;
    const t1 = t0 + 5;
    edges.push({ u1: t0, v1: -30, u2: t1, v2: -30 });
    edges.push({ u1: t0, v1: 30, u2: t1, v2: 30 });
  }
  for (let i = 0; i < 12; i++) {
    const t0 = -30 + i * 5;
    const t1 = t0 + 5;
    edges.push({ u1: -50, v1: t0, u2: -50, v2: t1 });
    edges.push({ u1: 50, v1: t0, u2: 50, v2: t1 });
  }

  const field = buildInkDistanceField(rgba, W, H, 180, 135);
  const aligned = autoAlignHlrToInk(field, edges, 0, 0, baseScale, baseCx, baseCy, {
    minScale: 0.5,
    maxScale: 1.4,
    offsetXRange: [-140, 140],
    offsetYRange: [-120, 120],
  });

  assert.ok(
    Math.abs(aligned.scale - trueScale) <= 0.08,
    `Expected recovered scale ~${trueScale}, got ${aligned.scale}`,
  );
  assert.ok(
    Math.abs(aligned.offsetX - trueOx) <= 8,
    `Expected recovered offsetX ~${trueOx}, got ${aligned.offsetX}`,
  );
  assert.ok(
    Math.abs(aligned.offsetY - trueOy) <= 8,
    `Expected recovered offsetY ~${trueOy}, got ${aligned.offsetY}`,
  );
  assert.ok(
    aligned.inkHitPct >= 90,
    `Expected >=90% ink alignment hit rate, got ${aligned.inkHitPct}%`,
  );
});
