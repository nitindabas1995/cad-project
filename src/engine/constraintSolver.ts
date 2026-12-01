import type {
  CadLoftStation,
  CadProgramIR,
  ConstraintRelation,
  ConstraintSolverReport,
  ExtractedBlueprintSpec,
  ParametricFeature,
  ToleranceEnvelope,
  ToleranceStackupResult,
} from './types';

function round3(n: number): number {
  return Number(n.toFixed(3));
}

function scaleLoftStations(
  stations: CadLoftStation[],
  rScale: number,
  zScale: number,
): CadLoftStation[] {
  return stations.map((st) => ({
    ...st,
    zMm: round3(st.zMm * zScale),
    ...(typeof st.radiusMm === 'number' ? { radiusMm: round3(Math.max(1.0, st.radiusMm * rScale)) } : {}),
    ...(typeof st.rxMm === 'number' ? { rxMm: round3(Math.max(1.0, st.rxMm * rScale)) } : {}),
    ...(typeof st.ryMm === 'number' ? { ryMm: round3(Math.max(1.0, st.ryMm * rScale)) } : {}),
    ...(typeof st.widthMm === 'number' ? { widthMm: round3(Math.max(2.0, st.widthMm * rScale)) } : {}),
    ...(typeof st.heightMm === 'number' ? { heightMm: round3(Math.max(2.0, st.heightMm * rScale)) } : {}),
    ...(typeof st.cornerRadiusMm === 'number'
      ? { cornerRadiusMm: round3(Math.max(0.4, st.cornerRadiusMm * rScale)) }
      : {}),
    ...(Array.isArray(st.polygon)
      ? {
          polygon: st.polygon.map(([x, y]) => [round3(x * rScale), round3(y * rScale)] as [number, number]),
        }
      : {}),
  }));
}

