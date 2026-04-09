// Anthropic Claude API wrapper

const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';

export class ClaudeAPI {
  constructor(apiKey) {
    this.apiKey = apiKey;
  }

  /**
   * Update API key
   */
  setApiKey(apiKey) {
    this.apiKey = apiKey;
  }

  /**
   * Generate editing suggestions for document text
   */
  async getEditingSuggestions(documentText, options = {}) {
    const {
      editingStyle = 'balanced',
      focusAreas = ['grammar', 'clarity', 'conciseness', 'tone'],
      documentTitle = 'Untitled Document',
      customInstructions = null,
      styleContext = null
    } = options;

    const systemPrompt = this.buildSystemPrompt(editingStyle, focusAreas, customInstructions, styleContext);
    const userPrompt = this.buildUserPrompt(documentText, documentTitle);

    const response = await this.createMessage({
      model: 'claude-opus-4-20250514',
      max_tokens: 4096,
      system: systemPrompt,
      messages: [
        { role: 'user', content: userPrompt }
      ]
    });

    // Parse the JSON response
    return this.parseResponse(response);
  }

  /**
   * Build system prompt based on editing style
   */
  buildSystemPrompt(editingStyle, focusAreas, customInstructions = null, styleContext = null) {
    const styleInstructions = {
      minimal: `You are a careful proofreader. Only suggest corrections for clear errors:
- Spelling mistakes
- Grammar errors
- Punctuation issues
- Typos
Do NOT suggest stylistic changes, rewrites, or improvements unless there's an actual error.`,

      balanced: `You are a helpful document editor. Suggest improvements that:
- Fix errors (spelling, grammar, punctuation)
- Improve clarity where sentences are confusing
- Reduce wordiness when text is unnecessarily verbose
- Maintain the author's voice and intent
Be selective - only suggest changes that meaningfully improve the document.`,

      thorough: `You are a comprehensive document editor. Provide detailed suggestions covering:
- All errors (spelling, grammar, punctuation)
- Clarity and readability improvements
- Conciseness and removing redundancy
- Tone consistency
- Sentence structure and flow
- Word choice optimization
Be thorough but respect the author's style where possible.`
    };

    const focusDescriptions = {
      grammar: 'grammar, spelling, and punctuation',
      clarity: 'clarity and readability',
      conciseness: 'conciseness and removing wordiness',
      tone: 'tone and style consistency',
      structure: 'paragraph structure and document flow'
    };

    const activeFocus = focusAreas
      .filter(f => focusDescriptions[f])
      .map(f => focusDescriptions[f])
      .join(', ');

    let prompt = `${styleInstructions[editingStyle] || styleInstructions.balanced}

Focus areas: ${activeFocus}`;

    if (customInstructions) {
      prompt += `\n\nAdditional instructions from the author:\n${customInstructions}`;
    }

    if (styleContext) {
      prompt += `\n${styleContext}`;
    }

    prompt += `

IMPORTANT: Return your suggestions as a JSON object with this exact structure:
{
  "suggestions": [
    {
      "id": "sug_001",
      "type": "replace|delete|insert|comment_only",
      "priority": "high|medium|low",
      "category": "grammar|clarity|conciseness|tone|structure|spelling|punctuation",
      "original_text": "the exact text to change (copy exactly from the document)",
      "suggested_text": "the replacement text (or empty for delete, or new text for insert)",
      "context_before": "10-20 characters before the text for unique identification",
      "context_after": "10-20 characters after the text for unique identification",
      "explanation": "brief explanation of why this change improves the document",
      "paragraph_number": 1
    }
  ]
}

Guidelines for suggestions:
- "original_text" must be an EXACT match from the document (case-sensitive, including punctuation)
- Include enough context_before and context_after to uniquely identify the location
- Keep explanations concise (1-2 sentences)
- Assign priority: high for errors, medium for clarity issues, low for style preferences
- For "insert" type, original_text should be the text immediately before where to insert
- For "comment_only" type, original_text is what the comment refers to, suggested_text can be empty

Return ONLY the JSON object, no other text.`;

    return prompt;
  }

  /**
   * Build user prompt with document text
   */
  buildUserPrompt(documentText, documentTitle) {
    return `Please review the following document and provide editing suggestions.

Document Title: ${documentTitle}

---
${documentText}
---

Analyze the document and return your suggestions as JSON.`;
  }

