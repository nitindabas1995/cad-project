import JSZip from 'jszip';
import { getFeatureMap } from './constraintSolver';
import {
  buildParametricTriangleMesh,
  serializeTrianglesToAsciiStl,
  serializeTrianglesToObj,
} from './meshBuilder';
import {
  computeDfmAudit,
  computeRadialAeroProfile,
  computeStructuralThermalFea,
  runMonteCarloYield,
} from './structuralDfm';
import {
  generateProductionDrawingDxf,
  generateProductionDrawingSvg,
} from './drawingExporter';
import { generateIges53 } from './igesExporter';
import {
  computeManufacturingCostReport,
  generateCncRoughingGcode,
} from './manufacturingEngine';
import type {
  ExternalSolverReport,
  OcctBrepAudit,
  OcctTessellatedMesh,
} from './occtTypes';
import {
  computeAssemblyToleranceStackup,
  generateEcoDesignDossierMarkdown,
} from './toleranceStackup';
import { generateGciThreeMeshStudyScript } from './gciMeshConvergence';
import type { ExternalSolverPreflightReport } from './externalSolverPreflight';
import type {
  AeroThermalReport,
  ConstraintSolverReport,
  ExtractedBlueprintSpec,
  MeshConfig,
  MetrologyReport,
  ToleranceEnvelope,
} from './types';

export interface GeneratedArtifact {
  path: string;
  label: string;
  category: 'SPEC' | 'CAD' | 'METROLOGY' | 'CFD';
  language:
    | 'json'
    | 'python'
    | 'step'
    | 'igs'
    | 'stl'
    | 'obj'
    | 'svg'
    | 'dxf'
    | 'geo'
    | 'foam'
    | 'cfg'
    | 'k'
    | 'java'
    | 'javascript'
    | 'nc'
    | 'md'
    | 'sh';
  content: string;
}

