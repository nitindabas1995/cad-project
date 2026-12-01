import { getFeatureMap } from './constraintSolver';
import type { OcctBrepAudit } from './occtTypes';
import type { ExtractedBlueprintSpec, ToleranceEnvelope } from './types';

export type ManufacturingProcessId =
  | 'CNC_5AXIS'
  | 'DMLS_LPBF'
  | 'INVESTMENT_CASTING';

export interface ProcessQuote {
  processId: ManufacturingProcessId;
  processName: string;
  feasibility: 'OPTIMAL' | 'FEASIBLE' | 'CHALLENGING';
  feasibilityNote: string;
  leadTimeDays: number;
  unitCostUsd: number;
  breakdown: {
    materialUsd: number;
    machineOrBuildUsd: number;
    setupAmortizedUsd: number;
    postProcessUsd: number;
    cmmInspectionUsd: number;
  };
  cycleTimeHours: number;
}

export interface BatchVolumePoint {
  qty: number;
  cncUnitUsd: number;
  dmlsUnitUsd: number;
  castingUnitUsd: number;
  recommended: ManufacturingProcessId;
}

export interface ManufacturingCostReport {
  alloyProfile: string;
  exactPartVolumeCm3: number;
  billetVolumeCm3: number;
  buyToFlyRatio: number;
  materialRemovalPct: number;
  partMassGrams: number;
  billetMassGrams: number;
  batchQty: number;
  recommendedProcess: ManufacturingProcessId;
  quotes: ProcessQuote[];
  volumeCurve: BatchVolumePoint[];
}

interface AlloyCostProfile {
  label: string;
  billetUsdPerKg: number;
  powderUsdPerKg: number;
  cncMachinability: number; // 1.0 = steel baseline, 0.25 = Inconel, 2.2 = Aluminum
  dmlsScanRateCm3PerHr: number;
}

function detectAlloyCostProfile(material: string): AlloyCostProfile {
  const m = material.toLowerCase();
  if (m.includes('inconel') || m.includes('718') || m.includes('ni')) {
    return {
      label: 'Inconel 718 Superalloy',
      billetUsdPerKg: 78,
      powderUsdPerKg: 145,
      cncMachinability: 0.28,
      dmlsScanRateCm3PerHr: 12.5,
    };
  }
  if (m.includes('ti-6al') || m.includes('titanium') || m.includes('ti64')) {
    return {
      label: 'Ti-6Al-4V Grade 5',
      billetUsdPerKg: 64,
      powderUsdPerKg: 210,
      cncMachinability: 0.36,
      dmlsScanRateCm3PerHr: 15.0,
    };
  }
  if (m.includes('copper') || m.includes('c18150') || m.includes('cu')) {
    return {
      label: 'CuCrZr (C18150)',
      billetUsdPerKg: 34,
      powderUsdPerKg: 118,
      cncMachinability: 0.85,
      dmlsScanRateCm3PerHr: 11.0,
    };
  }
  if (m.includes('al') || m.includes('7075') || m.includes('6061')) {
    return {
      label: 'Aerospace Aluminum (7075 / AlSi10Mg)',
      billetUsdPerKg: 14,
      powderUsdPerKg: 68,
      cncMachinability: 2.3,
      dmlsScanRateCm3PerHr: 28.0,
    };
  }
  return {
    label: 'Stainless / Alloy Steel (316L / 4140)',
    billetUsdPerKg: 18,
    powderUsdPerKg: 74,
    cncMachinability: 0.78,
    dmlsScanRateCm3PerHr: 16.5,
  };
}

/**
 * Computes multi-process aerospace DFM feasibility, Buy-to-Fly ratio, and should-cost
 * routing across 5-Axis CNC Mill-Turn, DMLS Metal AM, and Investment Casting from
 * live OpenCASCADE 8.0 B-Rep volume & bounding box metrics.
 */
