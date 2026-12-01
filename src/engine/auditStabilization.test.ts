import test from 'node:test';
import assert from 'node:assert/strict';
import { BENCHMARK_SPECS, cloneSpec } from './benchmarks';
import {
  buildOcctAssemblyModel,
  buildOcctBrepModel,
  decompileStepToBlueprintSpec,
} from './occtKernel';
import { generateIges53 } from './igesExporter';
import {
  generateProductionDrawingDxf,
  generateProductionDrawingSvg,
} from './drawingExporter';
import { generateCadQueryScript, generateOcctWavefrontObj } from './exporters';
import { computeMetrologyAudit } from './metrology';
import { computeRasterPixelDiff } from './pixelDiff';
import { computeStructuralThermalFea, computeDfmAudit } from './structuralDfm';
import { computeAeroThermalReport, isInternalFlowPart } from './aerothermal';
import { updateFeatureNominal } from './constraintSolver';
import {
  computeManufacturingCostReport,
  generateCncRoughingGcode,
} from './manufacturingEngine';
import { parseDxfToBlueprintSpec } from './dxfParser';
import { buildTpmsLatticeMesh } from './tpmsLattice';
import { isGatewayStartingHtml, safeReadJsonResponse, type SafeJsonError } from './safeFetch';
import type { ExtractedBlueprintSpec, MeshConfig } from './types';

const DEFAULT_MESH_CONFIG: MeshConfig = {
  density: 'MEDIUM',
  boundaryLayers: 6,
  growthRate: 1.2,
  targetYPlus: 30,
  solverFormat: 'ANSYS',
};

function makeCustomBoxSpec(w: number, d: number, h: number): ExtractedBlueprintSpec {
  const base = cloneSpec(BENCHMARK_SPECS[0]);
  base.id = 'test-asym-box';
  base.partNumber = 'TEST-BOX-001';
  base.partName = 'Asymmetric Test Bracket';
  base.partFamily = 'custom_program';
  base.material = '6061-T6 Aluminum';
  base.alloyDensityKgM3 = 2700;
  base.cadProgram = {
    version: '2.0',
    summary: `Asymmetric box ${w}x${d}x${h} mm`,
    base: {
      kind: 'extrude',
      polygon: [
        [-w / 2, -d / 2],
        [w / 2, -d / 2],
        [w / 2, d / 2],
        [-w / 2, d / 2],
      ],
      thicknessMm: h,
      zStartMm: -h / 2,
    },
    operations: [
      {
        op: 'cylinder_cut',
        label: 'Cross Bore X',
        radiusMm: 4,
        lengthMm: w + 4,
        originMm: [0, 0, 0],
        axis: 'X',
      },
      {
        op: 'polar_blade_array',
        label: 'Twisted Cooling Vanes',
        mode: 'add',
        count: 6,
        innerRadiusMm: 6,
        outerRadiusMm: 12,
        zStartMm: -h / 2,
        zEndMm: h / 2,
        thicknessMm: 1.5,
        twistDeg: 25,
      },
    ],
    namedSelections: [{ name: 'DATUM_A_BASE', role: 'DATUM' }],
  };
  return base;
}

test('1. OCCT boundingBoxMm reports exact [X, Y, Z] order and includeStep=false skips STEP', async () => {
  const box = makeCustomBoxSpec(80, 40, 20);
  // Remove blades so bbox is cleanly 80 x 40 x 20
  box.cadProgram!.operations = [];
  const built = await buildOcctBrepModel(box, 'NOMINAL', false);

  assert.equal(built.audit.isValid, true);
  assert.equal(built.solidStep, null);
  assert.equal(built.fluidStep, null);
  assert.equal(built.audit.solidStepBytes, 0);

  const [bx, by, bz] = built.audit.boundingBoxMm;
  assert.ok(Math.abs(bx - 80) < 0.5, `Expected X~80, got ${bx}`);
  assert.ok(Math.abs(by - 40) < 0.5, `Expected Y~40, got ${by}`);
  assert.ok(Math.abs(bz - 20) < 0.5, `Expected Z~20, got ${bz}`);
});

