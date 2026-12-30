import { AVAILABLE_MODELS, resolveModel } from './claude-api.js';
import { CATALOG_KEY, REFRESH_INTERVAL, fetchCatalog, menuModels } from './model-catalog.js';
import { billingMode, inSubscriptionMenu, subscriptionProvider } from './billing.js';

const CUSTOM = '__custom__';

// The sidebar saves changes immediately. Settings also supports editing a
// custom ID, and must keep unsaved changes intact during background refreshes.
export class ModelPicker {
  constructor(select, { customInput, refreshButton, status } = {}) {
    this.select = select;
    this.customInput = customInput;
    this.refreshButton = refreshButton;
    this.status = status;
    this.billing = document.getElementById('billing-select');
    this.fable = document.getElementById('fable-included');
    this.route = document.getElementById('model-route');
    this.updated = 0;
    this.render(AVAILABLE_MODELS);
    this.billing.addEventListener('change', () => {
      this.render(this.menu, this.catalog);
      if (customInput) {
        this.billingEdited = true;
      } else {
        chrome.storage.local.set({ billingMode: this.billing.value });
      }
    });
    this.fable?.addEventListener('change', () => this.updateRoute());
    select.addEventListener('change', () => {
      this.editingCustom = select.value === CUSTOM;
      this.showCustomInput();
      if (this.editingCustom) customInput.focus();
    });
    customInput?.addEventListener('input', () => {
      this.editingCustom = true;
      this.updateRoute();
    });
    refreshButton?.addEventListener('click', () => this.refresh());
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') {
        if (changes.billingMode && !this.billingEdited) {
          this.billing.value = billingMode(changes.billingMode.newValue);
          this.render(this.menu, this.catalog);
        }
        if (changes.fableIncluded) {
          this.fableIncluded = changes.fableIncluded.newValue === true;
          this.updateRoute();
        }
        if (changes.geminiAvailability) {
          this.gemini = changes.geminiAvailability.newValue;
          this.render(this.menu, this.catalog);
        }
        this.useCatalog(changes[CATALOG_KEY]?.newValue);
      }
      // Follow a change in another window unless Settings has an unsaved edit.
      if (area === 'sync' && changes.claudeModel &&
          (!customInput || this.value === resolveModel(changes.claudeModel.oldValue))) {
        this.value = changes.claudeModel.newValue;
      }
    });
    this.ready = this.start();
  }

  get value() {
    return this.select.value === CUSTOM ? this.customInput.value.trim() : this.select.value;
  }

  set value(model) {
    const id = resolveModel(model);
    this.editingCustom = false;
    this.select.querySelector('option[data-saved]')?.remove();
    this.select.value = id;
    if (!this.select.value) {
      if (this.customInput) {
        this.select.value = CUSTOM;
        this.customInput.value = id;
      } else {
        const saved = new Option(`Custom: ${id}`, id);
        saved.dataset.saved = 'true';
        this.select.add(saved);
        this.select.value = id;
      }
    }
    this.showCustomInput();
  }

  showCustomInput() {
    this.customInput?.parentElement.classList.toggle('hidden', this.select.value !== CUSTOM);
    this.updateRoute();
  }

  updateRoute() {
    const paid = this.billing.value === 'openrouter';
    const provider = subscriptionProvider(this.value);
    const fable = this.value.includes('/claude-fable-');
    const included = this.fable?.checked ?? this.fableIncluded;
    this.route.textContent = paid ? 'OpenRouter · billed to your API key'
      : !provider ? 'Choose a subscription model or switch billing to OpenRouter.'
      : fable && !included ? 'Claude Code · Fable requires Max, Ultra or a confirmed Team Premium seat in Settings.'
      : `${provider} · ${this.billing.value === 'preferred' ? 'Ask before a paid retry' : 'Subscription only'}`;
    if (!this.customInput) return;
    document.querySelector('.subscription-options').classList.toggle('hidden', paid);
    document.getElementById('openrouter-settings').classList.toggle('hidden', this.billing.value === 'subscription');
    document.getElementById('billing-description').textContent = {
      subscription: 'Use the signed-in clients on this Mac. Stop if they report a limit. Never retry through OpenRouter.',
      preferred: 'Use the signed-in clients first. If a client reports a limit, ask before sending that request to OpenRouter.',
      openrouter: 'Send all AI requests to OpenRouter using your API key, including automatic style updates.'
    }[this.billing.value];
  }

  render(menu, catalog = menu) {
    this.menu = menu;
    this.catalog = catalog;
    const selected = this.value;
    const paid = this.billing.value === 'openrouter';
    const gemini = Date.now() - this.gemini?.updated < REFRESH_INTERVAL ? this.gemini.models : null;
    const available = model => paid || inSubscriptionMenu(model, gemini);
    const labels = new Map(catalog.map(m => [m.id, m.label]));
    const groups = new Map();
    for (const model of menu) {
      if (!available(model)) continue;
      if (!groups.has(model.group)) {
        const group = document.createElement('optgroup');
        group.label = model.group;
        groups.set(model.group, group);
      }
      const target = this.customInput && labels.get(model.target);
      const option = new Option(target ? `${model.label} (currently ${target})` : model.label, model.id);
      option.title = model.description;
      groups.get(model.group).appendChild(option);
    }
    this.select.replaceChildren(...groups.values());
    if (this.customInput) {
      this.select.add(new Option(paid ? 'Custom OpenRouter model…' : 'Other subscription model…', CUSTOM));
      const choices = catalog.filter(available);
      this.customInput.list.replaceChildren(...choices.map(m => new Option(m.label, m.id)));
    }
    if (this.editingCustom) {
      this.select.value = CUSTOM;
    } else {
      this.value = selected;
    }
  }

  async start() {
    const stored = await chrome.storage.local.get([
      CATALOG_KEY, 'billingMode', 'fableIncluded', 'geminiAvailability'
    ]).catch(() => ({}));
    this.gemini = stored.geminiAvailability;
    this.billing.value = billingMode(stored.billingMode);
    this.fableIncluded = stored.fableIncluded === true;
    if (this.fable) this.fable.checked = this.fableIncluded;
    this.render(AVAILABLE_MODELS);
    this.useCatalog(stored[CATALOG_KEY]);
    if (Date.now() - this.updated >= REFRESH_INTERVAL) this.refresh();
  }

  useCatalog(catalog) {
    if (!catalog?.models?.length || !(catalog.updated > this.updated)) return;
    const menu = menuModels(catalog.models);
    if (!menu.length) return;
    this.render(menu, catalog.models);
    this.updated = catalog.updated;
    if (this.status) this.status.textContent = `Updated ${new Date(this.updated).toLocaleString()}`;
    clearTimeout(this.timer);
    const remaining = this.updated + REFRESH_INTERVAL - Date.now();
    if (remaining > 0) this.timer = setTimeout(() => this.refresh(), remaining);
  }

  async refresh() {
    if (this.refreshButton) this.refreshButton.disabled = true;
    if (this.status) this.status.textContent = 'Checking OpenRouter…';
    try {
      this.useCatalog(await fetchCatalog());
    } catch (error) {
      console.warn('Could not refresh models:', error.message);
      if (this.status) this.status.textContent = this.updated
        ? 'Couldn’t refresh. Showing the last saved list.'
        : 'Couldn’t refresh. Showing built-in models.';
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.refresh(), 60 * 60 * 1000);
    } finally {
      if (this.refreshButton) this.refreshButton.disabled = false;
    }
  }
}
