// Google Docs JSON to text parser with position mapping

export class DocumentParser {
  constructor() {
    this.textContent = '';
    this.positionMap = []; // Maps text positions to document indices
    this.currentTabId = null;
  }

  /**
   * Get list of tabs from document
   * @param {Object} document - The Google Docs document JSON
   * @returns {Array} Array of tab info objects { tabId, title, index }
   */
  getTabs(document) {
    if (!document.tabs || document.tabs.length === 0) {
      // Legacy document without tabs support, return single default tab
      return [{ tabId: null, title: 'Document', index: 0 }];
    }

    return document.tabs.map((tab, index) => ({
      tabId: tab.tabProperties?.tabId || `t.${index}`,
      title: tab.tabProperties?.title || `Tab ${index + 1}`,
      index
    }));
  }

  /**
   * Find a tab by its ID
   * @param {Object} document - The Google Docs document JSON
   * @param {string} tabId - The tab ID to find (e.g., "t.0")
   * @returns {Object|null} The tab object or null if not found
   */
  findTab(document, tabId) {
    if (!document.tabs || document.tabs.length === 0) {
      return null;
    }

    // Try to find the tab by its tabId
    for (const tab of document.tabs) {
      if (tab.tabProperties?.tabId === tabId) {
        return tab;
      }
    }

    // If tabId looks like "t.N", try to find by index
    const indexMatch = tabId?.match(/^t\.(\d+)$/);
    if (indexMatch) {
      const index = parseInt(indexMatch[1], 10);
      if (index >= 0 && index < document.tabs.length) {
        return document.tabs[index];
      }
    }

    return null;
  }

  /**
   * Parse Google Docs document JSON to plain text
   * Returns text content and position mapping for applying edits
   * @param {Object} document - The Google Docs document JSON
   * @param {string|null} tabId - Optional tab ID to parse (null for first/only tab)
   */
  parse(document, tabId = null) {
    this.textContent = '';
    this.positionMap = [];
    this.currentTabId = tabId;

    let body = null;
    let tabs = [];

    // Check if document uses the new tabs structure
    if (document.tabs && document.tabs.length > 0) {
      tabs = this.getTabs(document);

      // Find the specific tab or use the first one
      let targetTab = null;
      if (tabId) {
        targetTab = this.findTab(document, tabId);
      }
      if (!targetTab) {
        // Default to first tab
        targetTab = document.tabs[0];
        this.currentTabId = targetTab.tabProperties?.tabId || 't.0';
      }

      // Get the body content from the tab's documentTab
      body = targetTab.documentTab?.body;
    } else {
      // Legacy document structure (no tabs)
      body = document.body;
      this.currentTabId = null;
    }

    if (!body || !body.content) {
      return {
        text: '',
        positionMap: [],
        title: document.title || 'Untitled',
        tabId: this.currentTabId,
        tabs: tabs
      };
    }

    // Process each structural element
    for (const element of body.content) {
      this.processStructuralElement(element);
    }

    return {
      text: this.textContent,
      positionMap: this.positionMap,
      title: document.title || 'Untitled',
      tabId: this.currentTabId,
      tabs: tabs
    };
  }

  /**
   * Process a structural element (paragraph, table, etc.)
   */
  processStructuralElement(element) {
    if (element.paragraph) {
      this.processParagraph(element.paragraph, element.startIndex, element.endIndex);
    } else if (element.table) {
      this.processTable(element.table);
    } else if (element.tableOfContents) {
      // Skip TOC for editing purposes
    } else if (element.sectionBreak) {
      // Add section break marker
      this.addText('\n', element.startIndex);
    }
  }

  /**
   * Process a paragraph element
   */
  processParagraph(paragraph, startIndex, endIndex) {
    if (!paragraph.elements) return;

    for (const element of paragraph.elements) {
      if (element.textRun) {
        this.processTextRun(element.textRun, element.startIndex, element.endIndex);
      } else if (element.inlineObjectElement) {
        // Represent inline objects (images) as placeholder
        this.addText('[IMAGE]', element.startIndex);
      } else if (element.pageBreak) {
        this.addText('\n---PAGE BREAK---\n', element.startIndex);
      }
    }
  }

  /**
   * Process a text run element
   */
  processTextRun(textRun, startIndex, endIndex) {
    const content = textRun.content || '';
    this.addText(content, startIndex);
  }

