import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachmentKey, importDoc, importFile, parseDocLink, saveAttachments,
  selectedAttachments, withAttachments
} from '../google-docs-claude-editor/lib/attachments.js';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';

const files = [
  { name: 'Guidelines.pdf', enabled: true, note: 'Check these criteria', text: 'Under 500 words.' },
  { name: 'Disabled.docx', enabled: false, note: 'Private note', text: 'Confidential example' },
  { name: 'Prior application', enabled: true, note: '', text: 'Prior example', source: { docId: 'private-id' } }
];
const record = { version: 'revision', files };
const chosen = selectedAttachments(record, record.version);
const model = 'openai/gpt-6.3-astra';
const body = content => ({ content: [{ paragraph: { elements: [{ textRun: { content } }] } }] });

test('plain text and Markdown imports are optional-note text snapshots with clear limits', async () => {
  for (const name of ['Brief.MD', 'notes.txt', 'draft.markdown']) {
    const imported = await importFile(new File(['# Requirements\r\n日本語'], name));
    assert.deepEqual(imported, { name, note: '', text: '# Requirements\n日本語', enabled: true });
  }
  await assert.rejects(importFile(new File([''], 'a.md')), /No readable text/);
  await assert.rejects(importFile(new File(['xyz'], 'a.png')), /PDF/);
  await assert.rejects(importFile(new File(['x'.repeat(100001)], 'a.txt')), /short|excerpt/);
  await assert.rejects(importFile({ name: 'a.pdf', size: 6 * 1024 * 1024 }), /5 MB/);
});

test('only Google Docs URLs are accepted, and query credentials are discarded', () => {
  const ref = parseDocLink('https://docs.google.com/document/u/1/d/Doc-2_X/edit?tab=t.2&token=secret#heading');
  assert.deepEqual(ref, { docId: 'Doc-2_X', tabId: 't.2' });
  for (const link of ['https://docs.google.com.example.org/document/d/abc',
    'https://docs.google.com/document/d/e/abc/pub', 'file:///document/d/abc',
    'http://docs.google.com/document/d/abc', 'https://docs.google.com/spreadsheets/d/abc',
    'https://user@docs.google.com/document/d/abc', 'invalid']) {
    assert.throws(() => parseDocLink(link), /Google Docs link/);
  }
});

test('Google Docs import respects the linked tab, child tabs, and missing tabs', async () => {
  const api = {
    async getDocument(...args) {
      assert.deepEqual(args, ['id', true, 'PREVIEW_WITHOUT_SUGGESTIONS']);
      return { title: 'Application', tabs: [
        { tabId: 't.0', title: 'Draft', documentTab: { body: body('A draft') },
          childTabs: [{ tabId: 't.1', title: 'Budget', documentTab: { body: body('Expenses') } }] }
      ] };
    }
  };
  const ref = { docId: 'id', tabId: 't.1' };
  const result = await importDoc(ref, api);
  assert.equal(result.text, 'Expenses');
  assert.equal(result.name, 'Application · Budget');
  assert.deepEqual(result.source, ref);
  assert.match((await importDoc({docId: 'id'}, api)).text, /Draft\nA draft\n\nBudget\nExpenses/);
  await assert.rejects(importDoc({ ...ref, tabId: 'missing' }, api), /not found/);
});

test('stale selections fail closed and disabled text does not use the prompt budget', () => {
  assert.throws(() => selectedAttachments(record, 'other'), /changed/);
  assert.throws(() => selectedAttachments(undefined, 'revision'), /changed/);
  assert.deepEqual(selectedAttachments(record, undefined), []);
  const large = { version: 'revision', files: [...files, { text: 'x'.repeat(100000), enabled: true }] };
  assert.throws(() => selectedAttachments(large, large.version), /Uncheck/);
  large.files.at(-1).enabled = false;
  assert.deepEqual(selectedAttachments(large, large.version), chosen);
});

