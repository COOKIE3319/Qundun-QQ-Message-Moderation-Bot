import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/db.js';

test('Store tracks monitored groups and context in message order', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqun-check-'));
  const store = new Store(path.join(dir, 'test.sqlite3'));
  try {
    store.setGroup('10001', { group_name: '测试群', monitored: true, auto_recall: true });
    assert.deepEqual(store.isMonitored('10001'), { monitored: true, autoRecall: true });
    const first = store.insertMessage({
      messageId: '1', groupId: '10001', userId: '7', nickname: 'A', text: '第一条', segments: [], receivedAt: new Date().toISOString()
    });
    store.finishAudit(first, { status: 'allowed', category: '无', confidence: 1, latencyMs: 20 });
    const second = store.insertMessage({
      messageId: '2', groupId: '10001', userId: '8', nickname: 'B', text: '第二条', segments: [], receivedAt: new Date().toISOString()
    });
    assert.equal(store.getContext('10001', second, 10)[0].message_text, '第一条');
    assert.equal(store.stats().monitored_groups, 1);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
