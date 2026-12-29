import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVAILABLE_MODELS, ClaudeAPI, DEFAULT_MODEL, getAttributionName, resolveModel
} from '../google-docs-claude-editor/lib/claude-api.js';
import {
  CATALOG_KEY, fetchCatalog, menuModels, parseCatalog
} from '../google-docs-claude-editor/lib/model-catalog.js';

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
  const api = new ClaudeAPI('test', DEFAULT_MODEL, { mode: 'openrouter' });
  for (const model of ['~anthropic/claude-opus-latest', '~openai/gpt-astra-latest']) {
    api.setModel(model);
    assert.equal(await api.sendChatMessage('system', []), 'Reply');
    assert.equal(requests.at(-1).model, model);
  }
  assert.equal(requests[0].max_tokens, 2048);
  assert.equal(requests[1].max_tokens, 18048);
});

const chatModel = {
  id: 'anthropic/claude-test', name: 'Anthropic: Claude Test', created: 100,
  architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  endpoints: ['/api/v1/chat/completions']
};

test('catalog keeps distinct chat IDs, excluding batch, media and malformed entries', () => {
  const models = parseCatalog([
    null, {}, chatModel, chatModel, { ...chatModel, id: 'missing-slash' },
    { ...chatModel, id: 'vendor/limited', endpoints: ['/api/v1/responses'] },
    { ...chatModel, id: 'vendor/bad', endpoints: {} },
    { ...chatModel, id: 'vendor/test:batch', endpoints: undefined },
    { ...chatModel, id: 'vendor/image', architecture: { input_modalities: ['text'], output_modalities: ['text', 'image'] } },
    { ...chatModel, id: 'vendor/speech', architecture: { input_modalities: ['audio'], output_modalities: ['text'] } },
    { ...chatModel, id: 'vendor/other:free', name: undefined, endpoints: undefined, created: 200 }
  ]);
  assert.deepEqual(models.map(m => m.id), ['vendor/other:free', chatModel.id]);
  assert.equal(models[0].label, 'vendor/other:free');
  assert.equal(models[1].label, 'Claude Test');
  assert.deepEqual(menuModels(models).map(m => m.id), [chatModel.id]);
});

test('new releases appear by date alongside Latest aliases and their target versions', () => {
  const models = parseCatalog([
    { ...chatModel, id: 'vendor/new-family', name: 'New family' },
    { ...chatModel, id: '~anthropic/claude-test-latest', alias_target: { slug: chatModel.id } },
    chatModel,
    ...[2, 4, 3, 1].map(i => ({ ...chatModel, id: `anthropic/claude-test-${i}`, created: 100 + i }))
  ]);
  const ids = menuModels(models).map(m => m.id);
  assert.deepEqual(ids, [
    'anthropic/claude-test-4', 'anthropic/claude-test-3', 'anthropic/claude-test-2',
    chatModel.id, '~anthropic/claude-test-latest', 'vendor/new-family'
  ]);
  assert.ok(models.some(m => m.id === 'anthropic/claude-test-1'));
});

test('only successful public model lookups replace the cached catalog', async t => {
  const saved = {};
  globalThis.chrome = { storage: { local: {
    async set(data) { Object.assign(saved, data); }
  } } };
  t.after(() => { delete globalThis.chrome; });
  let response = Response.json({ data: [chatModel] });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/models');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
    assert.equal(options.body, undefined);
    return response;
  });
  const catalog = await fetchCatalog();
  assert.equal(saved[CATALOG_KEY].models[0].id, chatModel.id);
  assert.ok(catalog.updated > 0);
  for (response of [new Response(null, { status: 503 }), Response.json({ data: [] }),
                    Response.json({ error: 'offline' }), Response.json({ data: [{}] })]) {
    await assert.rejects(fetchCatalog());
    assert.equal(saved[CATALOG_KEY], catalog);
  }
});
