// Background Service Worker
// Orchestrates API calls and manages extension state

import { GoogleDocsAPI } from '../lib/google-api.js';
import { ClaudeAPI, getAttributionName, resolveModel } from '../lib/claude-api.js';
import { billingMode } from '../lib/billing.js';
import { attachmentKey, selectedAttachments } from '../lib/attachments.js';
import { CATALOG_KEY } from '../lib/model-catalog.js';
import { DocumentParser } from '../lib/document-parser.js';
import { ChatManager, conversationKey } from '../lib/chat-manager.js';
import { applyChatEdit, parseChatReply } from '../lib/chat-edits.js';
import { currentWritingMode, requireEditor, prepareSketch, parseWritingReply } from '../lib/writing.js';
import { draftEvidence, findMarkers, selectMarkers, suggestMarkers } from '../lib/tk.js';
import { readBlind, compareIntent } from '../lib/reader.js';
import { reviewRound, setDecision, trackIssue } from '../lib/review-rounds.js';
import { updateRecord } from '../lib/review-records.js';
import { compareReviews } from '../lib/multi-review.js';
import { StyleManager } from '../lib/style-manager.js';

// Initialize API clients
const googleApi = new GoogleDocsAPI();
const chatManager = new ChatManager();
const styleManager = new StyleManager();

// Cache for document data and suggestions
const documentCache = new Map();
const suggestionCache = new Map();

// Highlight color for suggestions (light yellow) — legacy fallback when
// suggest-mode batchUpdate is unavailable
const HIGHLIGHT_COLOR = { red: 1, green: 0.95, blue: 0.6 };

// Suggestions and comments are authored by the signed-in user's Google
// account, so the doc shows their name — this prefix makes it unmistakable
// in the comment text itself that the content came from an AI, and which one.
function aiAttribution(claudeApi) {
  return `🤖 ${getAttributionName(claudeApi.model)} (AI)`;
}

// Matches the banner whichever model wrote it, including the original
// "🤖 Claude (AI)" from before other models were supported
const AI_ATTRIBUTION_PATTERN = /^🤖 [^\n]*?\(AI\)/;

/**
 * Capability cache for Docs API features that are gated behind the Google
 * Workspace Developer Preview program (insertComment, writeMode SUGGEST,
 * accept/rejectSuggestion). For non-enrolled accounts these fail with 400/403,
 * so after the first failed attempt we remember and use the fallback path.
 * undefined = unknown (try it), true/false = known.
 */
const CAPABILITY_TTL = 24 * 60 * 60 * 1000; // re-probe daily in case access changes

async function getCapability(name) {
  const key = `capability_${name}`;
  const result = await chrome.storage.local.get(key);
  const entry = result[key];
  if (!entry || typeof entry !== 'object') return undefined;
  if (Date.now() - entry.time > CAPABILITY_TTL) return undefined;
  return entry.value;
}

async function setCapability(name, available) {
  await chrome.storage.local.set({
    [`capability_${name}`]: { value: available, time: Date.now() }
  });
}

/**
 * Post a comment anchored to a range in the doc.
 * Tries the Docs API (exact range anchor) first; falls back to a Drive API
 * comment with quoted text, which Google anchors best-effort.
 * @returns {{ posted: boolean, anchored: boolean }}
 */
async function postComment(api, docId, content, position, tabId, quotedText) {
  const available = await getCapability('docsComments');

  if (api && position && available !== false) {
    try {
      await api.insertAnchoredComments(docId, [{
        content,
        startIndex: position.startIndex,
        endIndex: position.endIndex
      }], tabId);
      if (available === undefined) await setCapability('docsComments', true).catch(() => {});
      return { posted: true, anchored: true };
    } catch (e) {
      if (e.stale) throw e;
      console.warn('Docs API anchored comment failed, falling back to Drive API:', e.message);
      if (available === undefined) await setCapability('docsComments', false);
    }
  }

  await googleApi.addComment(docId, content, quotedText || null);
  return { posted: true, anchored: false };
}

/**
 * Pull the created suggestion thread IDs out of a batchUpdate response.
 */
