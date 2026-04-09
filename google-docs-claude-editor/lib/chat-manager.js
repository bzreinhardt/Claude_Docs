// Chat Manager - handles conversation history and context

export class ChatManager {
  constructor() {
    // Store conversations per document ID
    this.conversations = new Map();
    this.maxHistoryLength = 20; // Limit history to prevent memory issues
  }

  /**
   * Get or create conversation for a document
   */
  getConversation(docId) {
    if (!this.conversations.has(docId)) {
      this.conversations.set(docId, {
        documentText: '',
        documentTitle: '',
        tabId: null,
        tabs: [],
        suggestions: [],
        instructions: '',
        messages: []
      });
    }
    return this.conversations.get(docId);
  }

  /**
   * Set document context for a conversation
   */
  setDocumentContext(docId, { text, title, suggestions, tabId, tabs, instructions }) {
    const conversation = this.getConversation(docId);
    if (text) conversation.documentText = text;
    if (title) conversation.documentTitle = title;
    if (suggestions) conversation.suggestions = suggestions;
    if (tabId !== undefined) conversation.tabId = tabId;
    if (tabs) conversation.tabs = tabs;
    if (instructions !== undefined) conversation.instructions = instructions || '';
  }

  /**
   * Check if document text is cached for a conversation
   */
  hasDocumentText(docId) {
    const conversation = this.conversations.get(docId);
    return conversation && conversation.documentText && conversation.documentText.trim().length > 0;
  }

  /**
   * Add a message to conversation history
   */
  addMessage(docId, role, content) {
    const conversation = this.getConversation(docId);
    conversation.messages.push({ role, content });

    // Trim history if it gets too long
    if (conversation.messages.length > this.maxHistoryLength) {
      // Keep the first message (often contains important context) and recent messages
      conversation.messages = [
        conversation.messages[0],
        ...conversation.messages.slice(-this.maxHistoryLength + 1)
      ];
    }
  }

  /**
   * Get messages for API call
   */
  getMessages(docId) {
    const conversation = this.getConversation(docId);
    return [...conversation.messages];
  }

  /**
   * Get chat history for UI
   */
  getHistory(docId) {
    const conversation = this.getConversation(docId);
    return [...conversation.messages];
  }

  /**
   * Clear conversation for a document
   */
  clearConversation(docId) {
    this.conversations.delete(docId);
  }

  /**
   * Build system prompt with document context
   */
  buildSystemPrompt(docId, styleContext = null) {
    const conversation = this.getConversation(docId);

    let prompt = `You are Claude, an AI assistant helping a user edit and improve their Google Doc.

Document Title: ${conversation.documentTitle || 'Untitled Document'}`;

    // Add tab context if this is a multi-tab document
    if (conversation.tabs && conversation.tabs.length > 1) {
      const currentTab = conversation.tabs.find(t => t.tabId === conversation.tabId);
      const tabName = currentTab?.title || conversation.tabId;
      prompt += `\nCurrent Tab: ${tabName}`;
      prompt += `\nNote: This document has ${conversation.tabs.length} tabs. You are currently viewing the "${tabName}" tab.`;
    }

    prompt += `

You have access to the document content and can discuss:
- The document's content, structure, and style
- Specific editing suggestions that were generated
- General writing advice and improvements
- Questions about grammar, clarity, and tone

Be helpful, concise, and specific in your responses. Reference the document content when relevant.`;

    // Add custom instructions if present
    if (conversation.instructions) {
      prompt += `\n\nThe author has provided these instructions about the kind of feedback they want:\n${conversation.instructions}`;
    }

    // Add style context (writing samples + learned preferences)
    if (styleContext) {
      prompt += `\n${styleContext}`;
    }

    // Add document text if available (truncated to avoid token limits)
    if (conversation.documentText) {
      const maxTextLength = 4000;
      let docText = conversation.documentText;
      if (docText.length > maxTextLength) {
        docText = docText.substring(0, maxTextLength) + '\n\n[Document truncated for length...]';
      }
      prompt += `\n\n---\nDocument Content:\n${docText}\n---`;
    }

    // Add suggestions context if available
    if (conversation.suggestions && conversation.suggestions.length > 0) {
      prompt += `\n\nCurrent Editing Suggestions:\n`;
      conversation.suggestions.forEach((s, i) => {
        prompt += `\n${i + 1}. [${s.category}] "${s.original_text}" → "${s.suggested_text}"\n   Reason: ${s.explanation}`;
      });
    }

    return prompt;
  }
}

export default ChatManager;
