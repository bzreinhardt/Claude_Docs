import { TK_BATCH, reconcileMarkers } from '../lib/tk.js';
import { attachmentKey } from '../lib/attachments.js';

const byId = id => document.getElementById(id);
const pollMs = 12000;
const kinds = {
  wording: 'Possible wording', supported: 'Possible fill · source found',
  question: 'Your call', research: 'Check the source'
};

function add(parent, tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

// Only an explicit click starts a session. Nothing is persisted, and a tab
// switch, configuration change, error or sidebar close ends automatic work.
export class TKPanel {
  constructor(sidebar) {
    this.s = sidebar;
    this.launch = byId('tk-open');
    this.dialog = byId('tk-dialog');
    this.auto = byId('tk-auto');
    this.scan = byId('tk-scan');
    this.suggest = byId('tk-suggest');
    this.list = byId('tk-list');
    this.launch.onclick = () => this.open();
    chrome.tabs.onActivated.addListener(() => this.reset());
    this.scan.onclick = () => this.run();
    this.suggest.onclick = () => this.run('batch');
    this.auto.onchange = () => {
      const page = this.page;
      page.automatic = this.auto.checked;
      clearTimeout(this.timer);
      if (page.automatic) this.run('watch');
      else {
        page.message = page.busy ? 'Stopping after the current request…' : 'Auto-suggest stopped.';
        this.update();
      }
    };
    const invalidate = () => {
      if (!this.page) return;
      this.begin();
      this.page.message = 'Settings changed. Scan again to use the new settings.';
      this.update();
      this.list.replaceChildren();
    };
    sidebar.instructionsInput.addEventListener('input', invalidate);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!this.page) return;
      if (area === 'sync' && (changes.writingMode || changes.claudeModel) ||
          area === 'local' && (changes.billingMode || changes.fableIncluded || changes[attachmentKey(this.page.docId)])) {
        invalidate();
      }
    });
  }

  reset() {
    clearTimeout(this.timer);
    this.page = null;
    this.dialog.close();
    this.list.replaceChildren();
    this.launch.classList.remove('watching');
    this.launch.textContent = '{tk}';
    this.launch.title = 'Find {tk} markers in this tab';
  }

  begin() {
    clearTimeout(this.timer);
    this.page = {
      docId: this.s.currentDocId, tabId: this.s.currentTabId,
      items: [], automatic: false, busy: false, message: ''
    };
  }

  open() {
    if (!this.page) this.begin();
    this.dialog.showModal();
    byId('tk-body').scrollTop = 0;
    if (this.page.failed) this.update();
    else if (!this.page.busy) this.run();
  }

  schedule(page) {
    clearTimeout(this.timer);
    if (!page.automatic || page !== this.page) return;
    this.timer = setTimeout(() => {
      if (page !== this.page || !page.automatic) return;
      if (document.hidden || this.s.views.main.classList.contains('hidden')) return this.schedule(page);
      this.run('watch');
    }, pollMs);
  }

  async read(page, silent) {
    const quotes = page.items.filter(item => item.answer?.fromDraft).map(item => item.answer.evidence);
    const result = await chrome.runtime.sendMessage({
      type:'scanTK', quotes, docId:page.docId, tabId:page.tabId, automatic:silent
    });
    if (result.error) throw new Error(result.error);
    page.items = reconcileMarkers(page.items, result.items);
    for (const item of page.items) {
      if (item.answer?.fromDraft && !result.present.includes(item.answer.evidence)) {
        delete item.answer;
        item.seen = false;
      }
    }
  }

  pending() {
    return this.page.items.filter(item => !item.answer && !item.skipped);
  }

  async run(action = 'scan', single = null) {
    const page = this.page;
    if (!page || page.busy) return;
    const watch = action === 'watch';
    clearTimeout(this.timer);
    page.busy = true;
    page.message = watch ? '' : 'Checking the active tab…';
    this.update();
    try {
      if (action === 'scan' || watch) await this.read(page, watch);
      if (page !== this.page || (watch && (!page.automatic || document.hidden))) return;
      // Wait for a new or changed context to survive two scans. Typing a TK
      // and then finishing the sentence should cost only one request.
      const items = single ? [single] : this.pending().filter(item => !watch || item.seen).slice(0, TK_BATCH);
      if (action !== 'scan' && items.length) {
        page.message = 'Considering ' + items.length + (items.length === 1 ? ' gap…' : ' gaps…');
        this.update();
        const targets = items.map(({id, start, marker, before, after}) => ({id, start, marker, before, after}));
        const result = await this.s.requestModel({
          type:'suggestTK', docId:page.docId, tabId:page.tabId, targets, automatic:watch,
          instructions:this.s.instructionsInput.value.trim() || null
        });
        if (page !== this.page) return;
        if (result.error) throw new Error(result.error);
        for (const {id, answer} of result.answers) {
          const item = page.items[id - 1];
          item.answer = answer;
          item.skipped = false;
        }
        // Read again before showing results, even if generation took minutes.
        try {
          await this.read(page, true);
        } catch (error) {
          page.items = [];
          throw error;
        }
      }
      page.message = '';
    } catch (error) {
      page.message = (page.automatic ? 'Auto-suggest stopped. ' : '') + error.message;
      page.automatic = false;
      page.failed = true;
    } finally {
      if (page === this.page) {
        page.busy = false;
        if (!page.message) page.failed = false;
        this.render();
        this.schedule(page);
      }
    }
  }

  update() {
    const {items, busy, message, automatic, failed} = this.page;
    const pending = this.pending().length;
    const ready = items.filter(i => i.answer && !i.skipped).length;
    const skipped = items.length - pending - ready;
    const billing = this.s.modelPicker.billing;
    const paid = billing.value === 'openrouter';
    const count = this.s.attachments.page?.count || 0;
    const critic = this.s.mode === 'critic';
    this.launch.textContent = '{tk}' + (automatic && busy && message ? ' …' : failed ? ' !' :
      items.length ? ' ' + (ready ? ready + '/' : '') + items.length : automatic ? ' •' : '');
    this.launch.classList.toggle('watching', automatic);
    this.launch.title = (automatic ? 'Auto-suggest on. ' : '') + (message || ready + ' ready. View TK suggestions.');
    byId('tk-count').textContent = items.length ? '· ' + items.length : '';
    byId('tk-route').textContent = this.s.modelSelect.selectedOptions[0]?.textContent + ' · ' +
      billing.selectedOptions[0].textContent + ' · ' + count + ' attached';
    byId('tk-help').textContent = (critic ? 'Critic gives questions and research leads. ' : 'Suggestions stay in the sidebar. ') +
      'Each request shares this tab’s draft, feedback instructions and checked files. Up to ' + TK_BATCH + ' gaps per request.';
    this.auto.disabled = paid || (busy && !automatic);
    this.auto.checked = automatic;
    this.scan.disabled = busy;
    this.suggest.disabled = busy || !pending;
    this.suggest.textContent = pending > TK_BATCH ? 'Suggest next ' + TK_BATCH :
      pending ? 'Suggest for ' + pending : 'Suggest';
    byId('tk-terms').textContent = paid ? 'Use a subscription to enable automatic suggestions.' :
      'Checks every 12 seconds while the sidebar is open. Uses your subscription for new or changed gaps. No paid retries. Switching tabs stops it.';
    const status = byId('tk-status');
    status.textContent = message || (!items.length ? 'No markers found. Try {tk}, {TK} or {tk: example}.' :
      ready + ' ready · ' + pending + ' remaining' + (skipped ? ' · ' + skipped + ' skipped' : '') +
      (automatic ? ' · Watching' : ''));
    status.classList.toggle('problem', !!failed && !busy);
    this.list.querySelectorAll('.tk-request').forEach(button => button.disabled = busy);
  }

  render() {
    // Preserve keyboard focus, text selections and open evidence when an
    // automatic scan finds no visible change.
    const signature = JSON.stringify(this.page.items, (key, value) => key === 'seen' ? undefined : value);
    if (signature === this.page.rendered) return this.update();
    this.page.rendered = signature;
    this.list.replaceChildren();
    for (const item of this.page.items) {
      const card = add(this.list, 'article', '', 'tk-item');
      const row = add(card, 'div', '', 'tk-row');
      add(row, 'span', '#' + item.id + ' · Paragraph ' + item.paragraph);
      const one = add(row, 'button', item.answer ? 'Try again' : 'Suggest', 'tool-link tk-request');
      one.onclick = () => this.run('single', item);
      const skip = add(row, 'button', item.skipped ? 'Restore' : 'Skip', 'tool-link tk-request');
      skip.onclick = () => {
        const current = this.page.items[item.id - 1];
        current.skipped = !current.skipped;
        this.render();
      };
      const excerpt = add(card, 'p', '', 'tk-excerpt');
      excerpt.append(item.before);
      add(excerpt, 'mark', item.marker);
      excerpt.append(item.after);
      if (item.skipped) {
        card.classList.add('skipped');
        one.hidden = true;
        continue;
      }
      const answer = item.answer;
      if (!answer) continue;
      add(card, 'h3', kinds[answer.kind]);
      if (answer.fill) add(card, 'p', answer.fill, 'tk-fill');
      add(card, 'p', answer.note, 'tk-note');
      if (answer.evidence) {
        const details = add(card, 'details', '');
        add(details, 'summary', 'Check passage · ' + answer.source);
        add(details, 'blockquote', answer.evidence);
      }
      const text = answer.fill || answer.note;
      card.append(this.s.coaching.tools({ label:item.marker, text }, false, false, () => {
        this.dialog.close();
        this.s.coaching.open(false);
        this.s.composeAbout(excerpt.textContent + '\n\n' + kinds[answer.kind] + '\n' + text, '');
      }));
    }
    this.update();
  }
}
