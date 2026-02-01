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
      documentTitle = 'Untitled Document'
    } = options;

    const systemPrompt = this.buildSystemPrompt(editingStyle, focusAreas);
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
  buildSystemPrompt(editingStyle, focusAreas) {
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

    return `${styleInstructions[editingStyle] || styleInstructions.balanced}

Focus areas: ${activeFocus}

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
   * Parse Claude's response to extract suggestions
   */
  parseResponse(response) {
    const content = response.content?.[0]?.text;
    if (!content) {
      throw new Error('Empty response from Claude');
    }

    console.log('Raw Claude response:', content.substring(0, 500));

    // Try to extract JSON from the response
    let jsonStr = content.trim();

    // Handle case where response might have markdown code blocks
    const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (jsonMatch) {
      jsonStr = jsonMatch[1].trim();
    }

    // Try to find JSON object in the response - match the outermost braces
    const startIdx = jsonStr.indexOf('{');
    const endIdx = jsonStr.lastIndexOf('}');
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      jsonStr = jsonStr.substring(startIdx, endIdx + 1);
    }

    try {
      const parsed = JSON.parse(jsonStr);

      // Validate structure
      if (!parsed.suggestions || !Array.isArray(parsed.suggestions)) {
        console.warn('Response missing suggestions array:', parsed);
        return { suggestions: [] };
      }

      // Validate and clean each suggestion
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
    } catch (parseError) {
      console.error('Failed to parse Claude response:', parseError);
      console.error('Attempted to parse:', jsonStr.substring(0, 1000));
      throw new Error(`Failed to parse suggestions from Claude: ${parseError.message}`);
    }
  }
}

export default ClaudeAPI;
