import test from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';
import { billingMode, geminiModels, inSubscriptionMenu, subscriptionModel } from '../google-docs-claude-editor/lib/billing.js';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';

const alias = '~openai/gpt-astra-latest';
const model = 'openai/gpt-6.3-astra';
const catalog = { models: [{ id: alias, target: model }] };
const quota = { ok: false, code: 'quota', error: 'Usage limit reached' };
const messages = [{ role: 'user', content: 'Question' }];

function setup(t, response) {
  const paid = [];
  const native = [];
  const runtime = {
    connectNative(name) {
      assert.equal(name, 'com.bzreinhardt.docs_editor');
      if (response === 'missing') throw Error('missing');
      let receive;
      let disconnected;
      return {
        onMessage: { addListener(fn) { receive = fn; } },
        onDisconnect: { addListener(fn) { disconnected = fn; } },
        postMessage(request) {
          native.push(request);
          queueMicrotask(() => response === 'disconnect' ? disconnected() : receive(response));
        },
        disconnect() { disconnected(); }
      };
    }
  };
  globalThis.chrome = { runtime };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    paid.push({ url, body: JSON.parse(options.body) });
    return Response.json({ choices: [{ message: { content: 'paid' } }] });
  });
  return { paid, native, runtime };
}

test('subscription is the default even when a key is saved and ignores unknown billing modes', async t => {
  const { native, paid } = setup(t, { ok: true, text: 'subscription' });
  for (const mode of [undefined, 'subscription', 'unknown', 'preferred']) {
    const client = new ClaudeAPI('private-key', alias, { mode, catalog });
    assert.equal(await client.sendChatMessage('brief', messages), 'subscription');
  }
  assert.equal(billingMode('invalid'), 'subscription');
  assert.equal(paid.length, 0);
  assert.equal(native.length, 4);
  assert.deepEqual(native[0], { type: 'generate', system: 'brief', messages, model, fableIncluded: false });
  assert.equal(await new ClaudeAPI('', model).sendChatMessage('brief', messages), 'subscription');
});

test('a Gemini connection check filters versions and Latest by the signed-in account', () => {
  const models = geminiModels(['gemini-helium-medium', 'gemini-helium-high', 'gemini-4-hydrogen-low']);
  assert.deepEqual(models, ['gemini-helium', 'gemini-4-hydrogen']);
  const latest = { id: '~google/gemini-pro-latest', target: 'google/gemini-4-carbon' };
  assert.ok(inSubscriptionMenu(latest));
  assert.equal(inSubscriptionMenu(latest, models), false);
  assert.ok(inSubscriptionMenu({ ...latest, target: 'google/gemini-helium' }, models));
  assert.ok(inSubscriptionMenu({ id: 'google/gemini-4-hydrogen' }, models));
  assert.ok(inSubscriptionMenu({ id: model }, models));
  assert.equal(inSubscriptionMenu({ id: 'x-ai/grok-4.7' }, models), false);
});

test('Latest stays within the selected provider and unsupported models cannot fall through', async t => {
  const { paid, native } = setup(t, quota);
  assert.equal(subscriptionModel(alias, catalog), model);
  assert.throws(() => subscriptionModel(alias), /Refresh/);
  assert.throws(() => subscriptionModel(alias, { models: [{ id: alias, target: 'google/gemini-helium' }] }), /Refresh/);
  await assert.rejects(new ClaudeAPI('test', 'deepseek/deepseek-v4-pro').sendChatMessage('', messages), /OpenRouter/);
  assert.equal(paid.length + native.length, 0);
});

for (const failure of ['missing', 'disconnect', 'login', 'model', 'timeout', 'plan', 'empty']) {
  test('no paid offer on ' + failure, async t => {
    const { paid } = setup(t, ['missing', 'disconnect'].includes(failure) ? failure : { ok: false, code: failure });
    const approveRetry = t.mock.fn(async () => true);
    const client = new ClaudeAPI('test', model, { mode: 'preferred', approveRetry });
    await assert.rejects(client.sendChatMessage('', messages));
    assert.equal(approveRetry.mock.callCount(), 0);
    assert.equal(paid.length, 0);
  });
}

