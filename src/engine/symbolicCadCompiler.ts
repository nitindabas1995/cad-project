import {
  extractGeometricContract,
  normalizeEngineeringUnits,
  verifyShapeAgainstContract,
  type BrepProofReport,
  type ContractHoleReq,
  type ContractSlotReq,
  type GeometricContract,
} from './brepProofVerifier';
import type { CadAgentDesignPlan, CadAgentParamDef } from './cadAgentSession';
import { computeSheetMetalFlatPattern } from './engineeringStandards';
import { executeReplicadSandbox } from './replicadSandbox';
import { solveTangentLinkProfile } from './sketchConstraintSolver';
import type { ExtractedBlueprintSpec } from './types';

export interface SymbolicCadCompileResult {
  eligible: boolean;
  verified: boolean;
  reason?: string;
  contract: GeometricContract;
  plan?: CadAgentDesignPlan;
  script?: string;
  params?: Record<string, number>;
  proof?: BrepProofReport;
  equationsSolved: string[];
}

/**
 * Patterns indicating sculptural, aerodynamic, organic, fluid-machinery, gear, truss,
 * or multi-body designs that MUST route to the Stateful Multi-Turn CAD Agent or specialized
 * equation compilers instead of the compositional mechanical fast-path.
 */
const COMPLEX_AGENT_ONLY_RE =
  /\b(loft(?:ed)?|airfoil|aerodynamic|ergonomic|wedge|louver|louvre|truss|lattice|dovetail|snap[-\s]?clip|c[-\s]?clip|impeller|turbine|nozzle|laval|manifold|volute|helical|helix|thread(?:ed)?|gear|pinion|involute|regen(?:erative)?|cooling\s*channel|heat\s*exchanger|swirler|injector|vane|blade|propeller|conformal|organic|sculpt(?:ed)?|curved\s*profile|tapered\s*profile|multi[-\s]?body|separate\s*bodies|non[-\s]?intersecting|assembly|hinge|clamp|enclosure\s*with\s*lid|tpu\s*groove|silicone\s*pad|exhaust\s*relief|sweep|swept|revolve\s*spline|nurbs)\b/i;

function detectMaterialFromPrompt(lower: string): { material: string; density: number } {
  if (/ti[- ]?6|titanium/i.test(lower)) return { material: 'Ti-6Al-4V (AMS 4928)', density: 4430 };
  if (/7075/i.test(lower)) return { material: 'Al 7075-T6 (AMS 4045)', density: 2810 };
  if (/al\s?6061|aluminum|aluminium/i.test(lower)) return { material: 'Al 6061-T6 (AMS 4027)', density: 2700 };
  if (/316l|304|stainless|ss316/i.test(lower)) return { material: '316L Stainless Steel (AMS 5653)', density: 8000 };
  if (/brass|c360/i.test(lower)) return { material: 'C36000 Free-Machining Brass', density: 8500 };
  if (/copper/i.test(lower)) return { material: 'C11000 Electrolytic Copper', density: 8960 };
  if (/delrin|acetal|pom/i.test(lower)) return { material: 'Acetal Copolymer (Delrin)', density: 1410 };
  if (/petg|pla|abs|nylon|pa12/i.test(lower)) return { material: 'PETG-CF Engineering Polymer', density: 1320 };
  if (/steel|4140|1018|mild\s*steel/i.test(lower)) return { material: 'AISI 1018 / 4140 Steel', density: 7850 };
  return { material: 'Al 6061-T6 (AMS 4027)', density: 2700 };
}

/**
 * Checks whether a natural-language mechanical prompt is 100% faithfully representable
 * by the v6.0 Compositional Neuro-Symbolic CAD Compiler without dropping ANY requested feature.
 */
export function analyzeSymbolicEligibility(
  prompt: string,
  contract: GeometricContract,
): { eligible: boolean; reason?: string } {
  const lower = contract.normalizedPrompt.toLowerCase();
  if (!prompt.trim() || prompt.trim().length > 1100) {
    return { eligible: false, reason: 'Prompt length outside symbolic fast-path scope.' };
  }
  if (contract.expectedBodyCount > 1) {
    return { eligible: false, reason: 'Multi-body assembly requires incremental CAD agent.' };
  }
  if (COMPLEX_AGENT_ONLY_RE.test(lower)) {
    return { eligible: false, reason: 'Contains sculptural/conformal/fluid/complex features for CAD Agent.' };
  }

  // Reject genuinely unmodeled specialized features (o-ring grooves, angled/slanted planes, internal threads)
  if (/\b(o[-\s]?ring|retaining\s*ring\s*groove|snap\s*ring\s*groove|slanted|oblique\s*face|compound\s*angle)\b/i.test(lower)) {
    return { eligible: false, reason: 'Contains specialized angled/groove feature requiring CAD Agent.' };
  }

  switch (contract.baseKind) {
    case 'RECT_PLATE':
      if (!contract.envelope.lengthMm || !contract.envelope.widthMm || !contract.envelope.thicknessMm) {
        return { eligible: false, reason: 'Plate missing explicit L×W×T dimensions.' };
      }
      return { eligible: true };

    case 'CYLINDER_FLANGE':
    case 'HOLLOW_TUBE':
      if (!contract.envelope.outerDiameterMm || !contract.envelope.thicknessMm) {
        return { eligible: false, reason: 'Flange/disc/tube missing explicit OD and thickness/length.' };
      }
      return { eligible: true };

    case 'STEPPED_SHAFT':
      if (!contract.shaftSections || contract.shaftSections.length < 2) {
        return { eligible: false, reason: 'Stepped shaft requires at least 2 explicit diameter × length sections.' };
      }
      return { eligible: true };

    case 'L_BRACKET':
      if (
        (!contract.envelope.legAMm && !contract.envelope.lengthMm) ||
        !contract.envelope.widthMm ||
        !contract.envelope.thicknessMm
      ) {
        return { eligible: false, reason: 'L-bracket missing explicit leg, width, or thickness dimensions.' };
      }
      return { eligible: true };

    case 'HOLLOW_ENCLOSURE':
      if (!contract.envelope.lengthMm || !contract.envelope.widthMm || !contract.envelope.heightMm) {
        return { eligible: false, reason: 'Hollow enclosure missing explicit L×W×H dimensions.' };
      }
      return { eligible: true };

    case 'HEATSINK':
      if (!contract.envelope.lengthMm || !contract.envelope.widthMm || !contract.fins) {
        return { eligible: false, reason: 'Heatsink missing explicit base dimensions or fin count.' };
      }
      return { eligible: true };

    case 'HEX_PRISM':
      if (!contract.envelope.acrossFlatsMm || !contract.envelope.thicknessMm) {
        return { eligible: false, reason: 'Hexagonal prism missing across-flats or height dimension.' };
      }
      return { eligible: true };

    case 'PILLOW_BLOCK':
      if (!contract.envelope.lengthMm || !contract.envelope.widthMm) {
        return { eligible: false, reason: 'Pillow block missing base length/width dimensions.' };
      }
      return { eligible: true };

    case 'TANGENT_LINK':
      if (!contract.tangentLink) {
        return { eligible: false, reason: 'Tangent link missing hub diameters or center distance.' };
      }
      return { eligible: true };

    case 'SHEET_METAL':
      if (!contract.sheetMetal) {
        return { eligible: false, reason: 'Sheet-metal part missing profile dimensions.' };
      }
      return { eligible: true };

    default:
      return { eligible: false, reason: 'Base geometry class requires Stateful CAD Agent.' };
  }
}

interface ParamAccumulator {
  params: Record<string, number>;
  paramDefs: CadAgentParamDef[];
  checklist: string[];
  equationsSolved: string[];
  addParam: (key: string, label: string, nominal: number, unit?: 'mm' | 'deg' | 'count') => void;
}

function createParamAccumulator(): ParamAccumulator {
  const params: Record<string, number> = {};
  const paramDefs: CadAgentParamDef[] = [];
  const checklist: string[] = [];
  const equationsSolved: string[] = [];
  const addParam = (key: string, label: string, nominal: number, unit: 'mm' | 'deg' | 'count' = 'mm') => {
    if (!(key in params)) {
      params[key] = nominal;
      paramDefs.push({ key, label, nominal, unit });
    }
  };
  return { params, paramDefs, checklist, equationsSolved, addParam };
}

/**
 * Emits composable Replicad JS statements for any hole requirement:
 * CORNER_INSET, BOLT_CIRCLE (with live bolt_count slider!), GRID, CENTER, COORDS,
 * plus optional Counterbores (Øcb × depth) and Countersinks (conical chamfer).
 */
