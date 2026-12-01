import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureOcctReady } from './occtKernel';
import { executeReplicadSandbox } from './replicadSandbox';
import { runComplexAssemblyArchitect } from './hierarchicalCadArchitect';

const USER_FLEXURE_PROMPT = `Design a single-body, watertight parametric monolithic compliant flexure stage in millimeters, symmetric around the Z-axis on the XY-plane:
1. Outer Octagonal Mounting Frame: Create a regular octagonal outer frame (180 mm across flats, 16 mm height, 14 mm radial wall thickness) with 8 M4 counterbored mounting holes on the corner bosses and 6 radial micrometer actuator bosses (Ø16 mm OD, M8×0.5 internal thread pilot bore Ø7.5 mm) centered on the alternating flat faces.
2. Central Hexagonal Optical Platform: At the origin (0,0,0), create a regular hexagonal stage (64 mm across flats, 16 mm height) featuring a central Ø30 mm optical through-aperture and a polar array of 12 M3 threaded mounting holes (Ø2.5 mm pilot bore, 8 mm deep) on a Ø48 mm bolt circle.
3. Six Folded-Leaf Flexure Blades: Connect each of the 6 faces of the central hexagonal platform to the inner wall of the outer frame using 6 symmetric S-folded thin-walled flexure linkages. Each flexure blade must maintain a uniform wall thickness of 0.8 mm across the full 16 mm height, folding back twice with 3.5 mm gap spacing between parallel leaves.
4. Circular Stress-Relief Corner Cutouts: At every 90° and 180° fold junction of the 0.8 mm flexure blades, subtract a circular stress-relief fillet hole (Ø2.4 mm) tangent to the inner corner vertices so zero sharp internal stress-concentration corners exist anywhere in the flexure network.`;

