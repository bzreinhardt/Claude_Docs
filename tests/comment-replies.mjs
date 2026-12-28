import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';

const me = { me: true, displayName: 'Sam' };
const author = { displayName: 'Alex' };
const reply = { id: 'reply', author, content: 'Why use that example?' };
const ai = { id: 'ai', author: me, content: '🤖 Claude (AI):\nIt illustrates the tradeoff.' };
const mine = {
  id: 'mine', author: me, content: 'I suggest a different example.',
  quotedFileContent: { value: 'example' }, modifiedTime: 'v1', replies: [reply]
};

// Run the extension's real message router and thread prompt with local fixtures.
let generation = 0;
async function setup(comments, answer = () => 'Try a simpler example.') {
  const calls = [];
  const writes = [];
  let listener;
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener(fn) { listener = fn; } },
      onInstalled: { addListener() {} }
    },
    storage: {
      sync: { async get(keys) { return { [keys[0]]: 'test' }; } },
      local: { async get() { return {}; } },
      onChanged: { addListener() {} }
    }
  };
  GoogleDocsAPI.prototype.authenticate = async () => {};
  GoogleDocsAPI.prototype.apiRequest = async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.startsWith('/v1/documents/')) {
      return { body: { content: [{ paragraph: { elements: [{ textRun: { content: 'One example.' } }] } }] } };
    }
    assert.ok(searchParams.has('fields'));
    if (options.method === 'POST') {
      writes.push({ pathname, ...JSON.parse(options.body) });
      return {};
    }
    if (pathname.endsWith('/comments')) return { comments };
    return comments.find(c => c.id === pathname.split('/').at(-1));
  };
  ClaudeAPI.prototype.sendChatMessage = async (system, messages) => {
    calls.push({ system, messages });
    return answer();
  };
  await import(`../google-docs-claude-editor/background/service-worker.js?run=${++generation}`);
  const send = message => new Promise(resolve => listener({ docId: 'doc', ...message }, {}, resolve));
  return {
    calls, writes,
    check: () => send({ type: 'getCommentThreads' }),
    post: (threadId = 'mine', personal = true) => send({
      type: 'replyToCommentThread', threadId,
      target: { personal, lastPostId: 'reply', modifiedTime: 'v1' }
    })
  };
}

test('Check includes personal and AI threads with replies, without generating or posting', async () => {
  const { check, calls, writes } = await setup([
    mine, { ...mine, id: 'review', content: ai.content },
    { ...mine, id: 'continued', replies: [ai, reply] },
    { ...mine, id: 'unrelated', author },
    { ...mine, id: 'no reply', replies: [] },
    { ...mine, id: 'deleted reply', replies: [{ ...reply, deleted: true }] },
    { ...mine, id: 'resolved', resolved: true },
    { ...mine, id: 'deleted', deleted: true },
    { ...mine, id: 'answered', replies: [reply, ai] }
  ]);
  const { threads } = await check();
  assert.deepEqual(threads.map(t => [t.id, t.personal]), [
    ['mine', true], ['review', false], ['continued', true]
  ]);
  assert.equal(calls.length, 0);
  assert.equal(writes.length, 0);
});

test('an individual response includes the opening comment, reply and passage, then posts to that thread', async () => {
  const { calls, writes, post } = await setup([mine]);
  const result = await post();
  assert.equal(result.reply, 'Try a simpler example.');
  assert.match(calls[0].system, /SELECTED PASSAGE START/);
  assert.match(calls[0].messages[0].content, /Sam commented:.*different example.*Alex replied:.*Why use/s);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].pathname, '/drive/v3/files/doc/comments/mine/replies');
  assert.match(writes[0].content, /^🤖 .*\(AI\):\nTry a simpler example\.$/);
});

test('a thread opened by the AI preserves its assistant role across follow-ups', async () => {
  const { calls, post } = await setup([{ ...mine, content: ai.content, replies: [
    { ...reply, id: 'older' }, ai, reply
  ] }]);
  assert.ok((await post('mine', false)).reply);
  assert.deepEqual(calls[0].messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  assert.equal(calls[0].messages[1].content, 'It illustrates the tradeoff.');
});

test('a stale or ineligible selection is rejected before generation', async () => {
  const { calls, writes, post } = await setup([
    { ...mine, modifiedTime: 'v2' },
    { ...mine, id: 'other', author },
    { ...mine, id: 'closed', resolved: true },
    { ...mine, id: 'newer', replies: [reply, ai] }
  ]);
  for (const id of ['mine', 'other', 'closed', 'newer']) assert.ok((await post(id)).error);
  assert.equal(calls.length, 0);
  assert.equal(writes.length, 0);
});

test('a competing click and an edit during generation cannot create duplicate or stale replies', async () => {
  const thread = structuredClone(mine);
  const { calls, writes, post } = await setup([thread], () => {
    thread.modifiedTime = 'v2';
    return 'Stale';
  });
  const [first, duplicate] = await Promise.all([post(), post()]);
  assert.match(duplicate.error, /in progress/);
  assert.match(first.error, /refresh/);
  assert.equal(calls.length, 1);
  assert.equal(writes.length, 0);
});
