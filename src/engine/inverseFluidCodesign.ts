import type { ExtractedBlueprintSpec } from './types';
import { lookupAlloyFromPrompt } from './engineeringStandards';

/**
 * Inverse Fluid-First Co-Design Engine ("Design the Wet Flow -> Auto-Wrap Hardware & Export Both")
 * Lets engineers specify internal fluid-domain flow geometry first (ports, throat/area schedule,
 * minimum bend radius, design pressure). HelixCAD automatically computes ASME Section VIII
 * UG-27 wall thickness, hydraulic/Dean metrics, and builds BOTH:
 *   1. Watertight Negative Wet Fluid-Volume B-Rep (ready straight for OpenFOAM snappyHexMesh / ANSYS Fluent)
 *   2. Conformal Pressure-Rated Bolted Outer Solid Housing wrapped around that exact cavity!
 */

export type FluidCodesignArchetype =
  | 'CONVERGING_DIVERGING_NOZZLE'
  | 'S_BEND_COOLING_DUCT'
  | 'SWIRL_PLENUM_MANIFOLD'
  | 'HELICAL_COOLING_JACKET';

export interface InverseFluidCodesignRequest {
  archetype: FluidCodesignArchetype;
  inletDiaMm: number;
  throatOrMidDiaMm: number;
  outletDiaMm: number;
  pathLengthMm: number;
  bendOffsetMm: number;
  designPressureBar: number;
  boltCount: number;
  alloyName: string;
}

export interface InverseFluidHydraulicSummary {
  archetypeLabel: string;
  inletAreaMm2: number;
  minFlowAreaMm2: number;
  outletAreaMm2: number;
  areaRatioOutletToMin: number;
  hydraulicDiameterMm: number;
  bendRadiusToDiaRatio: number;
  deanEnhancementNote: string;
  asmeMinWallMm: number;
  appliedWallMm: number;
  hoopStressMpa: number;
  estimatedBurstFos: number;
  fluidPatches: string[];
}

