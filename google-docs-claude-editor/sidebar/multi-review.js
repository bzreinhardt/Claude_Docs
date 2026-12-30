import { modelProvider, REVIEWER_PERSONAS } from '../lib/claude-api.js';
import { validatePanel } from '../lib/multi-review.js';

const byId = id => document.getElementById(id);
const sectionTitles = {
  agreement: 'Where reviewers agree',
  disagreement: 'Where they disagree',
  unique: 'What one reviewer caught'
};

function add(parent, tag, text, className = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
}

// A separate picker keeps the author's normal chat model and billing intact.
export class MultiReview {
  constructor(sidebar) {
    this.sidebar = sidebar;
    this.button = byId('multi-review');
    this.setup = byId('review-setup');
    this.report = byId('review-report');
    this.body = byId('report-body');
    this.reopen = byId('reopen-report');
    this.selects = [...byId('reviewers').querySelectorAll('select')];
    this.lead = byId('panel-lead');
    this.form = this.setup.querySelector('form');
    this.button.onclick = () => this.open();
    this.reopen.onclick = () => this.report.showModal();
    this.setup.querySelector('button[type="button"]').onclick = () => this.setup.close();
    this.form.onchange = () => this.update();
    this.form.onsubmit = e => {
      e.preventDefault();
      this.start();
    };
  }

  reset() {
    this.setup.close();
    this.report.close();
    this.body.replaceChildren();
    this.reopen.classList.add('hidden');
  }

  open() {
    const s = this.sidebar;
    const picker = s.modelPicker;
    try {
      this.snapshot = s.attachments.snapshot(s.currentDocId);
    } catch (error) {
      s.chatStatus.textContent = error.message;
      return;
    }
    this.billing = picker.billing.value;
    this.model = picker.value;
    this.persona = s.personaSelect.value;
    this.labels = new Map([...s.modelSelect.options].map(o => [o.value, o.textContent]));
    const choices = [...this.labels.keys()];
    const defaults = [this.model];
    for (const provider of ['anthropic', 'openai', 'google']) {
      if (defaults.some(id => modelProvider(id) === provider)) continue;
      const id = choices.find(id => modelProvider(id) === provider && !id.startsWith('~'));
      if (id && defaults.length < 3) defaults.push(id);
    }
    this.selects.forEach((select, i) => {
      select.replaceChildren(...[...s.modelSelect.children].map(el => el.cloneNode(true)));
      if (i === 2) select.prepend(new Option('None', ''));
      select.value = defaults[i] || '';
    });
    this.lead.replaceChildren();
    const files = this.snapshot.count;
    const context = files ? `, ${files} checked attachment${files === 1 ? '' : 's'}` : '';
    byId('panel-context').textContent = `${REVIEWER_PERSONAS[this.persona].label} · Sidebar only. Each model independently reads the active tab${context}, feedback instructions and writing preferences. The comparison uses the reviews only.`;
    this.update();
    this.setup.showModal();
  }

  update() {
    const models = this.selects.map(s => s.value).filter(Boolean);
    const selected = this.lead.value;
    this.lead.replaceChildren(...models.map(id => new Option(this.labels.get(id), id)));
    if (models.includes(selected)) this.lead.value = selected;
    const billing = {
      openrouter: 'paid OpenRouter requests',
      subscription: 'subscription requests',
      preferred: 'subscription requests. Each paid retry requires approval'
    }[this.billing];
    byId('panel-cost').textContent = `${models.length} reviews + 1 comparison · Up to ${models.length + 1} ${billing}.`;
    const error = byId('panel-error');
    error.textContent = '';
    try {
      validatePanel(models, this.lead.value, this.billing, { models: this.sidebar.modelPicker.catalog });
    } catch (e) {
      error.textContent = e.message;
    }
    this.form.querySelector('button[type="submit"]').disabled = !!error.textContent;
    return error.textContent ? null : models;
  }

  async start() {
    const s = this.sidebar;
    const models = this.update();
    if (!models || !this.setup.open || this.button.disabled) return;
    if (this.billing !== s.modelPicker.billing.value || this.model !== s.modelPicker.value ||
        !s.attachments.isCurrent(s.currentDocId, this.snapshot.attachmentVersion)) {
      byId('panel-error').textContent = 'Settings or attachments changed. Reopen this dialog to check them.';
      return;
    }
    const version = s.documentVersion;
    const lead = this.lead.value;
    this.setup.close();
    this.button.disabled = s.getReviewBtn.disabled = s.getSuggestionsBtn.disabled = true;
    s.progressSection.classList.remove('hidden');
    s.updateProgress(5, 'Preparing independent reviews…');
    s.progressSection.scrollIntoView({ block: 'nearest' });
    try {
      const response = await s.requestModel({
        type: 'multiReview', models, lead, persona: this.persona,
        docId: s.currentDocId, tabId: s.currentTabId,
        instructions: s.instructionsInput.value.trim() || null
      });
      if (version !== s.documentVersion) return;
      if (response.error === 'auth_required') return s.showView('auth');
      if (response.error) throw new Error(response.error);
      this.render(response);
      this.reopen.classList.remove('hidden');
      if (!document.hidden && !document.querySelector('dialog[open]')) this.report.showModal();
    } catch (error) {
      if (version === s.documentVersion) s.showError(error.message);
    } finally {
      this.button.disabled = s.getReviewBtn.disabled = s.getSuggestionsBtn.disabled = false;
      s.progressSection.classList.add('hidden');
    }
  }

  render({ results, lead, comparison, notice }) {
    const root = this.body;
    root.replaceChildren();
    const byReviewer = id => this.labels.get(results.find(r => r.id === id).model);
    const completed = results.filter(r => r.review).length;
    add(root, 'p', `${REVIEWER_PERSONAS[this.persona].label} · ${completed} of ${results.length} reviews · Sidebar only`, 'report-meta');
    if (notice) add(root, 'p', notice, 'review-warning');
    for (const r of results.filter(r => r.error)) {
      add(root, 'p', byReviewer(r.id) + ' — ' + r.error, 'review-warning');
    }
    if (comparison) {
      add(root, 'p', 'Compared by ' + this.labels.get(lead), 'comparison-credit');
      for (const [key, label] of Object.entries(sectionTitles)) {
        const section = add(root, 'section', '', 'comparison-section');
        add(section, 'h3', label);
        if (!comparison[key].length) add(section, 'p', 'None identified.', 'report-meta');
        for (const {point, reviewers} of comparison[key]) {
          add(section, 'p', point);
          add(section, 'small', reviewers.map(id => id + ' · ' + byReviewer(id)).join('   /   '));
        }
      }
    }
    if (completed) add(root, 'h3', 'Individual reviews');
    for (const { id, review } of results) {
      if (!review) continue;
      const details = add(root, 'details', '', 'individual-review');
      add(details, 'summary', id + ' · ' + byReviewer(id));
      add(details, 'p', review.overall.summary);
      for (const [key, label] of [['strengths', 'What works'], ['improvements', 'What to revisit']]) {
        if (!review.overall[key].length) continue;
        add(details, 'h4', label);
        const list = add(details, 'ul', '');
        for (const point of review.overall[key]) {
          const li = add(list, 'li', point);
          if (key === 'improvements') this.sidebar.reviewTools.trackButton(li, point);
        }
      }
      for (const comment of review.comments) details.append(this.sidebar.createReviewCommentCard(comment));
      details.open = completed === 1;
    }
    root.scrollTop = 0;
  }
}
