import { editForHistory } from './chat-edits.js';
import { writingInstructions } from './writing.js';

// Google Docs can open the first tab with or without ?tab=t.0.
export function conversationKey(docId, tabId) {
  return `${docId}:${tabId || 't.0'}`;
}

const MAX_EXCHANGES = 20;

export class ChatManager {
  constructor() {
    // Keep document snapshots and suggestions out of persistent storage.
    this.conversations = new Map();
    this.pending = new Map();
  }

  /**
   * Get or create conversation for a document
   */
  getConversation(docId) {
    if (!this.conversations.has(docId)) {
      this.conversations.set(docId, {
        documentText: '',
        documentTitle: '',
        documentFetchedAt: 0,
        tabId: null,
        tabs: [],
        suggestions: [],
        instructions: ''
      });
    }
    return this.conversations.get(docId);
  }

  /**
   * Set document context for a conversation
   */
  setDocumentContext(docId, { text, title, suggestions, tabId, tabs, instructions }) {
    const conversation = this.getConversation(docId);
    if (text !== undefined) {
      conversation.documentText = text;
      conversation.documentFetchedAt = Date.now();
    }
    if (title) conversation.documentTitle = title;
    if (suggestions) conversation.suggestions = suggestions;
    if (tabId !== undefined) conversation.tabId = tabId;
    if (tabs) conversation.tabs = tabs;
    if (instructions !== undefined) conversation.instructions = instructions || '';
  }

  // A second sidebar can open or clear the conversation mid-request. Order
  // operations per tab so a late answer cannot restore a cleared exchange.
  async inOrder(key, operation) {
    const previous = this.pending.get(key) || Promise.resolve();
    const next = previous.then(operation, operation);
    this.pending.set(key, next);
    try {
      return await next;
    } finally {
      if (this.pending.get(key) === next) this.pending.delete(key);
    }
  }

  async readHistory(key) {
    const name = `chat:${key}`;
    const stored = await chrome.storage.local.get(name);
    return stored[name] || [];
  }

  getHistory(key) {
    return this.inOrder(key, () => this.readHistory(key));
  }

  clearConversation(key) {
    return this.inOrder(key, async () => {
      await chrome.storage.local.remove(`chat:${key}`);
      this.conversations.delete(key);
    });
  }

  sendMessage(key, content, selection, getReply, refineId = null) {
    return this.inOrder(key, async () => {
      const history = await this.readHistory(key);
      history.push({ role: 'user', content, selection });

      // Preserve the exact selection for follow-ups, but show the original
      // question in the sidebar and send only role/content to the model.
      const messages = history.map(({ role, content, selection, edit, options, sketch }) => {
        if (selection) content = `Selected passage:\n"${selection}"\n\n${content}`;
        if (edit) content += editForHistory(edit);
        if (options) content += '\nAlternatives: ' + JSON.stringify(options);
        if (sketch) content = `Sketch (${sketch.stage}): ` + content;
        return { role, content };
      });
      if (refineId) {
        const previous = history.find(turn => turn.edit?.id === refineId)?.edit;
        if (!previous || previous.original !== selection) throw new Error('That rewrite is no longer in this chat.');
        messages.at(-1).content = 'Refine this proposed version: ' + JSON.stringify(previous.replacement) +
          '\n\n' + messages.at(-1).content;
      }
      const answer = await getReply(messages, history);
      const reply = typeof answer === 'string' ? answer : answer?.reply;
      if (!reply?.trim()) throw new Error('The model returned an empty reply.');

      // Store the preview with this exact turn so an older revision can be chosen.
      const assistant = { role: 'assistant', content: reply };
      if (answer?.edit) assistant.edit = answer.edit;
      if (answer?.options) assistant.options = answer.options;
      if (answer?.sketch) assistant.sketch = answer.sketch;
      history.push(assistant);
      const recent = history.slice(-2 * MAX_EXCHANGES);
      try {
        await chrome.storage.local.set({ [`chat:${key}`]: recent });
        return { reply, history: recent };
      } catch (error) {
        return { reply, history: recent, warning: `Could not save this exchange. ${error.message}` };
      }
    });
  }

