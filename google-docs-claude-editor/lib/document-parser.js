// Google Docs JSON to text parser with position mapping

export class DocumentParser {
  constructor() {
    this.textContent = '';
    this.positionMap = []; // Maps text positions to document indices
    this.currentTabId = null;
  }

  static flattenTabs(tabs = []) {
    return tabs.flatMap(tab => [tab, ...DocumentParser.flattenTabs(tab.childTabs)]);
  }

  getTabs(document) {
    if (!document.tabs?.length) return [{ tabId: null, title: 'Document', index: 0 }];
    return DocumentParser.flattenTabs(document.tabs).map((tab, index) => {
      const { tabId, title } = tab.tabProperties || tab;
      return { tabId, title: title || 'Tab ' + (index + 1), index };
    });
  }

  findTab(document, tabId) {
    if (!tabId) return document.tabs?.[0] || null;
    return DocumentParser.flattenTabs(document.tabs)
      .find(tab => (tab.tabProperties || tab).tabId === tabId) || null;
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

      const targetTab = this.findTab(document, tabId);
      this.currentTabId = (targetTab?.tabProperties || targetTab)?.tabId;
      if (!this.currentTabId) {
        throw new Error('Could not find the requested Docs tab. Reopen that tab and try again.');
      }
      body = targetTab.documentTab?.body;
    } else {
      // Legacy documents have no tab metadata.
      if (tabId && tabId !== 't.0') throw new Error('Could not verify the requested Docs tab.');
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
    const pending = textRun.suggestedInsertionIds?.length || textRun.suggestedDeletionIds?.length;
    this.addText(content, pending ? null : startIndex, true);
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
  addText(text, docIndex, textRun = false) {
    const textStart = this.textContent.length;
    this.textContent += text;

    // Map each character position
    for (let i = 0; i < text.length; i++) {
      this.positionMap.push({
        textIndex: textStart + i,
        // Layout markers and pending suggestions must never become edit targets.
        docIndex: textRun && Number.isInteger(docIndex) ? docIndex + i : null,
        char: text[i]
      });
    }
  }

  /**
   * Find document indices for a text match
   * Uses context to disambiguate multiple matches
   */
  findTextPosition(searchText, contextBefore = '', contextAfter = '') {
    if (typeof searchText !== 'string' || !searchText.trim()) return null;
    const text = this.textContent;
    const first = text.indexOf(searchText);
    if (first === -1) return null;
    let start = first;
    if (text.indexOf(searchText, first + 1) !== -1) {
      if (!contextBefore && !contextAfter) return null;
      const surrounding = (contextBefore || '') + searchText + (contextAfter || '');
      const anchor = text.indexOf(surrounding);
      if (anchor === -1 || text.indexOf(surrounding, anchor + 1) !== -1) return null;
      start = anchor + (contextBefore || '').length;
    }
    return this.getDocumentRange(start, start + searchText.length);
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

    if (!Number.isInteger(startMapping?.docIndex) || !endMapping || textStart >= textEnd) return null;
    for (let i = textStart; i < textEnd; i++) {
      if (this.positionMap[i]?.docIndex !== startMapping.docIndex + i - textStart) return null;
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
