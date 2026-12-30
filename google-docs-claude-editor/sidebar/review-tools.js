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

const statuses = {
  tracked: 'To check', new: 'New', open: 'Still open', partial: 'Partly addressed',
  addressed: 'Addressed', dismissed: 'Won’t change'
};

function showChanges(root, changes) {
  if (!changes) return;
  if (!changes.count) {
    add(root, 'p', 'Same draft, newly tracked feedback.', 'report-meta');
    return;
  }
  const details = add(root, 'details', '', 'past-review');
  add(details, 'summary', 'What changed · ' + changes.count + (changes.count === 1 ? ' section' : ' sections'));
  add(details, 'p', 'Paragraph differences since the last round. Up to 12 excerpts, 1,200 characters per side.', 'report-meta');
  for (const { before, after } of changes.excerpts) {
    if (before) {
      add(details, 'h4', 'Before');
      add(details, 'p', before, 'round-before');
    }
    if (after) {
      add(details, 'h4', 'Now');
      add(details, 'p', after, 'round-after');
    }
    if (!before && !after) add(details, 'p', 'Blank lines changed.');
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
    document.getElementById('rounds-open').onclick = () => this.open('rounds');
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
    this.title.textContent = kind === 'reader' ? 'Comprehension test' : 'Iterative review';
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
    if (type === 'reviewRound' && !this.s.attachments.isCurrent(page.docId, page.filesVersion)) {
      this.status.textContent = 'Attachments changed or haven’t finished loading. Reopen the report to check them.';
      return;
    }
    const previousOffset = this.body.scrollTop;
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
      if (type === 'reviewDecision') this.body.scrollTop = previousOffset;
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
    const reader = this.page.kind === 'reader';
    if (reader) this.reader(root);
    else this.rounds(root);
    if (this.page.record) {
      const clear = add(root, 'details', '', 'tool-clear');
      add(clear, 'summary', reader ? 'Clear saved readings…' : 'Clear rounds and decisions…');
      add(clear, 'p', reader ? 'Delete the local results for this Docs tab? This cannot be undone.'
        : 'Delete the saved draft, tracked feedback and decisions for this tab? This cannot be undone.');
      button(clear, reader ? 'Delete readings' : 'Delete rounds',
        () => this.run(reader ? 'clearReadings' : 'clearRounds', 'Clearing…', {}, true), 'small-btn secondary');
    }
    root.scrollTop = 0;
  }

  trackButton(parent, point, quote) {
    const { currentDocId: docId, currentTabId: tabId } = this.s;
    const key = recordKey('rounds', docId, tabId);
    const track = button(parent, 'Track', async () => {
      track.disabled = true;
      try {
        const record = (await chrome.storage.local.get(key))[key];
        if (!track.isConnected) return;
        const reply = await chrome.runtime.sendMessage({
          type: 'trackIssue', docId, tabId, point, quote, version: record?.version ?? null
        });
        if (reply.error) throw new Error(reply.error);
        track.textContent = 'Tracked in iterative review';
      } catch (error) {
        track.textContent = error.message;
        track.disabled = false;
      }
    }, 'tool-link track-point');
    track.title = 'Save this feedback locally to check in your next iterative review';
    track.addEventListener('click', event => event.stopPropagation());
  }

  rounds(root) {
    const record = this.page.record;
    const s = this.s;
    const round = record?.round || 0;
    const count = s.attachments.page?.count || 0;
    this.page.filesVersion = s.attachments.page?.version;
    add(root, 'p', 'Sidebar only. Checks the active tab without pending suggestions. Saves the latest draft, feedback and decisions locally.', 'report-meta');
    const context = add(root, 'details', '', 'round-context');
    add(context, 'summary', s.personaSelect.selectedOptions[0].textContent + ' · ' + count + ' attached · What gets sent?');
    add(context, 'p', 'The selected model sees the current draft, feedback instructions, checked attachments, earlier issues and excerpts of changed paragraphs. Declined points are included so the reviewer can skip them. No chat or comprehension results.', 'report-meta');
    const actions = add(root, 'div', '', 'tool-actions');
    button(actions, round ? 'Review revision' : 'Start first round', () =>
      this.run('reviewRound', round ? 'Checking the revision…' : 'Reading the draft…', {
        persona: s.personaSelect.value, instructions: s.instructionsInput.value.trim() || null
      }), 'small-btn');
    if (!record) {
      add(root, 'p', 'Start with a review here, or use Track on feedback from a single or multi-model review. After revising the draft, come back to see what changed.');
      return;
    }
    if (round) {
      add(root, 'h3', 'Round ' + round + ' · ' + record.persona);
      add(root, 'p', stamp(record), 'report-meta');
      add(root, 'p', record.summary, 'round-summary');
      showChanges(root, record.changes);
    }
    const groups = {};
    for (const issue of record.issues) {
      const key = issue.dismissed ? 'dismissed' : issue.status;
      (groups[key] ??= []).push(issue);
    }
    if (!record.issues.length) add(root, 'p', 'No concerns identified in this round.');
    for (const [key, label] of Object.entries(statuses)) {
      if (!groups[key]) continue;
      const details = add(root, 'details', '', 'round-group ' + key);
      details.open = key !== 'dismissed';
      add(details, 'summary', label + ' · ' + groups[key].length);
      for (const issue of groups[key]) this.issueCard(details, issue);
    }
    if (record.history?.length) {
      const history = add(root, 'details', '', 'past-review');
      add(history, 'summary', 'Earlier rounds');
      for (const old of record.history) {
        add(history, 'h4', 'Round ' + old.round);
        add(history, 'p', stamp(old), 'report-meta');
        add(history, 'p', old.summary);
        const list = add(history, 'ul', '');
        for (const item of old.issues) {
          add(list, 'li', statuses[item.dismissed ? 'dismissed' : item.status] + ' · ' + item.point);
        }
      }
    }
  }

  issueCard(root, issue) {
    const card = add(root, 'article', '', 'round-issue');
    if (issue.regression && !issue.dismissed) add(card, 'strong', 'Reopened after an earlier fix', 'regression');
    add(card, 'strong', issue.point);
    if (issue.reason) add(card, 'p', issue.reason);
    if (issue.quote) add(card, 'blockquote', issue.quote);
    if (issue.priorQuote && issue.priorQuote !== issue.quote) {
      const before = add(card, 'details', '');
      add(before, 'summary', 'Earlier passage');
      add(before, 'blockquote', issue.priorQuote);
    }
    const actions = add(card, 'div', '', 'round-actions');
    add(actions, 'span', issue.status === 'tracked' ? 'Next round' : 'Since round ' + issue.since, 'report-meta');
    button(actions, issue.dismissed ? 'Reopen' : 'Won’t change', () =>
      this.run('reviewDecision', 'Saving decision…', {issueId:issue.id, dismissed:!issue.dismissed}, true));
  }

  reader(root) {
    const { current, previous } = this.page.record || {};
    const page = this.page;
    add(root, 'p', 'A fresh reader sees only the active tab’s text, excluding pending suggestions. No title, instructions, files, intent or earlier conversations. Saves the last two readings locally.', 'report-meta');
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
