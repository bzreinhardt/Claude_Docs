// Popup UI Controller

class PopupController {
  constructor() {
    this.currentDocId = null;
    this.suggestions = [];
    this.init();
  }

  async init() {
    this.bindElements();
    this.bindEvents();
    await this.checkCurrentTab();
  }

  bindElements() {
    // Views
    this.views = {
      notDocs: document.getElementById('not-docs-view'),
      main: document.getElementById('main-view'),
      error: document.getElementById('error-view'),
      auth: document.getElementById('auth-view'),
      apiKey: document.getElementById('apikey-view')
    };

    // Elements
    this.docStatus = document.getElementById('doc-status');
    this.docTitle = document.querySelector('.doc-title');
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
    this.openOptionsBtn = document.getElementById('open-options-btn');
    this.settingsLink = document.getElementById('settings-link');
  }

  bindEvents() {
    this.getSuggestionsBtn.addEventListener('click', () => this.getSuggestions());
    this.acceptAllBtn.addEventListener('click', () => this.acceptAll());
    this.rejectAllBtn.addEventListener('click', () => this.rejectAll());
    this.retryBtn.addEventListener('click', () => this.getSuggestions());
    this.authBtn.addEventListener('click', () => this.authenticate());
    this.openOptionsBtn.addEventListener('click', () => this.openOptions());
    this.settingsLink.addEventListener('click', (e) => {
      e.preventDefault();
      this.openOptions();
    });

    // Listen for messages from background
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (message.type === 'progress') {
        this.updateProgress(message.progress, message.text);
      }
    });
  }

  async checkCurrentTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab.url || !tab.url.includes('docs.google.com/document')) {
        this.showView('notDocs');
        return;
      }

      // Extract document ID from URL
      const match = tab.url.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
      if (!match) {
        this.showView('notDocs');
        return;
      }

      this.currentDocId = match[1];
      this.docTitle.textContent = tab.title.replace(' - Google Docs', '');
      this.docStatus.textContent = 'Document detected';

      const { billingMode } = await chrome.storage.local.get('billingMode');
      const { openrouterApiKey } = await chrome.storage.sync.get('openrouterApiKey');
      if (billingMode === 'openrouter' && !openrouterApiKey) {
        this.showView('apiKey');
        return;
      }

      this.showView('main');
    } catch (error) {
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

  async getSuggestions() {
    try {
      this.getSuggestionsBtn.disabled = true;
      this.progressSection.classList.remove('hidden');
      this.suggestionsSection.classList.add('hidden');
      this.noSuggestions.classList.add('hidden');
      this.updateProgress(10, 'Authenticating with Google...');

      // Request suggestions from background service worker
      const response = await chrome.runtime.sendMessage({
        type: 'getSuggestions',
        docId: this.currentDocId
      });

      if (response.error) {
        if (response.error === 'auth_required') {
          this.showView('auth');
          return;
        }
        throw new Error(response.error);
      }

      this.suggestions = response.suggestions || [];
      this.displaySuggestions();
    } catch (error) {
      console.error('Error getting suggestions:', error);
      this.showError(error.message);
    } finally {
      this.getSuggestionsBtn.disabled = false;
      this.progressSection.classList.add('hidden');
    }
  }

  updateProgress(percent, text) {
    this.progressFill.style.width = `${percent}%`;
    this.progressText.textContent = text;
  }

  displaySuggestions() {
    if (this.suggestions.length === 0) {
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

  createSuggestionCard(suggestion, index) {
    const card = document.createElement('div');
    card.className = 'suggestion-card';
    card.dataset.index = index;
    card.dataset.id = suggestion.id;

    const typeClass = suggestion.category?.toLowerCase() || '';
    const priorityClass = suggestion.priority?.toLowerCase() || 'medium';

    card.innerHTML = `
      <div class="suggestion-header">
        <span class="suggestion-type ${typeClass}">${suggestion.category || suggestion.type}</span>
        <span class="suggestion-priority ${priorityClass}">${suggestion.priority || ''}</span>
      </div>
      <div class="suggestion-content">
        ${suggestion.original_text ? `<div class="suggestion-original">${this.escapeHtml(suggestion.original_text)}</div>` : ''}
        ${suggestion.suggested_text ? `<div class="suggestion-replacement">${this.escapeHtml(suggestion.suggested_text)}</div>` : ''}
      </div>
      <div class="suggestion-explanation">${this.escapeHtml(suggestion.explanation)}</div>
      <div class="suggestion-actions">
        <button class="small-btn accept-btn">Accept</button>
        <button class="small-btn reject-btn">Reject</button>
      </div>
    `;

    // Bind accept/reject buttons
    card.querySelector('.accept-btn').addEventListener('click', () => this.acceptSuggestion(index));
    card.querySelector('.reject-btn').addEventListener('click', () => this.rejectSuggestion(index));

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
        suggestion: suggestion
      });

      if (response.error) {
        throw new Error(response.error);
      }

      if (response.manualAction) {
        card.querySelector('.suggestion-actions').innerHTML =
          '<span style="color: #999;">Click ✓ on this suggestion in the doc to accept</span>';
      }
    } catch (error) {
      console.error('Error accepting suggestion:', error);
      card.classList.remove('accepted');
      this.showError(`Failed to apply: ${error.message}`);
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
        suggestion: suggestion
      });

      if (response?.manualAction) {
        card.querySelector('.suggestion-actions').innerHTML =
          '<span style="color: #999;">Click ✗ on this suggestion in the doc to reject</span>';
      }
    } catch (error) {
      console.error('Error rejecting suggestion:', error);
    }
  }

  async acceptAll() {
    const pendingCards = this.suggestionsList.querySelectorAll('.suggestion-card:not(.accepted):not(.rejected)');
    for (const card of pendingCards) {
      const index = parseInt(card.dataset.index);
      await this.acceptSuggestion(index);
    }
  }

  async rejectAll() {
    const pendingCards = this.suggestionsList.querySelectorAll('.suggestion-card:not(.accepted):not(.rejected)');
    for (const card of pendingCards) {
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
}

// Initialize popup
document.addEventListener('DOMContentLoaded', () => {
  new PopupController();
});
