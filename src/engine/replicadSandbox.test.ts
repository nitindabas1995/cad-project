import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { generateOcct3mfBlob } from './exporters';
import { buildOcctBrepModel, ensureOcctReady } from './occtKernel';
import {
  executeReplicadSandbox,
  validateReplicadScriptSafety,
} from './replicadSandbox';
import type { ExtractedBlueprintSpec } from './types';

const ACER_SWIFT_3_REPLICAD_SCRIPT = `
function build(rc, params) {
  const L = params.wedge_length || 195;
  const wRear = params.rear_width || 42;
  const wFront = params.front_width || 32;
  const hRear = params.rear_height || 38;
  const hFront = params.front_height || 6;
  const gap = params.plate_spacing || 15;

  // 1. Left Wedge — multi-station NURBS loft along X with 1.5 mm concave top & parabolic inner flare
  const sections = [];
  const stations = 4;
  for (let i = 0; i < stations; i++) {
    const t = i / (stations - 1);
    const x = t * L;
    const w = wRear + (wFront - wRear) * t;
    const h = hRear + (hFront - hRear) * t;
    const concaveDip = 1.5 * Math.sin(Math.PI * t);
    const hTop = Math.max(4.5, h - concaveDip);
    const flare = 2.8 * (1 - t) * (1 - t); // parabolic inward air-guide flare on inner wall (Y = w)
    const sec = rc
      .draw([0, 0])
      .lineTo([w, 0])
      .quadraticBezierCurveTo([w - flare * 0.5, hTop], [w - flare, hTop * 0.55])
      .quadraticBezierCurveTo([0, hTop], [w * 0.45, Math.max(3.2, hTop - 1.2)])
      .close();
    sections.push({ drawing: sec, plane: 'YZ', offset: x });
  }
  let leftWedge = rc.loftSections(sections, false);

  // Selective bottom perimeter 1 mm chamfer on clean hull before fine cutouts
  leftWedge = rc.safeChamfer(leftWedge, 1.0, 'BOTTOM_PERIMETER', 'elephant foot chamfer');

  // 2. Hollow passive Venturi air duct cavity through the middle core
  const ductCut = rc.loftSections([
    { drawing: rc.drawRoundedRectangle(wRear - 12, Math.max(8, hRear - 12), 2.5).translate(wRear * 0.48, hRear * 0.46), plane: 'YZ', offset: 18 },
    { drawing: rc.drawRoundedRectangle(wFront - 11, Math.max(5, hRear * 0.45), 2.0).translate(wRear * 0.46, hRear * 0.28), plane: 'YZ', offset: L * 0.62 },
  ], true);
  leftWedge = rc.safeCut(leftWedge, ductCut, 'passive venturi duct');

  // 3. Angled 35-degree internal louver fins inside the duct
  for (let k = 0; k < 4; k++) {
    const fx = 38 + k * 22;
    const t = fx / L;
    const hLocal = hRear + (hFront - hRear) * t;
    const fin = rc
      .makeBaseBox(12, wRear - 14, 2.2)
      .rotate(35, [0, 0, 0], [0, 1, 0])
      .translate(fx, wRear * 0.48, Math.max(4.5, hLocal * 0.34));
    leftWedge = rc.safeFuse(leftWedge, fin, 'louver fin ' + (k + 1));
  }

  // 4. 15 mm scalloped exhaust relief notch along top-rear inner edge
  const exhaustCut = rc.makeCylinder(15, 34, [15, wRear - 6, hRear - 2], [0, 0, -1]);
  leftWedge = rc.safeCut(leftWedge, exhaustCut, 'exhaust relief notch');

  // 5. Variable-density truss cutouts through side walls (thick struts at rear, thinner at front)
  const windowSpecs = [
    { x: 34, w: 14, h: 14 },
    { x: 56, w: 15, h: 12 },
    { x: 79, w: 15, h: 10 },
    { x: 102, w: 16, h: 8 },
    { x: 126, w: 16, h: 6.5 },
  ];
  for (let i = 0; i < windowSpecs.length; i++) {
    const ws = windowSpecs[i];
    const zBase = 5.5;
    const tri = i % 2 === 0
      ? rc.draw([ws.x - ws.w / 2, zBase]).lineTo([ws.x + ws.w / 2, zBase]).lineTo([ws.x, zBase + ws.h]).close()
      : rc.draw([ws.x - ws.w / 2, zBase + ws.h]).lineTo([ws.x + ws.w / 2, zBase + ws.h]).lineTo([ws.x, zBase]).close();
    const cutout = rc.extrudeOnPlane(tri, 'XZ', -2, wRear + 6);
    leftWedge = rc.safeCut(leftWedge, cutout, 'truss window ' + (i + 1));
  }

  // 6. Articulated front stopper lip (4.5 mm above front slope, 5 mm thick) with TPU bumper groove
  const stopper = rc.makeBaseBox(5, wFront - 2, hFront + 4.5).translate(L - 2.5, wFront * 0.5, 0);
  leftWedge = rc.safeFuse(leftWedge, stopper, 'front stopper lip');
  const tpuGroove = rc.makeBaseBox(1.8, wFront - 6, 1.8).translate(L - 4.4, wFront * 0.5, hFront + 1.5);
  leftWedge = rc.safeCut(leftWedge, tpuGroove, 'TPU bumper groove');

  // 7. Recessed 1.8 mm silicone pad pockets (bottom circular Ø20 mm + top rear 25×15 mm)
  const padBotRear = rc.makeCylinder(10, 1.8, [30, wRear * 0.5, 0], [0, 0, 1]);
  const padBotFront = rc.makeCylinder(10, 1.8, [L - 30, wFront * 0.5, 0], [0, 0, 1]);
  leftWedge = rc.safeCut(leftWedge, padBotRear, 'bottom rear pad pocket');
  leftWedge = rc.safeCut(leftWedge, padBotFront, 'bottom front pad pocket');

  // 8. Female tapered dovetail socket on inner rear wall (Y = wRear side)
  const dtSocket = rc
    .draw([12, 0])
    .lineTo([30.4, 0])
    .lineTo([28.4, 9])
    .lineTo([14, 9])
    .close();
  const socketCut = rc.extrudeOnPlane(dtSocket, 'XY', 10, 6.4).translate(0, wRear - 8.5, 0);
  leftWedge = rc.safeCut(leftWedge, socketCut, 'dovetail female socket');

  // 9. Mirrored Right Wedge (non-destructive mirrorCopy!)
  const rightWedge = rc.mirrorCopy(leftWedge, 'XZ', [0, 0, 0]);

  // 11. Modular Cross-Brace Tie-Bar (240 × 18 × 6 mm) with tapered dovetails + 2 C-shaped cable clips
  const barLen = 240;
  const barW = 18;
  const barH = 6;
  const barProfile = rc
    .draw([-barLen / 2, -barW / 2 + 1.8])
    .lineTo([-barLen / 2 + 8, -barW / 2])
    .lineTo([barLen / 2 - 8, -barW / 2])
    .lineTo([barLen / 2, -barW / 2 + 1.8])
    .lineTo([barLen / 2, barW / 2 - 1.8])
    .lineTo([barLen / 2 - 8, barW / 2])
    .lineTo([-barLen / 2 + 8, barW / 2])
    .lineTo([-barLen / 2, barW / 2 - 1.8])
    .close();
  let tieBar = rc.extrudeOnPlane(barProfile, 'XY', 0, barH);
  for (const cx of [-48, 48]) {
    const clipOuter = rc.makeCylinder(6.5, barH, [cx, barW / 2 + 5.2, 0], [0, 0, 1]);
    const clipInner = rc.makeCylinder(3.8, barH + 2, [cx, barW / 2 + 5.2, -1], [0, 0, 1]);
    const clipSlot = rc.makeBaseBox(3.4, 8, barH + 2).translate(cx, barW / 2 + 10.5, -1);
    let cClip = rc.safeCut(clipOuter, clipInner, 'cable clip bore');
    cClip = rc.safeCut(cClip, clipSlot, 'cable clip snap slot');
    tieBar = rc.safeFuse(tieBar, cClip, 'compliant cable clip');
  }
  tieBar = rc.safeChamfer(tieBar, 0.8, 'BOTTOM_PERIMETER', 'tie-bar bottom chamfer');

  return rc.arrangeOnBuildPlate(
    [
      { name: 'Left Wedge', shape: leftWedge },
      { name: 'Right Wedge', shape: rightWedge },
      { name: 'Cross-Brace Tie-Bar', shape: tieBar },
    ],
    gap,
    'Y',
  );
}
`;

