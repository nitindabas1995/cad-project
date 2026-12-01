export interface FeatureHistoryConfig {
  /** 1-indexed feature step after which remaining operations are rolled back (null/undefined = build all) */
  rollbackStepIndex?: number | null;
  /** 1-indexed feature step indices explicitly suppressed by the engineer */
  suppressedSteps?: number[];
}

export type FeatureStepStatus = 'APPLIED' | 'SUPPRESSED' | 'ROLLED_BACK' | 'SKIPPED';

export interface FeatureLedgerEntry {
  stepIndex?: number;
  label: string;
  op: 'CUT' | 'FUSE' | 'CAVITY' | 'TRUSS' | 'POCKET' | 'LOUVERS' | 'FILLET' | 'CHAMFER';
  applied: boolean;
  status?: FeatureStepStatus;
  volumeDeltaMm3: number;
  note?: string;
}

export interface NormalizedFeatureHistoryConfig {
  rollbackStepIndex: number | null;
  suppressedSteps: number[];
}

export function normalizeFeatureHistoryConfig(
  config?: FeatureHistoryConfig | null,
): NormalizedFeatureHistoryConfig {
  if (!config) {
    return { rollbackStepIndex: null, suppressedSteps: [] };
  }
  const rawRb = config.rollbackStepIndex;
  const rollbackStepIndex =
    typeof rawRb === 'number' && Number.isFinite(rawRb) && rawRb >= 0
      ? Math.floor(rawRb)
      : null;

  const suppressedSet = new Set<number>();
  if (Array.isArray(config.suppressedSteps)) {
    for (const s of config.suppressedSteps) {
      if (typeof s === 'number' && Number.isFinite(s) && s >= 1) {
        suppressedSet.add(Math.floor(s));
      }
    }
  }
  const suppressedSteps = Array.from(suppressedSet).sort((a, b) => a - b);
  return { rollbackStepIndex, suppressedSteps };
}

export function isHistoryActive(config?: FeatureHistoryConfig | null): boolean {
  const norm = normalizeFeatureHistoryConfig(config);
  return norm.rollbackStepIndex !== null || norm.suppressedSteps.length > 0;
}

export function shouldApplyFeatureStep(
  stepIndex: number,
  config?: FeatureHistoryConfig | null,
): 'APPLY' | 'SUPPRESSED' | 'ROLLED_BACK' {
  const norm = normalizeFeatureHistoryConfig(config);
  if (norm.rollbackStepIndex !== null && stepIndex > norm.rollbackStepIndex) {
    return 'ROLLED_BACK';
  }
  if (norm.suppressedSteps.includes(stepIndex)) {
    return 'SUPPRESSED';
  }
  return 'APPLY';
}

export function toggleSuppressedStep(
  config: FeatureHistoryConfig | null | undefined,
  stepIndex: number,
): NormalizedFeatureHistoryConfig {
  const norm = normalizeFeatureHistoryConfig(config);
  const idx = Math.floor(stepIndex);
  if (!Number.isFinite(idx) || idx < 1) return norm;
  const exists = norm.suppressedSteps.includes(idx);
  const suppressedSteps = exists
    ? norm.suppressedSteps.filter((s) => s !== idx)
    : [...norm.suppressedSteps, idx].sort((a, b) => a - b);
  return {
    rollbackStepIndex: norm.rollbackStepIndex,
    suppressedSteps,
  };
}

export function setRollbackStep(
  config: FeatureHistoryConfig | null | undefined,
  stepIndex: number | null,
  totalSteps?: number,
): NormalizedFeatureHistoryConfig {
  const norm = normalizeFeatureHistoryConfig(config);
  if (stepIndex === null || !Number.isFinite(stepIndex)) {
    return { ...norm, rollbackStepIndex: null };
  }
  const clamped = Math.max(0, Math.floor(stepIndex));
  if (typeof totalSteps === 'number' && totalSteps > 0 && clamped >= totalSteps) {
    return { ...norm, rollbackStepIndex: null };
  }
  return { ...norm, rollbackStepIndex: clamped };
}

export function makeHistoryCacheSuffix(config?: FeatureHistoryConfig | null): string {
  const norm = normalizeFeatureHistoryConfig(config);
  if (norm.rollbackStepIndex === null && norm.suppressedSteps.length === 0) {
    return 'hist:full';
  }
  return `hist:rb=${norm.rollbackStepIndex ?? 'all'}|sup=${norm.suppressedSteps.join(',')}`;
}

export function summarizeFeatureTimeline(entries?: FeatureLedgerEntry[] | null): {
  total: number;
  applied: number;
  suppressed: number;
  rolledBack: number;
  skipped: number;
} {
  const list = entries ?? [];
  let applied = 0;
  let suppressed = 0;
  let rolledBack = 0;
  let skipped = 0;
  for (const e of list) {
    const st: FeatureStepStatus = e.status ?? (e.applied ? 'APPLIED' : 'SKIPPED');
    if (st === 'APPLIED') applied++;
    else if (st === 'SUPPRESSED') suppressed++;
    else if (st === 'ROLLED_BACK') rolledBack++;
    else skipped++;
  }
  return {
    total: list.length,
    applied,
    suppressed,
    rolledBack,
    skipped,
  };
}
