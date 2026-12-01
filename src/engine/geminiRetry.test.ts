import test from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel } from '@google/genai';
import {
  createGeminiFallbackCaller,
  formatGeminiApiError,
  runWithAbortTimeout,
  type GeminiGenerateClientLike,
} from './geminiRetry';

test('runWithAbortTimeout aborts hung upstream calls and cleans up cleanly', async () => {
  let aborted = false;
  await assert.rejects(
    () =>
      runWithAbortTimeout(40, (signal) => {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('upstream aborted'));
          });
        });
      }),
    /timed out after/i,
  );
  assert.equal(aborted, true, 'Expected AbortSignal to be triggered on timeout');
});

test('fallback relaxes responseSchema after a timeout on attempt #1 and succeeds on attempt #2', async () => {
  const calls: Array<{ model: string; hasSchema: boolean; thinking?: unknown }> = [];
  const fakeAi: GeminiGenerateClientLike = {
    models: {
      async generateContent({ model, config }) {
        const hasSchema = Boolean(config && 'responseSchema' in config);
        calls.push({
          model,
          hasSchema,
          thinking: (config?.thinkingConfig as { thinkingLevel?: unknown } | undefined)?.thinkingLevel,
        });
        if (model === 'gemini-4-hydrogen') {
          throw new Error('503 UNAVAILABLE: high demand');
        }
        if (hasSchema) {
          throw new Error('Gemini request timed out after 45s.');
        }
        return { text: '{"partName":"Test Bracket","featureChecklist":["Base plate"]}' };
      },
    },
  };

  const caller = createGeminiFallbackCaller({
    fallbackBackoffMs: [0, 1],
    minFallbackTimeoutMs: 100,
    sleep: async () => {},
  });

  const res = await caller.call(
    fakeAi,
    'Extract spec',
    { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT' } },
    ThinkingLevel.LOW,
    50,
  );

  assert.equal(res.text, '{"partName":"Test Bracket","featureChecklist":["Base plate"]}');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].model, 'gemini-4-hydrogen');
  assert.equal(calls[1].model, 'gemini-3.1-flash-lite');
  assert.equal(calls[1].hasSchema, true);
  assert.equal(calls[1].thinking, ThinkingLevel.MINIMAL);
  assert.equal(calls[2].model, 'gemini-3.1-flash-lite');
  assert.equal(calls[2].hasSchema, false, 'Expected responseSchema to be relaxed after timeout');
});

test('429 cooldown skips primary model on immediate subsequent calls and auth errors never retry', async () => {
  let nowMs = 1000;
  const modelsCalled: string[] = [];

  const quotaAi: GeminiGenerateClientLike = {
    models: {
      async generateContent({ model }) {
        modelsCalled.push(model);
        if (model === 'gemini-4-hydrogen') {
          throw new Error('429 RESOURCE_EXHAUSTED');
        }
        return { text: 'OK' };
      },
    },
  };

  const caller = createGeminiFallbackCaller({
    now: () => nowMs,
    sleep: async () => {},
    quotaCooldownMs: 60_000,
  });

  await caller.call(quotaAi, 'call 1', {}, ThinkingLevel.LOW, 100);
  nowMs += 5000;
  await caller.call(quotaAi, 'call 2', {}, ThinkingLevel.LOW, 100);

  assert.deepEqual(modelsCalled, ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-3.1-flash-lite']);

  // Auth errors (403) must fail immediately without fallback retries
  let authCalls = 0;
  const authAi: GeminiGenerateClientLike = {
    models: {
      async generateContent() {
        authCalls++;
        throw new Error('403 PERMISSION_DENIED');
      },
    },
  };
  caller.resetCooldowns();
  await assert.rejects(() => caller.call(authAi, 'auth test', {}, ThinkingLevel.LOW, 100), /403/);
  assert.equal(authCalls, 1);
  assert.match(formatGeminiApiError(new Error('Gemini request timed out after 35s.'), 'fallback'), /timed out/i);
});