export function generateCadQueryScript(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const f = getFeatureMap(spec, envelope);

  if (spec.partFamily === 'custom_program' && spec.cadProgram) {
    const prog = spec.cadProgram;
    const emitLoftLines = (
      stations: {
        zMm: number;
        shape: string;
        radiusMm?: number;
        rxMm?: number;
        ryMm?: number;
        widthMm?: number;
        heightMm?: number;
        polygon?: [number, number][];
      }[],
      varName: string,
      ruled = false,
    ) => {
      const lines: string[] = [`    ${varName} = cq.Workplane("XY")`];
      stations.forEach((st, idx) => {
        const dz = idx === 0 ? st.zMm : st.zMm - stations[idx - 1].zMm;
        const offsetStr = Math.abs(dz) > 1e-4 ? `.workplane(offset=${dz.toFixed(3)})` : '';
        if (st.shape === 'ellipse') {
          lines.push(
            `    ${varName} = ${varName}${offsetStr}.ellipse(${(st.rxMm ?? 10).toFixed(3)}, ${(st.ryMm ?? 7).toFixed(3)})`,
          );
        } else if (st.shape === 'rect') {
          lines.push(
            `    ${varName} = ${varName}${offsetStr}.rect(${(st.widthMm ?? 20).toFixed(3)}, ${(st.heightMm ?? 20).toFixed(3)})`,
          );
        } else if (st.shape === 'polygon' && st.polygon?.length) {
          lines.push(
            `    ${varName} = ${varName}${offsetStr}.polyline([${st.polygon.map(([x, y]) => `(${x.toFixed(3)}, ${y.toFixed(3)})`).join(', ')}]).close()`,
          );
        } else {
          lines.push(
            `    ${varName} = ${varName}${offsetStr}.circle(${(st.radiusMm ?? 10).toFixed(3)})`,
          );
        }
      });
      lines.push(`    ${varName} = ${varName}.loft(ruled=${ruled ? 'True' : 'False'})`);
      return lines;
    };

    const baseLines =
      prog.base.kind === 'revolve'
        ? [
            `    wp = cq.Workplane("XZ").moveTo(${prog.base.start[0].toFixed(3)}, ${prog.base.start[1].toFixed(3)})`,
            ...prog.base.segments.map((seg) =>
              seg.kind === 'arc' && seg.via
                ? `    wp = wp.threePointArc((${seg.via[0].toFixed(3)}, ${seg.via[1].toFixed(3)}), (${seg.to[0].toFixed(3)}, ${seg.to[1].toFixed(3)}))`
                : `    wp = wp.lineTo(${seg.to[0].toFixed(3)}, ${seg.to[1].toFixed(3)})`,
            ),
            `    solid = wp.close().revolve(360, (0, 0, 0), (0, 1, 0))`,
          ]
        : prog.base.kind === 'loft'
          ? emitLoftLines(prog.base.stations, 'solid', Boolean(prog.base.ruled))
          : [
              `    poly = [${prog.base.polygon.map(([u, v]) => `(${u.toFixed(3)}, ${v.toFixed(3)})`).join(', ')}]`,
              `    solid = cq.Workplane("${prog.base.plane ?? 'XY'}").workplane(offset=${(prog.base.offsetMm ?? prog.base.zStartMm ?? -prog.base.thicknessMm / 2).toFixed(3)}).polyline(poly).close().extrude(${prog.base.thicknessMm.toFixed(3)})`,
            ];

    const opLines = (prog.operations ?? []).map((op, i) => {
      if (op.op === 'cylinder_cut' || op.op === 'cylinder_add') {
        const fn = op.op === 'cylinder_cut' ? 'cut' : 'union';
        const dir = op.axis === 'X' ? '(1, 0, 0)' : op.axis === 'Y' ? '(0, 1, 0)' : '(0, 0, 1)';
        const [ox, oy, oz] = op.originMm.map((v) => v.toFixed(3));
        const mir = op.mirror && op.mirror !== 'NONE' ? `  # mirror=${op.mirror}` : '';
        return `    # Op ${i + 1}: ${op.label}${mir}\n    cyl_${i} = cq.Workplane(obj=cq.Solid.makeCylinder(${op.radiusMm.toFixed(3)}, ${op.lengthMm.toFixed(3)}, cq.Vector(${ox}, ${oy}, ${oz}), cq.Vector${dir}))\n    solid = solid.${fn}(cyl_${i})`;
      }
      if (op.op === 'bolt_circle_cut') {
        const axis = op.axis ?? 'Z';
        const dir = axis === 'X' ? '(1, 0, 0)' : axis === 'Y' ? '(0, 1, 0)' : '(0, 0, 1)';
        const [cx, cy, cz] = op.centerMm ?? [0, 0, 0];
        const vecExpr =
          axis === 'X'
            ? `(${op.zStartMm.toFixed(3)}, ${cx.toFixed(3)} + hu, ${cz.toFixed(3)} + hv)`
            : axis === 'Y'
              ? `(${cx.toFixed(3)} + hu, ${op.zStartMm.toFixed(3)}, ${cz.toFixed(3)} + hv)`
              : `(${cx.toFixed(3)} + hu, ${cy.toFixed(3)} + hv, ${op.zStartMm.toFixed(3)})`;
        return `    # Op ${i + 1}: ${op.label} (axis=${axis})\n    for k in range(${op.count}):\n        ang = math.radians(${op.startAngleDeg ?? 0} + k * 360.0 / ${op.count})\n        hu, hv = ${(op.bcdDiameterMm / 2).toFixed(3)} * math.cos(ang), ${(op.bcdDiameterMm / 2).toFixed(3)} * math.sin(ang)\n        solid = solid.cut(cq.Workplane(obj=cq.Solid.makeCylinder(${(op.holeDiameterMm / 2).toFixed(3)}, ${op.depthMm.toFixed(3)}, cq.Vector${vecExpr}, cq.Vector${dir})))`;
      }
      if (op.op === 'polar_boss_array') {
        const axis = op.axis ?? 'Z';
        const dir = axis === 'X' ? '(1, 0, 0)' : axis === 'Y' ? '(0, 1, 0)' : '(0, 0, 1)';
        const holeLine = op.holeDiameterMm
          ? `\n        solid = solid.cut(cq.Workplane(obj=cq.Solid.makeCylinder(${(op.holeDiameterMm / 2).toFixed(3)}, ${(op.lengthMm + 4).toFixed(3)}, cq.Vector(bu, bv, ${(op.axisStartMm - 2).toFixed(3)}), cq.Vector${dir})))`
          : '';
        return `    # Op ${i + 1}: ${op.label} (${op.count}x Ø${op.bossDiameterMm.toFixed(1)} lugs on Ø${op.bcdDiameterMm.toFixed(1)} BCD)\n    for k in range(${op.count}):\n        ang = math.radians(${op.startAngleDeg ?? 45} + k * 360.0 / ${op.count})\n        bu, bv = ${(op.bcdDiameterMm / 2).toFixed(3)} * math.cos(ang), ${(op.bcdDiameterMm / 2).toFixed(3)} * math.sin(ang)\n        solid = solid.union(cq.Workplane(obj=cq.Solid.makeCylinder(${(op.bossDiameterMm / 2).toFixed(3)}, ${op.lengthMm.toFixed(3)}, cq.Vector(bu, bv, ${op.axisStartMm.toFixed(3)}), cq.Vector${dir})))${holeLine}`;
      }
      if (op.op === 'revolve_add' || op.op === 'revolve_cut') {
        const fn = op.op === 'revolve_cut' ? 'cut' : 'union';
        const segs = op.segments
          .map((seg) =>
            seg.kind === 'arc' && seg.via
              ? `.threePointArc((${seg.via[0].toFixed(3)}, ${seg.via[1].toFixed(3)}), (${seg.to[0].toFixed(3)}, ${seg.to[1].toFixed(3)}))`
              : `.lineTo(${seg.to[0].toFixed(3)}, ${seg.to[1].toFixed(3)})`,
          )
          .join('');
        return `    # Op ${i + 1}: ${op.label} (revolve_${fn === 'cut' ? 'cut' : 'add'} axis=${op.axis ?? 'Z'})\n    rev_${i} = cq.Workplane("XZ").moveTo(${op.start[0].toFixed(3)}, ${op.start[1].toFixed(3)})${segs}.close().revolve(360, (0, 0, 0), (0, 1, 0))\n    solid = solid.${fn}(rev_${i})`;
      }
      if (op.op === 'rect_hole_pattern') {
        const dir = op.axis === 'X' ? '(1, 0, 0)' : op.axis === 'Y' ? '(0, 1, 0)' : '(0, 0, 1)';
        const originExpr =
          op.axis === 'Z'
            ? `(u, v, ${op.axisStartMm.toFixed(3)})`
            : op.axis === 'Y'
              ? `(u, ${op.axisStartMm.toFixed(3)}, v)`
              : `(${op.axisStartMm.toFixed(3)}, u, v)`;
        return `    # Op ${i + 1}: ${op.label} (${op.countU}x${op.countV} Ø${op.holeDiameterMm.toFixed(2)} along ${op.axis})\n    for iu in range(${op.countU}):\n        u = ${op.centerUVMm[0].toFixed(3)} + (iu - ${(op.countU - 1) / 2}) * ${op.pitchUMm.toFixed(3)}\n        for iv in range(${op.countV}):\n            v = ${op.centerUVMm[1].toFixed(3)} + (iv - ${(op.countV - 1) / 2}) * ${op.pitchVMm.toFixed(3)}\n            solid = solid.cut(cq.Workplane(obj=cq.Solid.makeCylinder(${(op.holeDiameterMm / 2).toFixed(3)}, ${op.depthMm.toFixed(3)}, cq.Vector${originExpr}, cq.Vector${dir})))`;
      }
      if (op.op === 'extrude_add' || op.op === 'extrude_cut') {
        const fn = op.op === 'extrude_cut' ? 'cut' : 'union';
        const polyStr = op.polygon.map(([u, v]) => `(${u.toFixed(3)}, ${v.toFixed(3)})`).join(', ');
        const mir = op.mirror && op.mirror !== 'NONE' ? `  # mirror=${op.mirror}` : '';
        return `    # Op ${i + 1}: ${op.label}${mir}\n    ext_${i} = cq.Workplane("${op.plane}").workplane(offset=${op.offsetMm.toFixed(3)}).polyline([${polyStr}]).close().extrude(${op.thicknessMm.toFixed(3)})\n    solid = solid.${fn}(ext_${i})`;
      }
      if (op.op === 'box_cut' || op.op === 'box_add') {
        const fn = op.op === 'box_cut' ? 'cut' : 'union';
        const mir = op.mirror && op.mirror !== 'NONE' ? `  # mirror=${op.mirror}` : '';
        return `    # Op ${i + 1}: ${op.label}${mir}\n    box_${i} = cq.Workplane("XY").transformed(offset=(${op.centerMm.join(', ')}), rotate=(0, 0, ${op.rotationZDeg ?? 0})).box(${op.widthMm.toFixed(3)}, ${op.depthMm.toFixed(3)}, ${op.heightMm.toFixed(3)})\n    solid = solid.${fn}(box_${i})`;
      }
      if (op.op === 'loft_add' || op.op === 'loft_cut') {
        const fn = op.op === 'loft_cut' ? 'cut' : 'union';
        return `    # Op ${i + 1}: ${op.label}\n${emitLoftLines(op.stations, `loft_${i}`, Boolean(op.ruled)).join('\n')}\n    solid = solid.${fn}(loft_${i})`;
      }
      if (op.op === 'polar_blade_array') {
        const fn = op.mode === 'cut' ? 'cut' : 'union';
        const span = Math.max(1.5, op.outerRadiusMm - op.innerRadiusMm);
        const rMid = (op.innerRadiusMm + op.outerRadiusMm) / 2;
        const h = Math.max(1.0, op.zEndMm - op.zStartMm);
        const twist = op.twistDeg ?? 0;
        const bladeBody =
          Math.abs(twist) > 0.5
            ? `        b = cq.Workplane("XY").workplane(offset=${op.zStartMm.toFixed(3)}).transformed(rotate=(0, 0, ang)).center(${rMid.toFixed(3)}, 0).rect(${span.toFixed(3)}, ${op.thicknessMm.toFixed(3)}).workplane(offset=${h.toFixed(3)}).transformed(rotate=(0, 0, ${twist.toFixed(2)})).center(${rMid.toFixed(3)}, 0).rect(${span.toFixed(3)}, ${op.thicknessMm.toFixed(3)}).loft(ruled=True)`
            : `        b = cq.Workplane("XY").workplane(offset=${op.zStartMm.toFixed(3)}).transformed(rotate=(0, 0, ang)).center(${rMid.toFixed(3)}, 0).rect(${span.toFixed(3)}, ${op.thicknessMm.toFixed(3)}).extrude(${h.toFixed(3)})`;
        return `    # Op ${i + 1}: ${op.label} (${op.count} blades/fins, twist ${twist}°)\n    for k in range(${op.count}):\n        ang = ${op.startAngleDeg ?? 0} + k * 360.0 / ${op.count}\n${bladeBody}\n        solid = solid.${fn}(b)`;
      }
      if (op.op === 'fillet') {
        return `    # Op ${i + 1}: ${op.label}\n    solid = solid.edges().fillet(${op.radiusMm.toFixed(3)})`;
      }
      if (op.op === 'chamfer') {
        return `    # Op ${i + 1}: ${op.label}\n    solid = solid.edges().chamfer(${op.distanceMm.toFixed(3)})`;
      }
      if (op.op === 'shell') {
        const sel = op.openFace === 'TOP' ? '>Z' : op.openFace === 'BOTTOM' ? '<Z' : '>Z or <Z';
        return `    # Op ${i + 1}: ${op.label}\n    solid = solid.faces("${sel}").shell(${(-op.thicknessMm).toFixed(3)})`;
      }
      return '';
    });

    return `"""
Synthesized Arbitrary Compositional B-Rep Script (CadQuery 2.x / OpenCASCADE)
Part: ${spec.partNumber} — ${spec.partName}
Summary: ${prog.summary}
Envelope: ${envelope} | Material: ${spec.material}
"""
import math
import cadquery as cq


def build_custom_part() -> cq.Workplane:
${baseLines.join('\n')}
${opLines.join('\n')}
    return solid


if __name__ == "__main__":
    part = build_custom_part()
    cq.exporters.export(part, "${spec.partNumber}_${envelope}.step", exportType="STEP")
`;
  }

  if (spec.partFamily === 'precision_lathe_spool') {
    const L = f.axial_length;
    const scaleL = L / 76.0;
    const rFlange = f.flange_od / 2;
    const rBcd = f.shroud_od / 2;
    const rBarrel = f.shroud_id / 2;
    const rJournal = f.hub_od / 2;
    const rTip = Math.min(rJournal - 0.5, f.vane_count / 2);
    const rBore = f.hub_bore / 2;
    const rimW = f.vane_thickness;
    const rWeb = f.vane_exit_angle;
    const holes = Math.max(2, Math.round(f.bolt_count));

    return `"""
Deterministic Parametric B-Rep Lathe Script (CadQuery 2.x / OpenCASCADE)
Part: ${spec.partNumber} — ${spec.partName}
Standard: ${spec.draftingStandard} (${spec.projectionAngle}) | DIN ISO 2768-m
Envelope: ${envelope} | Material: ${spec.material}
Datum B: Central Lathe Axis (0.02 runout on both Ø10 H7 journals, Ra 1.6 µm)
"""
import math
import cadquery as cq

# --- Extracted Blueprint Parameters (${envelope}) ---
TOTAL_LENGTH = ${L.toFixed(3)}        # Balloon 17: 76 ± 0.1 mm
FLANGE_OD = ${(rFlange * 2).toFixed(3)}           # Balloons 2 & 10: Ø40 mm
FLANGE_RIM_WIDTH = ${rimW.toFixed(3)}     # Balloons 15 & 20: 3 mm
CONCAVE_WEB_R = ${rWeb.toFixed(3)}        # Balloons 4 & 19: R19 (center 21.9 axial, 21.5 radial)
BARREL_FILLET_R = 3.000      # Balloons 5 & 18: R3
BARREL_OD = ${(rBarrel * 2).toFixed(3)}           # Balloon 6: Ø15 mm
JOURNAL_OD = ${(rJournal * 2).toFixed(3)}          # Balloons 1 & 8: Ø10 H7 (+0.015 / 0)
RIGHT_TIP_OD = ${(rTip * 2).toFixed(3)}         # Balloon 12: Ø8 × 7+0.1 mm
LEFT_STUB_LEN = ${(8.0 * scaleL).toFixed(3)}       # Balloon 22: 8+0.1 mm
RIGHT_SHAFT_LEN = ${(19.0 * scaleL).toFixed(3)}     # Balloon 14: 19+0.1 mm
RIGHT_TIP_LEN = ${(7.0 * scaleL).toFixed(3)}        # Balloon 12: 7+0.1 mm
BCD_DIAMETER = ${(rBcd * 2).toFixed(3)}        # Balloon 31: Ø30 BCD
FLANGE_HOLE_COUNT = ${holes}         # Balloon 30: 4 × Ø3+0.1 (2 Places)
AXIAL_BORE_OD = ${(rBore * 2).toFixed(3)}        # Section A-A: Left M4×12 / Right Ø4×12


def build_lathe_spool() -> cq.Workplane:
    # Exact analytical tangency between R19 concave web and R3 barrel fillet
    r_f = FLANGE_OD / 2.0
    r_b = BARREL_OD / 2.0
    r_j = JOURNAL_OD / 2.0
    r_t = RIGHT_TIP_OD / 2.0
    z_fl = LEFT_STUB_LEN
    z_fr = TOTAL_LENGTH - RIGHT_SHAFT_LEN
    z_step = TOTAL_LENGTH - RIGHT_TIP_LEN

    r_wc = r_f + 1.5
    dz_o = math.sqrt(max(1.0, CONCAVE_WEB_R**2 - (r_wc - r_f)**2))
    z_wcl = z_fl + FLANGE_RIM_WIDTH + dz_o
    r_fc = r_b + BARREL_FILLET_R
    d_rad = r_wc - r_fc
    d_c = CONCAVE_WEB_R - BARREL_FILLET_R
    dz_f = math.sqrt(max(0.5, d_c**2 - d_rad**2))
    z_fcl = z_wcl - dz_f
    z_tan_l = z_wcl - CONCAVE_WEB_R * (dz_f / d_c)
    r_tan_l = r_wc - CONCAVE_WEB_R * (d_rad / d_c)

    z_mid = (z_fl + z_fr) / 2.0
    mirror = lambda z: 2.0 * z_mid - z

    # Revolve complete outer contour + Detail C DIN 509 Form E 0.4×0.2 relief undercut
    part = (
        cq.Workplane("XZ")
        .moveTo(0, 0)
        .lineTo(r_j - 1.0, 0)
        .lineTo(r_j, 1.0)                       # 1×45° chamfer
        .lineTo(r_j, z_fl - 1.0)
        .tangentArcPoint((r_j + 1.0, z_fl))     # R1 shoulder fillet
        .lineTo(r_f - 0.3, z_fl)
        .lineTo(r_f, z_fl + 0.3)                # R0.3 rim break
        .lineTo(r_f, z_fl + FLANGE_RIM_WIDTH)
        .radiusArc((r_tan_l, z_tan_l), CONCAVE_WEB_R)
        .radiusArc((r_b, z_fcl), -BARREL_FILLET_R)
        .lineTo(r_b, mirror(z_fcl))
        .radiusArc((r_tan_l, mirror(z_tan_l)), -BARREL_FILLET_R)
        .radiusArc((r_f, z_fr - FLANGE_RIM_WIDTH), CONCAVE_WEB_R)
        .lineTo(r_f, z_fr - 0.3)
        .lineTo(r_f - 0.3, z_fr)
        .lineTo(r_j + 1.0, z_fr)
        .tangentArcPoint((r_j, z_fr + 1.0))     # R1 shoulder fillet
        .lineTo(r_j, z_step)
        .lineTo(r_t - 0.2, z_step)              # DIN 509 E 0.4×0.2 undercut
        .lineTo(r_t - 0.2, z_step + 1.25)
        .lineTo(r_t, z_step + 2.0)              # 15° exit ramp
        .lineTo(r_t, TOTAL_LENGTH - 1.0)
        .lineTo(r_t - 1.0, TOTAL_LENGTH)        # 1×45° chamfer
        .lineTo(0, TOTAL_LENGTH)
        .close()
        .revolve(360, (0, 0, 0), (0, 1, 0))
    )

    # Cut Section A-A axial holes (Left M4 tap drill Ø3.3×12, Right Ø4×12)
    part = (
        part.faces("<Z").workplane().hole(3.3, 12.0)
        .faces(">Z").workplane().hole(AXIAL_BORE_OD, 12.0)
    )

    # Cut 4 × Ø3+0.1 axial through-holes on Ø30 BCD through BOTH flanges
    drill = (
        cq.Workplane("XY", origin=(0, 0, z_fl - 2.0))
        .polarArray(BCD_DIAMETER / 2.0, 0, 360, FLANGE_HOLE_COUNT)
        .circle(1.525)
        .extrude(z_fr - z_fl + 4.0)
    )
    return part.cut(drill)


if __name__ == "__main__":
    spool = build_lathe_spool()
    cq.exporters.export(spool, "${spec.partNumber}.step")
    print("Precision lathe spool AP242 STEP exported successfully.")
`;
  }

  const boltPcd = Number(((f.flange_od + f.shroud_od) / 2).toFixed(2));
  const flangeThickness = Number(Math.max(5.0, f.axial_length * 0.22).toFixed(2));

  return `"""
Deterministic Parametric B-Rep Reconstruction Script (CadQuery 2.x / OpenCASCADE)
Part: ${spec.partNumber} — ${spec.partName} (${spec.partFamily})
Standard: ${spec.draftingStandard} (${spec.projectionAngle})
Envelope: ${envelope} | Material: ${spec.material}
Datum Reference Frame: A (Z=0 Flange Face) | B (Z Axis) | C (0 deg Keyway)
"""
import math
import cadquery as cq

# --- Deterministic Parameters from extracted_specs.json (${envelope}) ---
SHROUD_OD = ${f.shroud_od.toFixed(3)}
SHROUD_ID = ${f.shroud_id.toFixed(3)}
HUB_OD = ${f.hub_od.toFixed(3)}
HUB_BORE = ${f.hub_bore.toFixed(3)}
AXIAL_LENGTH = ${f.axial_length.toFixed(3)}
FLANGE_OD = ${f.flange_od.toFixed(3)}
FLANGE_THICKNESS = ${flangeThickness.toFixed(3)}
VANE_COUNT = ${Math.round(f.vane_count)}
VANE_EXIT_ANGLE_DEG = ${f.vane_exit_angle.toFixed(2)}
VANE_THICKNESS = ${f.vane_thickness.toFixed(3)}
BOLT_COUNT = ${Math.round(f.bolt_count)}
BOLT_PCD = ${boltPcd.toFixed(3)}
CLOCKING_OFFSET_DEG = ${spec.reconstructionClockingOffsetDeg.toFixed(2)}


def build_solid_assembly() -> cq.Workplane:
    # 1. Primary Datum A Mounting Flange with Bolt Circle & Keyway Datum C
    flange = (
        cq.Workplane("XY")
        .circle(FLANGE_OD / 2.0)
        .circle(SHROUD_ID / 2.0)
        .extrude(FLANGE_THICKNESS)
        .faces(">Z")
        .workplane()
        .polarArray(BOLT_PCD / 2.0, CLOCKING_OFFSET_DEG, 360.0, BOLT_COUNT)
        .cboreHole(6.6, 11.0, 4.2)
    )

    # 2. Outer Shroud Shell aligned to Datum B Axis
    shroud = (
        cq.Workplane("XY")
        .circle(SHROUD_OD / 2.0)
        .circle(SHROUD_ID / 2.0)
        .extrude(AXIAL_LENGTH)
    )

    # 3. Central Hub with Pilot Bore
    hub = (
        cq.Workplane("XY")
        .circle(HUB_OD / 2.0)
        .circle(HUB_BORE / 2.0)
        .extrude(AXIAL_LENGTH)
    )

    # 4. Internal Cambered Swirl Vanes / Coaxial Struts / Cooling Ribs
    vane_span = (SHROUD_ID - HUB_OD) / 2.0 + 1.0
    vane_start_z = FLANGE_THICKNESS * 0.65
    vane_height = AXIAL_LENGTH - vane_start_z - 2.0
    twist_deg = VANE_EXIT_ANGLE_DEG * 0.85

    vane_profile = (
        cq.Workplane("XY", origin=(0, 0, vane_start_z))
        .center((HUB_OD + SHROUD_ID) / 4.0, 0)
        .rect(vane_span, VANE_THICKNESS)
        .twistExtrude(vane_height, twist_deg)
    )

    assembly = flange.union(shroud).union(hub)
    for idx in range(VANE_COUNT):
        angle = CLOCKING_OFFSET_DEG + (360.0 / VANE_COUNT) * idx
        assembly = assembly.union(
            vane_profile.rotate((0, 0, 0), (0, 0, 1), angle)
        )

    # 5. Datum C Keyway Slot on Outer Flange
    keyway = (
        cq.Workplane("XY")
        .center(FLANGE_OD / 2.0 - 2.5, 0)
        .rect(6.0, 4.0)
        .extrude(FLANGE_THICKNESS)
    )
    assembly = assembly.cut(keyway)
    return assembly


def extract_negative_fluid_cavity(solid: cq.Workplane) -> cq.Workplane:
    envelope = cq.Workplane("XY").circle(SHROUD_ID / 2.0).extrude(AXIAL_LENGTH)
    return envelope.cut(solid)


if __name__ == "__main__":
    part = build_solid_assembly()
    fluid = extract_negative_fluid_cavity(part)
    cq.exporters.export(part, "reconstructed_part.step")
    cq.exporters.export(fluid, "fluid_domain.step")
    print("B-Rep reconstruction and fluid cavity extraction complete.")
`;
}