test('quota retries require preferred mode and fresh approval each time, including when a key exists', async t => {
  const { paid } = setup(t, quota);
  const decision = t.mock.fn(async () => true);
  const only = new ClaudeAPI('test', model, { mode: 'subscription', approveRetry: decision });
  await assert.rejects(only.sendChatMessage('', messages), /limit/);
  assert.equal(decision.mock.callCount(), 0);
  const background = new ClaudeAPI('test', model, { mode: 'preferred' });
  await assert.rejects(background.sendChatMessage('', messages), /limit/);
  assert.equal(paid.length, 0);
  const choices = [false, true, false];
  const client = new ClaudeAPI('test', alias, { mode: 'preferred', catalog, approveRetry: async () => choices.shift() });
  await assert.rejects(client.sendChatMessage('', messages), /No OpenRouter/);
  assert.equal(await client.sendChatMessage('', messages), 'paid');
  await assert.rejects(client.sendChatMessage('', messages), /No OpenRouter/);
  assert.equal(paid.length, 1);
  assert.equal(paid[0].body.model, alias);
});

test('OpenRouter mode bypasses the local client and requires its own key', async t => {
  const { paid, native } = setup(t, quota);
  const billing = { mode: 'openrouter' };
  await assert.rejects(new ClaudeAPI('', model, billing).sendChatMessage('', messages), /API key/);
  assert.equal(await new ClaudeAPI('key', model, billing).sendChatMessage('', messages), 'paid');
  assert.equal(paid.length, 1);
  assert.equal(native.length, 0);
});

test('worker asks the initiating sidebar only for foreground actions, never during style learning', async t => {
  const { runtime, paid } = setup(t, quota);
  const local = { billingMode: 'preferred', feedbackCountSinceLastProfile: 9 };
  const sync = { claudeModel: model, openrouterApiKey: 'key' };
  let handler;
  const prompts = [];
  runtime.onMessage = { addListener(fn) { handler = fn; } };
  runtime.onInstalled = { addListener() {} };
  runtime.sendMessage = async message => {
    if (message.type === 'confirmOpenRouter') {
      prompts.push(message);
      return { approved: true };
    }
  };
  chrome.storage = {
    local: { async get() { return structuredClone(local); }, async set(values) { Object.assign(local, values); } },
    sync: { async get() { return sync; } }
  };
  t.mock.method(GoogleDocsAPI.prototype, 'authenticate', async () => {});
  t.mock.method(GoogleDocsAPI.prototype, 'getDocument', async () => ({ title: 'Test', body: { content: [] } }));
  t.mock.method(console, 'warn', () => {});
  await import('../google-docs-claude-editor/background/service-worker.js?billing');
  const send = msg => new Promise(resolve => handler(msg, {}, resolve));
  const request = { type: 'sendChatMessage', docId: 'sample', message: 'Help', requestId: 'test', model, billingMode: 'preferred' };
  const reply = await send(request);
  assert.equal(reply.reply, 'paid');
  assert.deepEqual(prompts, [{ type: 'confirmOpenRouter', requestId: 'test', model }]);
  await send({ type: 'recordFeedback', decision: 'accepted', suggestion: { original_text: 'a' } });
  assert.equal(local.feedbackCountSinceLastProfile, 10);
  assert.equal(prompts.length, 1);
  runtime.sendMessage = async () => {
    sync.openrouterApiKey = 'changed-after-prompt';
    return { approved: true };
  };
  assert.match((await send(request)).error, /No OpenRouter request/);
  local.billingMode = 'openrouter';
  assert.match((await send(request)).error, /choice changed/);
  assert.equal(paid.length, 1);
});
