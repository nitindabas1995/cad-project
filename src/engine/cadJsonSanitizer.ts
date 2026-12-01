import { synthesizeCadProgramFromPrompt } from './cadNlpCompiler';
import type {
  CadLoftStation,
  CadProgramIR,
  CadRevolveSegment,
} from './types';

type CadBaseGeometry = CadProgramIR['base'];
type CadOperation = CadProgramIR['operations'][number];

/**
 * Strips BOM, markdown code fences, leading/trailing prose, trailing commas,
 * and attempts balanced brace/bracket repair so LLM JSON outputs parse reliably.
 */
function cleanJsonText(raw: string): string {
  let s = raw.replace(/^\uFEFF/, '').trim();

  // Extract content inside ```json ... ``` or ``` ... ``` if present
  const fenceMatch = s.match(/```(?:json|JSON)?\s*([\s\S]*?)```/);
  if (fenceMatch && fenceMatch[1]) {
    s = fenceMatch[1].trim();
  }

  // Locate the outermost JSON object or array
  const firstObj = s.indexOf('{');
  const firstArr = s.indexOf('[');
  let start = -1;
  if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
    start = firstObj;
  } else if (firstArr !== -1) {
    start = firstArr;
  }
  if (start > 0) {
    s = s.slice(start);
  }

  // Trim trailing non-JSON commentary after the last matching closing delimiter
  const lastObj = s.lastIndexOf('}');
  const lastArr = s.lastIndexOf(']');
  const end = Math.max(lastObj, lastArr);
  if (end !== -1 && end < s.length - 1) {
    s = s.slice(0, end + 1);
  }

  // Escape unescaped control characters inside string literals
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      continue;
    }
    if (inStr) {
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
    }
    out += ch;
  }

  // Remove trailing commas before } or ]
  out = out.replace(/,\s*([}\]])/g, '$1');
  return out;
}

/**
 * Attempts to close truncated JSON (unclosed string/braces/brackets) gracefully.
 */
function repairTruncatedJson(text: string): string {
  let s = text.trim();
  const stack: string[] = [];
  let inStr = false;
  let escaped = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inStr) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (!inStr) {
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if ((ch === '}' || ch === ']') && stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
  }

  if (inStr) s += '"';
  // Drop dangling colon or comma at truncation point
  s = s.replace(/[,:\s]+$/, '');
  while (stack.length > 0) {
    s += stack.pop();
  }
  return s.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Tolerant, deterministic JSON parser for Gemini API outputs.
 * Handles markdown code fences, prose wrappers, trailing commas, unescaped newlines,
 * double-encoded JSON strings ("\"{...}\""), and minor truncation.
 */
export function safeParseAiJson<T = Record<string, unknown>>(
  raw: unknown,
  fallback?: T,
): T {
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    return raw as T;
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    if (fallback !== undefined) return fallback;
    throw new Error('Empty JSON response from AI extractor.');
  }

  let candidate: unknown = raw.trim();

  for (let depth = 0; depth < 3; depth++) {
    if (typeof candidate !== 'string') {
      return candidate as T;
    }
    const str = candidate.trim();
    if (!str) break;

    // 1. Direct parse
    try {
      const parsed = JSON.parse(str);
      if (typeof parsed === 'string') {
        candidate = parsed;
        continue;
      }
      return parsed as T;
    } catch {
      // continue to sanitized parse
    }

    // 2. Cleaned parse (fences, prose, control chars, trailing commas)
    const cleaned = cleanJsonText(str);
    try {
      const parsed = JSON.parse(cleaned);
      if (typeof parsed === 'string') {
        candidate = parsed;
        continue;
      }
      return parsed as T;
    } catch {
      // continue to truncated repair
    }

    // 3. Truncation-repaired parse
    const repaired = repairTruncatedJson(cleaned);
    try {
      const parsed = JSON.parse(repaired);
      if (typeof parsed === 'string') {
        candidate = parsed;
        continue;
      }
      return parsed as T;
    } catch {
      break;
    }
  }

  if (fallback !== undefined) return fallback;
  throw new Error('Could not parse structured JSON from AI response.');
}

function toFinite(val: unknown, def: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : def;
}

function toPoint2(pt: unknown): [number, number] | null {
  if (Array.isArray(pt) && pt.length >= 2) {
    const a = Number(pt[0]);
    const b = Number(pt[1]);
    if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
  }
  if (pt && typeof pt === 'object') {
    const obj = pt as Record<string, unknown>;
    const a = Number(obj.x ?? obj.r ?? obj[0]);
    const b = Number(obj.y ?? obj.z ?? obj[1]);
    if (Number.isFinite(a) && Number.isFinite(b)) return [a, b];
  }
  return null;
}

