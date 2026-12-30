// Google Docs and Drive API wrapper

const DOCS_API_BASE = 'https://docs.googleapis.com/v1';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

// OAuth configuration - using Web Application flow
const OAUTH_CONFIG = {
  clientId: '663649017748-0tecnhfuv0uk1aospq624mlqijq515v2.apps.googleusercontent.com',
  scopes: [
    'https://www.googleapis.com/auth/documents',
    'https://www.googleapis.com/auth/drive'
  ],
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth'
};

export class GoogleDocsAPI {
  constructor({ interactive = true } = {}) {
    // A scheduled TK scan must never open Google login, even on a 401 retry.
    this.interactive = interactive;
    this.accessToken = null;
  }

  /**
   * Get OAuth access token using launchWebAuthFlow (works with new Google OAuth restrictions)
   */
  async authenticate(interactive = this.interactive) {
    // First check if we have a cached token
    const cached = await this._getCachedToken();
    if (cached) {
      this.accessToken = cached;
      return cached;
    }

    // Try silent (non-interactive) auth first - works if user already granted consent
    // and their Google session is still active
    try {
      const silentToken = await this._launchAuthFlow(false);
      if (silentToken) return silentToken;
    } catch (e) {
      // Silent auth failed, fall through to interactive
    }

    if (!interactive) {
      throw new Error('No cached token and interactive mode disabled');
    }

    return this._launchAuthFlow(true);
  }

