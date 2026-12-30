function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function action(label, run, className = '') {
  const button = element('button', 'tool-link ' + className, label);
  button.onclick = () => run(button);
  return button;
}

const next = {
  approach: ['Build outline', 'outline'],
  outline: ['Show example', 'example']
};

const stageNames = { approach: 'Approach', outline: 'Outline', example: 'Example prose' };

export class Coaching {
  constructor(sidebar) {
    this.sidebar = sidebar;
    this.pins = document.getElementById('pins');
    this.list = document.getElementById('pins-list');
    this.toggle = document.getElementById('pins-toggle');
    this.toggle.onclick = () => this.open(this.pins.classList.contains('hidden'));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[this.key]) this.showPins(changes[this.key].newValue || []);
    });
  }

  open(active) {
    this.pins.classList.toggle('hidden', !active);
    this.toggle.setAttribute('aria-pressed', String(active));
    this.sidebar.chatMessages.classList.toggle('hidden', active);
    this.sidebar.clearChatBtn.hidden = active;
    if (!active) this.sidebar.chatMessages.scrollTop = this.sidebar.chatMessages.scrollHeight;
  }

  async setDocument(docId) {
    const key = this.key = 'pins:' + docId;
    this.open(false);
    this.showPins([]);
    try {
      const data = await chrome.storage.local.get(key);
      if (key === this.key) this.showPins(data[key] || []);
    } catch {
      if (key === this.key) this.sidebar.chatStatus.textContent = 'Couldn’t read the scratchpad.';
    }
  }

  showPins(pins) {
    this.toggle.textContent = 'Scratchpad' + (pins.length ? ' · ' + pins.length : '');
    this.list.replaceChildren();
    if (!pins.length) this.list.append(element('p', '', 'Pin a reply or alternative to keep it here.'));
    for (const item of pins) {
      const card = element('article', 'coach-card');
      card.append(element('h4', '', item.label), element('p', 'example-text', item.text),
        this.tools(item, true));
      this.list.append(card);
    }
  }

  async updatePin(item, remove, button) {
    const key = this.key;
    button.disabled = true;
    try {
      await navigator.locks.request(key, async () => {
        const pins = (await chrome.storage.local.get(key))[key] || [];
        const others = pins.filter(pin => pin.text !== item.text);
        if (!remove) others.unshift(item);
        if (others.length) await chrome.storage.local.set({ [key]: others });
        else await chrome.storage.local.remove(key);
      });
      if (!remove) button.textContent = 'Pinned';
    } catch {
      if (key === this.key) this.sidebar.chatStatus.textContent = 'Couldn’t update the scratchpad. Check local storage.';
    } finally {
      button.disabled = false;
    }
  }

  tools(item, pinned = false, another = false, discuss = null) {
    const bar = element('div', 'coach-actions');
    const compose = instruction => {
      this.open(false);
      this.sidebar.composeAbout(item.text, instruction);
    };
    bar.append(
      action('Copy', async button => {
        try {
          await navigator.clipboard.writeText(item.text);
          button.textContent = 'Copied';
        } catch {
          this.sidebar.chatStatus.textContent = 'Select the text and use your keyboard to copy.';
        }
      }),
      action(pinned ? 'Remove' : 'Pin', button => this.updatePin(item, pinned, button)),
      action('Discuss', discuss || (() => compose('')))
    );
    if (another) bar.append(action('Another version', () => compose(
      'Show another version with a different approach. Keep the meaning and the facts.'
    )));
    return bar;
  }

  decorate(bubble, turn, selection, mode) {
    const { sketch, options, content, edit } = turn;
    if (options && mode !== 'critic') {
      if (selection) {
        const original = element('details', 'coach-original');
        original.append(element('summary', '', 'Your original'), element('p', 'example-text', selection));
        bubble.prepend(original);
      }
      options.forEach(({ label, text }, i) => {
        const card = element('article', 'coach-card');
        card.append(element('h4', '', String.fromCharCode(65 + i) + ' · ' + label),
          element('p', 'example-text', text), this.tools({ label, text }, false, true));
        bubble.append(card);
      });
      return;
    }
    if (edit && mode === 'editor') return;
    const label = sketch ? stageNames[sketch.stage] : edit ? 'Earlier revision' : 'Reply';
    const text = edit?.replacement || content;
    if (sketch) bubble.querySelector('.chat-message-sender').textContent = label;
    if (edit && mode === 'coach') bubble.append(element('p', 'example-text', text));
    const bar = this.tools({ label, text: mode === 'critic' ? content : text }, false, sketch?.stage === 'example' && mode !== 'critic');
    if (sketch && next[sketch.stage] && mode !== 'critic') {
      const [name, task] = next[sketch.stage];
      bar.append(action(name, () => this.sidebar.sendMessage({
        task, sourceId: sketch.id, selection, prompt: name + ' for “' + sketch.brief + '”'
      }), 'advance-sketch'));
    }
    bubble.append(bar);
  }
}