function toPoint3(pt: unknown, def: [number, number, number]): [number, number, number] {
  if (Array.isArray(pt) && pt.length >= 3) {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    const z = Number(pt[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  if (pt && typeof pt === 'object') {
    const obj = pt as Record<string, unknown>;
    const x = toFinite(obj.x, def[0]);
    const y = toFinite(obj.y, def[1]);
    const z = toFinite(obj.z, def[2]);
    return [x, y, z];
  }
  return def;
}

function normalizeLoftStations(rawStations: unknown): CadLoftStation[] {
  if (!Array.isArray(rawStations)) return [];
  const stations: CadLoftStation[] = [];
  for (const s of rawStations) {
    if (!s || typeof s !== 'object') continue;
    const obj = s as Record<string, unknown>;
    const zMm = toFinite(obj.zMm ?? obj.z, NaN);
    if (!Number.isFinite(zMm)) continue;
    const rawShape = String(obj.shape || 'circle').toLowerCase();
    const shape: CadLoftStation['shape'] =
      rawShape === 'ellipse'
        ? 'ellipse'
        : rawShape === 'rect' || rawShape === 'rectangle' || rawShape === 'square'
          ? 'rect'
          : rawShape === 'polygon'
            ? 'polygon'
            : 'circle';

    const st: CadLoftStation = { zMm, shape };
    if (shape === 'circle') {
      st.radiusMm = Math.max(1.0, toFinite(obj.radiusMm ?? obj.radius ?? obj.r, 15));
    } else if (shape === 'ellipse') {
      st.rxMm = Math.max(1.0, toFinite(obj.rxMm ?? obj.rx ?? obj.radiusMm, 18));
      st.ryMm = Math.max(1.0, toFinite(obj.ryMm ?? obj.ry ?? obj.radiusMm, 12));
    } else if (shape === 'rect') {
      st.widthMm = Math.max(2.0, toFinite(obj.widthMm ?? obj.width, 30));
      st.heightMm = Math.max(2.0, toFinite(obj.heightMm ?? obj.height, 20));
      if (obj.cornerRadiusMm !== undefined) {
        st.cornerRadiusMm = Math.max(
          0,
          Math.min(Math.min(st.widthMm, st.heightMm) * 0.42, toFinite(obj.cornerRadiusMm, 2)),
        );
      }
    } else if (shape === 'polygon') {
      const polySrc = obj.polygon ?? obj.points;
      const pts = Array.isArray(polySrc)
        ? polySrc.map(toPoint2).filter((p): p is [number, number] => p !== null)
        : [];
      if (pts.length < 3) {
        st.shape = 'circle';
        st.radiusMm = 15;
      } else {
        st.polygon = pts;
      }
    }
    if (obj.twistDeg !== undefined) {
      st.twistDeg = toFinite(obj.twistDeg, 0);
    }
    stations.push(st);
  }

  // Sort strictly ascending in zMm and separate duplicate Z stations by >= 0.6 mm
  stations.sort((a, b) => a.zMm - b.zMm);
  for (let i = 1; i < stations.length; i++) {
    if (stations[i].zMm <= stations[i - 1].zMm + 0.5) {
      stations[i].zMm = Number((stations[i - 1].zMm + 0.6).toFixed(2));
    }
  }
  return stations;
}

/**
 * Normalizes LLM-generated CadProgramIR (handling stringified JSON, key aliases,
 * revolve `profile` shorthand, unsorted loft stations, and degenerate dimensions)
 * into a clean CadProgramIR v2.0 ready for OpenCASCADE 8.0 compilation.
 */
export function normalizeCadProgramIR(raw: unknown): CadProgramIR {
  const parsedObj = safeParseAiJson<Record<string, unknown>>(raw);

  // Unwrap accidental wrappers like { cadProgram: {...} } or { cadProgramJson: "..." }
  let prog: Record<string, unknown> = parsedObj;
  if (!prog.base && prog.cadProgram) {
    prog = safeParseAiJson<Record<string, unknown>>(prog.cadProgram);
  } else if (!prog.base && prog.cadProgramJson) {
    prog = safeParseAiJson<Record<string, unknown>>(prog.cadProgramJson);
  }

  if (!prog || typeof prog !== 'object' || !prog.base || typeof prog.base !== 'object') {
    throw new Error('CadProgramIR is missing a valid base geometry object.');
  }

  const parseAxis = (val: unknown, def: 'X' | 'Y' | 'Z' = 'Z'): 'X' | 'Y' | 'Z' => {
    const raw = String(val || def).toUpperCase().trim();
    return raw === 'X' || raw === 'Y' || raw === 'Z' ? raw : def;
  };

  const parseMirror = (val: unknown): 'NONE' | 'X' | 'Y' | 'Z' | 'XY' | undefined => {
    if (!val) return undefined;
    const raw = String(val).toUpperCase().trim();
    if (raw === 'X' || raw === 'Y' || raw === 'Z' || raw === 'XY') return raw;
    if (raw === 'BOTH' || raw === 'X_AND_Y') return 'XY';
    return undefined;
  };

  const parseSketchSegments = (
    rawStart: unknown,
    rawSegments: unknown,
    clampRadiusNonNeg: boolean,
  ): { start: [number, number]; segments: CadRevolveSegment[] } | null => {
    const startPt = toPoint2(rawStart);
    if (!startPt || !Array.isArray(rawSegments) || rawSegments.length < 2) return null;
    const segments: CadRevolveSegment[] = [];
    for (const seg of rawSegments) {
      if (!seg || typeof seg !== 'object') continue;
      const sObj = seg as Record<string, unknown>;
      const to = toPoint2(sObj.to ?? sObj.end ?? sObj.point);
      if (!to) continue;
      const clampedTo: [number, number] = [clampRadiusNonNeg ? Math.max(0, to[0]) : to[0], to[1]];
      const segKind = String(sObj.kind || 'line').toLowerCase() === 'arc' ? 'arc' : 'line';
      const via = segKind === 'arc' ? toPoint2(sObj.via ?? sObj.mid) : null;
      if (segKind === 'arc' && via) {
        segments.push({
          kind: 'arc',
          to: clampedTo,
          via: [clampRadiusNonNeg ? Math.max(0, via[0]) : via[0], via[1]],
        });
      } else {
        segments.push({ kind: 'line', to: clampedTo });
      }
    }
    if (segments.length < 2) return null;
    return {
      start: [clampRadiusNonNeg ? Math.max(0, startPt[0]) : startPt[0], startPt[1]],
      segments,
    };
  };

  const rawBase = prog.base as Record<string, unknown>;
  const rawKind = String(rawBase.kind || rawBase.type || '').toLowerCase();

  let base: CadBaseGeometry;
  if (rawKind === 'revolve' || rawKind === 'revolved' || rawKind === 'lathe') {
    let startPt = toPoint2(rawBase.start);
    const segments: CadRevolveSegment[] = [];

    const parsedSegs = parseSketchSegments(rawBase.start, rawBase.segments, true);
    if (parsedSegs) {
      startPt = parsedSegs.start;
      segments.push(...parsedSegs.segments);
    } else if (Array.isArray(rawBase.profile ?? rawBase.points)) {
      const pts = ((rawBase.profile ?? rawBase.points) as unknown[])
        .map(toPoint2)
        .filter((p): p is [number, number] => p !== null)
        .map(([r, z]): [number, number] => [Math.max(0, r), z]);
      if (pts.length >= 3) {
        startPt = pts[0];
        for (let i = 1; i < pts.length; i++) {
          segments.push({ kind: 'line', to: pts[i] });
        }
      }
    }

    if (!startPt || segments.length < 2) {
      throw new Error('Revolve base requires a start point and at least 2 segments.');
    }
    const revAxis = rawBase.axis !== undefined ? parseAxis(rawBase.axis, 'Z') : undefined;
    base = {
      kind: 'revolve',
      ...(revAxis && revAxis !== 'Z' ? { axis: revAxis } : {}),
      start: [Math.max(0, startPt[0]), startPt[1]],
      segments,
    };
  } else if (rawKind === 'extrude' || rawKind === 'extrusion' || rawKind === 'polygon') {
    const arcProfile = parseSketchSegments(rawBase.start, rawBase.segments, false);
    const polySrc = rawBase.polygon ?? rawBase.points ?? rawBase.vertices ?? rawBase.profile;
    const rawPts = Array.isArray(polySrc)
      ? polySrc.map(toPoint2).filter((p): p is [number, number] => p !== null)
      : [];
    const polygon: [number, number][] = [];
    for (const pt of rawPts) {
      const prev = polygon[polygon.length - 1];
      if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.05) {
        polygon.push(pt);
      }
    }
    if (
      polygon.length > 3 &&
      Math.hypot(
        polygon[0][0] - polygon[polygon.length - 1][0],
        polygon[0][1] - polygon[polygon.length - 1][1],
      ) < 0.05
    ) {
      polygon.pop();
    }
    if (!arcProfile && polygon.length < 3) {
      throw new Error('Extrude base requires a polygon with at least 3 distinct vertices or arc segments.');
    }
    const fallbackPoly: [number, number][] =
      polygon.length >= 3
        ? polygon
        : arcProfile
          ? [arcProfile.start, ...arcProfile.segments.map((s) => s.to)]
          : [];
    const thicknessMm = Math.max(
      1.0,
      toFinite(rawBase.thicknessMm ?? rawBase.thickness ?? rawBase.depthMm ?? rawBase.heightMm, 12),
    );
    const planeRaw = String(rawBase.plane || 'XY').toUpperCase().trim();
    const plane: 'XY' | 'XZ' | 'YZ' =
      planeRaw === 'XZ' || planeRaw === 'ZX'
        ? 'XZ'
        : planeRaw === 'YZ' || planeRaw === 'ZY'
          ? 'YZ'
          : 'XY';
    const offsetRaw =
      rawBase.offsetMm ?? rawBase.offset ?? rawBase.zStartMm ?? rawBase.zStart ?? rawBase.startMm;
    const offsetMm = toFinite(offsetRaw, -thicknessMm / 2);
    base = {
      kind: 'extrude',
      plane,
      polygon: fallbackPoly,
      ...(arcProfile ? { start: arcProfile.start, segments: arcProfile.segments } : {}),
      thicknessMm,
      offsetMm,
      zStartMm: offsetMm,
    };
  } else if (rawKind === 'loft' || rawKind === 'lofted') {
    const stations = normalizeLoftStations(rawBase.stations ?? rawBase.sections);
    if (stations.length < 2) {
      throw new Error('Loft base requires at least 2 valid stations.');
    }
    base = {
      kind: 'loft',
      ruled: Boolean(rawBase.ruled),
      stations,
    };
  } else {
    throw new Error(`Unsupported CadProgramIR base.kind "${rawKind}".`);
  }

  const rawOps = Array.isArray(prog.operations) ? prog.operations : [];
  const operations: CadOperation[] = [];
  for (const rawOp of rawOps) {
    if (!rawOp || typeof rawOp !== 'object') continue;
    const o = rawOp as Record<string, unknown>;
    const opType = String(o.op || o.type || '').toLowerCase();
    const label = String(o.label || opType || 'Feature');
    const mirror = parseMirror(o.mirror ?? o.mirrorAxis ?? o.symmetry);

    if (opType === 'cylinder_cut' || opType === 'cylinder_add') {
      const radiusMm = Math.max(
        0.4,
        toFinite(
          o.radiusMm ?? o.radius ?? (o.diameterMm ? Number(o.diameterMm) / 2 : undefined),
          5,
        ),
      );
      const lengthMm = Math.max(1.0, toFinite(o.lengthMm ?? o.length ?? o.depthMm, 20));
      const originMm = toPoint3(o.originMm ?? o.origin ?? o.centerMm, [0, 0, -lengthMm / 2]);
      const axis = parseAxis(o.axis, 'Z');
      operations.push({
        op: opType,
        label,
        radiusMm,
        lengthMm,
        originMm,
        axis,
        ...(mirror ? { mirror } : {}),
      });
    } else if (opType === 'bolt_circle_cut') {
      const count = Math.max(2, Math.min(32, Math.round(toFinite(o.count, 4))));
      const bcdDiameterMm = Math.max(6, toFinite(o.bcdDiameterMm ?? o.bcdMm ?? o.pitchDiameterMm, 40));
      const holeDiameterMm = Math.max(1.0, toFinite(o.holeDiameterMm ?? o.diameterMm, 5.5));
      const depthMm = Math.max(2.0, toFinite(o.depthMm ?? o.lengthMm, 20));
      const zStartMm = toFinite(o.zStartMm ?? o.axisStartMm ?? o.zStart, -depthMm / 2);
      const startAngleDeg = toFinite(o.startAngleDeg ?? o.startAngle, 0);
      const axis = o.axis !== undefined ? parseAxis(o.axis, 'Z') : undefined;
      const centerMm = o.centerMm !== undefined ? toPoint3(o.centerMm, [0, 0, 0]) : undefined;
      operations.push({
        op: 'bolt_circle_cut',
        label,
        count,
        bcdDiameterMm,
        holeDiameterMm,
        zStartMm,
        depthMm,
        startAngleDeg,
        ...(axis && axis !== 'Z' ? { axis } : {}),
        ...(centerMm ? { centerMm } : {}),
      });
    } else if (opType === 'polar_boss_array' || opType === 'polar_lug_array') {
      const count = Math.max(2, Math.min(24, Math.round(toFinite(o.count, 4))));
      const bcdDiameterMm = Math.max(10, toFinite(o.bcdDiameterMm ?? o.bcdMm ?? o.pitchDiameterMm, 120));
      const bossDiameterMm = Math.max(3, toFinite(o.bossDiameterMm ?? o.outerDiameterMm ?? o.lugDiameterMm, 20));
      const lengthMm = Math.max(2, toFinite(o.lengthMm ?? o.thicknessMm ?? o.depthMm, 20));
      const axisStartMm = toFinite(o.axisStartMm ?? o.zStartMm ?? o.offsetMm, -lengthMm / 2);
      const startAngleDeg = toFinite(o.startAngleDeg ?? o.startAngle, 45);
      const axis = parseAxis(o.axis, 'Z');
      const rawHoleD = toFinite(o.holeDiameterMm ?? o.boreDiameterMm, 0);
      const holeDiameterMm = rawHoleD >= 0.8 ? Math.min(bossDiameterMm - 1.2, rawHoleD) : undefined;
      const rawWebW = toFinite(o.webWidthMm ?? o.ribWidthMm, 0);
      const webWidthMm = rawWebW >= 1.0 ? rawWebW : undefined;
      const centerMm = o.centerMm !== undefined ? toPoint3(o.centerMm, [0, 0, 0]) : undefined;
      operations.push({
        op: 'polar_boss_array',
        label,
        count,
        bcdDiameterMm,
        bossDiameterMm,
        axis,
        axisStartMm,
        lengthMm,
        startAngleDeg,
        ...(holeDiameterMm ? { holeDiameterMm } : {}),
        ...(webWidthMm ? { webWidthMm } : {}),
        ...(centerMm ? { centerMm } : {}),
      });
    } else if (opType === 'box_cut' || opType === 'box_add') {
      const widthMm = Math.max(1.0, toFinite(o.widthMm ?? o.width, 10));
      const depthMm = Math.max(1.0, toFinite(o.depthMm ?? o.depth, 10));
      const heightMm = Math.max(1.0, toFinite(o.heightMm ?? o.height, 10));
      const centerMm = toPoint3(o.centerMm ?? o.center ?? o.originMm, [0, 0, 0]);
      const rotationZDeg = toFinite(o.rotationZDeg ?? o.rotationDeg, 0);
      operations.push({
        op: opType,
        label,
        widthMm,
        depthMm,
        heightMm,
        centerMm,
        rotationZDeg,
        ...(mirror ? { mirror } : {}),
      });
    } else if (opType === 'extrude_add' || opType === 'extrude_cut') {
      const arcProfile = parseSketchSegments(o.start, o.segments, false);
      const polySrc = o.polygon ?? o.points ?? o.vertices ?? o.profile;
      const rawPts = Array.isArray(polySrc)
        ? polySrc.map(toPoint2).filter((p): p is [number, number] => p !== null)
        : [];
      const polygon: [number, number][] = [];
      for (const pt of rawPts) {
        const prev = polygon[polygon.length - 1];
        if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.05) {
          polygon.push(pt);
        }
      }
      if (
        polygon.length > 3 &&
        Math.hypot(
          polygon[0][0] - polygon[polygon.length - 1][0],
          polygon[0][1] - polygon[polygon.length - 1][1],
        ) < 0.05
      ) {
        polygon.pop();
      }
      if (arcProfile || polygon.length >= 3) {
        const planeRaw = String(o.plane || 'XY').toUpperCase().trim();
        const plane: 'XY' | 'XZ' | 'YZ' =
          planeRaw === 'XZ' || planeRaw === 'ZX'
            ? 'XZ'
            : planeRaw === 'YZ' || planeRaw === 'ZY'
              ? 'YZ'
              : 'XY';
        const thicknessMm = Math.max(
          0.5,
          toFinite(o.thicknessMm ?? o.thickness ?? o.depthMm ?? o.lengthMm, 10),
        );
        const offsetMm = toFinite(o.offsetMm ?? o.offset ?? o.zStartMm ?? o.startMm, -thicknessMm / 2);
        const fallbackPoly: [number, number][] =
          polygon.length >= 3
            ? polygon
            : arcProfile
              ? [arcProfile.start, ...arcProfile.segments.map((s) => s.to)]
              : [];
        operations.push({
          op: opType,
          label,
          plane,
          polygon: fallbackPoly,
          ...(arcProfile ? { start: arcProfile.start, segments: arcProfile.segments } : {}),
          offsetMm,
          thicknessMm,
          ...(mirror ? { mirror } : {}),
        });
      }
    } else if (opType === 'revolve_add' || opType === 'revolve_cut') {
      const parsedSegs = parseSketchSegments(o.start, o.segments, true);
      if (parsedSegs) {
        const axis = parseAxis(o.axis, 'Z');
        const originMm = o.originMm !== undefined ? toPoint3(o.originMm, [0, 0, 0]) : undefined;
        operations.push({
          op: opType,
          label,
          axis,
          ...(originMm ? { originMm } : {}),
          start: parsedSegs.start,
          segments: parsedSegs.segments,
          ...(mirror ? { mirror } : {}),
        });
      }
    } else if (
      opType === 'rect_hole_pattern' ||
      opType === 'hole_grid' ||
      opType === 'linear_hole_pattern'
    ) {
      const axis = parseAxis(o.axis, 'Z');
      const centerUVMm =
        toPoint2(o.centerUVMm ?? o.centerUV ?? o.center ?? o.originUVMm) ?? [0, 0];
      const countU = Math.max(1, Math.min(12, Math.round(toFinite(o.countU ?? o.cols ?? o.nx, 2))));
      const countV = Math.max(1, Math.min(12, Math.round(toFinite(o.countV ?? o.rows ?? o.ny, 2))));
      const pitchUMm = Math.max(0, toFinite(o.pitchUMm ?? o.pitchU ?? o.spacingUMm ?? o.pitchX, 20));
      const pitchVMm = Math.max(0, toFinite(o.pitchVMm ?? o.pitchV ?? o.spacingVMm ?? o.pitchY, 10));
      const holeDiameterMm = Math.max(
        0.8,
        toFinite(
          o.holeDiameterMm ?? o.diameterMm ?? (o.radiusMm ? Number(o.radiusMm) * 2 : undefined),
          6,
        ),
      );
      const depthMm = Math.max(1.0, toFinite(o.depthMm ?? o.lengthMm ?? o.depth, 20));
      const axisStartMm = toFinite(o.axisStartMm ?? o.axisStart ?? o.zStartMm ?? o.startMm, -2);
      operations.push({
        op: 'rect_hole_pattern',
        label,
        axis,
        centerUVMm,
        countU,
        countV,
        pitchUMm,
        pitchVMm,
        holeDiameterMm,
        axisStartMm,
        depthMm,
        ...(mirror ? { mirror } : {}),
      });
    } else if (opType === 'loft_add' || opType === 'loft_cut') {
      const stations = normalizeLoftStations(o.stations ?? o.sections);
      if (stations.length >= 2) {
        operations.push({ op: opType, label, ruled: Boolean(o.ruled), stations });
      }
    } else if (opType === 'polar_blade_array') {
      const count = Math.max(3, Math.min(36, Math.round(toFinite(o.count, 8))));
      const innerRadiusMm = Math.max(2, toFinite(o.innerRadiusMm ?? o.innerRadius, 12));
      const outerRadiusMm = Math.max(
        innerRadiusMm + 2,
        toFinite(o.outerRadiusMm ?? o.outerRadius, innerRadiusMm + 12),
      );
      const zStartMm = toFinite(o.zStartMm ?? o.zStart, -12);
      const zEndMm = Math.max(zStartMm + 2, toFinite(o.zEndMm ?? o.zEnd, zStartMm + 24));
      const thicknessMm = Math.max(0.8, toFinite(o.thicknessMm ?? o.thickness, 2.0));
      const twistDeg = toFinite(o.twistDeg ?? o.twist, 0);
      const startAngleDeg = toFinite(o.startAngleDeg, 0);
      const mode = String(o.mode || 'add').toLowerCase() === 'cut' ? 'cut' : 'add';
      operations.push({
        op: 'polar_blade_array',
        label,
        mode,
        count,
        innerRadiusMm,
        outerRadiusMm,
        zStartMm,
        zEndMm,
        thicknessMm,
        twistDeg,
        startAngleDeg,
      });
    } else if (opType === 'shell') {
      const thicknessMm = Math.max(0.8, Math.min(12, toFinite(o.thicknessMm ?? o.thickness, 2.5)));
      const of = String(o.openFace || 'BOTH').toUpperCase();
      const openFace = of === 'TOP' || of === 'BOTTOM' ? of : 'BOTH';
      operations.push({ op: 'shell', label, thicknessMm, openFace });
    } else if (opType === 'fillet') {
      const radiusMm = Math.max(0.25, Math.min(8.0, toFinite(o.radiusMm ?? o.radius, 0.8)));
      const efRaw = String(o.edgeFilter ?? 'ALL').toUpperCase();
      const edgeFilter =
        efRaw === 'BOTTOM_PERIMETER' ||
        efRaw === 'TOP_PERIMETER' ||
        efRaw === 'VERTICAL' ||
        efRaw === 'HORIZONTAL' ||
        efRaw === 'OUTER'
          ? efRaw
          : undefined;
      operations.push({ op: 'fillet', label, radiusMm, ...(edgeFilter ? { edgeFilter } : {}) });
    } else if (opType === 'chamfer') {
      const distanceMm = Math.max(0.25, Math.min(8.0, toFinite(o.distanceMm ?? o.distance, 0.6)));
      const efRaw = String(o.edgeFilter ?? 'ALL').toUpperCase();
      const edgeFilter =
        efRaw === 'BOTTOM_PERIMETER' ||
        efRaw === 'TOP_PERIMETER' ||
        efRaw === 'VERTICAL' ||
        efRaw === 'HORIZONTAL' ||
        efRaw === 'OUTER'
          ? efRaw
          : undefined;
      operations.push({ op: 'chamfer', label, distanceMm, ...(edgeFilter ? { edgeFilter } : {}) });
    }
  }

  const namedSelections = Array.isArray(prog.namedSelections)
    ? (prog.namedSelections as Array<Record<string, unknown>>)
        .filter((ns) => ns && typeof ns.name === 'string')
        .map((ns) => {
          const roleRaw = String(ns.role || 'WALL').toUpperCase();
          const role =
            roleRaw === 'INLET' ||
            roleRaw === 'OUTLET' ||
            roleRaw === 'SUPPORT' ||
            roleRaw === 'LOAD' ||
            roleRaw === 'DATUM'
              ? roleRaw
              : 'WALL';
          return { name: String(ns.name), role: role as 'INLET' | 'OUTLET' | 'WALL' | 'SUPPORT' | 'LOAD' | 'DATUM' };
        })
    : [
        { name: 'datum_a_primary_face', role: 'DATUM' as const },
        { name: 'outer_wall_surface', role: 'WALL' as const },
      ];

  const usesV30Features =
    prog.version === '3.0' ||
    (base.kind === 'revolve' && base.axis !== undefined && base.axis !== 'Z') ||
    (base.kind === 'extrude' && Array.isArray(base.segments) && base.segments.length >= 2) ||
    operations.some(
      (op) =>
        op.op === 'polar_boss_array' ||
        op.op === 'revolve_add' ||
        op.op === 'revolve_cut' ||
        ('mirror' in op && op.mirror !== undefined && op.mirror !== 'NONE') ||
        (op.op === 'bolt_circle_cut' && ((op.axis !== undefined && op.axis !== 'Z') || op.centerMm !== undefined)) ||
        ((op.op === 'extrude_add' || op.op === 'extrude_cut') &&
          Array.isArray(op.segments) &&
          op.segments.length >= 2),
    );

  const usesV25Features =
    prog.version === '2.5' ||
    (base.kind === 'extrude' && base.plane !== undefined && base.plane !== 'XY') ||
    operations.some(
      (op) => op.op === 'extrude_add' || op.op === 'extrude_cut' || op.op === 'rect_hole_pattern',
    );

  return {
    version: usesV30Features ? '3.0' : usesV25Features ? '2.5' : '2.0',
    summary: String(prog.summary || 'Synthesized OpenCASCADE 8.0 B-Rep'),
    base,
    operations,
    namedSelections,
  };
}

export interface ExtractedBlueprintDimensions {
  partName?: string;
  partNumber?: string;
  material?: string;
  flangeOdMm?: number;
  shroudOdMm?: number;
  shroudIdMm?: number;
  hubOdMm?: number;
  hubBoreMm?: number;
  axialLengthMm?: number;
  depthYMm?: number;
  vaneCount?: number;
  vaneExitAngleDeg?: number;
  vaneThicknessMm?: number;
  boltCount?: number;
  titleBlockNotes?: string[];
}

/**
 * Deterministic Dimension-Faithful Fallback Compiler:
 * Whenever Vision AI extracts real drawing dimensions/metadata from an uploaded sheet
 * (or PDF) but fails to emit a compilable freeform CadProgramIR, this synthesizes a
 * guaranteed-watertight OpenCASCADE 8.0 CadProgramIR v2.5 directly from the extracted
 * dimensions & part description (never reusing or mixing an unrelated vault benchmark).
 */
export function synthesizeCadProgramFromExtractedBlueprint(
  extracted: ExtractedBlueprintDimensions,
  fileName?: string,
): CadProgramIR {
  const nameHint = `${extracted.partName || ''} ${fileName || ''} ${(extracted.titleBlockNotes || []).join(' ')}`.toLowerCase();

  // Dedicated multi-plane L-Bracket / Angle Bracket fallback (2 perpendicular legs + orthogonal holes)
  if (/l[- ]?bracket|angle\s*bracket|corner\s*bracket/i.test(nameHint)) {
    const W = Math.max(20, toFinite(extracted.flangeOdMm ?? extracted.shroudOdMm, 50));
    const H = Math.max(20, toFinite(extracted.axialLengthMm, 50));
    const D = Math.max(12, toFinite(extracted.depthYMm, Math.max(20, W * 0.4)));
    const tBase = Math.max(4, Math.min(D * 0.4, H * 0.25, 10));
    const tWall = Math.max(4, Math.min(D * 0.35, 8));
    const holeD = Number(Math.max(4, Math.min(10, W * 0.2, (D - tWall) * 0.7)).toFixed(1));
    const pitchX = Number((W * 0.5).toFixed(1));
    const baseYCenter = Number(((D - tWall) / 2).toFixed(2));
    const wallZCenter = Number((tBase + (H - tBase) / 2).toFixed(2));
    const wallPitchZ = Number(Math.max(12, (H - tBase) * 0.45).toFixed(1));

    return {
      version: '2.5',
      summary: `Precision L-Bracket (${W}×${D}×${H} mm, base ${tBase} mm, wall ${tWall} mm) with orthogonal through-hole patterns`,
      base: {
        kind: 'extrude',
        plane: 'YZ',
        polygon: [
          [0, 0],
          [D, 0],
          [D, H],
          [D - tWall, H],
          [D - tWall, tBase],
          [0, tBase],
        ],
        offsetMm: -W / 2,
        thicknessMm: W,
      },
      operations: [
        {
          op: 'rect_hole_pattern',
          label: 'Base Flange Through-Holes',
          axis: 'Z',
          centerUVMm: [0, baseYCenter],
          countU: 2,
          countV: 1,
          pitchUMm: pitchX,
          pitchVMm: 0,
          holeDiameterMm: holeD,
          axisStartMm: -2,
          depthMm: tBase + 4,
        },
        {
          op: 'rect_hole_pattern',
          label: 'Vertical Wall Through-Holes',
          axis: 'Y',
          centerUVMm: [0, wallZCenter],
          countU: 2,
          countV: 2,
          pitchUMm: pitchX,
          pitchVMm: wallPitchZ,
          holeDiameterMm: holeD,
          axisStartMm: D - tWall - 2,
          depthMm: tWall + 4,
        },
      ],
      namedSelections: [
        { name: 'datum_a_base_face', role: 'DATUM' },
        { name: 'datum_b_vertical_wall', role: 'WALL' },
        { name: 'mounting_holes', role: 'LOAD' },
      ],
    };
  }

  const outerOd = Math.max(
    18,
    toFinite(extracted.flangeOdMm ?? extracted.shroudOdMm, 72),
  );
  const bodyOd = Math.max(
    12,
    Math.min(outerOd, toFinite(extracted.shroudOdMm, outerOd * 0.76)),
  );
  const bore = Math.max(
    0,
    Math.min(bodyOd - 6, toFinite(extracted.hubBoreMm ?? extracted.shroudIdMm, bodyOd * 0.36)),
  );
  const length = Math.max(8, toFinite(extracted.axialLengthMm, 44));
  const bolts = Math.max(0, Math.min(16, Math.round(toFinite(extracted.boltCount, 4))));
  const vanes = Math.max(0, Math.min(24, Math.round(toFinite(extracted.vaneCount, 0))));

  // 1. If clearly a bracket, plate, block, gear, nozzle, or impeller, route via NLP compiler with exact extracted numbers
  if (
    /gear|spur|pinion|sprocket|nozzle|bell|venturi|impeller|rotor|turbine|bracket|plate|block|manifold|valve/.test(
      nameHint,
    )
  ) {
    const syntheticPrompt = [
      extracted.partName || fileName || 'mechanical component',
      `outer diameter ${outerOd.toFixed(1)} mm`,
      `width ${outerOd.toFixed(1)} mm`,
      `length ${length.toFixed(1)} mm`,
      `thickness ${Math.min(length, 24).toFixed(1)} mm`,
      bore > 2 ? `bore ${bore.toFixed(1)} mm` : '',
      bolts >= 3 ? `${bolts} bolts` : '',
      vanes >= 4 ? `${vanes} blades` : '',
      extracted.material ? `in ${extracted.material}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    const synth = synthesizeCadProgramFromPrompt(syntheticPrompt, fileName);
    if (synth.spec.cadProgram) {
      return synth.spec.cadProgram;
    }
  }

  // 2. General dimension-faithful revolved stepped cylindrical/flanged mechanical solid
  const rFlange = outerOd / 2;
  const rBody = bodyOd / 2;
  const rBore = bore > 2 ? bore / 2 : 0;
  const halfL = length / 2;
  const flangeT = Math.max(4, Math.min(length * 0.28, 12));
  const hasFlange = rFlange > rBody + 2.5;

  const segments: CadRevolveSegment[] = hasFlange
    ? [
        { kind: 'line', to: [rFlange, -halfL] },
        { kind: 'line', to: [rFlange, -halfL + flangeT] },
        { kind: 'line', to: [rBody, -halfL + flangeT] },
        { kind: 'line', to: [rBody, halfL] },
        { kind: 'line', to: [rBore, halfL] },
        { kind: 'line', to: [rBore, -halfL] },
      ]
    : [
        { kind: 'line', to: [rBody, -halfL] },
        { kind: 'line', to: [rBody, halfL] },
        { kind: 'line', to: [rBore, halfL] },
        { kind: 'line', to: [rBore, -halfL] },
      ];

  const operations: CadOperation[] = [];
  if (hasFlange && bolts >= 3 && rFlange - rBody >= 5) {
    const bcd = Number((rBody + rFlange).toFixed(1));
    const holeD = Number(Math.max(3.2, Math.min(8.5, (rFlange - rBody) * 0.45)).toFixed(1));
    operations.push({
      op: 'bolt_circle_cut',
      label: `${bolts}x Flange Mounting Holes`,
      count: bolts,
      bcdDiameterMm: bcd,
      holeDiameterMm: holeD,
      zStartMm: -halfL - 2,
      depthMm: flangeT + 4,
      startAngleDeg: 0,
    });
  }

  if (vanes >= 4 && rBody - rBore >= 8) {
    operations.push({
      op: 'polar_blade_array',
      label: `${vanes}x Radial Vanes / Ribs`,
      mode: 'add',
      count: vanes,
      innerRadiusMm: Number((rBore + 2).toFixed(2)),
      outerRadiusMm: Number((rBody - 1.5).toFixed(2)),
      zStartMm: Number((-halfL + flangeT + 2).toFixed(2)),
      zEndMm: Number((halfL - 2).toFixed(2)),
      thicknessMm: Math.max(1.4, toFinite(extracted.vaneThicknessMm, 2.2)),
      twistDeg: toFinite(extracted.vaneExitAngleDeg, 22),
      startAngleDeg: 0,
    });
  }

  return {
    version: '2.0',
    summary: `Dimension-faithful B-Rep synthesized from extracted drawing specs (${extracted.partName || fileName || 'Uploaded Sheet'}: OD Ø${outerOd.toFixed(1)} mm, L=${length.toFixed(1)} mm)`,
    base: {
      kind: 'revolve',
      start: [rBore, -halfL],
      segments,
    },
    operations,
    namedSelections: [
      { name: 'datum_a_mount_face', role: 'DATUM' },
      { name: 'primary_outer_wall', role: 'WALL' },
      ...(rBore > 0 ? [{ name: 'central_bore_passage', role: 'INLET' as const }] : []),
    ],
  };
}
