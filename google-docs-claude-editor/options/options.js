// Options Page Controller

class OptionsController {
  constructor() {
    this.init();
  }

  async init() {
    this.bindElements();
    this.bindEvents();
    await this.loadSettings();
    await this.checkAuthStatus();
  }

  bindElements() {
    this.apiKeyInput = document.getElementById('api-key-input');
    this.toggleVisibilityBtn = document.getElementById('toggle-visibility');
    this.saveBtn = document.getElementById('save-btn');
    this.statusMessage = document.getElementById('status-message');
    this.googleAuthBtn = document.getElementById('google-auth-btn');
    this.googleDisconnectBtn = document.getElementById('google-disconnect-btn');
    this.authIndicator = document.getElementById('auth-indicator');
    this.authText = document.getElementById('auth-text');
    this.editingStyleRadios = document.querySelectorAll('input[name="editing-style"]');
    this.focusCheckboxes = document.querySelectorAll('input[name="focus"]');
  }

  bindEvents() {
    this.toggleVisibilityBtn.addEventListener('click', () => this.toggleApiKeyVisibility());
    this.saveBtn.addEventListener('click', () => this.saveSettings());
    this.googleAuthBtn.addEventListener('click', () => this.authenticateGoogle());
    this.googleDisconnectBtn.addEventListener('click', () => this.disconnectGoogle());
  }

  toggleApiKeyVisibility() {
    const isPassword = this.apiKeyInput.type === 'password';
    this.apiKeyInput.type = isPassword ? 'text' : 'password';
    this.toggleVisibilityBtn.querySelector('.eye-icon').textContent = isPassword ? '🔒' : '👁';
  }

  async loadSettings() {
    try {
      const settings = await chrome.storage.sync.get([
        'anthropicApiKey',
        'editingStyle',
        'focusAreas'
      ]);

      // API Key
      if (settings.anthropicApiKey) {
        this.apiKeyInput.value = settings.anthropicApiKey;
      }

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
      if (apiKey && !apiKey.startsWith('sk-ant-')) {
        this.showStatus('Invalid API key format. Should start with sk-ant-', 'error');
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
        anthropicApiKey: apiKey,
        editingStyle,
        focusAreas
      });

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
