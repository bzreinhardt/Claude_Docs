import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatManager, conversationKey } from '../google-docs-claude-editor/lib/chat-manager.js';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { DocumentParser } from '../google-docs-claude-editor/lib/document-parser.js';
import { parseChatReply, applyChatEdit } from '../google-docs-claude-editor/lib/chat-edits.js';

const original = 'We will attempt to make it faster.';
const replacement = 'We will speed it up.';
const key = conversationKey('doc','t.child');
const block = (after = replacement, before = original) => 'Shorter.\n\n```docs-edit\n' +
  JSON.stringify({ original: before, replacement: after, startIndex: 999, state: 'replaced' }) + '\n```';

function setup(t) {
  const store = {}, calls = [];
  globalThis.chrome = {storage:{local:{
    async set(values) { Object.assign(store,structuredClone(values)); },
    async get() { return structuredClone(store); },
    async remove(name) { delete store[name]; }
  }}};
  t.after(() => { delete globalThis.chrome; });
  const manager = new ChatManager();
  const api = new GoogleDocsAPI();
  const run = { content: original + '\n' };
  const doc = { revisionId:'rev', tabs:[{tabProperties:{tabId:'t.first'},childTabs:[
    {tabProperties:{tabId:'t.child'},documentTab:{body:{content:[
      {paragraph:{elements:[{startIndex:5,textRun:run}]}}
    ]}}}
  ]}] };
  api.authenticate = async () => {};
  api.getDocument = async (...args) => {
    assert.deepEqual(args,['doc',true,'SUGGESTIONS_INLINE']);
    return doc;
  };
  api.apiRequest = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return {writeControl:{requiredRevisionId:'next'}};
  };
  const parser = new DocumentParser();
  parser.parse(doc,'t.child');
  const send = async () => (await manager.sendMessage(key,'Shorten',original,
    () => parseChatReply(block(),parser,original))).history.at(-1).edit;
  const apply = (edit,direct=false) => applyChatEdit(manager,api,key,{
    docId:'doc',tabId:'t.child',editId:edit.id,direct,replacement:'untrusted text'
  });
  return {api,manager,parser,calls,run,send,apply};
}

test('normal answers and malformed or ambiguous proposals never produce actionable edits', t => {
  const {parser,run} = setup(t);
  assert.equal(parseChatReply('Plain answer',parser), 'Plain answer');
  assert.equal(parseChatReply('{"count":1}',parser), '{"count":1}');
  assert.equal(parseChatReply(JSON.stringify({original,replacement}),parser).edit.state, 'ready');
  assert.equal(typeof parseChatReply(block(''),parser), 'string');
  assert.equal(typeof parseChatReply(block(original),parser), 'string');
  assert.equal(parseChatReply(block(),parser,'Other').edit.state,'unmatched');
  assert.equal(parseChatReply(block('New','Missing'),parser).edit.state,'unmatched');
  parser.parse({body:{content:[{paragraph:{elements:[{startIndex:1,textRun:{content:run.content.repeat(2)}}]}}]}});
  assert.equal(parseChatReply(block(),parser).edit.state,'unmatched');
});

test('refine a specific version after reload and apply just the approved preview once', async t => {
  const {parser,calls,send,apply} = setup(t);
  const first = await send();
  assert.equal(first.startIndex,5);
  assert.equal(first.state,'ready');
  const reopened = new ChatManager();
  const result = await reopened.sendMessage(key,'Make it specific',original,messages=>{
    assert.match(messages.at(-1).content,/Refine this proposed version: "We will speed it up."/);
    assert.match(messages[1].content,/Proposed rewrite/);
    return parseChatReply(block('We will halve runtime.'),parser,original);
  },first.id);
  const second = result.history.at(-1).edit;
  assert.equal(calls.length,0);
  await assert.rejects(apply(second,true),/no longer/);
  const [success, duplicate] = await Promise.allSettled([apply(second),apply(second)]);
  assert.equal(success.value.state,'suggested');
  assert.equal(duplicate.status,'rejected');
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0],{
    requests:[
      {deleteContentRange:{range:{tabId:'t.child',startIndex:5,endIndex:5+original.length}}},
      {insertText:{location:{tabId:'t.child',index:5},text:'We will halve runtime.'}}
    ],
    writeControl:{requiredRevisionId:'rev',writeMode:'SUGGEST'}
  });
  assert.equal((await reopened.getHistory(key)).at(-1).edit.state,'suggested');
  await reopened.clearConversation(key);
  await assert.rejects(apply(first), /no longer/);
});

for (const [name, content] of [['changed','Completely different.'],['ambiguous', original.repeat(2)],['moved','Moved '+original]]) {
  test('cannot apply when the original is ' + name, async t=>{
    const {send,apply,run,calls} = setup(t);
    const edit = await send();
    run.content = content;
    assert.equal((await apply(edit)).state,'stale');
    assert.equal(calls.length,0);
  });
}

test('a denied suggestion requires a separate direct action, rechecking the draft', async t=>{
  const {send,apply,api,calls} = setup(t);
  const edit = await send();
  const normal = api.apiRequest;
  api.apiRequest = async () => { throw Object.assign(Error('Unknown name "writeMode"'), {status:400}); };
  assert.equal((await apply(edit)).state,'unsupported');
  assert.equal(calls.length,0);
  api.apiRequest = normal;
  assert.equal((await apply(edit,true)).state,'replaced');
  assert.deepEqual(calls[0].writeControl,{requiredRevisionId:'rev'});
});

test('a conflict or uncertain outcome never retries as an ordinary replacement', async t=>{
  const {send,apply,api} = setup(t);
  const edit = await send();
  api.apiRequest = async () => { throw Error('The revision has changed'); };
  assert.equal((await apply(edit)).state,'stale');
  const retry = await send();
  api.apiRequest = async () => { throw Error('timeout'); };
  assert.equal((await apply(retry)).state,'uncertain');
  await assert.rejects(apply(retry), /no longer/);
  await assert.rejects(apply(retry,true), /no longer/);
});
