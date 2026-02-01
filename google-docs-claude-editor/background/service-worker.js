// Background Service Worker
// Orchestrates API calls and manages extension state

import { GoogleDocsAPI } from '../lib/google-api.js';
import { ClaudeAPI } from '../lib/claude-api.js';
import { DocumentParser } from '../lib/document-parser.js';
import { ChatManager } from '../lib/chat-manager.js';

// Initialize API clients
const googleApi = new GoogleDocsAPI();
let claudeApi = null;
const chatManager = new ChatManager();

// Cache for document data and suggestions
const documentCache = new Map();
const suggestionCache = new Map();

// Highlight color for suggestions (light yellow)
const HIGHLIGHT_COLOR = { red: 1, green: 0.95, blue: 0.6 };

/**
 * Initialize Claude API with stored key
 */
async function initClaudeApi() {
  const { anthropicApiKey } = await chrome.storage.sync.get('anthropicApiKey');
  if (anthropicApiKey) {
    claudeApi = new ClaudeAPI(anthropicApiKey);
  }
  return claudeApi;
}

/**
 * Send progress update to popup
 */
function sendProgress(progress, text) {
  chrome.runtime.sendMessage({
    type: 'progress',
    progress,
    text
  }).catch(() => {
    // Popup may not be open, ignore error
  });
}

/**
 * Get suggestions for a document
 * @param {string} docId - The document ID
 * @param {string|null} tabId - The tab ID (for multi-tab documents)
 */
async function getSuggestions(docId, tabId = null) {
  try {
    // Ensure we have Claude API initialized
    await initClaudeApi();
    if (!claudeApi) {
      return { error: 'api_key_required' };
    }

    sendProgress(10, 'Authenticating with Google...');

    // Authenticate with Google
    try {
      await googleApi.authenticate();
    } catch (authError) {
      console.error('Auth error:', authError);
      return { error: 'auth_required' };
    }

    sendProgress(25, 'Fetching document...');

    // Fetch document content (with tabs support)
    const document = await googleApi.getDocument(docId, true);
    console.log('Document fetched:', document.title);

    sendProgress(40, 'Parsing document...');

    // Parse document to text (with tab support)
    const parser = new DocumentParser();
    const parsed = parser.parse(document, tabId);

    // Log tab information
    if (parsed.tabs && parsed.tabs.length > 1) {
      console.log(`Document has ${parsed.tabs.length} tabs. Current tab: ${parsed.tabId}`);
    }

    if (!parsed.text.trim()) {
      return { suggestions: [], message: 'Document is empty' };
    }

    // Cache parsed document for later use (keyed by doc+tab)
    const cacheKey = tabId ? `${docId}:${tabId}` : docId;
    documentCache.set(cacheKey, { document, parsed, parser, tabId: parsed.tabId });

    sendProgress(50, 'Analyzing with Claude...');

    // Get editing preferences
    const { editingStyle, focusAreas } = await chrome.storage.sync.get([
      'editingStyle',
      'focusAreas'
    ]);

    // Get suggestions from Claude
    const result = await claudeApi.getEditingSuggestions(parsed.text, {
      editingStyle: editingStyle || 'balanced',
      focusAreas: focusAreas || ['grammar', 'clarity', 'conciseness', 'tone'],
      documentTitle: parsed.title
    });

    sendProgress(75, 'Validating suggestions...');

    // Validate suggestions against document
    const validatedSuggestions = [];
    for (const suggestion of result.suggestions) {
      const validation = parser.validateSuggestion(suggestion);
      if (validation.isValid) {
        validatedSuggestions.push({
          ...suggestion,
          position: validation.position
        });
      } else {
        console.warn('Invalid suggestion (text not found):', suggestion.original_text);
      }
    }

    sendProgress(85, 'Applying highlights...');

    // Apply highlights to document for each suggestion
    // Process in reverse order to maintain position accuracy
    const sortedSuggestions = [...validatedSuggestions].sort(
      (a, b) => (b.position?.startIndex || 0) - (a.position?.startIndex || 0)
    );

    // Use the actual tabId from the parsed document (may differ from requested tabId)
    const actualTabId = parsed.tabId;

    for (const suggestion of sortedSuggestions) {
      if (suggestion.position && suggestion.type !== 'comment_only') {
        try {
          await googleApi.highlightText(
            docId,
            suggestion.position.startIndex,
            suggestion.position.endIndex,
            HIGHLIGHT_COLOR,
            actualTabId
          );

          // Add comment with explanation
          await googleApi.addComment(
            docId,
            `[${suggestion.category}] ${suggestion.explanation}\n\nSuggested: ${suggestion.suggested_text || '(delete)'}`,
            suggestion.original_text
          );
        } catch (highlightError) {
          console.error('Error highlighting:', highlightError);
          // Continue with other suggestions
        }
      }
    }

    // Cache suggestions
    suggestionCache.set(docId, validatedSuggestions);

    // Store context in chat manager for later discussions
    const contextDocId = tabId ? `${docId}:${tabId}` : docId;
    chatManager.setDocumentContext(contextDocId, {
      text: parsed.text,
      title: parsed.title,
      tabId: parsed.tabId,
      tabs: parsed.tabs,
      suggestions: validatedSuggestions
    });

    sendProgress(100, 'Done!');

    return { suggestions: validatedSuggestions };
  } catch (error) {
    console.error('Error getting suggestions:', error);
    return { error: error.message };
  }
}

