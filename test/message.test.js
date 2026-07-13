import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSegments, extractMessage } from '../src/message.js';

test('extractMessage handles Array format text, at and image', () => {
  const result = extractMessage([
    { type: 'at', data: { qq: '123' } },
    { type: 'text', data: { text: ' 看一下' } },
    { type: 'image', data: { url: 'https://example.test/a.jpg', file: 'a.jpg', summary: '照片' } }
  ]);
  assert.equal(result.text, '[@123] 看一下[照片]');
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].url, 'https://example.test/a.jpg');
});

test('extractMessage keeps image-only messages auditable', () => {
  const result = extractMessage([{ type: 'mface', data: { summary: '表情' } }]);
  assert.equal(result.text, '[表情]');
  assert.equal(result.images.length, 1);
});

test('normalizeSegments supports string format fallback', () => {
  assert.deepEqual(normalizeSegments('hello'), [{ type: 'text', data: { text: 'hello' } }]);
});
