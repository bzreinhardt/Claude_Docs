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
   * Find approximate position of text using context, even if the original text has changed.
   * Returns the range of text between context_before and context_after.
   */
  findApproximatePosition(contextBefore, contextAfter) {
    if (!contextBefore && !contextAfter) return null;

    const textLower = this.textContent.toLowerCase();

    // Strategy 1: Find context_before followed by context_after with some text between
    if (contextBefore && contextAfter) {
      const beforeLower = contextBefore.toLowerCase();
      const afterLower = contextAfter.toLowerCase();
      let searchPos = 0;

      while (true) {
        const beforeIdx = textLower.indexOf(beforeLower, searchPos);
        if (beforeIdx === -1) break;

        const contentStart = beforeIdx + contextBefore.length;
        // Look for context_after within a reasonable range (up to 500 chars)
        const searchEnd = Math.min(contentStart + 500, textLower.length);
        const afterIdx = textLower.indexOf(afterLower, contentStart);

        if (afterIdx !== -1 && afterIdx <= searchEnd) {
          return this.getDocumentRange(contentStart, afterIdx);
        }
        searchPos = beforeIdx + 1;
      }
    }

    // Strategy 2: Use just context_before to find the general area
    if (contextBefore) {
      const beforeLower = contextBefore.toLowerCase();
      const beforeIdx = textLower.indexOf(beforeLower);
      if (beforeIdx !== -1) {
        const contentStart = beforeIdx + contextBefore.length;
        // Return a range covering the next ~100 chars (rough area)
        const contentEnd = Math.min(contentStart + 100, this.textContent.length);
        return this.getDocumentRange(contentStart, contentEnd);
      }
    }

    return null;
  }

  /**
   * Find all text ranges in the document body that have a specific background highlight color.
   * Scans the raw Google Docs JSON structure for matching textStyle.backgroundColor.
   * @param {Object} body - The document body from the Google Docs API response
   * @param {Object} highlightColor - The RGB color to match, e.g. { red: 1, green: 0.95, blue: 0.6 }
   * @param {number} tolerance - Tolerance for color comparison (default 0.02)
   * @returns {Array<{startIndex: number, endIndex: number, text: string}>}
   */
  static findHighlightedRanges(body, highlightColor, tolerance = 0.02) {
    const ranges = [];
    if (!body?.content) return ranges;

    function colorsMatch(c1, c2) {
      if (!c1 || !c2) return false;
      return Math.abs((c1.red || 0) - (c2.red || 0)) < tolerance &&
             Math.abs((c1.green || 0) - (c2.green || 0)) < tolerance &&
             Math.abs((c1.blue || 0) - (c2.blue || 0)) < tolerance;
    }

    function scanElements(elements) {
      if (!elements) return;
      for (const element of elements) {
        if (element.paragraph?.elements) {
          for (const el of element.paragraph.elements) {
            if (el.textRun) {
              const bg = el.textRun.textStyle?.backgroundColor?.color?.rgbColor;
              if (bg && colorsMatch(bg, highlightColor)) {
                ranges.push({
                  startIndex: el.startIndex,
                  endIndex: el.endIndex,
                  text: el.textRun.content || ''
                });
              }
            }
          }
        } else if (element.table?.tableRows) {
          for (const row of element.table.tableRows) {
            if (!row.tableCells) continue;
            for (const cell of row.tableCells) {
              if (cell.content) scanElements(cell.content);
            }
          }
        }
      }
    }

    scanElements(body.content);

    // Merge adjacent/overlapping ranges (highlights on consecutive runs)
    ranges.sort((a, b) => a.startIndex - b.startIndex);
    const merged = [];
    for (const range of ranges) {
      const last = merged[merged.length - 1];
      if (last && range.startIndex <= last.endIndex) {
        last.endIndex = Math.max(last.endIndex, range.endIndex);
        last.text += range.text;
      } else {
        merged.push({ ...range });
      }
    }

    return merged;
  }

  /**
   * Find the highlighted range that best matches a suggestion, using context and original position.
   * @param {Array} highlightedRanges - From findHighlightedRanges()
   * @param {Object} suggestion - The suggestion with original_text, context_before, context_after, position
   * @returns {Object|null} The best matching range { startIndex, endIndex } or null
   */
  findBestHighlightMatch(highlightedRanges, suggestion) {
    if (!highlightedRanges || highlightedRanges.length === 0) return null;

    // Strategy 1: If the original text exactly matches a highlighted range's text, use it
    for (const range of highlightedRanges) {
      if (range.text.trim() === suggestion.original_text?.trim()) {
        return { startIndex: range.startIndex, endIndex: range.endIndex };
      }
    }

    // Strategy 2: Find the highlighted range closest to where we expect it based on context
    const approxPos = this.findApproximatePosition(
      suggestion.context_before,
      suggestion.context_after
    );

    if (approxPos) {
      let bestRange = null;
      let bestDist = Infinity;
      for (const range of highlightedRanges) {
        const dist = Math.abs(range.startIndex - approxPos.startIndex);
        if (dist < bestDist) {
          bestDist = dist;
          bestRange = range;
        }
      }
      // Only use if reasonably close (within 200 chars)
      if (bestRange && bestDist < 200) {
        return { startIndex: bestRange.startIndex, endIndex: bestRange.endIndex };
      }
    }

    // Strategy 3: Use the original position to find the closest highlighted range
    if (suggestion.position) {
      let bestRange = null;
      let bestDist = Infinity;
      for (const range of highlightedRanges) {
        const dist = Math.abs(range.startIndex - suggestion.position.startIndex);
        if (dist < bestDist) {
          bestDist = dist;
          bestRange = range;
        }
      }
      // Allow more drift since edits above may have shifted indices
      if (bestRange && bestDist < 500) {
        return { startIndex: bestRange.startIndex, endIndex: bestRange.endIndex };
      }
    }

    return null;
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
