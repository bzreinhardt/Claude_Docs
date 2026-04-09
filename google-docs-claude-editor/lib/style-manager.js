// Style Manager - handles writing samples, feedback history, and style profile

const FEEDBACK_HISTORY_CAP = 200;
const PROFILE_REGEN_THRESHOLD = 10;
const MAX_SAMPLES_CONTEXT_CHARS = 3000;
const MAX_PROFILE_CHARS = 1000;

export class StyleManager {
  /**
   * Get all writing samples
   * @returns {Promise<Array<{text: string, label: string, addedAt: number}>>}
   */
  async getWritingSamples() {
    const { writingSamples } = await chrome.storage.local.get('writingSamples');
    return writingSamples || [];
  }

  /**
   * Save a new writing sample
   */
  async saveWritingSample(text, label) {
    const samples = await this.getWritingSamples();
    samples.push({ text, label, addedAt: Date.now() });
    await chrome.storage.local.set({ writingSamples: samples });
  }

  /**
   * Remove a writing sample by index
   */
  async removeWritingSample(index) {
    const samples = await this.getWritingSamples();
    if (index >= 0 && index < samples.length) {
      samples.splice(index, 1);
      await chrome.storage.local.set({ writingSamples: samples });
    }
  }

  /**
   * Get the feedback history
   * @returns {Promise<Array>}
   */
  async getFeedbackHistory() {
    const { feedbackHistory } = await chrome.storage.local.get('feedbackHistory');
    return feedbackHistory || [];
  }

  /**
   * Record a feedback decision (accept/reject) for a suggestion.
   * Returns true if profile regeneration was triggered.
   */
  async recordFeedback(suggestion, decision) {
    const history = await this.getFeedbackHistory();

    history.push({
      category: suggestion.category || '',
      originalText: suggestion.original_text || '',
      suggestedText: suggestion.suggested_text || '',
      explanation: suggestion.explanation || '',
      decision,
      timestamp: Date.now()
    });

    // Cap at FEEDBACK_HISTORY_CAP (FIFO)
    while (history.length > FEEDBACK_HISTORY_CAP) {
      history.shift();
    }

    // Bump the counter
    const { feedbackCountSinceLastProfile } = await chrome.storage.local.get('feedbackCountSinceLastProfile');
    const newCount = (feedbackCountSinceLastProfile || 0) + 1;

    await chrome.storage.local.set({
      feedbackHistory: history,
      feedbackCountSinceLastProfile: newCount
    });

    return newCount >= PROFILE_REGEN_THRESHOLD;
  }

  /**
   * Reset the feedback counter (called after profile regeneration)
   */
  async resetFeedbackCounter() {
    await chrome.storage.local.set({ feedbackCountSinceLastProfile: 0 });
  }

  /**
   * Get the current style profile
   * @returns {Promise<string>}
   */
  async getStyleProfile() {
    const { styleProfile } = await chrome.storage.local.get('styleProfile');
    return styleProfile || '';
  }

  /**
   * Set the style profile manually or from auto-generation
   */
  async setStyleProfile(text) {
    await chrome.storage.local.set({ styleProfile: text });
  }

  /**
   * Generate a style profile by sending feedback history to Claude.
   * @param {object} claudeApi - ClaudeAPI instance
   */
  async generateStyleProfile(claudeApi) {
    const history = await this.getFeedbackHistory();
    if (history.length === 0) return '';

    const accepted = history.filter(f => f.decision === 'accepted');
    const rejected = history.filter(f => f.decision === 'rejected');

    let prompt = `Based on the following editing feedback from a user, write a concise style guide (3-8 bullet points) describing their writing preferences. What kinds of changes do they like? What do they reject?\n\n`;

    if (accepted.length > 0) {
      prompt += `ACCEPTED suggestions:\n`;
      for (const f of accepted.slice(-50)) {
        prompt += `- [${f.category}] "${f.originalText}" -> "${f.suggestedText}" (${f.explanation})\n`;
      }
      prompt += '\n';
    }

    if (rejected.length > 0) {
      prompt += `REJECTED suggestions:\n`;
      for (const f of rejected.slice(-50)) {
        prompt += `- [${f.category}] "${f.originalText}" -> "${f.suggestedText}" (${f.explanation})\n`;
      }
      prompt += '\n';
    }

    prompt += `Write only the style guide bullets, nothing else.`;

    const response = await claudeApi.createMessage({
      model: 'claude-sonnet-4-5-20250929',
      max_tokens: 1024,
      messages: [{ role: 'user', content: prompt }]
    });

    const profileText = response.content?.[0]?.text || '';
    await this.setStyleProfile(profileText);
    await this.resetFeedbackCounter();
    return profileText;
  }

  /**
   * Build a style context string ready to insert into system prompts.
   * Combines the style profile and writing samples, capped for token budget.
   */
  async buildStyleContext() {
    const [profile, samples] = await Promise.all([
      this.getStyleProfile(),
      this.getWritingSamples()
    ]);

    let context = '';

    if (profile) {
      const truncatedProfile = profile.substring(0, MAX_PROFILE_CHARS);
      context += `\nThe author's editing preferences (learned from past feedback):\n${truncatedProfile}\n`;
    }

    if (samples.length > 0) {
      context += `\nExamples of the author's writing style:\n---\n`;
      let charsUsed = 0;
      for (const sample of samples) {
        const entry = `[${sample.label}]\n${sample.text}\n\n`;
        if (charsUsed + entry.length > MAX_SAMPLES_CONTEXT_CHARS) {
          // Add as much of this sample as fits
          const remaining = MAX_SAMPLES_CONTEXT_CHARS - charsUsed;
          if (remaining > 50) {
            context += entry.substring(0, remaining) + '...\n';
          }
          break;
        }
        context += entry;
        charsUsed += entry.length;
      }
      context += `---\n`;
    }

    return context;
  }

  /**
   * Reset all style data (feedback history, profile, samples, counter)
   */
  async resetAll() {
    await chrome.storage.local.remove([
      'writingSamples',
      'feedbackHistory',
      'styleProfile',
      'feedbackCountSinceLastProfile'
    ]);
  }

  /**
   * Get the count of feedback decisions since last profile generation
   */
  async getFeedbackCount() {
    const { feedbackCountSinceLastProfile } = await chrome.storage.local.get('feedbackCountSinceLastProfile');
    return feedbackCountSinceLastProfile || 0;
  }

  /**
   * Get total feedback decisions count
   */
  async getTotalFeedbackCount() {
    const history = await this.getFeedbackHistory();
    return history.length;
  }
}

export default StyleManager;
