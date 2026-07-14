import test from 'node:test';
import assert from 'node:assert/strict';
import { ModerationModel } from '../src/model.js';

test('ModerationModel disables reasoning so a short moderation response contains content', async () => {
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return new Response('data: {"choices":[{"delta":{"content":"{\\"v\\":false,\\"c\\":0}"}}]}\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' }
    });
  };

  const model = new ModerationModel(() => ({
    model_base_url: 'http://127.0.0.1:1234/v1',
    model_name: 'google/gemma-4-12b-qat',
    model_api_key: 'lm-studio',
    model_timeout_ms: '20000',
    prompt: 'test prompt'
  }), () => {});

  try {
    const result = await model.review({
      current: { userId: '1', nickname: 'A', text: 'hello' },
      context: [],
      media: []
    });
    assert.equal(requestBody.reasoning_effort, 'none');
    assert.equal(requestBody.max_tokens, 24);
    assert.equal(result.action, 'allow');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
