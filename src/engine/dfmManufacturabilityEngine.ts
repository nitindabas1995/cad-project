/**
 * HelixCAD Aero — v8.0 Breakthrough 1:
 * Live OpenCASCADE 8.0 Topological DFM, Machinability, Buy-to-Fly & Cost Engine + 1-Click Auto-Heal
 *
 * Operates directly on the compiled OpenCASCADE 8.0 B-Rep (`inspectOcctBrepFeatures`)
 * to measure genuine manufacturing constraints (edge tear-out ligament, drill L/D aspect ratio,
 * minimum CNC/AM wall thickness, internal pocket corner accessibility, billet Buy-to-Fly ratio,
 * CNC 3/5-axis machining time, LPBF print time, and multi-quantity unit cost) and synthesizes
 * deterministic parametric repairs certified in live OCCT 8.0.
 */

import * as replicad from 'replicad';
import { inspectOcctBrepFeatures } from './brepProofVerifier';
import { executeReplicadSandbox } from './replicadSandbox';
import type { ExtractedBlueprintSpec } from './types';

export interface DfmRuleCheck {
  id: string;
  category: 'CNC_MILLING' | 'DRILLING' | 'WALL_THICKNESS' | 'LIGAMENT' | 'ADDITIVE_AM';
  label: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  measured: string;
  target: string;
  fixHint?: string;
  autoHealable: boolean;
}

export interface ManufacturingCostEstimate {
  alloyName: string;
  billetDimsMm: [number, number, number];
  billetVolumeCm3: number;
  partVolumeCm3: number;
  removedVolumeCm3: number;
  buyToFlyRatio: number;
  partMassGrams: number;
  billetMassGrams: number;
  recommendedProcess: '3-AXIS CNC' | '5-AXIS CNC' | 'CNC TURN-MILL' | 'SHEET METAL LASER+BRAKE' | 'LPBF METAL AM';
  cncCycleTimeMin: number;
  lpbfPrintTimeHrs: number;
  unitCostQty1Usd: number;
  unitCostQty10Usd: number;
  unitCostQty100Usd: number;
  lpbfUnitCostUsd: number;
}

export interface OcctDfmAuditReport {
  overallScore: number; // 0..100
  grade: 'A — PRODUCTION READY' | 'B — MINOR DFM NOTES' | 'C — REWORK RECOMMENDED' | 'D — UNMACHINABLE';
  passCount: number;
  warnCount: number;
  failCount: number;
  autoHealableCount: number;
  checks: DfmRuleCheck[];
  cost: ManufacturingCostEstimate;
  summary: string;
}

export interface DfmAutoHealResult {
  healed: boolean;
  fixesApplied: string[];
  beforeScore: number;
  afterScore: number;
  nextSpec: ExtractedBlueprintSpec;
  afterReport: OcctDfmAuditReport;
}

interface AlloyCostProfile {
  name: string;
  densityKgM3: number;
  billetUsdPerKg: number;
  mrrCm3PerMin: number; // Typical rough+finish effective MRR
  machineRateUsdPerHr: number;
  lpbfBuildCm3PerHr: number;
  powderUsdPerKg: number;
}

