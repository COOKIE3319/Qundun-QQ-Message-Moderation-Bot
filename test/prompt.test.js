import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDecision } from '../src/prompt.js';

test('normalizeDecision accepts strict allow result', () => {
  assert.deepEqual(normalizeDecision('{"v":false,"c":0}'), {
    action: 'allow', category: '无', confidence: null
  });
});

test('normalizeDecision forces a recall category', () => {
  assert.deepEqual(normalizeDecision({ v: true, c: 0 }), {
    action: 'recall', category: '其他违禁', confidence: null
  });
});

test('normalizeDecision rejects unknown actions', () => {
  assert.throws(() => normalizeDecision('{"action":"review","category":"无","confidence":0.2}'), /未知 action/);
});
