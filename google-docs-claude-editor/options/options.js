// Options Page Controller

import { writingMode } from '../lib/writing.js';
import { resolveModel } from '../lib/claude-api.js';
import { ModelPicker } from '../lib/model-picker.js';
import { callCompanion, geminiModels } from '../lib/billing.js';

class OptionsController {
  constructor() {
    this.init();
  }

  async init() {
    this.bindElements();
    this.bindEvents();
    await this.modelPicker.ready;
    await this.loadSettings();
    await this.checkAuthStatus();
    await this.loadSamples();
    await this.loadStyleProfile();
  }

  bindElements() {
    document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version;
    this.apiKeyInput = document.getElementById('api-key-input');
    this.checkCompanionBtn = document.getElementById('check-companion');
    this.companionStatus = document.getElementById('companion-status');
    this.modelPicker = new ModelPicker(document.getElementById('model-select'), {
      customInput: document.getElementById('custom-model-input'),
      refreshButton: document.getElementById('refresh-models'),
      status: document.getElementById('catalog-status')
    });
    this.toggleVisibilityBtn = document.getElementById('toggle-visibility');
    this.saveBtn = document.getElementById('save-btn');
    this.statusMessage = document.getElementById('status-message');
    this.googleAuthBtn = document.getElementById('google-auth-btn');
    this.googleDisconnectBtn = document.getElementById('google-disconnect-btn');
    this.authIndicator = document.getElementById('auth-indicator');
    this.authText = document.getElementById('auth-text');
    this.mode = document.getElementById('writing-mode');
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.writingMode && this.mode.value === this.savedMode) {
        this.mode.value = this.savedMode = writingMode(changes.writingMode.newValue);
      }
    });
    this.editingStyleRadios = document.querySelectorAll('input[name="editing-style"]');
    this.focusCheckboxes = document.querySelectorAll('input[name="focus"]');

    // Writing Samples elements
    this.sampleLabelInput = document.getElementById('sample-label-input');
    this.sampleTextInput = document.getElementById('sample-text-input');
    this.addSampleBtn = document.getElementById('add-sample-btn');
    this.samplesList = document.getElementById('samples-list');

    // Style Profile elements
    this.feedbackCountEl = document.getElementById('feedback-count');
    this.styleProfileTextarea = document.getElementById('style-profile-textarea');
    this.editProfileBtn = document.getElementById('edit-profile-btn');
    this.saveProfileBtn = document.getElementById('save-profile-btn');
    this.cancelProfileBtn = document.getElementById('cancel-profile-btn');
    this.resetStyleBtn = document.getElementById('reset-style-btn');
  }

  bindEvents() {
    this.checkCompanionBtn.addEventListener('click', () => this.checkCompanion());
    this.toggleVisibilityBtn.addEventListener('click', () => this.toggleApiKeyVisibility());
    this.saveBtn.addEventListener('click', () => this.saveSettings());
    this.googleAuthBtn.addEventListener('click', () => this.authenticateGoogle());
    this.googleDisconnectBtn.addEventListener('click', () => this.disconnectGoogle());

    // Writing Samples events
    this.addSampleBtn.addEventListener('click', () => this.addSample());

    // Style Profile events
    this.editProfileBtn.addEventListener('click', () => this.startEditingProfile());
    this.saveProfileBtn.addEventListener('click', () => this.saveProfile());
    this.cancelProfileBtn.addEventListener('click', () => this.cancelEditingProfile());
    this.resetStyleBtn.addEventListener('click', () => this.resetStyleData());
  }

  async checkCompanion() {
    this.checkCompanionBtn.disabled = true;
    this.companionStatus.textContent = 'Checking local sign-ins…';
    try {
      const { providers } = await callCompanion({ type: 'status' });
      const gemini = providers.google.ready ? geminiModels(providers.google.account) : [];
      await chrome.storage.local.set({
        geminiAvailability: { updated: Date.now(), models: gemini }
      }).catch(() => {});
      const labels = { openai: 'Codex', anthropic: 'Claude Code', google: 'Antigravity' };
      this.companionStatus.textContent = Object.entries(labels).map(([id, name]) => {
        const { ready, error, account } = providers[id];
        if (!ready) return `${name} · ${error}`;
        const detail = id === 'google' ? gemini.join(', ') : account;
        return `${name} · Connected (${detail})`;
      }).join('\n');
    } catch {
      this.companionStatus.textContent = 'Companion unavailable. Follow the macOS installation steps in the README. Extension ID is ' + chrome.runtime.id;
    } finally {
      this.checkCompanionBtn.disabled = false;
    }
  }

  toggleApiKeyVisibility() {
    const isPassword = this.apiKeyInput.type === 'password';
    this.apiKeyInput.type = isPassword ? 'text' : 'password';
    this.toggleVisibilityBtn.querySelector('.eye-icon').textContent = isPassword ? '🔒' : '👁';
  }

  async loadSettings() {
    try {
      const settings = await chrome.storage.sync.get([
        'openrouterApiKey',
        'claudeModel',
        'writingMode',
        'editingStyle',
        'focusAreas'
      ]);

      // API Key
      if (settings.openrouterApiKey) {
        this.apiKeyInput.value = settings.openrouterApiKey;
      }

      this.modelPicker.value = settings.claudeModel;
      this.mode.value = this.savedMode = writingMode(settings.writingMode);

      // Editing Style
      const style = settings.editingStyle || 'balanced';
      const styleRadio = document.querySelector(`input[name="editing-style"][value="${style}"]`);
      if (styleRadio) styleRadio.checked = true;

      // Focus Areas
      const focusAreas = settings.focusAreas || ['grammar', 'clarity', 'conciseness', 'tone'];
      this.focusCheckboxes.forEach(checkbox => {
        checkbox.checked = focusAreas.includes(checkbox.value);
      });
    } catch (error) {
      console.error('Error loading settings:', error);
      this.showStatus('Error loading settings', 'error');
    }
  }

  async saveSettings() {
    try {
      const apiKey = this.apiKeyInput.value.trim();

      // Validate API key format
      const mode = this.modelPicker.billing.value;
      if (mode !== 'subscription' && !apiKey) {
        this.showStatus('Enter an OpenRouter key for this billing mode.', 'error');
        return;
      }
      if (mode !== 'subscription' && !apiKey.startsWith('sk-or-')) {
        this.showStatus('Invalid API key format. Should start with sk-or-', 'error');
        return;
      }

      const claudeModel = this.modelPicker.value;
      if (resolveModel(claudeModel) !== claudeModel) {
        this.showStatus('Custom model should be an OpenRouter ID like vendor/model-name', 'error');
        return;
      }

      // Get editing style
      const editingStyle = document.querySelector('input[name="editing-style"]:checked')?.value || 'balanced';

      // Get focus areas
      const focusAreas = Array.from(this.focusCheckboxes)
        .filter(cb => cb.checked)
        .map(cb => cb.value);

      if (focusAreas.length === 0) {
        this.showStatus('Please select at least one focus area', 'error');
        return;
      }

      // Save to storage
      await chrome.storage.sync.set({
        ...(mode !== 'subscription' && { openrouterApiKey: apiKey }),
        claudeModel,
        writingMode: this.mode.value,
        editingStyle,
        focusAreas
      });
      await chrome.storage.local.set({ billingMode: mode, fableIncluded: this.modelPicker.fable.checked });
      this.savedMode = this.mode.value;
      this.modelPicker.billingEdited = false;

      this.showStatus('Settings saved successfully!', 'success');
    } catch (error) {
      console.error('Error saving settings:', error);
      this.showStatus('Error saving settings: ' + error.message, 'error');
    }
  }

  async checkAuthStatus() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'checkAuth' });
      this.updateAuthUI(response.authenticated);
    } catch (error) {
      console.error('Error checking auth status:', error);
      this.updateAuthUI(false);
    }
  }

  updateAuthUI(isAuthenticated) {
    if (isAuthenticated) {
      this.authIndicator.className = 'indicator connected';
      this.authText.textContent = 'Connected to Google';
      this.googleAuthBtn.classList.add('hidden');
      this.googleDisconnectBtn.classList.remove('hidden');
    } else {
      this.authIndicator.className = 'indicator disconnected';
      this.authText.textContent = 'Not connected';
      this.googleAuthBtn.classList.remove('hidden');
      this.googleDisconnectBtn.classList.add('hidden');
    }
  }

  async authenticateGoogle() {
    try {
      this.googleAuthBtn.disabled = true;
      this.googleAuthBtn.textContent = 'Connecting...';

      const response = await chrome.runtime.sendMessage({ type: 'authenticate' });

      if (response.success) {
        this.updateAuthUI(true);
        this.showStatus('Connected to Google successfully!', 'success');
      } else {
        throw new Error(response.error || 'Authentication failed');
      }
    } catch (error) {
      console.error('Auth error:', error);
      this.showStatus('Authentication failed: ' + error.message, 'error');
    } finally {
      this.googleAuthBtn.disabled = false;
      this.googleAuthBtn.textContent = 'Connect Google Account';
    }
  }

  async disconnectGoogle() {
    try {
      await chrome.runtime.sendMessage({ type: 'revokeAuth' });
      this.updateAuthUI(false);
      this.showStatus('Disconnected from Google', 'success');
    } catch (error) {
      console.error('Error disconnecting:', error);
      this.showStatus('Error disconnecting: ' + error.message, 'error');
    }
  }

  // Writing Samples methods

  async loadSamples() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'getSamples' });
      this.renderSamples(response.samples || []);
    } catch (error) {
      console.error('Error loading samples:', error);
    }
  }

  renderSamples(samples) {
    this.samplesList.innerHTML = '';
    if (samples.length === 0) return;

    samples.forEach((sample, index) => {
      const item = document.createElement('div');
      item.className = 'sample-item';
      item.innerHTML = `
        <div class="sample-item-content">
          <div class="sample-item-label">${this.escapeHtml(sample.label)}</div>
          <div class="sample-item-preview">${this.escapeHtml(sample.text)}</div>
        </div>
        <button class="delete-sample-btn" data-index="${index}">Delete</button>
      `;
      item.querySelector('.delete-sample-btn').addEventListener('click', () => this.removeSample(index));
      this.samplesList.appendChild(item);
    });
  }

  async addSample() {
    const label = this.sampleLabelInput.value.trim();
    const text = this.sampleTextInput.value.trim();

    if (!label) {
      this.showStatus('Please enter a label for the sample', 'error');
      return;
    }
    if (!text) {
      this.showStatus('Please paste some sample text', 'error');
      return;
    }

    try {
      await chrome.runtime.sendMessage({ type: 'saveSample', text, label });
      this.sampleLabelInput.value = '';
      this.sampleTextInput.value = '';
      await this.loadSamples();
      this.showStatus('Writing sample added!', 'success');
    } catch (error) {
      console.error('Error saving sample:', error);
      this.showStatus('Error saving sample', 'error');
    }
  }

  async removeSample(index) {
    try {
      await chrome.runtime.sendMessage({ type: 'removeSample', index });
      await this.loadSamples();
      this.showStatus('Sample removed', 'success');
    } catch (error) {
      console.error('Error removing sample:', error);
      this.showStatus('Error removing sample', 'error');
    }
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // Style Profile methods

  async loadStyleProfile() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'getStyleProfile' });
      this.styleProfileTextarea.value = response.profile || '';
      this.feedbackCountEl.textContent = response.totalFeedbackCount || 0;
    } catch (error) {
      console.error('Error loading style profile:', error);
    }
  }

  startEditingProfile() {
    this.profileOriginalValue = this.styleProfileTextarea.value;
    this.styleProfileTextarea.removeAttribute('readonly');
    this.styleProfileTextarea.style.background = 'white';
    this.editProfileBtn.classList.add('hidden');
    this.saveProfileBtn.classList.remove('hidden');
    this.cancelProfileBtn.classList.remove('hidden');
    this.styleProfileTextarea.focus();
  }

  async saveProfile() {
    try {
      await chrome.runtime.sendMessage({
        type: 'setStyleProfile',
        profile: this.styleProfileTextarea.value
      });
      this.finishEditingProfile();
      this.showStatus('Style profile saved!', 'success');
    } catch (error) {
      console.error('Error saving profile:', error);
      this.showStatus('Error saving profile', 'error');
    }
  }

  cancelEditingProfile() {
    this.styleProfileTextarea.value = this.profileOriginalValue || '';
    this.finishEditingProfile();
  }

  finishEditingProfile() {
    this.styleProfileTextarea.setAttribute('readonly', '');
    this.styleProfileTextarea.style.background = '';
    this.editProfileBtn.classList.remove('hidden');
    this.saveProfileBtn.classList.add('hidden');
    this.cancelProfileBtn.classList.add('hidden');
  }

  async resetStyleData() {
    if (!confirm('This will clear all feedback history, your style profile, and all writing samples. Continue?')) {
      return;
    }

    try {
      await chrome.runtime.sendMessage({ type: 'resetStyleData' });
      this.styleProfileTextarea.value = '';
      this.feedbackCountEl.textContent = '0';
      this.samplesList.innerHTML = '';
      this.finishEditingProfile();
      this.showStatus('All style data has been reset', 'success');
    } catch (error) {
      console.error('Error resetting style data:', error);
      this.showStatus('Error resetting style data', 'error');
    }
  }

  showStatus(message, type) {
    this.statusMessage.textContent = message;
    this.statusMessage.className = `status-message ${type}`;
    this.statusMessage.classList.remove('hidden');

    // Auto-hide after 3 seconds
    setTimeout(() => {
      this.statusMessage.classList.add('hidden');
    }, 3000);
  }
}

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  new OptionsController();
});
