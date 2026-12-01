import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';

test('rc v3.0 complex geometry kernel primitives compile cleanly in OpenCASCADE 8.0', async () => {
  await ensureOcctReady();

  const cases: Array<{ name: string; script: string; minFaces: number; minVolCm3: number }> = [
    {
      name: 'makeHelixSpring',
      minFaces: 3,
      minVolCm3: 0.5,
      script: `
        function build(rc) {
          return rc.makeHelixSpring({ radiusMm: 18, wireRadiusMm: 2.5, pitchMm: 12, turns: 3 });
        }
      `,
    },
    {
      name: 'makeCurvedPipe (hollow 3D multi-bend)',
      minFaces: 6,
      minVolCm3: 1.0,
      script: `
        function build(rc) {
          return rc.makeCurvedPipe(
            [[0, 0, 0], [0, 0, 28], [24, 0, 44], [24, 26, 44]],
            { outerDiaMm: 14, innerDiaMm: 9 }
          );
        }
      `,
    },
    {
      name: 'makeTwistedBlade (3D cambered airfoil)',
      minFaces: 5,
      minVolCm3: 0.5,
      script: `
        function build(rc) {
          return rc.makeTwistedBlade({
            rInnerMm: 14, rOuterMm: 48, rootChordMm: 22, tipChordMm: 15,
            rootAngleDeg: 50, tipAngleDeg: 22, thicknessMm: 3.0, camberRatio: 0.08
          });
        }
      `,
    },
    {
      name: 'makeImpellerWheel (6 main + 6 splitter blades)',
      minFaces: 40,
      minVolCm3: 10,
      script: `
        function build(rc) {
          return rc.makeImpellerWheel({
            hubDiaMm: 24, tipDiaMm: 76, axialHeightMm: 30, boreDiaMm: 10,
            mainBladeCount: 6, splitterBlades: true, bladeTwistDeg: 32, bladeThicknessMm: 2.0
          });
        }
      `,
    },
    {
      name: 'makeSpiralVolute (345° scroll + tangential 4-bolt flange)',
      minFaces: 14,
      minVolCm3: 20,
      script: `
        function build(rc) {
          return rc.makeSpiralVolute({
            impellerTipDiaMm: 76, inletEyeDiaMm: 46, startScrollDiaMm: 18, endScrollDiaMm: 34,
            wallThicknessMm: 4.0, diffuserLengthMm: 48, flangeSizeMm: 56
          });
        }
      `,
    },
    {
      name: 'makeHelicalGear (true twistExtrude helical pinion)',
      minFaces: 25,
      minVolCm3: 2,
      script: `
        function build(rc) {
          return rc.makeHelicalGear({
            teeth: 16, moduleMm: 1.8, thicknessMm: 14, helixAngleDeg: 20, boreDiaMm: 8
          });
        }
      `,
    },
    {
      name: 'makeBallBearing + makeFlangeRing + makeCoolingFinArray + makeSocketBolt',
      minFaces: 20,
      minVolCm3: 5,
      script: `
        function build(rc) {
          const brg = rc.makeBallBearing({ boreDiaMm: 15, outerDiaMm: 35, widthMm: 11, origin: [0, 0, 0] });
          const fl = rc.makeFlangeRing({
            outerDiaMm: 84, boreDiaMm: 36, thicknessMm: 10,
            boltCount: 6, boltCircleDiaMm: 68, boltDiaMm: 6.6,
            pilotDiaMm: 48, pilotHeightMm: 4, oringMeanDiaMm: 54, oringWidthMm: 3, oringDepthMm: 2,
            origin: [95, 0, 0]
          });
          const fins = rc.makeCoolingFinArray({
            lengthMm: 50, widthMm: 36, baseThicknessMm: 5, finHeightMm: 12, finCount: 6, finThicknessMm: 2,
            origin: [185, 0, 0]
          });
          const bolt = rc.makeSocketBolt({ threadDiaMm: 6, lengthMm: 22, origin: [245, 0, 22] });
          return [
            { name: 'Bearing', shape: brg },
            { name: 'Flange', shape: fl },
            { name: 'Heatsink', shape: fins },
            { name: 'Socket Bolt', shape: bolt },
          ];
        }
      `,
    },
  ];

  for (const tc of cases) {
    const t0 = Date.now();
    const res = executeReplicadSandbox(tc.script, {});
    const dt = Date.now() - t0;
    const totalFaces = res.bodies.reduce((acc, b) => acc + b.faceCount, 0);
    const totalVol = res.bodies.reduce((acc, b) => acc + b.volumeCm3, 0);
    const allValid = res.bodies.every((b) => b.isValid);
    console.log(
      `[v3.0 Kernel] ${tc.name}: ${dt}ms | bodies=${res.bodies.length} | faces=${totalFaces} | vol=${totalVol.toFixed(2)} cm³ | valid=${allValid} | clash=${res.pairwiseInterferenceMm3} mm³`,
    );
    assert.equal(allValid, true, `${tc.name} produced invalid B-Rep`);
    assert.ok(totalFaces >= tc.minFaces, `${tc.name} faces ${totalFaces} < ${tc.minFaces}`);
    assert.ok(totalVol >= tc.minVolCm3, `${tc.name} volume ${totalVol} < ${tc.minVolCm3}`);
    assert.equal(res.pairwiseInterferenceMm3, 0, `${tc.name} had unexpected interference`);
    assert.ok(dt < 12000, `${tc.name} took too long (${dt}ms)`);
  }
});

test('rc.mateToPort aligns a tilted child body flush onto a 45° angled port with 0.0 mm³ clash', async () => {
  await ensureOcctReady();

  const res = executeReplicadSandbox(
    `
    function build(rc) {
      // Base cylinder along Z
      const base = rc.makeCylinder(15, 30, [0, 0, 0], [0, 0, 1]);
      // Child flange sitting at origin with bottom port at [0,0,0] facing -Z
      const rawChild = rc.makeCylinder(10, 12, [0, 0, 0], [0, 0, 1]);
      const invSqrt2 = Math.SQRT1_2;
      // Mate child bottom port onto a 45° tilted target port at [25, 0, 30] facing [+X, 0, +Z] with 0.5mm gasket gap
      const matedChild = rc.mateToPort(
        rawChild,
        { origin: [0, 0, 0], normal: [0, 0, -1] },
        { origin: [25, 0, 30], normal: [invSqrt2, 0, invSqrt2] },
        { mode: 'OPPOSE', clearanceMm: 0.5 }
      );
      return [
        { name: 'Base', shape: base },
        { name: 'Mated Child', shape: matedChild },
      ];
    }
    `,
    {},
  );

  assert.equal(res.bodies.length, 2);
  assert.equal(res.bodies[0].isValid, true);
  assert.equal(res.bodies[1].isValid, true);
  assert.equal(res.pairwiseInterferenceMm3, 0);
  // Mated child should extend past X > 25 and Z > 30 due to 45° tilt
  const b = res.bodyShapes![1].shape.boundingBox.bounds;
  assert.ok(b[1][0] > 32, `Expected mated child xMax > 32, got ${b[1][0]}`);
  assert.ok(b[1][2] > 37, `Expected mated child zMax > 37, got ${b[1][2]}`);
});
