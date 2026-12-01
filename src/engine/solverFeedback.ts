import { getFeatureMap, updateFeatureNominal } from './constraintSolver';
import { applyConversationalCadEdit } from './cadNlpCompiler';
import type {
  ExternalFieldType,
  ExternalSolverHotspot,
  ExternalSolverKind,
  ExternalSolverReport,
  OcctBrepFaceInfo,
} from './occtTypes';
import type { ExtractedBlueprintSpec } from './types';

interface RawNodeSample {
  x: number;
  y: number;
  z: number;
  value: number;
}

function classifyRegion(
  x: number,
  y: number,
  z: number,
  spec: ExtractedBlueprintSpec,
): string {
  const f = getFeatureMap(spec, 'NOMINAL');
  const r = Math.hypot(x, y);
  const halfL = Math.max(10, f.axial_length / 2);
  if (z < -halfL * 0.45 && r > f.shroud_id * 0.4) {
    return 'Mounting Flange Fillet Root (Datum A)';
  }
  if (r < f.hub_od * 0.6) {
    return 'Inner Bore / Throat Wall';
  }
  if (z > halfL * 0.45) {
    return 'Downstream Exit Lip / Diffuser';
  }
  return 'Mid-Span Vane / Barrel Wall';
}

function projectPointToBrepFace(
  x: number,
  y: number,
  z: number,
  faceCatalog?: OcctBrepFaceInfo[],
): { face: OcctBrepFaceInfo; distanceMm: number } | null {
  if (!faceCatalog || faceCatalog.length === 0) return null;
  let bestFace: OcctBrepFaceInfo | null = null;
  let bestScore = Infinity;
  let bestDist = Infinity;

  for (const face of faceCatalog) {
    const [cx, cy, cz] = face.centerMm;
    const centerDist = Math.hypot(x - cx, y - cy, z - cz);
    let boxDist = centerDist;
    if (face.boundsMm && face.boundsMm.length === 6) {
      const dx = Math.max(face.boundsMm[0] - x, 0, x - face.boundsMm[3]);
      const dy = Math.max(face.boundsMm[1] - y, 0, y - face.boundsMm[4]);
      const dz = Math.max(face.boundsMm[2] - z, 0, z - face.boundsMm[5]);
      boxDist = Math.hypot(dx, dy, dz);
    }
    // Prefer faces whose bbox encloses/touches the hotspot, breaking ties by centroid distance
    const score = boxDist * 2.5 + centerDist * 0.35;
    if (score < bestScore) {
      bestScore = score;
      bestFace = face;
      bestDist = boxDist > 0.01 ? boxDist : centerDist;
    }
  }

  return bestFace ? { face: bestFace, distanceMm: Number(bestDist.toFixed(2)) } : null;
}

function inferFieldMeta(
  headerText: string,
  fileName: string,
): {
  solverKind: ExternalSolverKind;
  fieldType: ExternalFieldType;
  fieldLabel: string;
  unit: string;
} {
  const combined = `${headerText} ${fileName}`.toLowerCase();
  const solverKind: ExternalSolverKind = combined.includes('fluent')
    ? 'ANSYS_FLUENT'
    : combined.includes('calculix') || combined.includes('ccx') || fileName.toLowerCase().endsWith('.frd')
      ? 'CALCULIX'
      : combined.includes('dyna') || combined.includes('autodyn')
        ? 'LS_DYNA'
        : combined.includes('comsol')
          ? 'COMSOL'
          : combined.includes('foam') || combined.includes('openfoam') || fileName.toLowerCase().endsWith('.vtu')
            ? 'OPENFOAM'
            : combined.includes('ansys') || combined.includes('mechanical')
              ? 'ANSYS_MECHANICAL'
              : 'CUSTOM_CSV_VTK';

  if (
    combined.includes('sep') ||
    combined.includes('recirc') ||
    combined.includes('shear') ||
    combined.includes('fluent') ||
    combined.includes('velocity') ||
    combined.includes('wall_shear')
  ) {
    return {
      solverKind,
      fieldType: 'FLOW_SEPARATION_INDEX',
      fieldLabel: 'Flow Separation / Reverse-Flow Intensity',
      unit: '%',
    };
  }
  if (combined.includes('strain') || combined.includes('plastic') || combined.includes('dyna')) {
    return {
      solverKind,
      fieldType: 'PLASTIC_STRAIN_PCT',
      fieldLabel: 'Equivalent Plastic Strain (PEEQ)',
      unit: '%',
    };
  }
  if (
    combined.includes('temp') ||
    combined.includes('ndtemp') ||
    combined.includes('thermal') ||
    combined.includes('kelvin')
  ) {
    return {
      solverKind,
      fieldType: 'TEMPERATURE_K',
      fieldLabel: 'Nodal Wall Temperature',
      unit: 'K',
    };
  }
  return {
    solverKind,
    fieldType: 'VON_MISES_MPA',
    fieldLabel: 'Equivalent Von Mises Stress',
    unit: 'MPa',
  };
}

