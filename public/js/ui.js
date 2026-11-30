// UI building blocks: safe HTML templating, icons, sheets, action sheets,
// toasts, haptics and formatting helpers.

// ---------- Templating (auto-escapes everything unless wrapped in raw()) ----------

class Raw {
  constructor(s) {
    this.s = s;
  }
}
export const raw = (s) => new Raw(String(s));

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function render(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += render(values[i]);
  });
  return new Raw(out);
}

export function el(tpl) {
  const t = document.createElement('template');
  t.innerHTML = tpl.s.trim();
  return t.content.firstElementChild;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- Icons (24px, stroke) ----------

const ICONS = {
  compose:
    '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  send: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  xCircle: '<circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" opacity=".35"/><path d="m15 9-6 6m0-6 6 6" stroke="var(--bg,#fff)"/>',
  clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  reply: '<path d="M9 17 4 12l5-5"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  forward: '<path d="m15 17 5-5-5-5"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
  again: '<path d="M3 12a9 9 0 0 1 15.3-6.4L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.3 6.4L3 16"/><path d="M3 21v-5h5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/>',
  inbox:
    '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z"/>',
  plane: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  unread: '<circle cx="12" cy="12" r="4" fill="currentColor"/>',
  markRead: '<circle cx="12" cy="12" r="4"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  wifiOff:
    '<path d="m2 2 20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><path d="M12 20h.01"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  share: '<path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/>',
};

export function icon(name, cls = 'ico') {
  return raw(
    `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`,
  );
}

// ---------- Formatting ----------

const AVATAR_COLORS = [
  '#ff6b5c', '#ff9f0a', '#e0a800', '#34c759', '#20b2aa', '#0ea5e9',
  '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#64748b',
];

export function avatarColor(seed) {
  let h = 0;
  for (const c of String(seed || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initials(name, address) {
  const src = (name || '').trim() || (address || '').split('@')[0] || '?';
  const parts = src.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : src.slice(0, 2);
  return letters.toUpperCase();
}

export function avatar(person, cls = 'avatar') {
  const p = person || {};
  return html`<div class="${cls}" style="--av:${avatarColor(p.address)}">${initials(p.name, p.address)}</div>`;
}

export function displayName(person) {
  if (!person) return '';
  return person.name || person.address || '';
}

const dayMs = 86400000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export function listTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / dayMs);
  if (diffDays === 0) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: 'long' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / dayMs);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: 'long' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'long', day: 'numeric' });
  return d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
}