test('2. Lossless IGES 5.3 exporter emits 100% of mesh facets without triangle striding', () => {
  const lathe = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2')!);
  // Build a simple 2-triangle square quad + 1 separate triangle (3 tris total)
  const sampleMesh = {
    vertices: [
      0, 0, 0,
      10, 0, 0,
      10, 10, 0,
      0, 10, 0,
      0, 0, 10,
    ],
    normals: [
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 1, 0,
    ],
    triangles: [
      0, 1, 2,
      0, 2, 3,
      0, 1, 4,
    ],
    edgeLines: [
      0, 0, 0, 10, 0, 0,
      10, 0, 0, 0, 0, 0, // duplicate reversed edge should deduplicate
      0, 0, 0, 0, 0, 10,
    ],
  };

  const iges = generateIges53(sampleMesh, lathe.partNumber, lathe.material);
  assert.ok(iges.includes('128,'), 'IGES should contain Type 128 NURBS patches');
  assert.ok(iges.includes('110,'), 'IGES should contain Type 110 edges');
  // 2 coplanar triangles merge into 1 quad NURBS patch + 1 standalone triangle NURBS patch = 2 Type 128 entities
  const type128DeRows = iges
    .split('\n')
    .filter((l) => l.length >= 73 && l[72] === 'D' && l.slice(0, 8).trim() === '128');
  assert.equal(type128DeRows.length, 4, '2 Type-128 surfaces = 4 Directory Entry lines');
  // 2 unique edges = 4 Directory Entry lines for Type 110
  const type110DeRows = iges
    .split('\n')
    .filter((l) => l.length >= 73 && l[72] === 'D' && l.slice(0, 8).trim() === '110');
  assert.equal(type110DeRows.length, 4, '2 deduplicated Type-110 edges = 4 Directory Entry lines');
});

test('3. HLR SVG & DXF production drawings emit both visible and hidden lines cleanly', async () => {
  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const built = await buildOcctBrepModel(swirler, 'NOMINAL', false);

  const svg = generateProductionDrawingSvg(swirler, built.solidMesh, built.audit, 'NOMINAL');
  const dxf = generateProductionDrawingDxf(swirler, built.solidMesh, built.audit, 'NOMINAL');

  assert.ok(svg.includes('<svg'), 'Valid SVG root');
  assert.ok(svg.includes('stroke-dasharray'), 'SVG should include dashed hidden lines');
  assert.ok(dxf.includes('VISIBLE'), 'DXF should emit VISIBLE layer');
  assert.ok(dxf.includes('HIDDEN'), 'DXF should emit HIDDEN layer');
});

test('4. Real OCCT OBJ exporter preserves all vertices and triangle faces', async () => {
  const box = makeCustomBoxSpec(50, 30, 15);
  box.cadProgram!.operations = [];
  const built = await buildOcctBrepModel(box, 'NOMINAL', false);

  const obj = generateOcctWavefrontObj(built.solidMesh, box.partNumber);
  const vCount = obj.split('\n').filter((l) => l.startsWith('v ')).length;
  const fCount = obj.split('\n').filter((l) => l.startsWith('f ')).length;

  assert.equal(vCount, built.solidMesh.vertices.length / 3);
  assert.equal(fCount, built.solidMesh.triangles.length / 3);
});

test('5. CadQuery script emits world-space makeCylinder for X/Y cuts and lofted twisted blades', () => {
  const custom = makeCustomBoxSpec(60, 40, 20);
  const py = generateCadQueryScript(custom, 'NOMINAL');
  assert.ok(py.includes('cq.Solid.makeCylinder'), 'X-axis cylinder_cut should use cq.Solid.makeCylinder');
  assert.ok(py.includes('.loft(ruled=True)'), 'Twisted polar_blade_array should emit lofted blade');
});

test('6. Part-aware Multi-Body Assembly preserves vanes on Swirler and uses BEARING_HOUSING on Lathe Spool', async () => {
  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  const swirlerAsm = await buildOcctAssemblyModel(swirler, 'NOMINAL', 0.5);
  assert.equal(swirlerAsm.audit.matingMode, 'BOLTED_FLANGE');
  assert.equal(swirlerAsm.audit.clashStatus, 'CLASH_FREE');
  assert.ok(swirlerAsm.components[0].mesh.triangles.length > 500, 'Primary swirler keeps full vaned mesh');

  const lathe = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2')!);
  const latheAsm = await buildOcctAssemblyModel(lathe, 'NOMINAL', 0.5);
  assert.equal(latheAsm.audit.matingMode, 'BEARING_HOUSING');
  assert.ok(
    latheAsm.audit.bom.some((b) => /bearing|retaining/i.test(b.name)),
    'Lathe spool assembly should mate bearing housing / retaining rings, not rocket bolts',
  );
});

