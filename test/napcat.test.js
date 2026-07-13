import test from 'node:test';
import assert from 'node:assert/strict';
import { NapCatClient } from '../src/napcat.js';

test('sendRecallNotice uses an at segment followed by the reason category', async () => {
  const client = new NapCatClient(() => ({}), () => {});
  let request = null;
  client.call = async (action, params) => {
    request = { action, params };
    return { status: 'ok', retcode: 0, data: { message_id: 123 } };
  };

  await client.sendRecallNotice('10001', '20002', '药物与滥用');
  assert.deepEqual(request, {
    action: 'send_group_msg',
    params: {
      group_id: '10001',
      message: [
        { type: 'at', data: { qq: '20002' } },
        { type: 'text', data: { text: ' 你的消息因“药物与滥用”被撤回。' } }
      ]
    }
  });
});