export function fullTime(ts) {
  return new Date(ts).toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function fileSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function fileExt(name) {
  const m = String(name || '').match(/\.([a-z0-9]{1,5})$/i);
  return m ? m[1] : 'file';
}

// Escape text and turn links into anchors; dim quoted reply lines.
export function richText(text) {
  return String(text || '')
    .split('\n')
    .map((line) => {
      const quoted = /^\s*>/.test(line);
      const body = esc(line).replace(
        /\b(https?:\/\/[^\s<]+[^\s<.,;:!?)'"\]])/g,
        (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`,
      );
      return quoted ? `<span class="quote">${body}</span>` : body;
    })
    .join('\n')
    .replace(/<\/span>\n<span class="quote">/g, '\n');
}

// ---------- Haptics ----------

let switchEl = null;
export function haptic(kind = 'light') {
  try {
    if (navigator.vibrate) {
      navigator.vibrate(kind === 'success' ? [10, 60, 14] : kind === 'error' ? [20, 40, 20] : 8);
      return;
    }
    // iOS 18+: toggling a native switch gives a light tap.
    if (!switchEl) {
      switchEl = document.createElement('label');
      switchEl.setAttribute('aria-hidden', 'true');
      switchEl.style.display = 'none';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('switch', '');
      switchEl.append(input);
      document.head.append(switchEl);
    }
    switchEl.click();
  } catch {
    /* no haptics available */
  }
}

// ---------- Toasts ----------

export function toast(message, { error = false, duration = 2400 } = {}) {
  const host = document.getElementById('toasts');
  const node = el(
    html`<div class="toast ${error ? 'error' : ''}" role="status">${icon(error ? 'alert' : 'check', 'ico-sm')}<span>${message}</span></div>`,
  );
  host.append(node);
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add('show')));
  setTimeout(() => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 450);
  }, duration);
}

// ---------- Keyboard-aware viewport ----------

export function trackViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  const update = () => {
    const height = vv ? vv.height : window.innerHeight;
    const top = vv ? vv.offsetTop : 0;
    root.style.setProperty('--vv-height', `${height}px`);
    root.style.setProperty('--vv-top', `${top}px`);
    const kb = window.innerHeight - height > 140;
    document.body.classList.toggle('kb-open', kb);
  };
  update();
  if (vv) {
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
  }
  window.addEventListener('resize', update);
}

// ---------- Sheets ----------

const sheetStack = [];

function syncSheetState() {
  document.body.classList.toggle('sheet-open', sheetStack.length > 0);
  sheetStack.forEach((s, i) => s.panel.classList.toggle('behind', i < sheetStack.length - 1));
}

/**
 * Slide-up card, like a native modal. Drag the top bar down to dismiss.
 * onRequestClose may return false (or a promise of false) to keep it open.
 */
export function openSheet({ content, className = '', onRequestClose, onClosed, label = 'Dialog' }) {
  const layer = el(html`<div class="sheet-layer">
      <div class="sheet-backdrop"></div>
      <section class="sheet ${className}" role="dialog" aria-modal="true" aria-label="${label}">
        <div class="sheet-grabber"></div>
      </section>
    </div>`);
  const panel = layer.querySelector('.sheet');
  panel.append(content);
  document.body.append(layer);

  const api = { layer, panel, closed: false };
  sheetStack.push(api);
  syncSheetState();
  requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('open')));

  api.close = () =>
    new Promise((resolve) => {
      if (api.closed) return resolve();
      api.closed = true;
      layer.classList.remove('open');
      panel.style.transform = '';
      const i = sheetStack.indexOf(api);
      if (i >= 0) sheetStack.splice(i, 1);
      syncSheetState();
      document.removeEventListener('keydown', onKey);
      setTimeout(() => {
        layer.remove();
        onClosed?.();
        resolve();
      }, 480);
    });

  api.requestClose = async () => {
    if (api.closed) return;
    if (onRequestClose) {
      const ok = await onRequestClose();
      if (ok === false) {
        panel.style.transform = '';
        return;
      }
    }
    api.close();
  };

  layer.querySelector('.sheet-backdrop').addEventListener('click', api.requestClose);
  const onKey = (e) => {
    if (e.key === 'Escape' && sheetStack[sheetStack.length - 1] === api) api.requestClose();
  };
  document.addEventListener('keydown', onKey);

  // Drag to dismiss from the grabber / top bar.
  let startY = 0;
  let lastY = 0;
  let lastT = 0;
  let velocity = 0;
  let dragging = false;
  panel.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.sheet-bar, .sheet-grabber');
    if (!handle || e.target.closest('button, input, a')) return;
    dragging = true;
    startY = lastY = e.clientY;
    lastT = performance.now();
    velocity = 0;
    panel.classList.add('dragging');
    panel.setPointerCapture(e.pointerId);
  });
  panel.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dy = Math.max(0, e.clientY - startY);
    const now = performance.now();
    velocity = (e.clientY - lastY) / Math.max(1, now - lastT);
    lastY = e.clientY;
    lastT = now;
    const isWide = window.matchMedia('(min-width: 700px)').matches;
    panel.style.transform = isWide ? `translate(-50%, ${dy}px)` : `translateY(${dy}px)`;
  });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove('dragging');
    const dy = e.clientY - startY;
    if (dy > 140 || (dy > 30 && velocity > 0.6)) {
      api.requestClose();
    } else {
      panel.style.transform = '';
    }
  };
  panel.addEventListener('pointerup', end);
  panel.addEventListener('pointercancel', end);

  return api;
}

// ---------- Action sheet ----------

export function actionSheet({ title, actions, cancelLabel = 'Cancel' }) {
  return new Promise((resolve) => {
    const layer = el(html`<div class="action-layer">
        <div class="sheet-backdrop"></div>
        <div class="action-stack" role="dialog" aria-modal="true">
          <div class="action-group">
            ${title ? html`<div class="action-title">${title}</div>` : ''}
            ${actions.map(
              (a, i) =>
                html`<button class="action-btn ${a.style === 'destructive' ? 'destructive' : ''}" data-i="${i}">${a.label}</button>`,
            )}
          </div>
          <div class="action-group cancel-group">
            <button class="action-btn cancel" data-i="-1">${cancelLabel}</button>
          </div>
        </div>
      </div>`);
    document.body.append(layer);
    requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('open')));
    const done = (value) => {
      layer.classList.remove('open');
      setTimeout(() => layer.remove(), 420);
      resolve(value);
    };
    layer.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-i]');
      if (btn) {
        haptic();
        const i = Number(btn.dataset.i);
        done(i >= 0 ? actions[i].value : null);
      } else if (e.target.classList.contains('sheet-backdrop')) {
        done(null);
      }
    });
  });
}

export function shake(node) {
  node.classList.remove('shake');
  void node.offsetWidth;
  node.classList.add('shake');
  haptic('error');
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