function makeReplicadSpec(script: string, wedgeLength = 195): ExtractedBlueprintSpec {
  return {
    schemaVersion: '3.0.0',
    id: 'test-acer-swift3-cooling-stand',
    partName: 'Acer Swift 3 Modular Cooling Stand Assembly',
    partNumber: 'AS3-COOL-01',
    partFamily: 'custom_program',
    revision: 'A',
    draftingStandard: 'ISO_GPS_1101',
    projectionAngle: 'FIRST_ANGLE',
    units: 'mm',
    material: 'PETG-CF (Carbon Fiber Reinforced)',
    alloyDensityKgM3: 1290,
    titleBlockNotes: ['Multi-body 3-piece ergonomic laptop cooling stand'],
    operatingConditions: {
      fluidMedium: 'Ambient Air',
      fluidDensityKgM3: 1.225,
      dynamicViscosityPaS: 1.81e-5,
      inletTempK: 298,
      designPressureBar: 1.01,
      massFlowKgS: 0.005,
      targetYPlus: 1,
      surfaceRoughnessUm: 3.2,
    },
    features: [
      {
        id: 'F1',
        key: 'wedge_length',
        label: 'Wedge Length',
        nominal: wedgeLength,
        min: 150,
        max: 240,
        step: 1,
        tolPlus: 0.2,
        tolMinus: 0.2,
        unit: 'mm',
        materialSense: 'EXTERNAL',
        sourceView: 'FRONT',
        bboxNorm: [0.1, 0.1, 0.12, 0.06],
        status: 'VERIFIED',
        confidence: 0.99,
        semanticFaceTag: 'WEDGE_LENGTH_X',
      },
      {
        id: 'F2',
        key: 'plate_spacing',
        label: 'Build Plate Spacing',
        nominal: 15,
        min: 5,
        max: 40,
        step: 1,
        tolPlus: 0.5,
        tolMinus: 0.5,
        unit: 'mm',
        materialSense: 'NEUTRAL',
        sourceView: 'TOP',
        bboxNorm: [0.25, 0.1, 0.12, 0.06],
        status: 'VERIFIED',
        confidence: 0.99,
        semanticFaceTag: 'BUILD_PLATE_SPACING',
      },
    ],
    datums: [
      {
        id: 'A',
        type: 'plane',
        feature: 'XY Build Plate Bottom (Z=0)',
        description: 'Flat print bed plane with 1 mm anti-elephant-foot chamfer',
      },
    ],
    resolutionAuditLog: [],
    reconstructionClockingOffsetDeg: 0,
    replicadScript: script,
    replicadEngineMeta: {
      multiBody: true,
      bodyNames: ['Left Wedge', 'Right Wedge', 'Cross-Brace Tie-Bar'],
      scriptSummary: '3-body ergonomic laptop stand with lofted wedges, louvers, truss windows & tie-bar',
    },
    sourceKind: 'PROMPT_SYNTHESIS',
  };
}

