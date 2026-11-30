// Read a single email (sent or received), with reply / forward / delete.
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
import { api } from './api.js';
import { openCompose, quoteFor, localOf } from './compose.js';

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

  const sheet = openSheet({ content: view, label: 'Email' });
  $('[data-act="close"]', view).addEventListener('click', () => sheet.requestClose());

  let message = null;

  api(`/api/messages/${encodeURIComponent(summary.id)}`)
    .then((data) => {
      message = data.message;
      render();
      if (message.folder === 'inbox' && !summary.read) ctx.onRead?.(message.id);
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

  function render() {
    const m = message;
    const { domain } = ctx.boot;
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
        ${m.attachments.length
          ? html`<div class="msg-atts">${m.attachments.map(
              (a, i) => html`<button type="button" class="att" data-i="${i}">
                <div class="att-thumb">${fileExt(a.filename)}</div>
                <div class="att-info"><div class="att-name">${a.filename}</div>
                  <div class="att-size">${fileSize(a.size)}${isSent ? '' : ' · Tap to open'}</div></div>
                ${isSent ? '' : html`<span class="att-x">${icon('download', 'ico-sm')}</span>`}
              </button>`,
            )}</div>`
          : ''}
      </div>`);

    const content = $('.msg-content', body);
    if (m.html) {
      content.append(emailFrame(m.html));
    } else {
      content.innerHTML = `<div class="msg-text">${richText(m.text) || '<span style="color:var(--text-2)">No message text.</span>'}</div>`;
    }

    const scroll = $('.sheet-scroll', view);
    scroll.innerHTML = '';
    scroll.append(body);

    body.querySelector('.msg-atts')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('.att');
      if (!btn) return;
      const att = m.attachments[Number(btn.dataset.i)];
      if (isSent) return toast('Sent files stay on your device; only their names are kept here.');
      // Open the window inside the tap so it isn't blocked, then point it at the file.
      const win = window.open('', '_blank');
      try {
        const { url } = await api(
          `/api/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(att.id)}`,
        );
        if (win) win.location.href = url;
        else window.location.href = url;
      } catch (err) {
        win?.close();
        toast(err.message, { error: true, duration: 4200 });
      }
    });

    // Toolbar actions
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
          text: quoteFor(m, { signature: sig }),
          localPart: myLocal || undefined,
          replyToId: m.id,
          title: 'Reply',
          focus: 'body',
        });
      } else if (act === 'forward') {
        openCompose(ctx, {
          subject: prefixed('Fwd', m.subject),
          text: quoteFor(m, { forward: true, signature: sig }),
          localPart: myLocal || undefined,
          title: 'Forward',
        });
        if (m.attachments.length && !isSent) {
          toast('Attachments aren’t included in forwards. Open and re-attach them if needed.', { duration: 4200 });
        }
      } else if (act === 'again') {
        openCompose(ctx, {
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          subject: m.subject,
          text: m.text,
          localPart: myLocal || undefined,
          fromName: m.from.name || '',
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
          title: 'This email will be deleted from your mail app for good.',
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
    "default-src 'none'; img-src https: data: cid:; style-src 'unsafe-inline' https:; font-src https: data:; media-src https: data:";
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
