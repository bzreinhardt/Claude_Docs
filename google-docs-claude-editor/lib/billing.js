const HOST = 'com.bzreinhardt.docs_editor';

export function billingMode(value) {
  return ['preferred', 'openrouter'].includes(value) ? value : 'subscription';
}

export function subscriptionProvider(id) {
  if (/^~?anthropic\/claude-(opus|haiku|sonnet|fable)-[\d.-]+$/.test(id) ||
      /^~anthropic\/claude-(opus|haiku|sonnet|fable)-latest$/.test(id)) return 'Claude Code';
  if (/^openai\/gpt-\d+(\.\d+)?(-[a-z0-9]+)*$/.test(id) ||
      /^~openai\/gpt-[a-z0-9-]+-latest$/.test(id)) return 'Codex';
  if (/^~?google\/gemini-[a-z0-9.-]+$/.test(id)) return 'Antigravity';
  return null;
}

export function subscriptionModel(id, catalog) {
  const provider = subscriptionProvider(id);
  if (!provider) throw new Error('Choose a Claude, GPT or Gemini model for subscriptions, or select OpenRouter.');
  if (!id.startsWith('~')) return id;
  const target = catalog?.models?.find(m => m.id === id)?.target;
  if (!target || target.startsWith('~') || subscriptionProvider(target) !== provider) {
    throw new Error('Refresh models in Settings to resolve Latest, or choose a specific version.');
  }
  return target;
}

// Antigravity lists reasoning levels separately. Show each base model once.
export function geminiModels(slugs) {
  return [...new Set(slugs.map(slug => slug.replace(/-(low|medium|high|xhigh)$/, '')))];
}

export function inSubscriptionMenu(model, gemini) {
  const provider = subscriptionProvider(model.id);
  if (!provider) return false;
  if (provider !== 'Antigravity' || !gemini?.length) return true;
  if (model.id.startsWith('~') && !model.target) return true;
  return gemini.includes((model.target || model.id).split('/')[1]);
}

// A native port keeps the MV3 worker alive while the CLI processes a long document.
// File extraction is a separate local operation from model generation.
export function callCompanion(request) {
  const unavailable = 'Cannot reach the Docs Editor companion. Check the installation in Settings.';
  return new Promise((resolve, reject) => {
    let port;
    try {
      port = chrome.runtime.connectNative(HOST);
    } catch {
      reject(new Error(unavailable));
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error('The subscription client timed out.'));
      port.disconnect();
    }, 215000);
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      const reason = chrome.runtime.lastError?.message;
      reject(new Error(reason ? unavailable + ' ' + reason : unavailable));
    });
    port.onMessage.addListener(result => {
      clearTimeout(timer);
      resolve(result);
      port.disconnect();
    });
    try {
      port.postMessage(request);
    } catch {
      clearTimeout(timer);
      reject(new Error('Could not send the request to the Docs Editor companion.'));
      port.disconnect();
    }
  });
}

// null permits exactly one OpenRouter request. Only explicit OpenRouter mode
// or an approved retry on a reported quota error can reach that branch.
export async function trySubscription(params, options) {
  const mode = billingMode(options.mode);
  if (mode === 'openrouter') return null;

  const model = subscriptionModel(params.model, options.catalog);
  const response = await callCompanion({
    type: 'generate', model, system: params.system || '', messages: params.messages,
    fableIncluded: options.fableIncluded === true
  });
  if (response?.ok && typeof response.text === 'string' && response.text.trim()) {
    return { content: [{ type: 'text', text: response.text }], model, stop_reason: 'stop' };
  }
  const error = response?.error || 'The subscription client returned no answer.';
  if (response?.code === 'quota' && mode === 'preferred' && options.approveRetry) {
    if (await options.approveRetry(params.model)) return null;
    throw new Error(error + ' No OpenRouter request was made.');
  }
  throw new Error(error);
}
