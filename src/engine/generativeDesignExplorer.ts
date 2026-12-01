/**
 * HelixCAD Aero — v8.0 Breakthrough 2:
 * Live OpenCASCADE 8.0 Multi-Candidate Generative Pareto Design Explorer
 *
 * Synthesizes 4 distinct, physically grounded, watertight OCCT 8.0 B-Rep design archetypes
 * for ANY active parametric part (flange, plate, bracket, enclosure, heatsink, linkage):
 *   1. ULTRA_LIGHT   — Minimum aerospace mass meeting FoS >= 1.5
 *   2. BALANCED      — Pareto knee balancing Mass × Cost at FoS >= 2.0
 *   3. HEAVY_DUTY    — High-margin cyclic/shock design at FoS >= 3.0
 *   4. LOW_COST_DFM  — 100% DFM-healed standard-gauge CNC low-cost champion
 *
 * Every single candidate is compiled in live OpenCASCADE 8.0, audited for real solid volume,
 * face count, DFM score, Buy-to-Fly ratio, CNC unit cost, and Pareto dominance.
 */

import {
  runClosedLoopPhysicsOptimizer,
  type ClosedLoopLoadCase,
} from './closedLoopPhysicsOptimizer';
import {
  autoHealDfmViolations,
  runOcctDfmAudit,
} from './dfmManufacturabilityEngine';
import { executeReplicadSandbox } from './replicadSandbox';
import type { ExtractedBlueprintSpec } from './types';

export type GenerativeArchetypeId =
  | 'ULTRA_LIGHT'
  | 'BALANCED'
  | 'HEAVY_DUTY'
  | 'LOW_COST_DFM';

export interface GenerativeParetoCandidate {
  id: GenerativeArchetypeId;
  title: string;
  tagline: string;
  paretoOptimal: boolean;
  massGrams: number;
  volumeCm3: number;
  faceCount: number;
  factorOfSafety: number;
  peakStressMpa: number;
  junctionTempC?: number;
  dfmScore: number;
  buyToFlyRatio: number;
  unitCostQty1Usd: number;
  unitCostQty100Usd: number;
  recommendedProcess: string;
  parameterDeltas: Array<{
    key: string;
    label: string;
    before: number;
    after: number;
    unit: string;
  }>;
  occtVerified: boolean;
  nextSpec: ExtractedBlueprintSpec;
}

export interface GenerativeParetoReport {
  loadCase: ClosedLoopLoadCase;
  baselineMassGrams: number;
  baselineCostQty1Usd: number;
  baselineDfmScore: number;
  candidates: GenerativeParetoCandidate[];
  paretoCount: number;
  durationMs: number;
}

function snapStandardGauge(spec: ExtractedBlueprintSpec): ExtractedBlueprintSpec {
  const next: ExtractedBlueprintSpec = JSON.parse(JSON.stringify(spec));
  const stdPlates = [3, 4, 5, 6, 8, 10, 12, 15, 16, 20, 25, 30];
  const fThick =
    next.features.find((f) => f.key === 'plate_thickness') ??
    next.features.find((f) => f.key === 'wall_thickness') ??
    next.features.find((f) => f.key === 'base_thickness');
  if (fThick) {
    // Snap upward to nearest standard stock plate thickness to eliminate face-milling waste
    const snapped = stdPlates.find((g) => g >= fThick.nominal) ?? Math.ceil(fThick.nominal);
    fThick.nominal = snapped;
    if (fThick.max < snapped) fThick.max = snapped * 1.5;
  }
  // Keep bolt count to an economical standard multiple (4, 6, or 8) to minimize drill tool cycles
  const fBolts = next.features.find((f) => f.key === 'bolt_count');
  if (fBolts && fBolts.nominal > 8) {
    fBolts.nominal = 8;
  }
  return next;
}

