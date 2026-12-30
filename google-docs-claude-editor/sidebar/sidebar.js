// Sidebar UI Controller
import { conversationKey } from '../lib/chat-manager.js';
import { REVIEWER_PERSONAS } from '../lib/claude-api.js';
import { ModelPicker } from '../lib/model-picker.js';
import { confirmReplacement, rewriteCard } from './rewrites.js';
import { writingMode } from '../lib/writing.js';
import { TKPanel } from './tk-panel.js';
import { ReviewTools } from './review-tools.js';
import { MultiReview } from './multi-review.js';
import { Coaching } from './coaching.js';
import { AttachmentPanel } from './attachments.js';

export class SidebarController {
  constructor() {
    this.tabCheck = 0;
    this.documentVersion = 0;
    this.currentDocId = null;
    this.currentTabId = null;
    this.currentTabName = null;
    this.suggestions = [];
    this.isResizing = false;
    this.init();
  }

  async init() {
    this.bindElements();
    this.bindEvents();
    this.setupResizeHandler();
    await this.modelPicker.ready;
    await this.loadModelSelection();
    await this.checkCurrentTab();
  }

  bindElements() {
    // Views
    this.views = {
      notDocs: document.getElementById('not-docs-view'),
      main: document.getElementById('main-view'),
      error: document.getElementById('error-view'),
      auth: document.getElementById('auth-view')
    };

    // Elements
    this.docStatus = document.getElementById('doc-status');
    this.docTitle = document.querySelector('.doc-title');
    this.attachments = new AttachmentPanel();
    this.getSuggestionsBtn = document.getElementById('get-suggestions-btn');
    this.progressSection = document.getElementById('progress-section');
    this.progressFill = document.querySelector('.progress-fill');
    this.progressText = document.querySelector('.progress-text');
    this.suggestionsSection = document.getElementById('suggestions-section');
    this.suggestionsList = document.getElementById('suggestions-list');
    this.suggestionCount = document.getElementById('suggestion-count');
    this.noSuggestions = document.getElementById('no-suggestions');
    this.acceptAllBtn = document.getElementById('accept-all-btn');
    this.rejectAllBtn = document.getElementById('reject-all-btn');
    this.errorMessage = document.querySelector('.error-message');
    this.retryBtn = document.getElementById('retry-btn');
    this.authBtn = document.getElementById('auth-btn');
    this.settingsBtn = document.getElementById('settings-btn');

    // Panel elements
    this.suggestionsPanel = document.querySelector('.suggestions-panel');
    this.toggleSuggestionsBtn = document.getElementById('toggle-suggestions-btn');
    this.resizeHandle = document.getElementById('resize-handle');

    // Chat elements
    this.chatMessages = document.getElementById('chat-messages');
    this.chatWelcome = this.chatMessages.innerHTML;
    this.chatStatus = document.getElementById('chat-status');
    this.chatInput = document.getElementById('chat-input');
    this.sendBtn = document.getElementById('send-btn');
    this.clearChatBtn = document.getElementById('clear-chat-btn');
    this.modePicker = document.getElementById('writing-mode');
    this.sketchBtn = document.getElementById('sketch-btn');
    this.alternativesBtn = document.getElementById('alternatives');
    this.coaching = new Coaching(this);

    // Selection elements
    this.getSelectionBtn = document.getElementById('get-selection-btn');
    this.selectionPreview = document.getElementById('selection-preview');
    this.selectionHelp = document.getElementById('selection-help');
    this.selectionText = document.getElementById('selection-text');
    this.clearSelectionBtn = document.getElementById('clear-selection-btn');
    this.currentSelection = '';

    // Instructions elements
    this.toggleInstructionsBtn = document.getElementById('toggle-instructions-btn');
    this.instructionsContent = document.getElementById('instructions-content');
    this.instructionsInput = document.getElementById('instructions-input');

    // Model and persona selectors
    this.modelSelect = document.getElementById('model-select');
    this.modelPicker = new ModelPicker(this.modelSelect);
    this.personaSelect = document.getElementById('persona-select');

    // Review elements
    this.getReviewBtn = document.getElementById('get-review-btn');
    this.tk = new TKPanel(this);
    this.reviewTools = new ReviewTools(this);
    this.multiReview = new MultiReview(this);
    this.reviewSection = document.getElementById('review-section');
    this.reviewPersonaBadge = document.getElementById('review-persona-badge');
    this.reviewSummary = document.getElementById('review-summary');
    this.reviewStrengthsBlock = document.getElementById('review-strengths-block');
    this.reviewStrengths = document.getElementById('review-strengths');
    this.reviewImprovementsBlock = document.getElementById('review-improvements-block');
    this.reviewImprovements = document.getElementById('review-improvements');
    this.reviewComments = document.getElementById('review-comments');
    this.reviewCommentCount = document.getElementById('review-comment-count');
    this.clearReviewBtn = document.getElementById('clear-review-btn');

    // Comment reply elements
    this.checkRepliesBtn = document.getElementById('check-replies-btn');
    this.commentRepliesCount = document.getElementById('comment-replies-count');
    this.commentRepliesStatus = document.getElementById('comment-replies-status');
    this.commentRepliesHint = this.commentRepliesStatus.textContent;
    this.commentThreads = document.getElementById('comment-threads');
    this.replyAllBtn = document.getElementById('reply-all-btn');

    // Persona options
    Object.entries(REVIEWER_PERSONAS).forEach(([key, persona]) => {
      const option = document.createElement('option');
      option.value = key;
      option.textContent = persona.label;
      this.personaSelect.appendChild(option);
    });
  }

  async loadModelSelection() {
    const { claudeModel, writingMode } = await chrome.storage.sync.get(['claudeModel', 'writingMode']);
    this.setWritingMode(writingMode);
    this.modelPicker.value = claudeModel;
  }

  setWritingMode(mode) {
    this.mode = this.modePicker.value = this.views.main.dataset.mode = writingMode(mode);
    this.modePicker.title = {
      coach: 'Examples on request. No edits to the draft.',
      editor: 'Suggest edits in Docs or apply a preview.',
      critic: 'Questions and feedback only.'
    }[this.mode];
    document.getElementById('direct-rewrite').close('cancel');
    this.setSketch(false);
    if (this.refineId) this.clearSelection();
    if (this.history && !this.sendBtn.disabled) this.renderHistory(this.history);
  }

  setSketch(on) {
    this.sketching = on;
    this.sketchBtn.setAttribute('aria-pressed', String(on));
    this.sketchBtn.textContent = on ? 'Sketch ×' : 'Sketch';
    document.getElementById('compose-hint').textContent = on ? 'Start with the approach only'
      : this.mode === 'critic' ? 'Feedback only' : 'Select a passage in Docs to discuss it';
    this.chatInput.placeholder = on ? 'What do you want to say?' : 'Ask about this draft…';
    this.alternativesBtn.hidden = on || !!this.refineId;
    document.getElementById('rewrite-selection').hidden = on || !!this.refineId;
  }

  composeAbout(text, instruction) {
    this.clearSelection();
    this.setSketch(false);
    const start = [this.chatInput.value.trim(), instruction].filter(Boolean).join('\n');
    this.chatInput.value = start + '\n\nReference for discussion:\n' + text;
    this.chatInput.focus();
    this.chatInput.setSelectionRange(start.length, start.length);
    this.chatInput.scrollTop = 0;
    this.autoResizeInput();
  }

