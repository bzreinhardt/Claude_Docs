import {
  AVAILABLE_MODELS, MODEL_PROVIDERS, OPENROUTER_API_BASE, modelProvider, resolveModel
} from './claude-api.js';

export const CATALOG_KEY = 'openRouterCatalogV1';
export const REFRESH_INTERVAL = 6 * 60 * 60 * 1000;

// Store only the fields the pickers need. OpenRouter also lists batch-only
// variants and media generators that happen to return text alongside media.
export function parseCatalog(data) {
  const models = new Map();
  if (!Array.isArray(data)) throw new Error('Invalid model catalog');
  for (const model of data) {
    const { id, architecture, endpoints, name, alias_target } = model || {};
    if (typeof id !== 'string' || resolveModel(id) !== id || models.has(id)) continue;
    const inputs = architecture?.input_modalities;
    const outputs = architecture?.output_modalities;
    if (!Array.isArray(inputs) || !inputs.includes('text') ||
        !Array.isArray(outputs) || outputs.length !== 1 || outputs[0] !== 'text') continue;
    if (id.endsWith(':batch')) continue;
    if (endpoints != null && !(Array.isArray(endpoints) && endpoints.includes('/api/v1/chat/completions'))) continue;

    const label = typeof name === 'string' ? name.replace(/^[^:]+: /, '').trim() || id : id;
    const target = alias_target?.slug;
    models.set(id, {
      id, label, target, created: Number(model.created) || 0,
      group: MODEL_PROVIDERS.get(modelProvider(id)) || 'Other recent releases',
      description: target ? `Tracks ${target}` : id
    });
  }
  if (!models.size) throw new Error('No chat models found');
  return [...models.values()].sort((a, b) => b.created - a.created);
}

// Keep the menus short. All text chat models, including specialized models
// and variants, are also searchable by name or ID under Custom in Settings.
export function menuModels(catalog) {
  const standard = catalog.filter(m => !m.id.includes(':'));
  const featured = new Set(AVAILABLE_MODELS.map(m => m.id));
  for (const model of standard) {
    if (model.target) featured.add(model.target);
  }

  const menu = [];
  for (const provider of MODEL_PROVIDERS.keys()) {
    const group = standard.filter(m => modelProvider(m.id) === provider);
    const versions = group.filter(m => !m.id.startsWith('~') && !/(-cyber$|\/claude-mythos-)/.test(m.id));
    menu.push(...versions.filter((m, i) => i < 3 || featured.has(m.id)));
    menu.push(...group.filter(m => m.id.startsWith('~')).sort((a, b) => a.label.localeCompare(b.label)));
  }
  menu.push(...standard.filter(m => !MODEL_PROVIDERS.has(modelProvider(m.id)) && !m.id.startsWith('~')).slice(0, 6));
  return menu.length ? menu : catalog.slice(0, 6);
}

export async function fetchCatalog() {
  // Public metadata only. No OpenRouter key, cookies or document content.
  const response = await fetch(`${OPENROUTER_API_BASE}/models`, {
    credentials: 'omit', cache: 'no-cache', signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Model catalog request failed (${response.status})`);
  const models = parseCatalog((await response.json()).data);
  const catalog = { updated: Date.now(), models };
  // A full local storage area shouldn't prevent using the live choices.
  await chrome.storage.local.set({ [CATALOG_KEY]: catalog }).catch(error => {
    console.warn('Could not cache model catalog:', error.message);
  });
  return catalog;
}