describe('Monolithic Compliant Flexure Stage & Anti-FLOATING_FUSE Kernel Fixes', () => {
  it('rc.polygonGeometry computes exact regular octagon circumradius and corner wall band', async () => {
    await ensureOcctReady();
    const res = executeReplicadSandbox(`
      function build(rc) {
        const g = rc.polygonGeometry(180, 8, { wallThicknessMm: 14, flatAtZeroDeg: true });
        if (Math.abs(g.apothemMm - 90) > 0.01) throw new Error('bad apothem ' + g.apothemMm);
        if (Math.abs(g.circumradiusMm - 97.416) > 0.05) throw new Error('bad circumradius ' + g.circumradiusMm);
        if (Math.abs(g.innerCircumradiusMm - 82.262) > 0.05) throw new Error('bad innerCircumradius ' + g.innerCircumradiusMm);
        if (Math.abs(g.midCornerRadiusMm - 89.839) > 0.05) throw new Error('bad midCornerRadius ' + g.midCornerRadiusMm);
        if (g.vertexAnglesDeg.length !== 8) throw new Error('expected 8 vertices');
        return rc.makeBoxAt(0, g.midCornerRadiusMm, 0, 10, 0, 10);
      }
    `);
    assert.equal(res.warnings.length, 0);
    assert.equal(res.bodies.length, 1);
    assert.ok(Math.abs(res.bodies[0].boundingBoxMm[0] - 89.84) < 0.1);
  });

  it('rc.fuseMonolithic merges disconnected outer ring + central platform via 6 polar bridges with 0 FLOATING_FUSE warnings', async () => {
    await ensureOcctReady();
    const res = executeReplicadSandbox(`
      function build(rc) {
        const outer = rc.makeCylinder(80, 16, [0, 0, 0], [0, 0, 1]);
        const innerCut = rc.makeCylinder(66, 20, [0, 0, -2], [0, 0, 1]);
        const ring = rc.safeCut(outer, innerCut, 'ring_bore');
        const platform = rc.makeCylinder(30, 16, [0, 0, 0], [0, 0, 1]);
        const bridges = [];
        for (let i = 0; i < 6; i++) {
          bridges.push(
            rc.makeFoldedFlexureBlade({
              startRadiusMm: 30,
              endRadiusMm: 66,
              heightMm: 16,
              bladeThicknessMm: 0.8,
              gapMm: 3.5,
              stressReliefDiaMm: 2.4,
              anchorEmbedMm: 3.0,
              angleDeg: i * 60,
            }),
          );
        }
        return rc.fuseMonolithic([ring, platform, ...bridges], 'monolithic_ring_stage');
      }
    `);
    assert.equal(res.bodies.length, 1);
    assert.equal(res.bodies[0].isValid, true);
    assert.equal(res.solid.solids?.length ?? 1, 1);
    assert.equal(res.pairwiseInterferenceMm3, 0);
    assert.equal(
      res.warnings.filter((w) => /FLOATING_FUSE|FLOATING_FRAGMENT|INTERFERENCE/i.test(w)).length,
      0,
      `Unexpected warnings: ${res.warnings.join('; ')}`,
    );
    // Exact full 16 mm height
    assert.ok(Math.abs(res.bodies[0].boundingBoxMm[2] - 16) < 0.05);
  });

  it('rc.makeFoldedFlexureBlade produces full-height watertight S-blade with cylindrical stress-relief arc faces', async () => {
    await ensureOcctReady();
    const res = executeReplicadSandbox(`
      function build(rc) {
        const blade = rc.makeFoldedFlexureBlade({
          startRadiusMm: 32,
          endRadiusMm: 76,
          heightMm: 16,
          bladeThicknessMm: 0.8,
          gapMm: 3.5,
          stressReliefDiaMm: 2.4,
          anchorEmbedMm: 3.0,
          angleDeg: 0,
        });
        const faces = rc.listFaces(blade, 40);
        const cylCount = faces.filter((f) => f.geomType === 'CYLINDER').length;
        if (cylCount < 12) {
          throw new Error('Expected >= 12 cylindrical stress-relief fillet faces on S-blade, got ' + cylCount);
        }
        return blade;
      }
    `);
    assert.equal(res.warnings.length, 0);
    assert.equal(res.bodies.length, 1);
    assert.equal(res.bodies[0].isValid, true);
    assert.ok(Math.abs(res.bodies[0].boundingBoxMm[2] - 16) < 0.05);
  });

  it('runComplexAssemblyArchitect compiles the exact user flexure stage prompt with 1 watertight solid and 0 warnings', async () => {
    const out = await runComplexAssemblyArchitect(USER_FLEXURE_PROMPT);
    assert.equal(out.eligible, true, 'Prompt must match COMPLIANT_FLEXURE_STAGE archetype');
    assert.ok(out.winner, 'Must produce a winning candidate');
    assert.equal(out.candidates.length, 3, 'Must evaluate 3 OCCT tournament variants');

    const audit = out.winner!.built.audit;
    assert.equal(audit.isValid, true, 'Winning B-Rep must pass OpenCASCADE BRepCheck');
    assert.equal(audit.solidCount, 1, 'Must be a single monolithic solid');
    assert.equal(audit.bodies?.length ?? 1, 1, 'Must have exactly 1 body (zero multi-body split)');
    assert.equal(audit.pairwiseInterferenceMm3 ?? 0, 0, 'Must have 0.0 mm³ interference');
    assert.equal(
      audit.warnings?.length ?? 0,
      0,
      `Must have ZERO OpenCASCADE warnings, got: ${(audit.warnings ?? []).join(' | ')}`,
    );
    assert.ok(
      Math.abs(audit.boundingBoxMm[2] - 16) < 0.1,
      `Stage height must be 16 mm, got ${audit.boundingBoxMm[2]}`,
    );
    // Outer octagon (180 AF -> 194.83 corner-to-corner) + 10 mm radial actuator bosses on 90°/270° -> Y ≈ 200 mm
    assert.ok(
      audit.boundingBoxMm[0] >= 180 && audit.boundingBoxMm[0] <= 215,
      `Outer X span should be ~195-202 mm, got ${audit.boundingBoxMm[0]}`,
    );
    assert.ok(
      audit.faceCount >= 180,
      `Complex flexure stage with 8 M4 counterbores, 6 radial bosses+bores, 12 M3 holes & 6 S-blades with Ø2.4 mm fillets should have >=180 faces, got ${audit.faceCount}`,
    );

    // Verify live parametric slider regeneration (changing blade_thickness & stage_height)
    const sliderRes = executeReplicadSandbox(out.winner!.spec.replicadScript!, {
      ...out.winner!.summary.params,
      stage_height: 20,
      blade_thickness: 1.0,
    });
    assert.equal(sliderRes.bodies.length, 1);
    assert.equal(sliderRes.bodies[0].isValid, true);
    assert.equal(sliderRes.warnings.length, 0);
    assert.ok(Math.abs(sliderRes.bodies[0].boundingBoxMm[2] - 20) < 0.1);
  });
});
