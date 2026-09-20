// Content script for Google Docs pages
// Detects Google Docs and provides document context to the extension

(function() {
  'use strict';

  // Extract document ID from URL
  function getDocumentId() {
    const match = window.location.href.match(/\/document\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : null;
  }

  // Extract tab ID from URL (Google Docs tabs feature)
  // URL format: /document/d/{docId}/edit?tab=t.{tabId}
  function getTabId() {
    const url = new URL(window.location.href);
    const tabParam = url.searchParams.get('tab');
    // Tab param format is "t.0", "t.1", etc. - extract the full value
    return tabParam || null;
  }

  // Get the current tab name from the UI (if available)
  function getTabName() {
    // Try to get the active tab name from the tab bar
    const activeTab = document.querySelector('.docs-tab-active .docs-tab-label');
    if (activeTab) {
      return activeTab.textContent.trim();
    }
    // Fallback: check for tab name in the tab button itself
    const tabButton = document.querySelector('[aria-selected="true"][role="tab"]');
    if (tabButton) {
      return tabButton.textContent.trim();
    }
    return null;
  }

  // Get document title from page
  function getDocumentTitle() {
    // Try to get title from the document name element
    const titleElement = document.querySelector('.docs-title-input');
    if (titleElement) {
      return titleElement.value || titleElement.textContent;
    }

    // Fallback to page title
    return document.title.replace(' - Google Docs', '').trim();
  }

  // Check if we're in editing mode
  function isEditingMode() {
    return document.querySelector('.kix-appview-editor') !== null;
  }

  // Send document info to background script
  function notifyDocumentDetected() {
    const docId = getDocumentId();
    if (!docId) return;

    chrome.runtime.sendMessage({
      type: 'documentDetected',
      data: {
        docId: docId,
        title: getDocumentTitle(),
        url: window.location.href,
        isEditing: isEditingMode(),
        tabId: getTabId(),
        tabName: getTabName()
      }
    }).catch(() => {
      // Extension context may not be ready, ignore errors
    });
  }

  // Store the last known selection
  let lastSelection = '';
  let lastClipboardSelection = '';

  // Check if there's a visible selection in Google Docs
  function hasVisibleSelection() {
    // Google Docs shows selection with these overlay elements
    const selectionOverlays = document.querySelectorAll('.kix-selection-overlay');
    return selectionOverlays.length > 0;
  }

  // Try to extract selected text from Google Docs internal elements
  function getSelectionFromDocsElements() {
    try {
      // Google Docs renders text in specific elements
      // When text is selected, the selection is indicated by .kix-selection-overlay
      // but the text itself is in .kix-lineview elements

      // Method: Find the active selection region and extract text near it
      const selectionOverlays = document.querySelectorAll('.kix-selection-overlay');
      if (selectionOverlays.length === 0) return '';

      // Get bounding rect of selection
      const selectionRects = [];
      selectionOverlays.forEach(overlay => {
        const rect = overlay.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          selectionRects.push(rect);
        }
      });

      if (selectionRects.length === 0) return '';

      // Find text nodes that intersect with selection rectangles
      const textElements = document.querySelectorAll('.kix-wordhtmlgenerator-word-node');
      let selectedText = '';

      textElements.forEach(elem => {
        const elemRect = elem.getBoundingClientRect();
        // Check if this element intersects any selection rectangle
        for (const selRect of selectionRects) {
          if (rectsIntersect(elemRect, selRect)) {
            selectedText += elem.textContent;
            break;
          }
        }
      });

      return selectedText.trim();
    } catch (e) {
      console.error('Error extracting from Docs elements:', e);
      return '';
    }
  }

  // Check if two rectangles intersect
  function rectsIntersect(r1, r2) {
    return !(r2.left > r1.right ||
             r2.right < r1.left ||
             r2.top > r1.bottom ||
             r2.bottom < r1.top);
  }

  // Get selected text using multiple methods
  function getSelectedText() {
    // Method 1: Try standard selection API (works in some cases)
    const selection = window.getSelection();
    if (selection && selection.toString().trim()) {
      return selection.toString().trim();
    }

    // Method 2: Try to extract from Google Docs elements
    const docsSelection = getSelectionFromDocsElements();
    if (docsSelection) {
      return docsSelection;
    }

    // Method 3: Return last clipboard selection if we have one and there's a visible selection
    if (lastClipboardSelection && hasVisibleSelection()) {
      return lastClipboardSelection;
    }

    // Method 4: Return last known selection if there's still a visible selection
    if (lastSelection && hasVisibleSelection()) {
      return lastSelection;
    }

    return '';
  }

  // Use clipboard to capture selection (most reliable for Google Docs)
  async function captureSelectionViaClipboard() {
    try {
      // Check if there's a visible selection first
      if (!hasVisibleSelection()) {
        return null;
      }

      // Save current clipboard content
      let originalClipboard = '';
      try {
        originalClipboard = await navigator.clipboard.readText();
      } catch (e) {
        // Can't read clipboard, that's okay
      }

      // Trigger copy command
      document.execCommand('copy');

      // Small delay to let the copy complete
      await new Promise(resolve => setTimeout(resolve, 50));

      // Read the new clipboard content
      try {
        const newClipboard = await navigator.clipboard.readText();
        if (newClipboard && newClipboard !== originalClipboard) {
          lastClipboardSelection = newClipboard.trim();
          lastSelection = lastClipboardSelection;
          return lastClipboardSelection;
        }
      } catch (e) {
        console.log('Could not read clipboard:', e);
      }

      return null;
    } catch (e) {
      console.error('Error capturing selection via clipboard:', e);
      return null;
    }
  }

  // Listen for copy events to capture selected text
  document.addEventListener('copy', (e) => {
    // When user copies, we can grab the selection
    setTimeout(async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          lastClipboardSelection = text.trim();
          lastSelection = lastClipboardSelection;
        }
      } catch (err) {
        // Fallback to standard selection
        const selection = window.getSelection();
        if (selection && selection.toString().trim()) {
          lastSelection = selection.toString().trim();
        }
      }
    }, 50);
  });

  // Track selection changes
  document.addEventListener('selectionchange', () => {
    const selection = window.getSelection();
    if (selection && selection.toString().trim()) {
      lastSelection = selection.toString().trim();
    }
  });

  // Capture on mouseup with delay
  document.addEventListener('mouseup', () => {
    setTimeout(() => {
      // Check for standard selection
      const selection = window.getSelection();
      if (selection && selection.toString().trim()) {
        lastSelection = selection.toString().trim();
      }
      // If there's a visible selection but no text from getSelection,
      // the lastClipboardSelection might still be valid
    }, 150);
  });

  // Listen for keyboard selection (shift+arrow keys)
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey) {
      setTimeout(() => {
        const selection = window.getSelection();
        if (selection && selection.toString().trim()) {
          lastSelection = selection.toString().trim();
        }
      }, 150);
    }
  });

  // Listen for messages from popup/background
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'getDocumentInfo') {
      sendResponse({
        docId: getDocumentId(),
        title: getDocumentTitle(),
        url: window.location.href,
        isEditing: isEditingMode(),
        tabId: getTabId(),
        tabName: getTabName()
      });
      return true;
    }

    if (message.type === 'getSelectedText') {
      // Handle async clipboard capture
      (async () => {
        // First try the clipboard capture method (most reliable for Google Docs)
        let selectedText = await captureSelectionViaClipboard();

        // Fall back to standard methods
        if (!selectedText) {
          selectedText = getSelectedText();
        }

        // Final fallback to last known selection
        if (!selectedText && lastSelection && hasVisibleSelection()) {
          selectedText = lastSelection;
        }

        sendResponse({
          selectedText: selectedText || '',
          hasSelection: !!selectedText,
          method: selectedText === lastClipboardSelection ? 'clipboard' : 'selection'
        });
      })();
      return true; // Keep the message channel open for async response
    }

    if (message.type === 'scrollToText') {
      // Attempt to scroll to and highlight specific text in the document
      scrollToText(message.text);
      sendResponse({ success: true });
      return true;
    }
  });

  // Scroll to specific text in the document.
  // Google Docs renders text on canvas, so the text isn't in the DOM and
  // window.find() usually can't see it. Instead, drive Docs' own find bar:
  // send Ctrl/Cmd+F to the editor's hidden text-event iframe, type the query
  // into the find input (Docs live-scrolls to the first match), then Escape
  // to close the bar and leave the cursor at the match.
  async function scrollToText(searchText) {
    if (!searchText) return;

    const query = normalizeSearchQuery(searchText);
    if (!query) return;

    const found = await searchViaDocsFindBar(query);
    if (!found && window.find) {
      // Fallback for older/non-canvas rendering
      window.find(query, false, false, true);
    }
  }

  // Docs' find is literal, so trim to a short, unambiguous prefix and
  // normalize whitespace/quotes that often differ between the API text
  // and what Docs matches.
  function normalizeSearchQuery(text) {
    let t = text
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ')
      .trim();

    if (t.length > 80) {
      t = t.substring(0, 80);
      const lastSpace = t.lastIndexOf(' ');
      if (lastSpace > 40) t = t.substring(0, lastSpace);
    }
    return t;
  }

  // Dispatch a keyboard event that Google Docs will act on. Docs listens on a
  // hidden contenteditable inside the "texteventtarget" iframe, and reads the
  // legacy keyCode property (always 0 on constructed events unless overridden).
  function dispatchDocsKey(target, key, keyCode, { ctrl = false, meta = false } = {}) {
    for (const type of ['keydown', 'keyup']) {
      const event = new KeyboardEvent(type, {
        key,
        bubbles: true,
        cancelable: true,
        ctrlKey: ctrl,
        metaKey: meta
      });
      Object.defineProperty(event, 'keyCode', { get: () => keyCode });
      Object.defineProperty(event, 'which', { get: () => keyCode });
      target.dispatchEvent(event);
    }
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function waitFor(getter, timeoutMs = 1500, intervalMs = 50) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const result = getter();
      if (result) return result;
      await sleep(intervalMs);
    }
    return null;
  }

  function findVisibleFindBarInput() {
    const candidates = document.querySelectorAll(
      '.docs-findbar-input, .docs-findinput-input, #docs-findbar-id input, .docs-findbar input'
    );
    for (const el of candidates) {
      if (el.offsetParent !== null) return el;
    }
    return null;
  }

  async function searchViaDocsFindBar(query) {
    try {
      const iframe = document.querySelector('iframe.docs-texteventtarget-iframe');
      const editorTarget = iframe?.contentDocument?.activeElement
        || iframe?.contentDocument?.body;
      if (!editorTarget) return false;

      // Open the find bar (Cmd+F on Mac, Ctrl+F elsewhere)
      const isMac = navigator.platform.toUpperCase().includes('MAC');
      dispatchDocsKey(editorTarget, 'f', 70, { ctrl: !isMac, meta: isMac });

      const input = await waitFor(findVisibleFindBarInput);
      if (!input) return false;

      // Type the query — Docs live-searches on input and scrolls to the match
      input.focus();
      input.value = query;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));

      // Give Docs a moment to scroll, then close the bar so the doc has focus
      await sleep(700);
      dispatchDocsKey(input, 'Escape', 27);
      return true;
    } catch (error) {
      console.warn('Docs find-bar navigation failed:', error);
      return false;
    }
  }

  // Highlight color used by the extension: { red: 1, green: 0.95, blue: 0.6 }
  // Rendered as approximately rgb(255, 242, 153)
  function isHighlightColor(bgColor) {
    if (!bgColor || bgColor === 'transparent' || bgColor === 'rgba(0, 0, 0, 0)') return false;

    // Parse rgb/rgba values
    const match = bgColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (!match) return false;

    const r = parseInt(match[1]);
    const g = parseInt(match[2]);
    const b = parseInt(match[3]);

    // Match our highlight yellow with tolerance
    // Target: rgb(255, 242, 153) — allow ±10 for rendering differences
    return r >= 245 && r <= 255 &&
           g >= 232 && g <= 252 &&
           b >= 143 && b <= 163;
  }

  // Find highlighted text around a clicked element
  function getHighlightedTextAtClick(clickedElement) {
    // Walk up to find elements with background color
    let el = clickedElement;
    let highlightEl = null;

    while (el && !el.classList?.contains('kix-appview-editor')) {
      const bg = window.getComputedStyle(el).backgroundColor;
      if (isHighlightColor(bg)) {
        highlightEl = el;
        break;
      }
      el = el.parentElement;
    }

    if (!highlightEl) return null;

    // Collect text from this element and adjacent siblings with the same highlight
    let text = '';
    const parent = highlightEl.parentElement;

    if (parent) {
      // Collect all adjacent highlighted siblings to get the full highlighted phrase
      const children = Array.from(parent.children);
      const startIdx = children.indexOf(highlightEl);

      // Scan backward
      let firstIdx = startIdx;
      for (let i = startIdx - 1; i >= 0; i--) {
        const bg = window.getComputedStyle(children[i]).backgroundColor;
        if (isHighlightColor(bg)) {
          firstIdx = i;
        } else {
          break;
        }
      }

      // Scan forward
      let lastIdx = startIdx;
      for (let i = startIdx + 1; i < children.length; i++) {
        const bg = window.getComputedStyle(children[i]).backgroundColor;
        if (isHighlightColor(bg)) {
          lastIdx = i;
        } else {
          break;
        }
      }

      for (let i = firstIdx; i <= lastIdx; i++) {
        text += children[i].textContent;
      }
    } else {
      text = highlightEl.textContent;
    }

    return text.trim() || null;
  }

  // Listen for clicks on highlighted text in the editor
  document.addEventListener('click', (e) => {
    // Only handle clicks in the editor area
    const editor = e.target.closest('.kix-appview-editor');
    if (!editor) return;

    const highlightedText = getHighlightedTextAtClick(e.target);
    if (highlightedText) {
      chrome.runtime.sendMessage({
        type: 'highlightClicked',
        text: highlightedText
      }).catch(() => {
        // Sidebar may not be open
      });
    }
  }, true);

  // Observe for document ready state
  function waitForDocument() {
    // Check if editor is loaded
    const editor = document.querySelector('.kix-appview-editor');
    if (editor) {
      notifyDocumentDetected();
      return;
    }

    // Use MutationObserver to wait for editor
    const observer = new MutationObserver((mutations, obs) => {
      const editor = document.querySelector('.kix-appview-editor');
      if (editor) {
        obs.disconnect();
        notifyDocumentDetected();
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Timeout after 10 seconds
    setTimeout(() => {
      observer.disconnect();
      // Still notify even if editor not found
      notifyDocumentDetected();
    }, 10000);
  }

  // Initialize
  if (document.readyState === 'complete') {
    waitForDocument();
  } else {
    window.addEventListener('load', waitForDocument);
  }

  // Also notify on URL changes (for SPA navigation)
  let lastUrl = window.location.href;
  new MutationObserver(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      waitForDocument();
    }
  }).observe(document, { subtree: true, childList: true });
})();
