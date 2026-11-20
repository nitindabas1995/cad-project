import type {
  ConstraintRelation,
  ConstraintSolverReport,
  ExtractedBlueprintSpec,
  ParametricFeature,
  ToleranceEnvelope,
  ToleranceStackupResult,
} from './types';

export function getFeatureValue(
  spec: ExtractedBlueprintSpec,
  key: string,
  envelope: ToleranceEnvelope = 'NOMINAL',
): number {
  const f = spec.features.find((feat) => feat.key === key);
  if (!f) return 0;
  if (envelope === 'NOMINAL' || f.materialSense === 'NEUTRAL') {
    return f.nominal;
  }
  if (envelope === 'MMC') {
    // Maximum Material Condition: larger external features, smaller internal holes/bores
    return f.materialSense === 'EXTERNAL'
      ? f.nominal + f.tolPlus
      : f.nominal + f.tolMinus;
  }
  // Least Material Condition: smaller external features, larger internal bores
  return f.materialSense === 'EXTERNAL'
    ? f.nominal + f.tolMinus
    : f.nominal + f.tolPlus;
}

export function getFeatureMap(
  spec: ExtractedBlueprintSpec,
  envelope: ToleranceEnvelope = 'NOMINAL',
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const f of spec.features) {
    map[f.key] = getFeatureValue(spec, f.key, envelope);
  }
  return map;
}

export function resolveAmbiguity(
  spec: ExtractedBlueprintSpec,
  featureId: string,
  chosenValue: number,
  rationale: string,
  engineer = 'Lead Metrology Eng.',
): ExtractedBlueprintSpec {
  const next: ExtractedBlueprintSpec = JSON.parse(JSON.stringify(spec));
  const target = next.features.find((f) => f.id === featureId);
  if (!target) return spec;

  const previousValue = target.nominal;
  const action =
    target.status === 'CONFLICTING' ? 'CONFLICT_RESOLVED' : 'AMBIGUITY_RESOLVED';

  target.nominal = chosenValue;
  target.status = 'RESOLVED';
  target.confidence = 1.0;

  next.resolutionAuditLog.unshift({
    id: `AUD-${String(next.resolutionAuditLog.length + 1).padStart(3, '0')}`,
    timestamp: new Date().toISOString(),
    featureId: target.id,
    featureLabel: target.label,
    previousValue,
    resolvedValue: chosenValue,
    action,
    rationale: rationale.trim() || `Signed off ${chosenValue} ${target.unit}`,
    engineer,
  });

  return next;
}

export function updateFeatureNominal(
  spec: ExtractedBlueprintSpec,
  featureKey: string,
  newValue: number,
  rationale?: string,
): ExtractedBlueprintSpec {
  const next: ExtractedBlueprintSpec = JSON.parse(JSON.stringify(spec));
  const target = next.features.find((f) => f.key === featureKey);
  if (!target) return spec;

  const clamped = Math.max(target.min, Math.min(target.max, newValue));
  const prev = target.nominal;
  if (Math.abs(clamped - prev) < 1e-6) return spec;

  target.nominal = Number(clamped.toFixed(3));
  if (rationale) {
    next.resolutionAuditLog.unshift({
      id: `AUD-${String(next.resolutionAuditLog.length + 1).padStart(3, '0')}`,
      timestamp: new Date().toISOString(),
      featureId: target.id,
      featureLabel: target.label,
      previousValue: prev,
      resolvedValue: target.nominal,
      action: 'MANUAL_EDIT',
      rationale,
      engineer: 'CAD Operator',
    });
  }
  return next;
}