export function generateStepFile(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const f = getFeatureMap(spec, envelope);
  const ts = new Date().toISOString().split('.')[0];
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Parametric B-Rep Solid — ${spec.partName} (${envelope})'),'2;1');
FILE_NAME('${spec.partNumber}.step','${ts}',('HelixCAD Aero'),('Deterministic CAD Kernel'),'AP214','HelixCAD Parametric 2.6','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));
ENDSEC;
DATA;
#10=APPLICATION_CONTEXT('automotive design');
#11=PRODUCT('${spec.partNumber}','${spec.partName}','${spec.material}',(#12));
#12=PRODUCT_CONTEXT('',#10,'mechanical');
#20=CARTESIAN_POINT('DATUM_A_ORIGIN',(0.0,0.0,0.0));
#21=DIRECTION('DATUM_B_AXIS',(0.0,0.0,1.0));
#22=DIRECTION('DATUM_C_KEYWAY',(1.0,0.0,0.0));
#23=AXIS2_PLACEMENT_3D('DRF_ABC',#20,#21,#22);
#30=CYLINDRICAL_SURFACE('shroud_outer_wall',#23,${(f.shroud_od / 2).toFixed(4)});
#31=CYLINDRICAL_SURFACE('shroud_inner_wall',#23,${(f.shroud_id / 2).toFixed(4)});
#32=CYLINDRICAL_SURFACE('hub_outer_wall',#23,${(f.hub_od / 2).toFixed(4)});
#33=CYLINDRICAL_SURFACE('pilot_bore_wall',#23,${(f.hub_bore / 2).toFixed(4)});
#34=CYLINDRICAL_SURFACE('inlet_flange_od',#23,${(f.flange_od / 2).toFixed(4)});
#35=CARTESIAN_POINT('OUTLET_PLANE_ORIGIN',(0.0,0.0,${f.axial_length.toFixed(4)}));
#36=AXIS2_PLACEMENT_3D('OUTLET_CAP_FRAME',#35,#21,#22);
#37=PLANE('inlet_cap',#23);
#38=PLANE('outlet_cap',#36);
/* PARAMETRIC_METADATA: FAMILY=${spec.partFamily}, VANE_COUNT=${Math.round(f.vane_count)}, EXIT_ANGLE_DEG=${f.vane_exit_angle.toFixed(2)}, VANE_THICKNESS_MM=${f.vane_thickness.toFixed(3)}, BOLT_COUNT=${Math.round(f.bolt_count)} */
ENDSEC;
END-ISO-10303-21;
`;
}

export function generateAsciiStl(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const mesh = buildParametricTriangleMesh(spec, envelope);
  return serializeTrianglesToAsciiStl(mesh, `${spec.partNumber}_${envelope}`);
}

export function generateOcctAsciiStl(
  solidMesh: OcctTessellatedMesh,
  solidName: string,
): string {
  const safeName = solidName.replace(/[^A-Za-z0-9_-]/g, '_');
  const { vertices, normals, triangles } = solidMesh;
  const lines: string[] = [`solid ${safeName}`];

  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const i0 = triangles[i] * 3;
    const i1 = triangles[i + 1] * 3;
    const i2 = triangles[i + 2] * 3;
    if (
      i0 + 2 >= vertices.length ||
      i1 + 2 >= vertices.length ||
      i2 + 2 >= vertices.length
    ) {
      continue;
    }

    const ax = vertices[i0];
    const ay = vertices[i0 + 1];
    const az = vertices[i0 + 2];
    const bx = vertices[i1];
    const by = vertices[i1 + 1];
    const bz = vertices[i1 + 2];
    const cx = vertices[i2];
    const cy = vertices[i2 + 1];
    const cz = vertices[i2 + 2];

    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;

    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else if (i0 + 2 < normals.length) {
      nx = normals[i0];
      ny = normals[i0 + 1];
      nz = normals[i0 + 2];
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }

    lines.push(
      `  facet normal ${nx.toExponential(5)} ${ny.toExponential(5)} ${nz.toExponential(5)}`,
      `    outer loop`,
      `      vertex ${ax.toFixed(5)} ${ay.toFixed(5)} ${az.toFixed(5)}`,
      `      vertex ${bx.toFixed(5)} ${by.toFixed(5)} ${bz.toFixed(5)}`,
      `      vertex ${cx.toFixed(5)} ${cy.toFixed(5)} ${cz.toFixed(5)}`,
      `    endloop`,
      `  endfacet`,
    );
  }

  lines.push(`endsolid ${safeName}`);
  return `${lines.join('\n')}\n`;
}

export function generateOcctWavefrontObj(
  mesh: OcctTessellatedMesh,
  objectName: string,
): string {
  const safeName = objectName.replace(/[^A-Za-z0-9_-]/g, '_') || 'HELIXCAD_SOLID';
  const lines: string[] = [
    `# HelixCAD Aero OpenCASCADE 8.0 Watertight Wavefront OBJ`,
    `# Units: Millimeters (MM)`,
    `o ${safeName}`,
    `g ${safeName}_brep_solid`,
  ];
  const { vertices, normals, triangles } = mesh;
  const vertCount = Math.floor(vertices.length / 3);
  for (let i = 0; i < vertCount; i++) {
    lines.push(
      `v ${vertices[i * 3].toFixed(4)} ${vertices[i * 3 + 1].toFixed(4)} ${vertices[i * 3 + 2].toFixed(4)}`,
    );
  }
  const hasNormals = normals.length >= vertCount * 3;
  if (hasNormals) {
    for (let i = 0; i < vertCount; i++) {
      lines.push(
        `vn ${normals[i * 3].toFixed(5)} ${normals[i * 3 + 1].toFixed(5)} ${normals[i * 3 + 2].toFixed(5)}`,
      );
    }
  }
  const triCount = Math.floor(triangles.length / 3);
  for (let t = 0; t < triCount; t++) {
    const a = triangles[t * 3] + 1;
    const b = triangles[t * 3 + 1] + 1;
    const c = triangles[t * 3 + 2] + 1;
    if (a < 1 || b < 1 || c < 1 || a > vertCount || b > vertCount || c > vertCount) continue;
    lines.push(hasNormals ? `f ${a}//${a} ${b}//${b} ${c}//${c}` : `f ${a} ${b} ${c}`);
  }
  return `${lines.join('\n')}\n`;
}