test('validateReplicadScriptSafety blocks unsafe constructs and accepts clean geometry scripts', () => {
  const blocked = [
    'function build(rc) { return process.env; }',
    'function build(rc) { const fs = require("fs"); return rc.makeBaseBox(10,10,10); }',
    'import fs from "node:fs"; function build(rc) { return rc.makeBaseBox(10,10,10); }',
    'function build(rc) { return globalThis.eval("1+1"); }',
    'function build(rc) { return new Function("return 1")(); }',
    'function build(rc) { const x = rc.constructor; return x; }',
    'function build(rc) { const x = Object.getPrototypeOf(rc); return x; }',
    'function build(rc) { fetch("https://example.com"); return rc.makeBaseBox(10,10,10); }',
    'function build(rc) { while (true) {} }',
  ];
  for (const snippet of blocked) {
    const verdict = validateReplicadScriptSafety(snippet);
    assert.equal(verdict.safe, false, `Expected blocked: ${snippet}`);
  }

  const clean = validateReplicadScriptSafety(ACER_SWIFT_3_REPLICAD_SCRIPT);
  assert.equal(clean.safe, true, `Expected Acer Swift 3 script to pass safety check: ${clean.reason}`);
});

test('Acer Swift 3 3-body assembly compiles in OCCT 8.0 with 0 clash, valid AP242 STEP & valid 3MF', async () => {
  await ensureOcctReady();
  const spec = makeReplicadSpec(ACER_SWIFT_3_REPLICAD_SCRIPT, 195);
  const built = await buildOcctBrepModel(spec, 'NOMINAL', true);

  assert.equal(built.audit.engineMode, 'OCCT_REPLICAD_CODE');
  assert.equal(built.audit.isValid, true, `Expected valid B-Rep, warnings: ${JSON.stringify(built.audit.warnings)}`);
  assert.ok(built.audit.bodies && built.audit.bodies.length === 3, `Expected 3 bodies, got ${built.audit.bodies?.length}`);
  assert.equal(built.audit.pairwiseInterferenceMm3, 0, 'Expected 0 mm³ interference between the 3 build-plate bodies');
  assert.ok(built.audit.faceCount > 80, `Expected rich multi-body topology (>80 faces), got ${built.audit.faceCount}`);
  assert.ok(built.solidStep && built.solidStep.length > 10000, 'Expected real AP242 STEP payload > 10 KB');
  assert.ok(built.solidStep.includes('ISO-10303-21'), 'Expected ISO-10303-21 STEP header');

  // Verify 3MF archive is a valid OPC ZIP with XML mesh
  const threeMfBlob = await generateOcct3mfBlob(built.solidMesh, spec);
  const zip = await JSZip.loadAsync(await threeMfBlob.arrayBuffer());
  assert.ok(zip.file('[Content_Types].xml'), '3MF missing [Content_Types].xml');
  assert.ok(zip.file('_rels/.rels'), '3MF missing _rels/.rels');
  const modelEntry = zip.file('3D/3dmodel.model');
  assert.ok(modelEntry, '3MF missing 3D/3dmodel.model');
  const modelXml = await modelEntry!.async('string');
  assert.ok(modelXml.includes('<vertex x='), '3MF model XML missing vertices');
  assert.ok(modelXml.includes('<triangle v1='), '3MF model XML missing triangles');
});

