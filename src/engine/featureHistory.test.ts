import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isHistoryActive,
  makeHistoryCacheSuffix,
  normalizeFeatureHistoryConfig,
  setRollbackStep,
  shouldApplyFeatureStep,
  summarizeFeatureTimeline,
  toggleSuppressedStep,
} from './featureHistory';

test('normalizeFeatureHistoryConfig deduplicates, sorts, and guards invalid step indices', () => {
  const norm = normalizeFeatureHistoryConfig({
    rollbackStepIndex: 4.9,
    suppressedSteps: [7, 2, 7, -1, 0, NaN, 3.8],
  });
  assert.deepEqual(norm, {
    rollbackStepIndex: 4,
    suppressedSteps: [2, 3, 7],
  });
  assert.equal(isHistoryActive(norm), true);
  assert.equal(isHistoryActive({ rollbackStepIndex: null, suppressedSteps: [] }), false);
});

test('shouldApplyFeatureStep enforces rollback cutoff before suppression', () => {
  const cfg = { rollbackStepIndex: 4, suppressedSteps: [2, 6] };
  assert.equal(shouldApplyFeatureStep(1, cfg), 'APPLY');
  assert.equal(shouldApplyFeatureStep(2, cfg), 'SUPPRESSED');
  assert.equal(shouldApplyFeatureStep(4, cfg), 'APPLY');
  assert.equal(shouldApplyFeatureStep(5, cfg), 'ROLLED_BACK');
  assert.equal(shouldApplyFeatureStep(6, cfg), 'ROLLED_BACK');
});

test('toggleSuppressedStep, setRollbackStep, and makeHistoryCacheSuffix stay deterministic', () => {
  let cfg = normalizeFeatureHistoryConfig(null);
  assert.equal(makeHistoryCacheSuffix(cfg), 'hist:full');

  cfg = toggleSuppressedStep(cfg, 4);
  cfg = toggleSuppressedStep(cfg, 2);
  assert.deepEqual(cfg.suppressedSteps, [2, 4]);
  assert.equal(makeHistoryCacheSuffix(cfg), 'hist:rb=all|sup=2,4');

  cfg = setRollbackStep(cfg, 6, 16);
  assert.equal(cfg.rollbackStepIndex, 6);
  assert.equal(makeHistoryCacheSuffix(cfg), 'hist:rb=6|sup=2,4');

  // Rolling forward to >= totalSteps clears rollback back to full build
  cfg = setRollbackStep(cfg, 16, 16);
  assert.equal(cfg.rollbackStepIndex, null);

  cfg = toggleSuppressedStep(cfg, 2);
  assert.deepEqual(cfg.suppressedSteps, [4]);
});

test('summarizeFeatureTimeline tallies applied, suppressed, rolledBack, and skipped accurately', () => {
  const summary = summarizeFeatureTimeline([
    { stepIndex: 1, label: 'chamfer', op: 'CHAMFER', applied: true, status: 'APPLIED', volumeDeltaMm3: -200 },
    { stepIndex: 2, label: 'duct', op: 'CAVITY', applied: false, status: 'SUPPRESSED', volumeDeltaMm3: 0 },
    { stepIndex: 3, label: 'truss', op: 'TRUSS', applied: false, status: 'ROLLED_BACK', volumeDeltaMm3: 0 },
    { stepIndex: 4, label: 'fillet', op: 'FILLET', applied: false, status: 'SKIPPED', volumeDeltaMm3: 0 },
  ]);
  assert.deepEqual(summary, {
    total: 4,
    applied: 1,
    suppressed: 1,
    rolledBack: 1,
    skipped: 1,
  });
});