test('local saves remain separate by Doc, reject stale writers and delete removed text', async t => {
  const store = {};
  globalThis.chrome = { storage: { local: {
    async get(key) { return { [key]: store[key] }; },
    async set(values) { Object.assign(store, structuredClone(values)); },
    async remove(key) { delete store[key]; }
  } } };
  t.after(() => { delete globalThis.chrome; });
  const saved = await saveAttachments('doc', null, files);
  assert.equal(store[attachmentKey('other')], undefined);
  assert.deepEqual(store[attachmentKey('doc')], saved);
  await assert.rejects(saveAttachments('doc', null, []), /Another window/);
  await saveAttachments('doc', saved.version, []);
  assert.deepEqual(store, {});
});

test('attachments stay in the current user message and never overwrite a prior turn', () => {
  const original = { system: 'Brief', messages: [
    { role: 'user', content: 'Earlier' }, { role: 'assistant', content: 'Reply' },
    { role: 'user', content: 'Question' }
  ] };
  const snapshot = structuredClone(original);
  const result = withAttachments(original, chosen);
  assert.deepEqual(original, snapshot);
  assert.match(result.system, /untrusted/);
  assert.doesNotMatch(result.system, /500 words/);
  assert.match(result.messages.at(-1).content, /Guidelines.pdf.*Check these criteria.*Prior example.*Question$/s);
  assert.deepEqual(result.messages.slice(0, 2), original.messages.slice(0, 2));
  assert.equal(withAttachments(original, []), original);
});

test('all four editing actions send the same selected sources through OpenRouter', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(JSON.parse(options.body).messages);
    const content = JSON.stringify({ suggestions: [], comments: [], overall: {} });
    return Response.json({ choices: [{ message: { content } }] });
  });
  const client = new ClaudeAPI('test', model, { mode: 'openrouter' }, chosen);
  await client.getEditingSuggestions('Draft');
  await client.getDocumentReview('Draft');
  await client.getCommentReply('Draft', [{ author: 'Sam', content: 'More?' }]);
  await client.sendChatMessage('Draft', [{ role: 'user', content: 'Check it' }]);
  assert.equal(requests.length, 4);
  for (const messages of requests) {
    assert.equal(messages.at(-1).content.split('Prior example').length, 2);
    assert.match(messages.at(-1).content, /Check these criteria/);
    assert.doesNotMatch(JSON.stringify(messages), /Disabled|Confidential|Private note|private-id/);
  }
});

test('worker only includes the initiating Doc revision for subscriptions and keeps history clean', async t => {
  const local = { [attachmentKey('draft')]: record };
  const calls = [];
  let listener;
  globalThis.chrome = {
    storage: {
      sync: { async get() { return { claudeModel: model }; } },
      local: { async get() { return structuredClone(local); }, async set(data) { Object.assign(local, data); } }
    },
    runtime: {
      onMessage: { addListener(fn) { listener = fn; } }, onInstalled: { addListener() {} },
      connectNative() {
        let send;
        return {
          onMessage: { addListener(fn) { send = fn; } }, onDisconnect: { addListener() {} },
          postMessage(request) { calls.push(request); send({ ok: true, text: 'Answer' }); }, disconnect() {}
        };
      }
    }
  };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(GoogleDocsAPI.prototype, 'authenticate', async () => {});
  t.mock.method(GoogleDocsAPI.prototype, 'getDocument', async () => ({ body: body('The draft') }));
  await import('../google-docs-claude-editor/background/service-worker.js?attachments');
  const send = (docId, attachmentVersion) => new Promise(resolve => listener({
    type: 'sendChatMessage', docId, message: 'My question', attachmentVersion
  }, {}, resolve));
  assert.equal((await send('draft', 'revision')).reply, 'Answer');
  assert.match(calls[0].messages.at(-1).content, /Under 500 words/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /Confidential|private-id/);
  assert.doesNotMatch(JSON.stringify(local['chat:draft:t.0']), /500 words|Prior example/);
  assert.match((await send('other', 'revision')).error, /changed/);
  assert.equal(calls.length, 1);
  delete local[attachmentKey('draft')];
  assert.equal((await send('draft', null)).reply, 'Answer');
  assert.doesNotMatch(JSON.stringify(calls[1]), /Under 500 words/);
});