  /**
   * Launch the OAuth flow
   * @param {boolean} interactive - Whether to show UI
   */
  async _launchAuthFlow(interactive) {
    const redirectUrl = chrome.identity.getRedirectURL();
    const params = {
      client_id: OAUTH_CONFIG.clientId,
      redirect_uri: redirectUrl,
      response_type: 'token',
      scope: OAUTH_CONFIG.scopes.join(' ')
    };

    // Only force consent on first-ever interactive auth (no prompt param = auto-approve if already consented)
    if (!interactive) {
      params.prompt = 'none';
    }

    const authParams = new URLSearchParams(params);
    const authUrl = `${OAUTH_CONFIG.authUrl}?${authParams.toString()}`;

    return new Promise((resolve, reject) => {
      chrome.identity.launchWebAuthFlow(
        { url: authUrl, interactive },
        (responseUrl) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!responseUrl) {
            reject(new Error('No response URL received'));
            return;
          }

          // Extract access token from URL fragment
          const url = new URL(responseUrl);
          const hashParams = new URLSearchParams(url.hash.substring(1));
          const accessToken = hashParams.get('access_token');

          if (!accessToken) {
            reject(new Error('No access token in response'));
            return;
          }

          this.accessToken = accessToken;
          this._cacheToken(accessToken);
          resolve(accessToken);
        }
      );
    });
  }

  /**
   * Cache token in chrome.storage.local
   */
  async _cacheToken(token) {
    await chrome.storage.local.set({
      googleAccessToken: token,
      googleTokenTime: Date.now(),
      googleTokenClientId: OAUTH_CONFIG.clientId
    });
  }

  /**
   * Get cached token if still valid (tokens expire in ~1 hour).
   * A token issued for a different OAuth client (i.e. a different Google Cloud
   * project) is invalid for this build — discard it and also reset cached API
   * capability probes, since those are per-project too.
   */
  async _getCachedToken() {
    const { googleAccessToken, googleTokenTime, googleTokenClientId } = await chrome.storage.local.get([
      'googleAccessToken',
      'googleTokenTime',
      'googleTokenClientId'
    ]);

    if (googleAccessToken && googleTokenClientId !== OAUTH_CONFIG.clientId) {
      await this._clearCachedToken();
      const all = await chrome.storage.local.get(null);
      const capabilityKeys = Object.keys(all).filter(k => k.startsWith('capability_'));
      if (capabilityKeys.length) {
        await chrome.storage.local.remove(capabilityKeys);
      }
      return null;
    }

    // Token expires in 1 hour, use 55 minutes to be safe.
    // If expired, we'll try silent re-auth before prompting the user.
    const TOKEN_LIFETIME = 55 * 60 * 1000;
    if (googleAccessToken && googleTokenTime && (Date.now() - googleTokenTime < TOKEN_LIFETIME)) {
      return googleAccessToken;
    }
    return null;
  }

  /**
   * Clear cached token without revoking the Google grant
   */
  async _clearCachedToken() {
    await chrome.storage.local.remove(['googleAccessToken', 'googleTokenTime', 'googleTokenClientId']);
    this.accessToken = null;
  }

  /**
   * Check if we have a valid token
   */
  async checkAuth() {
    try {
      const cached = await this._getCachedToken();
      if (cached) {
        this.accessToken = cached;
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Revoke the current token
   */
  async revokeToken() {
    if (this.accessToken) {
      // Revoke the token with Google
      try {
        await fetch(`https://accounts.google.com/o/oauth2/revoke?token=${this.accessToken}`);
      } catch {
        // Ignore revocation errors
      }
    }

    // Clear cached token
    await chrome.storage.local.remove(['googleAccessToken', 'googleTokenTime']);
    this.accessToken = null;
  }

  /**
   * Make authenticated API request
   */
  async apiRequest(url, options = {}) {
    if (!this.accessToken) {
      await this.authenticate();
    }

    const response = await fetch(url, {
      ...options,
      headers: {
        'Authorization': `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
        ...options.headers
      }
    });

    if (response.status === 401) {
      // Token expired - clear local cache (don't revoke the grant) and re-authenticate
      await this._clearCachedToken();
      await this.authenticate();

      // Retry the request
      const retryResponse = await fetch(url, {
        ...options,
        headers: {
          'Authorization': `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
          ...options.headers
        }
      });

      if (!retryResponse.ok) {
        const error = await retryResponse.json().catch(() => ({}));
        throw Object.assign(new Error(error.error?.message || `API request failed: ${retryResponse.status}`), { status: retryResponse.status });
      }
      return this._parseBody(retryResponse);
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw Object.assign(new Error(error.error?.message || `API request failed: ${response.status}`), { status: response.status });
    }

    return this._parseBody(response);
  }

  /**
   * Parse a response body, tolerating empty bodies (e.g. DELETE returns 204)
   */
  async _parseBody(response) {
    const text = await response.text();
    return text ? JSON.parse(text) : {};
  }

  /**
   * Get document content
   * @param {string} documentId - The document ID
   * @param {boolean} includeTabsContent - Whether to include tab content (for multi-tab docs)
   * @param {string|null} suggestionsViewMode - How pending suggestions are represented.
   *   Use 'SUGGESTIONS_INLINE' when the returned indexes will feed a batchUpdate.
   */
  async getDocument(documentId, includeTabsContent = true, suggestionsViewMode = null) {
    const params = new URLSearchParams();
    if (includeTabsContent) {
      params.set('includeTabsContent', 'true');
    }
    if (suggestionsViewMode) {
      params.set('suggestionsViewMode', suggestionsViewMode);
    }
    const queryString = params.toString();
    const url = `${DOCS_API_BASE}/documents/${documentId}${queryString ? '?' + queryString : ''}`;
    return this.apiRequest(url);
  }

  // Each action gets its own revision chain. Only our own successful writes
  // advance the guard, so a collaborator's edit invalidates old indexes.
  atRevision(documentId, revisionId) {
    if (!revisionId) throw new Error('Cannot verify this document revision. Check your edit access.');
    const client = Object.create(this);
    client.guard = { documentId, revisionId };
    return client;
  }

  /**
   * Apply batch updates to document
   * @param {string} documentId
   * @param {Array} requests
   * @param {string|null} writeMode - 'SUGGEST' applies all requests as suggestions
   *   instead of direct edits; null/omitted applies them as normal edits.
   */
  async batchUpdate(documentId, requests, writeMode = null) {
    const url = `${DOCS_API_BASE}/documents/${documentId}:batchUpdate`;
    const body = { requests };
    if (this.guard?.documentId && documentId !== this.guard.documentId) throw new Error('Document changed.');
    if (writeMode || this.guard) {
      body.writeControl = {};
      if (writeMode) body.writeControl.writeMode = writeMode;
      if (this.guard) body.writeControl.requiredRevisionId = this.guard.revisionId;
    }
    try {
      const result = await this.apiRequest(url, { method: 'POST', body: JSON.stringify(body) });
      if (this.guard && result.writeControl?.requiredRevisionId) {
        this.guard.revisionId = result.writeControl.requiredRevisionId;
      }
      return result;
    } catch (error) {
      if (this.guard && /revision|document (has )?changed/i.test(error.message)) {
        throw Object.assign(new Error('The document changed. Check the latest text and try again.'), { stale: true });
      }
      throw error;
    }
  }

  /**
   * Build a range object, optionally including tabId for multi-tab documents
   */
  _buildRange(startIndex, endIndex, tabId = null) {
    const range = { startIndex, endIndex };
    if (tabId) {
      range.tabId = tabId;
    }
    return range;
  }

  /**
   * Build a location object, optionally including tabId for multi-tab documents
   */
  _buildLocation(index, tabId = null) {
    const location = { index };
    if (tabId) {
      location.tabId = tabId;
    }
    return location;
  }

  /**
   * Add highlight to text range
   * Uses updateTextStyle to apply background color
   */
  async highlightText(documentId, startIndex, endIndex, color = { red: 1, green: 0.95, blue: 0.6 }, tabId = null) {
    const requests = [{
      updateTextStyle: {
        range: this._buildRange(startIndex, endIndex, tabId),
        textStyle: {
          backgroundColor: {
            color: { rgbColor: color }
          }
        },
        fields: 'backgroundColor'
      }
    }];

    return this.batchUpdate(documentId, requests);
  }

  /**
   * Remove highlight from text range
   */
  async removeHighlight(documentId, startIndex, endIndex, tabId = null) {
    const requests = [{
      updateTextStyle: {
        range: this._buildRange(startIndex, endIndex, tabId),
        textStyle: {
          backgroundColor: {}  // Empty removes the background
        },
        fields: 'backgroundColor'
      }
    }];

    return this.batchUpdate(documentId, requests);
  }

  /**
   * Replace text in document
   * @param {string|null} writeMode - 'SUGGEST' to apply as a Google Docs suggestion
   */
  async replaceText(documentId, startIndex, endIndex, newText, tabId = null, writeMode = null) {
    const requests = [
      // First delete the old text
      {
        deleteContentRange: {
          range: this._buildRange(startIndex, endIndex, tabId)
        }
      },
      // Then insert the new text
      {
        insertText: {
          location: this._buildLocation(startIndex, tabId),
          text: newText
        }
      }
    ];

    return this.batchUpdate(documentId, requests, writeMode);
  }

  /**
   * Delete text in document
   * @param {string|null} writeMode - 'SUGGEST' to apply as a Google Docs suggestion
   */
  async deleteText(documentId, startIndex, endIndex, tabId = null, writeMode = null) {
    const requests = [{
      deleteContentRange: {
        range: this._buildRange(startIndex, endIndex, tabId)
      }
    }];

    return this.batchUpdate(documentId, requests, writeMode);
  }

  /**
   * Insert text at position
   * @param {string|null} writeMode - 'SUGGEST' to apply as a Google Docs suggestion
   */
  async insertText(documentId, index, text, tabId = null, writeMode = null) {
    const requests = [{
      insertText: {
        location: this._buildLocation(index, tabId),
        text
      }
    }];

    return this.batchUpdate(documentId, requests, writeMode);
  }

  /**
   * Accept suggestion threads by ID (Docs API, requires edit access).
   */
  async acceptSuggestions(documentId, suggestionIds) {
    const requests = suggestionIds.map(suggestionId => ({
      acceptSuggestion: { suggestionId }
    }));
    return this.batchUpdate(documentId, requests);
  }

  /**
   * Reject suggestion threads by ID (Docs API, requires edit access or authorship).
   */
  async rejectSuggestions(documentId, suggestionIds) {
    const requests = suggestionIds.map(suggestionId => ({
      rejectSuggestion: { suggestionId }
    }));
    return this.batchUpdate(documentId, requests);
  }

  /**
   * Reply inside a suggestion thread (Docs API, Developer Preview).
   * The reply appears in the same margin card as the suggestion itself.
   */
  async addSuggestionReply(documentId, suggestionId, content) {
    const response = await this.batchUpdate(documentId, [{
      addCommentReply: {
        suggestionId,
        post: { content }
      }
    }]);

    if (response.commentUpdateState && response.commentUpdateState !== 'ALL_SAVED') {
      throw new Error(`Reply not saved: ${response.commentUpdateState}`);
    }
    return response;
  }

  /**
   * Insert comments anchored to index ranges via the Docs API.
   * Unlike Drive API comments, these are anchored to an exact range in the doc.
   * @param {Array<{content: string, startIndex: number, endIndex: number}>} comments
   * @param {string|null} tabId
   * @throws if the batch fails or the API reports the comments were not saved
   */
  async insertAnchoredComments(documentId, comments, tabId = null) {
    const requests = comments.map(c => ({
      insertComment: {
        content: c.content,
        range: this._buildRange(c.startIndex, c.endIndex, tabId)
      }
    }));

    const response = await this.batchUpdate(documentId, requests);

    if (response.commentUpdateState && response.commentUpdateState !== 'ALL_SAVED') {
      throw new Error(`Comments not saved: ${response.commentUpdateState}`);
    }
    return response;
  }

  /**
   * Add a comment to the document via Drive API.
   * Note: Drive v3 comments.create REQUIRES the fields parameter —
   * without it the API returns 400 and no comment is created.
   */
  async addComment(documentId, content, quotedText = null) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments?fields=*`;

    const body = {
      content,
      // If we have quoted text, include it to anchor the comment
      ...(quotedText && {
        quotedFileContent: {
          value: quotedText
        }
      })
    };

    return this.apiRequest(url, {
      method: 'POST',
      body: JSON.stringify(body)
    });
  }

  /**
   * List comments on document, including their reply threads.
   * Drive v3 pages at 20 comments by default, so walk all pages — a long
   * review can easily post more comments than one page holds.
   */
  async listComments(documentId, { includeResolved = true } = {}) {
    const comments = [];
    let pageToken = null;

    do {
      const params = new URLSearchParams({ fields: '*', pageSize: '100' });
      if (pageToken) params.set('pageToken', pageToken);
      const url = `${DRIVE_API_BASE}/files/${documentId}/comments?${params}`;
      const page = await this.apiRequest(url);
      comments.push(...(page.comments || []));
      pageToken = page.nextPageToken || null;
    } while (pageToken);

    return {
      comments: includeResolved ? comments : comments.filter(c => !c.resolved)
    };
  }

  async getComment(documentId, commentId) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments/${encodeURIComponent(commentId)}?fields=*`;
    return this.apiRequest(url);
  }

  /**
   * Post a reply into an existing comment thread.
   * Like comments.create, Drive v3 replies.create REQUIRES the fields
   * parameter — without it the API returns 400 and no reply is created.
   */
  async replyToComment(documentId, commentId, content) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments/${encodeURIComponent(commentId)}/replies?fields=*`;
    return this.apiRequest(url, {
      method: 'POST',
      body: JSON.stringify({ content })
    });
  }

  /**
   * Delete a comment
   */
  async deleteComment(documentId, commentId) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments/${commentId}`;
    return this.apiRequest(url, { method: 'DELETE' });
  }

  /**
   * Resolve a comment (Drive v3 comments.update also requires fields)
   */
  async resolveComment(documentId, commentId) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments/${commentId}?fields=*`;
    return this.apiRequest(url, {
      method: 'PATCH',
      body: JSON.stringify({ resolved: true })
    });
  }
}

export default GoogleDocsAPI;
