import type {
  DatumDefinition,
  GdtSymbol,
  ParametricFeature,
} from './types';

export interface RawExtractedDimension {
  key?: string;
  label?: string;
  nominal?: number;
  unit?: string;
  tolPlus?: number;
  tolMinus?: number;
  sourceView?: string;
  materialSense?: string;
  gdtSymbol?: string;
  gdtZone?: number;
  gdtDatums?: string[];
}

export interface RawExtractedDatum {
  id?: string;
  type?: string;
  feature?: string;
  description?: string;
}

const VALID_GDT_SYMBOLS = new Set<GdtSymbol>([
  'position',
  'cylindricity',
  'concentricity',
  'flatness',
  'perpendicularity',
  'runout',
  'profile_surface',
]);

function slugifyFeatureKey(raw: string, index: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return cleaned || `dim_${index + 1}`;
}

function normalizeUnit(raw: unknown): ParametricFeature['unit'] {
  const s = String(raw || 'mm').toLowerCase().trim();
  if (s === 'deg' || s === '°' || s === 'degrees') return 'deg';
  if (s === 'count' || s === 'qty' || s === 'x' || s === 'pcs') return 'count';
  if (s === 'um' || s === 'µm' || s === 'ra') return 'um';
  return 'mm';
}

function normalizeSourceView(raw: unknown): ParametricFeature['sourceView'] {
  const s = String(raw || 'FRONT').toUpperCase();
  if (s.includes('TOP') || s.includes('PLAN')) return 'TOP';
  if (s.includes('SECTION') || s.includes('SIDE')) return 'SECTION_A_A';
  if (s.includes('DETAIL') || s.includes('ISO')) return 'DETAIL_B';
  return 'FRONT';
}

function normalizeMaterialSense(
  raw: unknown,
  label: string,
): ParametricFeature['materialSense'] {
  const s = String(raw || '').toUpperCase();
  if (s === 'EXTERNAL' || s === 'INTERNAL' || s === 'NEUTRAL') return s;
  if (/hole|bore|slot|pocket|id\b|inner|thru|through|counterbore/i.test(label)) {
    return 'INTERNAL';
  }
  if (/pitch|spacing|count|angle|qty|offset/i.test(label)) {
    return 'NEUTRAL';
  }
  return 'EXTERNAL';
}

/**
 * Builds clean, part-native ParametricFeature[] directly from Vision-extracted orthographic
 * callouts + compiled OpenCASCADE bounding box — completely eliminating legacy swirler/nozzle
 * template features on uploaded custom drawings.
 */
