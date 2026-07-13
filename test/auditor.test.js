import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/db.js';
import { Auditor } from '../src/auditor.js';

test('Auditor saves a monitored message and recalls model-flagged content', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqun-auditor-'));
  const store = new Store(path.join(dir, 'test.sqlite3'));
  store.setGroup('10001', { group_name: '测试群', monitored: true, auto_recall: true });
  let recalledMessageId = null;
  let recallNotice = null;
  const auditor = new Auditor({
    store,
    napcat: {
      deleteMessage: async (id) => { recalledMessageId = id; },
      sendRecallNotice: async (groupId, userId, category) => { recallNotice = { groupId, userId, category }; }
    },
    model: { review: async () => ({ action: 'recall', category: '药物与滥用', confidence: null, latencyMs: 42, raw: '{"v":true,"c":2}' }) },
    mediaStore: { capture: async () => [] },
    logger: () => {},
    broadcast: () => {}
  });
  try {
    await auditor.handleEvent({
      time: Math.floor(Date.now() / 1000), post_type: 'message', message_type: 'group',
      message_id: 99, group_id: 10001, user_id: 7,
      sender: { nickname: '测试用户' },
      message: [{ type: 'text', data: { text: '测试风险内容' } }]
    });
    const result = store.listMessages({ limit: 10 }).items[0];
    assert.equal(recalledMessageId, '99');
    assert.equal(result.audit_status, 'recalled');
    assert.equal(result.category, '药物与滥用');
    assert.equal(result.recall_ok, true);
    assert.equal(result.notify_ok, true);
    assert.deepEqual(recallNotice, { groupId: '10001', userId: '7', category: '药物与滥用' });
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Auditor ignores unmonitored groups without storing messages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqun-auditor-'));
  const store = new Store(path.join(dir, 'test.sqlite3'));
  const auditor = new Auditor({ store, napcat: {}, model: {}, mediaStore: {}, logger: () => {}, broadcast: () => {} });
  try {
    await auditor.handleEvent({ post_type: 'message', message_type: 'group', message_id: 1, group_id: 123, user_id: 7, message: 'hello' });
    assert.equal(store.stats().total, 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
