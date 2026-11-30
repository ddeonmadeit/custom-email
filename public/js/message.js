// Read a single email (sent or received), with reply / forward / delete.
// Received emails are kept exactly as they arrived; the app opens the original
// here on the phone, so every attachment and inline image is available.
import {
  html,
  el,
  $,
  icon,
  avatar,
  openSheet,
  actionSheet,
  toast,
  haptic,
  fullTime,
  fileSize,
  fileExt,
  richText,
  displayName,
} from './ui.js';
import { api, apiBytes } from './api.js';
import { openCompose, quoteFor, localOf } from './compose.js';
import { openViewer, guessType } from './viewer.js';

const STATUS = {
  sent: { label: 'Sent', cls: 'sent' },
  delivered: { label: 'Delivered', cls: 'good' },
  delayed: { label: 'Delayed', cls: '' },
  bounced: { label: 'Bounced', cls: 'bad' },
  complained: { label: 'Marked as spam', cls: 'bad' },
  failed: { label: 'Failed', cls: 'bad' },
};

const prefixed = (prefix, subject) =>
  new RegExp(`^${prefix}:`, 'i').test(subject || '') ? subject : `${prefix}: ${subject || ''}`.trim();

let PostalMime = null;
async function parseEmail(bytes) {
  PostalMime ||= (await import('/vendor/postal-mime.js')).default;
  return PostalMime.parse(bytes);
}

