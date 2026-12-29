import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVAILABLE_MODELS, ClaudeAPI, DEFAULT_MODEL, getAttributionName, resolveModel
} from '../google-docs-claude-editor/lib/claude-api.js';

test('bundled choices resolve as listed, including the default and previously saved versions', () => {
  const ids = new Set(AVAILABLE_MODELS.map(model => model.id));
  assert.equal(ids.size, AVAILABLE_MODELS.length);
  assert.ok(ids.has(DEFAULT_MODEL));
  for (const id of ids) assert.equal(resolveModel(id), id);
  assert.equal(resolveModel('anthropic/claude-opus-5.5'), 'anthropic/claude-opus-5.5');
  assert.equal(resolveModel(' vendor/custom:free '), 'vendor/custom:free');
  for (const id of [null, 'claude-opus', '~~vendor/latest', 'vendor/a b']) {
    assert.equal(resolveModel(id), DEFAULT_MODEL);
  }
});

test('new versions and Latest choices sign comments with the correct family', () => {
  assert.equal(getAttributionName('anthropic/claude-opus-next'), 'Claude');
  assert.equal(getAttributionName('~openai/gpt-astra-latest'), 'GPT');
  assert.equal(getAttributionName('google/gemini-next'), 'Gemini');
  assert.equal(getAttributionName('google/gemma-next'), 'gemma-next');
  assert.equal(getAttributionName('vendor/custom'), 'custom');
});

test('chat sends the selected alias unchanged with the same token budget as a fixed version', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    requests.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: 'Reply' } }] });
  });
  const api = new ClaudeAPI('test');
  for (const model of ['~anthropic/claude-opus-latest', '~openai/gpt-astra-latest']) {
    api.setModel(model);
    assert.equal(await api.sendChatMessage('system', []), 'Reply');
    assert.equal(requests.at(-1).model, model);
  }
  assert.equal(requests[0].max_tokens, 2048);
  assert.equal(requests[1].max_tokens, 18048);
});