test('Replicad sandbox params respond dynamically to live slider edits', async () => {
  await ensureOcctReady();
  const res195 = executeReplicadSandbox(ACER_SWIFT_3_REPLICAD_SCRIPT, { wedge_length: 195 });
  const res220 = executeReplicadSandbox(ACER_SWIFT_3_REPLICAD_SCRIPT, { wedge_length: 220 });

  assert.equal(res195.bodies.length, 3);
  assert.equal(res220.bodies.length, 3);
  assert.ok(
    res220.bodies[0].boundingBoxMm[0] > res195.bodies[0].boundingBoxMm[0] + 15,
    `Expected Left Wedge X span to grow when wedge_length changes 195 -> 220 (${res195.bodies[0].boundingBoxMm[0]} vs ${res220.bodies[0].boundingBoxMm[0]})`,
  );
  res195.solid.delete();
  res195.fluidCavity.delete();
  res220.solid.delete();
  res220.fluidCavity.delete();
});

test('Selective edgeFilter fillet/chamfer in CadProgramIR v3.0 succeeds cleanly on slotted bracket', async () => {
  await ensureOcctReady();
  const irSpec: ExtractedBlueprintSpec = {
    ...makeReplicadSpec('', 100),
    id: 'test-ir-selective-fillet',
    partName: 'Slotted Bracket with Selective Chamfer & Fillet',
    partNumber: 'SB-100',
    replicadScript: undefined,
    replicadEngineMeta: undefined,
    cadProgram: {
      version: '3.0',
      summary: 'Slotted plate with BOTTOM_PERIMETER chamfer and VERTICAL fillet',
      base: {
        kind: 'extrude',
        plane: 'XY',
        offsetMm: 0,
        thicknessMm: 16,
        polygon: [
          [-40, -25],
          [40, -25],
          [40, 25],
          [-40, 25],
        ],
      },
      operations: [
        {
          op: 'box_cut',
          label: 'center slot',
          centerMm: [0, 0, 8],
          widthMm: 30,
          depthMm: 10,
          heightMm: 22,
        },
        {
          op: 'chamfer',
          label: 'bottom perimeter break',
          distanceMm: 1.0,
          edgeFilter: 'BOTTOM_PERIMETER',
        },
        {
          op: 'fillet',
          label: 'vertical corner blend',
          radiusMm: 2.0,
          edgeFilter: 'VERTICAL',
        },
      ],
    },
  };

  const built = await buildOcctBrepModel(irSpec, 'NOMINAL', false);
  assert.equal(built.audit.isValid, true);
  assert.equal(built.audit.operationStats?.skipped ?? 0, 0, `Expected 0 skipped ops, warnings: ${JSON.stringify(built.audit.warnings)}`);
});

test('rc.safeFuse rejects floating disconnected chunks and rc.safeIntersect trims protrusions flush', async () => {
  await ensureOcctReady();
  const script = `
    function build(rc) {
      let base = rc.makeBaseBox(80, 30, 20);
      const floatingChunk = rc.makeBaseBox(10, 10, 10).translate(0, 0, 180);
      base = rc.safeFuse(base, floatingChunk, 'floating_clip');
      const tallFin = rc.makeBaseBox(6, 20, 40).translate(0, 0, 0);
      const trimmedFin = rc.safeIntersect(tallFin, base, 'trim_fin');
      if (trimmedFin) base = rc.safeFuse(base, trimmedFin, 'internal_fin');
      return [{ name: 'Clean Body', shape: base }];
    }
  `;
  const res = executeReplicadSandbox(script, {});
  assert.equal(res.bodies.length, 1);
  // Z height MUST stay 20 mm (floating chunk at Z=180 rejected, tallFin trimmed to 20 mm!)
  assert.ok(res.bodies[0].boundingBoxMm[2] <= 20.5, `Expected Z <= 20.5 mm, got ${res.bodies[0].boundingBoxMm[2]}`);
  assert.ok(res.warnings.some((w) => w.includes('FLOATING_FUSE')), 'Expected FLOATING_FUSE warning');
  res.solid.delete();
  res.fluidCavity.delete();
});