  /**
   * Build system prompt with document context
   */
  buildSystemPrompt(docId, styleContext = null, options = {}) {
    const { selection = null } = options;
    const conversation = this.getConversation(docId);

    let prompt = `You are an AI assistant helping a user edit and improve their Google Doc.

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

    // Add the document itself — whole document whenever it fits, with the
    // user's selected passage marked inline so it can be read in context
    if (conversation.documentText) {
      prompt += this.buildDocumentSection(conversation.documentText, selection);
    }

    // Add suggestions context if available
    if (options.mode === 'editor' && conversation.suggestions && conversation.suggestions.length > 0) {
      prompt += `\n\nCurrent Editing Suggestions:\n`;
      conversation.suggestions.forEach((s, i) => {
        prompt += `\n${i + 1}. [${s.category}] "${s.original_text}" → "${s.suggested_text}"\n   Reason: ${s.explanation}`;
      });
    }

    return prompt + '\n' + writingInstructions(options.mode, options.task);
  }

  /**
   * Render the document-context block of the system prompt.
   *
   * The whole document is included whenever it fits the character budget. If
   * the user has selected a passage, that passage is marked inline so Claude
   * can see exactly where it sits, and is told to interpret it in context.
   */
  buildDocumentSection(documentText, selection = null) {
    const located = this.locateSelection(documentText, selection);
    const totalChars = documentText.length;

    let body;
    let scopeNote = 'The complete document is included below.';

    if (totalChars <= ChatManager.DOC_CONTEXT_CHAR_BUDGET) {
      body = located ? this.insertSelectionMarkers(documentText, located) : documentText;
    } else if (located) {
      // Too long to send whole: send a window centred on the selection so the
      // passage still arrives with its surrounding context.
      const half = Math.floor(ChatManager.DOC_CONTEXT_CHAR_BUDGET / 2);
      const winStart = this.snapToParagraph(documentText, Math.max(0, located.start - half), 'start');
      const winEnd = this.snapToParagraph(documentText, Math.min(totalChars, located.end + half), 'end');
      const excerpt = this.insertSelectionMarkers(documentText.substring(winStart, winEnd), {
        start: located.start - winStart,
        end: located.end - winStart
      });
      body = [
        winStart > 0 ? '[... earlier portion of the document omitted for length ...]\n' : '',
        excerpt,
        winEnd < totalChars ? '\n[... later portion of the document omitted for length ...]' : ''
      ].join('');
      scopeNote = `The document is ${totalChars.toLocaleString()} characters long, so the excerpt below is the region surrounding the selected passage rather than the full text.`;
    } else {
      body = documentText.substring(0, ChatManager.DOC_CONTEXT_CHAR_BUDGET) +
        '\n\n[... rest of the document omitted for length ...]';
      scopeNote = `The document is ${totalChars.toLocaleString()} characters long; the opening ${ChatManager.DOC_CONTEXT_CHAR_BUDGET.toLocaleString()} characters are included below.`;
    }

    let section = `\n\n---\nDocument Content (${scopeNote})\n\n${body}\n---`;

    if (selection && located) {
      const { paragraphNumber, totalParagraphs, percent } = this.describeLocation(documentText, located);
      section += `

The user's question is about a specific passage they selected in the document. That passage is marked inline above between ${ChatManager.SELECTION_START_MARKER} and ${ChatManager.SELECTION_END_MARKER} — those markers are annotations for you, not text in the document, so never quote or reproduce them.

Where the passage sits: paragraph ${paragraphNumber} of ${totalParagraphs}, roughly ${percent}% of the way through the document.${located.approximate ? ' (Located approximately — the selection did not match the document character-for-character, so the marked span may be slightly off.)' : ''}

Answer about that passage, but read it in the context of the whole document: what precedes and follows it, the argument or narrative it belongs to, terms defined elsewhere, and whether it does its job in that position. Do not treat it as standalone text.`;
    } else if (selection) {
      section += `

The user's question is about a passage they selected, quoted in their message. That selection could not be uniquely located. Ask for a longer passage rather than guessing which occurrence to change.`;
    }

