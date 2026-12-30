import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Exercise the sidebar and the isolated page script over a paired port. No
// system clipboard, live Doc, Google credentials or model are needed.
globalThis.document = { addEventListener() {} };
const { SidebarController } = await import('../google-docs-claude-editor/sidebar/sidebar.js');

function signal() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    emit(value) { for (const fn of listeners) fn(value); }
  };
}

function setup() {
  const frame = new EventTarget();
  const page = new EventTarget();
  const location = new URL('https://docs.google.com/document/u/1/d/draft/edit?tab=t.a');
  const selection = { text: '', toString() { return this.text; }, get isCollapsed() { return !this.text; } };
  frame.getSelection = () => selection;
  frame.querySelector = () => ({
    dispatchEvent(event) { event.clipboardData.text = frame.plain || ''; }
  });
  page.querySelector = selector => selector.startsWith('iframe') ? { contentDocument: frame } : page.editor;
  page.getSelection = () => page.native;
  const onConnect = signal();
  let pending;
  const context = {
    document: page, location, chrome: { runtime: { onConnect } }, AbortController,
    setTimeout(fn) { pending = fn; }, clearTimeout() { pending = null; },
    ClipboardEvent: class { constructor(type, init) { Object.assign(this, init); } },
    DataTransfer: class { getData(format) { assert.equal(format, 'text/plain'); return this.text; } }
  };
  const ports = [];
  globalThis.chrome = {
    scripting: { async executeScript({ files }) {
      const file = new URL('../google-docs-claude-editor/' + files[0], import.meta.url);
      runInNewContext(readFileSync(file, 'utf8'), context);
    } },
    tabs: { connect(id, { name }) {
      const onMessage = signal(), requests = signal(), onDisconnect = signal();
      const port = { name, onMessage, onDisconnect, postMessage: requests.emit, disconnect: onDisconnect.emit };
      ports.push(port);
      queueMicrotask(() => onConnect.emit({ name, onMessage: requests, onDisconnect, postMessage: onMessage.emit }));
      return port;
    } }
  };
  const sidebar = Object.assign(Object.create(SidebarController.prototype), {
    browserTabId: 1, currentDocId: 'draft', currentTabId: 't.a',
    chatInput: { focus() {} },
    useSelection(text) { this.preview = text; },
    clearSelection() { this.preview = ''; },
    showNoSelectionMessage() { this.preview = 'missing'; }
  });
  function select(text) {
    selection.text = text;
    frame.dispatchEvent(new Event('selectionchange'));
    pending?.();
  }
  return { frame, page, location, sidebar, select, ports, selection };
}

test('Docs input frame tracks changes and clearing, including partial words and keyboard selection', async () => {
  const { sidebar, select, selection, frame } = setup();
  selection.text = 'Already selected';
  await sidebar.watchSelection();
  assert.equal(sidebar.preview, 'Already selected');
  select('oc');
  assert.equal(sidebar.preview, 'oc');
  frame.plain = 'First\nSecond';
  select('\u00a0');
  assert.equal(sidebar.preview, 'First\nSecond');
  select('First\n\nSecond');
  assert.equal(sidebar.preview, 'First\nSecond');
  select('');
  assert.equal(sidebar.preview, '');
});

test('T requests the current passage even after dismissal and never falls back to earlier text', async () => {
  const { sidebar, select, frame } = setup();
  await sidebar.watchSelection();
  select('Old one');
  sidebar.clearSelection();
  frame.plain = 'Fresh passage';
  await sidebar.watchSelection(true);
  assert.equal(sidebar.preview, 'Fresh passage');
  select('');
  frame.plain = '';
  await sidebar.watchSelection(true);
  assert.equal(sidebar.preview, 'missing');
});

test('only DOM selections wholly inside the editor can be used', async () => {
  const { sidebar, page, select } = setup();
  await sidebar.watchSelection();
  page.editor = { contains: node => node === 'body' };
  page.native = { anchorNode: 'body', focusNode: 'title', toString: () => 'Page text' };
  select('');
  assert.equal(sidebar.preview, '');
  page.native.focusNode = 'body';
  select('');
  assert.equal(sidebar.preview, 'Page text');
});

test('a new selection cannot replace a refinement or come from another Docs or browser tab', async () => {
  const { sidebar, location, select, ports } = setup();
  await sidebar.watchSelection();
  sidebar.refineId = 'editing';
  sidebar.preview = 'Refining';
  select('Other');
  assert.equal(sidebar.preview, 'Refining');
  sidebar.refineId = null;
  location.search = '?tab=t.b';
  select('Wrong tab');
  assert.equal(sidebar.preview, 'Refining');
  sidebar.stopSelection();
  sidebar.browserTabId = 2;
  sidebar.currentTabId = 't.b';
  await sidebar.watchSelection();
  select('New tab');
  ports[0].onMessage.emit({ url: location.href, text: 'Late response', manual: true });
  assert.equal(sidebar.preview, 'New tab');
  ports[1].disconnect();
  select('After closing');
  assert.equal(sidebar.preview, '');
});

test('changing documents while the page script is loading abandons the old connection', async () => {
  const { sidebar, ports } = setup();
  const pending = sidebar.watchSelection();
  sidebar.stopSelection();
  await pending;
  assert.equal(ports.length, 0);
  assert.equal(sidebar.preview, '');
});