test('7. STEP Decompiler produces isolated spec (no rkt-noz-laval metadata) and prebuilt buildResult', async () => {
  const box = makeCustomBoxSpec(44, 44, 30);
  box.cadProgram!.operations = [
    {
      op: 'cylinder_cut',
      label: 'Center Bore',
      radiusMm: 8,
      lengthMm: 36,
      originMm: [0, 0, -18],
      axis: 'Z',
    },
  ];
  const built = await buildOcctBrepModel(box, 'NOMINAL', true);
  assert.ok(built.solidStep && built.solidStep.includes('ISO-10303-21'));

  const decompiled = await decompileStepToBlueprintSpec(built.solidStep, 'vendor_bracket.step');
  assert.equal(decompiled.spec.partFamily, 'custom_program');
  assert.ok(!decompiled.spec.id.includes('rkt-noz-laval'));
  assert.ok(!JSON.stringify(decompiled.spec).includes('RKT-NOZ-LAVAL'));
  assert.equal(decompiled.buildResult.audit.isValid, true);
  assert.ok(decompiled.buildResult.solidMesh.triangles.length > 0);
});

test('8. Real OCCT pixelDiff projects live 3D mesh and CMM reports zero fake drift', async () => {
  const lathe = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2')!);
  const built = await buildOcctBrepModel(lathe, 'NOMINAL', false);

  const raster = computeRasterPixelDiff(lathe, 'SECTION_A_A', 'NOMINAL', undefined, built.solidMesh);
  assert.equal(raster.sourceMode, 'OCCT_MESH_PROJECTION');
  assert.ok(raster.pixelIou > 0.5 && raster.pixelIou <= 1.0);

  const report = computeMetrologyAudit(
    lathe,
    'SECTION_A_A',
    0.92,
    'NOMINAL',
    built.audit,
    built.solidMesh,
  );
  assert.equal(report.rasterDiff.sourceMode, 'OCCT_MESH_PROJECTION');
  assert.equal(report.topology.volumeCm3, Number(built.audit.volumeCm3.toFixed(2)));
  // With clocking offset == 0, every CMM deviation must be exact 0.000 (no fabricated +0.008 mm offset)
  for (const check of report.cmmChecks) {
    assert.equal(check.deviation, 0, `Expected 0.000 mm fake drift on ${check.label}, got ${check.deviation}`);
  }
});

test('9. Honest Alloy Library & Part-Aware Structural/Aero Physics', async () => {
  const lathe = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2')!);
  const feaLathe = computeStructuralThermalFea(lathe, 'NOMINAL');
  assert.ok(
    feaLathe.yieldStrengthAtTempMpa <= 300 && feaLathe.yieldStrengthAtTempMpa >= 260,
    `316L Stainless should use ~290 MPa yield, got ${feaLathe.yieldStrengthAtTempMpa}`,
  );
  assert.equal(feaLathe.lameHoopStressMpa, 0, 'Ambient solid lathe shaft should have 0 MPa pressure-vessel hoop stress');

  assert.equal(isInternalFlowPart(lathe), false);
  const aeroLathe = computeAeroThermalReport(lathe, DEFAULT_MESH_CONFIG);
  assert.equal(aeroLathe.isFlowPart, false);
  assert.equal(aeroLathe.hasVanes, false);
  assert.equal(aeroLathe.nominal.axialVelocityMs, 0);
  assert.ok(
    !aeroLathe.patches.some((p) => p.name.includes('vane_')),
    'Lathe spool must not emit fake vane_pressure_side / vane_suction_side patches',
  );

  const swirler = cloneSpec(BENCHMARK_SPECS[0]);
  assert.equal(isInternalFlowPart(swirler), true);
  const aeroSwirler = computeAeroThermalReport(swirler, DEFAULT_MESH_CONFIG);
  assert.equal(aeroSwirler.isFlowPart, true);
  assert.equal(aeroSwirler.hasVanes, true);
  assert.ok(aeroSwirler.nominal.axialVelocityMs > 0);

  // Live OCCT overhang area calculation
  const built = await buildOcctBrepModel(swirler, 'NOMINAL', false);
  const dfm = computeDfmAudit(swirler, 'Z_POS', 'NOMINAL', built.solidMesh);
  assert.ok(dfm.overhangAreaPercent >= 0 && dfm.overhangAreaPercent <= 100);
});