function extractCreatedSuggestionIds(response) {
  const ids = [];
  for (const sr of response?.suggestionResponses || []) {
    for (const id of sr.createdSuggestionIds || []) {
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/**
 * Apply one Claude suggestion to the doc as a native Google Docs suggested edit
 * (batchUpdate with writeMode SUGGEST). Returns the created suggestion IDs.
 */
async function applySuggestedEdit(api, docId, suggestion, tabId) {
  const { startIndex, endIndex } = suggestion.position;
  let response;

  switch (suggestion.type) {
    case 'replace':
      response = await api.replaceText(docId, startIndex, endIndex, suggestion.suggested_text, tabId, 'SUGGEST');
      break;
    case 'delete':
      response = await api.deleteText(docId, startIndex, endIndex, tabId, 'SUGGEST');
      break;
    case 'insert':
      // original_text marks the position; insert after it
      response = await api.insertText(docId, endIndex, suggestion.suggested_text, tabId, 'SUGGEST');
      break;
    default:
      return [];
  }

  return extractCreatedSuggestionIds(response);
}

// Snapshot the model and payment choice for one action. Changing a setting
// during generation must not relabel comments or authorize a paid request.
async function initClaudeApi(request = {}) {
  const { openrouterApiKey, claudeModel } = await chrome.storage.sync.get(['openrouterApiKey', 'claudeModel']);
  const model = resolveModel(claudeModel);
  // Neither step of the comprehension test may use reference files, even
  // when a stale sidebar includes a valid attachment version.
  const blind = request.type === 'blindRead' || request.type === 'compareIntent';
  const attachmentVersion = blind ? undefined : request.attachmentVersion;
  const keys = ['billingMode', 'fableIncluded'];
  const fileKey = attachmentKey(request.docId);
  if (attachmentVersion !== undefined) keys.push(fileKey);
  if (model.startsWith('~') || request.type === 'multiReview') keys.push(CATALOG_KEY);
  const local = await chrome.storage.local.get(keys);
  const mode = billingMode(local.billingMode);
  const files = selectedAttachments(local[fileKey], attachmentVersion);
  const autoTK = request.type === 'suggestTK' && request.automatic;
  if (autoTK && (mode === 'openrouter' || !request.billingMode)) {
    throw new Error('Automatic TK suggestions require subscription billing.');
  }
  if (request.billingMode && (request.billingMode !== mode || request.model !== model)) {
    throw new Error('The model or billing choice changed. Please try again.');
  }
  if (mode === 'openrouter' && !openrouterApiKey) {
    throw new Error('Add your OpenRouter API key in Settings or choose Subscription only.');
  }
  // Background operations (style learning) have no user to ask for a paid retry.
  const approveRetry = !autoTK && request.requestId && mode === 'preferred' ? async (target = model, phase) => {
    if (!openrouterApiKey) throw new Error('Subscription limit reached. No OpenRouter key is configured.');
    const reply = await chrome.runtime.sendMessage({
      type: 'confirmOpenRouter', requestId: request.requestId, model: target, ...(phase && { phase })
    }).catch(() => null);
    if (reply?.approved !== true) return false;
    const current = await chrome.storage.local.get(['billingMode', fileKey]);
    selectedAttachments(current[fileKey], attachmentVersion);
    const saved = await chrome.storage.sync.get(['openrouterApiKey', 'claudeModel']);
    return current.billingMode === mode && resolveModel(saved.claudeModel) === model &&
      saved.openrouterApiKey === openrouterApiKey;
  } : null;
  return new ClaudeAPI(openrouterApiKey, model, {
    mode, fableIncluded: local.fableIncluded, catalog: local[CATALOG_KEY], approveRetry
  }, files);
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
async function getSuggestions(docId, tabId, request) {
  try {
    await requireEditor();
    const { instructions } = request;
    const claudeApi = await initClaudeApi(request);

    sendProgress(10, 'Authenticating with Google...');

    // Authenticate with Google
    try {
      await googleApi.authenticate();
    } catch (authError) {
      console.error('Auth error:', authError);
      return { error: 'auth_required' };
    }

    sendProgress(25, 'Fetching document...');

    // Fetch document content (with tabs support). SUGGESTIONS_INLINE keeps the
    // returned indexes valid for batchUpdate even when suggestions are pending.
    const document = await googleApi.getDocument(docId, true, 'SUGGESTIONS_INLINE');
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

    sendProgress(50, 'Analyzing the document...');

    // Get editing preferences
    const { editingStyle, focusAreas } = await chrome.storage.sync.get([
      'editingStyle',
      'focusAreas'
    ]);

    // Get style context for the prompt
    const styleContext = await styleManager.buildStyleContext();

    // Get suggestions from Claude
    const result = await claudeApi.getEditingSuggestions(parsed.text, {
      editingStyle: editingStyle || 'balanced',
      focusAreas: focusAreas || ['grammar', 'clarity', 'conciseness', 'tone'],
      documentTitle: parsed.title,
      customInstructions: instructions,
      styleContext: styleContext || null
    });

    sendProgress(75, 'Validating suggestions...');

    const writer = googleApi.atRevision(docId, document.revisionId);
    // Validate suggestions against document
    const validatedSuggestions = [];
    for (const suggestion of result.suggestions) {
      const validation = parser.validateSuggestion(suggestion);
      const overlaps = validation.isValid && validatedSuggestions.some(({ position }) =>
        position.startIndex < validation.position.endIndex && validation.position.startIndex < position.endIndex);
      if (validation.isValid && !overlaps) {
        validatedSuggestions.push({
          ...suggestion,
          position: validation.position,
          targetTab: parsed.tabId,
          repeated: parsed.text.indexOf(suggestion.original_text) !== parsed.text.lastIndexOf(suggestion.original_text)
        });
      } else {
        console.warn('Skipped an ambiguous, missing or overlapping suggestion.');
      }
    }

    sendProgress(85, 'Adding suggested edits to the doc...');

    // Apply each edit to the doc as a native Google Docs suggestion.
    // Process in reverse order to maintain position accuracy.
    const sortedSuggestions = [...validatedSuggestions].sort(
      (a, b) => (b.position?.startIndex || 0) - (a.position?.startIndex || 0)
    );

    // Use the actual tabId from the parsed document (may differ from requested tabId)
    const actualTabId = parsed.tabId;

    // writeMode SUGGEST is Developer Preview — if it fails (account not
    // enrolled), fall back to the legacy highlight-plus-comment flow for
    // the remaining suggestions and remember for next time.
    let nativeSuggestMode = (await getCapability('suggestMode')) !== false;

    // Track what actually made it into the doc so the UI can report failures
    // instead of them vanishing into the console
    const docWrite = {
      skipped: result.suggestions.length - validatedSuggestions.length,
      suggested: 0,
      highlighted: 0,
      commentsPosted: 0,
      editsFailed: 0,
      commentsFailed: 0,
      firstError: null
    };
    const recordError = (e) => {
      if (!docWrite.firstError) docWrite.firstError = e.message || String(e);
    };

    // Whether the explanation can be posted as a reply inside the suggestion's
    // own thread (Developer Preview). When it can't, we fall back to a separate
    // comment anchored to the same passage.
    let suggestionReplies = await getCapability('suggestionReplies');

    const postAnchoredExplanation = async (suggestion, content) => {
      try {
        await postComment(writer, docId, content, suggestion.position, actualTabId, suggestion.original_text);
        docWrite.commentsPosted++;
      } catch (commentError) {
        if (commentError.stale) throw commentError;
        console.error('Could not post explanation comment:', commentError);
        docWrite.commentsFailed++;
        recordError(commentError);
      }
    };

    for (const suggestion of sortedSuggestions) {
      if (!suggestion.position) continue;
      await requireEditor();

      // Feedback-only items: an anchored comment, no text change
      if (suggestion.type === 'comment_only') {
        await postAnchoredExplanation(
          suggestion,
          `${aiAttribution(claudeApi)} — feedback [${suggestion.category}]:\n${suggestion.explanation}`
        );
        suggestion.applied = 'comment';
        continue;
      }

      let explained = false;

      if (nativeSuggestMode) {
        // If thread replies are known-unavailable, anchor the explanation as a
        // separate comment BEFORE the edit, while the indexes are still exact.
        if (suggestionReplies === false) {
          await postAnchoredExplanation(
            suggestion,
            `${aiAttribution(claudeApi)} — why I suggested this edit [${suggestion.category}]:\n${suggestion.explanation}`
          );
          explained = true;
        }

        try {
          suggestion.suggestionIds = await applySuggestedEdit(writer, docId, suggestion, actualTabId);
          suggestion.applied = 'suggested';
          docWrite.suggested++;

          // Preferred: explanation as a reply in the suggestion's own thread,
          // so it shows in the same margin card as the change itself
          if (!explained) {
            try {
              if (!suggestion.suggestionIds?.length) {
                throw new Error('No suggestion ID returned to reply to');
              }
              await writer.addSuggestionReply(
                docId,
                suggestion.suggestionIds[0],
                `${aiAttribution(claudeApi)} [${suggestion.category}]: ${suggestion.explanation}`
              );
              docWrite.commentsPosted++;
              if (suggestionReplies === undefined) {
                suggestionReplies = true;
                await setCapability('suggestionReplies', true);
              }
            } catch (replyError) {
              if (replyError.stale) throw replyError;
              console.warn('Suggestion-thread reply failed, using anchored comment:', replyError.message);
              suggestionReplies = false;
              await setCapability('suggestionReplies', false);
              await postAnchoredExplanation(
                suggestion,
                `${aiAttribution(claudeApi)} — why I suggested this edit [${suggestion.category}]:\n${suggestion.explanation}`
              );
            }
          }
          continue;
        } catch (suggestError) {
          if (suggestError.stale) throw suggestError;
          console.warn('Suggest-mode edit failed (Developer Preview not enabled?), falling back to highlights:', suggestError);
          nativeSuggestMode = false;
          await setCapability('suggestMode', false);
        }
      }

      // Legacy fallback: comment carrying the suggested text (unless one was
      // already anchored above), plus a highlight marking the passage
      if (!explained) {
        await postAnchoredExplanation(
          suggestion,
          `${aiAttribution(claudeApi)} — suggested edit [${suggestion.category}]:\n${suggestion.explanation}\n\nSuggested: ${suggestion.suggested_text || '(delete)'}`
        );
      }

      try {
        await writer.highlightText(
          docId,
          suggestion.position.startIndex,
          suggestion.position.endIndex,
          HIGHLIGHT_COLOR,
          actualTabId
        );
        suggestion.applied = 'highlighted';
        docWrite.highlighted++;
      } catch (highlightError) {
        if (highlightError.stale) throw highlightError;
        console.error('Error highlighting:', highlightError);
        docWrite.editsFailed++;
        recordError(highlightError);
        // Continue with other suggestions
      }
    }

    if (docWrite.suggested > 0) {
      await setCapability('suggestMode', true);
    }

    // Post the overall assessment as a comment anchored to the start of the
    // document. Safe to do after the edits: the anchor is at the lowest index,
    // which suggested edits further down don't shift.
    const overview = result.overview || '';
    if (overview) {
      await requireEditor();
      try {
        const overviewPosition = parser.getDocumentRange(0, Math.min(parsed.text.length, 80));
        await postComment(
          writer, docId,
          `${aiAttribution(claudeApi)} — overall feedback on this document:\n\n${overview}`,
          overviewPosition,
          actualTabId,
          null
        );
        docWrite.commentsPosted++;
      } catch (overviewError) {
        console.error('Could not post overview comment:', overviewError);
        docWrite.commentsFailed++;
        recordError(overviewError);
      }
    }

    // Sort suggestions by document position (top to bottom)
    validatedSuggestions.sort(
      (a, b) => (a.position?.startIndex || 0) - (b.position?.startIndex || 0)
    );

    // Cache suggestions
    suggestionCache.set(docId, validatedSuggestions);

    // Store context in chat manager for later discussions
    const contextDocId = conversationKey(docId, tabId);
    chatManager.setDocumentContext(contextDocId, {
      text: parsed.text,
      title: parsed.title,
      tabId: parsed.tabId,
      tabs: parsed.tabs,
      suggestions: validatedSuggestions
    });

    sendProgress(100, 'Done!');

    return { suggestions: validatedSuggestions, docWrite, overview };
  } catch (error) {
    console.error('Error getting suggestions:', error);
    return { error: error.message };
  }
}

/**
 * Get a human-like review of a document: overall impressions in the sidebar
 * plus margin comments anchored to passages in the Google Doc.
 * @param {string} docId - The document ID
 * @param {string|null} tabId - The tab ID (for multi-tab documents)
 * @param {Object} options - { persona, instructions, postComments }
 */
async function getReview(docId, tabId, request) {
  try {
    const { persona = 'balanced', instructions = null, postComments = true } = request;
    const claudeApi = await initClaudeApi(request);

    sendProgress(10, 'Authenticating with Google...');

    try {
      await googleApi.authenticate();
    } catch (authError) {
      console.error('Auth error:', authError);
      return { error: 'auth_required' };
    }

    sendProgress(25, 'Fetching document...');

    const document = await googleApi.getDocument(docId, true, 'SUGGESTIONS_INLINE');
    const parser = new DocumentParser();
    const parsed = parser.parse(document, tabId);

    if (!parsed.text.trim()) {
      return { error: 'Document is empty' };
    }

    const multi = request.type === 'multiReview';
    if (!multi) sendProgress(45, 'Reading like a human reviewer...');

    const styleContext = await styleManager.buildStyleContext();

    const options = {
      mode: await currentWritingMode(request.writingMode),
      persona,
      documentTitle: parsed.title,
      customInstructions: instructions,
      styleContext: styleContext || null
    };
    if (multi) {
      const progress = (done, total, comparing = false) => {
        chrome.runtime.sendMessage({
          type: 'panelProgress', requestId: request.requestId,
          progress: comparing ? 85 : 30 + 45 * done / total,
          text: comparing ? 'Comparing independent reviews…' : `Reviewed by ${done} of ${total} models…`
        }).catch(() => {});
      };
      progress(0, request.models?.length);
      // Deliberately return before creating a writer or posting a Drive comment.
      return await compareReviews(claudeApi, request, parsed.text, options, progress);
    }
    const review = await claudeApi.getDocumentReview(parsed.text, options);

    sendProgress(75, 'Adding margin comments to the doc...');

    const writer = postComments && document.revisionId ? googleApi.atRevision(docId, document.revisionId) : null;
    // Post each margin comment to the Google Doc, anchored to its quote
    const kindLabels = {
      praise: '👏 Praise',
      question: '❓ Question',
      confusion: '🌀 Confusion',
      suggestion: '💡 Suggestion',
      pushback: '⚔️ Pushback'
    };

    for (const comment of review.comments) {
      comment.posted = false;
      if (!postComments) continue;

      // Anchor the comment to the quoted passage's exact range when we can
      // find it; postComment falls back to a Drive API quoted comment.
      const position = comment.quote ? parser.findTextPosition(comment.quote) : null;
      if (!position) continue;

      try {
        const result = await postComment(
          writer, docId,
          `${aiAttribution(claudeApi)} — ${kindLabels[comment.kind] || comment.kind}:\n${comment.comment}`,
          position,
          parsed.tabId,
          comment.quote || null
        );
        comment.posted = true;
        comment.anchored = result.anchored;
      } catch (commentError) {
        if (commentError.stale) throw commentError;
        console.warn('Could not post review comment:', commentError);
      }
    }

    // Store context so the chat can discuss the review
    const contextKey = conversationKey(docId, tabId);
    chatManager.setDocumentContext(contextKey, {
      text: parsed.text,
      title: parsed.title,
      tabId: parsed.tabId,
      tabs: parsed.tabs
    });

    sendProgress(100, 'Done!');

    return { review };
  } catch (error) {
    console.error('Error getting review:', error);
    return { error: error.message };
  }
}

// Never remove formatting from an approximate match.
async function findAndRemoveHighlight(docId, suggestion, tabId = null) {
  if (suggestion.applied !== 'highlighted') throw new Error('No matching highlight was created.');
  const document = await googleApi.getDocument(docId, true, 'SUGGESTIONS_INLINE');
  const parser = new DocumentParser();
  const parsed = parser.parse(document, tabId);
  const { original_text: original, context_before: before, context_after: after } = suggestion;
  const position = parser.findTextPosition(original, before, after);
  // If a duplicate disappeared, the remaining instance might be the wrong one.
  const lostAnchor = suggestion.repeated && position && (
    !parsed.text.slice(0, position.textStart).endsWith(before || '') ||
    !parsed.text.slice(position.textEnd).startsWith(after || ''));
  if (!position || lostAnchor || suggestion.targetTab !== parsed.tabId) {
    throw new Error('Passage changed or matches more than once. No change made.');
  }
  const writer = googleApi.atRevision(docId, document.revisionId);
  await writer.removeHighlight(docId, position.startIndex, position.endIndex, parsed.tabId);
  return { position, actualTabId: parsed.tabId, writer };
}

/**
 * Accept a suggestion - apply the change
 */
async function acceptSuggestion(docId, suggestion, tabId = null) {
  try {
    // Native suggested edit: accept the suggestion thread(s) via the Docs API.
    // AcceptSuggestionRequest is Developer Preview, so it can fail for accounts
    // not in the program — in that case the user accepts it in the Docs UI.
    if (suggestion.applied === 'suggested') {
      if (tabId && suggestion.targetTab !== tabId) throw new Error('The active tab changed.');
      if (suggestion.suggestionIds?.length) {
        try {
          await googleApi.acceptSuggestions(docId, suggestion.suggestionIds);
          return { success: true };
        } catch (acceptError) {
          console.warn('Programmatic accept unavailable:', acceptError.message);
        }
      }
      return { success: false, manualAction: 'accept' };
    }

    // Comment-only suggestions have nothing to apply
    if (suggestion.applied === 'comment' || suggestion.type === 'comment_only') {
      return { success: true };
    }

    const result = await findAndRemoveHighlight(docId, suggestion, tabId);

    const { position, actualTabId, writer } = result;
    switch (suggestion.type) {
      case 'replace':
        await writer.replaceText(
          docId,
          position.startIndex,
          position.endIndex,
          suggestion.suggested_text,
          actualTabId
        );
        break;

      case 'delete':
        await writer.deleteText(
          docId,
          position.startIndex,
          position.endIndex,
          actualTabId
        );
        break;

      case 'insert':
        // For insert, original_text marks the position, insert after it
        await writer.insertText(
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
 * Reject or dismiss a suggestion - reject the native suggested edit,
 * or remove highlighting in the legacy flow
 */
async function rejectSuggestion(docId, suggestion, tabId = null) {
  try {
    // Native suggested edit: reject the suggestion thread(s) via the Docs API.
    // RejectSuggestionRequest is Developer Preview, so it can fail for accounts
    // not in the program — in that case the user rejects it in the Docs UI.
    if (suggestion.applied === 'suggested') {
      if (tabId && suggestion.targetTab !== tabId) throw new Error('The active tab changed.');
      if (suggestion.suggestionIds?.length) {
        try {
          await googleApi.rejectSuggestions(docId, suggestion.suggestionIds);
          return { success: true };
        } catch (rejectError) {
          console.warn('Programmatic reject unavailable:', rejectError.message);
        }
      }
      return { success: false, manualAction: 'reject' };
    }

    // Comment-only suggestions have nothing to undo in the doc
    if (suggestion.applied === 'comment' || suggestion.type === 'comment_only') {
      return { success: true };
    }

    await findAndRemoveHighlight(docId, suggestion, tabId);
    return { success: true };
  } catch (error) {
    console.error('Error rejecting suggestion:', error);
    return { error: error.message };
  }
}

// Fetch a fresh draft for each turn. A missing tab or failed fetch must never
// silently substitute text cached from an earlier version.
async function ensureDocumentContext(contextKey, docId, tabId = null) {
  await googleApi.authenticate();
  const document = await googleApi.getDocument(docId, true, 'SUGGESTIONS_INLINE');
  const parser = new DocumentParser();
  const parsed = parser.parse(document, tabId);
  chatManager.setDocumentContext(contextKey, parsed);
  return { document, parser, parsed };
}

/**
 * Claude's own comments are posted under the user's Google account, so the
 * only reliable way to tell them apart from the human's is the attribution
 * prefix the extension writes on every comment it posts.
 */
function isClaudePost(content) {
  return typeof content === 'string' && AI_ATTRIBUTION_PATTERN.test(content.trimStart());
}

/**
 * Strip the attribution prefix so Claude doesn't see (or echo) its own banner.
 */
function stripAttribution(content) {
  let text = String(content || '').trim();
  const banner = text.match(AI_ATTRIBUTION_PATTERN);
  if (!banner) return text;

  text = text.substring(banner[0].length);

  // The banner is followed by an optional "— label" and a colon, then the body
  const newlineIdx = text.indexOf('\n');
  const head = newlineIdx === -1 ? text : text.substring(0, newlineIdx);
  if (/^\s*(—[^:]*)?:?\s*$/.test(head)) {
    text = newlineIdx === -1 ? '' : text.substring(newlineIdx + 1);
  } else {
    text = text.replace(/^\s*(—[^:\n]*)?:\s*/, '');
  }

  return text.trim();
}

/**
 * Flatten a Drive comment plus its replies into a thread we can reason about.
 */
function normalizeThread(comment) {
  const toPost = (post, isRoot) => ({
    id: post.id,
    author: post.author?.displayName || 'Unknown',
    createdTime: post.createdTime || '',
    isClaude: isClaudePost(post.content),
    content: stripAttribution(post.content),
    isRoot
  });

  const posts = [
    toPost(comment, true),
    ...(comment.replies || []).filter(r => !r.deleted && r.content?.trim()).map(r => toPost(r, false))
  ];

  const last = posts[posts.length - 1];
  // The AI posts under the user's account too. Keep human-started personal
  // threads opt-in even after the AI has answered once.
  const personal = comment.author?.me === true && !posts[0].isClaude;
  const eligible = personal || posts.some(p => p.isClaude);

  return {
    id: comment.id,
    modifiedTime: comment.modifiedTime,
    quote: comment.quotedFileContent?.value || '',
    resolved: Boolean(comment.resolved),
    posts,
    lastPost: last,
    personal,
    needsReply: eligible && !comment.deleted && !comment.resolved && !!comment.content?.trim()
      && !last.isRoot && !last.isClaude
  };
}

/**
 * Only send eligible threads to the sidebar. Checking never calls the model.
 */
async function getCommentThreads(docId) {
  try {
    await googleApi.authenticate();
    const { comments } = await googleApi.listComments(docId);
    const threads = (comments || [])
      .map(normalizeThread)
      .filter(thread => thread.needsReply);

    return { threads, awaitingReply: threads.length };
  } catch (error) {
    console.error('Error listing comment threads:', error);
    return { error: error.message };
  }
}

const pendingReplies = new Set();

// Drive updates modifiedTime when a comment or any of its replies changes.
// Recheck the target both before generating and just before posting.
async function readReplyTarget(docId, threadId, target) {
  const thread = normalizeThread(await googleApi.getComment(docId, threadId));
  if (!thread.needsReply || thread.id !== threadId || !target?.lastPostId ||
      target.lastPostId !== thread.lastPost.id || target.modifiedTime !== thread.modifiedTime ||
      target.personal !== thread.personal) {
    throw new Error('The thread changed or no longer needs a reply. Click Check to refresh.');
  }
  return thread;
}

/**
 * Generate and post an AI reply to one comment thread.
 * The whole document goes along as context, with the commented passage marked
 * in place, so the reply reads the passage where it actually sits.
 */
async function replyToCommentThread(docId, threadId, tabId, request) {
  const { persona = 'balanced', instructions = null, target } = request;
  const key = `${docId}:${threadId}`;
  if (pendingReplies.has(key)) return { error: 'A reply is already in progress.' };
  pendingReplies.add(key);
  try {
    const claudeApi = await initClaudeApi(request);

    await googleApi.authenticate();

    const thread = await readReplyTarget(docId, threadId, target);

    const contextKey = conversationKey(docId, tabId);
    await ensureDocumentContext(contextKey, docId, tabId);
    const conversation = chatManager.getConversation(contextKey);

    const documentContext = conversation.documentText
      ? chatManager.buildDocumentSection(conversation.documentText, thread.quote || null)
      : '';

    const styleContext = await styleManager.buildStyleContext();

    const replyText = (await claudeApi.getCommentReply(documentContext, thread.posts, {
      mode: await currentWritingMode(request.writingMode),
      persona,
      documentTitle: conversation.documentTitle,
      quote: thread.quote || null,
      customInstructions: instructions,
      styleContext: styleContext || null
    })).trim();

    if (!replyText) {
      return { error: 'The model returned an empty reply' };
    }
    await readReplyTarget(docId, threadId, target);

    await googleApi.replyToComment(docId, threadId, `${aiAttribution(claudeApi)}:\n${replyText}`);

    return { threadId, reply: replyText, quote: thread.quote };
  } finally {
    pendingReplies.delete(key);
  }
}

/**
 * Handle chat message
 */
async function handleChatMessage(docId, userMessage, suggestions, tabId, request) {
  const { instructions = null, selection = null } = request;
  const contextKey = conversationKey(docId, tabId);
  const { task, sourceId } = request;
  return chatManager.sendMessage(contextKey, userMessage, selection, async (messages, history) => {
    const mode = await currentWritingMode(request.writingMode);
    const brief = prepareSketch(task, sourceId, history, messages, selection) || userMessage;
    const claudeApi = await initClaudeApi(request);

    // Every chat turn gets the whole document as context — including turns
    // about a selected passage, which only makes sense read in context.
    const { parser } = await ensureDocumentContext(contextKey, docId, tabId);

    // Update suggestions context if provided
    if (suggestions && suggestions.length > 0) {
      chatManager.setDocumentContext(contextKey, { suggestions });
    }

    // Update instructions if provided
    if (instructions !== undefined) {
      chatManager.setDocumentContext(contextKey, { instructions });
    }

    // Build system prompt with document context and style
    const styleContext = await styleManager.buildStyleContext();
    const systemPrompt = chatManager.buildSystemPrompt(contextKey, styleContext || null, { selection, mode, task });
    const answer = await claudeApi.sendChatMessage(systemPrompt, messages);
    if (mode === 'editor' && !task) return parseChatReply(answer, parser, selection);
    return parseWritingReply(answer, task, brief);
  }, request.refineId);
}

// Exclude pending suggestions so a reader sees only what the author has
// committed to the draft. Return body text only, without title or metadata.
async function readDraft({ docId, tabId }, api = googleApi, allowEmpty = false) {
  await api.authenticate();
  const document = await api.getDocument(docId, true, 'PREVIEW_WITHOUT_SUGGESTIONS');
  const { text } = new DocumentParser().parse(document, tabId);
  if (!allowEmpty && !text.trim()) throw new Error('This Docs tab has no draft text.');
  return text;
}

/**
 * Message handler
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Handle async responses
  const handleAsync = async () => {
    switch (message.type) {
      case 'getSuggestions':
        return await getSuggestions(message.docId, message.tabId, message);

      case 'scanTK':
      case 'suggestTK': {
        const api = message.automatic ? new GoogleDocsAPI({interactive:false}) : googleApi;
        const draft = await readDraft(message, api, true);
        const items = findMarkers(draft);
        if (message.type === 'scanTK') {
          const source = draftEvidence(draft);
          const present = (message.quotes || []).filter(quote => source.includes(quote));
          return {items, present};
        }
        const selected = selectMarkers(items, message.targets);
        const mode = await currentWritingMode(message.writingMode);
        const client = await initClaudeApi(message);
        const answers = await suggestMarkers(client, draft, selected, mode, message.instructions);
        return {answers};
      }

      case 'reviewRound':
        return updateRecord(chatManager, 'rounds', message, async record => {
          const client = await initClaudeApi(message);
          const draft = await readDraft(message);
          return reviewRound(client, record, draft, message);
        });

      case 'trackIssue':
        return updateRecord(chatManager, 'rounds', message,
          record => trackIssue(record, message.point, message.quote));

      case 'reviewDecision':
        return updateRecord(chatManager, 'rounds', message,
          record => setDecision(record, message.issueId, message.dismissed));

      case 'clearRounds':
        return updateRecord(chatManager, 'rounds', message);

      case 'blindRead':
        return updateRecord(chatManager, 'reader', message, async record => {
          const client = await initClaudeApi(message);
          const draft = await readDraft(message);
          const current = await readBlind(client, draft);
          return { current, previous: record?.current };
        });

      case 'compareIntent':
        return updateRecord(chatManager, 'reader', message, async record => {
          const client = await initClaudeApi(message);
          const current = await compareIntent(client, record?.current, message.intent);
          return { ...record, current };
        });

      case 'clearReadings':
        return updateRecord(chatManager, 'reader', message);

      case 'multiReview':
      case 'getReview':
        return await getReview(message.docId, message.tabId, message);

      case 'acceptSuggestion':
        await requireEditor();
        return await acceptSuggestion(message.docId, message.suggestion, message.tabId);

      case 'rejectSuggestion':
        await requireEditor();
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
        return await handleChatMessage(message.docId, message.message, message.suggestions, message.tabId, message);

      case 'applyChatEdit': {
        const key = conversationKey(message.docId, message.tabId);
        await requireEditor();
        return applyChatEdit(chatManager, googleApi, key, message, requireEditor);
      }

      case 'getCommentThreads':
        return await getCommentThreads(message.docId);

      case 'replyToCommentThread':
        return await replyToCommentThread(message.docId, message.threadId, message.tabId, message);

      case 'getChatHistory': {
        const historyKey = conversationKey(message.docId, message.tabId);
        return { history: await chatManager.getHistory(historyKey) };
      }

      case 'clearChatHistory': {
        const clearKey = conversationKey(message.docId, message.tabId);
        await chatManager.clearConversation(clearKey);
        return { success: true };
      }

      // Style Manager message handlers
      case 'getSamples': {
        const samples = await styleManager.getWritingSamples();
        return { samples };
      }

      case 'saveSample': {
        await styleManager.saveWritingSample(message.text, message.label);
        return { success: true };
      }

      case 'removeSample': {
        await styleManager.removeWritingSample(message.index);
        return { success: true };
      }

      case 'getStyleProfile': {
        const profile = await styleManager.getStyleProfile();
        const totalFeedbackCount = await styleManager.getTotalFeedbackCount();
        return { profile, totalFeedbackCount };
      }

      case 'setStyleProfile': {
        await styleManager.setStyleProfile(message.profile);
        return { success: true };
      }

      case 'getStyleContext': {
        const ctx = await styleManager.buildStyleContext();
        return { styleContext: ctx };
      }

      case 'recordFeedback': {
        const shouldRegen = await styleManager.recordFeedback(message.suggestion, message.decision);
        if (shouldRegen) {
          // Trigger profile regeneration in the background
          try {
            const claudeApi = await initClaudeApi();
            await styleManager.generateStyleProfile(claudeApi);
            console.log('Style profile regenerated after feedback threshold');
          } catch (regenError) {
            console.warn('Failed to regenerate style profile:', regenError);
          }
        }
        return { success: true, profileRegenerated: shouldRegen };
      }

      case 'resetStyleData': {
        await styleManager.resetAll();
        return { success: true };
      }

      default:
        return { error: 'Unknown message type' };
    }
  };

  handleAsync().then(sendResponse, error => sendResponse({ error: error.message }));
  return true; // Indicates async response
});

// Initialize on install
chrome.runtime.onInstalled.addListener(() => {
  console.log('Claude Docs Editor installed');

  // Set up side panel to open on action click
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error('Error setting panel behavior:', error));
});