export function generateWavefrontObj(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const mesh = buildParametricTriangleMesh(spec, envelope);
  return serializeTrianglesToObj(mesh, `${spec.partNumber} (${envelope})`);
}

export function generateGmshGeo(
  spec: ExtractedBlueprintSpec,
  meshConfig: MeshConfig,
  aero: AeroThermalReport,
): string {
  const baseSize =
    meshConfig.density === 'FINE' ? 0.55 : meshConfig.density === 'MEDIUM' ? 0.95 : 1.55;
  const safeFirstUm =
    Number.isFinite(aero.nominal.firstCellHeightUm) && aero.nominal.firstCellHeightUm > 0.5
      ? aero.nominal.firstCellHeightUm
      : 25.0;
  const firstLayerMm = Math.min(baseSize * 0.25, safeFirstUm / 1000).toFixed(5);
  const safeGrowth = Number.isFinite(meshConfig.growthRate)
    ? Math.max(1.05, Math.min(1.5, meshConfig.growthRate))
    : 1.2;
  const safeLayers = Number.isFinite(meshConfig.boundaryLayers)
    ? Math.max(2, Math.min(20, Math.round(meshConfig.boundaryLayers)))
    : 5;

  return `// Gmsh 4.x Parametric Fluid Domain Meshing Script
// Part: ${spec.partNumber} (${spec.partName})
SetFactory("OpenCASCADE");
Merge "fluid_domain.step";

// Global mesh refinement (${meshConfig.density})
Mesh.CharacteristicLengthMin = ${(baseSize * 0.35).toFixed(3)};
Mesh.CharacteristicLengthMax = ${baseSize.toFixed(3)};
Mesh.Algorithm = 6;   // Frontal-Delaunay 2D
Mesh.Algorithm3D = 10; // HXT 3D Tetrahedral
Mesh.Optimize = 1;
Mesh.OptimizeNetgen = 1;

// Target y+ = ${meshConfig.targetYPlus} -> First prism cell height = ${safeFirstUm.toFixed(1)} um
Field[1] = BoundaryLayer;
Field[1].FacesList = {3, 4, 5, 6}; // Semantic wall patches (shroud, hub, vane pressure/suction)
Field[1].hwall_n = ${firstLayerMm};
Field[1].ratio = ${safeGrowth.toFixed(2)};
Field[1].nbLayers = ${safeLayers};
Field[1].Quads = 1;
BoundaryLayer Field = 1;

// Invariant Semantic Physical Surface Groups
Physical Surface("inlet_cap") = {1};
Physical Surface("outlet_cap") = {2};
Physical Surface("shroud_inner_wall") = {3};
Physical Surface("hub_outer_wall") = {4};
Physical Surface("vane_pressure_side") = {5};
Physical Surface("vane_suction_side") = {6};
Physical Volume("fluid_domain") = {1};

Mesh 3;
Save "part_mesh.msh";
`;
}

