const explanations = {
  ready: 'Apply adds a suggested edit in Google Docs.',
  unmatched: 'No unique match in the active draft. Select a longer passage in Docs and try again.',
  stale: 'The passage moved or changed. Ask for a fresh rewrite.',
  pending: 'Sending the edit. Check Docs before trying another change.',
  uncertain: 'Could not verify the result. Check Docs before trying another change.',
  unsupported: 'Google declined native suggestions. Copy this version or confirm a direct replacement.',
  suggested: 'Suggestion added. Accept or reject it in Docs.',
  replaced: 'Text replaced in Docs.'
};

// Mark the changed span without modifying either verbatim string.
function compare(container, { original, replacement }) {
  const before = original.split(/(\s+)/);
  const after = replacement.split(/(\s+)/);
  let start = 0;
  let tail = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before[start] === after[start]) start++;
  while (tail < max - start && before.at(-tail - 1) === after.at(-tail - 1)) tail++;
  function draw(selector, tag, words) {
    const end = words.length - tail;
    const change = document.createElement(tag);
    change.textContent = words.slice(start, end).join('');
    container.querySelector(selector).replaceChildren(words.slice(0, start).join(''), change, words.slice(end).join(''));
  }
  draw('.rewrite-before', 'del', before);
  draw('.rewrite-after', 'ins', after);
}

export function confirmReplacement(edit) {
  const dialog = document.getElementById('direct-rewrite');
  compare(dialog, edit);
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => {
    resolve(dialog.returnValue === 'replace');
  }, { once: true }));
}

export function rewriteCard(edit, { refine, apply }) {
  const card = document.getElementById('rewrite-card').content.cloneNode(true);
  compare(card, edit);
  const status = card.querySelector('.rewrite-status');
  status.textContent = explanations[edit.state];
  const copy = card.querySelector('.copy-rewrite');
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(edit.replacement);
      copy.textContent = 'Copied';
    } catch {
      status.textContent = 'Select the revision and use your keyboard to copy it.';
    }
  };
  const refineBtn = card.querySelector('.refine-rewrite');
  const applyBtn = card.querySelector('.apply-rewrite');
  if (edit.state === 'ready' || edit.state === 'unsupported') {
    refineBtn.onclick = () => refine(edit);
    if (edit.state === 'unsupported') applyBtn.textContent = 'Replace directly…';
    applyBtn.onclick = () => apply(edit);
  } else {
    refineBtn.remove();
    applyBtn.remove();
  }
  return card;
}