export function computeManufacturingCostReport(
  spec: ExtractedBlueprintSpec,
  occtAudit: OcctBrepAudit | null,
  fallbackVolumeCm3: number,
  batchQty = 10,
  envelope: ToleranceEnvelope = 'NOMINAL',
): ManufacturingCostReport {
  const f = getFeatureMap(spec, envelope);
  const qty = Math.max(1, Math.round(batchQty));
  const alloy = detectAlloyCostProfile(spec.material);

  const exactVolCm3 = Math.max(
    2.5,
    occtAudit?.volumeCm3 ?? fallbackVolumeCm3,
  );
  const densityGPerCm3 = spec.alloyDensityKgM3 / 1000;
  const partMassGrams = exactVolCm3 * densityGPerCm3;

  // Determine whether stock is prismatic plate/block vs cylindrical bar stock
  const isPrismatic =
    spec.partFamily === 'custom_program' && spec.cadProgram?.base.kind === 'extrude';
  const bbox = occtAudit?.boundingBoxMm ?? [
    Math.max(f.flange_od || 40, f.shroud_od || 40),
    Math.max(f.flange_od || 40, f.shroud_od || 40),
    f.axial_length || 40,
  ];
  const outerDiaMm = Math.max(bbox[0], bbox[1]) + 4.0;
  const stockLenMm = Math.max(bbox[2], 4) + 6.0;
  const billetVolumeCm3 = isPrismatic
    ? ((bbox[0] + 6.0) * (bbox[1] + 6.0) * (bbox[2] + 4.0)) / 1000
    : (Math.PI * Math.pow(outerDiaMm / 2, 2) * stockLenMm) / 1000;
  const billetMassGrams = billetVolumeCm3 * densityGPerCm3;

  const buyToFlyRatio = Math.max(1.05, billetVolumeCm3 / exactVolCm3);
  const materialRemovalPct = Math.max(
    0,
    Math.min(97, (1 - exactVolCm3 / billetVolumeCm3) * 100),
  );
  const removedVolCm3 = Math.max(0, billetVolumeCm3 - exactVolCm3);

  const hasComplexInternalVanes =
    spec.partFamily === 'axial_swirler' ||
    spec.partFamily === 'coaxial_injector' ||
    (spec.cadProgram?.operations ?? []).some(
      (op) => op.op === 'polar_blade_array' || op.op === 'shell',
    );
  const faceCount = occtAudit?.faceCount ?? 48;

  const evalForQty = (q: number): ProcessQuote[] => {
    // 1. 5-Axis CNC Mill-Turn / 3-Axis Prismatic CNC
    const mrrCm3PerHr = 115 * alloy.cncMachinability;
    const roughHrs = removedVolCm3 / Math.max(12, mrrCm3PerHr);
    const finishHrs =
      (faceCount * 0.018 + (hasComplexInternalVanes ? 1.85 : 0.45)) /
      Math.max(0.3, Math.sqrt(alloy.cncMachinability));
    const cncCycleHrs = Number(Math.max(0.45, roughHrs + finishHrs).toFixed(2));
    const cncRatePerHr = hasComplexInternalVanes ? 155 : isPrismatic ? 105 : 115;
    const cncSetupTotal = hasComplexInternalVanes ? 680 : isPrismatic ? 240 : 340;
    const cncMat = (billetMassGrams / 1000) * alloy.billetUsdPerKg;
    const cncMachine = cncCycleHrs * cncRatePerHr;
    const cncSetupAmort = cncSetupTotal / q;
    const cncPost = hasComplexInternalVanes ? 85 : 32;
    const cncCmm = 42 + 120 / q;

    const cncQuote: ProcessQuote = {
      processId: 'CNC_5AXIS',
      processName: hasComplexInternalVanes
        ? '5-Axis CNC Mill-Turn'
        : isPrismatic
          ? '3-Axis VMC Prismatic Milling'
          : 'CNC Turn-Mill (2/4-Axis)',
      feasibility:
        hasComplexInternalVanes && buyToFlyRatio > 3.2
          ? 'CHALLENGING'
          : buyToFlyRatio > 2.2
            ? 'FEASIBLE'
            : 'OPTIMAL',
      feasibilityNote: hasComplexInternalVanes
        ? `Deep internal passages & ${buyToFlyRatio.toFixed(1)}:1 buy-to-fly require 5-axis lollipop endmills.`
        : isPrismatic
          ? `Prismatic plate billet (${(bbox[0] + 6).toFixed(0)}×${(bbox[1] + 6).toFixed(0)}×${(bbox[2] + 4).toFixed(0)} mm) — ${buyToFlyRatio.toFixed(1)}:1 buy-to-fly.`
          : `Clean turned/milled bar-stock surfaces with ${buyToFlyRatio.toFixed(1)}:1 buy-to-fly ratio.`,
      leadTimeDays: q <= 10 ? 7 : 14,
      unitCostUsd: Number(
        (cncMat + cncMachine + cncSetupAmort + cncPost + cncCmm).toFixed(2),
      ),
      breakdown: {
        materialUsd: Number(cncMat.toFixed(2)),
        machineOrBuildUsd: Number(cncMachine.toFixed(2)),
        setupAmortizedUsd: Number(cncSetupAmort.toFixed(2)),
        postProcessUsd: Number(cncPost.toFixed(2)),
        cmmInspectionUsd: Number(cncCmm.toFixed(2)),
      },
      cycleTimeHours: cncCycleHrs,
    };

    // 2. DMLS / LPBF Metal Additive Manufacturing + Finish Machining of Datum Faces
    const buildLayers = Math.ceil(stockLenMm / 0.04); // 40 um layer height
    const recoatHrs = (buildLayers * 9.5) / 3600;
    const laserHrs = (exactVolCm3 * 1.14) / alloy.dmlsScanRateCm3PerHr;
    const partsPerPlate = Math.max(
      1,
      Math.min(q, Math.floor(240 / Math.max(28, outerDiaMm)) ** 2),
    );
    const dmlsCycleHrs = Number(
      (laserHrs + recoatHrs / partsPerPlate).toFixed(2),
    );
    const dmlsMat = ((partMassGrams * 1.22) / 1000) * alloy.powderUsdPerKg;
    const dmlsBuild = dmlsCycleHrs * 98;
    const dmlsSetupAmort = 260 / q;
    const dmlsPost = 135 + 240 / Math.max(1, Math.min(q, 8));
    const dmlsCmm = 48 + 90 / q;

    const dmlsQuote: ProcessQuote = {
      processId: 'DMLS_LPBF',
      processName: 'DMLS / LPBF Metal 3D Print + HIP',
      feasibility: hasComplexInternalVanes || buyToFlyRatio >= 2.8 ? 'OPTIMAL' : 'FEASIBLE',
      feasibilityNote:
        hasComplexInternalVanes || buyToFlyRatio >= 2.8
          ? `Eliminates ${materialRemovalPct.toFixed(0)}% billet waste & builds internal channels monolithic.`
          : `Rapid low-volume option (${partsPerPlate}/plate nesting); finish-machine Datum A/B faces.`,
      leadTimeDays: q <= 10 ? 5 : 11,
      unitCostUsd: Number(
        (dmlsMat + dmlsBuild + dmlsSetupAmort + dmlsPost + dmlsCmm).toFixed(2),
      ),
      breakdown: {
        materialUsd: Number(dmlsMat.toFixed(2)),
        machineOrBuildUsd: Number(dmlsBuild.toFixed(2)),
        setupAmortizedUsd: Number(dmlsSetupAmort.toFixed(2)),
        postProcessUsd: Number(dmlsPost.toFixed(2)),
        cmmInspectionUsd: Number(dmlsCmm.toFixed(2)),
      },
      cycleTimeHours: dmlsCycleHrs,
    };

    // 3. Investment Casting + Finish CNC
    const waxToolingUsd = hasComplexInternalVanes ? 14500 : 8200;
    const castMat = ((partMassGrams * 1.38) / 1000) * (alloy.billetUsdPerKg * 0.72);
    const castProcess = 48 + exactVolCm3 * 0.32 + (hasComplexInternalVanes ? 42 : 12);
    const castSetupAmort = waxToolingUsd / q;
    const castPost = 58;
    const castCmm = 30 + 110 / q;

    const castQuote: ProcessQuote = {
      processId: 'INVESTMENT_CASTING',
      processName: 'Investment Casting + Finish CNC',
      feasibility: q >= 100 ? 'OPTIMAL' : q >= 25 ? 'FEASIBLE' : 'CHALLENGING',
      feasibilityNote:
        q < 50
          ? `Wax/ceramic tooling ($${(waxToolingUsd / 1000).toFixed(1)}k) dominates unit cost below 50 pcs.`
          : `Lowest recurring aerospace cost at volume after tooling amortization.`,
      leadTimeDays: 32,
      unitCostUsd: Number(
        (castMat + castProcess + castSetupAmort + castPost + castCmm).toFixed(2),
      ),
      breakdown: {
        materialUsd: Number(castMat.toFixed(2)),
        machineOrBuildUsd: Number(castProcess.toFixed(2)),
        setupAmortizedUsd: Number(castSetupAmort.toFixed(2)),
        postProcessUsd: Number(castPost.toFixed(2)),
        cmmInspectionUsd: Number(castCmm.toFixed(2)),
      },
      cycleTimeHours: Number((0.42 + exactVolCm3 * 0.004).toFixed(2)),
    };

    return [cncQuote, dmlsQuote, castQuote];
  };

  const quotes = evalForQty(qty);
  const pickBest = (qs: ProcessQuote[]): ManufacturingProcessId => {
    const scored = [...qs].sort((a, b) => {
      const penA = a.feasibility === 'CHALLENGING' ? 1.25 : 1.0;
      const penB = b.feasibility === 'CHALLENGING' ? 1.25 : 1.0;
      return a.unitCostUsd * penA - b.unitCostUsd * penB;
    });
    return scored[0].processId;
  };

  const volumeCurve: BatchVolumePoint[] = [1, 10, 50, 250, 1000].map((vQty) => {
    const vq = evalForQty(vQty);
    return {
      qty: vQty,
      cncUnitUsd: vq[0].unitCostUsd,
      dmlsUnitUsd: vq[1].unitCostUsd,
      castingUnitUsd: vq[2].unitCostUsd,
      recommended: pickBest(vq),
    };
  });

  return {
    alloyProfile: alloy.label,
    exactPartVolumeCm3: Number(exactVolCm3.toFixed(2)),
    billetVolumeCm3: Number(billetVolumeCm3.toFixed(2)),
    buyToFlyRatio: Number(buyToFlyRatio.toFixed(2)),
    materialRemovalPct: Number(materialRemovalPct.toFixed(1)),
    partMassGrams: Number(partMassGrams.toFixed(1)),
    billetMassGrams: Number(billetMassGrams.toFixed(1)),
    batchQty: qty,
    recommendedProcess: pickBest(quotes),
    quotes,
    volumeCurve,
  };
}