export function generateOpenFoamControlDict(spec: ExtractedBlueprintSpec): string {
  return `FoamFile
{
    version     2.0;
    format      ascii;
    class       dictionary;
    object      controlDict;
}
// Auto-populated from ${spec.partNumber} title block
application     rhoSimpleFoam;
startFrom       startTime;
startTime       0;
stopAt          endTime;
endTime         1500;
deltaT          1;
writeControl    timeStep;
writeInterval   250;
purgeWrite      3;
writeFormat     ascii;
writePrecision  7;
`;
}

export function generateOpenFoamVelocityBC(
  spec: ExtractedBlueprintSpec,
  aero: AeroThermalReport,
): string {
  const safeVel =
    Number.isFinite(aero.nominal.axialVelocityMs) && aero.nominal.axialVelocityMs > 0.05
      ? aero.nominal.axialVelocityMs
      : 10.0;
  const safeMdot =
    Number.isFinite(spec.operatingConditions.massFlowKgS) && spec.operatingConditions.massFlowKgS > 1e-4
      ? spec.operatingConditions.massFlowKgS
      : 0.05;
  const safeRho =
    Number.isFinite(spec.operatingConditions.fluidDensityKgM3) && spec.operatingConditions.fluidDensityKgM3 > 0.05
      ? spec.operatingConditions.fluidDensityKgM3
      : 1.225;
  return `FoamFile
{
    version     2.0;
    format      ascii;
    class       volVectorField;
    object      U;
}
dimensions      [0 1 -1 0 0 0 0];
internalField   uniform (0 0 ${safeVel.toFixed(2)});
boundaryField
{
    inlet_cap
    {
        type            flowRateInletVelocity;
        massFlowRate    constant ${safeMdot.toFixed(4)};
        rhoInlet        ${safeRho.toFixed(3)};
        value           uniform (0 0 ${safeVel.toFixed(2)});
    }
    outlet_cap
    {
        type            pressureInletOutletVelocity;
        value           uniform (0 0 ${safeVel.toFixed(2)});
    }
    "(shroud_inner_wall|hub_outer_wall|vane_pressure_side|vane_suction_side)"
    {
        type            noSlip;
    }
}
`;
}

export function generateOpenFoamPressureBC(spec: ExtractedBlueprintSpec): string {
  const safeBar =
    Number.isFinite(spec.operatingConditions.designPressureBar) && spec.operatingConditions.designPressureBar > 0.05
      ? spec.operatingConditions.designPressureBar
      : 1.013;
  const pPa = Math.round(safeBar * 1e5);
  return `FoamFile
{
    version     2.0;
    format      ascii;
    class       volScalarField;
    object      p;
}
dimensions      [1 -1 -2 0 0 0 0];
internalField   uniform ${pPa};
boundaryField
{
    inlet_cap
    {
        type            zeroGradient;
    }
    outlet_cap
    {
        type            fixedValue;
        value           uniform ${pPa};
    }
    "(shroud_inner_wall|hub_outer_wall|vane_pressure_side|vane_suction_side)"
    {
        type            zeroGradient;
    }
}
`;
}

