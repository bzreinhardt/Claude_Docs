import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatManager, conversationKey } from '../google-docs-claude-editor/lib/chat-manager.js';

const key = conversationKey('one', null);
const other = conversationKey('one', 't.1');

function setup() {
  const data = {};
  globalThis.chrome = { storage: { local: {
    async get(name) { return { [name]: structuredClone(data[name]) }; },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(name) { delete data[name]; }
  } } };
  return new ChatManager();
}

test('a fresh worker replays both roles and the selection, without saving the whole document', async () => {
  const first = setup();
  first.setDocumentContext(key, { text: 'Whole document', title: 'Title' });
  await first.sendMessage(key, 'Shorten this', 'The first example', () => 'Example one');
  assert.doesNotMatch(JSON.stringify(await chrome.storage.local.get('chat:' + key)), /Whole document/);

  const next = new ChatManager();
  assert.equal(key, conversationKey('one', 't.0'));
  assert.deepEqual(await next.getHistory(key), [
    { role: 'user', content: 'Shorten this', selection: 'The first example' },
    { role: 'assistant', content: 'Example one' }
  ]);
  assert.deepEqual(await next.getHistory(other), []);
  assert.deepEqual(await next.getHistory(conversationKey('two')), []);
  await next.sendMessage(key, 'Even shorter?', null, messages => {
    assert.deepEqual(messages, [
      { role: 'user', content: 'Selected passage:\n"The first example"\n\nShorten this' },
      { role: 'assistant', content: 'Example one' },
      { role: 'user', content: 'Even shorter?' }
    ]);
    return 'One';
  });
  assert.equal((await first.getHistory(key)).length, 4);
});

test('failures do not poison subsequent turns and a storage error preserves the answer', async () => {
  const chat = setup();
  await assert.rejects(chat.sendMessage(key, 'a', null, () => { throw Error('offline'); }), /offline/);
  await assert.rejects(chat.sendMessage(key, 'b', null, () => '  '), /empty/);
  await chat.sendMessage(key, 'c', null, messages => {
    assert.equal(messages.length, 1);
    return 'done';
  });
  chrome.storage.local.set = async () => { throw Error('quota'); };
  const result = await chat.sendMessage(key, 'd', null, () => 'still visible');
  assert.equal(result.reply, 'still visible');
  assert.match(result.warning, /quota/);
  assert.equal((await chat.getHistory(key)).length, 2);
});

test('overlapping sends, reopening, and clear respect request order for each tab', async () => {
  const chat = setup();
  const { promise, resolve } = Promise.withResolvers();
  const first = chat.sendMessage(key, 'a', null, () => promise);
  const second = chat.sendMessage(key, 'b', null, messages => {
    assert.equal(messages[1].content, 'A');
    return 'B';
  });
  const reopening = chat.getHistory(key);
  const clearing = chat.clearConversation(key);
  await chat.sendMessage(other, 'c', null, () => 'C');
  resolve('A');
  await Promise.all([first, second, clearing]);
  assert.deepEqual((await reopening).map(m => m.content), ['a', 'A', 'b', 'B']);
  const fresh = new ChatManager();
  assert.deepEqual(await fresh.getHistory(key), []);
  assert.equal((await fresh.getHistory(other)).length, 2);
});

test('history rolls over in complete pairs', async () => {
  const chat = setup();
  for (let i = 0; i < 22; i++) {
    await chat.sendMessage(key, 'q' + i, null, () => 'a' + i);
  }
  const history = await chat.getHistory(key);
  assert.equal(history.length, 40);
  assert.equal(history[0].content, 'q2');
  assert.equal(history.at(-1).content, 'a21');
});