  /**
   * Create a message via Claude API
   */
  async createMessage(params) {
    if (!this.apiKey) {
      throw new Error('API key not configured');
    }

    const response = await fetch(`${ANTHROPIC_API_BASE}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify(params)
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 401) {
        throw new Error('Invalid API key');
      }
      if (response.status === 429) {
        throw new Error('Rate limited - please try again in a moment');
      }
      throw new Error(error.error?.message || `API error: ${response.status}`);
    }

    return response.json();
  }

  /**
   * Send a chat message with conversation history
   */
  async sendChatMessage(systemPrompt, messages) {
    const response = await this.createMessage({
      model: 'claude-opus-4-20250514',
      max_tokens: 2048,
      system: systemPrompt,
      messages: messages
    });

    const content = response.content?.[0]?.text;
    if (!content) {
      throw new Error('Empty response from Claude');
    }

    return content;
  }

  /**
   * Attempt to repair malformed JSON (unescaped quotes, trailing commas, control chars)
   */
  repairJSON(str) {
    // Step 1: Remove control characters except \n, \r, \t
    str = str.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

    // Step 2: Fix unescaped characters inside string values.
    // Walk through character by character, tracking whether we're inside a JSON string.
    let result = '';
    let inString = false;
    let i = 0;
    while (i < str.length) {
      const ch = str[i];

      if (!inString) {
        if (ch === '"') {
          inString = true;
          result += ch;
        } else {
          result += ch;
        }
        i++;
      } else {
        // We're inside a string
        if (ch === '\\') {
          // Escaped character - keep the pair
          result += ch;
          if (i + 1 < str.length) {
            result += str[i + 1];
          }
          i += 2;
        } else if (ch === '"') {
          // Could be end of string or an unescaped quote within the value.
          // Look ahead: if the next non-whitespace char is a valid JSON token
          // after a string value (: , ] }), this is the real closing quote.
          const rest = str.substring(i + 1).trimStart();
          const nextChar = rest[0];
          if (nextChar === ':' || nextChar === ',' || nextChar === '}' || nextChar === ']' || rest.length === 0) {
            // Legitimate end of string
            inString = false;
            result += ch;
          } else {
            // Unescaped quote inside the string - escape it
            result += '\\"';
          }
          i++;
        } else if (ch === '\n') {
          // Unescaped newline inside a string
          result += '\\n';
          i++;
        } else if (ch === '\r') {
          result += '\\r';
          i++;
        } else if (ch === '\t') {
          result += '\\t';
          i++;
        } else {
          result += ch;
          i++;
        }
      }
    }

    // Step 3: Remove trailing commas before } or ]
    result = result.replace(/,\s*([}\]])/g, '$1');

    return result;
  }

  /**
   * Extract JSON string from Claude's response text
   */
  extractJSON(content) {
    let jsonStr = content.trim();

    // Handle markdown code blocks
    const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) {
      jsonStr = jsonMatch[1].trim();
    }

    // Find the outermost braces
    const startIdx = jsonStr.indexOf('{');
    const endIdx = jsonStr.lastIndexOf('}');
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      jsonStr = jsonStr.substring(startIdx, endIdx + 1);
    }

    return jsonStr;
  }

  /**
   * Validate and normalize a parsed suggestions object
   */
  normalizeSuggestions(parsed) {
    if (!parsed.suggestions || !Array.isArray(parsed.suggestions)) {
      console.warn('Response missing suggestions array:', parsed);
      return { suggestions: [] };
    }

    const validSuggestions = parsed.suggestions
      .filter(s => s && typeof s === 'object')
      .map((s, index) => ({
        id: s.id || `sug_${String(index + 1).padStart(3, '0')}`,
        type: ['replace', 'delete', 'insert', 'comment_only'].includes(s.type) ? s.type : 'replace',
        priority: ['high', 'medium', 'low'].includes(s.priority) ? s.priority : 'medium',
        category: s.category || 'general',
        original_text: s.original_text || '',
        suggested_text: s.suggested_text || '',
        context_before: s.context_before || '',
        context_after: s.context_after || '',
        explanation: s.explanation || '',
        paragraph_number: s.paragraph_number || null
      }))
      .filter(s => s.original_text || s.type === 'insert');

    console.log(`Parsed ${validSuggestions.length} valid suggestions`);
    return { suggestions: validSuggestions };
  }

  /**
   * Parse Claude's response to extract suggestions
   */
  parseResponse(response) {
    const content = response.content?.[0]?.text;
    if (!content) {
      throw new Error('Empty response from Claude');
    }

    console.log('Raw Claude response:', content.substring(0, 500));

    const jsonStr = this.extractJSON(content);

    // Attempt 1: Parse as-is
    try {
      return this.normalizeSuggestions(JSON.parse(jsonStr));
    } catch (e) {
      console.warn('Initial JSON parse failed, attempting repair:', e.message);
    }

    // Attempt 2: Repair and retry
    try {
      const repaired = this.repairJSON(jsonStr);
      return this.normalizeSuggestions(JSON.parse(repaired));
    } catch (e) {
      console.warn('Repaired JSON parse failed, trying regex extraction:', e.message);
    }

    // Attempt 3: Extract individual suggestion objects with regex
    try {
      const suggestions = [];
      // Match individual JSON objects that look like suggestions
      const objectPattern = /\{[^{}]*"original_text"\s*:\s*"[^"]*"[^{}]*\}/g;
      const matches = jsonStr.match(objectPattern);
      if (matches && matches.length > 0) {
        for (const match of matches) {
          try {
            const repaired = this.repairJSON(match);
            const obj = JSON.parse(repaired);
            if (obj.original_text) {
              suggestions.push(obj);
            }
          } catch {
            // Skip this suggestion
          }
        }
        if (suggestions.length > 0) {
          console.log(`Regex extraction recovered ${suggestions.length} suggestions`);
          return this.normalizeSuggestions({ suggestions });
        }
      }
    } catch (e) {
      console.warn('Regex extraction failed:', e.message);
    }

    console.error('All parsing attempts failed. Raw response:', jsonStr.substring(0, 1000));
    throw new Error('Failed to parse suggestions from Claude. The response may have contained complex text that broke JSON formatting. Please try again.');
  }
}

export default ClaudeAPI;