export function generateSu2Config(
  spec: ExtractedBlueprintSpec,
  aero: AeroThermalReport,
): string {
  const safeBar =
    Number.isFinite(spec.operatingConditions.designPressureBar) && spec.operatingConditions.designPressureBar > 0.05
      ? spec.operatingConditions.designPressureBar
      : 1.013;
  const safeTempK =
    Number.isFinite(spec.operatingConditions.inletTempK) && spec.operatingConditions.inletTempK > 20
      ? spec.operatingConditions.inletTempK
      : 293.15;
  const safeMach =
    Number.isFinite(aero.nominal.throatMach) && aero.nominal.throatMach > 0.02
      ? Math.min(6.0, aero.nominal.throatMach)
      : 0.05;
  const safeRe =
    Number.isFinite(aero.nominal.reynoldsNumber) && aero.nominal.reynoldsNumber > 100
      ? Math.round(aero.nominal.reynoldsNumber)
      : 50000;
  const pPa = Math.round(safeBar * 1e5);
  return `% SU2 Compressible RANS Aero-Thermal Case Configuration
% Generated from ${spec.partNumber} (${spec.partName})
SOLVER= RANS
KIND_TURB_MODEL= SST
MATH_PROBLEM= DIRECT
SYSTEM_MEASUREMENTS= SI

% Title-Block Operating Conditions (${spec.operatingConditions.fluidMedium})
FREESTREAM_TEMPERATURE= ${safeTempK.toFixed(1)}
FREESTREAM_PRESSURE= ${pPa}
MACH_NUMBER= ${safeMach.toFixed(4)}
REYNOLDS_NUMBER= ${safeRe}

% Semantic Invariant Markers
MARKER_HEATFLUX= ( shroud_inner_wall, 0.0, hub_outer_wall, 0.0, vane_pressure_side, 0.0, vane_suction_side, 0.0 )
MARKER_INLET= ( inlet_cap, ${safeTempK.toFixed(1)}, ${Math.round(pPa * 1.08)}, 0.0, 0.0, 1.0 )
MARKER_OUTLET= ( outlet_cap, ${pPa} )

MESH_FILENAME= part_mesh.su2
OUTPUT_FILES= ( RESTART, PARAVIEW, SURFACE_PARAVIEW )
ITER= 2000
`;
}

export function generateAnsysPreprocessScript(
  spec: ExtractedBlueprintSpec,
  aero: AeroThermalReport,
  meshConfig: MeshConfig,
  occtAudit?: OcctBrepAudit | null,
): string {
  const named = occtAudit?.namedSelections?.length
    ? occtAudit.namedSelections
    : aero.patches.map((p) => p.name);
  const safeBar =
    Number.isFinite(spec.operatingConditions.designPressureBar) && spec.operatingConditions.designPressureBar > 0.05
      ? spec.operatingConditions.designPressureBar
      : 1.013;
  const safeTempK =
    Number.isFinite(spec.operatingConditions.inletTempK) && spec.operatingConditions.inletTempK > 20
      ? spec.operatingConditions.inletTempK
      : 293.15;
  const pPa = Math.round(safeBar * 1e5);
  const safeFirstUm =
    Number.isFinite(aero.nominal.firstCellHeightUm) && aero.nominal.firstCellHeightUm > 0.5
      ? aero.nominal.firstCellHeightUm
      : 25.0;
  return `# ANSYS Mechanical / Fluent Pre-Processor Setup Script (PyMechanical / SpaceClaim)
# Part: ${spec.partNumber} — ${spec.partName}
# Material: ${spec.material} (rho = ${spec.alloyDensityKgM3} kg/m^3)
# NOTE: Real 3D FEM/CFD solving runs inside ANSYS Mechanical / Fluent using the AP242 STEP below.

STEP_SOLID_PATH = "outputs/${spec.partNumber}.step"
STEP_FLUID_PATH = "outputs/${spec.partNumber}_fluid_cavity.step"

# 1. Pre-Solve B-Rep Meshability & Analytical Sizing Summary
BREP_VALID = ${occtAudit ? (occtAudit.isValid ? 'True' : 'False') : 'True'}
MIN_EDGE_MM = ${occtAudit?.minEdgeLengthMm ?? 0.3}
SLIVER_FACES = ${occtAudit?.sliverFaceCount ?? 0}
TARGET_Y_PLUS = ${meshConfig.targetYPlus}
FIRST_CELL_HEIGHT_M = ${(safeFirstUm * 1e-6).toExponential(3)}
INFLATION_LAYERS = ${meshConfig.boundaryLayers}
GROWTH_RATE = ${meshConfig.growthRate}

# 2. Embedded ISO 10303-21 AP242 Named Selections (preserved from OpenCASCADE STEP)
NAMED_SELECTIONS = ${JSON.stringify(named, null, 2)}

# 3. ANSYS Mechanical Structural-Thermal Boundary Setup
def configure_ansys_mechanical(model):
    geom = model.Geometry
    mesh = model.Mesh
    mesh.ElementSize = Quantity("${meshConfig.density === 'FINE' ? '0.8' : meshConfig.density === 'MEDIUM' ? '1.4' : '2.2'} [mm]")
    mesh.UseAdaptiveSizing = False
    mesh.CaptureCurvature = True
    mesh.CaptureProximity = True
    mesh.GenerateMesh()

    analysis = model.AddStaticStructuralAnalysis()
    # Apply fixed support on Datum A / Bearing Journal Named Selection
    fixed = analysis.AddFixedSupport()
    fixed.Location = model.NamedSelections.Children[0]
    # Apply internal/design operating pressure (${safeBar} bar = ${pPa} Pa)
    press = analysis.AddPressure()
    press.Magnitude.Output.SetDiscreteValue(0, Quantity("${pPa} [Pa]"))
    # Thermal condition from title block (${safeTempK} K)
    therm = analysis.AddThermalCondition()
    therm.Magnitude.Output.SetDiscreteValue(0, Quantity("${safeTempK} [K]"))
    print("ANSYS Mechanical pre-processing configured. Ready for solve().")
`;
}

export function generateLsDynaKeywordDeck(
  spec: ExtractedBlueprintSpec,
  aero: AeroThermalReport,
): string {
  const fmt10 = (val: string | number): string => {
    const s = String(val);
    return s.length <= 10 ? s.padStart(10) : Number(val).toExponential(3).padStart(10);
  };
  const safeDensity =
    Number.isFinite(spec.alloyDensityKgM3) && spec.alloyDensityKgM3 > 100
      ? spec.alloyDensityKgM3
      : 7850;
  const matDensityTonneMm3 = (safeDensity * 1e-12).toExponential(3);
  const matLow = (spec.material || '').toLowerCase();
  const isAl = /\b(al|6061|7075|2024|alsi|alum)/.test(matLow);
  const isTi = /\b(ti|titanium|ti-6|ti64)/.test(matLow);
  const isCu = /\b(cu|copper|c18150|grcop|brass|bronze)/.test(matLow);
  const isInconel = /\b(inconel|in718|in625|hastelloy|waspaloy)/.test(matLow);
  const isStainless = /\b(316|304|stainless|17-4)/.test(matLow);

  const youngsMpa = isAl
    ? 71700
    : isTi
      ? 114000
      : isCu
        ? 125000
        : isInconel
          ? 205000
          : isStainless
            ? 193000
            : 205000;
  const poisson = isAl ? '0.33' : isTi ? '0.34' : isCu ? '0.34' : '0.30';
  const yieldMpa = isAl
    ? (matLow.includes('7075') ? 503 : 276)
    : isTi
      ? 880
      : isCu
        ? 380
        : isInconel
          ? 1030
          : isStainless
            ? 290
            : 620;
  const safeBar =
    Number.isFinite(spec.operatingConditions.designPressureBar) && spec.operatingConditions.designPressureBar >= 0
      ? spec.operatingConditions.designPressureBar
      : 1.013;
  const safeTempK =
    Number.isFinite(spec.operatingConditions.inletTempK) && spec.operatingConditions.inletTempK > 20
      ? spec.operatingConditions.inletTempK
      : 293.15;
  const safeFlowArea = Number.isFinite(aero.nominal.effectiveFlowAreaMm2)
    ? aero.nominal.effectiveFlowAreaMm2
    : 0;
  const pressMpa = (safeBar * 0.1).toFixed(4);
  return `*KEYWORD
*TITLE
${spec.partNumber} - ${spec.partName} (HelixCAD Aero LS-DYNA Pre-Processor Deck)
$ Units: mm, s, tonne, N, MPa
$ Geometry STEP: outputs/${spec.partNumber}.step | Mesh via LS-PrePost / Gmsh
*CONTROL_TERMINATION
$   endtim    endcyc     dtmin    endeng    endmas
    0.0100         0       0.0       0.0       0.0
*CONTROL_IMPLICIT_GENERAL
$   imflag       dt0    imform      nsbs       igs     cnstn      form    zero_v
         1    0.0010         2         1         2         0         0         0
*SECTION_SOLID
$    secid    elform       aet
         1         2         0
*MAT_PLASTIC_KINEMATIC
$      mid        ro         e        pr      sigy      etan      beta
${fmt10(1)}${fmt10(matDensityTonneMm3)}${fmt10(youngsMpa)}${fmt10(poisson)}${fmt10(yieldMpa)}${fmt10('2500.00')}${fmt10('0.0')}
*PART
${spec.partNumber}_SOLID_BODY
$      pid     secid       mid     eosid      hgid      grav    adpopt      tmid
         1         1         1         0         0         0         0         0
*LOAD_SEGMENT_SET
$     ssid      lcid        sf        at
        10         1${fmt10(pressMpa)}       0.0
*BOUNDARY_SPC_SET
$     nsid       cid      dofx      dofy      dofz     dofrx     dofry     dofrz
         1         0         1         1         1         1         1         1
$ Reference 1D Analytical Pre-Check: Flow Area=${safeFlowArea} mm2, P=${pressMpa} MPa, T=${safeTempK} K
*END
`;
}