    return section;
  }

  /**
   * Find where a selected passage sits in the document text.
   * Falls back through exact, whitespace-insensitive, case-insensitive, and
   * opening-fragment matching, since selections arrive via the clipboard and
   * rarely match the API's text character-for-character.
   */
  locateSelection(documentText, selection) {
    if (!documentText || !selection) return null;

    const needle = String(selection).trim();
    if (needle.length < 3) return null;

    const exact = documentText.indexOf(needle);
    if (exact !== -1) {
      if (documentText.indexOf(needle, exact + 1) !== -1) return null;
      return { start: exact, end: exact + needle.length, approximate: false };
    }

    const loose = this.findLooseMatch(documentText, needle);
    if (loose === false) return null;
    if (loose) return { ...loose, approximate: false };

    // Last resort: match just the opening of the selection
    const head = needle.split('\n')[0].trim().substring(0, 80);
    if (head.length >= 12) {
      const headMatch = this.findLooseMatch(documentText, head);
      if (headMatch) {
        return {
          start: headMatch.start,
          end: Math.min(documentText.length, headMatch.start + needle.length),
          approximate: true
        };
      }
    }

    return null;
  }

  /**
   * Match `needle` in `documentText` ignoring whitespace differences (and then
   * letter case), returning offsets into the original text.
   */
  findLooseMatch(documentText, needle) {
    const normalizedNeedle = needle.replace(/\s+/g, ' ').trim();
    if (!normalizedNeedle) return null;

    let normalized = '';
    const indexMap = []; // normalized offset -> original offset
    let pendingSpace = false;

    for (let i = 0; i < documentText.length; i++) {
      const ch = documentText[i];
      if (/\s/.test(ch)) {
        if (normalized.length > 0) pendingSpace = true;
        continue;
      }
      if (pendingSpace) {
        normalized += ' ';
        indexMap.push(i);
        pendingSpace = false;
      }
      normalized += ch;
      indexMap.push(i);
    }

    let query = normalizedNeedle;
    let idx = normalized.indexOf(query);
    let length = normalizedNeedle.length;
    if (idx === -1) {
      normalized = normalized.toLowerCase();
      query = normalizedNeedle.toLowerCase();
      idx = normalized.indexOf(query);
    }
    if (idx === -1) return null;
    if (normalized.indexOf(query, idx + 1) !== -1) return false;

    const start = indexMap[idx];
    const end = indexMap[idx + length - 1] + 1;
    return { start, end };
  }

  /**
   * Wrap the located span in visible markers so Claude can see the selection
   * in place rather than as a detached quote.
   */
  insertSelectionMarkers(text, located) {
    const start = Math.max(0, Math.min(text.length, located.start));
    const end = Math.max(start, Math.min(text.length, located.end));
    return text.substring(0, start) +
      ChatManager.SELECTION_START_MARKER +
      text.substring(start, end) +
      ChatManager.SELECTION_END_MARKER +
      text.substring(end);
  }

  /**
   * Describe where the selection sits: paragraph number and progress through
   * the document.
   */
  describeLocation(documentText, located) {
    const lines = documentText.split('\n');
    const lineIndex = documentText.substring(0, located.start).split('\n').length - 1;
    const paragraphNumber = lines.slice(0, lineIndex + 1).filter(l => l.trim().length > 0).length || 1;
    const totalParagraphs = lines.filter(l => l.trim().length > 0).length || 1;
    const percent = documentText.length
      ? Math.round((located.start / documentText.length) * 100)
      : 0;
    return { paragraphNumber, totalParagraphs, percent };
  }

  /**
   * Move an excerpt boundary out to the nearest paragraph break so windows
   * don't start or end mid-sentence.
   */
  snapToParagraph(documentText, index, edge) {
    if (edge === 'start') {
      if (index <= 0) return 0;
      const nl = documentText.lastIndexOf('\n', index);
      return nl === -1 ? 0 : nl + 1;
    }
    if (index >= documentText.length) return documentText.length;
    const nl = documentText.indexOf('\n', index);
    return nl === -1 ? documentText.length : nl;
  }
}

// Roughly 15k tokens of document — large enough for nearly every doc to be
// sent whole, small enough to leave room for history and the reply.
ChatManager.DOC_CONTEXT_CHAR_BUDGET = 60000;
ChatManager.SELECTION_START_MARKER = '\u27e6SELECTED PASSAGE START\u27e7';
ChatManager.SELECTION_END_MARKER = '\u27e6SELECTED PASSAGE END\u27e7';

export default ChatManager;