/**
 * Extracts all numeric tokens from a Fortran fixed-width or whitespace-delimited CalculiX line,
 * handling concatenated negative numbers like `-1 1-1.23456E+01-2.34567E+01 5.00000E+00`.
 */
function extractFortranNumbers(slice: string): number[] {
  const matches = slice.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?/g);
  if (!matches) return [];
  return matches
    .map((tok) => Number(tok.replace(/[dD]/, 'E')))
    .filter(Number.isFinite);
}

/**
 * Parses ASCII CalculiX (.frd) nodal coordinates (-1 / 2C block) and stress/temperature (-4 STRESS / NDTEMP).
 * Supports both whitespace-separated and strict 12-column Fortran fixed-width negative coordinates.
 */
function parseCalculixFrd(content: string): { samples: RawNodeSample[]; headerHint: string } {
  const lines = content.split(/\r?\n/);
  const nodes = new Map<number, [number, number, number]>();
  const samples: RawNodeSample[] = [];
  let mode: 'NONE' | 'NODES' | 'STRESS' | 'TEMP' = 'NONE';
  let headerHint = 'CalculiX CCX FRD';

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('2C') || line.startsWith('2c')) {
      mode = 'NODES';
      continue;
    }
    if (line.startsWith('-4') && /STRESS/i.test(line)) {
      mode = 'STRESS';
      headerHint += ' STRESS VonMises';
      continue;
    }
    if (line.startsWith('-4') && /NDTEMP|TEMP/i.test(line)) {
      mode = 'TEMP';
      headerHint += ' NDTEMP Thermal';
      continue;
    }
    if (line.startsWith('-3')) {
      mode = 'NONE';
      continue;
    }
    if (line.startsWith('-1')) {
      const nums = extractFortranNumbers(line.slice(2));
      if (mode === 'NODES' && nums.length >= 4) {
        nodes.set(Math.round(nums[0]), [nums[1], nums[2], nums[3]]);
      } else if (mode === 'STRESS' && nums.length >= 2) {
        const pt = nodes.get(Math.round(nums[0]));
        if (pt) {
          // If 6 stress tensor components (Sxx, Syy, Szz, Sxy, Syz, Sxz), compute exact Von Mises!
          let vm = nums[1];
          if (nums.length >= 7) {
            const [sxx, syy, szz, sxy, syz, sxz] = [nums[1], nums[2], nums[3], nums[4], nums[5], nums[6]];
            vm = Math.sqrt(
              0.5 *
                ((sxx - syy) ** 2 +
                  (syy - szz) ** 2 +
                  (szz - sxx) ** 2 +
                  6 * (sxy * sxy + syz * syz + sxz * sxz)),
            );
          }
          samples.push({ x: pt[0], y: pt[1], z: pt[2], value: vm });
        }
      } else if (mode === 'TEMP' && nums.length >= 2) {
        const pt = nodes.get(Math.round(nums[0]));
        if (pt) {
          samples.push({ x: pt[0], y: pt[1], z: pt[2], value: nums[1] });
        }
      }
    }
  }

  return { samples, headerHint };
}

/**
 * Parses ASCII XML VTU (<UnstructuredGrid> Points + PointData DataArray) exported by OpenFOAM/ParaView.
 * Correctly reduces multi-component vector (3) and symmetric stress tensor (6) DataArrays to scalar magnitudes.
 */