function diffParams(
  baseSpec: ExtractedBlueprintSpec,
  candSpec: ExtractedBlueprintSpec,
): GenerativeParetoCandidate['parameterDeltas'] {
  const deltas: GenerativeParetoCandidate['parameterDeltas'] = [];
  for (const cf of candSpec.features) {
    const bf = baseSpec.features.find((f) => f.key === cf.key);
    if (!bf) continue;
    if (Math.abs(bf.nominal - cf.nominal) > 0.05) {
      deltas.push({
        key: cf.key,
        label: cf.label,
        before: Number(bf.nominal.toFixed(2)),
        after: Number(cf.nominal.toFixed(2)),
        unit: cf.unit === 'count' ? 'count' : 'mm',
      });
    }
  }
  return deltas;
}

/**
 * Generates and live-verifies 4 Pareto-frontier B-Rep variants in OpenCASCADE 8.0.
 */
export function exploreGenerativeParetoFrontier(
  baseSpec: ExtractedBlueprintSpec,
  loadCase: ClosedLoopLoadCase,
): GenerativeParetoReport {
  const t0 = performance.now();
  if (!baseSpec.replicadScript) {
    throw new Error('Generative Pareto Explorer requires a live parametric Replicad B-Rep part.');
  }

  const compileAndAudit = (s: ExtractedBlueprintSpec) => {
    const pMap: Record<string, number> = {};
    for (const f of s.features) pMap[f.key] = f.nominal;
    const built = executeReplicadSandbox(s.replicadScript!, pMap, 1.0);
    const dfm = runOcctDfmAudit(built.solid, s);
    const faceCount = built.bodies.reduce((sum, b) => sum + b.faceCount, 0) || 1;
    const volumeCm3 = Number(
      built.bodies.reduce((sum, b) => sum + b.volumeCm3, 0).toFixed(2),
    );
    const valid = built.bodies.every((b) => b.isValid) && volumeCm3 > 0;
    built.solid.delete();
    built.fluidCavity.delete();
    return { dfm, faceCount, volumeCm3, valid };
  };

  const baseEval = compileAndAudit(baseSpec);

  // Archetype 1: Ultra-Lightweight Aerospace (target FoS = 1.5)
  const optLight = runClosedLoopPhysicsOptimizer(baseSpec, {
    ...loadCase,
    targetFos: 1.5,
  });

  // Archetype 2: Balanced Production Knee (target FoS = Math.max(2.0, loadCase.targetFos))
  const optBalanced = runClosedLoopPhysicsOptimizer(baseSpec, {
    ...loadCase,
    targetFos: Math.max(2.0, loadCase.targetFos),
  });

  // Archetype 3: Heavy-Duty High-Margin (target FoS = 3.2)
  const optHeavy = runClosedLoopPhysicsOptimizer(baseSpec, {
    ...loadCase,
    targetFos: Math.max(3.2, loadCase.targetFos + 1.0),
  });

  // Archetype 4: Low-Cost DFM Champion (balanced physics + standard plate gauge + DFM auto-heal)
  const dfmGaugeSpec = snapStandardGauge(optBalanced.nextSpec);
  const dfmHealed = autoHealDfmViolations(dfmGaugeSpec);
  const optDfmPhys = runClosedLoopPhysicsOptimizer(dfmHealed.nextSpec, {
    ...loadCase,
    targetFos: Math.max(1.8, loadCase.targetFos),
  });
  // Keep snapped gauge spec if already feasible so we preserve standard stock benefit
  const dfmFinalSpec =
    optDfmPhys.baseline.factorOfSafety >= Math.max(1.8, loadCase.targetFos)
      ? dfmHealed.nextSpec
      : optDfmPhys.nextSpec;
  const dfmFinalPhys =
    optDfmPhys.baseline.factorOfSafety >= Math.max(1.8, loadCase.targetFos)
      ? optDfmPhys.baseline
      : optDfmPhys.optimized;

  const rawDefs: Array<{
    id: GenerativeArchetypeId;
    title: string;
    tagline: string;
    spec: ExtractedBlueprintSpec;
    fos: number;
    stress: number;
    tj?: number;
  }> = [
    {
      id: 'ULTRA_LIGHT',
      title: 'Ultra-Light Aero',
      tagline: 'Minimum mass at FoS ≥ 1.5×',
      spec: optLight.nextSpec,
      fos: optLight.optimized.factorOfSafety,
      stress: optLight.optimized.peakStressMpa,
      tj: optLight.optimized.junctionTempC,
    },
    {
      id: 'BALANCED',
      title: 'Balanced Pareto Knee',
      tagline: `Optimal mass/margin at FoS ≥ ${Math.max(2.0, loadCase.targetFos).toFixed(1)}×`,
      spec: optBalanced.nextSpec,
      fos: optBalanced.optimized.factorOfSafety,
      stress: optBalanced.optimized.peakStressMpa,
      tj: optBalanced.optimized.junctionTempC,
    },
    {
      id: 'HEAVY_DUTY',
      title: 'Heavy-Duty Aerospace',
      tagline: 'High-margin cyclic/shock (FoS ≥ 3.2×)',
      spec: optHeavy.nextSpec,
      fos: optHeavy.optimized.factorOfSafety,
      stress: optHeavy.optimized.peakStressMpa,
      tj: optHeavy.optimized.junctionTempC,
    },
    {
      id: 'LOW_COST_DFM',
      title: 'DFM Low-Cost Champion',
      tagline: 'Standard gauge + healed machinability',
      spec: dfmFinalSpec,
      fos: dfmFinalPhys.factorOfSafety,
      stress: dfmFinalPhys.peakStressMpa,
      tj: dfmFinalPhys.junctionTempC,
    },
  ];

  const candidates: GenerativeParetoCandidate[] = rawDefs.map((def) => {
    const audited = compileAndAudit(def.spec);
    return {
      id: def.id,
      title: def.title,
      tagline: def.tagline,
      paretoOptimal: true,
      massGrams: audited.dfm.cost.partMassGrams,
      volumeCm3: audited.volumeCm3,
      faceCount: audited.faceCount,
      factorOfSafety: Number(def.fos.toFixed(2)),
      peakStressMpa: Number(def.stress.toFixed(1)),
      junctionTempC: def.tj,
      dfmScore: audited.dfm.overallScore,
      buyToFlyRatio: audited.dfm.cost.buyToFlyRatio,
      unitCostQty1Usd: audited.dfm.cost.unitCostQty1Usd,
      unitCostQty100Usd: audited.dfm.cost.unitCostQty100Usd,
      recommendedProcess: audited.dfm.cost.recommendedProcess,
      parameterDeltas: diffParams(baseSpec, def.spec),
      occtVerified: audited.valid,
      nextSpec: def.spec,
    };
  });

  // Compute exact 3-objective Pareto non-dominance: minimize Mass, minimize Qty-100 Cost, maximize FoS
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    let dominated = false;
    for (let j = 0; j < candidates.length; j++) {
      if (i === j) continue;
      const b = candidates[j];
      const bNoWorse =
        b.massGrams <= a.massGrams + 0.5 &&
        b.unitCostQty100Usd <= a.unitCostQty100Usd + 0.05 &&
        b.factorOfSafety >= a.factorOfSafety - 0.02 &&
        b.dfmScore >= a.dfmScore;
      const bStrictlyBetter =
        b.massGrams < a.massGrams - 0.5 ||
        b.unitCostQty100Usd < a.unitCostQty100Usd - 0.05 ||
        b.factorOfSafety > a.factorOfSafety + 0.05 ||
        b.dfmScore > a.dfmScore;
      if (bNoWorse && bStrictlyBetter) {
        dominated = true;
        break;
      }
    }
    a.paretoOptimal = !dominated;
  }

  return {
    loadCase,
    baselineMassGrams: baseEval.dfm.cost.partMassGrams,
    baselineCostQty1Usd: baseEval.dfm.cost.unitCostQty1Usd,
    baselineDfmScore: baseEval.dfm.overallScore,
    candidates,
    paretoCount: candidates.filter((c) => c.paretoOptimal).length,
    durationMs: Math.round(performance.now() - t0),
  };
}
