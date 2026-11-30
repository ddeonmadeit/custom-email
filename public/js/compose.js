// The compose sheet: recipients, a free-form "from" address, subject, body,
// attachments, drafts, and sending.
import {
  html,
  el,
  $,
  $$,
  icon,
  avatar,
  openSheet,
  actionSheet,
  toast,
  haptic,
  shake,
  fileSize,
  fileExt,
  debounce,
  fullTime,
} from './ui.js';
import { api, store, uploadFile } from './api.js';

const DRAFT_KEY = 'mail.draft';
const EMAIL_RE = /^[^\s@<>(),;:"[\]\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

export const isEmail = (v) => EMAIL_RE.test(String(v || ''));
const isLocal = (v) => LOCAL_RE.test(v) && !v.includes('..');

export function localOf(address, domain) {
  const a = String(address || '').toLowerCase();
  return domain && a.endsWith(`@${domain}`) ? a.slice(0, -(domain.length + 1)) : null;
}

export function hasDraft() {
  return !!store.get(DRAFT_KEY);
}

// Parse "Jane <jane@x.com>", "jane@x.com", or several separated by , ; or space.
function parseRecipients(text) {
  const out = [];
  const re = /"?([^"<>,;]*?)"?\s*<([^>]+)>|([^\s,;<>]+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[2]) out.push({ address: m[2].trim().toLowerCase(), name: m[1].trim() || null });
    else if (m[3]) out.push({ address: m[3].trim().toLowerCase().replace(/^mailto:/, ''), name: null });
  }
  return out;
}

// Big phone photos are resized (max 2560px) so they send fast and fit.
async function maybeShrinkImage(file, name = file.name) {
  if (!/^image\/(jpeg|heic|heif|webp)$/i.test(file.type) || file.size < 1.5 * 1024 * 1024) {
    return { blob: file, name };
  }
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return { blob: file, name };
    return { blob, name: name.replace(/\.[^.]+$/, '') + '.jpg' };
  } catch {
    return { blob: file, name };
  }
}

let measureCtx = null;
function textWidth(text) {
  measureCtx ||= document.createElement('canvas').getContext('2d');
  measureCtx.font = `600 17px ${getComputedStyle(document.body).fontFamily}`;
  return measureCtx.measureText(text).width;
}

/**
 * ctx: app context (boot, contacts, onSent, onAuthLost)
 * init: { to, cc, bcc, subject, text, localPart, fromName, replyToId, title, fromDraft }
 */
