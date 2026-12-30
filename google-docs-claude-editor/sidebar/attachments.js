import {
  MAX_CHARS, attachmentKey, importDoc, importFile, parseDocLink, saveAttachments
} from '../lib/attachments.js';

const byId = id => document.getElementById(id);

export class AttachmentPanel {
  constructor() {
    this.button = byId('attachments-btn');
    this.dialog = byId('attachments');
    this.input = byId('attachment-input');
    this.link = byId('attachment-link');
    this.status = byId('attachment-status');
    this.list = byId('attachment-list');
    this.saveButton = byId('attachments-save');
    this.button.onclick = () => this.open();
    byId('choose-files').onclick = () => this.input.click();
    this.input.onchange = () => {
      const files = Array.from(this.input.files);
      this.input.value = '';
      this.addFiles(files);
    };
    byId('attach-doc').onsubmit = event => {
      event.preventDefault();
      this.run('Reading the Google Doc…', async draft => {
        const imported = await importDoc(parseDocLink(this.link.value));
        if (draft !== this.draft) return;
        draft.files.push(imported);
        this.link.value = '';
        this.render();
      });
    };
    this.link.oninput = () => this.updateTotal();
    this.saveButton.onclick = () => this.run('Saving…', async draft => {
      const record = await saveAttachments(draft.docId, draft.version, draft.files);
      if (draft !== this.draft) return;
      this.updateRecord(record);
      this.dialog.close();
    }, true);
    byId('attachments-cancel').onclick = () => this.dialog.close();
    this.dialog.oncancel = event => {
      if (this.draft?.saving) event.preventDefault();
    };
    this.dialog.onclose = () => {
      // A queued close event can arrive after a new drop reopened the panel.
      if (this.dialog.open) return;
      this.draft = null;
      this.list.replaceChildren();
    };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !this.page) return;
      const change = changes[attachmentKey(this.page.docId)];
      if (change) this.updateRecord(change.newValue);
    });
    this.bindDrop();
  }

  bindDrop() {
    const dragging = active => {
      document.body.classList.toggle('dropping-files', active);
      this.dialog.classList.toggle('dropping-files', active);
    };
    document.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      const allowed = this.page?.loaded && !this.draft?.busy &&
        !byId('main-view').classList.contains('hidden') && !byId('paid-retry').open && !byId('tk-dialog').open && !byId('review-tools').open && !byId('review-setup').open && !byId('review-report').open;
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
      dragging(allowed);
    });
    document.addEventListener('dragleave', event => {
      if (!event.relatedTarget) dragging(false);
    });
    document.addEventListener('drop', event => {
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) return;
      event.preventDefault();
      const allowed = document.body.classList.contains('dropping-files');
      dragging(false);
      if (!allowed) return;
      if (!this.dialog.open) this.open();
      this.addFiles(files);
    });
  }

  async setDocument(docId) {
    if (docId === this.page?.docId) return;
    this.dialog.close();
    this.draft = null;
    this.button.disabled = true;
    this.button.querySelector('span').textContent = 'Attach';
    this.button.title = 'Manage attachments for this document';
    this.button.classList.remove('active');
    const page = this.page = docId ? { docId } : null;
    if (!page) return;
    const key = attachmentKey(docId);
    try {
      const result = await chrome.storage.local.get(key);
      if (page === this.page && !page.loaded) this.updateRecord(result[key]);
    } catch {
      if (page !== this.page) return;
      this.button.querySelector('span').textContent = 'Retry files';
      this.button.disabled = false;
    }
  }

  updateRecord(record) {
    const files = record?.files || [];
    const count = files.filter(file => file.enabled).length;
    Object.assign(this.page, { loaded: true, version: record?.version ?? null, files, count });
    this.button.disabled = false;
    this.button.classList.toggle('active', count > 0);
    this.button.querySelector('span').textContent = files.length
      ? (count === files.length ? count + ' attached' : count + ' of ' + files.length) : 'Attach';
    this.button.title = files.length ? count + ' enabled · ' + files.map(f => f.name).join(', ')
      : 'Manage attachments for this document';
  }

  isCurrent(docId, version) {
    return this.page?.loaded && docId === this.page.docId && version === this.page.version;
  }

  snapshot(docId) {
    if (!this.page?.loaded || this.page.docId !== docId) {
      throw new Error('Attachments are not ready. Check the attachment button and try again.');
    }
    return { attachmentVersion: this.page.version, count: this.page.count };
  }

  open() {
    if (!this.page) return;
    if (!this.page.loaded) {
      const id = this.page.docId;
      this.page = null;
      this.setDocument(id);
      return;
    }
    this.draft = structuredClone(this.page);
    this.setBusy(false);
    this.link.value = '';
    this.status.textContent = '';
    this.render();
    this.dialog.showModal();
    this.dialog.querySelector('.attachment-body').scrollTop = 0;
  }

  setBusy(busy, saving = false) {
    this.draft.busy = busy;
    this.draft.saving = saving;
    this.dialog.querySelectorAll('input, textarea, button').forEach(el => el.disabled = busy);
    byId('attachments-cancel').disabled = saving;
  }

  async run(progress, operation, saving = false) {
    const draft = this.draft;
    if (!draft || draft.busy) return;
    this.setBusy(true, saving);
    this.status.textContent = progress;
    try {
      const error = await operation(draft);
      if (draft === this.draft) this.status.textContent = error || '';
    } catch (error) {
      if (draft === this.draft) this.status.textContent = error.message;
    } finally {
      if (draft === this.draft) {
        this.setBusy(false);
        this.updateTotal();
      }
    }
  }

  addFiles(files) {
    this.run('Extracting text…', async draft => {
      const errors = [];
      for (const file of files) {
        if (draft !== this.draft) return;
        try {
          draft.files.push(await importFile(file));
        } catch (error) {
          errors.push(file.name + ' — ' + error.message);
        }
      }
      if (draft === this.draft) this.render();
      return errors.join('\n');
    });
  }

  updateTotal() {
    const total = this.draft.files.reduce((n, f) => n + (f.enabled ? f.text.length : 0), 0);
    const limit = total > MAX_CHARS;
    const counter = byId('attachment-total');
    counter.classList.toggle('over-limit', limit);
    counter.textContent = limit ? 'Uncheck files to stay under 100,000 characters.'
      : total.toLocaleString() + ' / 100,000 characters';
    this.saveButton.disabled = limit || this.draft.busy || !!this.link.value.trim();
  }

  render() {
    this.list.replaceChildren();
    const files = this.draft.files;
    files.forEach((file, index) => {
      const item = byId('attachment-item').content.cloneNode(true);
      const toggle = item.querySelector('input');
      toggle.checked = file.enabled;
      toggle.onchange = () => {
        file.enabled = toggle.checked;
        this.updateTotal();
      };
      item.querySelector('strong').textContent = file.name;
      const remove = item.querySelector('.remove-file');
      remove.setAttribute('aria-label', 'Remove ' + file.name);
      remove.onclick = () => {
        files.splice(index, 1);
        this.render();
      };
      const refresh = item.querySelector('.refresh-doc');
      refresh.hidden = !file.source;
      refresh.onclick = () => this.run('Refreshing the Google Doc…', async draft => {
        const { name, text } = await importDoc(file.source);
        if (draft !== this.draft) return;
        Object.assign(file, { name, text });
        this.render();
      });
      const note = item.querySelector('textarea');
      note.value = file.note;
      note.setAttribute('aria-label', 'Note for ' + file.name);
      note.oninput = () => { file.note = note.value; };
      item.querySelector('summary').textContent = 'Preview · ' + file.text.length.toLocaleString() + ' characters';
      item.querySelector('pre').textContent = file.text;
      this.list.appendChild(item);
    });
    this.updateTotal();
  }
}