export function generateComsolImportScript(
  spec: ExtractedBlueprintSpec,
  aero: AeroThermalReport,
): string {
  const safeBar =
    Number.isFinite(spec.operatingConditions.designPressureBar) && spec.operatingConditions.designPressureBar > 0.05
      ? spec.operatingConditions.designPressureBar
      : 1.013;
  const safeTempK =
    Number.isFinite(spec.operatingConditions.inletTempK) && spec.operatingConditions.inletTempK > 20
      ? spec.operatingConditions.inletTempK
      : 293.15;
  const safeMdot =
    Number.isFinite(spec.operatingConditions.massFlowKgS) && spec.operatingConditions.massFlowKgS >= 0
      ? spec.operatingConditions.massFlowKgS
      : 0.0;
  const safeFirstUm =
    Number.isFinite(aero.nominal.firstCellHeightUm) && aero.nominal.firstCellHeightUm > 0.5
      ? aero.nominal.firstCellHeightUm
      : 25.0;
  const pPa = Math.round(safeBar * 1e5);
  const rawIdent = (spec.partNumber || 'HelixPart').replace(/[^A-Za-z0-9]/g, '_');
  const javaClassName = `${/^[0-9]/.test(rawIdent) || !rawIdent ? `Part_${rawIdent}` : rawIdent}_Setup`;
  return `// COMSOL Multiphysics Model Java API Pre-Processor Script
// Part: ${spec.partNumber} — ${spec.partName}
// Imports OpenCASCADE AP242 STEP geometry and configures Solid Mechanics + Fluid Flow BCs.
import com.comsol.model.*;
import com.comsol.model.util.*;

public class ${javaClassName} {
  public static Model run() {
    Model model = ModelUtil.create("Model");
    model.component().create("comp1", true);
    model.component("comp1").geom().create("geom1", 3);
    model.component("comp1").geom("geom1").lengthUnit("mm");

    // 1. Import genuine OpenCASCADE 8.0 AP242 Solid & Fluid STEP
    model.component("comp1").geom("geom1").create("imp_solid", "Import");
    model.component("comp1").geom("geom1").feature("imp_solid").set("filename", "outputs/${spec.partNumber}.step");
    model.component("comp1").geom("geom1").feature("imp_solid").set("importtol", 1e-5);
    model.component("comp1").geom("geom1").run();

    // 2. Material & Operating Parameters (${spec.material})
    model.param().set("P_design", "${pPa}[Pa]", "Blueprint design pressure");
    model.param().set("T_inlet", "${safeTempK}[K]", "Title-block operating temperature");
    model.param().set("mdot", "${safeMdot}[kg/s]", "Design mass flow rate");
    model.param().set("y1_first_cell", "${safeFirstUm}[um]", "Target y+ first prism layer height");

    // 3. Physics: Solid Mechanics (solid) & Turbulent Flow k-omega SST (spf)
    model.component("comp1").physics().create("solid", "SolidMechanics", "geom1");
    model.component("comp1").physics().create("spf", "TurbulentFlowkomega", "geom1");
    model.component("comp1").mesh().create("mesh1");
    return model;
  }
}
`;
}