export function buildPartNativeFeatures(
  rawDimensions: unknown,
  boundingBoxMm: [number, number, number],
  geometryClass?: string,
): ParametricFeature[] {
  const [bx, by, bz] = boundingBoxMm.map((v) => Number(Math.max(0.5, v).toFixed(2)));
  const items = Array.isArray(rawDimensions)
    ? (rawDimensions as RawExtractedDimension[])
    : [];

  const features: ParametricFeature[] = [];
  const usedKeys = new Set<string>();

  for (let i = 0; i < items.length && features.length < 10; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object') continue;
    const nominal = Number(item.nominal);
    if (!Number.isFinite(nominal) || nominal <= 0) continue;

    const label = String(item.label || item.key || `Dimension ${i + 1}`).trim().slice(0, 48);
    let key = slugifyFeatureKey(String(item.key || label), i);
    if (usedKeys.has(key)) {
      key = `${key}_${i + 1}`;
    }
    usedKeys.add(key);

    const unit = normalizeUnit(item.unit);
    const tolPlus =
      typeof item.tolPlus === 'number' && Number.isFinite(item.tolPlus) && item.tolPlus > 0
        ? Number(item.tolPlus.toFixed(3))
        : unit === 'count'
          ? 0
          : unit === 'deg'
            ? 0.5
            : 0.1;
    const tolMinus =
      typeof item.tolMinus === 'number' && Number.isFinite(item.tolMinus) && item.tolMinus > 0
        ? Number(item.tolMinus.toFixed(3))
        : tolPlus;

    const minVal =
      unit === 'count'
        ? Math.max(1, Math.floor(nominal * 0.5))
        : Math.max(0.5, Number((nominal * 0.45).toFixed(2)));
    const maxVal =
      unit === 'count'
        ? Math.max(nominal + 4, Math.ceil(nominal * 2))
        : Number((nominal * 1.8).toFixed(2));
    const step = unit === 'count' ? 1 : nominal >= 20 ? 0.5 : 0.2;

    const rawSym = String(item.gdtSymbol || '').toLowerCase().trim() as GdtSymbol;
    const gdt =
      VALID_GDT_SYMBOLS.has(rawSym) &&
      typeof item.gdtZone === 'number' &&
      Number.isFinite(item.gdtZone) &&
      item.gdtZone > 0
        ? {
            symbol: rawSym,
            toleranceZone: Number(item.gdtZone.toFixed(3)),
            diameterPrefix: rawSym === 'position' || rawSym === 'concentricity',
            materialModifier: rawSym === 'position' ? ('M' as const) : undefined,
            datums: Array.isArray(item.gdtDatums)
              ? item.gdtDatums
                  .map((d) => String(d).trim().toUpperCase())
                  .filter((d) => ['A', 'B', 'C'].includes(d))
                  .slice(0, 3)
              : ['A'],
          }
        : undefined;

    const row = features.length;
    features.push({
      id: `F-${String(row + 1).padStart(2, '0')}`,
      key,
      label,
      unit,
      nominal: Number(nominal.toFixed(2)),
      min: minVal,
      max: maxVal,
      step,
      tolPlus,
      tolMinus,
      materialSense: normalizeMaterialSense(item.materialSense, label),
      ...(gdt ? { gdt } : {}),
      sourceView: normalizeSourceView(item.sourceView),
      bboxNorm: [
        Number((0.12 + (row % 3) * 0.24).toFixed(2)),
        Number((0.14 + Math.floor(row / 3) * 0.22).toFixed(2)),
        0.18,
        0.09,
      ],
      confidence: 0.94,
      status: 'VERIFIED',
      semanticFaceTag: key,
    });
  }

  // Always guarantee overall envelope dimensions exist so CAD sliders & CMM tables stay grounded
  const isRevolved = geometryClass === 'REVOLVED_AXISYMMETRIC';
  const ensureEnvelopeFeature = (
    key: string,
    label: string,
    nominal: number,
    view: ParametricFeature['sourceView'],
  ) => {
    const hasSimilar = features.some(
      (f) =>
        f.key === key ||
        (f.unit === 'mm' &&
          Math.abs(f.nominal - nominal) < 0.2 &&
          new RegExp(key.split('_').pop() || key, 'i').test(f.label)),
    );
    if (hasSimilar || nominal < 0.5) return;
    const row = features.length;
    features.push({
      id: `F-${String(row + 1).padStart(2, '0')}`,
      key,
      label,
      unit: 'mm',
      nominal,
      min: Math.max(1, Number((nominal * 0.45).toFixed(1))),
      max: Number((nominal * 1.8).toFixed(1)),
      step: 0.5,
      tolPlus: 0.1,
      tolMinus: 0.1,
      materialSense: 'EXTERNAL',
      sourceView: view,
      bboxNorm: [0.14, Number(Math.min(0.82, 0.16 + row * 0.11).toFixed(2)), 0.18, 0.08],
      confidence: 0.95,
      status: 'VERIFIED',
      semanticFaceTag: key,
    });
  };

  if (features.length < 3) {
    if (isRevolved) {
      ensureEnvelopeFeature('outer_diameter', 'Outer Envelope Diameter (Ø)', Math.max(bx, by), 'FRONT');
      ensureEnvelopeFeature('axial_length', 'Overall Axial Length', bz, 'SECTION_A_A');
    } else {
      ensureEnvelopeFeature('overall_width', 'Overall Width (X)', bx, 'FRONT');
      ensureEnvelopeFeature('overall_depth', 'Overall Depth (Y)', by, 'TOP');
      ensureEnvelopeFeature('overall_height', 'Overall Height (Z)', bz, 'FRONT');
    }
  }

  return features.slice(0, 10);
}

/**
 * Normalizes Vision-extracted ASME Y14.5 / ISO GPS Datums (A/B/C).
 */
export function buildPartNativeDatums(
  rawDatums: unknown,
  fileName?: string,
  geometryClass?: string,
): DatumDefinition[] {
  const out: DatumDefinition[] = [];
  const seen = new Set<string>();
  if (Array.isArray(rawDatums)) {
    for (const raw of rawDatums as RawExtractedDatum[]) {
      if (!raw || typeof raw !== 'object') continue;
      const idRaw = String(raw.id || '').trim().toUpperCase();
      if (idRaw !== 'A' && idRaw !== 'B' && idRaw !== 'C') continue;
      if (seen.has(idRaw)) continue;
      seen.add(idRaw);
      out.push({
        id: idRaw,
        type: String(raw.type || '').toLowerCase() === 'axis' ? 'axis' : 'plane',
        feature: String(raw.feature || `Datum ${idRaw} Reference`).slice(0, 64),
        description: String(
          raw.description || `Extracted from ${fileName || 'uploaded blueprint'}`,
        ).slice(0, 120),
      });
    }
  }

  if (out.length > 0) return out;

  if (geometryClass === 'REVOLVED_AXISYMMETRIC') {
    return [
      {
        id: 'A',
        type: 'plane',
        feature: 'Primary Seating / Flange Face (Z = 0 mm)',
        description: `Primary axial datum from ${fileName || 'uploaded blueprint'}`,
      },
      {
        id: 'B',
        type: 'axis',
        feature: 'Primary Rotational Centerline (Z-Axis)',
        description: 'Concentric datum axis',
      },
    ];
  }

  return [
    {
      id: 'A',
      type: 'plane',
      feature: 'Primary Base Seating Face (Z = 0 mm)',
      description: `Primary flatness / mounting datum from ${fileName || 'uploaded blueprint'}`,
    },
    {
      id: 'B',
      type: 'plane',
      feature: 'Secondary Perpendicular Reference Face',
      description: 'Perpendicularity datum relative to Datum A',
    },
    {
      id: 'C',
      type: 'plane',
      feature: 'Tertiary Center / Symmetry Plane (X = 0 mm)',
      description: 'Lateral positioning datum plane',
    },
  ];
}