  bindEvents() {
    this.getSuggestionsBtn.addEventListener('click', () => this.getSuggestions());
    this.acceptAllBtn.addEventListener('click', () => this.acceptAll());
    this.rejectAllBtn.addEventListener('click', () => this.rejectAll());
    this.retryBtn.addEventListener('click', () => this.checkCurrentTab());
    this.authBtn.addEventListener('click', () => this.authenticate());
    this.settingsBtn.addEventListener('click', () => this.openOptions());

    // Panel toggle
    this.toggleSuggestionsBtn.addEventListener('click', () => this.toggleSuggestions());

    this.modePicker.onchange = async () => {
      const mode = this.modePicker.value;
      try {
        await chrome.storage.sync.set({ writingMode: mode });
        if (this.mode !== mode) this.setWritingMode(mode);
      } catch {
        this.modePicker.value = this.mode;
        this.chatStatus.textContent = 'Couldn’t save writing mode.';
      }
    };
    this.sketchBtn.onclick = () => {
      this.coaching.open(false);
      if (this.refineId) this.clearSelection();
      this.setSketch(!this.sketching);
      this.chatInput.focus();
    };
    this.alternativesBtn.onclick = () => {
      if (this.currentSelection) this.sendMessage({ task: 'alternatives' });
    };

    // Chat events
    this.sendBtn.addEventListener('click', () => this.sendMessage());
    this.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.sendMessage();
      }
    });
    this.chatInput.addEventListener('input', () => {
      this.selectionHelp.classList.add('hidden');
      this.autoResizeInput();
    });
    this.clearChatBtn.addEventListener('click', () => this.clearChat());

    // Selection events
    this.getSelectionBtn.addEventListener('click', () => {
      this.coaching.open(false);
      this.clearSelection();
      this.watchSelection(true);
    });
    this.chatInput.addEventListener('paste', event => {
      if (this.selectionHelp.classList.contains('hidden')) return;
      const passage = event.clipboardData?.getData('text/plain')?.trim();
      if (passage) {
        event.preventDefault();
        this.useSelection(passage);
      }
    });
    this.clearSelectionBtn.addEventListener('click', () => this.clearSelection());
    document.getElementById('rewrite-selection').onclick = () => {
      if (!this.currentSelection) return;
      if (!this.chatInput.value.trim()) this.chatInput.value = 'Rewrite this passage for clarity.';
      this.chatInput.focus();
      this.chatInput.select();
      this.autoResizeInput();
    };

    // Instructions events
    this.toggleInstructionsBtn.addEventListener('click', () => this.toggleInstructions());
    this.instructionsInput.addEventListener('input', () => this.saveInstructions());

    // Model selection — saved to sync storage so the service worker picks it up
    this.modelSelect.addEventListener('change', () => {
      chrome.storage.sync.set({ claudeModel: this.modelSelect.value });
    });

    // Another window may have continued or cleared this chat.
    chrome.storage.onChanged.addListener((changes, namespace) => {
      if (namespace === 'sync' && changes.writingMode) this.setWritingMode(changes.writingMode.newValue);
      if (namespace === 'local' && this.currentDocId && !this.sendBtn.disabled) {
        const key = conversationKey(this.currentDocId, this.currentTabId);
        const change = changes[`chat:${key}`];
        if (change) this.renderHistory(change.newValue || []);
      }
    });

    // Review events
    this.getReviewBtn.addEventListener('click', () => this.getReview());
    this.clearReviewBtn.addEventListener('click', () => this.clearReview());

    // Comment replies
    this.checkRepliesBtn.addEventListener('click', () => this.checkCommentReplies());
    this.replyAllBtn.addEventListener('click', () => this.postReplies(this.pendingAIThreads()));

    // Listen for messages from background and content script
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === 'progress') {
        this.updateProgress(message.progress, message.text);
      }
      if (message.type === 'highlightClicked') {
        this.scrollToMatchingSuggestion(message.text);
      }
    });

    // Listen for tab changes
    chrome.tabs.onActivated.addListener(() => this.checkCurrentTab());
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (changeInfo.url || (changeInfo.status === 'complete' && tabId === this.browserTabId)) {
        this.checkCurrentTab();
      }
    });
  }

  setupResizeHandler() {
    let startY = 0;
    let startHeight = 0;

    const onMouseMove = (e) => {
      if (!this.isResizing) return;

      const delta = e.clientY - startY;
      const newHeight = Math.max(60, Math.min(startHeight + delta, window.innerHeight * 0.7));
      this.suggestionsPanel.style.flex = `0 1 ${newHeight}px`;
    };

    const onMouseUp = () => {
      this.isResizing = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    this.resizeHandle.addEventListener('mousedown', (e) => {
      this.isResizing = true;
      startY = e.clientY;
      startHeight = this.suggestionsPanel.offsetHeight;
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
      document.body.style.cursor = 'ns-resize';
      document.body.style.userSelect = 'none';
    });
  }

  async checkCurrentTab() {
    const check = ++this.tabCheck;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (check !== this.tabCheck) return;
      const changedTab = this.browserTabId !== tab?.id;
      this.browserTabId = tab?.id;

      // Extract document ID from URL
      const match = tab?.url?.match(/^https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/);
      if (!match) {
        this.stopSelection();
        document.getElementById('paid-retry').close('cancel');
        document.getElementById('direct-rewrite').close('cancel');
        this.attachments.setDocument(null);
        this.multiReview.reset();
        this.reviewTools.reset();
        this.tk.reset();
        this.currentDocId = null;
        this.documentVersion++;
        this.showView('notDocs');
        return;
      }

      const newDocId = match[1];
      this.attachments.setDocument(newDocId);

      // Extract tab ID from URL query parameter (e.g., ?tab=t.0)
      const url = new URL(tab.url);
      const newTabId = url.searchParams.get('tab') || null;

      // Reset only the view. A document's saved chat survives navigation.
      const changedDocument = conversationKey(newDocId, newTabId) !== conversationKey(this.currentDocId, this.currentTabId);
      if (changedTab || changedDocument) this.stopSelection();
      if (changedDocument) {
        document.getElementById('paid-retry').close('cancel');
        document.getElementById('direct-rewrite').close('cancel');
        this.documentVersion++;
        this.currentDocId = newDocId;
        this.currentTabId = newTabId;
        this.currentTabName = null;
        this.history = [];
        this.setSketch(false);
        this.coaching.setDocument(newDocId);
        this.chatInput.value = '';
        this.autoResizeInput();
        this.chatMessages.innerHTML = '';
        this.chatStatus.textContent = 'Loading chat…';
        this.suggestions = [];
        this.suggestionCount.textContent = '';
        this.suggestionsSection.classList.add('hidden');
        this.suggestionsList.replaceChildren();
        this.noSuggestions.classList.add('hidden');
        this.clearReview();
        this.multiReview.reset();
        this.reviewTools.reset();
        this.tk.reset();
        this.resetCommentReplies();
        this.suggestionsPanel.querySelector('.panel-content').scrollTop = 0;
        this.instructionsInput.value = '';
        this.loadChatHistory();
        this.loadInstructions().catch(error => console.error('Could not load instructions:', error));
      }

      this.watchSelection();

      // Try to get tab name from content script
      try {
        const response = await chrome.tabs.sendMessage(tab.id, { type: 'getDocumentInfo' });
        if (check !== this.tabCheck) return;
        if (response?.tabName) {
          this.currentTabName = response.tabName;
        }
      } catch (e) {
        // Content script might not be ready
      }
      if (check !== this.tabCheck) return;

      // Update display
      let titleText = tab.title.replace(' - Google Docs', '');
      if (this.currentTabName) {
        titleText += ` (${this.currentTabName})`;
      } else if (this.currentTabId) {
        titleText += ` (Tab)`;
      }
      this.docTitle.textContent = titleText;
      this.docStatus.textContent = this.currentTabId ? `Tab: ${this.currentTabId}` : 'Document detected';

      if (check === this.tabCheck) this.showView('main');
    } catch (error) {
      if (check !== this.tabCheck) return;
      console.error('Error checking tab:', error);
      this.showError('Failed to detect document');
    }
  }

  showView(viewName) {
    Object.values(this.views).forEach(view => view.classList.add('hidden'));
    if (this.views[viewName]) {
      this.views[viewName].classList.remove('hidden');
    }
  }

  toggleSuggestions() {
    this.suggestionsPanel.classList.toggle('collapsed');
  }

  async requestModel(message) {
    const version = this.documentVersion;
    const reader = message.type === 'blindRead' || message.type === 'compareIntent';
    const { attachmentVersion, count } = reader ? { count: 0 } : this.attachments.snapshot(message.docId);
    const requestId = crypto.randomUUID();
    const model = this.modelPicker.value;
    const billingMode = this.modelPicker.billing.value;
    const dialog = document.getElementById('paid-retry');
    const stillCurrent = () => version === this.documentVersion &&
      (reader || this.attachments.isCurrent(message.docId, attachmentVersion)) &&
      model === this.modelPicker.value && this.modelPicker.billing.value === 'preferred';
    // Only the window that started this particular action may authorize it.
    const panel = message.type === 'multiReview';
    const approve = (event, sender, respond) => {
      if (panel && event.type === 'panelProgress' && event.requestId === requestId && version === this.documentVersion) {
        this.updateProgress(event.progress, event.text);
        return;
      }
      if (event.type !== 'confirmOpenRouter' || event.requestId !== requestId) return;
      const comparison = panel && event.phase === 'comparison';
      const allowed = panel
        ? (comparison ? event.model === message.lead : event.phase === 'review' && message.models.includes(event.model))
        : event.model === model;
      if (!stillCurrent() || !allowed || dialog.open || document.hidden) {
        respond({ approved: false });
        return;
      }
      const action = {
        suggestTK: 'TK request',
        reviewRound: 'iterative review, including prior feedback and changed excerpts,',
        blindRead: 'blind test with the active tab’s text only',
        compareIntent: 'comparison with your intent and the saved reading only',
        multiReview: comparison ? 'comparison of the completed reviews' : 'independent review',
        getReview: 'review', getSuggestions: 'edit request',
        replyToCommentThread: 'comment reply', sendChatMessage: 'chat message'
      }[message.type];
      const attached = count ? `, including ${count} attachment${count > 1 ? 's' : ''},` : '';
      const label = panel ? this.multiReview.labels.get(event.model) : this.modelSelect.selectedOptions[0].textContent;
      const context = comparison || reader ? '' : ' and its document context' + attached;
      document.getElementById('paid-retry-detail').textContent =
        `Send this ${action}${context} to ${label} through OpenRouter? This uses paid credits for one request.`;
      dialog.returnValue = 'cancel';
      const timer = setTimeout(() => dialog.close('cancel'), 25000);
      dialog.addEventListener('close', () => {
        clearTimeout(timer);
        respond({ approved: dialog.returnValue === 'approve' && stillCurrent() });
      }, { once: true });
      dialog.showModal();
      return true;
    };
    if (panel || billingMode === 'preferred') chrome.runtime.onMessage.addListener(approve);
    try {
      return await chrome.runtime.sendMessage({ ...message, requestId, model, billingMode, attachmentVersion, writingMode: this.mode });
    } finally {
      if (panel || billingMode === 'preferred') chrome.runtime.onMessage.removeListener(approve);
    }
  }

  async getSuggestions() {
    const version = this.documentVersion;
    try {
      this.getSuggestionsBtn.disabled = true;
      this.multiReview.button.disabled = this.getReviewBtn.disabled = true;
      this.progressSection.classList.remove('hidden');
      this.suggestionsSection.classList.add('hidden');
      this.noSuggestions.classList.add('hidden');
      this.updateProgress(10, 'Authenticating with Google...');

      // Request suggestions from background service worker
      const response = await this.requestModel({
        type: 'getSuggestions',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        instructions: this.instructionsInput.value.trim() || null
      });

      if (version !== this.documentVersion) return;
      if (response.error) {
        if (response.error === 'auth_required') {
          this.showView('auth');
          return;
        }
        throw new Error(response.error);
      }

      this.suggestions = response.suggestions || [];
      this.displaySuggestions();
      this.showDocWriteNotice(response.docWrite);
      this.showEditsOverview(response.overview);
    } catch (error) {
      if (version !== this.documentVersion) return;
      console.error('Error getting suggestions:', error);
      this.showError(error.message);
    } finally {
      this.getSuggestionsBtn.disabled = false;
      this.multiReview.button.disabled = this.getReviewBtn.disabled = false;
      this.progressSection.classList.add('hidden');
    }
  }

  updateProgress(percent, text) {
    this.progressFill.style.width = `${percent}%`;
    this.progressText.textContent = text;
  }

  // Review methods

  async getReview() {
    const version = this.documentVersion;
    try {
      this.multiReview.button.disabled = this.getReviewBtn.disabled = true;
      this.getSuggestionsBtn.disabled = true;
      this.progressSection.classList.remove('hidden');
      this.reviewSection.classList.add('hidden');
      this.updateProgress(10, 'Starting review...');

      const persona = this.personaSelect.value || 'balanced';

      const response = await this.requestModel({
        type: 'getReview',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        persona,
        instructions: this.instructionsInput.value.trim() || null
      });

      if (version !== this.documentVersion) return;
      if (response.error) {
        if (response.error === 'auth_required') {
          this.showView('auth');
          return;
        }
        throw new Error(response.error);
      }

      this.displayReview(response.review, persona);
    } catch (error) {
      if (version !== this.documentVersion) return;
      console.error('Error getting review:', error);
      this.showError(error.message);
    } finally {
      this.multiReview.button.disabled = this.getReviewBtn.disabled = false;
      this.getSuggestionsBtn.disabled = false;
      this.progressSection.classList.add('hidden');
    }
  }

  displayReview(review, personaKey) {
    const personaLabel = REVIEWER_PERSONAS[personaKey]?.label || 'Reviewer';
    this.reviewPersonaBadge.textContent = `Review by: ${personaLabel}`;
    this.reviewSummary.textContent = review.overall.summary || '';

    // Strengths
    this.reviewStrengths.innerHTML = '';
    review.overall.strengths.forEach(s => {
      const li = document.createElement('li');
      li.textContent = s;
      this.reviewStrengths.appendChild(li);
    });
    this.reviewStrengthsBlock.classList.toggle('hidden', review.overall.strengths.length === 0);

    // Improvements
    this.reviewImprovements.innerHTML = '';
    review.overall.improvements.forEach(s => {
      const li = document.createElement('li');
      li.textContent = s;
      this.reviewTools.trackButton(li, s);
      this.reviewImprovements.appendChild(li);
    });
    this.reviewImprovementsBlock.classList.toggle('hidden', review.overall.improvements.length === 0);

    // Margin comments
    this.reviewComments.innerHTML = '';
    this.reviewCommentCount.textContent = review.comments.length ? `(${review.comments.length})` : '';
    review.comments.forEach(comment => {
      this.reviewComments.appendChild(this.createReviewCommentCard(comment));
    });

    const posted = review.comments.filter(c => c.posted).length;
    this.reviewSection.querySelector('.review-comments-hint').textContent =
      posted === review.comments.length ? 'Also added as comments in your doc'
        : posted + ' posted. Check the sidebar for comments that could not be safely placed.';
    this.reviewSection.classList.remove('hidden');
    this.reviewSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  createReviewCommentCard(comment) {
    const kindMeta = {
      praise: { emoji: '👏', label: 'Praise' },
      question: { emoji: '❓', label: 'Question' },
      confusion: { emoji: '🌀', label: 'Confusion' },
      suggestion: { emoji: '💡', label: 'Suggestion' },
      pushback: { emoji: '⚔️', label: 'Pushback' }
    };
    const meta = kindMeta[comment.kind] || kindMeta.suggestion;

    const card = document.createElement('div');
    card.className = `review-comment-card kind-${comment.kind}`;

    const quoteHtml = comment.quote
      ? `<div class="review-comment-quote">"${this.escapeHtml(comment.quote)}"</div>`
      : '';

    card.innerHTML = `
      <div class="review-comment-header">
        <span class="review-kind-badge kind-${comment.kind}">${meta.emoji} ${meta.label}</span>
        ${comment.posted === false && comment.quote ? '<span class="review-not-posted" title="Could not anchor this comment in the doc">sidebar only</span>' : ''}
      </div>
      ${quoteHtml}
      <div class="review-comment-text">${this.escapeHtml(comment.comment)}</div>
    `;

    if (comment.kind !== 'praise') {
      this.reviewTools.trackButton(card, comment.comment, comment.quote);
    }

    // Click anywhere on the card to jump to that passage in the doc
    if (comment.quote) {
      card.classList.add('jumpable');
      card.title = 'Click to jump to this text in the document';
      card.addEventListener('click', () => this.jumpToText(comment.quote));
    }

    return card;
  }

  resetCommentReplies() {
    this.pendingThreads = [];
    this.commentThreads.replaceChildren();
    this.setRepliesStatus(this.commentRepliesHint);
    this.commentRepliesCount.classList.add('hidden');
    this.replyAllBtn.classList.add('hidden');
    this.checkRepliesBtn.disabled = false;
    this.checkRepliesBtn.textContent = 'Check';
  }

  async checkCommentReplies() {
    if (!this.currentDocId || this.checkRepliesBtn.disabled) return;
    const version = this.documentVersion;
    this.resetCommentReplies();
    this.checkRepliesBtn.disabled = true;
    this.checkRepliesBtn.textContent = 'Checking…';

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'getCommentThreads',
        docId: this.currentDocId
      });
      if (version !== this.documentVersion) return;
      if (response.error) throw new Error(response.error);

      for (const thread of response.threads) {
        const card = this.createThreadCard(thread);
        this.pendingThreads.push({ thread, card });
        this.commentThreads.appendChild(card);
      }
      this.updateReplyControls();
      this.setRepliesStatus(this.pendingThreads.length
        ? 'Replies post directly to the doc. Choose your own threads one at a time.'
        : 'No new replies to your comments or AI comments.');
      if (this.pendingThreads.length) {
        this.checkRepliesBtn.closest('.comment-replies-section').scrollIntoView({ block: 'start' });
      }
    } catch (error) {
      if (version !== this.documentVersion) return;
      this.setRepliesStatus(`Couldn't check comments: ${error.message}`, 'error');
    } finally {
      if (version === this.documentVersion) {
        this.checkRepliesBtn.disabled = false;
        this.checkRepliesBtn.textContent = 'Check';
      }
    }
  }

  pendingAIThreads() {
    return this.pendingThreads.filter(({ thread }) => !thread.personal);
  }

  updateReplyControls() {
    const count = this.pendingThreads.length;
    this.commentRepliesCount.textContent = count;
    this.commentRepliesCount.classList.toggle('hidden', count === 0);
    const aiCount = this.pendingAIThreads().length;
    this.replyAllBtn.classList.toggle('hidden', aiCount < 2);
    this.replyAllBtn.textContent = `Reply to all AI threads (${aiCount})`;
    this.replyAllBtn.disabled = false;
    this.checkRepliesBtn.disabled = false;
    for (const { card } of this.pendingThreads) card.querySelector('.reply-btn').disabled = false;
  }

  createThreadCard(thread) {
    const card = document.createElement('div');
    card.className = 'comment-thread-card';
    card.dataset.threadId = thread.id;

    const last = thread.lastPost;
    const quoteHtml = thread.quote
      ? `<div class="comment-thread-quote">"${this.escapeHtml(thread.quote)}"</div>`
      : '';

    card.innerHTML = `
      ${quoteHtml}
      <div class="comment-thread-opening">
        <strong>${thread.personal ? 'Your comment' : 'AI thread'}</strong>
        ${this.escapeHtml(thread.posts[0].content)}
      </div>
      <div class="comment-thread-reply">
        <span class="comment-thread-author">${this.escapeHtml(last.author)}</span>
        <span class="comment-thread-text">${this.escapeHtml(last.content)}</span>
      </div>
      <div class="comment-thread-actions">
        <button class="small-btn reply-btn">Post AI reply</button>
        ${thread.quote ? '<button class="small-btn secondary jump-btn">Show in doc</button>' : ''}
      </div>
      <div class="comment-thread-result hidden" role="status"></div>
    `;

    card.querySelector('.reply-btn').addEventListener('click', () => this.postReplies([{ thread, card }]));
    card.querySelector('.jump-btn')?.addEventListener('click', () => this.jumpToText(thread.quote));
    return card;
  }

  async postReplies(entries) {
    if (!entries.length || this.checkRepliesBtn.disabled) return;
    const version = this.documentVersion;
    this.checkRepliesBtn.disabled = true;
    this.replyAllBtn.disabled = true;
    for (const { card } of this.pendingThreads) card.querySelector('.reply-btn').disabled = true;

    // Serialize writes. If the sidebar switches documents, never send a
    // remaining thread using the new document's ID or instructions.
    let posted = 0;
    for (const { thread, card } of entries) {
      const btn = card.querySelector('.reply-btn');
      const result = card.querySelector('.comment-thread-result');
      btn.textContent = 'Writing…';
      result.classList.add('hidden');
      try {
        const response = await this.requestModel({
          type: 'replyToCommentThread',
          docId: this.currentDocId,
          threadId: thread.id,
          target: {
            lastPostId: thread.lastPost.id,
            modifiedTime: thread.modifiedTime,
            personal: thread.personal
          },
          tabId: this.currentTabId,
          persona: this.personaSelect.value,
          instructions: this.instructionsInput.value.trim() || null
        });
        if (version !== this.documentVersion) return;
        if (response.error) throw new Error(response.error);

        card.classList.add('replied');
        result.textContent = response.reply;
        result.classList.remove('error');
        btn.textContent = 'Posted to doc';
        this.pendingThreads = this.pendingThreads.filter(entry => entry.card !== card);
        posted++;
      } catch (error) {
        if (version !== this.documentVersion) return;
        result.textContent = `Couldn't reply: ${error.message}`;
        result.classList.add('error');
        btn.textContent = 'Retry';
      }
      result.classList.remove('hidden');
    }
    this.updateReplyControls();
    this.setRepliesStatus(
      entries.length === 1 && posted === 1 ? 'AI reply posted to the doc.'
        : `Posted ${posted} of ${entries.length} replies to the doc.`,
      posted === entries.length ? 'ok' : 'error'
    );
  }

  setRepliesStatus(text, state) {
    this.commentRepliesStatus.textContent = text;
    this.commentRepliesStatus.className = `comment-replies-status ${state || ''}`.trim();
  }

  async jumpToText(text) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        await chrome.tabs.sendMessage(tab.id, { type: 'scrollToText', text });
      }
    } catch (error) {
      console.error('Error jumping to text:', error);
    }
  }

  clearReview() {
    this.reviewSection.classList.add('hidden');
    this.reviewComments.innerHTML = '';
  }

  displaySuggestions() {
    if (this.suggestions.length === 0) {
      this.noSuggestions.querySelector('p').textContent = 'No suggestions.';
      this.noSuggestions.classList.remove('hidden');
      return;
    }

    this.suggestionsSection.classList.remove('hidden');
    this.suggestionCount.textContent = `(${this.suggestions.length})`;
    this.suggestionsList.innerHTML = '';

    this.suggestions.forEach((suggestion, index) => {
      const card = this.createSuggestionCard(suggestion, index);
      this.suggestionsList.appendChild(card);
    });
  }

  /**
   * Show how the suggestions were written into the doc (native suggested
   * edits vs. highlight fallback) and surface any write failures, so API
   * errors don't disappear silently into the service worker console.
   */
  showDocWriteNotice(docWrite) {
    let notice = document.getElementById('doc-write-notice');
    if (!notice) {
      notice = document.createElement('div');
      notice.id = 'doc-write-notice';
      notice.className = 'doc-write-notice';
      this.suggestionsSection.insertBefore(notice, this.suggestionsSection.firstChild);
    }

    if (!docWrite || (!this.suggestions.length && !docWrite.skipped)) {
      notice.classList.add('hidden');
      return;
    }

    const failed = (docWrite.editsFailed || 0) + (docWrite.commentsFailed || 0);
    const parts = [];
    let level = 'info';

    if (docWrite.skipped) {
      level = 'warning';
      parts.push(docWrite.skipped + ' skipped because the passage was missing, ambiguous or overlapped another edit.');
    }
    if (docWrite.suggested > 0) {
      parts.push(`${docWrite.suggested} edit${docWrite.suggested === 1 ? '' : 's'} added as suggested edits in the doc.`);
    } else if (docWrite.highlighted > 0) {
      parts.push(`${docWrite.highlighted} edit${docWrite.highlighted === 1 ? '' : 's'} marked with highlights and comments. Native Google Docs suggestions need the Docs API Developer Preview, which isn't enabled for your Google account/project.`);
    }
    if (docWrite.commentsPosted > 0 && docWrite.suggested === 0 && docWrite.highlighted === 0) {
      parts.push(`${docWrite.commentsPosted} comment${docWrite.commentsPosted === 1 ? '' : 's'} posted to the doc.`);
    }
    if (failed > 0) {
      level = 'warning';
      parts.push(`${failed} item${failed === 1 ? '' : 's'} could not be written to the doc${docWrite.firstError ? `: ${docWrite.firstError}` : '.'}`);
    }
    if (parts.length === 0) {
      level = 'warning';
      parts.push('Nothing was written to the doc — check the extension service worker console for errors.');
    }

    if (!this.suggestions.length) {
      this.noSuggestions.querySelector('p').textContent = parts.join(' ');
      return;
    }
    notice.textContent = parts.join(' ');
    notice.classList.remove('hidden', 'info', 'warning');
    notice.classList.add(level);
  }

  /**
   * Show the overall assessment above the suggestion list (it's also
   * posted as a comment at the top of the doc).
   */
  showEditsOverview(overview) {
    let el = document.getElementById('edits-overview');
    if (!el) {
      el = document.createElement('div');
      el.id = 'edits-overview';
      el.className = 'edits-overview';
      const notice = document.getElementById('doc-write-notice');
      this.suggestionsSection.insertBefore(el, notice ? notice.nextSibling : this.suggestionsSection.firstChild);
    }

    if (!overview) {
      el.classList.add('hidden');
      return;
    }

    el.innerHTML = `<div class="edits-overview-label">🤖 Overall feedback</div>`;
    const body = document.createElement('div');
    body.className = 'edits-overview-body';
    body.textContent = overview;
    el.appendChild(body);
    el.classList.remove('hidden');
  }

  createSuggestionCard(suggestion, index) {
    const card = document.createElement('div');
    card.className = 'suggestion-card';
    card.dataset.index = index;
    card.dataset.id = suggestion.id;

    const isFeedback = suggestion.type === 'comment_only';
    if (isFeedback) card.classList.add('feedback-card');
    const typeClass = suggestion.category?.toLowerCase() || '';
    const priorityClass = suggestion.priority?.toLowerCase() || 'medium';

    // Feedback-only items have nothing to accept or reject in the doc
    const actionsHtml = isFeedback
      ? `<button class="small-btn discuss-btn">Discuss</button>
         <button class="small-btn dismiss-btn secondary" title="Dismiss this feedback">Dismiss</button>`
      : `<button class="small-btn accept-btn">Accept</button>
         <button class="small-btn reject-btn">Reject</button>
         <button class="small-btn discuss-btn">Discuss</button>
         <button class="small-btn dismiss-btn secondary" title="Dismiss without changing the document">Dismiss</button>`;

    card.innerHTML = `
      <div class="suggestion-header">
        <span class="suggestion-type ${typeClass}">${isFeedback ? '💬 feedback' : (suggestion.category || suggestion.type)}</span>
        <span class="suggestion-priority ${priorityClass}">${suggestion.priority || ''}</span>
      </div>
      <div class="suggestion-content">
        ${suggestion.original_text ? `<div class="suggestion-original">${this.escapeHtml(suggestion.original_text)}</div>` : ''}
        ${suggestion.suggested_text ? `<div class="suggestion-replacement">${this.escapeHtml(suggestion.suggested_text)}</div>` : ''}
      </div>
      <div class="suggestion-explanation">${this.escapeHtml(suggestion.explanation)}</div>
      <div class="suggestion-actions">${actionsHtml}</div>
    `;

    // Click on card body to jump to text in document
    card.querySelector('.suggestion-content').addEventListener('click', () => this.jumpToSuggestion(index));
    card.querySelector('.suggestion-content').style.cursor = 'pointer';
    card.querySelector('.suggestion-content').title = 'Click to jump to this text in the document';

    // Bind action buttons
    card.querySelector('.accept-btn')?.addEventListener('click', () => this.acceptSuggestion(index));
    card.querySelector('.reject-btn')?.addEventListener('click', () => this.rejectSuggestion(index));
    card.querySelector('.discuss-btn').addEventListener('click', () => this.discussSuggestion(index));
    card.querySelector('.dismiss-btn').addEventListener('click', () => this.dismissSuggestion(index));

    return card;
  }

  escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  async acceptSuggestion(index) {
    const suggestion = this.suggestions[index];
    const card = this.suggestionsList.querySelector(`[data-index="${index}"]`);

    try {
      card.classList.add('accepted');
      card.querySelector('.suggestion-actions').innerHTML = '<span style="color: #4caf50;">Accepted</span>';

      // Send accept request to background
      const response = await chrome.runtime.sendMessage({
        type: 'acceptSuggestion',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        suggestion: suggestion
      });

      if (response.error) {
        throw new Error(response.error);
      }

      if (response.manualAction) {
        // Programmatic accept isn't available for this account —
        // the suggestion is live in the doc, point the user at its ✓ button
        card.classList.remove('accepted');
        card.classList.add('modified');
        card.querySelector('.suggestion-actions').innerHTML =
          '<span class="modified-label">Click ✓ on this suggestion in the doc to accept</span>';
        this.recordFeedback(suggestion, 'accepted');
      } else if (response.alreadyModified) {
        card.classList.remove('accepted');
        card.classList.add('modified');
        card.querySelector('.suggestion-actions').innerHTML =
          '<span class="modified-label">Already edited by you</span>';
      } else {
        // Record accepted feedback for style learning
        this.recordFeedback(suggestion, 'accepted');
      }
    } catch (error) {
      console.error('Error accepting suggestion:', error);
      card.classList.remove('accepted');
      card.classList.add('modified');
      card.querySelector('.suggestion-actions').textContent = error.message;
    }
  }

  async rejectSuggestion(index) {
    const suggestion = this.suggestions[index];
    const card = this.suggestionsList.querySelector(`[data-index="${index}"]`);

    try {
      card.classList.add('rejected');
      card.querySelector('.suggestion-actions').innerHTML = '<span style="color: #999;">Rejected</span>';

      // Send reject request to background
      const response = await chrome.runtime.sendMessage({
        type: 'rejectSuggestion',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        suggestion: suggestion
      });

      if (response.error) throw new Error(response.error);
      if (response.manualAction) {
        // Programmatic reject isn't available for this account —
        // the suggestion is live in the doc, point the user at its ✗ button
        card.classList.remove('rejected');
        card.classList.add('modified');
        card.querySelector('.suggestion-actions').innerHTML =
          '<span class="modified-label">Click ✗ on this suggestion in the doc to reject</span>';
        this.recordFeedback(suggestion, 'rejected');
      } else if (response.alreadyModified) {
        card.classList.remove('rejected');
        card.classList.add('modified');
        card.querySelector('.suggestion-actions').innerHTML =
          '<span class="modified-label">Already edited by you</span>';
      } else {
        // Record rejected feedback for style learning
        this.recordFeedback(suggestion, 'rejected');
      }
    } catch (error) {
      card.classList.remove('rejected');
      card.classList.add('modified');
      card.querySelector('.suggestion-actions').textContent = error.message;
    }
  }

  recordFeedback(suggestion, decision) {
    chrome.runtime.sendMessage({
      type: 'recordFeedback',
      suggestion,
      decision
    }).catch(error => {
      console.warn('Error recording feedback:', error);
    });
  }

  scrollToMatchingSuggestion(clickedText) {
    if (!clickedText || !this.suggestions.length) return;

    const clickedLower = clickedText.toLowerCase().trim();

    // Find the best matching suggestion
    let bestIndex = -1;
    let bestScore = 0;

    this.suggestions.forEach((suggestion, index) => {
      const originalLower = (suggestion.original_text || '').toLowerCase().trim();
      if (!originalLower) return;

      // Exact match
      if (originalLower === clickedLower) {
        if (bestScore < 3) { bestScore = 3; bestIndex = index; }
        return;
      }

      // One contains the other
      if (originalLower.includes(clickedLower) || clickedLower.includes(originalLower)) {
        if (bestScore < 2) { bestScore = 2; bestIndex = index; }
        return;
      }

      // Significant overlap (share words)
      const clickedWords = new Set(clickedLower.split(/\s+/));
      const originalWords = originalLower.split(/\s+/);
      const overlap = originalWords.filter(w => clickedWords.has(w)).length;
      if (overlap >= 2 && overlap / originalWords.length > 0.5) {
        if (bestScore < 1) { bestScore = 1; bestIndex = index; }
      }
    });

    if (bestIndex === -1) return;

    const card = this.suggestionsList.querySelector(`[data-index="${bestIndex}"]`);
    if (!card) return;

    // Make sure suggestions panel is visible
    if (this.suggestionsPanel.classList.contains('collapsed')) {
      this.toggleSuggestions();
    }

    // Scroll card into view and flash it
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });

    // Remove previous focus
    this.suggestionsList.querySelectorAll('.suggestion-card.focused').forEach(c => c.classList.remove('focused'));

    card.classList.add('focused');
    setTimeout(() => card.classList.remove('focused'), 2000);
  }

  async jumpToSuggestion(index) {
    const suggestion = this.suggestions[index];
    if (!suggestion?.original_text) return;

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab) {
        await chrome.tabs.sendMessage(tab.id, {
          type: 'scrollToText',
          text: suggestion.original_text
        });
      }
    } catch (error) {
      console.error('Error jumping to suggestion:', error);
    }
  }

  async dismissSuggestion(index) {
    const suggestion = this.suggestions[index];
    const card = this.suggestionsList.querySelector(`[data-index="${index}"]`);
    if (!card) return;

    card.classList.add('dismissed');
    card.querySelector('.suggestion-actions').innerHTML =
      '<span class="modified-label">Dismissed</span>';

    // Remove highlight from document
    try {
      await chrome.runtime.sendMessage({
        type: 'rejectSuggestion',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        suggestion: suggestion
      });
    } catch (error) {
      console.error('Error removing highlight on dismiss:', error);
    }
  }

  discussSuggestion(index) {
    const suggestion = this.suggestions[index];
    const prompt = `I'd like to discuss this suggestion:
Original: "${suggestion.original_text}"
Suggested: "${suggestion.suggested_text}"
Category: ${suggestion.category}
Explanation: ${suggestion.explanation}

Can you explain more about why this change would improve the document?`;

    this.chatInput.value = prompt;
    this.autoResizeInput();
    this.chatInput.focus();

    // Scroll to chat
    this.chatMessages.scrollIntoView({ behavior: 'smooth' });
  }

  async acceptAll() {
    const version = this.documentVersion;
    const pendingCards = this.suggestionsList.querySelectorAll('.suggestion-card:not(.accepted):not(.rejected):not(.modified):not(.dismissed):not(.feedback-card)');
    for (const card of pendingCards) {
      if (version !== this.documentVersion || !card.isConnected) break;
      const index = parseInt(card.dataset.index);
      await this.acceptSuggestion(index);
    }
  }

  async rejectAll() {
    const version = this.documentVersion;
    const pendingCards = this.suggestionsList.querySelectorAll('.suggestion-card:not(.accepted):not(.rejected):not(.modified):not(.dismissed):not(.feedback-card)');
    for (const card of pendingCards) {
      if (version !== this.documentVersion || !card.isConnected) break;
      const index = parseInt(card.dataset.index);
      await this.rejectSuggestion(index);
    }
  }

  async authenticate() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'authenticate' });
      if (response.success) {
        this.showView('main');
      } else {
        this.showError(response.error || 'Authentication failed');
      }
    } catch (error) {
      this.showError('Authentication failed: ' + error.message);
    }
  }

  showError(message) {
    this.errorMessage.textContent = message;
    this.showView('error');
  }

  openOptions() {
    chrome.runtime.openOptionsPage();
  }

  // Chat methods
  autoResizeInput() {
    this.chatInput.style.height = 'auto';
    this.chatInput.style.height = Math.min(this.chatInput.scrollHeight, 100) + 'px';
  }

  setChatBusy(busy) {
    this.sendBtn.disabled = busy;
    this.clearChatBtn.disabled = busy;
    this.alternativesBtn.disabled = busy;
    this.sketchBtn.disabled = busy;
    this.chatMessages.querySelectorAll('.apply-rewrite, .refine-rewrite, .advance-sketch').forEach(btn => btn.disabled = busy);
  }

  renderHistory(history) {
    this.history = history;
    this.chatMessages.innerHTML = history.length ? '' : this.chatWelcome;
    if (!history.length) {
      this.chatMessages.querySelector('.welcome-mode').textContent = {
        coach: 'Ask for feedback, compare alternatives, or sketch a new passage. You decide what goes in the draft.',
        critic: 'Ask what’s unclear, what a reader might question, or where the argument needs evidence.',
        editor: 'Request a rewrite, refine the wording and apply a suggestion when ready.'
      }[this.mode];
    }
    for (const [index, turn] of history.entries()) {
      const { role, content, selection, edit } = turn;
      if (role === 'user') this.showQuestion(content, selection);
      else {
        const bubble = this.addMessageToUI(role, content);
        this.coaching.decorate(bubble, turn, history[index - 1]?.selection, this.mode);
        if (edit && this.mode === 'editor') bubble.appendChild(rewriteCard(edit, {
          refine: draft => this.refineRewrite(draft),
          apply: draft => this.applyRewrite(draft)
        }));
      }
    }
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
  }

  refineRewrite(edit) {
    this.clearSelection();
    this.setSketch(false);
    this.currentSelection = edit.original;
    this.refineId = edit.id;
    this.showSelectionPreview(edit.replacement);
    this.chatInput.placeholder = 'How should this version change?';
    this.chatInput.focus();
  }

  async applyRewrite(edit) {
    if (this.mode !== 'editor' || this.sendBtn.disabled || !this.currentDocId) return;
    const version = this.documentVersion;
    const direct = edit.state === 'unsupported';
    const request = {
      type: 'applyChatEdit', docId: this.currentDocId, tabId: this.currentTabId, editId: edit.id, direct
    };
    if (direct && !await confirmReplacement(edit)) return;
    if (version !== this.documentVersion) return;
    this.setChatBusy(true);
    this.chatStatus.textContent = 'Verifying the passage in Docs…';
    try {
      const response = await chrome.runtime.sendMessage(request);
      if (version !== this.documentVersion) return;
      if (response.error) throw new Error(response.error);
      this.renderHistory(response.history);
      const index = response.history.findIndex(turn => turn.edit?.id === edit.id);
      this.chatMessages.children[index]?.querySelector('.rewrite-actions')?.scrollIntoView({ block: 'nearest' });
      this.chatStatus.textContent = '';
      if (this.refineId === edit.id) this.clearSelection();
    } catch (error) {
      if (version === this.documentVersion) {
        await this.loadChatHistory();
        if (version === this.documentVersion) this.chatStatus.textContent = error.message;
      }
    } finally {
      if (version === this.documentVersion) this.setChatBusy(false);
    }
  }

  showQuestion(message, selection) {
    const preview = selection?.length > 50 ? selection.slice(0, 50) + '…' : selection;
    this.addMessageToUI('user', message, preview ? `Re: "${preview}"` : 'Entire document');
  }

  async loadChatHistory() {
    const version = this.documentVersion;
    this.setChatBusy(true);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'getChatHistory',
        docId: this.currentDocId,
        tabId: this.currentTabId
      });
      if (version !== this.documentVersion) return;
      if (response.error) throw new Error(response.error);
      this.renderHistory(response.history);
      this.chatStatus.textContent = '';
    } catch (error) {
      if (version === this.documentVersion) this.chatStatus.textContent = `Could not load chat. ${error.message}`;
    } finally {
      if (version === this.documentVersion) this.setChatBusy(false);
    }
  }

  async sendMessage({ task = this.sketching ? 'approach' : null, sourceId, selection = this.currentSelection || null, prompt } = {}) {
    const input = this.chatInput.value.trim();
    const message = prompt || (task === 'alternatives' ? 'Show three alternatives.' + (input ? ' ' + input : '')
      : input);
    if (!message || this.sendBtn.disabled || !this.currentDocId) return;

    const version = this.documentVersion;
    const refineId = task ? null : this.refineId;
    this.coaching.open(false);
    if (!sourceId) {
      this.chatInput.value = '';
      this.autoResizeInput();
      this.clearSelection();
      this.setSketch(false);
    }
    this.chatStatus.textContent = '';
    this.chatMessages.querySelector('.chat-welcome')?.remove();
    this.showQuestion(message, selection);
    const loadingEl = this.addLoadingIndicator();
    this.setChatBusy(true);

    try {
      const response = await this.requestModel({
        type: 'sendChatMessage',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        message, task, sourceId,
        suggestions: this.mode === 'editor' ? this.suggestions : [],
        selection,
        refineId,
        instructions: this.instructionsInput.value.trim() || null
      });
      if (version !== this.documentVersion) return;
      if (response.error) throw new Error(response.error);
      this.renderHistory(response.history);
      this.chatMessages.lastElementChild?.scrollIntoView({ block: 'start' });
      if (task && this.chatMessages.clientHeight < 250) this.suggestionsPanel.classList.add('collapsed');
      this.chatStatus.textContent = response.warning || '';
    } catch (error) {
      if (version !== this.documentVersion) return;
      this.renderHistory(this.history || []);
      if (!sourceId && !this.chatInput.value && !this.currentSelection) {
        this.chatInput.value = input;
        this.autoResizeInput();
        if (selection) {
          this.currentSelection = selection;
          this.showSelectionPreview(selection);
        }
        this.setSketch(task === 'approach' && this.mode !== 'critic');
      }
      this.chatStatus.textContent = `Message failed. ${error.message}`;
    } finally {
      loadingEl.remove();
      if (version === this.documentVersion) this.setChatBusy(false);
    }
  }

  renderMarkdown(text) {
    // Escape HTML in a string without rendering it
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    let html = esc(text);

    // Fenced code blocks (``` ... ```)
    html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) =>
      `<pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${code.trimEnd()}</code></pre>`
    );

    // Inline code
    html = html.replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`);

    // Headers
    html = html.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
    html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
    html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
    html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

    // Bold and italic
    html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
    html = html.replace(/_(.+?)_/g, '<em>$1</em>');

    // Unordered lists — group consecutive items into <ul>
    html = html.replace(/((?:^[ \t]*[-*+] .+\n?)+)/gm, match => {
      const items = match.trim().split('\n').map(line =>
        `<li>${line.replace(/^[ \t]*[-*+] /, '').trim()}</li>`
      ).join('');
      return `<ul>${items}</ul>`;
    });

    // Ordered lists
    html = html.replace(/((?:^[ \t]*\d+\. .+\n?)+)/gm, match => {
      const items = match.trim().split('\n').map(line =>
        `<li>${line.replace(/^[ \t]*\d+\. /, '').trim()}</li>`
      ).join('');
      return `<ol>${items}</ol>`;
    });

    // Blockquotes
    html = html.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');

    // Paragraphs — blank lines become paragraph breaks
    html = html.replace(/\n{2,}/g, '</p><p>');
    html = `<p>${html}</p>`;

    // Single newlines within paragraphs → <br>
    html = html.replace(/(?<!>)\n(?!<)/g, '<br>');

    // Clean up empty paragraphs around block elements
    html = html.replace(/<p>\s*(<(?:ul|ol|pre|h[1-6]|blockquote))/g, '$1');
    html = html.replace(/(<\/(?:ul|ol|pre|h[1-6]|blockquote)>)\s*<\/p>/g, '$1');

    return html;
  }

  addMessageToUI(role, content, selectionContext = null) {
    const msgEl = document.createElement('div');
    msgEl.className = `chat-message ${role}`;

    let contextHtml = '';
    if (selectionContext) {
      contextHtml = `<div class="chat-message-context">${this.escapeHtml(selectionContext)}</div>`;
    }

    const contentHtml = role === 'assistant'
      ? this.renderMarkdown(content)
      : this.escapeHtml(content);

    msgEl.innerHTML = `
      <div class="chat-message-sender">${role === 'user' ? 'You' : 'Assistant'}</div>
      ${contextHtml}
      <div class="chat-message-content markdown">${contentHtml}</div>
    `;
    this.chatMessages.appendChild(msgEl);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
    return msgEl;
  }

  addLoadingIndicator() {
    const msgEl = document.createElement('div');
    msgEl.className = 'chat-message assistant loading';
    msgEl.innerHTML = `
      <div class="chat-message-sender">Assistant</div>
      <div class="chat-message-content">
        <div class="typing-indicator">
          <span></span>
          <span></span>
          <span></span>
        </div>
      </div>
    `;
    this.chatMessages.appendChild(msgEl);
    this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
    return msgEl;
  }

  async clearChat() {
    if (this.clearChatBtn.disabled || !this.currentDocId) return;
    const version = this.documentVersion;
    this.setChatBusy(true);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'clearChatHistory',
        docId: this.currentDocId,
        tabId: this.currentTabId
      });
      if (version !== this.documentVersion) return;
      if (response.error) throw new Error(response.error);
      this.renderHistory([]);
      this.chatStatus.textContent = '';
    } catch (error) {
      if (version === this.documentVersion) this.chatStatus.textContent = `Could not clear chat. ${error.message}`;
    } finally {
      if (version === this.documentVersion) this.setChatBusy(false);
    }
  }

  // Selection methods
  stopSelection() {
    this.selectionWatch?.port?.disconnect();
    this.selectionWatch = null;
    this.clearSelection();
  }

  async watchSelection(refresh = false) {
    if (!this.currentDocId) return;
    const tabId = this.browserTabId;
    const watch = this.selectionWatch || { requested: refresh };
    try {
      if (this.selectionWatch) {
        if (refresh) {
          watch.requested = true;
          watch.port?.postMessage({ type: 'getSelectedText' });
        }
        return;
      }
      this.selectionWatch = watch;
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content/selection.js'] });
      if (watch !== this.selectionWatch) return;
      const port = watch.port = chrome.tabs.connect(tabId, { name: 'docs-selection', frameId: 0 });
      port.onMessage.addListener(({ url, text, manual }) => {
        if (watch !== this.selectionWatch) return;
        const page = new URL(url);
        const docId = page.pathname.match(/^\/document\/(?:u\/\d+\/)?d\/([\w-]+)/)?.[1];
        if (page.origin !== 'https://docs.google.com' || docId !== this.currentDocId ||
            conversationKey(docId, page.searchParams.get('tab')) !== conversationKey(docId, this.currentTabId)) return;
        if (!manual && (this.refineId || watch.requested)) return;
        watch.requested = false;
        if (text) this.useSelection(text);
        else if (manual) this.showNoSelectionMessage();
        else this.clearSelection();
        if (manual) this.chatInput.focus();
      });
      port.onDisconnect.addListener(() => {
        if (watch !== this.selectionWatch) return;
        this.selectionWatch = null;
        if (watch.requested) this.showNoSelectionMessage();
        else if (!this.refineId) this.clearSelection();
      });
      if (watch.requested) port.postMessage({ type: 'getSelectedText' });
    } catch {
      if (watch !== this.selectionWatch) return;
      this.selectionWatch = null;
      if (watch.requested) this.showNoSelectionMessage();
    }
  }

  useSelection(text) {
    this.refineId = null;
    this.currentSelection = text;
    this.showSelectionPreview(text);
    if (!this.sketching) this.chatInput.placeholder = 'Ask about this selection…';
  }

  showSelectionPreview(text) {
    this.selectionHelp.classList.add('hidden');
    this.getSelectionBtn.classList.add('active');
    this.selectionPreview.querySelector('.selection-label').textContent = this.refineId ? 'Refining' : 'Selected';
    this.alternativesBtn.hidden = this.sketching || !!this.refineId;
    document.getElementById('rewrite-selection').hidden = this.alternativesBtn.hidden;
    // Truncate if too long
    const displayText = text.length > 100 ? text.substring(0, 100) + '...' : text;
    this.selectionText.textContent = displayText;
    this.selectionText.title = text; // Show full text on hover
    this.selectionPreview.classList.remove('hidden');
  }

  showNoSelectionMessage() {
    this.clearSelection();
    this.selectionHelp.classList.remove('hidden');
    this.chatInput.focus();
  }

  clearSelection() {
    this.refineId = null;
    this.currentSelection = '';
    this.selectionText.textContent = '';
    this.selectionText.title = '';
    this.selectionHelp.classList.add('hidden');
    this.selectionPreview.classList.add('hidden');
    this.getSelectionBtn.classList.remove('active');
    this.chatInput.placeholder = this.sketching ? 'What do you want to say?' : 'Ask about this draft…';
  }

  // Instructions methods
  toggleInstructions() {
    const isHidden = this.instructionsContent.classList.toggle('hidden');
    this.toggleInstructionsBtn.classList.toggle('active', !isHidden);
    if (!isHidden) {
      this.instructionsInput.focus();
    }
  }

  async saveInstructions() {
    if (!this.currentDocId) return;
    const key = `instructions_${this.currentDocId}`;
    await chrome.storage.local.set({ [key]: this.instructionsInput.value });
  }

  async loadInstructions() {
    if (!this.currentDocId) return;
    const key = `instructions_${this.currentDocId}`;
    const version = this.documentVersion;
    const result = await chrome.storage.local.get(key);
    if (version !== this.documentVersion || this.instructionsInput.value) return;
    const saved = result[key] || '';
    this.instructionsInput.value = saved;
    if (saved) {
      this.instructionsContent.classList.remove('hidden');
      this.toggleInstructionsBtn.classList.add('active');
    }
  }
}

// Initialize sidebar
document.addEventListener('DOMContentLoaded', () => {
  new SidebarController();
});
