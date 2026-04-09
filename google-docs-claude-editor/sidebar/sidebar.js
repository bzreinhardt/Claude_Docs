// Sidebar UI Controller

class SidebarController {
  constructor() {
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
    this.settingsBtn = document.getElementById('settings-btn');

    // Panel elements
    this.suggestionsPanel = document.querySelector('.suggestions-panel');
    this.toggleSuggestionsBtn = document.getElementById('toggle-suggestions-btn');
    this.resizeHandle = document.getElementById('resize-handle');

    // Chat elements
    this.chatMessages = document.getElementById('chat-messages');
    this.chatInput = document.getElementById('chat-input');
    this.sendBtn = document.getElementById('send-btn');
    this.clearChatBtn = document.getElementById('clear-chat-btn');

    // Selection elements
    this.getSelectionBtn = document.getElementById('get-selection-btn');
    this.selectionPreview = document.getElementById('selection-preview');
    this.selectionText = document.getElementById('selection-text');
    this.clearSelectionBtn = document.getElementById('clear-selection-btn');
    this.currentSelection = '';

    // Instructions elements
    this.toggleInstructionsBtn = document.getElementById('toggle-instructions-btn');
    this.instructionsContent = document.getElementById('instructions-content');
    this.instructionsInput = document.getElementById('instructions-input');
  }