test('bounds-locked primitives (getBounds, makeBoxAt, makeThroughCutOnPlane, makeCClip) yield 0 missed cuts and clear miss diagnostics', async () => {
  await ensureOcctReady();
  const script = `
    function build(rc) {
      let block = rc.makeBoxAt(0, 120, 0, 40, 0, 30);
      const b = rc.getBounds(block);
      // 3 triangular truss windows cut cleanly through Y via makeThroughCutOnPlane
      for (let i = 0; i < 3; i++) {
        const cx = 25 + i * 30;
        const tri = rc.draw([cx - 8, 5]).lineTo([cx + 8, 5]).lineTo([cx, 22]).close();
        block = rc.safeCut(block, rc.makeThroughCutOnPlane(tri, 'XZ', block), 'truss_' + i);
      }
      // Attach a compliant C-clip cleanly onto rear Y=b.yMax face
      const clip = rc.makeCClip(6.5, 3.8, 6, 70, 90).translate(b.cx, b.yMax + 4.5, b.zMin);
      block = rc.safeFuse(block, clip, 'c_clip');
      return [{ name: 'Bounds-Locked Test Part', shape: block }];
    }
  `;
  const res = executeReplicadSandbox(script, {});
  assert.equal(res.bodies.length, 1);
  assert.equal(res.bodies[0].isValid, true);
  assert.equal(res.warnings.length, 0, `Expected 0 warnings, got: ${JSON.stringify(res.warnings)}`);
  res.solid.delete();
  res.fluidCavity.delete();

  // Verify disjoint-axis diagnostic message includes exact bbox, disjoint axis, and X/Y axis-swap hint
  const missScript = `
    function build(rc) {
      let block = rc.makeBoxAt(0, 195, -21, 21, 0, 38);
      const offTarget = rc.makeBoxAt(-10, 10, 30, 175, 5, 25);
      block = rc.safeCut(block, offTarget, 'off_target_cut');
      return [{ name: 'Miss Diag', shape: block }];
    }
  `;
  const missRes = executeReplicadSandbox(missScript, {});
  assert.ok(
    missRes.warnings.some(
      (w) => w.includes('disjoint on Y') && w.includes('tool X[') && w.includes('LIKELY X/Y AXIS SWAP'),
    ),
    `Expected exact bbox, disjoint axis & X/Y swap hint, got: ${JSON.stringify(missRes.warnings)}`,
  );
  missRes.solid.delete();
  missRes.fluidCavity.delete();
});