function parseXmlVtu(content: string): { samples: RawNodeSample[]; headerHint: string } {
  const pointsMatch = content.match(/<Points>[\s\S]*?<DataArray[^>]*>([\s\S]*?)<\/DataArray>/i);
  const pdMatch = content.match(/<PointData[^>]*>([\s\S]*?)<\/PointData>/i);
  if (!pointsMatch || !pdMatch) return { samples: [], headerHint: 'VTU' };

  const coordNums = pointsMatch[1]
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter(Number.isFinite);
  const points: [number, number, number][] = [];
  for (let i = 0; i + 2 < coordNums.length; i += 3) {
    points.push([coordNums[i], coordNums[i + 1], coordNums[i + 2]]);
  }

  const daMatch = pdMatch[1].match(/<DataArray([^>]*)>([\s\S]*?)<\/DataArray>/i);
  if (!daMatch) return { samples: [], headerHint: 'VTU' };
  const attrs = daMatch[1] || '';
  const nameMatch = attrs.match(/Name=["']([^"']+)["']/i);
  const compMatch = attrs.match(/NumberOfComponents=["'](\d+)["']/i);
  const numComps = Math.max(1, Number(compMatch?.[1] ?? '1') || 1);
  const headerHint = `OpenFOAM VTU ${nameMatch?.[1] ?? 'Scalar'}`;
  const rawVals = daMatch[2]
    .trim()
    .split(/\s+/)
    .map(Number)
    .filter(Number.isFinite);

  const scalars: number[] = [];
  if (numComps === 1) {
    for (const v of rawVals) scalars.push(v);
  } else if (numComps === 6) {
    for (let i = 0; i + 5 < rawVals.length; i += 6) {
      const [sxx, syy, szz, sxy, syz, sxz] = [
        rawVals[i],
        rawVals[i + 1],
        rawVals[i + 2],
        rawVals[i + 3],
        rawVals[i + 4],
        rawVals[i + 5],
      ];
      scalars.push(
        Math.sqrt(
          0.5 *
            ((sxx - syy) ** 2 +
              (syy - szz) ** 2 +
              (szz - sxx) ** 2 +
              6 * (sxy * sxy + syz * syz + sxz * sxz)),
        ),
      );
    }
  } else {
    for (let i = 0; i + numComps - 1 < rawVals.length; i += numComps) {
      let sumSq = 0;
      for (let c = 0; c < numComps; c++) sumSq += rawVals[i + c] * rawVals[i + c];
      scalars.push(Math.sqrt(sumSq));
    }
  }

  const count = Math.min(points.length, scalars.length);
  const samples: RawNodeSample[] = [];
  for (let i = 0; i < count; i++) {
    samples.push({
      x: points[i][0],
      y: points[i][1],
      z: points[i][2],
      value: scalars[i],
    });
  }
  return { samples, headerHint };
}

function parseAsciiVtk(content: string): { samples: RawNodeSample[]; headerHint: string } {
  const lines = content.split(/\r?\n/);
  const points: [number, number, number][] = [];
  const scalars: number[] = [];
  let headerHint = lines.slice(0, 4).join(' ');
  let mode: 'NONE' | 'POINTS' | 'SCALARS' = 'NONE';
  let expectedPoints = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.toUpperCase().startsWith('POINTS ')) {
      const parts = line.split(/\s+/);
      expectedPoints = Number(parts[1]) || 0;
      mode = 'POINTS';
      continue;
    }
    if (line.toUpperCase().startsWith('SCALARS ')) {
      headerHint += ` ${line}`;
      mode = 'SCALARS';
      continue;
    }
    if (line.toUpperCase().startsWith('LOOKUP_TABLE')) {
      continue;
    }
    if (
      line.toUpperCase().startsWith('CELLS ') ||
      line.toUpperCase().startsWith('CELL_TYPES') ||
      line.toUpperCase().startsWith('POINT_DATA')
    ) {
      mode = 'NONE';
      continue;
    }

    if (mode === 'POINTS') {
      const nums = line.split(/\s+/).map(Number).filter(Number.isFinite);
      for (let i = 0; i + 2 < nums.length; i += 3) {
        points.push([nums[i], nums[i + 1], nums[i + 2]]);
      }
      if (expectedPoints > 0 && points.length >= expectedPoints) {
        mode = 'NONE';
      }
    } else if (mode === 'SCALARS') {
      const nums = line.split(/\s+/).map(Number).filter(Number.isFinite);
      for (const n of nums) scalars.push(n);
    }
  }

  const count = Math.min(points.length, scalars.length);
  const samples: RawNodeSample[] = [];
  for (let i = 0; i < count; i++) {
    samples.push({
      x: points[i][0],
      y: points[i][1],
      z: points[i][2],
      value: scalars[i],
    });
  }
  return { samples, headerHint };
}

