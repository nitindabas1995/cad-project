import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCHMARK_SPECS, cloneSpec } from './benchmarks';
import { normalizeCadProgramIR, synthesizeCadProgramFromExtractedBlueprint } from './cadJsonSanitizer';
import { evaluateConstraints, updateFeatureNominal } from './constraintSolver';
import { generateCadQueryScript } from './exporters';
import { renderOcctFourViewPng } from './occtFourViewPng';
import { buildOcctBrepModel } from './occtKernel';
import { buildPartNativeDatums, buildPartNativeFeatures } from './partNativeFeatures';
import type { CadProgramIR, ExtractedBlueprintSpec } from './types';

function makeCustomSpec(program: CadProgramIR, partNumber = 'TEST-V25'): ExtractedBlueprintSpec {
  const base = cloneSpec(BENCHMARK_SPECS.find((b) => b.partFamily === 'custom_program') ?? BENCHMARK_SPECS[0]);
  base.partFamily = 'custom_program';
  base.partNumber = partNumber;
  base.partName = program.summary;
  base.cadProgram = program;
  return base;
}

test('CadProgramIR v2.5 multi-plane extrude (YZ & XZ) compiles exact 50x20x50 mm L-bracket with orthogonal rect_hole_pattern', async () => {
  // Exact LB-1001-A L-bracket: X=[-25..25] (50), Y=[0..20] (20), Z=[0..50] (50), base t=10, back wall t=5
  const rawProgram = {
    version: '2.5',
    summary: 'LB-1001-A Precision L-Bracket (50x20x50 mm)',
    base: {
      kind: 'extrude',
      plane: 'YZ',
      polygon: [
        [0, 0],
        [20, 0],
        [20, 50],
        [15, 50],
        [15, 10],
        [0, 10],
      ],
      offsetMm: -25,
      thicknessMm: 50,
    },
    operations: [
      {
        op: 'rect_hole_pattern',
        label: 'Base 2x Ø10 THRU',
        axis: 'Z',
        centerUVMm: [0, 7.5],
        countU: 2,
        countV: 1,
        pitchUMm: 25,
        pitchVMm: 0,
        holeDiameterMm: 10,
        axisStartMm: -2,
        depthMm: 14,
      },
      {
        op: 'rect_hole_pattern',
        label: 'Vertical Wall 4x Ø10 THRU',
        axis: 'Y',
        centerUVMm: [0, 30],
        countU: 2,
        countV: 2,
        pitchUMm: 25,
        pitchVMm: 16,
        holeDiameterMm: 10,
        axisStartMm: 13,
        depthMm: 9,
      },
    ],
  };

  const normalized = normalizeCadProgramIR(rawProgram);
  assert.equal(normalized.version, '2.5');
  assert.equal(normalized.base.kind, 'extrude');
  if (normalized.base.kind === 'extrude') {
    assert.equal(normalized.base.plane, 'YZ');
  }

  const built = await buildOcctBrepModel(makeCustomSpec(normalized, 'LB-1001-A'), 'NOMINAL', false);
  assert.equal(built.audit.isValid, true);
  assert.equal(built.audit.solidCount, 1);
  assert.deepEqual(built.audit.boundingBoxMm, [50, 20, 50]);
  const integrityWarnings = (built.audit.warnings ?? []).filter(
    (w) => w.startsWith('NOOP_CUT:') || w.startsWith('DISCONNECTED_SOLID:'),
  );
  assert.equal(
    integrityWarnings.length,
    0,
    `Expected zero integrity warnings, got: ${integrityWarnings.join('; ')}`,
  );

  // Analytical exact volume check:
  // L-profile area = 20*10 + 5*40 = 400 mm^2 -> solid base = 400 * 50 = 20,000 mm^3 = 20.0 cm^3
  // 2 base Ø10 holes (t=10): 2 * pi * 25 * 10 = 1570.8 mm^3
  // 4 wall Ø10 holes (t=5): 4 * pi * 25 * 5 = 1570.8 mm^3
  // Expected net volume = (20000 - 3141.6) / 1000 = 16.86 cm^3
  assert.ok(
    Math.abs(built.audit.volumeCm3 - 16.86) < 0.15,
    `Expected volume ~16.86 cm³, got ${built.audit.volumeCm3} cm³`,
  );

  // Verify pure-TS 6-panel + Section A-A PNG verification renderer produces a valid PNG
  const png = renderOcctFourViewPng(built.solidMesh, built.audit, 'LB-1001-A');
  assert.equal(png.width, 1020);
  assert.equal(png.height, 640);
  assert.deepEqual(Array.from(png.pngBuffer.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(png.pngBuffer.length > 5000, `Expected non-trivial 6-panel PNG, got ${png.pngBuffer.length} bytes`);
});

test('OCCT strict integrity gate catches NOOP_CUT when holes drill into thin air', async () => {
  const brokenProgram = normalizeCadProgramIR({
    version: '2.5',
    summary: 'Broken plate with holes outside Z bounds',
    base: {
      kind: 'extrude',
      plane: 'XY',
      polygon: [
        [-25, 0],
        [25, 0],
        [25, 20],
        [-25, 20],
      ],
      offsetMm: 0,
      thicknessMm: 10,
    },
    operations: [
      {
        op: 'cylinder_cut',
        label: 'air_hole',
        radiusMm: 5,
        lengthMm: 20,
        originMm: [0, 10, 40], // Z=40 is 30 mm outside the Z=[0..10] plate!
        axis: 'X',
      },
    ],
  });

  const built = await buildOcctBrepModel(makeCustomSpec(brokenProgram), 'NOMINAL', false);
  const noopWarnings = (built.audit.warnings ?? []).filter((w) => w.startsWith('NOOP_CUT:'));
  assert.ok(
    noopWarnings.length >= 1,
    `Expected NOOP_CUT warning for air-drilled hole, got warnings: ${JSON.stringify(built.audit.warnings)}`,
  );
});

test('OCCT auto-heals coplanar touching box_add into single solid and flags truly floating box_add as DISCONNECTED_SOLID', async () => {
  // 1. Flush touching vertical flange at Z=10 on top of Z=[0..10] base
  const touchingProgram = normalizeCadProgramIR({
    version: '2.5',
    summary: 'Touching box_add L-bracket',
    base: {
      kind: 'extrude',
      plane: 'XY',
      polygon: [
        [-25, 0],
        [25, 0],
        [25, 20],
        [-25, 20],
      ],
      offsetMm: 0,
      thicknessMm: 10,
    },
    operations: [
      {
        op: 'box_add',
        label: 'Vertical Flange',
        widthMm: 50,
        depthMm: 6,
        heightMm: 40,
        centerMm: [0, 17, 30], // Bottom is at Z=10.000 (exact coplanar flush touch!)
      },
    ],
  });
  const touchingBuilt = await buildOcctBrepModel(makeCustomSpec(touchingProgram), 'NOMINAL', false);
  assert.equal(touchingBuilt.audit.isValid, true);
  assert.equal(touchingBuilt.audit.solidCount, 1);
  assert.deepEqual(touchingBuilt.audit.boundingBoxMm, [50, 20, 50]);

  // 2. Truly floating box 15 mm away in mid-air
  const floatingProgram = normalizeCadProgramIR({
    version: '2.5',
    summary: 'Floating box test',
    base: {
      kind: 'extrude',
      plane: 'XY',
      polygon: [
        [-10, -10],
        [10, -10],
        [10, 10],
        [-10, 10],
      ],
      offsetMm: 0,
      thicknessMm: 10,
    },
    operations: [
      {
        op: 'box_add',
        label: 'Floating Island',
        widthMm: 10,
        depthMm: 10,
        heightMm: 10,
        centerMm: [0, 0, 35],
      },
    ],
  });
  const floatingBuilt = await buildOcctBrepModel(makeCustomSpec(floatingProgram), 'NOMINAL', false);
  assert.ok(
    floatingBuilt.audit.solidCount > 1 ||
      (floatingBuilt.audit.warnings ?? []).some((w) => w.startsWith('DISCONNECTED_SOLID:')),
    'Expected disconnected solid detection for floating box_add',
  );
});

test('extrude_add and extrude_cut on XZ plane map exact +Y extrusion range', async () => {
  const prog = normalizeCadProgramIR({
    version: '2.5',
    summary: 'XZ extruded block with XZ slot cut',
    base: {
      kind: 'extrude',
      plane: 'XZ',
      polygon: [
        [-20, 0],
        [20, 0],
        [20, 30],
        [-20, 30],
      ],
      offsetMm: 0,
      thicknessMm: 15,
    },
    operations: [
      {
        op: 'extrude_cut',
        label: 'Through Window',
        plane: 'XZ',
        polygon: [
          [-8, 8],
          [8, 8],
          [8, 22],
          [-8, 22],
        ],
        offsetMm: -2,
        thicknessMm: 19,
      },
    ],
  });

  const built = await buildOcctBrepModel(makeCustomSpec(prog), 'NOMINAL', false);
  assert.equal(built.audit.isValid, true);
  assert.equal(built.audit.solidCount, 1);
  assert.deepEqual(built.audit.boundingBoxMm, [40, 15, 30]);
  // Volume: (40*30 - 16*14) * 15 = (1200 - 224) * 15 = 14,640 mm^3 = 14.64 cm^3
  assert.ok(Math.abs(built.audit.volumeCm3 - 14.64) < 0.1, `Expected 14.64 cm³, got ${built.audit.volumeCm3}`);
});

test('Part-native feature builder eliminates legacy swirler keys and integrates with constraint solver & CadQuery export', () => {
  const features = buildPartNativeFeatures(
    [
      {
        key: 'overall_width',
        label: 'Bracket Width',
        nominal: 50,
        unit: 'mm',
        sourceView: 'FRONT',
      },
      {
        key: 'overall_height',
        label: 'Bracket Height',
        nominal: 50,
        unit: 'mm',
        sourceView: 'FRONT',
      },
      {
        key: 'overall_depth',
        label: 'Base Flange Depth',
        nominal: 20,
        unit: 'mm',
        sourceView: 'SECTION_A_A',
      },
      {
        key: 'hole_diameter',
        label: '4x Mounting Hole Dia (Ø10 THRU)',
        nominal: 10,
        unit: 'mm',
        sourceView: 'TOP',
        materialSense: 'INTERNAL',
        gdtSymbol: 'position',
        gdtZone: 0.1,
        gdtDatums: ['A', 'B', 'C'],
      },
    ],
    [50, 20, 50],
    'PRISMATIC_BRACKET',
  );

  // Zero swirler/nozzle key leakage!
  assert.equal(features.some((f) => f.key === 'shroud_od' || f.key === 'vane_count' || f.key === 'hub_bore'), false);
  assert.ok(features.some((f) => f.key === 'hole_diameter' && f.gdt?.symbol === 'position'));

  const datums = buildPartNativeDatums(
    [
      { id: 'A', type: 'plane', feature: 'Bottom Base Face', description: 'Flatness 0.05' },
      { id: 'B', type: 'plane', feature: 'Rear Vertical Face', description: 'Perpendicularity 0.08 to A' },
      { id: 'C', type: 'plane', feature: 'Center Symmetry Plane', description: 'Midplane' },
    ],
    'LB-1001-A.jpg',
    'PRISMATIC_BRACKET',
  );
  assert.equal(datums.length, 3);

  const fallbackBracket = synthesizeCadProgramFromExtractedBlueprint(
    { partName: 'Precision L-Bracket', flangeOdMm: 50, axialLengthMm: 50, depthYMm: 20 },
    'LB-1001-A.jpg',
  );
  const spec = makeCustomSpec(fallbackBracket, 'LB-1001-A');
  spec.features = features;
  spec.datums = datums;

  const report = evaluateConstraints(spec);
  assert.equal(report.canUnlockCad, true);

  const resized = updateFeatureNominal(spec, 'overall_width', 60);
  assert.equal(resized.cadProgram?.base.kind, 'extrude');
  if (resized.cadProgram?.base.kind === 'extrude') {
    assert.equal(resized.cadProgram.base.thicknessMm, 60);
  }

  const py = generateCadQueryScript(spec, 'NOMINAL');
  assert.ok(py.includes('Workplane("YZ")'), 'CadQuery script must preserve YZ extrusion plane');
  assert.ok(py.includes('makeCylinder'), 'CadQuery script must export rect_hole_pattern cylinders');
});

test('CadProgramIR v3.0 compiles full hybrid Bearing Housing (stepped revolve + mirrored feet/gussets + arc top lug + polar_boss_array corner ears + side boss)', async () => {
  // Representative of the DIN 6 T1 industrial Bearing Housing:
  // ~190 wide (X) x 214.5 tall (Y) x 162 deep (Z), Ø185 outer barrel, stepped bore Ø98 H7 / Ø106 / Ø150
  const rawHousing = {
    version: '3.0',
    summary: 'Cast Industrial Bearing Housing (190 x 214.5 x 162 mm)',
    base: {
      kind: 'revolve',
      axis: 'Z',
      start: [49, 0],
      segments: [
        { type: 'line', to: [92.5, 0] },
        { type: 'line', to: [92.5, 111] },
        { type: 'line', to: [75, 111] },
        { type: 'line', to: [75, 100] },
        { type: 'line', to: [53, 100] },
        { type: 'line', to: [53, 20] },
        { type: 'line', to: [49, 20] },
        { type: 'line', to: [49, 0] },
      ],
    },
    operations: [
      {
        op: 'box_add',
        label: 'Mounting Feet Base Pads (X-Symmetric)',
        widthMm: 46,
        depthMm: 18,
        heightMm: 162,
        centerMm: [72, -91, 55.5],
        mirror: 'X',
      },
      {
        op: 'extrude_add',
        label: 'Triangular Gusset Webs (X-Symmetric)',
        plane: 'XY',
        polygon: [
          [48, -82],
          [93, -82],
          [85, -35],
          [48, -55],
        ],
        offsetMm: 12,
        thicknessMm: 86,
        mirror: 'X',
      },
      {
        op: 'extrude_add',
        label: 'Top Lifting Lug with Rounded Crown',
        plane: 'YZ',
        start: [84, 56],
        segments: [
          { kind: 'line', to: [84, 108] },
          { kind: 'line', to: [106, 108] },
          { kind: 'arc', via: [122, 82], to: [106, 56] },
          { kind: 'line', to: [84, 56] },
        ],
        offsetMm: -10,
        thicknessMm: 20,
      },
      {
        op: 'cylinder_cut',
        label: 'Top Lifting Lug Pin Hole',
        axis: 'X',
        radiusMm: 8,
        lengthMm: 34,
        originMm: [-17, 106, 82],
      },
      {
        op: 'polar_boss_array',
        label: '4x Corner Flange Ears with M12 Holes',
        axis: 'Z',
        count: 4,
        bcdDiameterMm: 194,
        bossDiameterMm: 24,
        holeDiameterMm: 12,
        axisStartMm: 0,
        lengthMm: 28,
        startAngleDeg: 45,
        webInnerRadiusMm: 82,
        webWidthMm: 18,
      },
      {
        op: 'cylinder_add',
        label: 'Side Radial Lubrication Boss',
        axis: 'X',
        radiusMm: 16,
        lengthMm: 28,
        originMm: [80, -14, 62],
      },
      {
        op: 'cylinder_cut',
        label: 'Side Lubrication Bore',
        axis: 'X',
        radiusMm: 7,
        lengthMm: 42,
        originMm: [72, -14, 62],
      },
      {
        op: 'cylinder_cut',
        label: 'Foot Mounting Holes (Front, X-Symmetric)',
        axis: 'Y',
        radiusMm: 7,
        lengthMm: 30,
        originMm: [76, -104, 122],
        mirror: 'X',
      },
      {
        op: 'cylinder_cut',
        label: 'Foot Mounting Holes (Rear, X-Symmetric)',
        axis: 'Y',
        radiusMm: 7,
        lengthMm: 30,
        originMm: [76, -104, -12],
        mirror: 'X',
      },
      {
        op: 'revolve_cut',
        label: 'Internal Oil Groove Recess',
        axis: 'Z',
        start: [52.5, 45],
        segments: [
          { type: 'line', to: [57, 45] },
          { type: 'line', to: [57, 55] },
          { type: 'line', to: [52.5, 55] },
          { type: 'line', to: [52.5, 45] },
        ],
      },
    ],
  };

  const normalized = normalizeCadProgramIR(rawHousing);
  assert.equal(normalized.version, '3.0');
  assert.equal(normalized.operations.length, 10);

  const built = await buildOcctBrepModel(makeCustomSpec(normalized, 'BH-190-A'), 'NOMINAL', false);
  assert.equal(built.audit.isValid, true);
  assert.equal(built.audit.solidCount, 1, `Expected 1 unified solid, got ${built.audit.solidCount}`);
  assert.ok(built.audit.operationStats, 'Expected operationStats on audit');
  assert.equal(built.audit.operationStats.total, 10);
  assert.ok(
    built.audit.operationStats.applied >= 9,
    `Expected >=9 applied ops, got ${JSON.stringify(built.audit.operationStats)}`,
  );
  assert.equal(
    built.audit.operationStats.noopCuts,
    0,
    `Expected 0 noopCuts, got ${JSON.stringify(built.audit.warnings)}`,
  );
  assert.equal(
    built.audit.operationStats.disconnectedAdds,
    0,
    `Expected 0 disconnectedAdds, got ${JSON.stringify(built.audit.warnings)}`,
  );

  // Check overall envelope matches ~190+ width, ~222 height (feet to top lug), 162 depth
  const [bx, by, bz] = built.audit.boundingBoxMm;
  assert.ok(bx >= 188 && bx <= 225, `Expected X width ~190-220 mm, got ${bx}`);
  assert.ok(by >= 205 && by <= 235, `Expected Y height ~214-226 mm, got ${by}`);
  assert.ok(Math.abs(bz - 162) < 1.5, `Expected Z depth ~162 mm, got ${bz}`);

  // Verify 6-panel Section A-A PNG renders cleanly
  const png = renderOcctFourViewPng(built.solidMesh, built.audit, 'BH-190-A');
  assert.equal(png.width, 1020);
  assert.equal(png.height, 640);
  assert.ok(png.pngBuffer.length > 8000, `Expected rich 6-panel PNG, got ${png.pngBuffer.length} bytes`);

  // Verify CadQuery export includes v3.0 ops
  const py = generateCadQueryScript(makeCustomSpec(normalized, 'BH-190-A'), 'NOMINAL');
  assert.ok(py.includes('lugs on Ø194.0 BCD'), 'CadQuery export should include polar_boss_array lugs');
  assert.ok(py.includes('revolve_cut'), 'CadQuery export should include revolve_cut');
});