function emitHoleFeatureLines(
  lines: string[],
  holes: ContractHoleReq[],
  acc: ParamAccumulator,
  ctx: {
    topZExpr: string;
    totalHeightExpr: string;
    baseLenExpr?: string;
    baseWidExpr?: string;
  },
): void {
  const nonCenterCount = holes.filter((h) => h.placement !== 'CENTER').length;
  let nonCenterIdx = 0;

  holes.forEach((h, hIdx) => {
    const isCenter = h.placement === 'CENTER';
    const suffix = !isCenter && nonCenterCount > 1 ? `_${++nonCenterIdx}` : '';
    const diaKey = isCenter ? 'center_bore_dia' : `hole_diameter${suffix}`;
    const diaLabel = isCenter
      ? 'Central Bore Diameter'
      : h.placement === 'CORNER_INSET'
        ? 'Corner Hole Diameter'
        : h.placement === 'BOLT_CIRCLE'
          ? 'Bolt Hole Diameter'
          : h.placement === 'GRID'
            ? 'Grid Hole Diameter'
            : `Hole${suffix ? ` #${nonCenterIdx}` : ''} Diameter`;

    acc.addParam(diaKey, diaLabel, h.diameterMm, 'mm');

    const zStartExpr = h.through ? '-2' : `(${ctx.topZExpr}) - ${h.depthMm ?? 10}`;
    const cutDepthExpr = h.through ? `(${ctx.totalHeightExpr}) + 4` : `${(h.depthMm ?? 10) + 2}`;

    // Optional counterbore / countersink parameters
    let cbDiaKey: string | undefined;
    let cbDepthKey: string | undefined;
    if (h.counterboreDiaMm && h.counterboreDiaMm > h.diameterMm) {
      const cbDepth = h.counterboreDepthMm ?? Number(Math.max(2, h.diameterMm * 0.6).toFixed(1));
      cbDiaKey = isCenter ? 'center_cbore_dia' : `counterbore_dia${suffix}`;
      cbDepthKey = isCenter ? 'center_cbore_depth' : `counterbore_depth${suffix}`;
      acc.addParam(cbDiaKey, `${isCenter ? 'Central ' : ''}Counterbore Diameter`, h.counterboreDiaMm, 'mm');
      acc.addParam(cbDepthKey, `${isCenter ? 'Central ' : ''}Counterbore Depth`, cbDepth, 'mm');
    }

    let csDiaKey: string | undefined;
    if (h.countersinkDiaMm && h.countersinkDiaMm > h.diameterMm) {
      csDiaKey = isCenter ? 'center_csink_dia' : `countersink_dia${suffix}`;
      acc.addParam(csDiaKey, `${isCenter ? 'Central ' : ''}Countersink Diameter`, h.countersinkDiaMm, 'mm');
    }

    const emitSingleHoleCut = (cxExpr: string, cyExpr: string, tagExpr: string) => {
      lines.push(
        `    part = rc.safeCut(part, rc.makeCylinder(dH${hIdx} / 2, ${cutDepthExpr}, [${cxExpr}, ${cyExpr}, ${zStartExpr}], [0, 0, 1]), ${tagExpr});`,
      );
      if (cbDiaKey && cbDepthKey) {
        lines.push(
          `    const cbD${hIdx} = Number.isFinite(params.${cbDiaKey}) ? params.${cbDiaKey} : ${h.counterboreDiaMm};`,
          `    const cbH${hIdx} = Number.isFinite(params.${cbDepthKey}) ? params.${cbDepthKey} : ${h.counterboreDepthMm ?? Number(Math.max(2, h.diameterMm * 0.6).toFixed(1))};`,
          `    part = rc.safeCut(part, rc.makeCylinder(cbD${hIdx} / 2, cbH${hIdx} + 2, [${cxExpr}, ${cyExpr}, (${ctx.topZExpr}) - cbH${hIdx}], [0, 0, 1]), ${tagExpr} + '_cbore');`,
        );
      }
      if (csDiaKey) {
        const halfAngRad = (((h.countersinkAngleDeg ?? 90) / 2) * Math.PI) / 180;
        const tanHalf = Number(Math.tan(halfAngRad).toFixed(4));
        lines.push(
          `    const csD${hIdx} = Number.isFinite(params.${csDiaKey}) ? params.${csDiaKey} : ${h.countersinkDiaMm};`,
          `    const csH${hIdx} = Math.max(0.5, (csD${hIdx} - dH${hIdx}) / (2 * ${tanHalf}));`,
          `    part = rc.safeCut(part, rc.makeCone(dH${hIdx} / 2, csD${hIdx} / 2 + 0.5, csH${hIdx} + 0.5, [${cxExpr}, ${cyExpr}, (${ctx.topZExpr}) - csH${hIdx}], [0, 0, 1]), ${tagExpr} + '_csink');`,
        );
      }
    };

    if (h.placement === 'CORNER_INSET' && ctx.baseLenExpr && ctx.baseWidExpr) {
      const insetVal = h.insetMm ?? 10;
      const insetKey = `corner_inset${suffix}`;
      acc.addParam(insetKey, 'Corner Hole Inset', insetVal, 'mm');
      acc.checklist.push(
        `${h.count}× Ø${h.diameterMm} mm ${h.through ? 'through-' : 'blind '}holes inset ${insetVal} mm from each corner${cbDiaKey ? ` (counterbored Ø${h.counterboreDiaMm}×${h.counterboreDepthMm ?? 4} mm)` : ''}`,
      );
      acc.equationsSolved.push(
        `Corner Holes: ${h.count}× Ø${h.diameterMm} mm at x = ±(L/2 − ${insetVal}), y = ±(W/2 − ${insetVal})`,
      );
      lines.push(
        '',
        `  // ${h.label}`,
        `  const dH${hIdx} = Number.isFinite(params.${diaKey}) ? params.${diaKey} : ${h.diameterMm};`,
        `  const inset${hIdx} = Number.isFinite(params.${insetKey}) ? params.${insetKey} : ${insetVal};`,
        `  const hx${hIdx} = Math.max(dH${hIdx}, (${ctx.baseLenExpr}) / 2 - inset${hIdx});`,
        `  const hy${hIdx} = Math.max(dH${hIdx}, (${ctx.baseWidExpr}) / 2 - inset${hIdx});`,
        `  const cornerCoords${hIdx} = [`,
        `    [hx${hIdx}, hy${hIdx}],`,
        `    [-hx${hIdx}, hy${hIdx}],`,
        `    [-hx${hIdx}, -hy${hIdx}],`,
        `    [hx${hIdx}, -hy${hIdx}],`,
        '  ];',
        `  for (let i = 0; i < cornerCoords${hIdx}.length; i++) {`,
        `    const [cx, cy] = cornerCoords${hIdx}[i];`,
      );
      emitSingleHoleCut('cx', 'cy', `'corner_hole_' + (i + 1)`);
      lines.push('  }');
    } else if (h.placement === 'BOLT_CIRCLE' && h.bcdMm) {
      const bcdKey = `bolt_circle_dia${suffix}`;
      const cntKey = `bolt_count${suffix}`;
      acc.addParam(bcdKey, 'Bolt Circle Diameter (PCD)', h.bcdMm, 'mm');
      acc.addParam(cntKey, 'Bolt Hole Count', h.count, 'count');
      const startDeg = h.startAngleDeg ?? 0;
      const stepDeg = Number((360 / h.count).toFixed(2));
      acc.checklist.push(
        `${h.count}× Ø${h.diameterMm} mm ${h.through ? 'through-' : 'blind '}bolt holes equally spaced (${stepDeg}°) on Ø${h.bcdMm} mm PCD${cbDiaKey ? ` with Ø${h.counterboreDiaMm}×${h.counterboreDepthMm ?? 4} mm counterbore` : ''}`,
      );
      acc.equationsSolved.push(
        `Bolt Circle: ${h.count}× Ø${h.diameterMm} mm on Ø${h.bcdMm} mm PCD (r = ${(h.bcdMm / 2).toFixed(1)} mm, Δθ = ${stepDeg}°)`,
      );
      lines.push(
        '',
        `  // ${h.label}`,
        `  const dH${hIdx} = Number.isFinite(params.${diaKey}) ? params.${diaKey} : ${h.diameterMm};`,
        `  const bcd${hIdx} = Number.isFinite(params.${bcdKey}) ? params.${bcdKey} : ${h.bcdMm};`,
        `  const nBolt${hIdx} = Math.max(2, Math.min(36, Math.round(Number.isFinite(params.${cntKey}) ? params.${cntKey} : ${h.count})));`,
        `  const rPcd${hIdx} = bcd${hIdx} / 2;`,
        `  for (let i = 0; i < nBolt${hIdx}; i++) {`,
        `    const ang = ((${startDeg} + (360 * i) / nBolt${hIdx}) * Math.PI) / 180;`,
        `    const cx = rPcd${hIdx} * Math.cos(ang);`,
        `    const cy = rPcd${hIdx} * Math.sin(ang);`,
      );
      emitSingleHoleCut('cx', 'cy', `'pcd_hole_' + (i + 1)`);
      lines.push('  }');
    } else if (h.placement === 'GRID' && h.gridCols && h.gridRows) {
      const pxKey = `grid_pitch_x${suffix}`;
      const pyKey = `grid_pitch_y${suffix}`;
      acc.addParam(pxKey, 'Grid Pitch X', h.pitchXMm ?? 20, 'mm');
      acc.addParam(pyKey, 'Grid Pitch Y', h.pitchYMm ?? 20, 'mm');
      acc.checklist.push(
        `${h.gridCols}×${h.gridRows} grid of Ø${h.diameterMm} mm holes (pitch ${h.pitchXMm}×${h.pitchYMm} mm)`,
      );
      acc.equationsSolved.push(
        `Hole Grid: ${h.gridCols}×${h.gridRows} (${h.count}× Ø${h.diameterMm} mm) at ${h.pitchXMm}×${h.pitchYMm} mm spacing`,
      );
      lines.push(
        '',
        `  // ${h.label}`,
        `  const dH${hIdx} = Number.isFinite(params.${diaKey}) ? params.${diaKey} : ${h.diameterMm};`,
        `  const px${hIdx} = Number.isFinite(params.${pxKey}) ? params.${pxKey} : ${h.pitchXMm ?? 20};`,
        `  const py${hIdx} = Number.isFinite(params.${pyKey}) ? params.${pyKey} : ${h.pitchYMm ?? 20};`,
        `  let gIdx${hIdx} = 0;`,
        `  for (let ix = 0; ix < ${h.gridCols}; ix++) {`,
        `    for (let iy = 0; iy < ${h.gridRows}; iy++) {`,
        `      gIdx${hIdx}++;`,
        `      const cx = (ix - (${h.gridCols} - 1) / 2) * px${hIdx};`,
        `      const cy = (iy - (${h.gridRows} - 1) / 2) * py${hIdx};`,
      );
      emitSingleHoleCut('cx', 'cy', `'grid_hole_' + gIdx${hIdx}`);
      lines.push('    }', '  }');
    } else if (h.placement === 'CENTER') {
      acc.checklist.push(`Central Ø${h.diameterMm} mm ${h.through ? 'through-' : 'blind '}bore at (0, 0)`);
      acc.equationsSolved.push(`Central Bore: Ø${h.diameterMm} mm at (0, 0)`);
      lines.push(
        '',
        `  // ${h.label}`,
        `  const dH${hIdx} = Number.isFinite(params.${diaKey}) ? params.${diaKey} : ${h.diameterMm};`,
        '  {',
      );
      emitSingleHoleCut('0', '0', `'center_bore'`);
      lines.push('  }');
    } else if (h.expectedCentersXY && h.expectedCentersXY.length > 0) {
      acc.checklist.push(`${h.count}× Ø${h.diameterMm} mm holes at specified coordinates`);
      lines.push(
        '',
        `  // ${h.label}`,
        `  const dH${hIdx} = Number.isFinite(params.${diaKey}) ? params.${diaKey} : ${h.diameterMm};`,
        `  const pts${hIdx} = ${JSON.stringify(h.expectedCentersXY)};`,
        `  for (let i = 0; i < pts${hIdx}.length; i++) {`,
        `    const [cx, cy] = pts${hIdx}[i];`,
      );
      emitSingleHoleCut('cx', 'cy', `'hole_' + (i + 1)`);
      lines.push('  }');
    }
  });
}