  /**
   * Process a table element
   */
  processTable(table) {
    if (!table.tableRows) return;

    for (const row of table.tableRows) {
      if (!row.tableCells) continue;

      for (const cell of row.tableCells) {
        if (!cell.content) continue;

        for (const element of cell.content) {
          this.processStructuralElement(element);
        }
        this.addText('\t', cell.startIndex);
      }
      this.addText('\n', row.startIndex);
    }
  }

  /**
   * Add text to content and update position map
   */
  addText(text, docIndex) {
    const textStart = this.textContent.length;
    this.textContent += text;

    // Map each character position
    for (let i = 0; i < text.length; i++) {
      this.positionMap.push({
        textIndex: textStart + i,
        docIndex: docIndex + i,
        char: text[i]
      });
    }
  }

  /**
   * Find document indices for a text match
   * Uses context to disambiguate multiple matches
   */
  findTextPosition(searchText, contextBefore = '', contextAfter = '') {
    if (!searchText) return null;

    // Build search pattern with context
    const fullPattern = (contextBefore + searchText + contextAfter).toLowerCase();
    const textLower = this.textContent.toLowerCase();

    // Find all potential matches
    const matches = [];
    let pos = 0;
    while ((pos = textLower.indexOf(searchText.toLowerCase(), pos)) !== -1) {
      matches.push(pos);
      pos++;
    }

    if (matches.length === 0) {
      return null;
    }

    // If only one match, use it
    if (matches.length === 1) {
      return this.getDocumentRange(matches[0], matches[0] + searchText.length);
    }

    // Try to disambiguate using context
    for (const matchPos of matches) {
      const contextStart = Math.max(0, matchPos - contextBefore.length);
      const contextEnd = matchPos + searchText.length + contextAfter.length;
      const extractedContext = textLower.substring(contextStart, contextEnd);

      if (extractedContext.includes(fullPattern)) {
        return this.getDocumentRange(matchPos, matchPos + searchText.length);
      }
    }

    // If no exact context match, use the first occurrence
    console.warn(`Multiple matches found for "${searchText}", using first occurrence`);
    return this.getDocumentRange(matches[0], matches[0] + searchText.length);
  }

  /**
   * Convert text positions to document indices
   */
  getDocumentRange(textStart, textEnd) {
    if (textStart >= this.positionMap.length || textEnd > this.positionMap.length) {
      return null;
    }

    const startMapping = this.positionMap[textStart];
    const endMapping = this.positionMap[textEnd - 1];

    if (!startMapping || !endMapping) {
      return null;
    }

    return {
      startIndex: startMapping.docIndex,
      endIndex: endMapping.docIndex + 1, // endIndex is exclusive in Docs API
      textStart,
      textEnd
    };
  }

  /**
   * Get text at specific document range
   */
  getTextAtRange(startIndex, endIndex) {
    const startMap = this.positionMap.find(p => p.docIndex === startIndex);
    const endMap = this.positionMap.find(p => p.docIndex === endIndex - 1);

    if (!startMap || !endMap) {
      return null;
    }

    return this.textContent.substring(startMap.textIndex, endMap.textIndex + 1);
  }

  /**
   * Get paragraph number for a document index
   */
  getParagraphNumber(docIndex) {
    // Count newlines before this position
    let paragraph = 1;
    for (const mapping of this.positionMap) {
      if (mapping.docIndex >= docIndex) break;
      if (mapping.char === '\n') {
        paragraph++;
      }
    }
    return paragraph;
  }

  /**
   * Validate that a suggestion's text exists in the document
   */
  validateSuggestion(suggestion) {
    const position = this.findTextPosition(
      suggestion.original_text,
      suggestion.context_before,
      suggestion.context_after
    );

    return {
      isValid: position !== null,
      position,
      suggestion
    };
  }

  /**
   * Get document statistics
   */
  getStatistics() {
    const text = this.textContent;
    const words = text.split(/\s+/).filter(w => w.length > 0);
    const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0);
    const paragraphs = text.split(/\n\n+/).filter(p => p.trim().length > 0);

    return {
      characters: text.length,
      words: words.length,
      sentences: sentences.length,
      paragraphs: paragraphs.length
    };
  }
}

export default DocumentParser;