test('Phase 1 Conformal CAD Kernel: sliceBoundsAt, surfaceZAt, cutConformalCavity (roof intact), cutConformalTruss, addConformalLouvers, cutSurfacePocket, makeDovetailTool & featureLedger', async () => {
  await ensureOcctReady();
  const conformalScript = `
    function build(rc, params) {
      const L = params.wedge_length || 195;
      const wRear = 42, wFront = 32, hRear = 38, hFront = 6;
      const sections = [];
      for (let i = 0; i < 6; i++) {
        const t = i / 5;
        const x = t * L;
        const w = wRear + (wFront - wRear) * t;
        const h = hRear + (hFront - hRear) * t;
        const dip = 1.5 * Math.sin(Math.PI * t);
        const hTop = Math.max(4.5, h - dip);
        const flare = 2.8 * (1 - t) * (1 - t);
        const sec = rc.draw([0, 0])
          .lineTo([w, 0])
          .quadraticBezierCurveTo([w - flare * 0.5, hTop], [w - flare, hTop * 0.55])
          .quadraticBezierCurveTo([0, hTop], [w * 0.5, Math.max(3.2, hTop - 1.5)])
          .close();
        sections.push({ drawing: sec, plane: 'YZ', offset: x });
      }
      let left = rc.loftSections(sections, false);
      const hullCopy = rc.clone(left);

      // Verify live B-Rep probing helpers return accurate local height and concave centerline
      const midSlice = rc.sliceBoundsAt(hullCopy, 'X', L * 0.5);
      const midCenter = rc.surfaceZAt(hullCopy, L * 0.5, midSlice.cy);
      if (!midSlice.exists || !midCenter.exists || midCenter.zMax < 16 || midCenter.zMax > 24) {
        throw new Error('Unexpected mid-span probe: ' + JSON.stringify({ midSlice, midCenter }));
      }

      // 1. Clean bottom chamfer before fine cutouts
      left = rc.safeChamfer(left, 1.0, 'BOTTOM_PERIMETER', 'bottom chamfer');

      // 2. Conformal internal Venturi cavity (must NOT puncture sloped concave roof!)
      left = rc.cutConformalCavity(left, {
        hull: hullCopy,
        xStart: 20,
        xEnd: 138,
        wallY: 5.0,
        floorZ: 3.5,
        roofZ: 4.0,
        sections: 5,
        label: 'venturi_duct',
      });

      // Verify roof skin is STILL intact at mid-span centerline (not punctured by duct!)
      const postDuctCenter = rc.surfaceZAt(left, L * 0.5, midSlice.cy);
      if (!postDuctCenter.exists || Math.abs(postDuctCenter.zMax - midCenter.zMax) > 0.6) {
        throw new Error('ROOF PUNCTURED by cutConformalCavity! before=' + midCenter.zMax + ' after=' + postDuctCenter.zMax);
      }

      // 3. Conformal 35° internal louver fins trimmed strictly below top skin
      left = rc.addConformalLouvers(left, hullCopy, {
        xStart: 32,
        xEnd: 112,
        count: 4,
        angleDeg: 35,
        thicknessMm: 2.2,
        wallInsetY: 4.0,
        floorInsetZ: 3.5,
        roofInsetZ: 4.0,
        label: 'venturi_louvers',
      });

      // 4. Variable-density biomimetic side-wall truss cutouts
      left = rc.cutConformalTruss(left, {
        hull: hullCopy,
        xStart: 24,
        xEnd: 142,
        bayCount: 6,
        strutRearMm: 4.5,
        strutFrontMm: 2.5,
        floorMargin: 4.0,
        roofMargin: 4.5,
        style: 'WARREN',
        label: 'biomimetic_truss',
      });

      // 5. Auto-tilted top rear silicone pad pocket + 2 circular bottom desk pad pockets
      left = rc.cutSurfacePocket(left, {
        face: 'TOP',
        x: 24,
        y: 18,
        length: 25,
        width: 15,
        depthMm: 1.8,
        label: 'top_silicone_pad',
      });
      left = rc.cutSurfacePocket(left, {
        face: 'BOTTOM',
        x: 30,
        y: 20,
        diameter: 20,
        depthMm: 1.8,
        label: 'bottom_rear_pad',
      });
      left = rc.cutSurfacePocket(left, {
        face: 'BOTTOM',
        x: L - 32,
        y: 16,
        diameter: 20,
        depthMm: 1.8,
        label: 'bottom_front_pad',
      });

      // 6. 15 mm deep scalloped exhaust relief notch along top-rear inner edge (Z[23..38], preserving lower wall for dovetail!)
      const b = rc.getBounds(left);
      const exhaust = rc.makeCylinder(14, 15.5, [10, b.yMax - 4, b.zMax + 0.5], [0, 0, -1]);
      left = rc.safeCut(left, exhaust, 'exhaust_relief');
      const frontSlice = rc.sliceBoundsAt(hullCopy, 'X', L - 3);
      const stopper = rc.makeBoxAt(L - 5, L, frontSlice.yMin + 1, frontSlice.yMax - 1, 0, hFront + 4.5);
      left = rc.safeFuse(left, stopper, 'front_stopper');
      const groove = rc.makeBoxAt(L - 5.5, L - 3.6, frontSlice.yMin + 3, frontSlice.yMax - 3, hFront + 1.0, hFront + 2.8);
      left = rc.safeCut(left, groove, 'tpu_groove');

      // 7. Female dovetail socket on solid inner rear wall (Y=yMax, Z[6..12.4]) using makeDovetailTool
      const rearSlice = rc.sliceBoundsAt(hullCopy, 'X', 20);
      const femaleDt = rc.makeDovetailTool({
        neckWidth: 10,
        tipWidth: 14,
        depth: 8,
        height: 6.4,
        clearanceMm: 0,
        axis: 'Y',
        dir: -1,
      }).translate(20, rearSlice.yMax, 6);
      left = rc.safeCut(left, femaleDt, 'dovetail_socket');

      const right = rc.mirrorCopy(left, 'XZ', [0, 0, 0]);

      // 8. Cross-Brace Tie-Bar with mating male dovetails (0.2 mm clearance) & 2 C-clips
      const barLen = 240, barW = 18, barH = 6;
      let tieBar = rc.makeBoxAt(-barLen / 2 + 8, barLen / 2 - 8, -barW / 2, barW / 2, 0, barH);
      tieBar = rc.safeChamfer(tieBar, 0.8, 'BOTTOM_PERIMETER', 'tiebar_chamfer');
      const maleLeft = rc.makeDovetailTool({
        neckWidth: 10,
        tipWidth: 14,
        depth: 8,
        height: barH,
        clearanceMm: 0.2,
        axis: 'X',
        dir: -1,
      }).translate(-barLen / 2 + 8, 0, 0);
      const maleRight = rc.makeDovetailTool({
        neckWidth: 10,
        tipWidth: 14,
        depth: 8,
        height: barH,
        clearanceMm: 0.2,
        axis: 'X',
        dir: 1,
      }).translate(barLen / 2 - 8, 0, 0);
      tieBar = rc.safeFuse(tieBar, maleLeft, 'male_dovetail_L');
      tieBar = rc.safeFuse(tieBar, maleRight, 'male_dovetail_R');
      for (const cx of [-48, 48]) {
        const clip = rc.makeCClip(6.5, 3.8, barH, 68, 90).translate(cx, barW / 2 + 4.8, 0);
        tieBar = rc.safeFuse(tieBar, clip, 'cable_clip_' + (cx < 0 ? 'L' : 'R'));
      }

      return rc.arrangeOnBuildPlate(
        [
          { name: 'Left Wedge', shape: left },
          { name: 'Right Wedge', shape: right },
          { name: 'Cross-Brace Tie-Bar', shape: tieBar },
        ],
        15,
        'Y',
      );
    }
  `;

  const spec = makeReplicadSpec(conformalScript, 195);
  const built = await buildOcctBrepModel(spec, 'NOMINAL', false);

  assert.equal(built.audit.isValid, true, `Expected valid B-Rep, warnings: ${JSON.stringify(built.audit.warnings)}`);
  assert.equal((built.audit.warnings ?? []).length, 0, `Expected 0 warnings on conformal Acer Swift 3 assembly, got: ${JSON.stringify(built.audit.warnings)}`);
  assert.equal(built.audit.bodies?.length, 3, 'Expected 3 distinct solid bodies');
  assert.equal(built.audit.pairwiseInterferenceMm3, 0, 'Expected 0 mm³ interference');
  assert.ok(built.audit.featureLedger && built.audit.featureLedger.length >= 10, `Expected >=10 featureLedger entries, got ${built.audit.featureLedger?.length}`);
  assert.ok(
    built.audit.featureLedger!.every((e) => e.applied),
    `Expected 100% applied featureLedger entries, got misses: ${JSON.stringify(built.audit.featureLedger!.filter((e) => !e.applied))}`,
  );
  const cavityEntry = built.audit.featureLedger!.find((e) => e.op === 'CAVITY');
  const trussEntry = built.audit.featureLedger!.find((e) => e.op === 'TRUSS');
  const louverEntry = built.audit.featureLedger!.find((e) => e.op === 'LOUVERS');
  const topPadEntry = built.audit.featureLedger!.find((e) => e.label === 'top_silicone_pad');
  assert.ok(cavityEntry && cavityEntry.volumeDeltaMm3 < -1000, `Expected substantial conformal cavity cut, got ${JSON.stringify(cavityEntry)}`);
  assert.ok(trussEntry && trussEntry.volumeDeltaMm3 < -500, `Expected substantial conformal truss cut, got ${JSON.stringify(trussEntry)}`);
  assert.ok(louverEntry && louverEntry.volumeDeltaMm3 > 100, `Expected fused conformal louvers, got ${JSON.stringify(louverEntry)}`);
  assert.ok(topPadEntry && topPadEntry.volumeDeltaMm3 < -100, `Expected tilted top pad recess cut, got ${JSON.stringify(topPadEntry)}`);

  // Phase 2: Interactive History Rollback & Live Per-Feature Suppression on the exact same conformal assembly
  const fullVol = built.audit.volumeCm3;

  // 1. Rollback to Step #2 (chamfer + venturi_duct only; truss, louvers, pockets, exhaust, stopper, dovetails, clips rolled back)
  const rolledBack = await buildOcctBrepModel(spec, 'NOMINAL', false, {
    rollbackStepIndex: 2,
    suppressedSteps: [],
  });
  assert.equal(rolledBack.audit.isValid, true);
  assert.equal((rolledBack.audit.warnings ?? []).length, 0, `Expected 0 warnings during rollback, got: ${JSON.stringify(rolledBack.audit.warnings)}`);
  assert.ok(rolledBack.audit.featureLedger && rolledBack.audit.featureLedger.length === built.audit.featureLedger!.length);
  assert.equal(rolledBack.audit.featureLedger![0].status, 'APPLIED');
  assert.equal(rolledBack.audit.featureLedger![1].status, 'APPLIED');
  assert.ok(
    rolledBack.audit.featureLedger!.slice(2).every((e) => e.status === 'ROLLED_BACK' && e.volumeDeltaMm3 === 0),
    `Expected steps #3..#N to be ROLLED_BACK with 0 delta`,
  );
  assert.ok(
    rolledBack.audit.volumeCm3 > fullVol + 5,
    `Expected rolled-back solid volume (${rolledBack.audit.volumeCm3} cm³) to exceed full hollowed/trussed model (${fullVol} cm³)`,
  );

  // 2. Suppress Step #4 (biomimetic_truss) while keeping louvers, silicone pockets, exhaust notch, dovetails & clips active
  const trussStepIdx = built.audit.featureLedger!.find((e) => e.op === 'TRUSS')?.stepIndex;
  assert.ok(trussStepIdx && trussStepIdx >= 1, 'Expected numeric stepIndex on TRUSS feature');
  const suppressed = await buildOcctBrepModel(spec, 'NOMINAL', false, {
    rollbackStepIndex: null,
    suppressedSteps: [trussStepIdx!],
  });
  assert.equal(suppressed.audit.isValid, true);
  assert.equal((suppressed.audit.warnings ?? []).length, 0, `Expected 0 warnings during suppression, got: ${JSON.stringify(suppressed.audit.warnings)}`);
  const supTruss = suppressed.audit.featureLedger!.find((e) => e.stepIndex === trussStepIdx);
  assert.equal(supTruss?.status, 'SUPPRESSED');
  assert.equal(supTruss?.volumeDeltaMm3, 0);
  assert.ok(
    suppressed.audit.featureLedger!
      .filter((e) => e.stepIndex !== trussStepIdx)
      .every((e) => e.status === 'APPLIED'),
    'Expected all non-suppressed steps to remain APPLIED',
  );
  assert.ok(
    suppressed.audit.volumeCm3 > fullVol + 3,
    `Expected truss-suppressed solid volume (${suppressed.audit.volumeCm3} cm³) to exceed full model (${fullVol} cm³)`,
  );
});