test('10. Constraint solver syncs hub_bore & shroud_id into CadProgramIR and DXF parser stays isolated', () => {
  const box = makeCustomBoxSpec(60, 60, 24);
  box.cadProgram = {
    version: '2.0',
    summary: 'Hollow flanged collar',
    base: {
      kind: 'revolve',
      start: [10, -12],
      segments: [
        { kind: 'line', to: [30, -12] },
        { kind: 'line', to: [30, 12] },
        { kind: 'line', to: [10, 12] },
        { kind: 'line', to: [10, -12] },
      ],
    },
    operations: [
      {
        op: 'cylinder_cut',
        label: 'Central Pilot Bore',
        radiusMm: 6,
        lengthMm: 28,
        originMm: [0, 0, -14],
        axis: 'Z',
      },
    ],
    namedSelections: [],
  };

  const updated = updateFeatureNominal(box, 'hub_bore', 16);
  const cutOp = updated.cadProgram?.operations.find((o) => o.op === 'cylinder_cut');
  assert.ok(cutOp && cutOp.op === 'cylinder_cut');
  assert.equal(cutOp.radiusMm, 8);

  const sampleDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
    '10', '0', '20', '0',
    '10', '50', '20', '0',
    '10', '50', '20', '25',
    '10', '0', '20', '25',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
  const dxfResult = parseDxfToBlueprintSpec(sampleDxf, 'plate.dxf');
  assert.equal(dxfResult.spec.reconstructionClockingOffsetDeg, 0, 'DXF parser should not inject fake 1.5° clocking');
  assert.equal(dxfResult.spec.partFamily, 'custom_program');
});

test('11. Manufacturing engine & TPMS lattice handle prismatic extruded parts and solid lathe spools accurately', async () => {
  const prismatic = makeCustomBoxSpec(80, 40, 20);
  prismatic.cadProgram!.operations = [];
  const built = await buildOcctBrepModel(prismatic, 'NOMINAL', false);

  const gcodePrismatic = generateCncRoughingGcode(prismatic, built.audit, 'NOMINAL');
  assert.ok(gcodePrismatic.includes('3-AXIS VMC ROUGHING'), 'Prismatic part should emit 3-axis VMC milling G-code');

  const costPrismatic = computeManufacturingCostReport(prismatic, built.audit, built.audit.volumeCm3, 10, 'NOMINAL');
  assert.ok(costPrismatic.buyToFlyRatio >= 1.0 && costPrismatic.buyToFlyRatio < 3.0);

  const lathe = cloneSpec(BENCHMARK_SPECS.find((b) => b.id === 'xometry-lathe-v2')!);
  const gcodeLathe = generateCncRoughingGcode(lathe, null, 'NOMINAL');
  assert.ok(!gcodeLathe.includes('OP 30: LIVE-TOOLING BOLT CIRCLE'), 'Solid lathe shaft should skip M6 flange bolt-circle drilling');

  // TPMS centered on asymmetric OCCT mesh
  const shiftedBox = makeCustomBoxSpec(40, 40, 30);
  shiftedBox.cadProgram!.base = {
    kind: 'extrude',
    polygon: [[-20, -20], [20, -20], [20, 20], [-20, 20]],
    thicknessMm: 30,
    zStartMm: 10, // Z spans [10, 40], center Z = 25
  };
  shiftedBox.cadProgram!.operations = [];
  const builtShifted = await buildOcctBrepModel(shiftedBox, 'NOMINAL', false);
  const tpms = buildTpmsLatticeMesh(
    shiftedBox,
    'NOMINAL',
    { surfaceType: 'GYROID', cellSizeMm: 10, wallThicknessMm: 1.4, resolution: 14 },
    builtShifted.audit.boundingBoxMm,
    builtShifted.solidMesh,
  );
  // Check that TPMS vertices lie within the shifted Z range [10, 40] (avg Z near 25, not 0!)
  let zSum = 0;
  const nVerts = tpms.vertices.length / 3;
  assert.ok(nVerts > 0, 'TPMS should generate vertices for shifted OCCT mesh');
  for (let i = 2; i < tpms.vertices.length; i += 3) zSum += tpms.vertices[i];
  const avgZ = zSum / nVerts;
  assert.ok(avgZ > 15 && avgZ < 35, `Expected TPMS centered around Z~25, got avgZ=${avgZ.toFixed(1)}`);
});

test('12. safeFetch detects Starting Server HTML splash page cleanly without leaking raw CSS', async () => {
  const splashHtml = `<!doctype html><html><head><title>Starting Server...</title><style>:root { color-scheme: light dark; } body { font-family: Roboto; }</style></head><body><h1>Starting Server...</h1></body></html>`;
  assert.equal(isGatewayStartingHtml(splashHtml, 'text/html; charset=utf-8'), true);

  const mockRes = new Response(splashHtml, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });

  let caught: SafeJsonError | null = null;
  try {
    await safeReadJsonResponse(mockRes, 'Extraction failed.');
  } catch (err) {
    caught = err as SafeJsonError;
  }
  assert.ok(caught, 'Expected safeReadJsonResponse to throw on HTML splash response');
  assert.equal(caught.isServerStarting, true);
  assert.ok(!caught.message.includes('color-scheme'), 'Raw CSS must never leak into error text');
  assert.ok(/starting up|restarting/i.test(caught.message));
});
