import assert from 'node:assert/strict';
import test from 'node:test';
import { DocumentParser } from '../google-docs-claude-editor/lib/document-parser.js';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';
import { ChatManager } from '../google-docs-claude-editor/lib/chat-manager.js';

function tab(tabId, text, childTabs = []) {
  const body = { content: [{ paragraph: { elements: [{ startIndex: 1, textRun: { content: text } }] } }] };
  return { tabProperties: { tabId, title: 'Name ' + tabId }, documentTab: { body }, childTabs };
}

test('nested and reordered tabs resolve by ID and an explicit missing tab never selects the first', () => {
  const doc = { tabs: [tab('t.first', 'Intro'), tab('t.second', 'Scope', [tab('t.77', 'Budget')])] };
  const parser = new DocumentParser();
  const nested = parser.parse(doc, 't.77');
  assert.equal(nested.tabId, 't.77');
  assert.equal(nested.text, 'Budget');
  assert.equal(nested.tabs[2].title, 'Name t.77');
  assert.equal(parser.parse(doc).tabId, 't.first');
  assert.throws(() => parser.parse(doc, 't.1'), /requested Docs tab/);
  assert.throws(() => parser.parse({body:{}}, 't.77'), /verify/);
});

test('passages need exactly one match, including context when repeated', () => {
  const parser = new DocumentParser();
  parser.parse({ tabs: [tab('t.first', 'A cost 12. B cost 12.')] });
  assert.equal(parser.findTextPosition('cost'), null);
  assert.equal(parser.findTextPosition('cost', '', ' 12.'), null);
  assert.equal(parser.findTextPosition('cost', 'Z '), null);
  assert.equal(parser.findTextPosition('cost', 'B ', ' 12.').startIndex, 14);
  assert.equal(parser.findTextPosition('A COST'), null);
  assert.equal(new ChatManager().locateSelection('A cost 12. B cost 12.', 'cost'), null);
});

test('placeholder text, suggested changes and discontinuous ranges cannot be edited', () => {
  const parser = new DocumentParser();
  parser.parse({body:{content:[{paragraph:{elements:[
    {startIndex:1,textRun:{content:'Hello'}},
    {startIndex:6,inlineObjectElement:{}},
    {startIndex:7,textRun:{content:'draft', suggestedInsertionIds:['abc']}},
    {startIndex:12,textRun:{content:'AA'}}, {startIndex:22,textRun:{content:'BB'}}
  ]}}]}});
  for (const text of ['[IMAGE]','draft','AABB','Hello[IMAGE]']) assert.equal(parser.findTextPosition(text),null);
  assert.equal(parser.findTextPosition('Hello').endIndex,6);
});

test('batch writes require the known revision and advance only their own chain', async () => {
  const api = new GoogleDocsAPI();
  const first = api.atRevision('doc','r1');
  const other = api.atRevision('doc','r1');
  const calls = [];
  api.apiRequest = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push(body.writeControl);
    if (calls.length === 3) throw Error('Revision mismatch');
    return {writeControl:{requiredRevisionId:'r2'}};
  };
  await first.replaceText('doc', 1, 4, 'New', 't.1', 'SUGGEST');
  await first.highlightText('doc', 1, 4);
  await assert.rejects(other.deleteText('doc',1,4), {stale:true});
  assert.deepEqual(calls, [
    {requiredRevisionId:'r1',writeMode:'SUGGEST'}, {requiredRevisionId:'r2'}, {requiredRevisionId:'r1'}
  ]);
  assert.throws(() => api.atRevision('doc', null), /verify/);
});

test('the worker posts edits and reviews only for verified text on the requested nested tab', async t => {
  const writes = [];
  const prompts = [];
  let handler;
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(fn) { handler = fn; } }, onInstalled: { addListener() {} },
      sendMessage: async () => {}
    },
    storage: { sync: { async get() { return {writingMode:'editor'}; } }, local: {
      async get() { return {}; }, async set() {}
    } }
  };
  t.after(() => { delete globalThis.chrome; });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const doc = {revisionId:'rev', tabs:[tab('t.0','Other tab', [tab('t.nested','cost 12, cost 16.')])]};
  t.mock.method(GoogleDocsAPI.prototype, 'authenticate', async () => {});
  t.mock.method(GoogleDocsAPI.prototype, 'getDocument', async () => doc);
  t.mock.method(GoogleDocsAPI.prototype, 'apiRequest', async (url, options) => {
    writes.push(JSON.parse(options.body));
    return {writeControl:{requiredRevisionId:'next'},suggestionResponses:[{createdSuggestionIds:['s']}]};
  });
  t.mock.method(ClaudeAPI.prototype,'getEditingSuggestions',async text => {
    prompts.push(text);
    const suggestion = {type:'replace',original_text:'cost',suggested_text:'price',explanation:'Clarify'};
    return {suggestions:[suggestion,{...suggestion,context_after:' 16.'}]};
  });
  t.mock.method(ClaudeAPI.prototype,'getDocumentReview',async text => {
    prompts.push(text);
    return {comments:[{quote:'cost',comment:'Ambiguous'}, {quote:'cost 12',comment:'Unique'}]};
  });
  await import('../google-docs-claude-editor/background/service-worker.js?targeting');
  const send = (type, tabId = 't.nested') => new Promise(resolve =>
    handler({type,docId:'test',tabId}, {}, resolve));
  const edits = await send('getSuggestions');
  assert.equal(edits.docWrite?.skipped, 1, edits.error);
  assert.equal(edits.docWrite.suggested,1);
  assert.deepEqual(writes[0].requests[0].deleteContentRange.range, {startIndex:10,endIndex:14,tabId:'t.nested'});
  assert.equal(writes[1].writeControl.requiredRevisionId,'next');
  const review = await send('getReview');
  assert.deepEqual(review.review.comments.map(c=>c.posted),[false,true]);
  assert.equal(writes[2].requests[0].insertComment.range.tabId,'t.nested');
  for (const type of ['getReview','getSuggestions','sendChatMessage']) {
    assert.match((await send(type,'t.removed')).error, /requested Docs tab/);
  }
  assert.deepEqual(prompts,['cost 12, cost 16.','cost 12, cost 16.']);
  assert.equal(writes.length,3);
});
