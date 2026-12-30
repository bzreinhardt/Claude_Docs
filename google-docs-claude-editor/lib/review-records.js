import { conversationKey } from './chat-manager.js';

// Handled by the worker so two open sidebars cannot replace one another's
// results or charge for two runs against the same saved state.
export function recordKey(kind, docId, tabId) {
  return kind + ':' + conversationKey(docId, tabId);
}

export function updateRecord(manager, kind, request, change) {
  const key = recordKey(kind, request.docId, request.tabId);
  return manager.inOrder(key, async () => {
    const record = (await chrome.storage.local.get(key))[key];
    if (request.version !== (record?.version ?? null)) {
      throw new Error('Another window updated this report. Reopen it to see the latest version.');
    }
    if (!change) {
      await chrome.storage.local.remove(key);
      return { record: null };
    }
    const next = await change(record);
    next.version = crypto.randomUUID();
    try {
      await chrome.storage.local.set({ [key]: next });
    } catch {
      throw new Error('Couldn’t save this report locally. Free some extension storage and try again. Your previous report is unchanged.');
    }
    return { record: next };
  });
}