  bindEvents() {
    this.getSuggestionsBtn.addEventListener('click', () => this.getSuggestions());
    this.acceptAllBtn.addEventListener('click', () => this.acceptAll());
    this.rejectAllBtn.addEventListener('click', () => this.rejectAll());
    this.retryBtn.addEventListener('click', () => this.getSuggestions());
    this.authBtn.addEventListener('click', () => this.authenticate());
    this.openOptionsBtn.addEventListener('click', () => this.openOptions());
    this.settingsBtn.addEventListener('click', () => this.openOptions());

    // Panel toggle
    this.toggleSuggestionsBtn.addEventListener('click', () => this.toggleSuggestions());

    // Chat events
    this.sendBtn.addEventListener('click', () => this.sendMessage());
    this.chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.sendMessage();
      }
    });
    this.chatInput.addEventListener('input', () => this.autoResizeInput());
    this.clearChatBtn.addEventListener('click', () => this.clearChat());

    // Selection events
    this.getSelectionBtn.addEventListener('click', () => this.getSelection());
    this.clearSelectionBtn.addEventListener('click', () => this.clearSelection());

    // Instructions events
    this.toggleInstructionsBtn.addEventListener('click', () => this.toggleInstructions());
    this.instructionsInput.addEventListener('input', () => this.saveInstructions());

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
      if (changeInfo.url) {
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
      this.suggestionsPanel.style.flex = `0 0 ${newHeight}px`;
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
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab?.url || !tab.url.includes('docs.google.com/document')) {
        this.showView('notDocs');
        return;
      }

      // Extract document ID from URL
      const match = tab.url.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
      if (!match) {
        this.showView('notDocs');
        return;
      }

      const newDocId = match[1];

      // Extract tab ID from URL query parameter (e.g., ?tab=t.0)
      const url = new URL(tab.url);
      const newTabId = url.searchParams.get('tab') || null;

      // If document changed, clear chat
      if (this.currentDocId && this.currentDocId !== newDocId) {
        await this.clearChat();
      }

      // If tab changed within the same document, update suggestions
      const tabChanged = this.currentTabId !== newTabId;

      this.currentDocId = newDocId;
      this.currentTabId = newTabId;

      // Try to get tab name from content script
      try {
        const response = await chrome.tabs.sendMessage(tab.id, { type: 'getDocumentInfo' });
        if (response?.tabName) {
          this.currentTabName = response.tabName;
        }
      } catch (e) {
        // Content script might not be ready
      }

      // Update display
      let titleText = tab.title.replace(' - Google Docs', '');
      if (this.currentTabName) {
        titleText += ` (${this.currentTabName})`;
      } else if (this.currentTabId) {
        titleText += ` (Tab)`;
      }
      this.docTitle.textContent = titleText;
      this.docStatus.textContent = this.currentTabId ? `Tab: ${this.currentTabId}` : 'Document detected';

      // Check if API key is configured
      const { anthropicApiKey } = await chrome.storage.sync.get('anthropicApiKey');
      if (!anthropicApiKey) {
        this.showView('apiKey');
        return;
      }

      this.showView('main');

      // Load chat history and saved instructions
      await this.loadChatHistory();
      await this.loadInstructions();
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

  toggleSuggestions() {
    this.suggestionsPanel.classList.toggle('collapsed');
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
        docId: this.currentDocId,
        tabId: this.currentTabId,
        instructions: this.instructionsInput.value.trim() || null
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
        <button class="small-btn discuss-btn">Discuss</button>
        <button class="small-btn dismiss-btn secondary" title="Dismiss without changing the document">Dismiss</button>
      </div>
    `;

    // Click on card body to jump to text in document
    card.querySelector('.suggestion-content').addEventListener('click', () => this.jumpToSuggestion(index));
    card.querySelector('.suggestion-content').style.cursor = 'pointer';
    card.querySelector('.suggestion-content').title = 'Click to jump to this text in the document';

    // Bind accept/reject/discuss/dismiss buttons
    card.querySelector('.accept-btn').addEventListener('click', () => this.acceptSuggestion(index));
    card.querySelector('.reject-btn').addEventListener('click', () => this.rejectSuggestion(index));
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

      if (response.alreadyModified) {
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
      card.querySelector('.suggestion-actions').innerHTML =
        `<span class="modified-label">Text was modified</span>
         <button class="small-btn dismiss-btn secondary">Dismiss</button>`;
      card.querySelector('.dismiss-btn').addEventListener('click', () => this.dismissSuggestion(index));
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

      if (response.alreadyModified) {
        card.classList.remove('rejected');
        card.classList.add('modified');
        card.querySelector('.suggestion-actions').innerHTML =
          '<span class="modified-label">Already edited by you</span>';
      } else {
        // Record rejected feedback for style learning
        this.recordFeedback(suggestion, 'rejected');
      }
    } catch (error) {
      console.error('Error rejecting suggestion:', error);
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
    const pendingCards = this.suggestionsList.querySelectorAll('.suggestion-card:not(.accepted):not(.rejected):not(.modified):not(.dismissed)');
    for (const card of pendingCards) {
      const index = parseInt(card.dataset.index);
      await this.acceptSuggestion(index);
    }
  }

  async rejectAll() {
    const pendingCards = this.suggestionsList.querySelectorAll('.suggestion-card:not(.accepted):not(.rejected):not(.modified):not(.dismissed)');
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

  // Chat methods
  autoResizeInput() {
    this.chatInput.style.height = 'auto';
    this.chatInput.style.height = Math.min(this.chatInput.scrollHeight, 100) + 'px';
  }

  async loadChatHistory() {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'getChatHistory',
        docId: this.currentDocId,
        tabId: this.currentTabId
      });

      if (response.history && response.history.length > 0) {
        // Clear welcome message
        this.chatMessages.innerHTML = '';

        // Display history
        response.history.forEach(msg => {
          this.addMessageToUI(msg.role, msg.content);
        });
      }
    } catch (error) {
      console.error('Error loading chat history:', error);
    }
  }

  async sendMessage() {
    const message = this.chatInput.value.trim();
    if (!message) return;

    // Save selection before clearing
    const selectionForMessage = this.currentSelection;

    // Build the full message with selection context if present
    let fullMessage = message;
    let useWholeDoc = false;
    if (selectionForMessage) {
      fullMessage = `Regarding this selected text from the document:\n"${selectionForMessage}"\n\n${message}`;
    } else {
      // No selection - will use whole document as context
      useWholeDoc = true;
    }

    // Clear input and selection
    this.chatInput.value = '';
    this.autoResizeInput();
    this.clearSelection();

    // Remove welcome message if present
    const welcome = this.chatMessages.querySelector('.chat-welcome');
    if (welcome) welcome.remove();

    // Add user message to UI with selection context if present
    if (selectionForMessage) {
      const truncatedSelection = selectionForMessage.length > 50
        ? selectionForMessage.substring(0, 50) + '...'
        : selectionForMessage;
      this.addMessageToUI('user', message, `Re: "${truncatedSelection}"`);
    } else {
      this.addMessageToUI('user', message, 'Context: Entire document');
    }

    // Add loading indicator
    const loadingEl = this.addLoadingIndicator();

    try {
      this.sendBtn.disabled = true;

      // Send message to background (with full context)
      const response = await chrome.runtime.sendMessage({
        type: 'sendChatMessage',
        docId: this.currentDocId,
        tabId: this.currentTabId,
        message: fullMessage,
        suggestions: this.suggestions,
        useWholeDoc: useWholeDoc,
        instructions: this.instructionsInput.value.trim() || null
      });

      // Remove loading indicator
      loadingEl.remove();

      if (response.error) {
        throw new Error(response.error);
      }

      // Add assistant response to UI
      this.addMessageToUI('assistant', response.reply);
    } catch (error) {
      loadingEl.remove();
      console.error('Error sending message:', error);
      this.addMessageToUI('assistant', `Sorry, I encountered an error: ${error.message}`);
    } finally {
      this.sendBtn.disabled = false;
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
      <div class="chat-message-sender">${role === 'user' ? 'You' : 'Claude'}</div>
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
      <div class="chat-message-sender">Claude</div>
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
    try {
      await chrome.runtime.sendMessage({
        type: 'clearChatHistory',
        docId: this.currentDocId,
        tabId: this.currentTabId
      });

      // Reset UI
      this.chatMessages.innerHTML = `
        <div class="chat-welcome">
          <p>Ask questions about your document or discuss suggestions with Claude.</p>
        </div>
      `;
    } catch (error) {
      console.error('Error clearing chat:', error);
    }
  }

  // Selection methods
  async getSelection() {
    try {
      let selectedText = '';

      // Method 1: Try reading clipboard directly (most reliable for Google Docs)
      // The sidebar has extension privileges with clipboardRead permission
      try {
        selectedText = await navigator.clipboard.readText();
      } catch (clipboardError) {
        console.log('Clipboard read failed:', clipboardError.message);
      }

      // Method 2: Fall back to content script if clipboard is empty
      if (!selectedText) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab) {
          try {
            const response = await chrome.tabs.sendMessage(tab.id, { type: 'getSelectedText' });
            if (response?.selectedText) {
              selectedText = response.selectedText;
            }
          } catch (e) {
            console.log('Content script fallback failed:', e.message);
          }
        }
      }

      if (selectedText) {
        this.currentSelection = selectedText;
        this.showSelectionPreview(selectedText);
        this.getSelectionBtn.classList.add('active');

        // Focus the input so user can type their question
        this.chatInput.focus();
        if (!this.chatInput.value.trim()) {
          this.chatInput.placeholder = 'Ask about this selection...';
        }
      } else {
        // No selection found
        this.showNoSelectionMessage();
      }
    } catch (error) {
      console.error('Error getting selection:', error);
      this.showNoSelectionMessage();
    }
  }

  showSelectionPreview(text) {
    // Truncate if too long
    const displayText = text.length > 100 ? text.substring(0, 100) + '...' : text;
    this.selectionText.textContent = displayText;
    this.selectionText.title = text; // Show full text on hover
    this.selectionPreview.classList.remove('hidden');
  }

  showNoSelectionMessage() {
    // Temporarily show a message with helpful instructions
    const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
    const copyShortcut = isMac ? 'Cmd+C' : 'Ctrl+C';

    this.selectionText.innerHTML = `
      <strong>Clipboard is empty.</strong><br>
      <small>1. Select text in your Google Doc<br>
      2. Press <strong>${copyShortcut}</strong> to copy<br>
      3. Click this button again</small>
    `;
    this.selectionPreview.classList.remove('hidden');
    this.selectionPreview.style.borderColor = '#f57c00';
    this.selectionPreview.style.background = '#fff8e1';

    setTimeout(() => {
      this.clearSelection();
      this.selectionPreview.style.borderColor = '';
      this.selectionPreview.style.background = '';
    }, 6000);
  }

  clearSelection() {
    this.currentSelection = '';
    this.selectionPreview.classList.add('hidden');
    this.getSelectionBtn.classList.remove('active');
    this.chatInput.placeholder = 'Type a message...';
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
    const result = await chrome.storage.local.get(key);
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