function emitSlotFeatureLines(
  lines: string[],
  slots: ContractSlotReq[],
  acc: ParamAccumulator,
  ctx: { topZExpr: string; totalHeightExpr: string },
): void {
  slots.forEach((s, sIdx) => {
    const suffix = slots.length > 1 ? `_${sIdx + 1}` : '';
    const lenKey = `slot_length${suffix}`;
    const widKey = `slot_width${suffix}`;
    const slotPrefix = s.kind === 'RECT_POCKET' ? 'Pocket' : s.roundedEnds ? 'Stadium Slot' : 'Center Slot';
    acc.addParam(lenKey, `${slotPrefix} Length`, s.lengthMm, 'mm');
    acc.addParam(widKey, `${slotPrefix} Width`, s.widthMm, 'mm');

    const zStartExpr = s.through ? '-2' : `(${ctx.topZExpr}) - ${s.depthMm ?? 4}`;
    const zEndExpr = `(${ctx.topZExpr}) + 2`;
    const cutHExpr = s.through ? `(${ctx.totalHeightExpr}) + 4` : `${(s.depthMm ?? 4) + 2}`;
    const [cx, cy] = s.centerXY;
    const sxExpr = s.axisAlong === 'Y' ? `sW${sIdx}` : `sL${sIdx}`;
    const syExpr = s.axisAlong === 'Y' ? `sL${sIdx}` : `sW${sIdx}`;

    acc.checklist.push(
      `${s.roundedEnds ? 'Rounded/stadium' : 'Rectangular'} ${s.through ? 'through-slot' : `pocket (${s.depthMm} mm deep)`} ${s.lengthMm} × ${s.widthMm} mm at (${cx}, ${cy})`,
    );
    acc.equationsSolved.push(
      `${slotPrefix}: ${s.lengthMm} × ${s.widthMm} mm ${s.roundedEnds ? 'stadium' : 'rectangular'} ${s.through ? 'through-cut' : `${s.depthMm} mm pocket`} at (${cx}, ${cy})`,
    );

    lines.push(
      '',
      `  // ${s.label}`,
      `  const sL${sIdx} = Number.isFinite(params.${lenKey}) ? params.${lenKey} : ${s.lengthMm};`,
      `  const sW${sIdx} = Number.isFinite(params.${widKey}) ? params.${widKey} : ${s.widthMm};`,
    );
    if (s.roundedEnds) {
      lines.push(
        `  const slotRadius${sIdx} = Math.min(${sxExpr}, ${syExpr}) / 2 - 0.01;`,
        `  const slotTool${sIdx} = rc.drawRoundedRectangle(${sxExpr}, ${syExpr}, slotRadius${sIdx}).translate(${cx}, ${cy}).sketchOnPlane("XY", ${zStartExpr}).extrude(${cutHExpr});`,
        `  part = rc.safeCut(part, slotTool${sIdx}, 'slot_${sIdx + 1}');`,
      );
    } else {
      lines.push(
        `  const slotTool${sIdx} = rc.makeBoxAt(${cx} - (${sxExpr}) / 2, ${cx} + (${sxExpr}) / 2, ${cy} - (${syExpr}) / 2, ${cy} + (${syExpr}) / 2, ${zStartExpr}, ${zEndExpr});`,
        `  part = rc.safeCut(part, slotTool${sIdx}, 'slot_${sIdx + 1}');`,
      );
    }
  });
}

function emitKeywayLines(
  lines: string[],
  contract: GeometricContract,
  acc: ParamAccumulator,
  boreDiaExpr: string,
  heightExpr: string,
): void {
  if (!contract.keyway) return;
  const kwW = contract.keyway.widthMm;
  const kwD = contract.keyway.depthMm;
  acc.addParam('keyway_width', 'Keyway Width', kwW, 'mm');
  acc.addParam('keyway_depth', 'Keyway Depth', kwD, 'mm');
  acc.checklist.push(`Internal keyway ${kwW} mm wide × ${kwD} mm deep`);
  acc.equationsSolved.push(`Keyway: ${kwW} × ${kwD} mm radial slot on central bore`);
  lines.push(
    '',
    '  // Internal Keyway Slot',
    `  const kwW = Number.isFinite(params.keyway_width) ? params.keyway_width : ${kwW};`,
    `  const kwD = Number.isFinite(params.keyway_depth) ? params.keyway_depth : ${kwD};`,
    `  const kwTool = rc.makeBoxAt(-kwW / 2, kwW / 2, 0, (${boreDiaExpr}) / 2 + kwD, -2, (${heightExpr}) + 2);`,
    `  part = rc.safeCut(part, kwTool, 'keyway_slot');`,
  );
}

/**
 * Synthesizes a clean, live-parametric OpenCASCADE 8.0 Replicad JS script directly from
 * a formal GeometricContract across 9 mechanical CAD families, executes it inside live OCCT 8.0,
 * and proves 100% geometric fidelity via the OCCT B-Rep Formal Proof Engine before certifying it.
 */