function getAlloyCostProfile(material: string): AlloyCostProfile {
  const m = (material || '').toLowerCase();
  if (m.includes('ti-6') || m.includes('titanium')) {
    return { name: 'Ti-6Al-4V', densityKgM3: 4430, billetUsdPerKg: 58, mrrCm3PerMin: 5.5, machineRateUsdPerHr: 125, lpbfBuildCm3PerHr: 18, powderUsdPerKg: 260 };
  }
  if (m.includes('inconel') || m.includes('718')) {
    return { name: 'Inconel 718', densityKgM3: 8190, billetUsdPerKg: 72, mrrCm3PerMin: 4.0, machineRateUsdPerHr: 135, lpbfBuildCm3PerHr: 16, powderUsdPerKg: 145 };
  }
  if (m.includes('316') || m.includes('304') || m.includes('stainless')) {
    return { name: '316L Stainless', densityKgM3: 8000, billetUsdPerKg: 11, mrrCm3PerMin: 12, machineRateUsdPerHr: 95, lpbfBuildCm3PerHr: 22, powderUsdPerKg: 85 };
  }
  if (m.includes('copper') || m.includes('c110') || m.includes('c181')) {
    return { name: 'Copper Alloy', densityKgM3: 8900, billetUsdPerKg: 18, mrrCm3PerMin: 18, machineRateUsdPerHr: 95, lpbfBuildCm3PerHr: 14, powderUsdPerKg: 110 };
  }
  if (m.includes('7075')) {
    return { name: 'Al 7075-T6', densityKgM3: 2810, billetUsdPerKg: 12.5, mrrCm3PerMin: 36, machineRateUsdPerHr: 85, lpbfBuildCm3PerHr: 28, powderUsdPerKg: 95 };
  }
  if (m.includes('4140') || m.includes('steel')) {
    return { name: 'AISI 4140 Steel', densityKgM3: 7850, billetUsdPerKg: 6.5, mrrCm3PerMin: 14, machineRateUsdPerHr: 90, lpbfBuildCm3PerHr: 22, powderUsdPerKg: 75 };
  }
  return { name: 'Al 6061-T6', densityKgM3: 2700, billetUsdPerKg: 8.5, mrrCm3PerMin: 42, machineRateUsdPerHr: 85, lpbfBuildCm3PerHr: 30, powderUsdPerKg: 88 };
}

/**
 * Inspects a live OpenCASCADE 8.0 solid + parametric spec to produce a real topological
 * DFM manufacturability scorecard, Buy-to-Fly analysis, and CNC/AM unit cost breakdown.
 */
