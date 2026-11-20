import { computeAeroThermalReport } from './aerothermal';
import { updateFeatureNominal } from './constraintSolver';
import { buildParametricTriangleMesh } from './meshBuilder';
import { computeStructuralThermalFea } from './structuralDfm';
import type { ExtractedBlueprintSpec, MeshConfig } from './types';

export interface DoeVariantPoint {
  index: number;
  deltaPercent: number;
  parameterValue: number;
  massGrams: number;
  vonMisesMpa: number;
  factorOfSafety: number;
  pressureDropBar: number;
  swirlNumber: number;
  isBaseline: boolean;
  isParetoOptimal: boolean;
  structuralPass: boolean;
}

export interface ParametricDoeReport {
  featureKey: string;
  featureLabel: string;
  unit: string;
  baselineValue: number;
  variants: DoeVariantPoint[];
  recommendedIndex: number;
  paretoCount: number;
  summaryNote: string;
}

/**
 * Deterministic 1D Parametric Design-of-Experiments (DOE) & Pareto Trade-Study Engine.
 * Sweeps a single engineering parameter across [-15%, +15%] (clamped to feature min/max),
 * evaluates coupled structural-thermal FoS, 1D aero ΔP, and analytical alloy mass,
 * and computes the exact non-dominated Pareto frontier (minimize Mass, maximize FoS).
 */
export function runParametricDoeSweep(
  spec: ExtractedBlueprintSpec,
  featureKey: string,
  meshConfig: MeshConfig,
  steps = 7,
): ParametricDoeReport {
  const feat =
    spec.features.find((f) => f.key === featureKey) ?? spec.features[0];
  const n = Math.max(3, steps % 2 === 1 ? steps : steps + 1);
  const half = (n - 1) / 2;

  const rawPoints: Omit<DoeVariantPoint, 'isParetoOptimal'>[] = [];

  for (let i = 0; i < n; i++) {
    const frac = (i - half) / half; // -1 .. +1
    const deltaPercent = Math.round(frac * 15);
    const rawVal = feat.nominal * (1 + deltaPercent / 100);
    const clamped = Math.max(feat.min, Math.min(feat.max, rawVal));
    const stepped =
      feat.unit === 'count'
        ? Math.round(clamped)
        : Number((Math.round(clamped / Math.max(0.05, feat.step)) * Math.max(0.05, feat.step)).toFixed(2));

    const variantSpec =
      deltaPercent === 0 ? spec : updateFeatureNominal(spec, feat.key, stepped);
    const fea = computeStructuralThermalFea(variantSpec, 'NOMINAL');
    const aero = computeAeroThermalReport(variantSpec, meshConfig);
    const meshProps = buildParametricTriangleMesh(variantSpec, 'NOMINAL').properties;

    // For custom_program parts where meshBuilder uses nominal envelope scaling, ensure mass reflects parameter change cleanly
    const paramScale =
      spec.partFamily === 'custom_program' && feat.nominal > 0
        ? Math.pow(stepped / feat.nominal, feat.unit === 'count' ? 0.18 : 0.65)
        : 1.0;

    rawPoints.push({
      index: i,
      deltaPercent,
      parameterValue: stepped,
      massGrams: Number((meshProps.massGrams * paramScale).toFixed(1)),
      vonMisesMpa: Number(fea.vonMisesStressMpa.toFixed(1)),
      factorOfSafety: Number(fea.factorOfSafety.toFixed(2)),
      pressureDropBar: Number(aero.nominal.pressureDropBar.toFixed(3)),
      swirlNumber: Number(aero.nominal.swirlNumber.toFixed(2)),
      isBaseline: deltaPercent === 0,
      structuralPass: fea.structuralPass,
    });
  }

  // Non-dominated Pareto frontier: minimize massGrams, maximize factorOfSafety
  const variants: DoeVariantPoint[] = rawPoints.map((pt, idx) => {
    const dominated = rawPoints.some(
      (other, j) =>
        j !== idx &&
        other.massGrams <= pt.massGrams + 0.05 &&
        other.factorOfSafety >= pt.factorOfSafety - 0.005 &&
        (other.massGrams < pt.massGrams - 0.05 ||
          other.factorOfSafety > pt.factorOfSafety + 0.005),
    );
    return {
      ...pt,
      isParetoOptimal: !dominated,
    };
  });

  // Pick recommended balanced variant: lowest mass among structurally passing Pareto points (or highest FoS if none pass)
  const passingPareto = variants.filter((v) => v.isParetoOptimal && v.structuralPass);
  const pool =
    passingPareto.length > 0
      ? passingPareto
      : variants.filter((v) => v.isParetoOptimal);
  const minMass = Math.min(...variants.map((v) => v.massGrams));
  const maxMass = Math.max(...variants.map((v) => v.massGrams), minMass + 0.1);
  const minFos = Math.min(...variants.map((v) => v.factorOfSafety));
  const maxFos = Math.max(...variants.map((v) => v.factorOfSafety), minFos + 0.05);

  let recommendedIndex = half;
  let bestScore = -Infinity;
  for (const v of pool) {
    const massScore = 1 - (v.massGrams - minMass) / (maxMass - minMass);
    const fosScore = (v.factorOfSafety - minFos) / (maxFos - minFos);
    const score = massScore * 0.55 + fosScore * 0.45;
    if (score > bestScore) {
      bestScore = score;
      recommendedIndex = v.index;
    }
  }

  const rec = variants[recommendedIndex];
  const base = variants[half];
  const massDeltaPct =
    base.massGrams > 0
      ? Number((((rec.massGrams - base.massGrams) / base.massGrams) * 100).toFixed(1))
      : 0;

  return {
    featureKey: feat.key,
    featureLabel: feat.label,
    unit: feat.unit,
    baselineValue: feat.nominal,
    variants,
    recommendedIndex,
    paretoCount: variants.filter((v) => v.isParetoOptimal).length,
    summaryNote: `Optimal ${feat.label} = ${rec.parameterValue} ${feat.unit} (${massDeltaPct >= 0 ? '+' : ''}${massDeltaPct}% mass, FoS ${rec.factorOfSafety.toFixed(2)}x, ΔP ${rec.pressureDropBar} bar).`,
  };
}