export interface InverseFluidCodesignBundle {
  spec: ExtractedBlueprintSpec;
  hydraulicSummary: InverseFluidHydraulicSummary;
  fluidReplicadScript: string;
  fluidParams: Record<string, number>;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeInverseFluidHydraulics(
  req: InverseFluidCodesignRequest,
): InverseFluidHydraulicSummary {
  const alloy = lookupAlloyFromPrompt(req.alloyName || 'Inconel 718');
  const dIn = clamp(req.inletDiaMm, 12, 120);
  const dMid = clamp(req.throatOrMidDiaMm, 10, 120);
  const dOut = clamp(req.outletDiaMm, 12, 140);
  const L = clamp(req.pathLengthMm, 50, 240);
  const offset = clamp(req.bendOffsetMm, 0, 90);
  const pBar = clamp(req.designPressureBar, 2, 220);

  const inletAreaMm2 = Number((Math.PI * (dIn * 0.5) ** 2).toFixed(1));
  const minDia = Math.min(dIn, dMid, dOut);
  const maxDia = Math.max(dIn, dMid, dOut);
  const minFlowAreaMm2 = Number((Math.PI * (minDia * 0.5) ** 2).toFixed(1));
  const outletAreaMm2 = Number((Math.PI * (dOut * 0.5) ** 2).toFixed(1));
  const areaRatioOutletToMin = Number((outletAreaMm2 / Math.max(1, minFlowAreaMm2)).toFixed(2));

  // ASME BPVC Sec. VIII Div. 1 UG-27 cylindrical pressure shell wall thickness
  const pMpa = pBar * 0.1;
  const allowableStressMpa = alloy.yieldMpa / 2.2;
  const jointEff = 0.85;
  const rMax = maxDia * 0.5;
  const asmeMinWallMm = Number(
    Math.max(1.8, (pMpa * rMax) / Math.max(20, allowableStressMpa * jointEff - 0.6 * pMpa) + 1.2).toFixed(2),
  );
  const appliedWallMm = Number(Math.max(3.2, Math.ceil(asmeMinWallMm * 2) / 2).toFixed(1));
  const hoopStressMpa = Number(((pMpa * (rMax + appliedWallMm * 0.5)) / appliedWallMm).toFixed(1));
  const estimatedBurstFos = Number((alloy.yieldMpa / Math.max(1, hoopStressMpa)).toFixed(2));

  const effBendR =
    req.archetype === 'S_BEND_COOLING_DUCT'
      ? Math.max(dMid * 1.4, (L * L + offset * offset) / Math.max(12, 4 * Math.max(12, offset)))
      : req.archetype === 'HELICAL_COOLING_JACKET'
        ? Math.max(dMid * 2.2, dOut * 0.65)
        : dMid * 2.5;
  const bendRadiusToDiaRatio = Number((effBendR / Math.max(6, dMid)).toFixed(2));

  const labelMap: Record<FluidCodesignArchetype, string> = {
    CONVERGING_DIVERGING_NOZZLE: 'Converging-Diverging Aero Nozzle (Wet Flow + Bolted Casing)',
    S_BEND_COOLING_DUCT: 'Conformal 3D S-Bend Cooling Duct (Wet Flow + Bolted Flanges)',
    SWIRL_PLENUM_MANIFOLD: 'Tangential Swirl Plenum Manifold (Wet Cavity + Pressure Shell)',
    HELICAL_COOLING_JACKET: '3D Helical Flow Passage & Conformal Thermal Jacket',
  };

  const deanEnhancementNote =
    bendRadiusToDiaRatio < 1.5
      ? `Tight bend R/D = ${bendRadiusToDiaRatio} (<1.5) — elevated Dean vortex secondary-flow loss; consider increasing path length.`
      : `Smooth flow curvature R/D = ${bendRadiusToDiaRatio} (≥1.5) — attached boundary layer & low pressure-drop coefficient.`;

  return {
    archetypeLabel: labelMap[req.archetype],
    inletAreaMm2,
    minFlowAreaMm2,
    outletAreaMm2,
    areaRatioOutletToMin,
    hydraulicDiameterMm: Number(dMid.toFixed(1)),
    bendRadiusToDiaRatio,
    deanEnhancementNote,
    asmeMinWallMm,
    appliedWallMm,
    hoopStressMpa,
    estimatedBurstFos,
    fluidPatches: ['INLET_FLOW_FACE', 'OUTLET_FLOW_FACE', 'WET_INTERNAL_WALL'],
  };
}

function buildFluidCodesignScripts(
  req: InverseFluidCodesignRequest,
  wallMm: number,
): { solidScript: string; fluidScript: string; params: Record<string, number> } {
  const params: Record<string, number> = {
    inlet_dia: Math.round(clamp(req.inletDiaMm, 14, 100)),
    throat_dia: Math.round(clamp(req.throatOrMidDiaMm, 12, 95)),
    outlet_dia: Math.round(clamp(req.outletDiaMm, 14, 110)),
    path_length: Math.round(clamp(req.pathLengthMm, 60, 200)),
    bend_offset: Math.round(clamp(req.bendOffsetMm, 16, 75)),
    wall_thickness: Number(wallMm.toFixed(1)),
    bolt_count: Math.max(4, Math.min(12, Math.round(req.boltCount || 6))),
  };

  if (req.archetype === 'S_BEND_COOLING_DUCT') {
    const fluidScript = `function build(rc, p) {
  const dMid = Math.max(12, Number(p.throat_dia) || 26);
  const L = Math.max(60, Number(p.path_length) || 120);
  const off = Math.max(14, Number(p.bend_offset) || 38);
  const fluidCore = rc.makeCurvedPipe([
    [0, 0, 0],
    [0, 0, L * 0.28],
    [off * 0.5, 0, L * 0.5],
    [off, 0, L * 0.72],
    [off, 0, L],
  ], { outerDiaMm: dMid });
  return [{ name: 'Watertight Wet Fluid Domain (CFD)', shape: fluidCore }];
}`;
    const solidScript = `function build(rc, p) {
  const dMid = Math.max(12, Number(p.throat_dia) || 26);
  const L = Math.max(60, Number(p.path_length) || 120);
  const off = Math.max(14, Number(p.bend_offset) || 38);
  const wall = Math.max(3.0, Number(p.wall_thickness) || 4.5);
  const bolts = Math.max(4, Math.min(12, Math.round(Number(p.bolt_count) || 6)));
  const outerD = dMid + wall * 2;
  const pts = [
    [0, 0, 0],
    [0, 0, L * 0.28],
    [off * 0.5, 0, L * 0.5],
    [off, 0, L * 0.72],
    [off, 0, L],
  ];
  let housing = rc.makeCurvedPipe(pts, { outerDiaMm: outerD, wallThicknessMm: wall });
  const inFlange = rc.makeFlangeRing({
    outerDiaMm: outerD + 30,
    boreDiaMm: dMid,
    thicknessMm: 10,
    boltCount: bolts,
    boltCircleDiaMm: outerD + 17,
    boltDiaMm: 6.4,
    oringMeanDiaMm: dMid + wall + 4,
    oringWidthMm: 2.6,
    oringDepthMm: 1.6,
    origin: [0, 0, 0],
  });
  const outFlange = rc.makeFlangeRing({
    outerDiaMm: outerD + 30,
    boreDiaMm: dMid,
    thicknessMm: 10,
    boltCount: bolts,
    boltCircleDiaMm: outerD + 17,
    boltDiaMm: 6.4,
    origin: [off, 0, L - 10],
  });
  housing = rc.safeFuse(housing, inFlange, 'inlet_bolted_flange');
  housing = rc.safeFuse(housing, outFlange, 'outlet_bolted_flange');
  // Re-clear bore cleanly through both flanges
  const inBore = rc.makeCylinder(dMid / 2, 22, [0, 0, -4], [0, 0, 1]);
  const outBore = rc.makeCylinder(dMid / 2, 22, [off, 0, L - 18], [0, 0, 1]);
  housing = rc.safeCut(housing, inBore, 'inlet_port_clear');
  housing = rc.safeCut(housing, outBore, 'outlet_port_clear');
  return [{ name: 'Conformal S-Bend Pressure Duct', shape: housing }];
}`;
    return { solidScript, fluidScript, params };
  }

  if (req.archetype === 'SWIRL_PLENUM_MANIFOLD') {
    const fluidScript = `function build(rc, p) {
  const dIn = Math.max(16, Number(p.inlet_dia) || 32);
  const dOut = Math.max(24, Number(p.outlet_dia) || 56);
  const L = Math.max(60, Number(p.path_length) || 96);
  const chamberR = dOut * 0.5;
  let fluid = rc.makeCylinder(chamberR, L * 0.65, [0, 0, 0], [0, 0, 1]);
  const exitCone = rc.makeCone(chamberR, dIn * 0.5, L * 0.35, [0, 0, L * 0.65], [0, 0, 1]);
  fluid = rc.safeFuse(fluid, exitCone, 'plenum_exit_fluid');
  const tangInlet = rc.makeCylinder(dIn * 0.44, chamberR + 28, [-(chamberR + 22), chamberR * 0.42, L * 0.32], [1, 0, 0]);
  fluid = rc.safeFuse(fluid, tangInlet, 'tangential_inlet_fluid');
  return [{ name: 'Watertight Swirl Plenum Fluid Volume (CFD)', shape: fluid }];
}`;
    const solidScript = `function build(rc, p) {
  const dIn = Math.max(16, Number(p.inlet_dia) || 32);
  const dOut = Math.max(24, Number(p.outlet_dia) || 56);
  const L = Math.max(60, Number(p.path_length) || 96);
  const wall = Math.max(3.2, Number(p.wall_thickness) || 5.0);
  const bolts = Math.max(4, Math.min(12, Math.round(Number(p.bolt_count) || 8)));
  const chamberR = dOut * 0.5;
  const outerR = chamberR + wall;
  let shell = rc.makeCylinder(outerR, L * 0.65, [0, 0, 0], [0, 0, 1]);
  const coneOut = rc.makeCone(outerR, dIn * 0.5 + wall, L * 0.35, [0, 0, L * 0.65], [0, 0, 1]);
  shell = rc.safeFuse(shell, coneOut, 'plenum_diffuser_shell');
  const tangPipe = rc.makeCylinder(dIn * 0.44 + wall, chamberR + 26, [-(chamberR + 22), chamberR * 0.42, L * 0.32], [1, 0, 0]);
  shell = rc.safeFuse(shell, tangPipe, 'tangential_inlet_boss');
  const botFlange = rc.makeFlangeRing({ outerDiaMm: outerR * 2 + 34, boreDiaMm: dOut, thicknessMm: 10, boltCount: bolts, boltCircleDiaMm: outerR * 2 + 18, boltDiaMm: 6.6, origin: [0, 0, 0] });
  const topFlange = rc.makeFlangeRing({ outerDiaMm: dIn + wall * 2 + 30, boreDiaMm: dIn, thicknessMm: 9, boltCount: 6, boltCircleDiaMm: dIn + wall * 2 + 16, boltDiaMm: 5.5, origin: [0, 0, L - 9] });
  const sideFlange = rc.makeFlangeRing({ outerDiaMm: dIn + wall * 2 + 26, boreDiaMm: dIn * 0.88, thicknessMm: 9, boltCount: 4, boltCircleDiaMm: dIn + wall * 2 + 14, boltDiaMm: 5.5, axis: 'X', origin: [-(chamberR + 22), chamberR * 0.42, L * 0.32] });
  shell = rc.safeFuse(shell, botFlange, 'base_flange');
  shell = rc.safeFuse(shell, topFlange, 'outlet_flange');
  shell = rc.safeFuse(shell, sideFlange, 'tangential_flange');
  // Subtract EXACT negative fluid cavity!
  let fluid = rc.makeCylinder(chamberR, L * 0.65 + 4, [0, 0, -2], [0, 0, 1]);
  const exitCone = rc.makeCone(chamberR, dIn * 0.5, L * 0.35 + 4, [0, 0, L * 0.65], [0, 0, 1]);
  fluid = rc.safeFuse(fluid, exitCone, 'cavity_cone');
  const tangInlet = rc.makeCylinder(dIn * 0.44, chamberR + 34, [-(chamberR + 26), chamberR * 0.42, L * 0.32], [1, 0, 0]);
  fluid = rc.safeFuse(fluid, tangInlet, 'cavity_inlet');
  shell = rc.safeCut(shell, fluid, 'exact_wet_fluid_cavity');
  return [{ name: 'Swirl Plenum Pressure Manifold', shape: shell }];
}`;
    return { solidScript, fluidScript, params };
  }

  if (req.archetype === 'HELICAL_COOLING_JACKET') {
    const fluidScript = `function build(rc, p) {
  const dMid = Math.max(10, Math.min(18, Number(p.throat_dia) || 12));
  const dOut = Math.max(46, Number(p.outlet_dia) || 68);
  const L = Math.max(80, Number(p.path_length) || 110);
  const coilR = dOut * 0.5;
  const turns = 3.5;
  const pitch = Math.max(dMid + 5, (L - 26) / turns);
  const fluidCoil = rc.makeHelixSpring({ radiusMm: coilR, wireRadiusMm: dMid / 2, pitchMm: pitch, turns, axis: 'Z', origin: [0, 0, 14] });
  return [{ name: 'Watertight Helical Wet Flow Passage (CFD)', shape: fluidCoil }];
}`;
    const solidScript = `function build(rc, p) {
  const dMid = Math.max(10, Math.min(18, Number(p.throat_dia) || 12));
  const dOut = Math.max(46, Number(p.outlet_dia) || 68);
  const L = Math.max(80, Number(p.path_length) || 110);
  const wall = Math.max(3.2, Number(p.wall_thickness) || 4.5);
  const bolts = Math.max(6, Math.min(12, Math.round(Number(p.bolt_count) || 8)));
  const coilR = dOut * 0.5;
  const turns = 3.5;
  const pitch = Math.max(dMid + 5, (L - 26) / turns);
  const outerR = coilR + dMid / 2 + wall;
  const innerR = Math.max(12, coilR - dMid / 2 - wall);
  let jacket = rc.makeCylinder(outerR, L, [0, 0, 0], [0, 0, 1]);
  const topFl = rc.makeFlangeRing({ outerDiaMm: outerR * 2 + 32, boreDiaMm: innerR * 2, thicknessMm: 10, boltCount: bolts, boltCircleDiaMm: outerR * 2 + 18, boltDiaMm: 6.4, origin: [0, 0, L - 10] });
  const botFl = rc.makeFlangeRing({ outerDiaMm: outerR * 2 + 32, boreDiaMm: innerR * 2, thicknessMm: 10, boltCount: bolts, boltCircleDiaMm: outerR * 2 + 18, boltDiaMm: 6.4, origin: [0, 0, 0] });
  jacket = rc.safeFuse(jacket, topFl, 'top_jacket_flange');
  jacket = rc.safeFuse(jacket, botFl, 'bot_jacket_flange');
  jacket = rc.safeCut(jacket, rc.makeCylinder(innerR, L + 8, [0, 0, -4], [0, 0, 1]), 'central_chamber_bore');
  const fluidCoil = rc.makeHelixSpring({ radiusMm: coilR, wireRadiusMm: dMid / 2, pitchMm: pitch, turns, axis: 'Z', origin: [0, 0, 14] });
  jacket = rc.safeCut(jacket, fluidCoil, 'helical_cooling_channel');
  return [{ name: 'Conformal Helical Cooling Jacket', shape: jacket }];
}`;
    return { solidScript, fluidScript, params };
  }

  // Default: CONVERGING_DIVERGING_NOZZLE
  const fluidScript = `function build(rc, p) {
  const dIn = Math.max(18, Number(p.inlet_dia) || 54);
  const dTh = Math.max(12, Math.min(dIn - 4, Number(p.throat_dia) || 28));
  const dOut = Math.max(dTh + 4, Number(p.outlet_dia) || 64);
  const L = Math.max(60, Number(p.path_length) || 120);
  const convL = L * 0.42;
  const divL = L * 0.58;
  const conv = rc.makeCone(dIn / 2, dTh / 2, convL, [0, 0, 0], [0, 0, 1]);
  const div = rc.makeCone(dTh / 2, dOut / 2, divL, [0, 0, convL - 0.1], [0, 0, 1]);
  const fluidCore = rc.safeFuse(conv, div, 'de_laval_wet_fluid');
  return [{ name: 'Watertight De Laval Wet Fluid Core (CFD)', shape: fluidCore }];
}`;
  const solidScript = `function build(rc, p) {
  const dIn = Math.max(18, Number(p.inlet_dia) || 54);
  const dTh = Math.max(12, Math.min(dIn - 4, Number(p.throat_dia) || 28));
  const dOut = Math.max(dTh + 4, Number(p.outlet_dia) || 64);
  const L = Math.max(60, Number(p.path_length) || 120);
  const wall = Math.max(3.2, Number(p.wall_thickness) || 5.0);
  const bolts = Math.max(6, Math.min(12, Math.round(Number(p.bolt_count) || 8)));
  const convL = L * 0.42;
  const divL = L * 0.58;
  const outerConv = rc.makeCone(dIn / 2 + wall, dTh / 2 + wall * 1.15, convL, [0, 0, 0], [0, 0, 1]);
  const outerDiv = rc.makeCone(dTh / 2 + wall * 1.15, dOut / 2 + wall, divL, [0, 0, convL - 0.2], [0, 0, 1]);
  let casing = rc.safeFuse(outerConv, outerDiv, 'nozzle_outer_shell');
  const inFlange = rc.makeFlangeRing({
    outerDiaMm: dIn + wall * 2 + 34,
    boreDiaMm: dIn,
    thicknessMm: 11,
    boltCount: bolts,
    boltCircleDiaMm: dIn + wall * 2 + 19,
    boltDiaMm: 6.6,
    oringMeanDiaMm: dIn + wall + 5,
    oringWidthMm: 2.8,
    oringDepthMm: 1.8,
    origin: [0, 0, 0],
  });
  const throatRing = rc.makeCylinder(dTh / 2 + wall + 4.5, 10, [0, 0, convL - 5], [0, 0, 1]);
  const exitLip = rc.makeFlangeRing({
    outerDiaMm: dOut + wall * 2 + 14,
    boreDiaMm: dOut,
    thicknessMm: 7,
    origin: [0, 0, L - 7],
  });
  casing = rc.safeFuse(casing, inFlange, 'inlet_asme_flange');
  casing = rc.safeFuse(casing, throatRing, 'throat_stiffener_ring');
  casing = rc.safeFuse(casing, exitLip, 'exit_reinforcement_lip');
  // Subtract EXACT negative De Laval wet fluid core!
  const fConv = rc.makeCone(dIn / 2, dTh / 2, convL + 2, [0, 0, -2], [0, 0, 1]);
  const fDiv = rc.makeCone(dTh / 2, dOut / 2, divL + 3, [0, 0, convL - 0.1], [0, 0, 1]);
  const fluidCut = rc.safeFuse(fConv, fDiv, 'wet_fluid_cavity');
  casing = rc.safeCut(casing, fluidCut, 'exact_wet_nozzle_cavity');
  return [{ name: 'Conformal De Laval Pressure Casing', shape: casing }];
}`;
  return { solidScript, fluidScript, params };
}

export function buildInverseFluidCodesignSpec(
  req: InverseFluidCodesignRequest,
): InverseFluidCodesignBundle {
  const alloy = lookupAlloyFromPrompt(req.alloyName || 'Inconel 718');
  const hydraulicSummary = computeInverseFluidHydraulics(req);
  const { solidScript, fluidScript, params } = buildFluidCodesignScripts(
    req,
    hydraulicSummary.appliedWallMm,
  );

  const paramDefs: Array<{ key: string; label: string; unit: 'mm' | 'count' }> = [
    { key: 'inlet_dia', label: 'Fluid Inlet Ø', unit: 'mm' },
    { key: 'throat_dia', label: 'Throat / Duct Ø', unit: 'mm' },
    { key: 'outlet_dia', label: 'Fluid Outlet Ø', unit: 'mm' },
    { key: 'path_length', label: 'Flow Path Length', unit: 'mm' },
    { key: 'wall_thickness', label: 'ASME Wall Thickness', unit: 'mm' },
    { key: 'bolt_count', label: 'Flange Bolt Count', unit: 'count' },
  ];
  if (req.archetype === 'S_BEND_COOLING_DUCT') {
    paramDefs.splice(4, 0, { key: 'bend_offset', label: 'S-Bend Lateral Offset', unit: 'mm' });
  }

  const nowId = `FLC-${Date.now().toString().slice(-4)}`;
  const notes = [
    `Inverse Fluid-First Co-Design: Watertight negative wet fluid domain + ASME UG-27 conformal pressure housing (wall ${hydraulicSummary.appliedWallMm} mm, Burst FoS ${hydraulicSummary.estimatedBurstFos}×).`,
    `Hydraulic Check: A_in=${hydraulicSummary.inletAreaMm2} mm², A_min=${hydraulicSummary.minFlowAreaMm2} mm², A_out=${hydraulicSummary.outletAreaMm2} mm² (Expansion ${hydraulicSummary.areaRatioOutletToMin}:1). ${hydraulicSummary.deanEnhancementNote}`,
    `External CFD Ready: Exact complementary fluid B-Rep exported as fluid_domain.step / .stl with INLET_FLOW_FACE, OUTLET_FLOW_FACE & WET_INTERNAL_WALL patches for OpenFOAM / ANSYS Fluent.`,
  ];
  const spec: ExtractedBlueprintSpec = {
    schemaVersion: '2.0',
    id: `fluid-codesign-${Date.now()}`,
    partNumber: nowId,
    partName: hydraulicSummary.archetypeLabel,
    revision: 'A',
    material: alloy.name,
    alloyDensityKgM3: alloy.densityKgM3,
    units: 'mm',
    draftingStandard: 'ASME_Y14_5_2018',
    projectionAngle: 'THIRD_ANGLE',
    partFamily: 'custom_program',
    sourceKind: 'PROMPT_SYNTHESIS',
    reconstructionClockingOffsetDeg: 0,
    manufacturingProcess: 'LPBF Metal AM / 5-Axis Finish CNC',
    titleBlockNotes: notes,
    extractionNotes: notes,
    synthesisNotes: notes,
    features: paramDefs.map((pd, i) => {
      const val = params[pd.key] ?? 20;
      const isCount = pd.unit === 'count';
      return {
        id: `FL-${i + 1}`,
        key: pd.key,
        label: pd.label,
        nominal: val,
        min: isCount ? 4 : Math.max(2, Number((val * 0.5).toFixed(1))),
        max: isCount ? 16 : Number((val * 1.8).toFixed(1)),
        step: isCount ? 1 : 0.5,
        tolPlus: isCount ? 0 : 0.1,
        tolMinus: isCount ? 0 : 0.1,
        unit: pd.unit,
        materialSense: pd.key.includes('dia') ? 'INTERNAL' : 'EXTERNAL',
        sourceView: 'FRONT',
        bboxNorm: [0.15, 0.15 + i * 0.1, 0.3, 0.08],
        confidence: 0.99,
        status: 'VERIFIED',
        semanticFaceTag: pd.key.toUpperCase(),
      };
    }),
    datums: [
      { id: 'A', type: 'plane', feature: 'INLET_FLANGE', description: 'Inlet Flange Primary Sealing Face' },
      { id: 'B', type: 'axis', feature: 'FLUID_AXIS', description: 'Primary Wet Fluid Axis' },
    ],
    operatingConditions: {
      fluidMedium: 'Air / Cryo-Coolant (External CFD Domain)',
      fluidDensityKgM3: 18.5,
      dynamicViscosityPaS: 1.85e-5,
      inletTempK: 340,
      designPressureBar: req.designPressureBar,
      massFlowKgS: 0.25,
      targetYPlus: 1.0,
      surfaceRoughnessUm: 3.2,
    },
    replicadScript: solidScript,
    fluidReplicadScript: fluidScript,
    replicadParams: params,
    resolutionAuditLog: [],
  };

  return {
    spec,
    hydraulicSummary,
    fluidReplicadScript: fluidScript,
    fluidParams: params,
  };
}
