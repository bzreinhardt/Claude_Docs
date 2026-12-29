import { AVAILABLE_MODELS, resolveModel } from './claude-api.js';
import { CATALOG_KEY, REFRESH_INTERVAL, fetchCatalog, menuModels } from './model-catalog.js';

const CUSTOM = '__custom__';

// The sidebar saves changes immediately. Settings also supports editing a
// custom ID, and must keep unsaved changes intact during background refreshes.
export class ModelPicker {
  constructor(select, { customInput, refreshButton, status } = {}) {
    this.select = select;
    this.customInput = customInput;
    this.refreshButton = refreshButton;
    this.status = status;
    this.updated = 0;
    this.render(AVAILABLE_MODELS);
    select.addEventListener('change', () => {
      this.editingCustom = select.value === CUSTOM;
      this.showCustomInput();
      if (this.editingCustom) customInput.focus();
    });
    customInput?.addEventListener('input', () => { this.editingCustom = true; });
    refreshButton?.addEventListener('click', () => this.refresh());
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') this.useCatalog(changes[CATALOG_KEY]?.newValue);
      // Follow a change in another window unless Settings has an unsaved edit.
      if (area === 'sync' && changes.claudeModel &&
          (!customInput || this.value === resolveModel(changes.claudeModel.oldValue))) {
        this.value = changes.claudeModel.newValue;
      }
    });
    this.start();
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
  }

  render(menu, catalog = menu) {
    const selected = this.value;
    const labels = new Map(catalog.map(m => [m.id, m.label]));
    const groups = new Map();
    for (const model of menu) {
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
      this.select.add(new Option('Custom OpenRouter model…', CUSTOM));
      this.customInput.list.replaceChildren(...catalog.map(m => new Option(m.label, m.id)));
    }
    if (this.editingCustom) {
      this.select.value = CUSTOM;
    } else {
      this.value = selected;
    }
  }

  async start() {
    const stored = await chrome.storage.local.get(CATALOG_KEY).catch(() => ({}));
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