export function compileSymbolicCad(prompt: string, fileName?: string): SymbolicCadCompileResult {
  const contract = extractGeometricContract(prompt);
  const elig = analyzeSymbolicEligibility(prompt, contract);
  if (!elig.eligible) {
    return {
      eligible: false,
      verified: false,
      reason: elig.reason,
      contract,
      equationsSolved: [],
    };
  }

  const lower = `${contract.normalizedPrompt} ${fileName ?? ''}`.toLowerCase();
  const { material, density } = detectMaterialFromPrompt(lower);
  const acc = createParamAccumulator();

  let script = '';
  let partNumber = 'SYMB-001';
  let partName = 'Parametric Machined Component';
  let geometryClass = 'MACHINED_PLATE';

  // ---------------------------------------------------------------------------
  // FAMILY 1: RECTANGULAR BASE PLATE / BLOCK / MOUNTING PANEL
  // ---------------------------------------------------------------------------
  if (contract.baseKind === 'RECT_PLATE') {
    const L = contract.envelope.lengthMm!;
    const W = contract.envelope.widthMm!;
    const T = contract.envelope.thicknessMm!;
    acc.addParam('plate_length', 'Plate Length (X)', L, 'mm');
    acc.addParam('plate_width', 'Plate Width (Y)', W, 'mm');
    acc.addParam('plate_thickness', 'Plate Thickness (Z)', T, 'mm');

    partNumber = `PLT-${Math.round(L)}X${Math.round(W)}X${Math.round(T)}`;
    partName = contract.isoBearing
      ? `ISO ${contract.isoBearing.code} Bearing Mounting Plate (${L}×${W}×${T} mm)`
      : `Precision Base Plate (${L}×${W}×${T} mm)`;
    geometryClass = 'PRECISION_BASE_PLATE';
    acc.checklist.push(`Flat rectangular plate ${L} × ${W} × ${T} mm centered on XY (Z ∈ [0..${T}])`);
    acc.equationsSolved.push(`Outer Envelope: ${L} × ${W} × ${T} mm (Gross Volume ${((L * W * T) / 1000).toFixed(2)} cm³)`);
    if (contract.isoBearing) {
      const b = contract.isoBearing;
      const h7Str = `H7 (+${b.housingH7UpperMm.toFixed(3)}/0)`;
      const k6Str = `k6 (+${b.shaftK6UpperMm.toFixed(3)}/+${b.shaftK6LowerMm.toFixed(3)})`;
      acc.checklist.push(
        `ISO 15 Bearing ${b.code} housing seat Ø${b.outerDiameterMm} ${h7Str} (shaft Ø${b.boreMm} ${k6Str})`,
      );
      acc.equationsSolved.push(
        `ISO 286 Fit (${b.code}): Bore Ø${b.outerDiameterMm} ${h7Str}, Width ${b.widthMm} mm`,
      );
    }

    const lines: string[] = [
      'function build(rc, params) {',
      `  const L = Number.isFinite(params.plate_length) ? params.plate_length : ${L};`,
      `  const W = Number.isFinite(params.plate_width) ? params.plate_width : ${W};`,
      `  const T = Number.isFinite(params.plate_thickness) ? params.plate_thickness : ${T};`,
      '',
    ];

    if (contract.cornerFilletMm && contract.cornerFilletMm > 0) {
      acc.addParam('corner_fillet', 'Corner Fillet Radius', contract.cornerFilletMm, 'mm');
      lines.push(
        `  const rCorner = Math.min(Number.isFinite(params.corner_fillet) ? params.corner_fillet : ${contract.cornerFilletMm}, Math.min(L, W) * 0.45);`,
        '  let part = rc.drawRoundedRectangle(L, W, rCorner).sketchOnPlane("XY", 0).extrude(T);',
      );
      acc.checklist.push(`Outer corner fillets R${contract.cornerFilletMm} mm`);
      acc.equationsSolved.push(`Corner Fillets: 4× R${contract.cornerFilletMm} mm`);
    } else {
      lines.push('  let part = rc.makeBoxAt(-L / 2, L / 2, -W / 2, W / 2, 0, T);');
    }

    // Optional raised bosses before drilling holes
    contract.bosses.forEach((b, bIdx) => {
      const bDiaKey = `boss_dia_${bIdx + 1}`;
      const bHKey = `boss_height_${bIdx + 1}`;
      acc.addParam(bDiaKey, `${b.label} Dia`, b.diameterMm, 'mm');
      acc.addParam(bHKey, `${b.label} Height`, b.heightMm, 'mm');
      acc.checklist.push(`${b.label} (Ø${b.diameterMm} × ${b.heightMm} mm)`);
      if (b.placement === 'CENTER') {
        lines.push(
          `  const bD${bIdx} = Number.isFinite(params.${bDiaKey}) ? params.${bDiaKey} : ${b.diameterMm};`,
          `  const bH${bIdx} = Number.isFinite(params.${bHKey}) ? params.${bHKey} : ${b.heightMm};`,
          `  part = rc.safeFuse(part, rc.makeCylinder(bD${bIdx} / 2, bH${bIdx} + 0.5, [0, 0, T - 0.5], [0, 0, 1]), 'center_boss');`,
        );
      }
    });

    if (contract.edgeChamferMm && contract.edgeChamferMm > 0) {
      acc.addParam('edge_chamfer', 'Edge Chamfer', contract.edgeChamferMm, 'mm');
      lines.push(
        `  const ch = Number.isFinite(params.edge_chamfer) ? params.edge_chamfer : ${contract.edgeChamferMm};`,
        '  part = rc.safeChamfer(part, ch, "TOP_PERIMETER", "edge_chamfer");',
      );
      acc.checklist.push(`Top perimeter chamfer ${contract.edgeChamferMm}×45°`);
    }

    const totalHExpr = contract.bosses.length > 0 ? `T + ${Math.max(...contract.bosses.map((b) => b.heightMm))}` : 'T';
    emitHoleFeatureLines(lines, contract.holes, acc, {
      topZExpr: 'T',
      totalHeightExpr: totalHExpr,
      baseLenExpr: 'L',
      baseWidExpr: 'W',
    });
    emitSlotFeatureLines(lines, contract.slots, acc, { topZExpr: 'T', totalHeightExpr: totalHExpr });

    const centerBore = contract.holes.find((h) => h.placement === 'CENTER');
    if (contract.keyway && centerBore) {
      emitKeywayLines(lines, contract, acc, 'params.center_bore_dia || ' + centerBore.diameterMm, totalHExpr);
    }

    if (contract.expectedVolumeMm3) {
      acc.equationsSolved.push(
        `Exact Analytical Volume: ${(contract.expectedVolumeMm3 / 1000).toFixed(2)} cm³ (${contract.expectedVolumeMm3.toFixed(1)} mm³)`,
      );
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 2 & 3: CIRCULAR FLANGE / DISC / WASHER / HOLLOW TUBE / BUSHING
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'CYLINDER_FLANGE' || contract.baseKind === 'HOLLOW_TUBE') {
    const OD = contract.envelope.outerDiameterMm!;
    const T = contract.envelope.thicknessMm!;
    const isTube = contract.baseKind === 'HOLLOW_TUBE';
    acc.addParam('outer_diameter', 'Outer Diameter (OD)', OD, 'mm');
    acc.addParam('plate_thickness', isTube ? 'Tube Length (Z)' : 'Flange Thickness (Z)', T, 'mm');

    partNumber = contract.standardFlange
      ? `${contract.standardFlange.standard === 'ASME_B16_5' ? 'ASME' : 'DIN'}-${contract.standardFlange.nominalSize.replace(/[^A-Z0-9]/gi, '').toUpperCase()}`
      : `${isTube ? 'TUB' : 'FLG'}-OD${Math.round(OD)}X${Math.round(T)}`;
    partName = contract.standardFlange
      ? `${contract.standardFlange.designation} Flange (Ø${OD}×${T} mm)`
      : contract.isoBearing
        ? `ISO ${contract.isoBearing.code} Bearing Flange (Ø${OD}×${T} mm)`
        : isTube
          ? `Precision Machined Bushing / Tube (Ø${OD}×${T} mm)`
          : `Precision Circular Flange (Ø${OD}×${T} mm)`;
    geometryClass = isTube ? 'HOLLOW_TUBE' : 'CIRCULAR_FLANGE';
    acc.checklist.push(
      `${contract.forbidUnrequestedStep ? 'Flat single-thickness' : 'Machined'} circular ${isTube ? 'tube' : 'flange'} Ø${OD} mm × ${T} mm`,
    );
    if (contract.standardFlange) {
      acc.checklist.push(
        `Standard Table Match: ${contract.standardFlange.designation} (${contract.standardFlange.boltCount}× ${contract.standardFlange.boltMetric} on Ø${contract.standardFlange.pcdMm} mm PCD)`,
      );
      acc.equationsSolved.push(
        `Standard Spec (${contract.standardFlange.designation}): OD Ø${OD}, Bore Ø${contract.standardFlange.boreMm}, ${contract.standardFlange.boltCount}× Ø${contract.standardFlange.boltHoleDiaMm} (${contract.standardFlange.boltMetric}) on Ø${contract.standardFlange.pcdMm} PCD`,
      );
    }
    if (contract.isoBearing) {
      const b = contract.isoBearing;
      const h7Str = `H7 (+${b.housingH7UpperMm.toFixed(3)}/0)`;
      const k6Str = `k6 (+${b.shaftK6UpperMm.toFixed(3)}/+${b.shaftK6LowerMm.toFixed(3)})`;
      acc.equationsSolved.push(
        `ISO 15 Bearing ${b.code}: Housing Ø${b.outerDiameterMm} ${h7Str} · Shaft Ø${b.boreMm} ${k6Str}`,
      );
    }
    acc.equationsSolved.push(`Outer Envelope: Ø${OD} mm × ${T} mm (r_out = ${(OD / 2).toFixed(1)} mm)`);
    contract.dfmNotes.forEach((n) => acc.equationsSolved.push(n));

    const lines: string[] = [
      'function build(rc, params) {',
      `  const OD = Number.isFinite(params.outer_diameter) ? params.outer_diameter : ${OD};`,
      `  const T = Number.isFinite(params.plate_thickness) ? params.plate_thickness : ${T};`,
      '  let part = rc.makeCylinder(OD / 2, T, [0, 0, 0], [0, 0, 1]);',
    ];

    // Raised hub / neck ONLY if user explicitly requested one!
    let extraHubH = 0;
    contract.bosses.forEach((b, bIdx) => {
      const bDiaKey = bIdx === 0 ? 'hub_outer_dia' : `hub_outer_dia_${bIdx + 1}`;
      const bHKey = bIdx === 0 ? 'hub_height' : `hub_height_${bIdx + 1}`;
      acc.addParam(bDiaKey, 'Raised Hub Diameter', b.diameterMm, 'mm');
      acc.addParam(bHKey, 'Raised Hub Height', b.heightMm, 'mm');
      acc.checklist.push(`Raised central hub Ø${b.diameterMm} × ${b.heightMm} mm`);
      extraHubH = Math.max(extraHubH, b.heightMm);
      lines.push(
        `  const hubD${bIdx} = Number.isFinite(params.${bDiaKey}) ? params.${bDiaKey} : ${b.diameterMm};`,
        `  const hubH${bIdx} = Number.isFinite(params.${bHKey}) ? params.${bHKey} : ${b.heightMm};`,
        `  part = rc.safeFuse(part, rc.makeCylinder(hubD${bIdx} / 2, hubH${bIdx} + 0.5, [0, 0, T - 0.5], [0, 0, 1]), 'raised_hub_${bIdx + 1}');`,
      );
    });

    if (contract.edgeChamferMm && contract.edgeChamferMm > 0) {
      acc.addParam('edge_chamfer', 'Edge Chamfer', contract.edgeChamferMm, 'mm');
      lines.push(
        `  const ch = Number.isFinite(params.edge_chamfer) ? params.edge_chamfer : ${contract.edgeChamferMm};`,
        '  part = rc.safeChamfer(part, ch, "TOP_PERIMETER", "edge_chamfer");',
      );
      acc.checklist.push(`Top edge chamfer ${contract.edgeChamferMm}×45°`);
    }

    const totalHExpr = extraHubH > 0 ? `T + ${extraHubH}` : 'T';
    emitHoleFeatureLines(lines, contract.holes, acc, {
      topZExpr: 'T',
      totalHeightExpr: totalHExpr,
    });
    emitSlotFeatureLines(lines, contract.slots, acc, { topZExpr: 'T', totalHeightExpr: totalHExpr });

    const centerBore = contract.holes.find((h) => h.placement === 'CENTER');
    if (contract.keyway && centerBore) {
      emitKeywayLines(
        lines,
        contract,
        acc,
        `(Number.isFinite(params.center_bore_dia) ? params.center_bore_dia : ${centerBore.diameterMm})`,
        totalHExpr,
      );
    }

    if (contract.expectedVolumeMm3) {
      acc.equationsSolved.push(
        `Exact Analytical Volume: ${(contract.expectedVolumeMm3 / 1000).toFixed(2)} cm³ (${contract.expectedVolumeMm3.toFixed(1)} mm³)`,
      );
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 4: STEPPED ROTATIONAL SHAFT (N Concentric Cylindrical Steps)
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'STEPPED_SHAFT' && contract.shaftSections) {
    const secs = contract.shaftSections;
    const maxOd = Math.max(...secs.map((s) => s.diameterMm));
    const totalLen = Number(secs.reduce((sum, s) => sum + s.lengthMm, 0).toFixed(2));
    partNumber = `SHF-OD${Math.round(maxOd)}X${Math.round(totalLen)}`;
    partName = `Stepped Precision Shaft (${secs.length} sections, L=${totalLen} mm)`;
    geometryClass = 'STEPPED_SHAFT';

    const lines: string[] = ['function build(rc, params) {', '  let zCur = 0;', '  let part = null;'];
    secs.forEach((s, idx) => {
      const dKey = `sec${idx + 1}_dia`;
      const lKey = `sec${idx + 1}_len`;
      acc.addParam(dKey, `Section ${idx + 1} Diameter`, s.diameterMm, 'mm');
      acc.addParam(lKey, `Section ${idx + 1} Length`, s.lengthMm, 'mm');
      acc.checklist.push(`Shaft section ${idx + 1}: Ø${s.diameterMm} mm × ${s.lengthMm} mm long`);
      lines.push(
        `  const d${idx} = Number.isFinite(params.${dKey}) ? params.${dKey} : ${s.diameterMm};`,
        `  const l${idx} = Number.isFinite(params.${lKey}) ? params.${lKey} : ${s.lengthMm};`,
        idx === 0
          ? `  part = rc.makeCylinder(d${idx} / 2, l${idx}, [0, 0, zCur], [0, 0, 1]);`
          : `  part = rc.safeFuse(part, rc.makeCylinder(d${idx} / 2, l${idx} + 0.2, [0, 0, zCur - 0.2], [0, 0, 1]), 'shaft_step_${idx + 1}');`,
        `  zCur += l${idx};`,
      );
    });
    acc.equationsSolved.push(`Stepped Shaft Stack: ${secs.map((s) => `Ø${s.diameterMm}×${s.lengthMm}`).join(' + ')} = ${totalLen} mm`);

    if (contract.holes.length > 0) {
      emitHoleFeatureLines(lines, contract.holes, acc, {
        topZExpr: 'zCur',
        totalHeightExpr: 'zCur',
      });
    }
    if (contract.edgeChamferMm && contract.edgeChamferMm > 0) {
      acc.addParam('edge_chamfer', 'End Chamfer', contract.edgeChamferMm, 'mm');
      lines.push(
        `  const ch = Number.isFinite(params.edge_chamfer) ? params.edge_chamfer : ${contract.edgeChamferMm};`,
        '  part = rc.safeChamfer(part, ch, "TOP_PERIMETER", "end_chamfer");',
      );
    }
    if (contract.expectedVolumeMm3) {
      acc.equationsSolved.push(`Exact Analytical Volume: ${(contract.expectedVolumeMm3 / 1000).toFixed(2)} cm³`);
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 5: FINNED HEATSINK (Base Plate + Live Fin Array)
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'HEATSINK' && contract.fins) {
    const L = contract.envelope.lengthMm!;
    const W = contract.envelope.widthMm!;
    const { count, finHeightMm, finThicknessMm, baseThicknessMm, orientation } = contract.fins;
    acc.addParam('base_length', 'Base Length (X)', L, 'mm');
    acc.addParam('base_width', 'Base Width (Y)', W, 'mm');
    acc.addParam('base_thickness', 'Base Thickness', baseThicknessMm, 'mm');
    acc.addParam('fin_count', 'Cooling Fin Count', count, 'count');
    acc.addParam('fin_height', 'Fin Height', finHeightMm, 'mm');
    acc.addParam('fin_thickness', 'Fin Thickness', finThicknessMm, 'mm');

    const totalH = Number((baseThicknessMm + finHeightMm).toFixed(2));
    partNumber = `HSK-${Math.round(L)}X${Math.round(W)}-${count}F`;
    partName = `Extruded Finned Heatsink (${L}×${W}×${totalH} mm, ${count} fins)`;
    geometryClass = 'FINNED_HEATSINK';
    acc.checklist.push(`Heatsink base ${L} × ${W} × ${baseThicknessMm} mm`);
    acc.checklist.push(`${count} parallel cooling fins (${finHeightMm} mm tall × ${finThicknessMm} mm thick)`);
    acc.equationsSolved.push(
      `Thermal Fin Pitch: ${(((orientation === 'X' ? W : L) - finThicknessMm) / Math.max(1, count - 1)).toFixed(2)} mm center-to-center across ${count} fins`,
    );

    const lines: string[] = [
      'function build(rc, params) {',
      `  const L = Number.isFinite(params.base_length) ? params.base_length : ${L};`,
      `  const W = Number.isFinite(params.base_width) ? params.base_width : ${W};`,
      `  const tBase = Number.isFinite(params.base_thickness) ? params.base_thickness : ${baseThicknessMm};`,
      `  const nFins = Math.max(2, Math.min(30, Math.round(Number.isFinite(params.fin_count) ? params.fin_count : ${count})));`,
      `  const hFin = Number.isFinite(params.fin_height) ? params.fin_height : ${finHeightMm};`,
      `  const tFin = Number.isFinite(params.fin_thickness) ? params.fin_thickness : ${finThicknessMm};`,
      '  let part = rc.makeBoxAt(-L / 2, L / 2, -W / 2, W / 2, 0, tBase);',
    ];

    if (orientation === 'X') {
      lines.push(
        '  const spanY = Math.max(tFin, W - tFin);',
        '  const pitchY = nFins > 1 ? spanY / (nFins - 1) : 0;',
        '  for (let i = 0; i < nFins; i++) {',
        '    const yc = nFins > 1 ? -spanY / 2 + i * pitchY : 0;',
        '    const fin = rc.makeBoxAt(-L / 2, L / 2, yc - tFin / 2, yc + tFin / 2, tBase - 0.2, tBase + hFin);',
        '    part = rc.safeFuse(part, fin, "fin_" + (i + 1));',
        '  }',
      );
    } else {
      lines.push(
        '  const spanX = Math.max(tFin, L - tFin);',
        '  const pitchX = nFins > 1 ? spanX / (nFins - 1) : 0;',
        '  for (let i = 0; i < nFins; i++) {',
        '    const xc = nFins > 1 ? -spanX / 2 + i * pitchX : 0;',
        '    const fin = rc.makeBoxAt(xc - tFin / 2, xc + tFin / 2, -W / 2, W / 2, tBase - 0.2, tBase + hFin);',
        '    part = rc.safeFuse(part, fin, "fin_" + (i + 1));',
        '  }',
      );
    }

    if (contract.holes.length > 0) {
      emitHoleFeatureLines(lines, contract.holes, acc, {
        topZExpr: 'tBase',
        totalHeightExpr: 'tBase + hFin',
        baseLenExpr: 'L',
        baseWidExpr: 'W',
      });
    }
    if (contract.expectedVolumeMm3) {
      acc.equationsSolved.push(`Exact Analytical Volume: ${(contract.expectedVolumeMm3 / 1000).toFixed(2)} cm³`);
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 6: HOLLOW ELECTRONICS ENCLOSURE / PROJECT BOX
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'HOLLOW_ENCLOSURE') {
    const L = contract.envelope.lengthMm!;
    const W = contract.envelope.widthMm!;
    const H = contract.envelope.heightMm!;
    const wall = contract.envelope.wallThicknessMm ?? 3;
    const floor = contract.envelope.floorThicknessMm ?? wall;
    acc.addParam('box_length', 'Enclosure Length (X)', L, 'mm');
    acc.addParam('box_width', 'Enclosure Width (Y)', W, 'mm');
    acc.addParam('box_height', 'Enclosure Height (Z)', H, 'mm');
    acc.addParam('wall_thickness', 'Wall Thickness', wall, 'mm');
    acc.addParam('floor_thickness', 'Floor Thickness', floor, 'mm');

    partNumber = `ENC-${Math.round(L)}X${Math.round(W)}X${Math.round(H)}`;
    partName = `Machined Hollow Enclosure (${L}×${W}×${H} mm, t=${wall} mm)`;
    geometryClass = 'HOLLOW_ENCLOSURE';
    acc.checklist.push(`Outer enclosure ${L} × ${W} × ${H} mm with ${wall} mm walls & ${floor} mm floor`);
    acc.equationsSolved.push(
      `Internal Cavity: ${(L - 2 * wall).toFixed(1)} × ${(W - 2 * wall).toFixed(1)} × ${(H - floor).toFixed(1)} mm`,
    );

    const lines: string[] = [
      'function build(rc, params) {',
      `  const L = Number.isFinite(params.box_length) ? params.box_length : ${L};`,
      `  const W = Number.isFinite(params.box_width) ? params.box_width : ${W};`,
      `  const H = Number.isFinite(params.box_height) ? params.box_height : ${H};`,
      `  const wall = Number.isFinite(params.wall_thickness) ? params.wall_thickness : ${wall};`,
      `  const floor = Number.isFinite(params.floor_thickness) ? params.floor_thickness : ${floor};`,
    ];

    if (contract.cornerFilletMm && contract.cornerFilletMm > 0) {
      acc.addParam('corner_fillet', 'Outer Corner Fillet', contract.cornerFilletMm, 'mm');
      lines.push(
        `  const rOut = Math.min(Number.isFinite(params.corner_fillet) ? params.corner_fillet : ${contract.cornerFilletMm}, Math.min(L, W) * 0.35);`,
        '  const rIn = Math.max(0.5, rOut - wall);',
        '  let part = rc.drawRoundedRectangle(L, W, rOut).sketchOnPlane("XY", 0).extrude(H);',
        '  const cavity = rc.drawRoundedRectangle(Math.max(4, L - 2 * wall), Math.max(4, W - 2 * wall), rIn).sketchOnPlane("XY", floor).extrude(H - floor + 2);',
        '  part = rc.safeCut(part, cavity, "enclosure_cavity");',
      );
    } else {
      lines.push(
        '  let part = rc.makeBoxAt(-L / 2, L / 2, -W / 2, W / 2, 0, H);',
        '  const cavity = rc.makeBoxAt(-L / 2 + wall, L / 2 - wall, -W / 2 + wall, W / 2 - wall, floor, H + 2);',
        '  part = rc.safeCut(part, cavity, "enclosure_cavity");',
      );
    }

    // Internal corner mounting bosses if requested
    contract.bosses.forEach((b, bIdx) => {
      if (b.placement === 'CORNER_INSET') {
        const bDiaKey = `boss_dia_${bIdx + 1}`;
        acc.addParam(bDiaKey, 'Corner Boss Diameter', b.diameterMm, 'mm');
        acc.checklist.push(`4× Ø${b.diameterMm} mm internal corner mounting bosses`);
        lines.push(
          `  const bD = Number.isFinite(params.${bDiaKey}) ? params.${bDiaKey} : ${b.diameterMm};`,
          '  const bx = L / 2 - wall - bD / 2;',
          '  const by = W / 2 - wall - bD / 2;',
          '  for (const [cx, cy] of [[bx, by], [-bx, by], [-bx, -by], [bx, -by]]) {',
          '    part = rc.safeFuse(part, rc.makeCylinder(bD / 2, H - floor + 0.2, [cx, cy, floor - 0.2], [0, 0, 1]), "corner_boss");',
          '  }',
        );
      }
    });

    if (contract.holes.length > 0) {
      emitHoleFeatureLines(lines, contract.holes, acc, {
        topZExpr: 'floor',
        totalHeightExpr: 'H',
        baseLenExpr: 'L',
        baseWidExpr: 'W',
      });
    }
    if (contract.expectedVolumeMm3) {
      acc.equationsSolved.push(`Exact Analytical Volume: ${(contract.expectedVolumeMm3 / 1000).toFixed(2)} cm³`);
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 7: HEXAGONAL PRISM / NUT / STANDOFF / SPACER
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'HEX_PRISM') {
    const AF = contract.envelope.acrossFlatsMm!;
    const H = contract.envelope.thicknessMm!;
    acc.addParam('across_flats', 'Hex Across Flats (AF)', AF, 'mm');
    acc.addParam('hex_height', 'Hex Height (Z)', H, 'mm');

    partNumber = `HEX-AF${Math.round(AF)}X${Math.round(H)}`;
    partName = `Hexagonal Standoff / Prism (AF ${AF}×${H} mm)`;
    geometryClass = 'HEX_PRISM';
    acc.checklist.push(`Regular hexagon ${AF} mm across flats (AC ${((2 * AF) / Math.sqrt(3)).toFixed(2)} mm) × ${H} mm tall`);
    acc.equationsSolved.push(`Hex Circumradius: R = AF / √3 = ${(AF / Math.sqrt(3)).toFixed(2)} mm`);

    const lines: string[] = [
      'function build(rc, params) {',
      `  const AF = Number.isFinite(params.across_flats) ? params.across_flats : ${AF};`,
      `  const H = Number.isFinite(params.hex_height) ? params.hex_height : ${H};`,
      '  const R = AF / Math.sqrt(3);',
      '  let part = rc.drawPolysides(R, 6).sketchOnPlane("XY", 0).extrude(H);',
    ];

    if (contract.edgeChamferMm && contract.edgeChamferMm > 0) {
      acc.addParam('edge_chamfer', 'End Chamfer', contract.edgeChamferMm, 'mm');
      lines.push(
        `  const ch = Number.isFinite(params.edge_chamfer) ? params.edge_chamfer : ${contract.edgeChamferMm};`,
        '  part = rc.safeChamfer(part, ch, "TOP_PERIMETER", "hex_chamfer");',
      );
    }

    emitHoleFeatureLines(lines, contract.holes, acc, {
      topZExpr: 'H',
      totalHeightExpr: 'H',
    });
    if (contract.expectedVolumeMm3) {
      acc.equationsSolved.push(`Exact Analytical Volume: ${(contract.expectedVolumeMm3 / 1000).toFixed(2)} cm³`);
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 8: L-BRACKET WITH OPTIONAL TRIANGULAR GUSSET RIB(S)
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'L_BRACKET') {
    const legA = contract.envelope.legAMm ?? contract.envelope.lengthMm ?? 80;
    const legB = contract.envelope.legBMm ?? 60;
    const W = contract.envelope.widthMm ?? 40;
    const T = contract.envelope.thicknessMm ?? 8;
    acc.addParam('leg_a_length', 'Horizontal Leg Length (X)', legA, 'mm');
    acc.addParam('leg_b_height', 'Vertical Leg Height (Z)', legB, 'mm');
    acc.addParam('bracket_width', 'Bracket Width (Y)', W, 'mm');
    acc.addParam('wall_thickness', 'Wall Thickness', T, 'mm');

    partNumber = `LBRK-${Math.round(legA)}X${Math.round(legB)}`;
    partName = `Machined L-Bracket (${legA}×${legB}×${W} mm, t=${T} mm)`;
    geometryClass = 'L_BRACKET';
    acc.checklist.push(`L-Bracket legs ${legA} mm × ${legB} mm, width ${W} mm, thickness ${T} mm`);
    acc.equationsSolved.push(`L-Bracket Profile: ${legA}×${legB} mm × ${W} mm width × ${T} mm thickness`);

    const lines: string[] = [
      'function build(rc, params) {',
      `  const legA = Number.isFinite(params.leg_a_length) ? params.leg_a_length : ${legA};`,
      `  const legB = Number.isFinite(params.leg_b_height) ? params.leg_b_height : ${legB};`,
      `  const W = Number.isFinite(params.bracket_width) ? params.bracket_width : ${W};`,
      `  const T = Number.isFinite(params.wall_thickness) ? params.wall_thickness : ${T};`,
      '  const baseLeg = rc.makeBoxAt(0, legA, -W / 2, W / 2, 0, T);',
      '  const vertLeg = rc.makeBoxAt(0, T, -W / 2, W / 2, 0, legB);',
      '  let part = rc.safeFuse(baseLeg, vertLeg, "l_bracket_legs");',
    ];

    if (contract.gusset) {
      const gThk = contract.gusset.thicknessMm;
      const gCnt = contract.gusset.count;
      acc.addParam('gusset_thickness', 'Gusset Rib Thickness', gThk, 'mm');
      acc.checklist.push(`${gCnt}× triangular stiffening gusset rib(s) (${gThk} mm thick)`);
      acc.equationsSolved.push(`Gusset Span: (${(legA - T).toFixed(1)} × ${(legB - T).toFixed(1)} mm) triangular stiffener`);
      lines.push(
        `  const gT = Number.isFinite(params.gusset_thickness) ? params.gusset_thickness : ${gThk};`,
        '  const gx0 = T - 0.5;',
        '  const gx1 = Math.max(T + 4, legA - 4);',
        '  const gz0 = T - 0.5;',
        '  const gz1 = Math.max(T + 4, legB - 4);',
        `  const gussetOffsets = ${
          gCnt === 1 ? '[0]' : gCnt === 2 ? '[-W / 2 + gT / 2, W / 2 - gT / 2]' : '[-W / 2 + gT / 2, 0, W / 2 - gT / 2]'
        };`,
        '  for (let i = 0; i < gussetOffsets.length; i++) {',
        '    const yc = gussetOffsets[i];',
        '    const tri = rc.draw([gx0, gz0]).lineTo([gx1, gz0]).lineTo([gx0, gz1]).close().sketchOnPlane("XZ", yc - gT / 2).extrude(gT);',
        '    part = rc.safeFuse(part, tri, "gusset_rib_" + (i + 1));',
        '  }',
      );
    }

    // Optional base mounting holes on horizontal leg
    contract.holes.forEach((h, hIdx) => {
      const diaKey = hIdx === 0 ? 'hole_diameter' : `hole_diameter_${hIdx + 1}`;
      acc.addParam(diaKey, `${h.label} Diameter`, h.diameterMm, 'mm');
      acc.checklist.push(`${h.count}× Ø${h.diameterMm} mm mounting holes on horizontal leg`);
      lines.push(
        `  const dH${hIdx} = Number.isFinite(params.${diaKey}) ? params.${diaKey} : ${h.diameterMm};`,
        `  const holeX${hIdx} = T + (legA - T) * 0.6;`,
        h.count >= 2
          ? `  for (const hy of [-W * 0.28, W * 0.28]) { part = rc.safeCut(part, rc.makeCylinder(dH${hIdx} / 2, T + 4, [holeX${hIdx}, hy, -2], [0, 0, 1]), 'leg_hole'); }`
          : `  part = rc.safeCut(part, rc.makeCylinder(dH${hIdx} / 2, T + 4, [holeX${hIdx}, 0, -2], [0, 0, 1]), 'leg_hole');`,
      );
    });

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 9: PILLOW-BLOCK BEARING HOUSING
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'PILLOW_BLOCK') {
    const L = contract.envelope.lengthMm!;
    const W = contract.envelope.widthMm!;
    const T = contract.envelope.thicknessMm ?? 14;
    const boreDia = contract.holes.find((h) => h.placement === 'CENTER')?.diameterMm ?? Math.round(Math.min(L, W) * 0.45);
    const centerH = contract.envelope.centerHeightMm ?? Math.round(T + boreDia * 0.85);
    const outerArchR = Math.round(boreDia * 0.85);

    acc.addParam('base_length', 'Base Length (X)', L, 'mm');
    acc.addParam('base_width', 'Housing Depth (Y)', W, 'mm');
    acc.addParam('base_thickness', 'Base Foot Thickness', T, 'mm');
    acc.addParam('center_height', 'Shaft Center Height (Z)', centerH, 'mm');
    acc.addParam('bearing_bore_dia', 'Bearing Bore Diameter', boreDia, 'mm');

    partNumber = contract.isoBearing
      ? `PBLK-${contract.isoBearing.code}-B${Math.round(boreDia)}`
      : `PBLK-B${Math.round(boreDia)}X${Math.round(L)}`;
    partName = contract.isoBearing
      ? `ISO ${contract.isoBearing.code} Pillow-Block Housing (Ø${boreDia} H7)`
      : `Pillow-Block Bearing Housing (Ø${boreDia} mm bore)`;
    geometryClass = 'PILLOW_BLOCK';
    acc.checklist.push(`Base foot ${L} × ${W} × ${T} mm with Ø${boreDia} mm shaft bore at Z=${centerH} mm`);
    if (contract.isoBearing) {
      const b = contract.isoBearing;
      const h7Str = `H7 (+${b.housingH7UpperMm.toFixed(3)}/0)`;
      const k6Str = `k6 (+${b.shaftK6UpperMm.toFixed(3)}/+${b.shaftK6LowerMm.toFixed(3)})`;
      acc.checklist.push(
        `ISO 15 Bearing ${b.code} seat Ø${b.outerDiameterMm} ${h7Str} (width ${b.widthMm} mm)`,
      );
      acc.equationsSolved.push(
        `ISO 286 Bearing Fit (${b.code}): Housing Ø${b.outerDiameterMm} ${h7Str} / Shaft Ø${b.boreMm} ${k6Str}`,
      );
    }
    acc.equationsSolved.push(`Pedestal Wall Margin: ${(outerArchR - boreDia / 2).toFixed(1)} mm around Ø${boreDia} mm bearing seat`);

    const lines: string[] = [
      'function build(rc, params) {',
      `  const L = Number.isFinite(params.base_length) ? params.base_length : ${L};`,
      `  const W = Number.isFinite(params.base_width) ? params.base_width : ${W};`,
      `  const T = Number.isFinite(params.base_thickness) ? params.base_thickness : ${T};`,
      `  const ch = Number.isFinite(params.center_height) ? params.center_height : ${centerH};`,
      `  const boreD = Number.isFinite(params.bearing_bore_dia) ? params.bearing_bore_dia : ${boreDia};`,
      '  const archR = Math.max(boreD * 0.72, boreD / 2 + 8);',
      '  let part = rc.makeBoxAt(-L / 2, L / 2, -W / 2, W / 2, 0, T);',
      '  const col = rc.makeBoxAt(-archR, archR, -W / 2, W / 2, T - 0.5, ch);',
      '  const arch = rc.makeCylinder(archR, W, [0, -W / 2, ch], [0, 1, 0]);',
      '  part = rc.safeFuse(part, col, "pedestal_col");',
      '  part = rc.safeFuse(part, arch, "pedestal_arch");',
      '  part = rc.safeCut(part, rc.makeCylinder(boreD / 2, W + 4, [0, -W / 2 - 2, ch], [0, 1, 0]), "bearing_bore");',
      '  const footX = Math.max(archR + 6, L / 2 - 12);',
      '  part = rc.safeCut(part, rc.makeCylinder(4.5, T + 4, [footX, 0, -2], [0, 0, 1]), "foot_hole_r");',
      '  part = rc.safeCut(part, rc.makeCylinder(4.5, T + 4, [-footX, 0, -2], [0, 0, 1]), "foot_hole_l");',
      `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`,
      '}',
      '',
    ];
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 10: C1-TANGENT CRANK ARM / LINKAGE (Pillar 1: 2D Constraint Solver)
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'TANGENT_LINK' && contract.tangentLink) {
    const { hub1OdMm, hub2OdMm, centerDistMm, bore1Mm, bore2Mm, thicknessMm } = contract.tangentLink;
    const solved = solveTangentLinkProfile(hub1OdMm / 2, hub2OdMm / 2, centerDistMm);
    const rep = solved.solveReport;

    acc.addParam('hub1_od', 'Drive Hub Diameter (OD1)', hub1OdMm, 'mm');
    acc.addParam('hub2_od', 'End Hub Diameter (OD2)', hub2OdMm, 'mm');
    acc.addParam('center_distance', 'Center-to-Center Span', centerDistMm, 'mm');
    acc.addParam('bore1_dia', 'Drive Hub Bore Diameter', bore1Mm, 'mm');
    acc.addParam('bore2_dia', 'End Hub Bore Diameter', bore2Mm, 'mm');
    acc.addParam('plate_thickness', 'Linkage Thickness (Z)', thicknessMm, 'mm');

    partNumber = `LNK-${Math.round(hub1OdMm)}-${Math.round(hub2OdMm)}-C${Math.round(centerDistMm)}`;
    partName = `C1-Tangent Crank Arm (Ø${hub1OdMm}/Ø${hub2OdMm} × C${centerDistMm} mm)`;
    geometryClass = 'TANGENT_LINKAGE';
    acc.checklist.push(
      `2D Constraint-Solved C1 External Tangent Profile: Ø${hub1OdMm} mm & Ø${hub2OdMm} mm hubs at ${centerDistMm} mm centers`,
    );
    acc.checklist.push(`Through-bores Ø${bore1Mm} mm (drive hub) & Ø${bore2Mm} mm (end hub), thickness ${thicknessMm} mm`);
    acc.equationsSolved.push(
      `2D LM Sketch Solver: ${rep.status} (DOF=${rep.degreesOfFreedom}, rank=${rep.jacobianRank}/${rep.unknownCount}, max residual=${rep.maxResidualMm.toExponential(2)} mm in ${rep.iterations} iters)`,
    );
    acc.equationsSolved.push(
      `External Tangent Angle: ${solved.tangentAngleDeg}° (T1=[${solved.topA[0].toFixed(2)}, ${solved.topA[1].toFixed(2)}], T2=[${solved.topB[0].toFixed(2)}, ${solved.topB[1].toFixed(2)}])`,
    );

    const lines: string[] = [
      'function build(rc, params) {',
      `  const r1 = (Number.isFinite(params.hub1_od) ? params.hub1_od : ${hub1OdMm}) / 2;`,
      `  const r2 = (Number.isFinite(params.hub2_od) ? params.hub2_od : ${hub2OdMm}) / 2;`,
      `  const rawCd = Number.isFinite(params.center_distance) ? params.center_distance : ${centerDistMm};`,
      '  const cd = Math.max(Math.abs(r1 - r2) + 4, rawCd);',
      `  const b1 = Number.isFinite(params.bore1_dia) ? params.bore1_dia : ${bore1Mm};`,
      `  const b2 = Number.isFinite(params.bore2_dia) ? params.bore2_dia : ${bore2Mm};`,
      `  const T = Number.isFinite(params.plate_thickness) ? params.plate_thickness : ${thicknessMm};`,
      '  // Exact C1-tangent geometry solved symmetrically about X = 0',
      '  const sinA = Math.max(-0.95, Math.min(0.95, (r1 - r2) / cd));',
      '  const cosA = Math.sqrt(1 - sinA * sinA);',
      '  const xShift = cd / 2;',
      '  const topA = [r1 * sinA - xShift, r1 * cosA];',
      '  const topB = [cd + r2 * sinA - xShift, r2 * cosA];',
      '  const botB = [cd + r2 * sinA - xShift, -r2 * cosA];',
      '  const botA = [r1 * sinA - xShift, -r1 * cosA];',
      '  const arc1Mid = [-r1 - xShift, 0];',
      '  const arc2Mid = [cd + r2 - xShift, 0];',
      '  let part = rc.draw(topA)',
      '    .lineTo(topB)',
      '    .threePointsArcTo(botB, arc2Mid)',
      '    .lineTo(botA)',
      '    .threePointsArcTo(topA, arc1Mid)',
      '    .close()',
      '    .sketchOnPlane("XY", 0)',
      '    .extrude(T);',
      '  if (b1 > 0.5 && b1 < r1 * 1.9) {',
      '    part = rc.safeCut(part, rc.makeCylinder(b1 / 2, T + 4, [-xShift, 0, -2], [0, 0, 1]), "drive_hub_bore");',
      '  }',
      '  if (b2 > 0.5 && b2 < r2 * 1.9) {',
      '    part = rc.safeCut(part, rc.makeCylinder(b2 / 2, T + 4, [cd - xShift, 0, -2], [0, 0, 1]), "end_hub_bore");',
      '  }',
      `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`,
      '}',
      '',
    ];
    script = lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // FAMILY 11: SHEET-METAL K-FACTOR ARC-BENT PROFILE (Pillar 2)
  // ---------------------------------------------------------------------------
  else if (contract.baseKind === 'SHEET_METAL' && contract.sheetMetal) {
    const sm = contract.sheetMetal;
    const flat = computeSheetMetalFlatPattern(sm);

    acc.addParam('web_width', 'Web Width (X)', sm.webWidthMm, 'mm');
    acc.addParam('flange_height', 'Flange Height (Z)', sm.flangeHeightMm, 'mm');
    acc.addParam('extrude_length', 'Profile Length (Y)', sm.extrudeLengthMm, 'mm');
    acc.addParam('sheet_thickness', 'Sheet Thickness (t)', sm.thicknessMm, 'mm');
    acc.addParam('inner_bend_radius', 'Inner Bend Radius (R_in)', sm.innerRadiusMm, 'mm');

    const profLabel =
      sm.profileKind === 'L_FLANGE'
        ? 'Sheet-Metal L-Flange'
        : sm.profileKind === 'Z_BRACKET'
          ? 'Sheet-Metal Z-Bracket'
          : 'Sheet-Metal U-Channel';
    partNumber = `SHM-${sm.profileKind.slice(0, 1)}-${Math.round(sm.webWidthMm)}X${Math.round(sm.extrudeLengthMm)}`;
    partName = `${profLabel} (${sm.webWidthMm}×${sm.flangeHeightMm}×${sm.extrudeLengthMm} mm, t=${sm.thicknessMm} mm)`;
    geometryClass = 'SHEET_METAL_BENT';

    acc.checklist.push(
      `True arc-bent ${profLabel}: ${flat.bendCount}× 90° bend(s), R_in=${sm.innerRadiusMm} mm, R_out=${(sm.innerRadiusMm + sm.thicknessMm).toFixed(2)} mm`,
    );
    acc.checklist.push(
      `Developed Flat Blank: ${flat.developedFlatWidthMm} × ${flat.developedFlatLengthMm} mm (K=${flat.kFactor}, ${flat.bendRuleStatus})`,
    );
    acc.equationsSolved.push(
      `Sheet-Metal K-Factor (K=${flat.kFactor}): Neutral Axis R_n=${flat.neutralAxisRadiusMm} mm, BA=${flat.bendAllowanceMm} mm, OSSB=${flat.outsideSetbackMm} mm, BD=${flat.bendDeductionMm} mm`,
    );
    acc.equationsSolved.push(
      `Developed Flat-Pattern Cut Size: ${flat.developedFlatWidthMm} mm × ${flat.developedFlatLengthMm} mm × ${sm.thicknessMm} mm`,
    );

    const lines: string[] = [
      'function build(rc, params) {',
      `  const W = Number.isFinite(params.web_width) ? params.web_width : ${sm.webWidthMm};`,
      `  const H = Number.isFinite(params.flange_height) ? params.flange_height : ${sm.flangeHeightMm};`,
      `  const L = Number.isFinite(params.extrude_length) ? params.extrude_length : ${sm.extrudeLengthMm};`,
      `  const t = Math.max(0.5, Number.isFinite(params.sheet_thickness) ? params.sheet_thickness : ${sm.thicknessMm});`,
      `  const rInRaw = Math.max(0.4, Number.isFinite(params.inner_bend_radius) ? params.inner_bend_radius : ${sm.innerRadiusMm});`,
      '  const s45 = Math.SQRT1_2;',
    ];

    if (sm.profileKind === 'L_FLANGE') {
      lines.push(
        '  const rO = Math.min(rInRaw + t, W * 0.45, H * 0.45);',
        '  const rI = Math.max(0.2, rO - t);',
        '  let part = rc.draw([W / 2, 0])',
        '    .lineTo([-W / 2 + rO, 0])',
        '    .threePointsArcTo([-W / 2, rO], [-W / 2 + rO - rO * s45, rO - rO * s45])',
        '    .lineTo([-W / 2, H])',
        '    .lineTo([-W / 2 + t, H])',
        '    .lineTo([-W / 2 + t, rO])',
        '    .threePointsArcTo([-W / 2 + rO, t], [-W / 2 + rO - rI * s45, rO - rI * s45])',
        '    .lineTo([W / 2, t])',
        '    .close()',
        '    .sketchOnPlane("XZ", -L / 2)',
        '    .extrude(L);',
      );
    } else if (sm.profileKind === 'Z_BRACKET') {
      lines.push(
        '  const rO = Math.min(rInRaw + t, W * 0.35, H * 0.42);',
        '  const rI = Math.max(0.2, rO - t);',
        '  const xL = -W / 2;',
        '  const xR = W / 2;',
        '  let part = rc.draw([xL + t, 2 * H - t])',
        '    .lineTo([xL + t, H + rI])',
        '    .threePointsArcTo([xL + rO, H], [xL + rO - rI * s45, H + rI - rI * s45])',
        '    .lineTo([xR - rO, H])',
        '    .threePointsArcTo([xR, H - rO], [xR - rO + rO * s45, H - rO + rO * s45])',
        '    .lineTo([xR, 0])',
        '    .lineTo([xR - t, 0])',
        '    .lineTo([xR - t, H - rO])',
        '    .threePointsArcTo([xR - rO, H - t], [xR - rO + rI * s45, H - rO + rI * s45])',
        '    .lineTo([xL + rO, H - t])',
        '    .threePointsArcTo([xL, H + rI], [xL + rO - rO * s45, H + rI - rO * s45])',
        '    .lineTo([xL, 2 * H - t])',
        '    .close()',
        '    .sketchOnPlane("XZ", -L / 2)',
        '    .extrude(L);',
      );
    } else {
      // U_CHANNEL (symmetric 2-bend channel)
      lines.push(
        '  const rO = Math.min(rInRaw + t, W * 0.38, H * 0.45);',
        '  const rI = Math.max(0.2, rO - t);',
        '  const xL = -W / 2;',
        '  const xR = W / 2;',
        '  let part = rc.draw([xL + rO, 0])',
        '    .lineTo([xR - rO, 0])',
        '    .threePointsArcTo([xR, rO], [xR - rO + rO * s45, rO - rO * s45])',
        '    .lineTo([xR, H])',
        '    .lineTo([xR - t, H])',
        '    .lineTo([xR - t, rO])',
        '    .threePointsArcTo([xR - rO, t], [xR - rO + rI * s45, rO - rI * s45])',
        '    .lineTo([xL + rO, t])',
        '    .threePointsArcTo([xL + t, rO], [xL + rO - rI * s45, rO - rI * s45])',
        '    .lineTo([xL + t, H])',
        '    .lineTo([xL, H])',
        '    .lineTo([xL, rO])',
        '    .threePointsArcTo([xL + rO, 0], [xL + rO - rO * s45, rO - rO * s45])',
        '    .close()',
        '    .sketchOnPlane("XZ", -L / 2)',
        '    .extrude(L);',
      );
    }

    if (contract.holes.length > 0) {
      emitHoleFeatureLines(lines, contract.holes, acc, {
        topZExpr: 't',
        totalHeightExpr: 'H',
        baseLenExpr: 'W',
        baseWidExpr: 'L',
      });
    }

    lines.push('', `  return [{ name: '${partName.replace(/'/g, "\\'")}', shape: part }];`, '}', '');
    script = lines.join('\n');
  }

  if (!script) {
    return { eligible: false, verified: false, reason: 'No symbolic template matched.', contract, equationsSolved: acc.equationsSolved };
  }

  // Self-Certify in Live OpenCASCADE 8.0 via Formal OCCT B-Rep Proof Gate!
  let proof: BrepProofReport;
  let warnings: string[] = [];
  try {
    const built = executeReplicadSandbox(script, acc.params, 1.0);
    warnings = built.warnings;
    proof = verifyShapeAgainstContract(built.solid, contract);
    try {
      built.solid.delete();
      built.fluidCavity.delete();
    } catch {
      // ignore cleanup
    }
  } catch (err) {
    return {
      eligible: true,
      verified: false,
      reason: err instanceof Error ? err.message : 'Symbolic OCCT compilation failed',
      contract,
      script,
      params: acc.params,
      equationsSolved: acc.equationsSolved,
    };
  }

  const verified = proof.passed && warnings.length === 0;
  const plan: CadAgentDesignPlan = {
    partNumber,
    partName,
    material,
    alloyDensityKgM3: density,
    geometryClass,
    isFluidComponent: false,
    coordinateConvention: 'Centered XY planform, Z ∈ [0..height] mm (datum A on Z=0)',
    expectedBodies: [partName],
    parameters: acc.paramDefs,
    featureChecklist: acc.checklist,
    equationsSolved: acc.equationsSolved,
  };

  return {
    eligible: true,
    verified,
    reason: verified ? undefined : proof.counterexamples[0] || warnings[0],
    contract,
    plan,
    script,
    params: acc.params,
    proof,
    equationsSolved: acc.equationsSolved,
  };
}

export interface DeterministicParamEditResult {
  matched: boolean;
  nextSpec?: ExtractedBlueprintSpec;
  changeSummary?: string;
}

const PARAM_EDIT_PATTERNS: Array<{
  re: RegExp;
  keyCandidates: string[];
  label: string;
  isInteger?: boolean;
}> = [
  {
    re: /\b(?:bolt\s*(?:hole\s*)?count|number\s*of\s*(?:bolt\s*)?holes?|bolts?)\b/i,
    keyCandidates: ['bolt_count', 'bolt_count_1'],
    label: 'Bolt Hole Count',
    isInteger: true,
  },
  {
    re: /\b(?:pcd|bcd|pitch\s*circle(?:\s*diameter)?|bolt\s*circle(?:\s*diameter)?)\b/i,
    keyCandidates: ['bolt_circle_dia', 'bolt_circle_dia_1'],
    label: 'Bolt Circle Diameter (PCD)',
  },
  {
    re: /\b(?:outer\s*diameter|outside\s*diameter|\bod\b|flange\s*diameter)\b/i,
    keyCandidates: ['outer_diameter'],
    label: 'Outer Diameter (OD)',
  },
  {
    re: /\b(?:central\s*bore|center\s*bore|bore\s*diameter|inner\s*diameter|\bid\b)\b/i,
    keyCandidates: ['center_bore_dia', 'bearing_bore_dia'],
    label: 'Central Bore Diameter',
  },
  {
    re: /\b(?:bolt\s*hole\s*diameter|corner\s*hole\s*diameter|hole\s*diameter|hole\s*size)\b/i,
    keyCandidates: ['hole_diameter', 'hole_diameter_1'],
    label: 'Hole Diameter',
  },
  {
    re: /\b(?:flange\s*thickness|plate\s*thickness|thickness)\b/i,
    keyCandidates: ['plate_thickness', 'wall_thickness', 'base_thickness'],
    label: 'Thickness',
  },
  {
    re: /\b(?:plate\s*length|base\s*length|enclosure\s*length|length)\b/i,
    keyCandidates: ['plate_length', 'base_length', 'box_length', 'leg_a_length'],
    label: 'Length',
  },
  {
    re: /\b(?:plate\s*width|base\s*width|enclosure\s*width|width)\b/i,
    keyCandidates: ['plate_width', 'base_width', 'box_width', 'bracket_width'],
    label: 'Width',
  },
  {
    re: /\b(?:slot\s*length)\b/i,
    keyCandidates: ['slot_length'],
    label: 'Slot Length',
  },
  {
    re: /\b(?:slot\s*width)\b/i,
    keyCandidates: ['slot_width'],
    label: 'Slot Width',
  },
  {
    re: /\b(?:corner\s*inset|hole\s*inset|inset)\b/i,
    keyCandidates: ['corner_inset'],
    label: 'Corner Hole Inset',
  },
  {
    re: /\b(?:fin\s*count|number\s*of\s*fins?|cooling\s*fins?)\b/i,
    keyCandidates: ['fin_count'],
    label: 'Cooling Fin Count',
    isInteger: true,
  },
  {
    re: /\b(?:fin\s*height)\b/i,
    keyCandidates: ['fin_height'],
    label: 'Fin Height',
  },
  {
    re: /\b(?:wall\s*thickness)\b/i,
    keyCandidates: ['wall_thickness'],
    label: 'Wall Thickness',
  },
  {
    re: /\b(?:across\s*flats?|wrench\s*size|\baf\b)\b/i,
    keyCandidates: ['across_flats'],
    label: 'Across Flats',
  },
];

/**
 * Tier-1 Deterministic Conversational Edit Fast-Path for `/api/edit-cad`.
 * Applies direct parametric value changes (and simple top-perimeter chamfers) to an active
 * Replicad parametric spec in <300ms with live OCCT rebuild — zero LLM round-trip & immune to 503s.
 */
export function tryDeterministicParametricEdit(
  inputSpec: ExtractedBlueprintSpec,
  instruction: string,
): DeterministicParamEditResult {
  if (!inputSpec.replicadScript || !inputSpec.features || inputSpec.features.length === 0) {
    return { matched: false };
  }

  const normalized = normalizeEngineeringUnits(instruction);
  const lower = normalized.toLowerCase();

  // Decline complex structural additions (e.g., "add a curved boss", "cut a new slot", "convert to L-bracket")
  if (
    /\b(add\s+(?:a\s+)?(?:new|boss|slot|rib|gusset|pocket|keyway|louver|flange|bracket)|cut\s+(?:a\s+)?(?:new|slot|pocket|window)|hollow|shell|loft|sweep|revolve)\b/i.test(
      lower,
    )
  ) {
    return { matched: false };
  }

  const nextSpec: ExtractedBlueprintSpec = JSON.parse(JSON.stringify(inputSpec));
  const changes: string[] = [];

  // 1. Check for top-perimeter chamfer addition when script doesn't already have edge_chamfer
  const addChamferMatch = normalized.match(
    /\b(?:add|apply|put)\s+(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:mm)?\s*(?:x\s*45°?\s*)?(?:top\s*|outer\s*|edge\s*)?(?:chamfer|bevel)\b/i,
  );
  if (addChamferMatch && nextSpec.replicadScript) {
    const chVal = Number(addChamferMatch[1]);
    if (chVal > 0 && chVal <= 8) {
      const existingCh = nextSpec.features.find((f) => f.key === 'edge_chamfer');
      if (existingCh) {
        const prev = existingCh.nominal;
        existingCh.nominal = chVal;
        changes.push(`Edge Chamfer: ${prev} → ${chVal} mm`);
      } else if (nextSpec.replicadScript.includes('return [{')) {
        nextSpec.replicadScript = nextSpec.replicadScript.replace(
          'return [{',
          `const ch = Number.isFinite(params.edge_chamfer) ? params.edge_chamfer : ${chVal};\n  part = rc.safeChamfer(part, ch, "TOP_PERIMETER", "edge_chamfer");\n  return [{`,
        );
        nextSpec.features.push({
          id: `feat_edge_chamfer_${Date.now().toString().slice(-3)}`,
          key: 'edge_chamfer',
          label: 'Edge Chamfer',
          unit: 'mm',
          nominal: chVal,
          min: 0.2,
          max: 8,
          step: 0.2,
          tolPlus: 0.2,
          tolMinus: 0.2,
          materialSense: 'NEUTRAL',
          sourceView: 'TOP',
          bboxNorm: [0.1, 0.1, 0.2, 0.1],
          confidence: 0.99,
          status: 'VERIFIED',
          semanticFaceTag: 'edge_chamfer',
        });
        changes.push(`Added ${chVal} mm top-perimeter chamfer`);
      }
    }
  }

  // 2. Match direct numeric updates against active spec.features
  const clauses = normalized.split(/(?:\band\b|,|;|\.)/i).map((c) => c.trim()).filter(Boolean);
  for (const clause of clauses) {
    const numMatch =
      clause.match(/\b(?:to|=|:)\s*(\d+(?:\.\d+)?)\b/i) ??
      clause.match(/(\d+(?:\.\d+)?)\s*(?:mm|holes?|bolts?|fins?)\b/i);
    if (!numMatch) continue;
    const newVal = Number(numMatch[1]);
    if (!Number.isFinite(newVal) || newVal <= 0) continue;

    for (const rule of PARAM_EDIT_PATTERNS) {
      if (!rule.re.test(clause)) continue;
      const feat = nextSpec.features.find((f) => rule.keyCandidates.includes(f.key));
      if (!feat) continue;
      const targetVal = rule.isInteger ? Math.max(2, Math.round(newVal)) : newVal;
      if (Math.abs(feat.nominal - targetVal) < 1e-4) continue;
      const prev = feat.nominal;
      feat.nominal = targetVal;
      changes.push(`${feat.label}: ${prev} → ${targetVal}${feat.unit === 'mm' ? ' mm' : ''}`);
      break;
    }
  }

  if (changes.length === 0) {
    return { matched: false };
  }

  return {
    matched: true,
    nextSpec,
    changeSummary: `Updated live parameters (${changes.join('; ')})`,
  };
}
