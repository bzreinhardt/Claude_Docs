import { recordKey } from '../lib/review-records.js';
import { getModelLabel } from '../lib/claude-api.js';

function add(parent, tag, text, className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  parent.append(el);
  return el;
}

function button(parent, text, click, className = 'tool-link') {
  const el = add(parent, 'button', text, className);
  el.type = 'button';
  el.onclick = click;
  return el;
}

function stamp({model, date}) {
  return getModelLabel(model) + ' · ' + new Date(date).toLocaleString([], {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
  });
}

const questions = {
  claim: 'What I took away',
  audience: 'Who this seems to be for',
  stakes: 'Why it matters',
  argument: 'How the argument works',
  ask: 'What I’m expected to do',
  unclear: 'What’s still unclear'
};

function showReading(root, item) {
  add(root, 'p', stamp(item), 'report-meta');
  if (item.comparison) {
    const box = add(root, 'section', '', 'reader-comparison');
    add(box, 'h3', 'Compared with your intent');
    const intent = add(box, 'details', '');
    add(intent, 'summary', 'Intent sent to ' + getModelLabel(item.comparedBy));
    add(intent, 'p', item.intent);
    for (const [key, label] of [['missed', 'What didn’t land'], ['landed', 'What came through'], ['unexpected', 'Unexpected inferences']]) {
      const points = item.comparison[key];
      if (!points.length) continue;
      add(box, 'h4', label);
      const list = add(box, 'ul', '');
      for (const point of points) add(list, 'li', point);
    }
  }
  for (const [key, label] of Object.entries(questions)) {
    add(root, 'h4', label);
    add(root, 'p', item.reading[key]);
  }
}

export class ReviewTools {
  constructor(sidebar) {
    this.s = sidebar;
    this.dialog = document.getElementById('review-tools');
    this.title = document.getElementById('tool-title');
    this.body = document.getElementById('tool-content');
    this.status = document.getElementById('tool-status');
    this.route = document.getElementById('tool-route');
    document.getElementById('reader-open').onclick = () => this.open('reader');
    this.dialog.onclose = () => {
      if (this.dialog.open) return;
      this.page = null;
      this.body.replaceChildren();
    };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!this.page) return;
      if (area === 'local' && changes[this.page.key] && !this.page.busy) {
        this.status.textContent = 'This report changed elsewhere. Close and reopen it to refresh.';
      }
      this.showRoute();
    });
  }

  reset() {
    this.page = null;
    this.dialog.close();
    this.body.inert = false;
    this.body.replaceChildren();
  }

  showRoute() {
    const s = this.s;
    this.route.textContent = s.modelSelect.selectedOptions[0]?.textContent + ' · ' +
      s.modelPicker.billing.selectedOptions[0].textContent + ' · One request per step';
  }

  async open(kind) {
    const { currentDocId: docId, currentTabId: tabId } = this.s;
    if (!docId) return;
    const page = this.page = { kind, docId, tabId, key: recordKey(kind, docId, tabId) };
    this.title.textContent = 'Comprehension test';
    this.status.textContent = 'Loading…';
    this.body.inert = false;
    this.body.replaceChildren();
    this.showRoute();
    this.dialog.showModal();
    try {
      const result = await chrome.storage.local.get(page.key);
      if (this.page !== page) return;
      page.record = result[page.key];
      this.status.textContent = '';
      this.render();
    } catch (error) {
      if (this.page === page) this.status.textContent = error.message;
    }
  }

  async run(type, pending, fields = {}, local = false) {
    const page = this.page;
    if (!page || page.busy) return;
    page.busy = true;
    this.status.textContent = pending;
    this.body.inert = true;
    try {
      const message = {type, docId:page.docId, tabId:page.tabId, version:page.record?.version ?? null, ...fields};
      const result = await (local ? chrome.runtime.sendMessage(message) : this.s.requestModel(message));
      if (this.page !== page) return;
      if (result.error) throw new Error(result.error);
      page.record = result.record;
      if (!result.record) page.intent = '';
      this.status.textContent = '';
      this.render();
    } catch (error) {
      if (this.page === page) this.status.textContent = error.message;
    } finally {
      page.busy = false;
      if (this.page === page) this.body.inert = false;
    }
  }

  render() {
    const root = this.body;
    root.replaceChildren();
    root.inert = false;
    this.reader(root);
    if (this.page.record) {
      const clear = add(root, 'details', '', 'tool-clear');
      add(clear, 'summary', 'Clear saved readings…');
      add(clear, 'p', 'Delete the local results for this Docs tab? This cannot be undone.');
      button(clear, 'Delete readings', () => this.run('clearReadings', 'Clearing…', {}, true), 'small-btn secondary');
    }
    root.scrollTop = 0;
  }

  reader(root) {
    const { current, previous } = this.page.record || {};
    const page = this.page;
    add(root, 'p', 'A fresh reader sees only the active tab’s text, excluding pending suggestions. No title, instructions, files, intent or earlier conversations. The last two readings stay on this device.', 'report-meta');
    const label = add(root, 'label', 'What should a reader take away?');
    const intent = add(label, 'textarea', '');
    intent.rows = 3;
    intent.maxLength = 6000;
    intent.value = page.intent ?? current?.intent ?? previous?.intent ?? '';
    intent.placeholder = 'Optional. Who is this for, what should they understand, and what should they do?';
    intent.oninput = () => {
      page.intent = intent.value;
      if (compare) compare.disabled = !intent.value.trim();
    };
    add(root, 'p', current ? 'Compare sends your intent and the latest reading only. Test again reads the current draft from scratch.'
      : 'Your intent stays here until you choose Compare after the blind test.', 'report-meta');
    const actions = add(root, 'div', '', 'tool-actions');
    let compare;
    if (current) {
      compare = button(actions, 'Compare', () => this.run('compareIntent', 'Comparing with your intent…',
        {intent:intent.value.trim()}), 'small-btn');
      compare.disabled = !intent.value.trim();
    }
    button(actions, current ? 'Test again' : 'Run blind test', () =>
      this.run('blindRead', 'Reading without context…'), current ? 'small-btn secondary' : 'small-btn');
    if (current) {
      add(root, 'h3', 'Latest reading');
      showReading(root, current);
    }
    if (previous) {
      const old = add(root, 'details', '', 'past-review');
      add(old, 'summary', 'Previous reading');
      showReading(old, previous);
    }
  }
}