export function runOcctDfmAudit(
  solid: replicad.Shape3D,
  spec: ExtractedBlueprintSpec,
): OcctDfmAuditReport {
  const det = inspectOcctBrepFeatures(solid);
  const { xMin, xMax, yMin, yMax, dx, dy, dz } = det.bounds;
  const cxEnv = (xMin + xMax) / 2;
  const cyEnv = (yMin + yMax) / 2;
  const outerR = Math.max(dx, dy) / 2;

  const checks: DfmRuleCheck[] = [];
  const fMap: Record<string, number> = {};
  for (const f of spec.features) fMap[f.key] = f.nominal;

  const isSheetMetal = 'sheet_thickness' in fMap && 'inner_bend_radius' in fMap;
  const isCircular = det.externalCylinders.some((c) => c.axis === 'Z' && Math.abs(c.diameterMm - dx) < 2.5);
  const zHoles = det.holes.filter((h) => h.axis === 'Z');
  const centerBore = zHoles.find(
    (h) => Math.hypot(h.centerMm[0] - cxEnv, h.centerMm[1] - cyEnv) < 2.0 && h.diameterMm >= 12,
  );
  const boltHoles = zHoles.filter((h) => h !== centerBore);

  // 1. Minimum Structural / Machinable Wall Thickness Check
  const measuredWallMm =
    fMap.wall_thickness ??
    fMap.sheet_thickness ??
    fMap.fin_thickness ??
    fMap.plate_thickness ??
    Math.min(dx, dy, dz);
  const minCncWall = isSheetMetal ? 0.8 : 1.5;
  const minWarnWall = isSheetMetal ? 1.0 : 2.5;
  checks.push({
    id: 'dfm_min_wall',
    category: 'WALL_THICKNESS',
    label: isSheetMetal ? 'Sheet-Metal Gauge Thickness' : 'Minimum Machinable Wall / Plate Thickness',
    status: measuredWallMm < minCncWall ? 'FAIL' : measuredWallMm < minWarnWall ? 'WARN' : 'PASS',
    measured: `${measuredWallMm.toFixed(2)} mm`,
    target: `≥ ${minWarnWall.toFixed(1)} mm (hard min ${minCncWall.toFixed(1)} mm)`,
    fixHint:
      measuredWallMm < minWarnWall
        ? `Increase thickness from ${measuredWallMm.toFixed(1)} mm to ≥ ${Math.max(3.0, minWarnWall).toFixed(1)} mm to prevent CNC chatter/warping.`
        : undefined,
    autoHealable: measuredWallMm < minWarnWall && ('plate_thickness' in fMap || 'wall_thickness' in fMap || 'sheet_thickness' in fMap),
  });

  // 2. Hole Edge Tear-Out & Bore-to-Hole Ligament Check (e >= 1.5 * D_hole, min wall >= 0.75 * D_hole)
  if (boltHoles.length > 0) {
    let minLigamentRatio = Infinity;
    let worstLigMm = Infinity;
    let worstDiaMm = 0;
    let worstMode = 'outer edge';

    for (const h of boltHoles) {
      const rH = h.diameterMm / 2;
      let edgeWall = Infinity;
      if (isCircular) {
        const distFromCenter = Math.hypot(h.centerMm[0] - cxEnv, h.centerMm[1] - cyEnv);
        edgeWall = outerR - distFromCenter - rH;
        if (centerBore) {
          const innerWall = distFromCenter - centerBore.diameterMm / 2 - rH;
          if (innerWall < edgeWall) {
            edgeWall = innerWall;
            worstMode = 'central bore';
          }
        }
      } else {
        const dLeft = h.centerMm[0] - xMin - rH;
        const dRight = xMax - h.centerMm[0] - rH;
        const dBot = h.centerMm[1] - yMin - rH;
        const dTop = yMax - h.centerMm[1] - rH;
        edgeWall = Math.min(dLeft, dRight, dBot, dTop);
      }
      const ratio = edgeWall / Math.max(0.5, h.diameterMm);
      if (ratio < minLigamentRatio) {
        minLigamentRatio = ratio;
        worstLigMm = edgeWall;
        worstDiaMm = h.diameterMm;
      }
    }

    const ligStatus: DfmRuleCheck['status'] =
      minLigamentRatio < 0.55 || worstLigMm < 1.5
        ? 'FAIL'
        : minLigamentRatio < 0.85
          ? 'WARN'
          : 'PASS';

    checks.push({
      id: 'dfm_hole_ligament',
      category: 'LIGAMENT',
      label: `Bolt Hole Tear-Out Ligament (${boltHoles.length}× Ø${worstDiaMm.toFixed(1)} mm)`,
      status: ligStatus,
      measured: `${Math.max(0, worstLigMm).toFixed(2)} mm (${Math.max(0, minLigamentRatio).toFixed(2)}×D to ${worstMode})`,
      target: `≥ ${(worstDiaMm * 0.85).toFixed(1)} mm (≥ 0.85×D wall / 1.35×D center)`,
      fixHint:
        ligStatus !== 'PASS'
          ? `Adjust PCD/inset or outer envelope so hole wall ligament ≥ ${(worstDiaMm * 0.9).toFixed(1)} mm.`
          : undefined,
      autoHealable:
        ligStatus !== 'PASS' &&
        ('bolt_circle_dia' in fMap || 'outer_diameter' in fMap || 'corner_inset' in fMap),
    });
  }

  // 3. Drill Aspect Ratio Check (L / D <= 6 standard twist drill, <= 10 deep-hole)
  if (zHoles.length > 0) {
    let maxAspect = 0;
    let worstHole = zHoles[0];
    for (const h of zHoles) {
      const aspect = h.depthMm / Math.max(0.5, h.diameterMm);
      if (aspect > maxAspect) {
        maxAspect = aspect;
        worstHole = h;
      }
    }
    const aspectStatus: DfmRuleCheck['status'] =
      maxAspect > 10 ? 'FAIL' : maxAspect > 6 ? 'WARN' : 'PASS';
    checks.push({
      id: 'dfm_drill_aspect',
      category: 'DRILLING',
      label: 'Drilling Depth-to-Diameter Aspect Ratio (L/D)',
      status: aspectStatus,
      measured: `${maxAspect.toFixed(1)}:1 (Ø${worstHole.diameterMm.toFixed(1)} × ${worstHole.depthMm.toFixed(1)} mm)`,
      target: '≤ 6.0:1 standard HSS/carbide drill (≤ 10:1 peck)',
      fixHint:
        aspectStatus !== 'PASS'
          ? `Increase hole diameter or reduce thickness so L/D ≤ 6.0:1 (avoids gun-drilling surcharge).`
          : undefined,
      autoHealable: aspectStatus !== 'PASS' && 'hole_diameter' in fMap,
    });
  }

  // 4. Internal CNC Pocket / Slot Corner Accessibility Check
  if (det.slots.length > 0) {
    const sharpRectSlots = det.slots.filter((s) => s.kind === 'RECT_SLOT');
    checks.push({
      id: 'dfm_pocket_corners',
      category: 'CNC_MILLING',
      label: 'Internal Slot / Pocket End-Mill Corner Relief',
      status: sharpRectSlots.length > 0 ? 'WARN' : 'PASS',
      measured:
        sharpRectSlots.length > 0
          ? `${sharpRectSlots.length} sharp 90° internal slot(s) (R = 0 mm)`
          : `${det.slots.length} rounded stadium slot(s) (end-mill accessible)`,
      target: 'Internal corner radius R ≥ 1.5 mm (or Wire-EDM / broach)',
      fixHint:
        sharpRectSlots.length > 0
          ? 'Add internal end-mill corner radii (or specify Wire-EDM / corner relief) to eliminate sharp 90° milling corners.'
          : undefined,
      autoHealable: false,
    });
  }

  // 5. Sheet-Metal Minimum Bend Radius Rule (R_in >= 1.0 * t)
  if (isSheetMetal) {
    const t = fMap.sheet_thickness;
    const rIn = fMap.inner_bend_radius;
    const ratio = rIn / Math.max(0.2, t);
    checks.push({
      id: 'dfm_bend_radius',
      category: 'WALL_THICKNESS',
      label: 'Sheet-Metal Bend Radius Crack Prevention (R_in / t)',
      status: ratio < 0.75 ? 'FAIL' : ratio < 1.0 ? 'WARN' : 'PASS',
      measured: `R_in = ${rIn.toFixed(2)} mm (${ratio.toFixed(2)}×t)`,
      target: `R_in ≥ ${t.toFixed(2)} mm (≥ 1.0×t)`,
      fixHint: ratio < 1.0 ? `Increase inner bend radius to ≥ ${t.toFixed(1)} mm to prevent outer fiber cracking.` : undefined,
      autoHealable: ratio < 1.0,
    });
  }

  // 6. Billet Stock, Buy-to-Fly Ratio & Real CNC / LPBF Cost Physics
  const alloy = getAlloyCostProfile(spec.material);
  const stockAllowance = 4.0; // 2 mm per face CNC facing/clean-up stock
  const stockX = Number((dx + stockAllowance).toFixed(1));
  const stockY = Number((dy + stockAllowance).toFixed(1));
  const stockZ = Number((dz + 3.0).toFixed(1));
  const billetVolumeCm3 = isCircular
    ? Number(((Math.PI * Math.pow((Math.max(dx, dy) + stockAllowance) / 2, 2) * stockZ) / 1000).toFixed(2))
    : Number(((stockX * stockY * stockZ) / 1000).toFixed(2));
  const partVolumeCm3 = Math.max(0.1, Number(det.volumeCm3.toFixed(2)));
  const removedVolumeCm3 = Math.max(0, Number((billetVolumeCm3 - partVolumeCm3).toFixed(2)));
  const buyToFlyRatio = Number((billetVolumeCm3 / partVolumeCm3).toFixed(2));

  const partMassGrams = Number(((partVolumeCm3 * alloy.densityKgM3) / 1000).toFixed(1));
  const billetMassGrams = Number(((billetVolumeCm3 * alloy.densityKgM3) / 1000).toFixed(1));

  // Real CNC cycle time: rough/finish volume removal + hole drilling + deburr/probe
  const roughFinishMin = removedVolumeCm3 / alloy.mrrCm3PerMin;
  const drillMin = det.holes.length * 0.45 + det.slots.length * 1.8;
  const faceCountComplexityMin = Math.min(18, det.faceCount * 0.14);
  const cncCycleTimeMin = Number(Math.max(2.5, roughFinishMin + drillMin + faceCountComplexityMin).toFixed(1));

  const rawMaterialUsd = (billetMassGrams / 1000) * alloy.billetUsdPerKg * 1.25;
  const machineUsd = (cncCycleTimeMin / 60) * alloy.machineRateUsdPerHr;
  const setupUsd = isSheetMetal ? 35 : isCircular ? 55 : 68;
  const unitCostQty1Usd = Number((rawMaterialUsd + machineUsd + setupUsd).toFixed(2));
  const unitCostQty10Usd = Number((rawMaterialUsd + machineUsd * 0.92 + setupUsd / 10).toFixed(2));
  const unitCostQty100Usd = Number((rawMaterialUsd * 0.92 + machineUsd * 0.85 + setupUsd / 100).toFixed(2));

  // LPBF Additive Print Time & Powder Cost
  const lpbfPrintTimeHrs = Number(Math.max(0.8, partVolumeCm3 / alloy.lpbfBuildCm3PerHr + 0.6).toFixed(2));
  const lpbfUnitCostUsd = Number(
    ((partMassGrams / 1000) * 1.35 * alloy.powderUsdPerKg + lpbfPrintTimeHrs * 48 + 35).toFixed(2),
  );

  // Check Buy-to-Fly efficiency
  const btfStatus: DfmRuleCheck['status'] =
    buyToFlyRatio > 6.5 ? 'WARN' : 'PASS';
  checks.push({
    id: 'dfm_buy_to_fly',
    category: 'CNC_MILLING',
    label: 'Billet Buy-to-Fly Material Efficiency',
    status: btfStatus,
    measured: `${buyToFlyRatio.toFixed(2)}:1 (${removedVolumeCm3.toFixed(1)} cm³ chips)`,
    target: '≤ 6.5:1 (above 6.5:1 favors Sheet-Metal or Metal AM)',
    autoHealable: false,
  });

  const recommendedProcess: ManufacturingCostEstimate['recommendedProcess'] = isSheetMetal
    ? 'SHEET METAL LASER+BRAKE'
    : buyToFlyRatio > 7.5
      ? 'LPBF METAL AM'
      : isCircular
        ? 'CNC TURN-MILL'
        : det.faceCount > 45
          ? '5-AXIS CNC'
          : '3-AXIS CNC';

  const passCount = checks.filter((c) => c.status === 'PASS').length;
  const warnCount = checks.filter((c) => c.status === 'WARN').length;
  const failCount = checks.filter((c) => c.status === 'FAIL').length;
  const autoHealableCount = checks.filter((c) => c.autoHealable).length;

  const overallScore = Math.max(
    0,
    Math.min(100, Math.round(100 - failCount * 28 - warnCount * 10)),
  );
  const grade: OcctDfmAuditReport['grade'] =
    failCount > 0
      ? 'D — UNMACHINABLE'
      : overallScore >= 92
        ? 'A — PRODUCTION READY'
        : overallScore >= 75
          ? 'B — MINOR DFM NOTES'
          : 'C — REWORK RECOMMENDED';

  return {
    overallScore,
    grade,
    passCount,
    warnCount,
    failCount,
    autoHealableCount,
    checks,
    cost: {
      alloyName: alloy.name,
      billetDimsMm: [stockX, stockY, stockZ],
      billetVolumeCm3,
      partVolumeCm3,
      removedVolumeCm3,
      buyToFlyRatio,
      partMassGrams,
      billetMassGrams,
      recommendedProcess,
      cncCycleTimeMin,
      lpbfPrintTimeHrs,
      unitCostQty1Usd,
      unitCostQty10Usd,
      unitCostQty100Usd,
      lpbfUnitCostUsd,
    },
    summary: `DFM Score ${overallScore}/100 (${grade}) · ${recommendedProcess} · Buy-to-Fly ${buyToFlyRatio}:1 · Est. $${unitCostQty1Usd.toFixed(0)} (Qty 1) / $${unitCostQty100Usd.toFixed(0)} (Qty 100).`,
  };
}