test('Phase 2 CadProgramIR v3.0 emits deterministic featureLedger and obeys rollback & suppression', async () => {
  await ensureOcctReady();
  const irSpec: ExtractedBlueprintSpec = {
    ...makeReplicadSpec('', 100),
    id: 'test-ir-phase2-rollback',
    partName: 'Slotted Bracket History Test',
    partNumber: 'SB-HIST-2',
    replicadScript: undefined,
    replicadEngineMeta: undefined,
    cadProgram: {
      version: '3.0',
      summary: 'Slotted plate with box_cut, bottom chamfer, and vertical fillet',
      base: {
        kind: 'extrude',
        plane: 'XY',
        offsetMm: 0,
        thicknessMm: 16,
        polygon: [
          [-40, -25],
          [40, -25],
          [40, 25],
          [-40, 25],
        ],
      },
      operations: [
        {
          op: 'box_cut',
          label: 'center slot',
          centerMm: [0, 0, 8],
          widthMm: 30,
          depthMm: 10,
          heightMm: 22,
        },
        {
          op: 'chamfer',
          label: 'bottom perimeter break',
          distanceMm: 1.0,
          edgeFilter: 'BOTTOM_PERIMETER',
        },
        {
          op: 'fillet',
          label: 'vertical corner blend',
          radiusMm: 2.0,
          edgeFilter: 'VERTICAL',
        },
      ],
    },
  };

  const full = await buildOcctBrepModel(irSpec, 'NOMINAL', false);
  assert.equal(full.audit.featureLedger?.length, 3);
  assert.ok(full.audit.featureLedger!.every((e, i) => e.stepIndex === i + 1 && e.status === 'APPLIED'));

  const rolled = await buildOcctBrepModel(irSpec, 'NOMINAL', false, {
    rollbackStepIndex: 1,
    suppressedSteps: [],
  });
  assert.equal(rolled.audit.isValid, true);
  assert.equal(rolled.audit.featureLedger?.length, 3);
  assert.equal(rolled.audit.featureLedger![0].status, 'APPLIED');
  assert.equal(rolled.audit.featureLedger![1].status, 'ROLLED_BACK');
  assert.equal(rolled.audit.featureLedger![2].status, 'ROLLED_BACK');

  const noSlot = await buildOcctBrepModel(irSpec, 'NOMINAL', false, {
    rollbackStepIndex: null,
    suppressedSteps: [1],
  });
  assert.equal(noSlot.audit.featureLedger![0].status, 'SUPPRESSED');
  assert.equal(noSlot.audit.featureLedger![1].status, 'APPLIED');
  assert.equal(noSlot.audit.featureLedger![2].status, 'APPLIED');
  assert.ok(
    noSlot.audit.volumeCm3 > full.audit.volumeCm3 + 4.0,
    `Expected suppressing 30×10×16 mm slot (+4.8 cm³) to increase volume (${noSlot.audit.volumeCm3} vs ${full.audit.volumeCm3})`,
  );
});