export function openCompose(ctx, init = {}) {
  const { domain, settings, limits } = ctx.boot;
  const signature = (settings.signature || '').trim();
  const draft = init.fromDraft ? store.get(DRAFT_KEY) : null;
  const base = draft || init;

  const defaultText = init.text ?? (signature ? `\n\n${signature}` : '');
  const s = {
    clientId: crypto.randomUUID(),
    to: [...(base.to || [])],
    cc: [...(base.cc || [])],
    bcc: [...(base.bcc || [])],
    showCc: !!(base.cc?.length || base.bcc?.length || base.showCc),
    localPart: base.localPart || settings.localPart || 'hello',
    fromName: base.fromName ?? settings.fromName ?? '',
    subject: base.subject || '',
    text: draft ? draft.text : defaultText,
    replyToId: base.replyToId || null,
    // Files already stored (a saved draft, or "Send Again" / "Forward" of a sent email).
    attachments: (base.attachments || []).map((a) => ({
      key: crypto.randomUUID(),
      fileId: a.id,
      filename: a.filename,
      type: a.type,
      size: a.size,
      status: 'done',
      owned: !!a.owned,
      thumb: null,
    })),
    sending: false,
  };

  const view = el(html`<div class="sheet-inner compose">
      <header class="sheet-bar">
        <button class="btn-text" data-act="cancel">Cancel</button>
        <div class="title">${s.subject || init.title || 'New Message'}</div>
        <button class="btn-send" data-act="send" aria-label="Send" disabled>${icon('send')}</button>
      </header>
      <div class="sheet-scroll">
        ${recipientField('to', 'To:', true)}
        <div class="suggest" data-for="to" hidden></div>
        ${recipientField('cc', 'Cc:')}
        <div class="suggest" data-for="cc" hidden></div>
        ${recipientField('bcc', 'Bcc:')}
        <div class="suggest" data-for="bcc" hidden></div>
        <div class="field from-field">
          <span class="label">From:</span>
          <div class="from-box">
            <div class="from-line">
              <input class="from-local" aria-label="From address (before @${domain})" autocomplete="off"
                autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" />
              <span class="from-domain">@${domain}</span>
            </div>
            <input class="from-name" aria-label="Name shown to recipients" placeholder="Add the name people see"
              autocomplete="name" enterkeyhint="next" />
          </div>
        </div>
        <div class="identities" hidden></div>
        <div class="field">
          <label for="subject-input">Subject:</label>
          <input id="subject-input" class="plain subject" autocomplete="off" enterkeyhint="next" />
        </div>
        <textarea class="body-input" aria-label="Message" autocapitalize="sentences"></textarea>
        <div class="attachments"></div>
      </div>
      <footer class="compose-toolbar">
        <button class="icon-btn" data-act="attach" aria-label="Attach files">${icon('clip')}</button>
        <input type="file" multiple hidden />
        <span class="hint"></span>
      </footer>
    </div>`);

  function recipientField(name, label, withToggle = false) {
    return html`<div class="field recipients" data-field="${name}" ${name !== 'to' ? 'hidden' : ''}>
      <label for="rcpt-${name}">${label}</label>
      <div class="chips"><input id="rcpt-${name}" type="email" inputmode="email" autocomplete="off"
        autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" /></div>
      ${withToggle ? html`<button class="side-btn" data-act="toggle-cc">Cc/Bcc</button>` : ''}
    </div>`;
  }

  const q = (sel) => $(sel, view);
  const sendBtn = q('[data-act="send"]');
  const titleEl = q('.title');
  const localInput = q('.from-local');
  const nameInput = q('.from-name');
  const subjectInput = q('.subject');
  const bodyInput = q('.body-input');
  const fileInput = q('input[type="file"]');
  const idsEl = q('.identities');
  const attsEl = q('.attachments');
  const hintEl = q('.hint');

  localInput.value = s.localPart;
  nameInput.value = s.fromName;
  subjectInput.value = s.subject;
  bodyInput.value = s.text;
  if (s.showCc) showCcFields();

  // ---------- Recipient chips ----------

  const fields = {};
  for (const name of ['to', 'cc', 'bcc']) {
    const field = q(`[data-field="${name}"]`);
    const input = $('input', field);
    const suggest = q(`.suggest[data-for="${name}"]`);
    fields[name] = { field, input, suggest, active: 0, matches: [] };
    renderChips(name);

    input.addEventListener('input', () => {
      const v = input.value;
      if (/[,;]\s*$/.test(v) || (/\s$/.test(v) && isEmail(v.trim()))) {
        commit(name);
      } else {
        showSuggest(name);
      }
      update();
    });
    input.addEventListener('keydown', (e) => {
      const f = fields[name];
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (!f.suggest.hidden && f.matches[f.active]) {
          e.preventDefault();
          pick(name, f.matches[f.active]);
        } else if (input.value.trim()) {
          e.preventDefault();
          commit(name);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          subjectInput.focus();
        }
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (f.suggest.hidden) return;
        e.preventDefault();
        f.active = (f.active + (e.key === 'ArrowDown' ? 1 : -1) + f.matches.length) % f.matches.length;
        renderSuggest(name);
      } else if (e.key === 'Backspace' && !input.value) {
        const selected = $('.chip.selected', f.field);
        if (selected) {
          s[name].splice(Number(selected.dataset.i), 1);
          renderChips(name);
          update();
        } else {
          const chips = $$('.chip', f.field);
          chips[chips.length - 1]?.classList.add('selected');
        }
      } else {
        $$('.chip.selected', f.field).forEach((c) => c.classList.remove('selected'));
      }
    });
    input.addEventListener('paste', (e) => {
      const text = e.clipboardData?.getData('text') || '';
      if (/[,;\n]|\s\S+@/.test(text)) {
        e.preventDefault();
        addPeople(name, parseRecipients(text));
      }
    });
    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== input) {
          commit(name);
          hideSuggest(name);
        }
      }, 120);
    });
    field.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (chip) {
        e.preventDefault();
        const i = Number(chip.dataset.i);
        if (chip.classList.contains('selected')) {
          // Second tap: edit it as text.
          const person = s[name][i];
          s[name].splice(i, 1);
          renderChips(name);
          input.value = person.address;
          input.focus();
          update();
        } else {
          $$('.chip.selected', view).forEach((c) => c.classList.remove('selected'));
          chip.classList.add('selected');
          input.focus({ preventScroll: true });
          haptic();
        }
      } else if (!e.target.closest('button')) {
        input.focus();
      }
    });
    suggest.addEventListener('pointerdown', (e) => {
      const item = e.target.closest('[data-i]');
      if (!item) return;
      e.preventDefault();
      pick(name, fields[name].matches[Number(item.dataset.i)]);
    });
  }

  function renderChips(name) {
    const { field, input } = fields[name];
    $$('.chip', field).forEach((c) => c.remove());
    s[name].forEach((p, i) => {
      const chip = el(
        html`<button type="button" class="chip ${isEmail(p.address) ? '' : 'invalid'}" data-i="${i}" title="${p.address}">${p.name || p.address}</button>`,
      );
      input.before(chip);
    });
  }

  function addPeople(name, people) {
    const taken = new Set([...s.to, ...s.cc, ...s.bcc].map((p) => p.address));
    let added = 0;
    for (const p of people) {
      if (!p.address || taken.has(p.address)) continue;
      const known = ctx.contacts.find((c) => c.address === p.address);
      s[name].push({ address: p.address, name: p.name || known?.name || null });
      taken.add(p.address);
      added++;
    }
    if (added) {
      renderChips(name);
      haptic();
    }
    update();
  }

  function commit(name) {
    const { input } = fields[name];
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    addPeople(name, parseRecipients(text));
    hideSuggest(name);
  }

  function pick(name, contact) {
    fields[name].input.value = '';
    addPeople(name, [contact]);
    hideSuggest(name);
    fields[name].input.focus();
  }

  function showSuggest(name) {
    const f = fields[name];
    const term = f.input.value.trim().toLowerCase();
    if (!term) return hideSuggest(name);
    const taken = new Set([...s.to, ...s.cc, ...s.bcc].map((p) => p.address));
    f.matches = ctx.contacts
      .filter(
        (c) =>
          !taken.has(c.address) &&
          (c.address.includes(term) || (c.name || '').toLowerCase().split(/\s+/).some((w) => w.startsWith(term)) ||
            (c.name || '').toLowerCase().startsWith(term)),
      )
      .slice(0, 5);
    f.active = 0;
    if (!f.matches.length) return hideSuggest(name);
    renderSuggest(name);
  }

  function renderSuggest(name) {
    const f = fields[name];
    f.suggest.innerHTML = f.matches
      .map(
        (c, i) =>
          html`<button type="button" class="suggest-item ${i === f.active ? 'active' : ''}" data-i="${i}">
            ${avatar(c)}<div><div class="s-name">${c.name || c.address}</div>${c.name ? html`<div class="s-addr">${c.address}</div>` : ''}</div>
          </button>`.s,
      )
      .join('');
    f.suggest.hidden = false;
  }

  function hideSuggest(name) {
    fields[name].suggest.hidden = true;
    fields[name].matches = [];
  }

  function showCcFields() {
    s.showCc = true;
    q('[data-field="cc"]').hidden = false;
    q('[data-field="bcc"]').hidden = false;
    q('[data-act="toggle-cc"]').hidden = true;
  }

  // ---------- From address ----------

  function sizeLocal() {
    localInput.style.width = `${Math.max(28, textWidth(localInput.value || 'name') + 20)}px`;
  }
  sizeLocal();

  function renderIdentities() {
    const used = (ctx.boot.stats?.mailboxes || []).map((a) => localOf(a, domain)).filter(Boolean);
    const list = [...new Set([settings.localPart, ...used].filter(Boolean))].filter((l) => l !== s.localPart);
    idsEl.innerHTML = list
      .slice(0, 12)
      .map((l) => html`<button type="button" class="identity" data-local="${l}"><b>${l}</b>@</button>`.s)
      .join('');
    idsEl.hidden = !list.length;
  }

  localInput.addEventListener('focus', () => {
    renderIdentities();
    setTimeout(() => localInput.select(), 0);
  });
  localInput.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.activeElement !== localInput) idsEl.hidden = true;
    }, 120);
    if (!localInput.value) {
      localInput.value = s.localPart = settings.localPart || 'hello';
      sizeLocal();
      update();
    }
  });
  localInput.addEventListener('input', () => {
    const cleaned = localInput.value.toLowerCase().replace(/[^a-z0-9._+-]/g, '');
    if (cleaned !== localInput.value) localInput.value = cleaned;
    s.localPart = cleaned;
    localInput.classList.toggle('invalid', !!cleaned && !isLocal(cleaned));
    sizeLocal();
    update();
  });
  localInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      nameInput.focus();
    } else if (e.key === '@') {
      e.preventDefault();
    }
  });
  idsEl.addEventListener('pointerdown', (e) => {
    const b = e.target.closest('[data-local]');
    if (!b) return;
    e.preventDefault();
    localInput.value = s.localPart = b.dataset.local;
    localInput.classList.remove('invalid');
    sizeLocal();
    haptic();
    renderIdentities();
    update();
  });
  nameInput.addEventListener('input', () => {
    s.fromName = nameInput.value;
    update();
  });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      subjectInput.focus();
    }
  });

  // ---------- Subject & body ----------

  subjectInput.addEventListener('input', () => {
    s.subject = subjectInput.value;
    titleEl.textContent = s.subject.trim() || init.title || 'New Message';
    update();
  });
  subjectInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      bodyInput.focus();
      bodyInput.setSelectionRange(0, 0);
    }
  });

  const grow = () => {
    bodyInput.style.height = 'auto';
    bodyInput.style.height = `${bodyInput.scrollHeight}px`;
  };
  bodyInput.addEventListener('input', () => {
    s.text = bodyInput.value;
    grow();
    update();
  });

  // ---------- Attachments ----------
  // Files upload in the background as soon as you add them, so Send is
  // instant. Each one is stored for good once the email goes out.

  const limit = limits?.maxAttachmentBytes || 25 * 1024 * 1024;
  const maxFiles = limits?.maxAttachments || 20;
  const totalSize = () => s.attachments.reduce((n, a) => n + (a.size || 0), 0);

  q('[data-act="attach"]').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files];
    fileInput.value = '';
    for (const file of files) await addFile(file, file.name);
  });

  async function addFile(file, filename) {
    if (s.attachments.length >= maxFiles) return toast(`You can attach up to ${maxFiles} files.`, { error: true });
    const { blob, name } = await maybeShrinkImage(file, filename);
    if (totalSize() + blob.size > limit) {
      return toast(`Attachments can be up to ${Math.round(limit / 1048576)} MB per email.`, { error: true });
    }
    const att = {
      key: crypto.randomUUID(),
      fileId: null,
      filename: name || 'file',
      type: blob.type || '',
      size: blob.size,
      status: 'uploading',
      progress: 0,
      owned: true,
      blob,
      thumb: /^image\//.test(blob.type) ? URL.createObjectURL(blob) : null,
    };
    s.attachments.push(att);
    haptic();
    renderAtts();
    startUpload(att);
    update();
  }

  function startUpload(att) {
    att.status = 'uploading';
    att.progress = 0;
    const job = uploadFile(att.blob, att.filename, (p) => {
      att.progress = p;
      const node = attsEl.querySelector(`[data-key="${att.key}"]`);
      node?.style.setProperty('--p', String(Math.round(p * 100)));
    });
    att.abort = job.abort;
    att.done = job.promise
      .then((file) => {
        att.fileId = file.id;
        att.status = 'done';
        att.blob = null;
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        att.status = 'error';
        att.error = err.message;
        toast(err.message, { error: true });
      })
      .finally(() => {
        renderAtts();
        update();
      });
  }

  function renderAtts() {
    attsEl.innerHTML = s.attachments
      .map(
        (a) => html`<div class="att ${a.status}" data-key="${a.key}" style="--p:${Math.round((a.progress || 0) * 100)}">
          <div class="att-thumb" ${a.thumb ? html`style="background-image:url('${a.thumb}')"` : ''}>${a.thumb ? '' : fileExt(a.filename)}</div>
          <div class="att-info"><div class="att-name">${a.filename}</div>
            <div class="att-size">${a.status === 'error' ? 'Tap to retry' : a.status === 'uploading' ? 'Uploading…' : fileSize(a.size)}</div></div>
          <button type="button" class="att-x" aria-label="Remove ${a.filename}">${icon('x', 'ico-sm')}</button>
        </div>`.s,
      )
      .join('');
    hintEl.textContent = s.attachments.length ? `${fileSize(totalSize())} of ${Math.round(limit / 1048576)} MB` : '';
  }

  function discard(att) {
    att.abort?.();
    if (att.thumb) URL.revokeObjectURL(att.thumb);
    // Files uploaded here and never sent are removed straight away.
    if (att.owned && att.fileId) api(`/api/files/${att.fileId}`, { method: 'DELETE' }).catch(() => {});
  }

  attsEl.addEventListener('click', (e) => {
    const node = e.target.closest('.att');
    if (!node) return;
    const att = s.attachments.find((a) => a.key === node.dataset.key);
    if (!att) return;
    if (e.target.closest('.att-x')) {
      discard(att);
      s.attachments = s.attachments.filter((a) => a !== att);
      renderAtts();
      update();
    } else if (att.status === 'error' && att.blob) {
      startUpload(att);
      renderAtts();
    }
  });

  // ---------- Drafts ----------

  // "Dirty" means changed since the sheet opened, so an untouched reply or a
  // reopened draft closes without asking.
  const snapshot = () =>
    JSON.stringify([s.to, s.cc, s.bcc, s.localPart, s.fromName.trim(), s.subject.trim(), s.text.trim()]);
  const initialSnapshot = snapshot();
  const initialFiles = s.attachments.map((a) => a.fileId).join();
  const isDirty = () =>
    snapshot() !== initialSnapshot ||
    s.attachments.map((a) => a.fileId).join() !== initialFiles ||
    s.attachments.some((a) => a.status !== 'done') ||
    Object.values(fields).some((f) => f.input.value.trim());

  const saveDraftNow = () => {
    store.set(DRAFT_KEY, {
      to: s.to,
      cc: s.cc,
      bcc: s.bcc,
      showCc: s.showCc,
      localPart: s.localPart,
      fromName: s.fromName,
      subject: s.subject,
      text: s.text,
      replyToId: s.replyToId,
      attachments: s.attachments
        .filter((a) => a.status === 'done')
        .map((a) => ({ id: a.fileId, filename: a.filename, type: a.type, size: a.size, owned: a.owned })),
      savedAt: Date.now(),
    });
  };
  const saveDraft = debounce(saveDraftNow, 500);

  function update() {
    const pending = Object.values(fields).some((f) => isEmail(f.input.value.trim()));
    sendBtn.disabled = s.sending || !(s.to.length + s.cc.length + s.bcc.length > 0 || pending);
    if (!s.sending && isDirty()) saveDraft();
  }

  // ---------- Send ----------

  async function send() {
    if (s.sending) return;
    for (const name of Object.keys(fields)) commit(name);
    const everyone = [...s.to, ...s.cc, ...s.bcc];
    if (!everyone.length) {
      shake(fields.to.field);
      return toast('Add someone to send to.', { error: true });
    }
    const bad = everyone.find((p) => !isEmail(p.address));
    if (bad) {
      shake(view.querySelector('.chip.invalid')?.closest('.field') || fields.to.field);
      return toast(`"${bad.address}" isn't a valid email address.`, { error: true });
    }
    if (!isLocal(s.localPart)) {
      shake(q('.from-field'));
      localInput.focus();
      return toast(`Pick a from address before @${domain}.`, { error: true });
    }
    if (!s.subject.trim()) {
      const ok = await actionSheet({
        title: 'This message has no subject.',
        actions: [{ label: 'Send Anyway', value: true }],
      });
      if (!ok) return;
    }

    s.sending = true;
    sendBtn.disabled = true;
    sendBtn.innerHTML = '<div class="spinner"></div>';
    document.activeElement?.blur?.();

    // Let any files still uploading finish first.
    await Promise.all(s.attachments.map((a) => a.done).filter(Boolean));
    const failed = s.attachments.find((a) => a.status !== 'done');
    if (failed) {
      s.sending = false;
      sendBtn.innerHTML = icon('send').s;
      update();
      shake(attsEl);
      return toast(`"${failed.filename}" didn't upload. Tap it to retry, or remove it.`, { error: true });
    }

    const body = {
      clientId: s.clientId,
      localPart: s.localPart,
      fromName: s.fromName.trim(),
      to: s.to,
      cc: s.cc,
      bcc: s.bcc,
      subject: s.subject.trim(),
      text: s.text.replace(/\s+$/, ''),
      replyToId: s.replyToId,
      attachments: s.attachments.map((a) => a.fileId),
    };

    try {
      const { message } = await api('/api/send', { method: 'POST', body });
      store.remove(DRAFT_KEY);
      sendBtn.innerHTML = icon('send').s;
      sendBtn.classList.add('launch');
      haptic('success');
      s.attachments.forEach((a) => a.thumb && URL.revokeObjectURL(a.thumb));
      sheet.close();
      toast(`Sent from ${s.localPart}@${domain}`);
      ctx.onSent?.(message, { to: s.to, cc: s.cc, bcc: s.bcc });
    } catch (err) {
      s.sending = false;
      sendBtn.innerHTML = icon('send').s;
      update();
      if (err.status === 401) {
        saveDraftNow();
        sheet.close();
        return ctx.onAuthLost?.();
      }
      if (err.offline) {
        saveDraftNow();
        return toast("You're offline. Your message is saved as a draft.", { error: true });
      }
      // The server answered, so nothing went out: a fresh id is safe to retry with.
      s.clientId = crypto.randomUUID();
      if (err.data?.code === 'bad_recipient') {
        $$('.chip', view).forEach((c) => {
          if (c.title === err.data.address) c.classList.add('invalid');
        });
      }
      shake(sendBtn);
      toast(err.message, { error: true, duration: 4200 });
    }
  }

  sendBtn.addEventListener('click', () => {
    haptic();
    send();
  });
  q('[data-act="cancel"]').addEventListener('click', () => sheet.requestClose());
  q('[data-act="toggle-cc"]').addEventListener('click', () => {
    showCcFields();
    fields.cc.input.focus();
  });

  const sheet = openSheet({
    content: view,
    label: 'New message',
    onRequestClose: async () => {
      if (s.sending) return false;
      document.activeElement?.blur?.();
      if (!isDirty()) return true;
      const choice = await actionSheet({
        actions: [
          { label: 'Delete Draft', value: 'delete', style: 'destructive' },
          { label: 'Save Draft', value: 'save' },
        ],
      });
      if (choice === 'delete') {
        s.attachments.forEach(discard);
        store.remove(DRAFT_KEY);
        return true;
      }
      if (choice === 'save') {
        saveDraftNow();
        toast('Draft saved');
        ctx.onDraftChange?.();
        return true;
      }
      return false;
    },
    onClosed: () => ctx.onDraftChange?.(),
  });

  // Focus right away (inside the tap) so the phone keyboard opens.
  const focusTarget = init.focus === 'body' ? bodyInput : s.to.length || s.cc.length ? bodyInput : fields.to.input;
  focusTarget.focus({ preventScroll: true });
  if (focusTarget === bodyInput) bodyInput.setSelectionRange(0, 0);
  requestAnimationFrame(grow);
  renderAtts();
  (async () => {
    for (const f of init.files || []) await addFile(f.blob, f.filename);
  })();
  update();
  return sheet;
}

// Build the text for replies and forwards.
export function quoteFor(message, { forward = false, signature = '' } = {}) {
  const sig = signature.trim() ? `\n\n${signature.trim()}` : '';
  const who = message.from.name ? `${message.from.name} <${message.from.address}>` : message.from.address;
  const body = (message.text || '').replace(/\s+$/, '');
  if (forward) {
    const to = (message.to || []).map((p) => p.address).join(', ');
    return `${sig}\n\nBegin forwarded message:\n\n> From: ${who}\n> Date: ${fullTime(message.date)}\n> Subject: ${message.subject || ''}\n> To: ${to}\n>\n${body
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n')}`;
  }
  return `${sig}\n\nOn ${fullTime(message.date)}, ${who} wrote:\n\n${body
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')}`;
}