/**
 * Generates an ISO / Fanuc CNC Roughing G-Code program (.nc) adapted to the part topology:
 * - Prismatic (extruded) parts emit 3-axis VMC facing + perimeter contour + drilled holes.
 * - Revolved/turned parts emit 2/4-axis CNC lathe roughing + optional bore & live-tooling bolt circle ONLY when bolts exist.
 */
export function generateCncRoughingGcode(
  spec: ExtractedBlueprintSpec,
  occtAudit: OcctBrepAudit | null,
  envelope: ToleranceEnvelope = 'NOMINAL',
): string {
  const f = getFeatureMap(spec, envelope);
  const alloy = detectAlloyCostProfile(spec.material);
  const bbox = occtAudit?.boundingBoxMm ?? [
    Math.max(f.flange_od || 40, f.shroud_od || 40),
    Math.max(f.flange_od || 40, f.shroud_od || 40),
    f.axial_length || 40,
  ];
  const isPrismatic =
    spec.partFamily === 'custom_program' && spec.cadProgram?.base.kind === 'extrude';
  const vcMPerMin = Math.round(32 + 125 * Math.min(1.6, alloy.cncMachinability));

  if (isPrismatic) {
    const stockX = Number((bbox[0] + 6.0).toFixed(2));
    const stockY = Number((bbox[1] + 6.0).toFixed(2));
    const stockZ = Number((bbox[2] + 4.0).toFixed(2));
    const millRpm = Math.min(9500, Math.max(1200, Math.round((1000 * vcMPerMin) / (Math.PI * 12))));
    const millFeed = Math.round(millRpm * 0.06 * 4);
    const holes = (spec.cadProgram?.operations ?? []).filter(
      (op): op is Extract<import('./types').CadBooleanOp, { op: 'cylinder_cut' | 'cylinder_add' }> =>
        op.op === 'cylinder_cut' && op.axis === 'Z',
    );
    const drillSection =
      holes.length > 0
        ? [
            `(--- OP 30: PECK DRILLING ${holes.length} DETECTED Z-HOLES ---)`,
            `T03 M06 (CARBIDE DRILL)`,
            `G90 G54 S${Math.round(millRpm * 0.65)} M03`,
            `M08`,
            ...holes.map(
              (h, i) =>
                `G83 X${h.originMm[0].toFixed(3)} Y${h.originMm[1].toFixed(3)} Z-${(bbox[2] + 2).toFixed(2)} R2.0 Q3.0 F${Math.round(millFeed * 0.35)} (HOLE #${i + 1} DIA ${(h.radiusMm * 2).toFixed(1)} MM)`,
            ),
            `G80`,
            `M09`,
          ].join('\n')
        : `(--- NO AXIAL DRILL HOLES DEFINED IN CAD PROGRAM ---)`;

    return `%
O2001 (${spec.partNumber} ${envelope} — HELIXCAD 3-AXIS VMC ROUGHING)
(MATERIAL: ${spec.material.toUpperCase()} | MACHINABILITY: ${alloy.cncMachinability.toFixed(2)})
(STOCK PLATE: ${stockX} X ${stockY} X ${stockZ} MM)
(EXACT OCCT 8.0 BREP VOL: ${occtAudit ? occtAudit.volumeCm3.toFixed(2) : 'PARAMETRIC'} CM3)

G21 G17 G40 G49 G80 G90 (METRIC, XY PLANE, ABSOLUTE)
G28 G91 Z0.

(--- OP 10: TOP FACE MILLING TO DATUM Z=0 ---)
T01 M06 (50 MM INDEXABLE FACE MILL)
G90 G54 G00 X-${(stockX / 2 + 15).toFixed(2)} Y0.0
G43 H01 Z25.0 S${Math.round(millRpm * 0.5)} M03
M08
G01 Z0.0 F${Math.round(millFeed * 0.6)}
G01 X${(stockX / 2 + 15).toFixed(2)} F${millFeed}
G00 Z25.0 M09

(--- OP 20: OUTER PERIMETER ROUGH CONTOUR ---)
T02 M06 (12 MM 4-FLUTE CARBIDE ENDMILL)
G90 G54 G00 X-${(bbox[0] / 2 + 8).toFixed(2)} Y-${(bbox[1] / 2 + 8).toFixed(2)}
G43 H02 Z15.0 S${millRpm} M03
M08
G01 Z-${Math.min(bbox[2], 6).toFixed(2)} F${Math.round(millFeed * 0.4)}
G01 X${(bbox[0] / 2).toFixed(2)} Y-${(bbox[1] / 2).toFixed(2)} F${millFeed}
G01 Y${(bbox[1] / 2).toFixed(2)}
G01 X-${(bbox[0] / 2).toFixed(2)}
G01 Y-${(bbox[1] / 2).toFixed(2)}
G00 Z25.0 M09

${drillSection}

G28 G91 Z0.
M30 (PROGRAM END & REWIND)
%
`;
  }

  // Revolved / Turned cylindrical part path
  const outerDia = Math.max(bbox[0], bbox[1]);
  const stockOd = Number((outerDia + 4.0).toFixed(2));
  const bodyOd = Number(Math.min(outerDia, f.shroud_od || outerDia * 0.85).toFixed(2));
  const boreDia = Number(Math.max(0, f.hub_bore || 0).toFixed(2));
  const totalLen = Number(Math.max(bbox[2], 5).toFixed(2));
  const flangeT = Number(Math.max(4, totalLen * 0.22).toFixed(2));

  const boltOp = (spec.cadProgram?.operations ?? []).find(
    (op): op is Extract<import('./types').CadBooleanOp, { op: 'bolt_circle_cut' }> =>
      op.op === 'bolt_circle_cut',
  );
  const hasBolts =
    spec.partFamily === 'axial_swirler' ||
    spec.partFamily === 'coaxial_injector' ||
    spec.partFamily === 'cryogenic_flange' ||
    Boolean(boltOp);
  const boltCount = boltOp ? boltOp.count : hasBolts ? Math.max(3, Math.round(f.bolt_count || 6)) : 0;
  const bcd = boltOp
    ? Number(boltOp.bcdDiameterMm.toFixed(2))
    : Number(((outerDia + bodyOd) / 2).toFixed(2));
  const holeDia = boltOp ? Number(boltOp.holeDiameterMm.toFixed(2)) : 6.6;

  const rpmRough = Math.min(
    2800,
    Math.max(220, Math.round((1000 * vcMPerMin) / (Math.PI * stockOd))),
  );
  const feedRough = alloy.cncMachinability < 0.5 ? '0.12' : '0.22';
  const docMm = alloy.cncMachinability < 0.5 ? '0.80' : '1.50';

  const boreSection =
    boreDia >= 3.5 && spec.partFamily !== 'precision_lathe_spool'
      ? `
(--- OP 20: CENTRAL PILOT / SHAFT BORE DRILLING (DIA ${boreDia.toFixed(2)} MM) ---)
T0202 (CARBIDE THROUGH-COOLANT DRILL DIA ${Math.max(3, boreDia - 0.8).toFixed(2)} MM)
G97 S${Math.min(2200, Math.round(rpmRough * 1.15))} M03
M08
G00 X0.0 Z5.0
G74 R1.5
G74 Z-${(totalLen + 3.0).toFixed(2)} Q4500 F0.10
G00 Z15.0
G28 U0. W0.
M09`
      : `
(--- OP 20: SOLID SHAFT / NO CENTRAL THROUGH-BORE REQUIRED ---)`;

  let boltSection = `
(--- OP 30: NO BOLT CIRCLE ON THIS PART — SKIP C-AXIS LIVE DRILLING ---)`;
  if (boltCount > 0) {
    const boltLines: string[] = [];
    for (let i = 0; i < boltCount; i++) {
      const angleDeg = (i * 360) / boltCount;
      const rad = (angleDeg * Math.PI) / 180;
      const hx = ((bcd / 2) * Math.cos(rad)).toFixed(3);
      const hy = ((bcd / 2) * Math.sin(rad)).toFixed(3);
      boltLines.push(
        `G00 C${angleDeg.toFixed(2)} (BOLT #${i + 1} AT X=${hx} Y=${hy} MM)`,
        `G83 Z-${(flangeT + 3.0).toFixed(2)} R2.0 Q3.0 F${alloy.cncMachinability < 0.5 ? '55' : '120'}`,
      );
    }
    boltSection = `
(--- OP 30: LIVE-TOOLING BOLT CIRCLE PECK DRILL (${boltCount}X DIA ${holeDia} MM ON BCD ${bcd.toFixed(2)} MM) ---)
T0303 (LIVE AXIAL DRILL DIA ${holeDia} MM)
M05 (STOP MAIN SPINDLE, ENGAGE C-AXIS)
M19
G28 H0.
G98 (FEED PER MINUTE FOR LIVE TOOLING)
M13 S1400 (LIVE TOOL SPINDLE ON)
M08
G00 X${bcd.toFixed(2)} Z5.0
${boltLines.join('\n')}
G80 (CANCEL DRILL CYCLE)
M15 (LIVE TOOL STOP)
M09`;
  }

  return `%
O1001 (${spec.partNumber} ${envelope} — HELIXCAD AERO CAM ROUGHING)
(MATERIAL: ${spec.material.toUpperCase()} | MACHINABILITY: ${alloy.cncMachinability.toFixed(2)})
(STOCK BAR: DIA ${stockOd.toFixed(2)} MM X LENGTH ${(totalLen + 6).toFixed(2)} MM)
(EXACT OCCT 8.0 BREP VOL: ${occtAudit ? occtAudit.volumeCm3.toFixed(2) : 'PARAMETRIC'} CM3)

G21 G40 G80 G99 (METRIC, CANCEL COMP/CYCLES, FEED PER REV)
G28 U0. W0.

(--- OP 10: DATUM A FACE-OFF & OD ROUGH TURNING ---)
T0101 (CNMG 120408 CARBIDE ROUGHING INSERT)
G96 S${vcMPerMin} M03 (CONSTANT SURFACE SPEED ${vcMPerMin} M/MIN)
G50 S${rpmRough} (MAX SPINDLE CLAMP)
M08 (HIGH-PRESSURE FLOOD COOLANT ON)
G00 X${(stockOd + 4).toFixed(2)} Z2.0
G01 Z0.0 F${feedRough} (FACE DATUM A TO Z=0.00)
G01 X-1.2 F${feedRough}
G00 Z2.0
G00 X${(stockOd + 2).toFixed(2)}
G71 U${docMm} R0.8 (OD ROUGHING CANNED CYCLE)
G71 P100 Q200 U0.40 W0.15 F${feedRough}
N100 G00 X${bodyOd.toFixed(2)}
G01 Z0.0 F${feedRough}
G01 Z-${(totalLen - flangeT).toFixed(2)}
G01 X${outerDia.toFixed(2)}
G01 Z-${totalLen.toFixed(2)}
N200 X${(stockOd + 2).toFixed(2)}
G70 P100 Q200 F0.08 (SEMI-FINISH PROFILE PASS)
G28 U0. W0.
M09
${boreSection}
${boltSection}
G28 U0. W0.
M30 (PROGRAM END & REWIND)
%
`;
}