/**
 * Accept a suggestion - apply the change
 */
async function acceptSuggestion(docId, suggestion, tabId = null) {
  try {
    // Re-fetch document to get current state
    const document = await googleApi.getDocument(docId, true);
    const parser = new DocumentParser();
    const parsed = parser.parse(document, tabId);
    const actualTabId = parsed.tabId;

    // Find current position of the text
    const position = parser.findTextPosition(
      suggestion.original_text,
      suggestion.context_before,
      suggestion.context_after
    );

    if (!position) {
      throw new Error('Could not locate text in document - it may have been modified');
    }

    // First remove the highlight before making changes
    try {
      await googleApi.removeHighlight(
        docId,
        position.startIndex,
        position.endIndex,
        actualTabId
      );
    } catch (highlightError) {
      console.warn('Could not remove highlight:', highlightError);
    }

    // Apply the change based on type
    switch (suggestion.type) {
      case 'replace':
        await googleApi.replaceText(
          docId,
          position.startIndex,
          position.endIndex,
          suggestion.suggested_text,
          actualTabId
        );
        break;

      case 'delete':
        await googleApi.deleteText(
          docId,
          position.startIndex,
          position.endIndex,
          actualTabId
        );
        break;

      case 'insert':
        // For insert, original_text marks the position, insert after it
        await googleApi.insertText(
          docId,
          position.endIndex,
          suggestion.suggested_text,
          actualTabId
        );
        break;

      case 'comment_only':
        // No text change needed, just resolve any associated comment
        break;
    }

    return { success: true };
  } catch (error) {
    console.error('Error accepting suggestion:', error);
    return { error: error.message };
  }
}

/**
 * Reject a suggestion - remove highlighting
 */
async function rejectSuggestion(docId, suggestion, tabId = null) {
  try {
    // Re-fetch document to get current state
    const document = await googleApi.getDocument(docId, true);
    const parser = new DocumentParser();
    const parsed = parser.parse(document, tabId);
    const actualTabId = parsed.tabId;

    // Find current position of the text
    const position = parser.findTextPosition(
      suggestion.original_text,
      suggestion.context_before,
      suggestion.context_after
    );

    if (position) {
      // Remove highlight
      await googleApi.removeHighlight(
        docId,
        position.startIndex,
        position.endIndex,
        actualTabId
      );
    }

    return { success: true };
  } catch (error) {
    console.error('Error rejecting suggestion:', error);
    return { error: error.message };
  }
}

/**
 * Handle chat message
 */
async function handleChatMessage(docId, userMessage, suggestions, tabId = null) {
  try {
    // Ensure Claude API is initialized
    await initClaudeApi();
    if (!claudeApi) {
      return { error: 'API key not configured' };
    }

    // Use combined key for tab-aware context
    const contextKey = tabId ? `${docId}:${tabId}` : docId;

    // Update suggestions context if provided
    if (suggestions && suggestions.length > 0) {
      chatManager.setDocumentContext(contextKey, { suggestions });
    }

    // Add user message to history
    chatManager.addMessage(contextKey, 'user', userMessage);

    // Build system prompt with document context
    const systemPrompt = chatManager.buildSystemPrompt(contextKey);

    // Get conversation messages
    const messages = chatManager.getMessages(contextKey);

    // Send to Claude
    const reply = await claudeApi.sendChatMessage(systemPrompt, messages);

    // Add assistant response to history
    chatManager.addMessage(contextKey, 'assistant', reply);

    return { reply };
  } catch (error) {
    console.error('Error in chat:', error);
    return { error: error.message };
  }
}

/**
 * Message handler
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Handle async responses
  const handleAsync = async () => {
    switch (message.type) {
      case 'getSuggestions':
        return await getSuggestions(message.docId, message.tabId);

      case 'acceptSuggestion':
        return await acceptSuggestion(message.docId, message.suggestion, message.tabId);

      case 'rejectSuggestion':
        return await rejectSuggestion(message.docId, message.suggestion, message.tabId);

      case 'authenticate':
        try {
          await googleApi.authenticate(true);
          return { success: true };
        } catch (error) {
          return { success: false, error: error.message };
        }

      case 'checkAuth':
        const isAuth = await googleApi.checkAuth();
        return { authenticated: isAuth };

      case 'revokeAuth':
        await googleApi.revokeToken();
        return { success: true };

      case 'documentDetected':
        console.log('Document detected:', message.data);
        return { received: true };

      case 'sendChatMessage':
        return await handleChatMessage(message.docId, message.message, message.suggestions, message.tabId);

      case 'getChatHistory': {
        const historyKey = message.tabId ? `${message.docId}:${message.tabId}` : message.docId;
        return { history: chatManager.getHistory(historyKey) };
      }

      case 'clearChatHistory': {
        const clearKey = message.tabId ? `${message.docId}:${message.tabId}` : message.docId;
        chatManager.clearConversation(clearKey);
        return { success: true };
      }

      default:
        return { error: 'Unknown message type' };
    }
  };

  handleAsync().then(sendResponse);
  return true; // Indicates async response
});

// Initialize on install
chrome.runtime.onInstalled.addListener(() => {
  console.log('Claude Docs Editor installed');

  // Set up side panel to open on action click
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error('Error setting panel behavior:', error));
});

// Listen for storage changes to update API key
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === 'sync' && changes.anthropicApiKey) {
    initClaudeApi();
  }
});