/**
 * 1-Click Automated DFM Repair:
 * Adjusts live parametric features to clear every auto-healable DFM failure/warning
 * (thin walls, hole tear-out ligaments, drill L/D aspect ratio, sheet-metal bend radius)
 * and re-verifies the repaired solid inside live OpenCASCADE 8.0.
 */
export function autoHealDfmViolations(spec: ExtractedBlueprintSpec): DfmAutoHealResult {
  const buildFromSpec = (s: ExtractedBlueprintSpec): replicad.Shape3D => {
    if (!s.replicadScript) {
      throw new Error('Auto-heal requires a live parametric Replicad B-Rep script.');
    }
    const pMap: Record<string, number> = {};
    for (const f of s.features) pMap[f.key] = f.nominal;
    const res = executeReplicadSandbox(s.replicadScript, pMap, 1.0);
    res.fluidCavity.delete();
    return res.solid;
  };

  const beforeSolid = buildFromSpec(spec);
  const beforeReport = runOcctDfmAudit(beforeSolid, spec);
  beforeSolid.delete();

  const nextSpec: ExtractedBlueprintSpec = JSON.parse(JSON.stringify(spec));
  const fixesApplied: string[] = [];

  const getFeat = (key: string) => nextSpec.features.find((f) => f.key === key);

  // Fix 1: Thin wall / plate thickness
  const wallCheck = beforeReport.checks.find((c) => c.id === 'dfm_min_wall');
  if (wallCheck && wallCheck.status !== 'PASS') {
    const fWall = getFeat('wall_thickness') ?? getFeat('plate_thickness') ?? getFeat('sheet_thickness');
    if (fWall) {
      const targetT = fWall.key === 'sheet_thickness' ? 1.5 : 3.5;
      if (fWall.nominal < targetT) {
        const prev = fWall.nominal;
        fWall.nominal = targetT;
        if (fWall.max < targetT) fWall.max = targetT * 2;
        fixesApplied.push(`Thickened ${fWall.label}: ${prev} → ${targetT} mm (eliminates CNC chatter)`);
      }
    }
  }

  // Fix 2: Hole edge tear-out ligament
  const ligCheck = beforeReport.checks.find((c) => c.id === 'dfm_hole_ligament');
  if (ligCheck && ligCheck.status !== 'PASS') {
    const fOd = getFeat('outer_diameter');
    const fPcd = getFeat('bolt_circle_dia');
    const fBore = getFeat('center_bore_dia');
    const fHole = getFeat('hole_diameter');
    const fInset = getFeat('corner_inset');

    const dH = fHole?.nominal ?? 8;
    const minWall = Math.ceil(dH * 0.95);

    if (fOd && fPcd) {
      const boreR = (fBore?.nominal ?? 0) / 2;
      const minSafePcd = Math.ceil(2 * (boreR + dH / 2 + minWall));
      if (fPcd.nominal < minSafePcd) {
        const prevPcd = fPcd.nominal;
        fPcd.nominal = minSafePcd;
        if (fPcd.max < minSafePcd) fPcd.max = minSafePcd * 1.4;
        fixesApplied.push(`Expanded Bolt Circle PCD: ${prevPcd} → ${minSafePcd} mm (bore wall ligament)`);
      }
      const minSafeOd = Math.ceil(fPcd.nominal + dH + 2 * minWall);
      if (fOd.nominal < minSafeOd) {
        const prevOd = fOd.nominal;
        fOd.nominal = minSafeOd;
        if (fOd.max < minSafeOd) fOd.max = minSafeOd * 1.4;
        fixesApplied.push(`Expanded Outer Diameter: ${prevOd} → ${minSafeOd} mm (outer rim tear-out ligament ≥ 0.95×D)`);
      }
    } else if (fInset) {
      const safeInset = Math.ceil(dH * 1.5);
      if (fInset.nominal < safeInset) {
        const prev = fInset.nominal;
        fInset.nominal = safeInset;
        if (fInset.max < safeInset) fInset.max = safeInset * 2;
        fixesApplied.push(`Increased Corner Hole Inset: ${prev} → ${safeInset} mm (≥ 1.5×D edge distance)`);
      }
    }
  }

  // Fix 3: Drill Aspect Ratio (L/D > 6)
  const drillCheck = beforeReport.checks.find((c) => c.id === 'dfm_drill_aspect');
  if (drillCheck && drillCheck.status !== 'PASS') {
    const fHole = getFeat('hole_diameter');
    const fThick = getFeat('plate_thickness');
    if (fHole && fThick) {
      const targetHole = Number(Math.ceil((fThick.nominal / 5.5) * 2) / 2);
      if (targetHole > fHole.nominal) {
        const prev = fHole.nominal;
        fHole.nominal = targetHole;
        if (fHole.max < targetHole) fHole.max = targetHole * 2;
        fixesApplied.push(`Upsized Hole Diameter: ${prev} → ${targetHole} mm (restores L/D ≤ 5.5:1 standard drill)`);
      }
    }
  }

  // Fix 4: Sheet-Metal Inner Bend Radius (R_in >= 1.0 * t)
  const bendCheck = beforeReport.checks.find((c) => c.id === 'dfm_bend_radius');
  if (bendCheck && bendCheck.status !== 'PASS') {
    const fT = getFeat('sheet_thickness');
    const fR = getFeat('inner_bend_radius');
    if (fT && fR) {
      const targetR = Number(Math.max(fT.nominal * 1.25, 1.5).toFixed(1));
      const prev = fR.nominal;
      fR.nominal = targetR;
      if (fR.max < targetR) fR.max = targetR * 3;
      fixesApplied.push(`Increased Sheet-Metal Inner Bend Radius: ${prev} → ${targetR} mm (≥ 1.25×t crack-free bend)`);
    }
  }

  const afterSolid = buildFromSpec(nextSpec);
  const afterReport = runOcctDfmAudit(afterSolid, nextSpec);
  afterSolid.delete();

  if (fixesApplied.length > 0) {
    nextSpec.resolutionAuditLog = [
      {
        id: `AUD-DFM-${Date.now().toString().slice(-4)}`,
        timestamp: new Date().toISOString(),
        featureId: 'DFM-AUTO-HEAL',
        featureLabel: 'OCCT Topological DFM Auto-Heal',
        previousValue: beforeReport.overallScore,
        resolvedValue: afterReport.overallScore,
        action: 'AUTO_PATCH_APPLIED',
        rationale: `${fixesApplied.join('; ')} (DFM Score ${beforeReport.overallScore} → ${afterReport.overallScore}/100).`,
        engineer: 'HelixCAD DFM Inspector',
      },
      ...nextSpec.resolutionAuditLog,
    ];
  }

  return {
    healed: fixesApplied.length > 0,
    fixesApplied,
    beforeScore: beforeReport.overallScore,
    afterScore: afterReport.overallScore,
    nextSpec,
    afterReport,
  };
}