export function openMessage(ctx, summary) {
  const view = el(html`<div class="sheet-inner viewer">
      <header class="sheet-bar">
        <button class="btn-text strong" data-act="close">Done</button>
        <div class="title"></div>
        <span></span>
      </header>
      <div class="sheet-scroll"><div class="center-load"><div class="spinner"></div></div></div>
      <footer class="msg-toolbar"></footer>
    </div>`);

  const objectUrls = [];
  const sheet = openSheet({
    content: view,
    label: 'Email',
    onClosed: () => objectUrls.forEach((u) => URL.revokeObjectURL(u)),
  });
  $('[data-act="close"]', view).addEventListener('click', () => sheet.requestClose());

  let message = null;
  // For received mail: the parsed original (body + attachment bytes).
  let original = null;

  api(`/api/messages/${encodeURIComponent(summary.id)}`)
    .then((data) => {
      message = data.message;
      render();
      if (message.folder === 'inbox' && !summary.read) ctx.onRead?.(message.id);
      if (message.rawFileId) loadOriginal();
    })
    .catch((err) => {
      if (err.status === 401) {
        sheet.close();
        return ctx.onAuthLost?.();
      }
      $('.sheet-scroll', view).innerHTML = html`<div class="empty">
          <div class="empty-art">${icon('alert')}</div>
          <h3>Couldn't open this email</h3><p>${err.message}</p></div>`.s;
      if (err.status === 404) ctx.onDeleted?.(summary.id);
    });

  async function loadOriginal() {
    const atts = $('.msg-atts', view);
    try {
      const bytes = await apiBytes(`/api/files/${encodeURIComponent(message.rawFileId)}`);
      const parsed = await parseEmail(bytes);
      const files = parsed.attachments.map((a) => ({
        filename: a.filename || `attachment.${(a.mimeType || 'bin').split('/')[1] || 'bin'}`,
        type: guessType(a.filename, a.mimeType),
        size: a.content.byteLength,
        content: a.content,
        contentId: a.contentId ? a.contentId.replace(/^<|>$/g, '') : null,
        inline: a.disposition === 'inline' && !!a.contentId,
      }));
      original = { html: parsed.html || null, text: parsed.text || '', files };
      renderBody();
      renderAttachments();
      // Very large emails are listed before the server could read them fully;
      // fill in the details now so the list shows them next time.
      const listed = files.filter((f) => !f.inline);
      if (message.attachmentCount < 0 || (!message.snippet && original.text)) {
        api(`/api/messages/${encodeURIComponent(message.id)}`, {
          method: 'PATCH',
          body: {
            parsed: {
              text: original.text.slice(0, 100_000),
              attachments: listed.map((f) => ({ filename: f.filename, size: f.size, type: f.type })),
            },
          },
        })
          .then(() => ctx.onParsed?.(message.id, listed.length))
          .catch(() => {});
      }
    } catch (err) {
      if (atts) atts.innerHTML = html`<p class="muted">${err.message || "Couldn't load attachments."}</p>`.s;
    }
  }

  function render() {
    const m = message;
    const isSent = m.folder === 'sent';
    const other = isSent ? m.to[0] || m.cc[0] || m.bcc[0] || { address: '' } : m.from;
    const list = (people) => people.map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(', ');
    const status = isSent ? STATUS[m.status] || STATUS.sent : null;

    $('.title', view).textContent = isSent ? 'Sent' : 'Inbox';

    const body = el(html`<div class="msg selectable">
        <h2 class="msg-subject">${m.subject || 'No Subject'}</h2>
        <div class="msg-head">
          ${avatar(other, 'avatar lg')}
          <div class="msg-who">
            ${isSent
              ? html`<div class="msg-from">${displayName(other) || 'No recipient'}</div>
                  <div class="msg-line">From <b>${m.from.name ? `${m.from.name} · ` : ''}${m.from.address}</b></div>
                  <div class="msg-line">To ${list(m.to) || '—'}</div>
                  ${m.cc.length ? html`<div class="msg-line">Cc ${list(m.cc)}</div>` : ''}
                  ${m.bcc.length ? html`<div class="msg-line">Bcc ${list(m.bcc)}</div>` : ''}`
              : html`<div class="msg-from">${displayName(m.from)}</div>
                  ${m.from.name ? html`<div class="msg-line">${m.from.address}</div>` : ''}
                  <div class="msg-line">To <b>${m.mailbox || list(m.to)}</b></div>
                  ${m.cc.length ? html`<div class="msg-line">Cc ${list(m.cc)}</div>` : ''}`}
            <div class="msg-pills">
              ${status ? html`<span class="pill ${status.cls}">${status.label}</span>` : ''}
              <span class="pill">${fullTime(m.date)}</span>
            </div>
          </div>
        </div>
        <div class="msg-content"></div>
        <div class="msg-atts"></div>
      </div>`);

    const scroll = $('.sheet-scroll', view);
    scroll.innerHTML = '';
    scroll.append(body);
    renderBody();
    renderAttachments();
    renderToolbar();
  }

  function renderBody() {
    const content = $('.msg-content', view);
    if (!content) return;
    content.innerHTML = '';
    if (original?.html) {
      // Show inline images (cid:) from the email's own attachments.
      let source = original.html;
      for (const f of original.files) {
        if (!f.contentId || !/^image\//.test(f.type)) continue;
        const url = URL.createObjectURL(new Blob([f.content], { type: f.type }));
        objectUrls.push(url);
        source = source.split(`cid:${f.contentId}`).join(url);
      }
      content.append(emailFrame(source));
    } else {
      const text = original ? original.text : message.text;
      content.innerHTML = `<div class="msg-text">${richText(text) || (original || message.folder === 'sent' ? '<span class="muted">No message text.</span>' : '')}</div>`;
    }
  }

  function renderAttachments() {
    const box = $('.msg-atts', view);
    if (!box) return;
    const m = message;
    let files;
    if (m.folder === 'sent') files = m.attachments;
    else if (original) files = original.files.filter((f) => !f.inline);
    else {
      box.innerHTML =
        m.attachmentCount !== 0
          ? html`<div class="att loading"><div class="att-thumb"><div class="spinner"></div></div>
              <div class="att-info"><div class="att-name">Loading attachments…</div></div></div>`.s
          : '';
      return;
    }
    box.innerHTML = files
      .map(
        (a, i) => html`<button type="button" class="att" data-i="${i}">
          <div class="att-thumb">${fileExt(a.filename)}</div>
          <div class="att-info"><div class="att-name">${a.filename}</div>
            <div class="att-size">${fileSize(a.size)}</div></div>
          <span class="att-x">${icon('chevron', 'ico-sm')}</span>
        </button>`.s,
      )
      .join('');
    // Photos get a real thumbnail.
    files.forEach((a, i) => {
      if (!/^image\/(png|jpe?g|gif|webp|heic|heif|avif)$/i.test(guessType(a.filename, a.type))) return;
      const thumb = box.querySelector(`[data-i="${i}"] .att-thumb`);
      const show = (data) => {
        const url = URL.createObjectURL(new Blob([data], { type: guessType(a.filename, a.type) }));
        objectUrls.push(url);
        thumb.textContent = '';
        thumb.style.backgroundImage = `url('${url}')`;
      };
      if (a.content) show(a.content);
      else if (a.id && a.size < 4 * 1024 * 1024) apiBytes(`/api/files/${a.id}`).then(show).catch(() => {});
    });
    box.onclick = (e) => {
      const btn = e.target.closest('.att[data-i]');
      if (!btn) return;
      haptic();
      const a = files[Number(btn.dataset.i)];
      openViewer(a, () => (a.content ? a.content : apiBytes(`/api/files/${encodeURIComponent(a.id)}`)));
    };
  }

  function renderToolbar() {
    const m = message;
    const { domain } = ctx.boot;
    const isSent = m.folder === 'sent';
    const myLocal = localOf(isSent ? m.from.address : m.mailbox, domain);
    const tools = isSent
      ? [
          ['again', 'Send Again', 'again'],
          ['forward', 'Forward', 'forward'],
          ['delete', 'Delete', 'trash', 'danger'],
        ]
      : [
          ['reply', 'Reply', 'reply'],
          ['forward', 'Forward', 'forward'],
          ['unread', 'Unread', 'markRead'],
          ['delete', 'Delete', 'trash', 'danger'],
        ];
    const bar = $('.msg-toolbar', view);
    bar.innerHTML = tools
      .map(
        ([act, label, ico, cls]) =>
          html`<button class="tool ${cls || ''}" data-act="${act}">${icon(ico)}<span>${label}</span></button>`.s,
      )
      .join('');

    bar.onclick = async (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      haptic();
      const act = btn.dataset.act;
      const sig = ctx.boot.settings.signature || '';
      const msgForQuote = original ? { ...m, text: original.text || m.text } : m;

      if (act === 'reply') {
        const mine = (a) => a.endsWith(`@${domain}`);
        const others = [...m.to, ...m.cc].filter((p) => !mine(p.address) && p.address !== m.from.address);
        let all = false;
        if (others.length) {
          const choice = await actionSheet({
            actions: [
              { label: 'Reply', value: 'one' },
              { label: `Reply All (${others.length + 1})`, value: 'all' },
            ],
          });
          if (!choice) return;
          all = choice === 'all';
        }
        const primary = m.replyTo ? { address: m.replyTo, name: null } : m.from;
        openCompose(ctx, {
          to: [primary],
          cc: all ? others : [],
          subject: prefixed('Re', m.subject),
          text: quoteFor(msgForQuote, { signature: sig }),
          localPart: myLocal || undefined,
          replyToId: m.id,
          title: 'Reply',
          focus: 'body',
        });
      } else if (act === 'forward') {
        const forwardFiles = isSent
          ? { attachments: m.attachments }
          : {
              files: (original?.files || [])
                .filter((f) => !f.inline)
                .map((f) => ({ blob: new Blob([f.content], { type: f.type }), filename: f.filename })),
            };
        if (!isSent && !original && m.attachmentCount !== 0) {
          toast('Still loading the attachments. Try again in a moment.');
          return;
        }
        openCompose(ctx, {
          subject: prefixed('Fwd', m.subject),
          text: quoteFor(msgForQuote, { forward: true, signature: sig }),
          localPart: myLocal || undefined,
          title: 'Forward',
          ...forwardFiles,
        });
      } else if (act === 'again') {
        openCompose(ctx, {
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          subject: m.subject,
          text: m.text,
          localPart: myLocal || undefined,
          fromName: m.from.name || '',
          attachments: m.attachments,
          title: 'Send Again',
          focus: 'body',
        });
      } else if (act === 'unread') {
        try {
          await api(`/api/messages/${encodeURIComponent(m.id)}`, { method: 'PATCH', body: { read: false } });
          ctx.onUnread?.(m.id);
          sheet.close();
        } catch (err) {
          toast(err.message, { error: true });
        }
      } else if (act === 'delete') {
        const ok = await actionSheet({
          title: 'This email and its attachments will be deleted for good.',
          actions: [{ label: 'Delete Email', value: true, style: 'destructive' }],
        });
        if (!ok) return;
        try {
          await api(`/api/messages/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
          ctx.onDeleted?.(m.id);
          sheet.close();
          toast('Deleted');
        } catch (err) {
          toast(err.message, { error: true });
        }
      }
    };
  }

  return sheet;
}

// Show received HTML safely: sandboxed (no scripts), links open outside,
// scaled down to fit the phone if the email is wider than the screen.
function emailFrame(source) {
  const wrap = document.createElement('div');
  wrap.className = 'msg-frame-wrap';
  const frame = document.createElement('iframe');
  frame.className = 'msg-frame';
  frame.title = 'Email content';
  frame.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  const cleaned = String(source)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<meta[^>]+http-equiv[^>]*>/gi, '')
    .replace(/<base[^>]*>/gi, '');
  const csp =
    "default-src 'none'; img-src https: data: blob:; style-src 'unsafe-inline' https:; font-src https: data:; media-src https: data: blob:";
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>html,body{margin:0;background:#fff;color:#111;font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;overflow-wrap:break-word}html{overflow:hidden}body{padding:14px}img{max-width:100%;height:auto}pre{white-space:pre-wrap}a{color:#0b5cff}</style></head><body>${cleaned}</body></html>`;

  let lastHeight = 0;
  const fit = () => {
    const doc = frame.contentDocument;
    const body = doc?.body;
    if (!body) return;
    body.style.transform = '';
    body.style.width = '';
    const avail = frame.clientWidth;
    const contentWidth = Math.max(body.scrollWidth, doc.documentElement.scrollWidth);
    if (contentWidth > avail + 1) {
      const scale = avail / contentWidth;
      body.style.transformOrigin = '0 0';
      body.style.width = `${contentWidth}px`;
      body.style.transform = `scale(${scale})`;
    }
    const height = Math.ceil(body.getBoundingClientRect().bottom) + 2;
    if (Math.abs(height - lastHeight) > 1) {
      lastHeight = height;
      frame.style.height = `${height}px`;
    }
  };
  frame.addEventListener('load', () => {
    fit();
    const doc = frame.contentDocument;
    if (!doc) return;
    doc.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit, { once: true }));
    if ('ResizeObserver' in window) new ResizeObserver(() => requestAnimationFrame(fit)).observe(doc.body);
    setTimeout(fit, 400);
  });
  window.addEventListener('resize', fit);
  wrap.append(frame);
  return wrap;
}