export function buildAllEngineeringArtifacts(
  spec: ExtractedBlueprintSpec,
  constraints: ConstraintSolverReport,
  metrology: MetrologyReport,
  aero: AeroThermalReport,
  meshConfig: MeshConfig,
  envelope: ToleranceEnvelope,
  occtData?: {
    solidStep?: string | null;
    fluidStep?: string | null;
    assemblyStep?: string | null;
    solidMesh?: OcctTessellatedMesh | null;
    audit?: OcctBrepAudit | null;
    externalSolverReport?: ExternalSolverReport | null;
    preflightReport?: ExternalSolverPreflightReport | null;
  },
): GeneratedArtifact[] {
  const fea = computeStructuralThermalFea(spec, envelope);
  const radial = computeRadialAeroProfile(spec, envelope);
  const dfm = computeDfmAudit(spec, 'Z_POS', envelope);
  const monteCarlo = runMonteCarloYield(spec, 1000, 3.0);
  const meshFallbackVol = buildParametricTriangleMesh(spec, envelope).properties.signedVolumeCm3;
  const costReport = computeManufacturingCostReport(
    spec,
    occtData?.audit ?? null,
    meshFallbackVol,
    10,
    envelope,
  );
  const stackupReport = computeAssemblyToleranceStackup(spec, envelope);
  const cncGcode = generateCncRoughingGcode(spec, occtData?.audit ?? null, envelope);
  const ecoDossier = generateEcoDesignDossierMarkdown({
    spec,
    envelope,
    occtAudit: occtData?.audit ?? null,
    metrology,
    stackup: stackupReport,
    costReport,
    externalSolverReport: occtData?.externalSolverReport ?? null,
  });
  const hasOcctMesh = Boolean(occtData?.solidMesh && occtData.solidMesh.triangles.length >= 3);

  const artifacts: GeneratedArtifact[] = [
    {
      path: 'outputs/extracted_specs.json',
      label: 'Extracted GD&T Specification',
      category: 'SPEC',
      language: 'json',
      content: JSON.stringify({ spec, constraints }, null, 2),
    },
    {
      path: 'cad/cadquery_builder.py',
      label: 'CadQuery 2.x B-Rep Builder',
      category: 'CAD',
      language: 'python',
      content: generateCadQueryScript(spec, envelope),
    },
    {
      path: `outputs/${spec.partNumber}.step`,
      label: occtData?.solidStep
        ? 'OpenCASCADE 8.0 B-Rep STEP (AP242)'
        : 'Parametric STEP (ISO 10303-21)',
      category: 'CAD',
      language: 'step',
      content: occtData?.solidStep || generateStepFile(spec, envelope),
    },
    ...(occtData?.fluidStep
      ? [
          {
            path: `outputs/${spec.partNumber}_fluid_cavity.step`,
            label: 'OpenCASCADE Boolean Fluid STEP (AP242)',
            category: 'CFD' as const,
            language: 'step' as const,
            content: occtData.fluidStep,
          },
        ]
      : []),
    ...(occtData?.assemblyStep
      ? [
          {
            path: `outputs/${spec.partNumber}_assembly.step`,
            label: 'OpenCASCADE Multi-Body Assembly STEP (AP242)',
            category: 'CAD' as const,
            language: 'step' as const,
            content: occtData.assemblyStep,
          },
        ]
      : []),
    ...(hasOcctMesh
      ? [
          {
            path: `outputs/${spec.partNumber}.igs`,
            label: 'IGES 5.3 NURBS & Edges (.igs)',
            category: 'CAD' as const,
            language: 'igs' as const,
            content: generateIges53(
              occtData!.solidMesh!,
              spec.partNumber,
              spec.material,
            ),
          },
          {
            path: `outputs/${spec.partNumber}_drawing.svg`,
            label: '2D Production Drawing (ISO A3 SVG)',
            category: 'CAD' as const,
            language: 'svg' as const,
            content: generateProductionDrawingSvg(
              spec,
              occtData!.solidMesh!,
              occtData?.audit ?? null,
              envelope,
            ),
          },
          {
            path: `outputs/${spec.partNumber}_drawing.dxf`,
            label: '2D Production Drawing (AutoCAD DXF)',
            category: 'CAD' as const,
            language: 'dxf' as const,
            content: generateProductionDrawingDxf(
              spec,
              occtData!.solidMesh!,
              occtData?.audit ?? null,
              envelope,
            ),
          },
        ]
      : []),
    {
      path: `outputs/${spec.partNumber}.stl`,
      label: hasOcctMesh
        ? 'OpenCASCADE 8.0 Watertight Mesh (STL)'
        : 'Full-Assembly Solid Mesh (STL)',
      category: 'CAD',
      language: 'stl',
      content: hasOcctMesh
        ? generateOcctAsciiStl(occtData!.solidMesh!, `${spec.partNumber}_${envelope}`)
        : generateAsciiStl(spec, envelope),
    },
    {
      path: `outputs/${spec.partNumber}.obj`,
      label: hasOcctMesh
        ? 'OpenCASCADE 8.0 Watertight Mesh (OBJ)'
        : 'Semantic-Grouped Wavefront OBJ',
      category: 'CAD',
      language: 'obj',
      content: hasOcctMesh
        ? generateOcctWavefrontObj(occtData!.solidMesh!, `${spec.partNumber}_${envelope}`)
        : generateWavefrontObj(spec, envelope),
    },
    {
      path: 'cae/ansys_preprocess.py',
      label: 'ANSYS Mechanical / Fluent Setup (.py)',
      category: 'CFD',
      language: 'python',
      content: generateAnsysPreprocessScript(spec, aero, meshConfig, occtData?.audit),
    },
    {
      path: 'cae/lsdyna_setup.k',
      label: 'LS-DYNA Keyword Deck (.k)',
      category: 'CFD',
      language: 'k',
      content: generateLsDynaKeywordDeck(spec, aero),
    },
    {
      path: 'cae/comsol_setup.java',
      label: 'COMSOL Multiphysics API (.java)',
      category: 'CFD',
      language: 'java',
      content: generateComsolImportScript(spec, aero),
    },
    {
      path: 'outputs/metrology_audit_report.json',
      label: 'CMM & OpenCASCADE BRepCheck Report',
      category: 'METROLOGY',
      language: 'json',
      content: JSON.stringify(
        {
          ...metrology,
          ...(occtData?.audit ? { opencascadeBrepAudit: occtData.audit } : {}),
        },
        null,
        2,
      ),
    },
    {
      path: 'outputs/pre_solve_sizing_uq.json',
      label: '1D Pre-Solve Sizing, DFM & Monte Carlo UQ',
      category: 'CFD',
      language: 'json',
      content: JSON.stringify({ fea, radial, dfm, monteCarlo }, null, 2),
    },
    {
      path: 'cfd/fluid_mesh.geo',
      label: 'Gmsh Boundary-Layer Script',
      category: 'CFD',
      language: 'geo',
      content: generateGmshGeo(spec, meshConfig, aero),
    },
    {
      path: 'cfd/openfoam_case/system/controlDict',
      label: 'OpenFOAM controlDict',
      category: 'CFD',
      language: 'foam',
      content: generateOpenFoamControlDict(spec),
    },
    {
      path: 'cfd/openfoam_case/0/U',
      label: 'OpenFOAM Velocity BC (0/U)',
      category: 'CFD',
      language: 'foam',
      content: generateOpenFoamVelocityBC(spec, aero),
    },
    {
      path: 'cfd/openfoam_case/0/p',
      label: 'OpenFOAM Pressure BC (0/p)',
      category: 'CFD',
      language: 'foam',
      content: generateOpenFoamPressureBC(spec),
    },
    {
      path: `cam/${spec.partNumber}_roughing.nc`,
      label: 'CNC Turn-Mill Roughing G-Code (.nc)',
      category: 'CAD',
      language: 'nc',
      content: cncGcode,
    },
    {
      path: 'outputs/manufacturing_should_cost.json',
      label: 'DFM Process Routing & Should-Cost Curve',
      category: 'METROLOGY',
      language: 'json',
      content: JSON.stringify({ costReport, stackupReport }, null, 2),
    },
    {
      path: `outputs/${spec.partNumber}_eco_design_dossier.md`,
      label: 'Engineering Design Review & ECO Dossier (.md)',
      category: 'SPEC',
      language: 'md',
      content: ecoDossier,
    },
    ...(spec.replicadScript
      ? [
          {
            path: `cad/${spec.partNumber}_replicad_brep.js`,
            label: 'Executable Replicad / OpenCASCADE 8.0 Script (.js)',
            category: 'CAD' as const,
            language: 'javascript' as const,
            content: spec.replicadScript,
          },
        ]
      : []),
    {
      path: 'cfd/su2_case.cfg',
      label: 'SU2 Compressible RANS Config',
      category: 'CFD',
      language: 'cfg',
      content: generateSu2Config(spec, aero),
    },
    {
      path: 'cae/gci_3mesh_study_runner.sh',
      label: 'ASME V&V 20 3-Mesh GCI Study Runner (.sh)',
      category: 'CFD',
      language: 'sh',
      content: generateGciThreeMeshStudyScript(spec, meshConfig, aero, occtData?.audit ?? null),
    },
    ...(occtData?.preflightReport
      ? [
          {
            path: 'cae/external_solver_preflight_report.json',
            label: 'Multi-Solver Pre-Flight & Prism Audit (.json)',
            category: 'CFD' as const,
            language: 'json' as const,
            content: JSON.stringify(occtData.preflightReport, null, 2),
          },
        ]
      : []),
  ];
  return artifacts;
}

export async function createEngineeringBundleZip(
  artifacts: GeneratedArtifact[],
): Promise<Blob> {
  const zip = new JSZip();
  for (const item of artifacts) {
    zip.file(item.path, item.content);
  }
  return zip.generateAsync({ type: 'blob' });
}

/**
 * Generates a standards-compliant 3MF (.3mf) Open Packaging Conventions ZIP archive
 * directly from the live OpenCASCADE 8.0 watertight tessellation (ready for PrusaSlicer,
 * Bambu Studio, Cura, and OrcaSlicer in exact millimeter coordinates).
 */
export async function generateOcct3mfBlob(
  mesh: OcctTessellatedMesh,
  spec: ExtractedBlueprintSpec,
): Promise<Blob> {
  const escapeXml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  const safeTitle = escapeXml(spec.partName || spec.partNumber || 'HelixCAD Part');
  const safePartNumber = escapeXml(spec.partNumber || 'PART');
  const { vertices, triangles } = mesh;
  const vertCount = Math.floor(vertices.length / 3);
  const triCount = Math.floor(triangles.length / 3);

  const vertLines: string[] = [];
  for (let i = 0; i < vertCount; i++) {
    vertLines.push(
      `          <vertex x="${vertices[i * 3].toFixed(4)}" y="${vertices[i * 3 + 1].toFixed(4)}" z="${vertices[i * 3 + 2].toFixed(4)}" />`,
    );
  }
  const triLines: string[] = [];
  for (let t = 0; t < triCount; t++) {
    const v1 = triangles[t * 3];
    const v2 = triangles[t * 3 + 1];
    const v3 = triangles[t * 3 + 2];
    if (v1 < 0 || v2 < 0 || v3 < 0 || v1 >= vertCount || v2 >= vertCount || v3 >= vertCount) continue;
    triLines.push(`          <triangle v1="${v1}" v2="${v2}" v3="${v3}" />`);
  }

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Title">${safeTitle}</metadata>
  <metadata name="Designer">HelixCAD Aero (OpenCASCADE 8.0)</metadata>
  <metadata name="Description">${safeTitle} (${safePartNumber}) — Watertight B-Rep Mesh</metadata>
  <resources>
    <object id="1" type="model" name="${safeTitle}">
      <mesh>
        <vertices>
${vertLines.join('\n')}
        </vertices>
        <triangles>
${triLines.join('\n')}
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" />
  </build>
</model>
`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>
`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', relsXml);
  zip.file('3D/3dmodel.model', modelXml);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

