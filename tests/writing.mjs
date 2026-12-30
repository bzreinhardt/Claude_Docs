import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';
import { parseWritingReply, writingMode } from '../google-docs-claude-editor/lib/writing.js';

const passage = 'We hope to increase throughput.';
const options = ['Direct', 'Specific', 'Short'].map(label => ({label, text: label + ' example'}));

async function fixture(t) {
  const settings = {}, data = {}, calls = [];
  let listener;
  globalThis.chrome = {
    storage: {
      sync: { get: async () => settings },
      local: { get: async () => structuredClone(data), set: async patch => Object.assign(data, structuredClone(patch)) }
    },
    runtime: {
      onMessage: { addListener(fn) { listener = fn; } }, onInstalled: { addListener() {} }
    }
  };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(GoogleDocsAPI.prototype, 'authenticate', async () => {});
  t.mock.method(GoogleDocsAPI.prototype, 'getDocument', async () => ({
    revisionId: 'r1', body: { content: [{ paragraph: { elements: [{startIndex:1,textRun:{content:passage}}] } }] }
  }));
  const write = t.mock.method(GoogleDocsAPI.prototype, 'apiRequest', async () => { throw Error('unexpected write'); });
  t.mock.method(ClaudeAPI.prototype, 'sendChatMessage', async (system, messages) => {
    calls.push({system, messages});
    return settings.answer || 'Look for the missing comparison.';
  });
  await import('../google-docs-claude-editor/background/service-worker.js?writing=' + t.name);
  const send = (request = {}) => new Promise(resolve => listener({
    docId:'draft', type:'sendChatMessage', message:'Help', ...request
  }, {}, resolve));
  return { send, calls, settings, write };
}

test('Coach is the safe default and inactive modes cannot run editor actions', async t => {
  const {send, settings, calls, write} = await fixture(t);
  t.mock.method(console, 'error', () => {});
  assert.equal(writingMode('bad value'), 'coach');
  await send();
  assert.match(calls[0].system, /writing coach/);
  assert.doesNotMatch(calls[0].system, /docs-edit/);
  for (const mode of [undefined, 'critic']) {
    settings.writingMode = mode;
    for (const type of ['applyChatEdit', 'getSuggestions', 'acceptSuggestion', 'rejectSuggestion']) {
      assert.match((await send({type,writingMode:'editor'})).error, /Switch to Editor/);
    }
  }
  await send();
  assert.match(calls.at(-1).system, /Do not draft/);
  assert.match((await send({task:'approach'})).error, /Coach/);
  assert.match((await send({writingMode:'editor'})).error, /mode changed/);
  assert.equal(calls.length, 2);
  assert.equal(write.mock.callCount(), 0);
});

test('only Editor can prepare actionable previews, including after a mode change', async t => {
  const {send, settings, write} = await fixture(t);
  settings.answer = JSON.stringify({original:passage,replacement:'More.'});
  assert.match((await send()).error, /edit instead/);
  settings.writingMode = 'editor';
  const edit = (await send()).history.at(-1).edit;
  assert.equal(edit.state, 'ready');
  settings.writingMode = 'coach';
  assert.match((await send({type:'applyChatEdit', editId:edit.id})).error, /Switch to Editor/);
  assert.equal(write.mock.callCount(), 0);
});

test('alternatives retain exactly three plain text examples for follow-ups', async t => {
  const {send, settings, calls} = await fixture(t);
  assert.match((await send({task:'alternatives'})).error, /Select a passage/);
  assert.throws(() => parseWritingReply('oops', 'alternatives'), /distinct/);
  assert.throws(() => parseWritingReply(JSON.stringify({feedback:'Feedback',options:Array(3).fill(options[0])}), 'alternatives'), /distinct/);
  settings.answer = '```json\n' + JSON.stringify({feedback:'Feedback', options, edit:{state:'ready'}}) + '\n```';
  const reply = await send({task:'alternatives',selection:passage});
  assert.deepEqual(reply.history.at(-1), {role:'assistant',content:'Feedback',options});
  settings.answer = 'Why B works';
  await send({message:'Explain B'});
  assert.match(calls.at(-1).messages[1].content, /Specific example/);
});

test('sketch stages require separate requests and follow the chosen branch', async t => {
  const {send, settings, calls, write} = await fixture(t);
  settings.answer = 'Start with the constraint.';
  const first = (await send({task:'approach',message:'Explain the goal.'})).history.at(-1).sketch;
  assert.equal(calls.length, 1);
  assert.match(calls[0].system, /Do not write the outline/);
  assert.match((await send({task:'example',sourceId:first.id})).error, /no longer/);
  await send({task:'approach', message:'Other topic'});
  settings.answer = '1. Name the constraint.';
  const outline = (await send({task:'outline',sourceId:first.id})).history.at(-1).sketch;
  assert.match(calls.at(-1).messages.at(-1).content, /Explain the goal/);
  assert.equal(calls.length, 3);
  settings.answer = 'The input queue fills up.';
  const example = await send({task:'example',sourceId:outline.id});
  assert.equal(example.history.at(-1).sketch.stage, 'example');
  assert.match(calls.at(-1).messages.at(-1).content, /Name the constraint/);
  assert.equal(write.mock.callCount(), 0);
});
