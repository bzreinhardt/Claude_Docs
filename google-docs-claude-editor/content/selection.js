// Loaded in the isolated world when the sidebar opens, including on Docs pages
// that were already open when the extension was updated.
(() => {
  if (location.origin !== 'https://docs.google.com' || !location.pathname.startsWith('/document/')) return;
  if (globalThis.docsSelectionInstalled) return;
  globalThis.docsSelectionInstalled = true;

  function clean(text) {
    return text?.replace(/^[\s\u200b]+|[\s\u200b]+$/g, '') || '';
  }

  function selectedText(frame, refresh) {
    // The canvas isn't the selection owner. Docs mirrors the selection into
    // its keyboard input frame, sometimes initially as just a nonbreaking space.
    const selection = frame?.getSelection();
    const text = clean(selection?.toString());
    if (text && !refresh && !text.includes('\n')) return text;

    // Ask Docs for the plain-text representation if the mirror is incomplete.
    // A synthetic event writes to our private buffer, never the OS clipboard.
    if (frame && (refresh || (selection && !selection.isCollapsed))) {
      const target = frame.querySelector('[contenteditable="true"]') || frame.body;
      try {
        const data = new DataTransfer();
        target?.dispatchEvent(new ClipboardEvent('copy', {
          clipboardData: data, bubbles: true, cancelable: true
        }));
        const passage = clean(data.getData('text/plain'));
        if (passage) return passage;
      } catch {
        // Some viewers expose only a DOM selection.
      }
    }
    if (text) return text;
    const native = document.getSelection();
    const editor = document.querySelector('.kix-appview-editor');
    if (native && !native.isCollapsed && editor?.contains(native.anchorNode) && editor.contains(native.focusNode)) {
      return clean(native.toString());
    }
    return '';
  }

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'docs-selection') return;
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    let frame, timer, previous;
    let selecting = false;

    function publish(manual = false) {
      clearTimeout(timer);
      const next = document.querySelector('iframe.docs-texteventtarget-iframe')?.contentDocument;
      if (frame !== next) {
        frame?.removeEventListener('selectionchange', schedule, true);
        frame?.removeEventListener('keyup', onKey, true);
        frame = next;
        frame?.addEventListener('selectionchange', schedule, options);
        frame?.addEventListener('keyup', onKey, options);
      }
      const text = selectedText(frame, manual || selecting);
      const reselected = selecting && text;
      selecting = false;
      if (!manual && !reselected && previous === text) return;
      previous = text;
      port.postMessage({ url: location.href, text, manual });
    }

    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(publish, 100);
    }

    function onKey(event) {
      const extend = event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key);
      if (extend || ((event.metaKey || event.ctrlKey) && event.key === 'a')) {
        selecting = true;
        schedule();
      }
    }

    // The iframe can load after the sidebar or be replaced during navigation.
    document.addEventListener('load', event => {
      if (event.target.matches?.('iframe.docs-texteventtarget-iframe')) schedule();
    }, options);
    document.addEventListener('mouseup', event => {
      if (event.target.closest?.('.kix-appview-editor')) {
        selecting = true;
        schedule();
      }
    }, options);
    document.addEventListener('selectionchange', schedule, options);
    port.onMessage.addListener(() => publish(true));
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      events.abort();
    });
    publish();
  });
})();