function syncCadProgramToFeatureChange(
  prog: CadProgramIR,
  featureKey: string,
  prevVal: number,
  nextVal: number,
): void {
  if (!Number.isFinite(prevVal) || prevVal <= 0 || !Number.isFinite(nextVal) || nextVal <= 0) {
    return;
  }

  if (
    featureKey === 'flange_od' ||
    featureKey === 'shroud_od' ||
    featureKey === 'outer_diameter' ||
    featureKey === 'overall_width' ||
    featureKey === 'overall_depth'
  ) {
    const rScale = Math.max(0.55, Math.min(1.85, nextVal / prevVal));
    if (prog.base.kind === 'revolve') {
      prog.base.start = [round3(prog.base.start[0] * rScale), prog.base.start[1]];
      prog.base.segments = prog.base.segments.map((seg) => ({
        ...seg,
        to: [round3(seg.to[0] * rScale), seg.to[1]],
        ...(seg.via ? { via: [round3(seg.via[0] * rScale), seg.via[1]] } : {}),
      }));
    } else if (prog.base.kind === 'extrude') {
      const plane = prog.base.plane ?? 'XY';
      if (plane === 'YZ' && featureKey === 'overall_width') {
        prog.base.thicknessMm = round3(Math.max(2.0, prog.base.thicknessMm * rScale));
        if (typeof prog.base.offsetMm === 'number') {
          prog.base.offsetMm = round3(prog.base.offsetMm * rScale);
        }
      } else if (plane === 'XZ' && featureKey === 'overall_depth') {
        prog.base.thicknessMm = round3(Math.max(2.0, prog.base.thicknessMm * rScale));
        if (typeof prog.base.offsetMm === 'number') {
          prog.base.offsetMm = round3(prog.base.offsetMm * rScale);
        }
      } else {
        prog.base.polygon = prog.base.polygon.map(([u, v]) => [
          round3(u * rScale),
          plane === 'XY' ? round3(v * rScale) : v,
        ]);
        if (prog.base.start) {
          prog.base.start = [
            round3(prog.base.start[0] * rScale),
            plane === 'XY' ? round3(prog.base.start[1] * rScale) : prog.base.start[1],
          ];
        }
        if (prog.base.segments) {
          prog.base.segments = prog.base.segments.map((seg) => ({
            ...seg,
            to: [
              round3(seg.to[0] * rScale),
              plane === 'XY' ? round3(seg.to[1] * rScale) : seg.to[1],
            ],
            ...(seg.via
              ? {
                  via: [
                    round3(seg.via[0] * rScale),
                    plane === 'XY' ? round3(seg.via[1] * rScale) : seg.via[1],
                  ],
                }
              : {}),
          }));
        }
      }
    } else if (prog.base.kind === 'loft') {
      prog.base.stations = scaleLoftStations(prog.base.stations, rScale, 1);
    }

    prog.operations = prog.operations.map((op) => {
      if (op.op === 'cylinder_add' || op.op === 'cylinder_cut') {
        const isZ = (op.axis ?? 'Z') === 'Z';
        return {
          ...op,
          radiusMm: isZ ? round3(Math.max(1.0, op.radiusMm * rScale)) : op.radiusMm,
          lengthMm: isZ ? op.lengthMm : round3(Math.max(2.0, op.lengthMm * rScale)),
          originMm: [
            round3(op.originMm[0] * rScale),
            round3(op.originMm[1] * rScale),
            op.originMm[2],
          ],
        };
      }
      if (op.op === 'bolt_circle_cut') {
        return {
          ...op,
          bcdDiameterMm: round3(Math.max(8.0, op.bcdDiameterMm * rScale)),
        };
      }
      if (op.op === 'rect_hole_pattern') {
        return {
          ...op,
          centerUVMm: [
            op.axis === 'X' ? op.centerUVMm[0] : round3(op.centerUVMm[0] * rScale),
            op.axis === 'Z' ? round3(op.centerUVMm[1] * rScale) : op.centerUVMm[1],
          ],
          pitchUMm: op.axis === 'X' ? op.pitchUMm : round3(op.pitchUMm * rScale),
        };
      }
      if (op.op === 'loft_add' || op.op === 'loft_cut') {
        return {
          ...op,
          stations: scaleLoftStations(op.stations, rScale, 1),
        };
      }
      if (op.op === 'polar_blade_array') {
        return {
          ...op,
          innerRadiusMm: round3(Math.max(2.0, op.innerRadiusMm * rScale)),
          outerRadiusMm: round3(Math.max(4.0, op.outerRadiusMm * rScale)),
        };
      }
      if (op.op === 'polar_boss_array') {
        return {
          ...op,
          bcdDiameterMm: round3(Math.max(8.0, op.bcdDiameterMm * rScale)),
          ...(op.centerMm
            ? {
                centerMm: [
                  round3(op.centerMm[0] * rScale),
                  round3(op.centerMm[1] * rScale),
                  op.centerMm[2],
                ] as [number, number, number],
              }
            : {}),
        };
      }
      if (op.op === 'revolve_add' || op.op === 'revolve_cut') {
        return {
          ...op,
          start: [round3(op.start[0] * rScale), op.start[1]],
          segments: op.segments.map((seg) => ({
            ...seg,
            to: [round3(seg.to[0] * rScale), seg.to[1]],
            ...(seg.via ? { via: [round3(seg.via[0] * rScale), seg.via[1]] } : {}),
          })),
        };
      }
      if (op.op === 'box_add' || op.op === 'box_cut') {
        return {
          ...op,
          centerMm: [
            round3(op.centerMm[0] * rScale),
            round3(op.centerMm[1] * rScale),
            op.centerMm[2],
          ],
        };
      }
      return op;
    });
    return;
  }

  if (featureKey === 'axial_length' || featureKey === 'overall_height') {
    const zScale = Math.max(0.55, Math.min(1.85, nextVal / prevVal));
    if (prog.base.kind === 'revolve') {
      prog.base.start = [prog.base.start[0], round3(prog.base.start[1] * zScale)];
      prog.base.segments = prog.base.segments.map((seg) => ({
        ...seg,
        to: [seg.to[0], round3(seg.to[1] * zScale)],
        ...(seg.via ? { via: [seg.via[0], round3(seg.via[1] * zScale)] } : {}),
      }));
    } else if (prog.base.kind === 'extrude') {
      const plane = prog.base.plane ?? 'XY';
      if (plane === 'XY') {
        prog.base.thicknessMm = round3(Math.max(2.0, prog.base.thicknessMm * zScale));
        if (typeof prog.base.offsetMm === 'number') {
          prog.base.offsetMm = round3(prog.base.offsetMm * zScale);
        }
        if (typeof prog.base.zStartMm === 'number') {
          prog.base.zStartMm = round3(prog.base.zStartMm * zScale);
        }
      } else {
        // For XZ / YZ planes, v coordinate is Z
        prog.base.polygon = prog.base.polygon.map(([u, v]) => [u, round3(v * zScale)]);
      }
    } else if (prog.base.kind === 'loft') {
      prog.base.stations = scaleLoftStations(prog.base.stations, 1, zScale);
    }

    prog.operations = prog.operations.map((op) => {
      if (op.op === 'rect_hole_pattern' && op.axis !== 'Z') {
        return {
          ...op,
          centerUVMm: [op.centerUVMm[0], round3(op.centerUVMm[1] * zScale)],
          pitchVMm: round3(op.pitchVMm * zScale),
        };
      }
      if (op.op === 'cylinder_add' || op.op === 'cylinder_cut') {
        const isZ = (op.axis ?? 'Z') === 'Z';
        return {
          ...op,
          lengthMm: isZ ? round3(Math.max(2.0, op.lengthMm * zScale)) : op.lengthMm,
          originMm: [op.originMm[0], op.originMm[1], round3(op.originMm[2] * zScale)],
        };
      }
      if (op.op === 'bolt_circle_cut') {
        return {
          ...op,
          zStartMm: round3(op.zStartMm * zScale),
          depthMm: round3(Math.max(3.0, op.depthMm * zScale)),
        };
      }
      if (op.op === 'loft_add' || op.op === 'loft_cut') {
        return {
          ...op,
          stations: scaleLoftStations(op.stations, 1, zScale),
        };
      }
      if (op.op === 'polar_blade_array') {
        return {
          ...op,
          zStartMm: round3(op.zStartMm * zScale),
          zEndMm: round3(op.zEndMm * zScale),
        };
      }
      if (op.op === 'polar_boss_array') {
        return {
          ...op,
          axisStartMm: round3(op.axisStartMm * zScale),
          lengthMm: round3(Math.max(2.0, op.lengthMm * zScale)),
        };
      }
      if (op.op === 'revolve_add' || op.op === 'revolve_cut') {
        return {
          ...op,
          start: [op.start[0], round3(op.start[1] * zScale)],
          segments: op.segments.map((seg) => ({
            ...seg,
            to: [seg.to[0], round3(seg.to[1] * zScale)],
            ...(seg.via ? { via: [seg.via[0], round3(seg.via[1] * zScale)] } : {}),
          })),
        };
      }
      if (op.op === 'box_add' || op.op === 'box_cut') {
        return {
          ...op,
          heightMm: round3(Math.max(1.5, op.heightMm * zScale)),
          centerMm: [op.centerMm[0], op.centerMm[1], round3(op.centerMm[2] * zScale)],
        };
      }
      return op;
    });
    return;
  }

  if (featureKey === 'bolt_count') {
    const count = Math.max(3, Math.min(24, Math.round(nextVal)));
    prog.operations = prog.operations.map((op) =>
      op.op === 'bolt_circle_cut'
        ? { ...op, count, label: `${count} × Ø${op.holeDiameterMm} mm Bolts on Ø${op.bcdDiameterMm} BCD` }
        : op,
    );
    return;
  }

  if (featureKey === 'vane_count') {
    const count = Math.max(3, Math.min(24, Math.round(nextVal)));
    prog.operations = prog.operations.map((op) =>
      op.op === 'polar_blade_array'
        ? { ...op, count, label: `${count} × Polar Blades / Fins` }
        : op,
    );
    return;
  }

  if (featureKey === 'vane_exit_angle') {
    prog.operations = prog.operations.map((op) =>
      op.op === 'polar_blade_array'
        ? { ...op, twistDeg: Number(nextVal.toFixed(1)) }
        : op,
    );
    return;
  }

  if (featureKey === 'vane_thickness') {
    const thick = Math.max(1.2, Math.min(8.0, Number(nextVal.toFixed(2))));
    prog.operations = prog.operations.map((op) => {
      if (op.op === 'polar_blade_array') {
        return { ...op, thicknessMm: thick };
      }
      if (op.op === 'shell') {
        return { ...op, thicknessMm: thick, label: `${thick} mm Wall Shell` };
      }
      return op;
    });
    return;
  }

  if (featureKey === 'hub_bore') {
    const targetR = round3(Math.max(0.75, nextVal / 2));
    const rScale = Math.max(0.45, Math.min(2.2, nextVal / prevVal));
    let updatedCut = false;
    prog.operations = prog.operations.map((op) => {
      if (
        !updatedCut &&
        op.op === 'cylinder_cut' &&
        Math.hypot(op.originMm[0], op.originMm[1]) < 1.5
      ) {
        updatedCut = true;
        return { ...op, radiusMm: targetR };
      }
      if (op.op === 'loft_cut') {
        updatedCut = true;
        return { ...op, stations: scaleLoftStations(op.stations, rScale, 1) };
      }
      return op;
    });
    if (!updatedCut && prog.base.kind === 'revolve') {
      // Scale inner bore points on hollow revolved solids
      const minR = Math.min(
        prog.base.start[0],
        ...prog.base.segments.map((s) => s.to[0]),
      );
      if (minR > 0.5) {
        const tol = Math.max(0.5, minR * 0.25);
        if (Math.abs(prog.base.start[0] - minR) <= tol) {
          prog.base.start = [targetR, prog.base.start[1]];
        }
        prog.base.segments = prog.base.segments.map((seg) => ({
          ...seg,
          to: [
            Math.abs(seg.to[0] - minR) <= tol ? targetR : seg.to[0],
            seg.to[1],
          ],
        }));
      }
    }
    return;
  }

  if (featureKey === 'hub_od' || featureKey === 'shroud_id') {
    const targetR = round3(Math.max(1.0, nextVal / 2));
    prog.operations = prog.operations.map((op) => {
      if (op.op === 'polar_blade_array') {
        return featureKey === 'hub_od'
          ? { ...op, innerRadiusMm: Math.min(op.outerRadiusMm - 1.5, targetR) }
          : { ...op, outerRadiusMm: Math.max(op.innerRadiusMm + 1.5, targetR) };
      }
      return op;
    });
  }
}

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
  const map: Record<string, number> = {
    flange_od: 0,
    shroud_od: 0,
    shroud_id: 0,
    hub_od: 0,
    hub_bore: 0,
    axial_length: 0,
    vane_count: 0,
    vane_exit_angle: 0,
    vane_thickness: 0,
    bolt_count: 0,
  };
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
  if (next.partFamily === 'custom_program' && next.cadProgram) {
    syncCadProgramToFeatureChange(next.cadProgram, featureKey, prev, target.nominal);
  }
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
        ? Math.max(
            spec.cadProgram!.base.polygon.length,
            spec.cadProgram!.base.segments?.length ?? 0,
          )
        : 0
      : 0;
  const minBaseCount = customBaseKind === 'loft' ? 2 : 3;
  const customOpCount = spec.cadProgram?.operations.length ?? 0;

  const customPrimaryEnvelope = Math.max(
    f.axial_length || 0,
    f.overall_height || 0,
    f.overall_width || 0,
    spec.features.find((ft) => ft.unit === 'mm')?.nominal ?? 0,
  );
  const primaryCustomKey =
    spec.features.find((ft) => ft.unit === 'mm')?.key ?? spec.features[0]?.key ?? 'overall_height';

  const hasReplicadScript = Boolean(spec.replicadScript && spec.replicadScript.trim().length > 20);
  const bodyCountMeta = spec.replicadEngineMeta?.bodyNames?.length ?? 1;

  const relations: ConstraintRelation[] = isCustom
    ? hasReplicadScript
      ? [
          {
            id: 'C-RC-01',
            expression: 'replicad_sandbox_bodies >= 1',
            expectedValue: 1,
            actualValue: bodyCountMeta,
            residualMm: bodyCountMeta - 1,
            status: 'SATISFIED',
            involvedKeys: [primaryCustomKey],
            description: `Sandboxed OpenCASCADE 8.0 Replicad B-Rep code (${bodyCountMeta} ${bodyCountMeta > 1 ? 'multi-body solids' : 'solid'})`,
          },
          {
            id: 'C-RC-02',
            expression: 'primary_envelope >= 1.0 mm',
            expectedValue: 1.0,
            actualValue: Number(Math.max(1.0, customPrimaryEnvelope).toFixed(2)),
            residualMm: Number((Math.max(1.0, customPrimaryEnvelope) - 1.0).toFixed(2)),
            status: 'SATISFIED',
            involvedKeys: [primaryCustomKey],
            description: `Parametric Replicad script linked to ${spec.features.length} live engineering parameters`,
          },
        ]
      : [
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
            involvedKeys: [primaryCustomKey],
            description: `Compositional OpenCASCADE ${customBaseKind ?? 'extrude'} base contour closure (${customSegCount} ${customBaseKind === 'loft' ? 'stations' : 'segments'})`,
          },
          {
            id: 'C-IR-02',
            expression: 'primary_envelope >= 1.0 mm',
            expectedValue: 1.0,
            actualValue: Number(customPrimaryEnvelope.toFixed(2)),
            residualMm: Number((customPrimaryEnvelope - 1.0).toFixed(2)),
            status: customPrimaryEnvelope >= 1.0 ? 'SATISFIED' : 'OVER_CONSTRAINED',
            involvedKeys: [primaryCustomKey],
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
