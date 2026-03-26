// Google Docs and Drive API wrapper

const DOCS_API_BASE = 'https://docs.googleapis.com/v1';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

// OAuth configuration - using Web Application flow
const OAUTH_CONFIG = {
  clientId: '511633276047-63a9eqkuh8l5kquokv1e55vtt83r3r0v.apps.googleusercontent.com',
  scopes: [
    'https://www.googleapis.com/auth/documents',
    'https://www.googleapis.com/auth/drive.file'
  ],
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth'
};

export class GoogleDocsAPI {
  constructor() {
    this.accessToken = null;
  }

  /**
   * Get OAuth access token using launchWebAuthFlow (works with new Google OAuth restrictions)
   */
  async authenticate(interactive = true) {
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
      googleTokenTime: Date.now()
    });
  }

  /**
   * Get cached token if still valid (tokens expire in ~1 hour)
   */
  async _getCachedToken() {
    const { googleAccessToken, googleTokenTime } = await chrome.storage.local.get([
      'googleAccessToken',
      'googleTokenTime'
    ]);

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
    await chrome.storage.local.remove(['googleAccessToken', 'googleTokenTime']);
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
        throw new Error(`API request failed: ${retryResponse.status}`);
      }
      return retryResponse.json();
    }

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error?.message || `API request failed: ${response.status}`);
    }

    return response.json();
  }

  /**
   * Get document content
   * @param {string} documentId - The document ID
   * @param {boolean} includeTabsContent - Whether to include tab content (for multi-tab docs)
   */
  async getDocument(documentId, includeTabsContent = true) {
    const params = new URLSearchParams();
    if (includeTabsContent) {
      params.set('includeTabsContent', 'true');
    }
    const queryString = params.toString();
    const url = `${DOCS_API_BASE}/documents/${documentId}${queryString ? '?' + queryString : ''}`;
    return this.apiRequest(url);
  }

  /**
   * Apply batch updates to document
   */
  async batchUpdate(documentId, requests) {
    const url = `${DOCS_API_BASE}/documents/${documentId}:batchUpdate`;
    return this.apiRequest(url, {
      method: 'POST',
      body: JSON.stringify({ requests })
    });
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
   */
  async replaceText(documentId, startIndex, endIndex, newText, tabId = null) {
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

    return this.batchUpdate(documentId, requests);
  }

  /**
   * Delete text in document
   */
  async deleteText(documentId, startIndex, endIndex, tabId = null) {
    const requests = [{
      deleteContentRange: {
        range: this._buildRange(startIndex, endIndex, tabId)
      }
    }];

    return this.batchUpdate(documentId, requests);
  }

  /**
   * Insert text at position
   */
  async insertText(documentId, index, text, tabId = null) {
    const requests = [{
      insertText: {
        location: this._buildLocation(index, tabId),
        text
      }
    }];

    return this.batchUpdate(documentId, requests);
  }

  /**
   * Add a comment to the document via Drive API
   */
  async addComment(documentId, content, quotedText = null) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments`;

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
   * List comments on document
   */
  async listComments(documentId) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments?fields=*`;
    return this.apiRequest(url);
  }

  /**
   * Delete a comment
   */
  async deleteComment(documentId, commentId) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments/${commentId}`;
    return this.apiRequest(url, { method: 'DELETE' });
  }

  /**
   * Resolve a comment
   */
  async resolveComment(documentId, commentId) {
    const url = `${DRIVE_API_BASE}/files/${documentId}/comments/${commentId}`;
    return this.apiRequest(url, {
      method: 'PATCH',
      body: JSON.stringify({ resolved: true })
    });
  }
}

export default GoogleDocsAPI;