export function evaluateConstraints(
  spec: ExtractedBlueprintSpec,
): ConstraintSolverReport {
  const f = getFeatureMap(spec, 'NOMINAL');
  const unresolvedAmbiguities = spec.features.filter(
    (item) => item.status === 'AMBIGUOUS',
  ).length;
  const unresolvedConflicts = spec.features.filter(
    (item) => item.status === 'CONFLICTING',
  ).length;

  const isLathe = spec.partFamily === 'precision_lathe_spool';
  const isCustom = spec.partFamily === 'custom_program';

  const shroudWall = (f.shroud_od - f.shroud_id) / 2;
  const annulusGap = (f.shroud_id - f.hub_od) / 2;
  const hubWall = (f.hub_od - f.hub_bore) / 2;
  const flangeLip = (f.flange_od - f.shroud_od) / 2;
  const tipStep = f.hub_od - f.vane_count;

  const customBaseKind = spec.cadProgram?.base.kind;
  const customSegCount =
    customBaseKind === 'revolve'
      ? spec.cadProgram!.base.kind === 'revolve'
        ? spec.cadProgram!.base.segments.length
        : 0
      : customBaseKind === 'loft'
      ? spec.cadProgram!.base.kind === 'loft'
        ? spec.cadProgram!.base.stations.length
        : 0
      : customBaseKind === 'extrude'
      ? spec.cadProgram!.base.kind === 'extrude'
        ? spec.cadProgram!.base.polygon.length
        : 0
      : 0;
  const minBaseCount = customBaseKind === 'loft' ? 2 : 3;
  const customOpCount = spec.cadProgram?.operations.length ?? 0;

  const relations: ConstraintRelation[] = isCustom
    ? [
        {
          id: 'C-IR-01',
          expression:
            customBaseKind === 'loft'
              ? 'loft_stations >= 2'
              : 'base_sketch_segments >= 3',
          expectedValue: minBaseCount,
          actualValue: customSegCount,
          residualMm: customSegCount - minBaseCount,
          status: customSegCount >= minBaseCount ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['flange_od'],
          description: `Compositional OpenCASCADE ${customBaseKind ?? 'extrude'} base contour closure (${customSegCount} ${customBaseKind === 'loft' ? 'stations' : 'segments'})`,
        },
        {
          id: 'C-IR-02',
          expression: 'axial_envelope >= 1.0 mm',
          expectedValue: 1.0,
          actualValue: Number(f.axial_length.toFixed(2)),
          residualMm: Number((f.axial_length - 1.0).toFixed(2)),
          status: f.axial_length >= 1.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['axial_length'],
          description: `Synthesized 3D feature tree with ${customOpCount} Boolean operations ready for BRepCheck`,
        },
      ]
    : isLathe
    ? [
        {
          id: 'C-FLG-01',
          expression: '(flange_od - bcd) / 2 >= 3.0 mm',
          expectedValue: 3.0,
          actualValue: Number(flangeLip.toFixed(2)),
          residualMm: Number((flangeLip - 3.0).toFixed(2)),
          status: flangeLip >= 3.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['flange_od', 'shroud_od'],
          description: 'Ø40 flange rim radial ligament outside Ø30 BCD holes (4×Ø3)',
        },
        {
          id: 'C-BCD-02',
          expression: '(bcd - barrel_od) / 2 >= 4.0 mm',
          expectedValue: 4.0,
          actualValue: Number(shroudWall.toFixed(2)),
          residualMm: Number((shroudWall - 4.0).toFixed(2)),
          status: shroudWall >= 4.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['shroud_od', 'shroud_id'],
          description: 'Ø30 BCD through-hole clearance outside Ø15 central spool barrel',
        },
        {
          id: 'C-HUB-03',
          expression: '(journal_od - axial_bore) / 2 >= 2.0 mm',
          expectedValue: 2.0,
          actualValue: Number(hubWall.toFixed(2)),
          residualMm: Number((hubWall - 2.0).toFixed(2)),
          status: hubWall >= 2.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['hub_od', 'hub_bore'],
          description: 'Ø10 H7 bearing journal wall thickness over M4 / Ø4 axial bores',
        },
        {
          id: 'C-DIN-04',
          expression: 'journal_od - tip_od >= 1.0 mm',
          expectedValue: 1.0,
          actualValue: Number(tipStep.toFixed(2)),
          residualMm: Number((tipStep - 1.0).toFixed(2)),
          status: tipStep >= 1.0 ? 'SATISFIED' : 'WARNING',
          involvedKeys: ['hub_od', 'vane_count'],
          description: 'Ø10 H7 to Ø8 shaft shoulder step for DIN 509 Form E 0.4×0.2 undercut',
        },
      ]
    : [
        {
          id: 'C-WALL-01',
          expression: '(shroud_od - shroud_id) / 2 >= 3.0 mm',
          expectedValue: 3.0,
          actualValue: Number(shroudWall.toFixed(2)),
          residualMm: Number((shroudWall - 3.0).toFixed(2)),
          status: shroudWall >= 3.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['shroud_od', 'shroud_id'],
          description: 'Outer shroud pressure-vessel wall thickness margin',
        },
        {
          id: 'C-FLOW-02',
          expression: '(shroud_id - hub_od) / 2 >= 6.0 mm',
          expectedValue: 6.0,
          actualValue: Number(annulusGap.toFixed(2)),
          residualMm: Number((annulusGap - 6.0).toFixed(2)),
          status: annulusGap >= 6.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['shroud_id', 'hub_od'],
          description: 'Annular flow passage radial span clearance',
        },
        {
          id: 'C-HUB-03',
          expression: '(hub_od - hub_bore) / 2 >= 3.0 mm',
          expectedValue: 3.0,
          actualValue: Number(hubWall.toFixed(2)),
          residualMm: Number((hubWall - 3.0).toFixed(2)),
          status: hubWall >= 3.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
          involvedKeys: ['hub_od', 'hub_bore'],
          description: 'Central hub bore ligament thickness',
        },
        {
          id: 'C-FLG-04',
          expression: '(flange_od - shroud_od) / 2 >= 8.0 mm',
          expectedValue: 8.0,
          actualValue: Number(flangeLip.toFixed(2)),
          residualMm: Number((flangeLip - 8.0).toFixed(2)),
          status: flangeLip >= 8.0 ? 'SATISFIED' : 'WARNING',
          involvedKeys: ['flange_od', 'shroud_od'],
          description: 'Mounting flange bolt-head radial landing clearance',
        },
      ];

  // Worst-case & RSS tolerance stackups on key functional gaps
  const shroudIdF = spec.features.find((x) => x.key === 'shroud_id');
  const hubOdF = spec.features.find((x) => x.key === 'hub_od');
  const shroudOdF = spec.features.find((x) => x.key === 'shroud_od');
  const vaneThickF = spec.features.find((x) => x.key === 'vane_thickness');
  const axialLenF = spec.features.find((x) => x.key === 'axial_length');

  const tolHalf = (feat?: ParametricFeature) =>
    feat ? (Math.abs(feat.tolPlus) + Math.abs(feat.tolMinus)) / 2 : 0.05;

  const tShroudId = tolHalf(shroudIdF) / 2;
  const tHubOd = tolHalf(hubOdF) / 2;
  const tShroudOd = tolHalf(shroudOdF) / 2;

  const annulusWc = tShroudId + tHubOd;
  const annulusRss = Math.sqrt(tShroudId ** 2 + tHubOd ** 2);

  const wallWc = tShroudOd + tShroudId;
  const wallRss = Math.sqrt(tShroudOd ** 2 + tShroudId ** 2);

  const pitchMeanMm =
    (Math.PI * ((f.shroud_id + f.hub_od) / 2)) / Math.max(1, f.vane_count);
  const throatNominal = Math.max(
    1.0,
    pitchMeanMm * Math.cos((f.vane_exit_angle * Math.PI) / 180) -
      f.vane_thickness,
  );
  const tVane = tolHalf(vaneThickF);
  const throatWc = tVane + annulusWc * 0.35;
  const throatRss = Math.sqrt(tVane ** 2 + (annulusWc * 0.35) ** 2);

  const stackups: ToleranceStackupResult[] = isLathe
    ? [
        {
          name: 'Spool Flange-to-Flange Span (76 - 8 - 19)',
          nominalMm: Number((f.axial_length - 27.0).toFixed(3)),
          worstCasePlusMinusMm: Number((tolHalf(axialLenF) + 0.1).toFixed(4)),
          rssPlusMinusMm: Number(Math.hypot(tolHalf(axialLenF), 0.07).toFixed(4)),
          mmcValueMm: Number((f.axial_length - 27.0 + tolHalf(axialLenF)).toFixed(3)),
          lmcValueMm: Number((f.axial_length - 27.0 - tolHalf(axialLenF)).toFixed(3)),
        },
        {
          name: 'Ø10 H7 Bearing Journal Wall over Ø4 Bore',
          nominalMm: Number(hubWall.toFixed(3)),
          worstCasePlusMinusMm: Number((tHubOd + 0.05).toFixed(4)),
          rssPlusMinusMm: Number(Math.hypot(tHubOd, 0.05).toFixed(4)),
          mmcValueMm: Number(
            (
              (getFeatureValue(spec, 'hub_od', 'MMC') -
                getFeatureValue(spec, 'hub_bore', 'MMC')) /
              2
            ).toFixed(3),
          ),
          lmcValueMm: Number(
            (
              (getFeatureValue(spec, 'hub_od', 'LMC') -
                getFeatureValue(spec, 'hub_bore', 'LMC')) /
              2
            ).toFixed(3),
          ),
        },
        {
          name: 'Ø40 Flange Rim Radial Ligament to Ø30 BCD',
          nominalMm: Number(flangeLip.toFixed(3)),
          worstCasePlusMinusMm: Number((0.1 + 0.05).toFixed(4)),
          rssPlusMinusMm: Number(Math.hypot(0.1, 0.05).toFixed(4)),
          mmcValueMm: Number((flangeLip + 0.15).toFixed(3)),
          lmcValueMm: Number((flangeLip - 0.15).toFixed(3)),
        },
      ]
    : [
        {
          name: 'Radial Annulus Passage Height',
          nominalMm: Number(annulusGap.toFixed(3)),
          worstCasePlusMinusMm: Number(annulusWc.toFixed(4)),
          rssPlusMinusMm: Number(annulusRss.toFixed(4)),
          mmcValueMm: Number(
            (
              (getFeatureValue(spec, 'shroud_id', 'MMC') -
                getFeatureValue(spec, 'hub_od', 'MMC')) /
              2
            ).toFixed(3),
          ),
          lmcValueMm: Number(
            (
              (getFeatureValue(spec, 'shroud_id', 'LMC') -
                getFeatureValue(spec, 'hub_od', 'LMC')) /
              2
            ).toFixed(3),
          ),
        },
        {
          name: 'Outer Shroud Wall Thickness',
          nominalMm: Number(shroudWall.toFixed(3)),
          worstCasePlusMinusMm: Number(wallWc.toFixed(4)),
          rssPlusMinusMm: Number(wallRss.toFixed(4)),
          mmcValueMm: Number(
            (
              (getFeatureValue(spec, 'shroud_od', 'MMC') -
                getFeatureValue(spec, 'shroud_id', 'MMC')) /
              2
            ).toFixed(3),
          ),
          lmcValueMm: Number(
            (
              (getFeatureValue(spec, 'shroud_od', 'LMC') -
                getFeatureValue(spec, 'shroud_id', 'LMC')) /
              2
            ).toFixed(3),
          ),
        },
        {
          name: 'Inter-Vane Throat Opening',
          nominalMm: Number(throatNominal.toFixed(3)),
          worstCasePlusMinusMm: Number(throatWc.toFixed(4)),
          rssPlusMinusMm: Number(throatRss.toFixed(4)),
          mmcValueMm: Number((throatNominal - throatWc).toFixed(3)),
          lmcValueMm: Number((throatNominal + throatWc).toFixed(3)),
        },
      ];

  const hasBrokenRelation = relations.some(
    (r) => r.status === 'OVER_CONSTRAINED',
  );
  const dofStatus = hasBrokenRelation
    ? 'OVER_CONSTRAINED'
    : unresolvedAmbiguities > 0
      ? 'UNDER_CONSTRAINED'
      : 'FULLY_CONSTRAINED';

  return {
    dofStatus,
    unresolvedAmbiguities,
    unresolvedConflicts,
    canUnlockCad:
      unresolvedAmbiguities === 0 &&
      unresolvedConflicts === 0 &&
      !hasBrokenRelation,
    relations,
    stackups,
  };
}