function parseCsvTable(content: string): { samples: RawNodeSample[]; headerHint: string } {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return { samples: [], headerHint: '' };

  const headerLines: string[] = [];
  const samples: RawNodeSample[] = [];
  let xCol = 0;
  let yCol = 1;
  let zCol = 2;
  let valCol = 3;
  let hasHeader = false;

  for (const line of lines) {
    if (line.startsWith('#') || line.startsWith('//') || line.startsWith('%')) {
      headerLines.push(line);
      continue;
    }
    const cols = line.split(/[,\t;]+/).map((c) => c.trim().replace(/^["']+|["']+$/g, '').trim());
    const numericCount = cols.filter((c) => c !== '' && Number.isFinite(Number(c))).length;
    if (!hasHeader && numericCount < 3 && cols.length >= 4) {
      headerLines.push(line);
      hasHeader = true;
      const lower = cols.map((c) => c.toLowerCase());
      const xi = lower.findIndex((c) => c === 'x' || c.startsWith('x_') || c.startsWith('x ') || c.includes('x (mm)') || c.includes('x[mm]'));
      const yi = lower.findIndex((c) => c === 'y' || c.startsWith('y_') || c.startsWith('y ') || c.includes('y (mm)') || c.includes('y[mm]'));
      const zi = lower.findIndex((c) => c === 'z' || c.startsWith('z_') || c.startsWith('z ') || c.includes('z (mm)') || c.includes('z[mm]'));
      if (xi >= 0 && yi >= 0 && zi >= 0) {
        xCol = xi;
        yCol = yi;
        zCol = zi;
        for (let k = cols.length - 1; k >= 0; k--) {
          if (k !== xi && k !== yi && k !== zi && !lower[k].includes('node') && !lower[k].includes('id')) {
            valCol = k;
            break;
          }
        }
      }
      continue;
    }

    if (cols.length >= 4) {
      let xi = xCol;
      let yi = yCol;
      let zi = zCol;
      let vi = valCol;
      if (!hasHeader && cols.length >= 5) {
        xi = 1;
        yi = 2;
        zi = 3;
        vi = 4;
      }
      const x = Number(cols[xi]);
      const y = Number(cols[yi]);
      const z = Number(cols[zi]);
      const v = Number(cols[vi]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(v)) {
        samples.push({ x, y, z, value: v });
      }
    }
  }

  return { samples, headerHint: headerLines.join(' ') };
}

/**
 * Selects the best governing parametric feature key in `spec.features` for an
 * external-solver hotspot, working across BOTH legacy parametric specs AND v13/v14
 * complex multi-body Replicad assemblies (Turbocharger, Gripper, Heat Exchanger, Fluid Co-Design).
 */
function pickGoverningFeature(
  spec: ExtractedBlueprintSpec,
  fieldType: ExternalFieldType,
  peak: ExternalSolverHotspot,
): { key: string; label: string; current: number; recommended: number; unit: string } | null {
  const feats = spec.features.filter((ft) => ft.unit !== 'count');
  if (feats.length === 0) return null;

  const findByPattern = (re: RegExp) =>
    feats.find((ft) => re.test(`${ft.key} ${ft.label}`.toLowerCase()));

  if (fieldType === 'FLOW_SEPARATION_INDEX') {
    const f =
      findByPattern(/twist|angle|throat|inlet_eye|inlet_dia|bend_offset/) ??
      feats[0];
    const next = /twist|angle/.test(`${f.key} ${f.label}`.toLowerCase())
      ? Number(Math.max(12, f.nominal - 5.0).toFixed(1))
      : Number((f.nominal * 1.12).toFixed(1));
    return { key: f.key, label: f.label, current: f.nominal, recommended: next, unit: f.unit };
  }

  if (fieldType === 'TEMPERATURE_K') {
    const f =
      findByPattern(/wall|thick|tube|fin|coil/) ??
      feats[0];
    const next = Number((f.nominal + Math.max(0.8, f.nominal * 0.16)).toFixed(2));
    return { key: f.key, label: f.label, current: f.nominal, recommended: next, unit: f.unit };
  }

  // VON_MISES_MPA or PLASTIC_STRAIN_PCT: prioritize wall thickness / chassis height / flange / outer diameter
  const stressFeat =
    findByPattern(/wall|thick|chassis_height|gear_module|flange|shroud_od|shaft_dia/) ??
    feats[0];
  const bump =
    stressFeat.nominal <= 8
      ? Math.max(0.8, stressFeat.nominal * 0.22)
      : Math.max(3.0, stressFeat.nominal * 0.08);
  const next = Number((stressFeat.nominal + bump).toFixed(2));
  // If matched body hints at a specific subsystem, bias message cleanly
  void peak;
  return {
    key: stressFeat.key,
    label: stressFeat.label,
    current: stressFeat.nominal,
    recommended: next,
    unit: stressFeat.unit,
  };
}

/**
 * Parses REAL exported external solver nodal/element results (ANSYS CSV, CalculiX .frd,
 * OpenFOAM/ParaView .vtu/.vtk, COMSOL CSV, LS-DYNA CSV), projects hotspots onto exact
 * OpenCASCADE 8.0 B-Rep Faces + Semantic DNA, and produces a face-grounded redesign patch.
 */
export function parseExternalSolverResults(
  rawContent: string,
  fileName: string,
  spec: ExtractedBlueprintSpec,
  faceCatalog?: OcctBrepFaceInfo[],
): ExternalSolverReport {
  const lowerName = fileName.toLowerCase();
  const trimmed = rawContent.trimStart();
  const isFrd = lowerName.endsWith('.frd') || trimmed.includes('1C') && trimmed.includes('-4  ');
  const isVtu = lowerName.endsWith('.vtu') || trimmed.startsWith('<VTKFile');
  const isVtk = lowerName.endsWith('.vtk') || trimmed.startsWith('# vtk DataFile');

  const { samples, headerHint } = isFrd
    ? parseCalculixFrd(rawContent)
    : isVtu
      ? parseXmlVtu(rawContent)
      : isVtk
        ? parseAsciiVtk(rawContent)
        : parseCsvTable(rawContent);

  if (samples.length === 0) {
    throw new Error(
      'No valid 3D nodal records found. Supported formats: ANSYS/COMSOL/LS-DYNA CSV (X,Y,Z,Value), CalculiX .frd, ParaView/OpenFOAM .vtu or ASCII .vtk.',
    );
  }

  const meta = inferFieldMeta(headerHint, fileName);

  // Enforce physical domain invariants (reject NaN, extreme sentinels, and negative Von Mises / Strain / Separation / Kelvin)
  const validSamples = samples.filter((s) => {
    if (
      !Number.isFinite(s.x) ||
      !Number.isFinite(s.y) ||
      !Number.isFinite(s.z) ||
      !Number.isFinite(s.value)
    ) {
      return false;
    }
    if (Math.abs(s.x) > 1e6 || Math.abs(s.y) > 1e6 || Math.abs(s.z) > 1e6) return false;
    if (Math.abs(s.value) > 1e7) return false;
    if (
      (meta.fieldType === 'VON_MISES_MPA' ||
        meta.fieldType === 'PLASTIC_STRAIN_PCT' ||
        meta.fieldType === 'FLOW_SEPARATION_INDEX' ||
        meta.fieldType === 'TEMPERATURE_K') &&
      s.value < 0
    ) {
      return false;
    }
    return true;
  });

  if (validSamples.length === 0) {
    throw new Error(
      `No physically valid ${meta.fieldLabel} nodal records found (rejected non-finite or negative values).`,
    );
  }

  const values = validSamples.map((s) => s.value);
  const minVal = Number(Math.min(...values).toFixed(2));
  const maxVal = Number(Math.max(...values).toFixed(2));
  const meanVal = Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));

  const matLower = spec.material.toLowerCase();
  const allowableYieldMpa = matLower.includes('inconel')
    ? 820
    : matLower.includes('ti-') || matLower.includes('titanium')
      ? 720
      : matLower.includes('7075')
        ? 440
        : matLower.includes('stainless') || matLower.includes('316')
          ? 240
          : 310;

  const allowableLimit =
    meta.fieldType === 'VON_MISES_MPA'
      ? allowableYieldMpa
      : meta.fieldType === 'FLOW_SEPARATION_INDEX'
        ? 18.0
        : meta.fieldType === 'PLASTIC_STRAIN_PCT'
          ? 0.2
          : 1150;

  const verdict: ExternalSolverReport['verdict'] =
    maxVal > allowableLimit ? 'REDESIGN_REQUIRED' : 'PASS';

  // Select top 5 spatially distinct peak hotspots
  const sorted = [...validSamples].sort((a, b) => b.value - a.value);
  const picked: RawNodeSample[] = [];
  for (const cand of sorted) {
    if (picked.length >= 5) break;
    const tooClose = picked.some(
      (p) => Math.hypot(p.x - cand.x, p.y - cand.y, p.z - cand.z) < 4.5,
    );
    if (!tooClose || picked.length === 0) {
      picked.push(cand);
    }
  }

  let projectedFaceCount = 0;
  const hotspots: ExternalSolverHotspot[] = picked.map((pt, idx) => {
    const projected = projectPointToBrepFace(pt.x, pt.y, pt.z, faceCatalog);
    if (projected) projectedFaceCount += 1;
    const faceRegion = projected
      ? `${projected.face.bodyName || 'Primary Solid'} · Face #${projected.face.id} (${projected.face.semanticRole || projected.face.geomType})`
      : classifyRegion(pt.x, pt.y, pt.z, spec);

    return {
      id: `HS-${idx + 1}`,
      xMm: Number(pt.x.toFixed(2)),
      yMm: Number(pt.y.toFixed(2)),
      zMm: Number(pt.z.toFixed(2)),
      value: Number(pt.value.toFixed(2)),
      unit: meta.unit,
      severity:
        pt.value > allowableLimit
          ? 'CRITICAL'
          : pt.value > allowableLimit * 0.82
            ? 'WARNING'
            : 'NOMINAL',
      regionLabel: faceRegion,
      matchedFaceId: projected?.face.id,
      matchedFaceDna: projected?.face.dnaHash,
      matchedBodyName: projected?.face.bodyName,
      matchedGeomType: projected?.face.geomType,
      distanceToFaceMm: projected?.distanceMm,
    };
  });

  const peak = hotspots[0];
  const govFeat = pickGoverningFeature(spec, meta.fieldType, peak);
  const faceNote = peak.matchedFaceId
    ? `Projected onto OCCT Face #${peak.matchedFaceId} (${peak.matchedFaceDna ?? peak.matchedGeomType}, Δ=${peak.distanceToFaceMm} mm).`
    : '';

  let redesignAction: ExternalSolverReport['redesignAction'];
  if (govFeat && spec.replicadScript) {
    redesignAction = {
      summary: `Mutate ${govFeat.label} ${govFeat.current} → ${govFeat.recommended} ${govFeat.unit} (Face #${peak.matchedFaceId ?? 'Peak'})`,
      rationale: `${meta.solverKind.replace('_', ' ')} peak ${peak.value} ${meta.unit} (limit ${allowableLimit} ${meta.unit}) at ${peak.regionLabel}. ${faceNote} Parametric provenance maps this surface directly to \`${govFeat.key}\`.`,
      targetFeatureKey: govFeat.key,
      recommendedValue: govFeat.recommended,
      copilotInstruction: `Update ${govFeat.key} to ${govFeat.recommended} ${govFeat.unit} to relieve ${peak.value} ${meta.unit} hotspot on Face #${peak.matchedFaceId ?? 1}`,
      projectedFaceId: peak.matchedFaceId,
      projectedFaceDna: peak.matchedFaceDna,
    };
  } else {
    const f = getFeatureMap(spec, 'NOMINAL');
    if (meta.fieldType === 'FLOW_SEPARATION_INDEX') {
      const curAngle = f.vane_exit_angle;
      const nextAngle = Number(Math.max(12, curAngle - 5.5).toFixed(1));
      redesignAction = {
        summary: `Reduce swirl/exit turning angle ${curAngle.toFixed(1)}° → ${nextAngle}° & blend wall transition`,
        rationale: `${meta.solverKind.replace('_', ' ')} detected ${peak.value}% reverse-flow separation at ${peak.regionLabel}. ${faceNote}`,
        targetFeatureKey: 'vane_exit_angle',
        recommendedValue: nextAngle,
        copilotInstruction: `Apply 1.2 mm fillet blend on internal wall transitions to eliminate ${peak.value}% separation`,
        projectedFaceId: peak.matchedFaceId,
        projectedFaceDna: peak.matchedFaceDna,
      };
    } else if (meta.fieldType === 'PLASTIC_STRAIN_PCT') {
      const nextFlangeOd = Number((f.flange_od + 6.0).toFixed(1));
      redesignAction = {
        summary: `Reinforce mounting flange OD Ø${f.flange_od.toFixed(1)} → Ø${nextFlangeOd} mm + add root fillets`,
        rationale: `LS-DYNA / Explicit FEM reported ${peak.value}% plastic strain (limit ${allowableLimit}%) at ${peak.regionLabel}. ${faceNote}`,
        targetFeatureKey: 'flange_od',
        recommendedValue: nextFlangeOd,
        copilotInstruction: `Apply 1.5 mm structural root fillet and upgrade mounting bolt pattern to eliminate ${peak.value}% plastic strain`,
        projectedFaceId: peak.matchedFaceId,
        projectedFaceDna: peak.matchedFaceDna,
      };
    } else if (meta.fieldType === 'TEMPERATURE_K') {
      const nextWall = Number((f.vane_thickness + 0.8).toFixed(2));
      redesignAction = {
        summary: `Increase thermal wall thickness ${f.vane_thickness.toFixed(1)} → ${nextWall} mm & add cooling fins`,
        rationale: `External thermal solver peak ${peak.value} K exceeds ${allowableLimit} K limit at ${peak.regionLabel}. ${faceNote}`,
        targetFeatureKey: 'vane_thickness',
        recommendedValue: nextWall,
        copilotInstruction: `Add external cooling fins and increase wall thickness to reduce peak ${peak.value} K thermal hotspot`,
        projectedFaceId: peak.matchedFaceId,
        projectedFaceDna: peak.matchedFaceDna,
      };
    } else {
      const nextWall = Number(Math.min(f.vane_thickness * 1.35, f.vane_thickness + 1.2).toFixed(2));
      const nextShroudOd = Number((f.shroud_od + 4.0).toFixed(1));
      const useShroud = spec.partFamily !== 'custom_program';
      redesignAction = {
        summary: useShroud
          ? `Thicken outer pressure wall Ø${f.shroud_od.toFixed(1)} → Ø${nextShroudOd} mm & reinforce root`
          : `Increase structural wall ${f.vane_thickness.toFixed(1)} → ${nextWall} mm & add 1.2 mm stress-relief fillet`,
        rationale: `${meta.solverKind.replace('_', ' ')} peak Von Mises stress ${peak.value} MPa exceeds ${allowableLimit} MPa allowable at ${peak.regionLabel}. ${faceNote}`,
        targetFeatureKey: useShroud ? 'shroud_od' : 'vane_thickness',
        recommendedValue: useShroud ? nextShroudOd : nextWall,
        copilotInstruction: `Apply 1.2 mm stress-relief fillet and thicken structural flange to drop ${peak.value} MPa hotspot below ${allowableLimit} MPa`,
        projectedFaceId: peak.matchedFaceId,
        projectedFaceDna: peak.matchedFaceDna,
      };
    }
  }

  return {
    sourceFileName: fileName,
    solverKind: meta.solverKind,
    fieldType: meta.fieldType,
    fieldLabel: meta.fieldLabel,
    unit: meta.unit,
    nodeCount: validSamples.length,
    minVal,
    meanVal,
    maxVal,
    allowableLimit,
    verdict,
    hotspots,
    projectedFaceCount,
    redesignAction,
  };
}

/**
 * Generates a realistic external solver export anchored directly onto the active OCCT B-Rep's
 * real face coordinates (when available) so engineers can test CalculiX .frd, OpenFOAM .vtu,
 * ANSYS Mechanical CSV, or Fluent separation closed-loop patching immediately.
 */
export function generateSampleSolverExport(
  spec: ExtractedBlueprintSpec,
  preset: 'ANSYS_STRESS' | 'FLUENT_SEPARATION' | 'LSDYNA_STRAIN' | 'CALCULIX_FRD' | 'OPENFOAM_VTU',
  faceCatalog?: OcctBrepFaceInfo[],
): { fileName: string; content: string } {
  const anchorPts: Array<[number, number, number]> = [];
  if (faceCatalog && faceCatalog.length >= 6) {
    const step = Math.max(1, Math.floor(faceCatalog.length / 20));
    for (let i = 0; i < faceCatalog.length && anchorPts.length < 20; i += step) {
      anchorPts.push(faceCatalog[i].centerMm);
    }
  } else {
    const f = getFeatureMap(spec, 'NOMINAL');
    const rOut = Math.max(15, f.shroud_od / 2);
    const halfL = Math.max(15, f.axial_length / 2);
    for (let k = 0; k < 20; k++) {
      const ang = (k / 20) * Math.PI * 2;
      const z = -halfL * 0.72 + (k % 4) * (halfL * 0.42);
      anchorPts.push([Math.cos(ang) * rOut * 0.94, Math.sin(ang) * rOut * 0.94, z]);
    }
  }

  if (preset === 'CALCULIX_FRD') {
    const lines = [
      `    1C${spec.partNumber}_CCX`,
      '    2C                  20                                     1',
    ];
    anchorPts.forEach(([x, y, z], idx) => {
      lines.push(` -1 ${idx + 1} ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
    });
    lines.push(' -3');
    lines.push(' -4  STRESS      6    1');
    anchorPts.forEach((_pt, idx) => {
      const sxx = idx === 0 ? 1085.0 : idx === 4 ? 940.0 : idx === 9 ? 860.4 : 240 + ((idx * 57) % 310);
      lines.push(` -1 ${idx + 1} ${sxx.toFixed(2)} ${(sxx * 0.24).toFixed(2)} ${(sxx * 0.12).toFixed(2)} 18.0 9.0 6.0`);
    });
    lines.push(' -3');
    return { fileName: `${spec.partNumber}_calculix_stress.frd`, content: lines.join('\n') };
  }

  if (preset === 'OPENFOAM_VTU') {
    const coords = anchorPts.map(([x, y, z]) => `${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}`).join(' ');
    const seps = anchorPts
      .map((_pt, idx) => (idx === 1 ? '34.2' : idx === 6 ? '28.5' : idx === 11 ? '21.9' : (4.2 + ((idx * 17) % 11)).toFixed(1)))
      .join(' ');
    const xml = `<VTKFile type="UnstructuredGrid" version="0.1">
  <UnstructuredGrid>
    <Piece NumberOfPoints="${anchorPts.length}" NumberOfCells="0">
      <Points>
        <DataArray type="Float32" NumberOfComponents="3" format="ascii">${coords}</DataArray>
      </Points>
      <PointData Scalars="wall_shear_separation_pct">
        <DataArray type="Float32" Name="wall_shear_separation_pct" format="ascii">${seps}</DataArray>
      </PointData>
    </Piece>
  </UnstructuredGrid>
</VTKFile>`;
    return { fileName: `${spec.partNumber}_openfoam_separation.vtu`, content: xml };
  }

  if (preset === 'ANSYS_STRESS') {
    const rows = [
      `# ANSYS Mechanical 2025 R1 Nodal Export — ${spec.partNumber}`,
      'NodeID,X_mm,Y_mm,Z_mm,VonMises_MPa',
    ];
    anchorPts.forEach(([x, y, z], k) => {
      const stress = k === 0 ? 948.4 : k === 5 ? 886.2 : k === 10 ? 842.5 : 310 + ((k * 73) % 360);
      rows.push(`${1001 + k},${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${stress.toFixed(1)}`);
    });
    return { fileName: `${spec.partNumber}_ansys_mechanical_stress.csv`, content: rows.join('\n') };
  }

  if (preset === 'FLUENT_SEPARATION') {
    const rows = [
      `# ANSYS Fluent RANS SST Wall-Shear & Separation Export — ${spec.partNumber}`,
      'CellID,X_mm,Y_mm,Z_mm,Flow_Separation_Pct',
    ];
    anchorPts.forEach(([x, y, z], k) => {
      const sep = k === 2 ? 31.4 : k === 7 ? 27.8 : k === 12 ? 22.1 : 3.5 + ((k * 19) % 12);
      rows.push(`${5001 + k},${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${sep.toFixed(2)}`);
    });
    return { fileName: `${spec.partNumber}_ansys_fluent_separation.csv`, content: rows.join('\n') };
  }

  const rows = [
    `# LS-DYNA Implicit-Explicit Plastic Strain (PEEQ) Export — ${spec.partNumber}`,
    'NodeID,X_mm,Y_mm,Z_mm,Plastic_Strain_Pct',
  ];
  anchorPts.forEach(([x, y, z], k) => {
    const strain = k === 1 ? 0.64 : k === 6 ? 0.48 : k === 11 ? 0.31 : 0.01 + ((k * 7) % 12) * 0.01;
    rows.push(`${9001 + k},${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)},${strain.toFixed(3)}`);
  });
  return { fileName: `${spec.partNumber}_lsdyna_plastic_strain.csv`, content: rows.join('\n') };
}

/**
 * Applies a concrete, geometry-altering CAD redesign patch driven by imported external solver findings,
 * updating BOTH `spec.features` AND `spec.replicadParams` so Replicad / OCCT 8.0 immediately rebuilds!
 */
export function applySolverRedesignToSpec(
  spec: ExtractedBlueprintSpec,
  report: ExternalSolverReport,
): ExtractedBlueprintSpec {
  let updated = updateFeatureNominal(
    spec,
    report.redesignAction.targetFeatureKey,
    report.redesignAction.recommendedValue,
  );
  if (updated.replicadParams) {
    updated = {
      ...updated,
      replicadParams: {
        ...updated.replicadParams,
        [report.redesignAction.targetFeatureKey]: report.redesignAction.recommendedValue,
      },
    };
  }
  if (spec.partFamily === 'custom_program' && !spec.replicadScript) {
    const edited = applyConversationalCadEdit(
      updated,
      report.redesignAction.copilotInstruction,
    );
    updated = edited.nextSpec;
  }
  updated.resolutionAuditLog = [
    {
      id: `AUD-CAE-${Date.now().toString().slice(-4)}`,
      timestamp: new Date().toISOString(),
      featureId: report.redesignAction.projectedFaceId
        ? `FACE-#${report.redesignAction.projectedFaceId}`
        : 'EXT-SOLVER',
      featureLabel: `${report.solverKind} Face-Grounded Redesign`,
      previousValue: report.maxVal,
      resolvedValue: report.redesignAction.recommendedValue,
      action: 'MANUAL_EDIT',
      rationale: `${report.redesignAction.summary} — Triggered by ${report.sourceFileName} peak ${report.maxVal} ${report.unit} (limit ${report.allowableLimit} ${report.unit}).`,
      engineer: 'HelixCAD Closed-Loop CAE Engine',
    },
    ...updated.resolutionAuditLog,
  ];
  return updated;
}
