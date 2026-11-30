// App shell: unlock screen, unified mailbox (All / Inbox / Sent), refresh.
import {
  html,
  el,
  $,
  $$,
  icon,
  avatar,
  toast,
  haptic,
  shake,
  listTime,
  dayLabel,
  displayName,
  trackViewport,
  debounce,
} from './ui.js';
import { api, store, getCode, setCode, clearCode } from './api.js';
import { openCompose, hasDraft, localOf } from './compose.js';
import { openMessage } from './message.js';
import { openSettings } from './settings.js';

const CACHE_KEY = 'mail.cache';
const app = document.getElementById('app');

const state = {
  boot: null,
  folder: 'all',
  q: '',
  items: [],
  next: null,
  loading: false,
  loadToken: 0,
  pages: {}, // folder -> items, for instant tab switching
};

const ctx = {
  get boot() {
    return state.boot;
  },
  contacts: [],
  onSent(message, { to, cc, bcc }) {
    for (const p of [...to, ...cc, ...bcc]) {
      if (!ctx.contacts.some((c) => c.address === p.address)) ctx.contacts.unshift(p);
    }
    const stats = state.boot.stats;
    stats.sent = (stats.sent || 0) + 1;
    stats.today = (stats.today || 0) + 1;
    stats.month = (stats.month || 0) + 1;
    if (!stats.mailboxes.includes(message.mailbox)) stats.mailboxes.unshift(message.mailbox);
    if (state.folder !== 'inbox' && !state.q) {
      state.items = [message, ...state.items.filter((m) => m.id !== message.id)];
      renderList({ fresh: new Set([message.id]) });
      $('.scroller')?.scrollTo({ top: 0, behavior: 'smooth' });
    }
    updateDraftHint();
  },
  onRead(id) {
    const item = state.items.find((m) => m.id === id);
    if (item && !item.read) {
      item.read = true;
      state.boot.stats.unread = Math.max(0, (state.boot.stats.unread || 0) - 1);
      renderList();
      updateBadges();
    }
  },
  onUnread(id) {
    const item = state.items.find((m) => m.id === id);
    if (item) {
      item.read = false;
      state.boot.stats.unread = (state.boot.stats.unread || 0) + 1;
      renderList();
      updateBadges();
    }
  },
  onDeleted(id) {
    const item = state.items.find((m) => m.id === id);
    state.items = state.items.filter((m) => m.id !== id);
    if (item && item.folder === 'inbox' && !item.read) {
      state.boot.stats.unread = Math.max(0, (state.boot.stats.unread || 0) - 1);
    }
    renderList();
    updateBadges();
  },
  onAuthLost() {
    clearCode();
    showLock('Enter your access code to continue.');
  },
  onParsed(id, count) {
    const item = state.items.find((m) => m.id === id);
    if (item && item.attachmentCount !== count) {
      item.attachmentCount = count;
      renderList();
    }
  },
  onDraftChange: () => updateDraftHint(),
  lock() {
    clearCode();
    store.remove(CACHE_KEY);
    store.remove('mail.draft');
    showLock();
  },
};

// ---------- Start ----------

trackViewport();
registerServiceWorker();
start();

async function start() {
  if (!getCode()) return showLock();
  const cached = store.get(CACHE_KEY);
  if (cached?.boot) {
    state.boot = cached.boot;
    state.items = cached.items || [];
    renderHome();
  }
  try {
    state.boot = await api('/api/bootstrap');
    if (!cached?.boot) renderHome();
    else updateHeader();
    await loadList({ reset: true });
    loadContacts();
    openFromShortcut();
  } catch (err) {
    if (err.status === 401 || err.status === 429) {
      clearCode();
      return showLock(err.message);
    }
    if (err.offline && cached?.boot) {
      updateHeader();
      return;
    }
    showLock(err.message);
  }
}

// Home-screen shortcut ("New Email") opens straight into compose.
function openFromShortcut() {
  const params = new URLSearchParams(location.search);
  if (!params.has('compose')) return;
  history.replaceState(null, '', '/');
  openCompose(ctx, { fromDraft: hasDraft() });
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

async function loadContacts() {
  try {
    const { contacts } = await api('/api/contacts');
    ctx.contacts = contacts;
  } catch {
    /* suggestions are optional */
  }
}

// ---------- Lock screen ----------

function showLock(message = '') {
  document.body.classList.remove('sheet-open');
  app.innerHTML = '';
  const view = el(html`<div class="lock">
      <img class="lock-logo" src="/icons/icon-192.png" alt="" width="88" height="88" />
      <h1>DeonMade Mail</h1>
      <p>Send from anything@deonmade.com. Enter your access code to get started.</p>
      <form autocomplete="on" novalidate>
        <input class="visually-hidden" type="text" name="username" value="DeonMade Mail" autocomplete="username"
          tabindex="-1" aria-hidden="true" readonly />
        <input class="input-lg" type="password" name="code" placeholder="Access code" autocomplete="current-password"
          enterkeyhint="go" required aria-label="Access code" />
        <button class="btn-primary" type="submit">Unlock</button>
        <div class="error" role="alert">${message}</div>
      </form>
    </div>`);
  app.append(view);
  const form = $('form', view);
  const input = $('input[name="code"]', view);
  const btn = $('button', form);
  const error = $('.error', view);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = input.value.trim();
    if (!code) return shake(input);
    btn.disabled = true;
    btn.innerHTML = '<div class="spinner"></div>';
    error.textContent = '';
    try {
      const boot = await api('/api/bootstrap', { code });
      setCode(code);
      state.boot = boot;
      state.items = [];
      haptic('success');
      input.blur();
      renderHome();
      await loadList({ reset: true });
      loadContacts();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'Unlock';
      error.textContent = err.message;
      shake(form);
      input.select();
    }
  });
}

// ---------- Home ----------

function renderHome() {
  app.innerHTML = '';
  const view = el(html`<main class="home">
      <header class="topbar">
        <span style="width:44px"></span>
        <div class="topbar-title">Mail</div>
        <button class="icon-btn end" data-act="settings" aria-label="Settings">${icon('settings')}</button>
      </header>
      <div class="ptr" aria-hidden="true"><div class="spinner"></div></div>
      <div class="scroller">
        <h1 class="large-title">Mail</h1>
        <div class="title-sub"><span class="status-dot"></span><span class="domain"></span></div>
        <div class="banners"></div>
        <label class="search">
          ${icon('search', 'ico-sm')}
          <input type="search" placeholder="Search" enterkeyhint="search" autocomplete="off" aria-label="Search mail" />
          <button type="button" class="clear" aria-label="Clear search">${icon('xCircle', 'ico-sm')}</button>
        </label>
        <div class="segmented" role="tablist">
          <div class="thumb"></div>
          <button role="tab" data-folder="all">All</button>
          <button role="tab" data-folder="inbox">Inbox <span class="badge" hidden></span></button>
          <button role="tab" data-folder="sent">Sent</button>
        </div>
        <div class="list animate" role="list"></div>
        <div class="list-end"></div>
      </div>
      <button class="fab" data-act="compose">${icon('compose')}<span class="fab-label">Compose</span></button>
    </main>`);
  app.append(view);

  const scroller = $('.scroller', view);
  const topbar = $('.topbar', view);
  scroller.addEventListener(
    'scroll',
    () => topbar.classList.toggle('scrolled', scroller.scrollTop > 36),
    { passive: true },
  );

  $('[data-act="settings"]', view).addEventListener('click', () => {
    haptic();
    openSettings(ctx);
  });
  $('[data-act="compose"]', view).addEventListener('click', () => {
    haptic();
    openCompose(ctx, { fromDraft: hasDraft() });
  });

  // Folder tabs
  const seg = $('.segmented', view);
  seg.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-folder]');
    if (!btn || btn.dataset.folder === state.folder) return;
    haptic();
    state.pages[state.folder] = state.items;
    state.folder = btn.dataset.folder;
    state.items = state.q ? [] : state.pages[state.folder] || [];
    moveThumb();
    renderList({ animate: true });
    loadList({ reset: true });
  });

  // Search
  const search = $('.search', view);
  const searchInput = $('input', search);
  const runSearch = debounce(() => loadList({ reset: true }), 250);
  searchInput.addEventListener('input', () => {
    state.q = searchInput.value.trim();
    search.classList.toggle('has-text', !!searchInput.value);
    runSearch();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') searchInput.blur();
  });
  $('.clear', search).addEventListener('click', (e) => {
    e.preventDefault();
    searchInput.value = '';
    state.q = '';
    search.classList.remove('has-text');
    loadList({ reset: true });
  });

  // Open a message
  $('.list', view).addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const item = state.items.find((m) => m.id === row.dataset.id);
    if (item) openMessage(ctx, item);
  });

  // Infinite scroll
  const end = $('.list-end', view);
  new IntersectionObserver(
    (entries) => {
      if (entries[0].isIntersecting && state.next && !state.loading) loadList({ more: true });
    },
    { root: scroller, rootMargin: '400px' },
  ).observe(end);

  setupPullToRefresh(scroller, $('.ptr', view));
  moveThumb();
  updateHeader();
  renderList({ animate: true });
}

function moveThumb() {
  const i = ['all', 'inbox', 'sent'].indexOf(state.folder);
  const thumb = $('.segmented .thumb');
  if (thumb) thumb.style.transform = `translateX(${i * 100}%)`;
  $$('.segmented [data-folder]').forEach((b) =>
    b.setAttribute('aria-selected', String(b.dataset.folder === state.folder)),
  );
}

function updateHeader() {
  const b = state.boot;
  if (!b || !$('.home')) return;
  $('.title-sub .domain').textContent = `@${b.domain}`;
  $('.status-dot').classList.toggle('off', !b.sending);
  const banners = [];
  if (!navigator.onLine) {
    banners.push(html`<div class="banner">${icon('wifiOff', 'ico-sm')}<span>You're offline. Showing saved mail.</span></div>`);
  }
  if (!b.sending) {
    banners.push(
      html`<div class="banner">${icon('alert', 'ico-sm')}<span>Sending isn't connected yet. Add your Resend API key in Cloudflare (see the setup guide).</span></div>`,
    );
  }
  $('.banners').innerHTML = banners.map((x) => x.s).join('');
  updateBadges();
  updateDraftHint();
}

function updateBadges() {
  const unread = state.boot?.stats?.unread || 0;
  const badge = $('.segmented .badge');
  if (badge) {
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? '99+' : String(unread);
  }
  try {
    if (unread && navigator.setAppBadge) navigator.setAppBadge(unread);
    else if (navigator.clearAppBadge) navigator.clearAppBadge();
  } catch {}
}

function updateDraftHint() {
  const label = $('.fab-label');
  if (label) label.textContent = hasDraft() ? 'Draft' : 'Compose';
}

// ---------- List ----------

async function loadList({ reset = false, more = false, silent = false } = {}) {
  if (!state.boot) return;
  const token = ++state.loadToken;
  if (reset && !silent && !state.items.length) {
    state.loading = true;
    renderList();
  }
  state.loading = true;
  const params = new URLSearchParams({ folder: state.folder, limit: '40' });
  if (state.q) params.set('q', state.q);
  if (more && state.next) {
    params.set('before', String(state.next.before));
    params.set('beforeId', state.next.beforeId);
  }
  try {
    const data = await api(`/api/messages?${params}`);
    if (token !== state.loadToken) return;
    const before = new Set(state.items.map((m) => m.id));
    if (more) {
      state.items = [...state.items, ...data.items.filter((m) => !before.has(m.id))];
    } else {
      state.items = data.items;
    }
    state.next = data.next;
    state.boot.stats = data.stats;
    state.loading = false;
    const fresh = silent ? new Set(data.items.filter((m) => !before.has(m.id)).map((m) => m.id)) : null;
    renderList({ fresh });
    updateBadges();
    if (state.folder === 'all' && !state.q && !more) {
      store.set(CACHE_KEY, { boot: state.boot, items: state.items.slice(0, 40) });
    }
  } catch (err) {
    if (token !== state.loadToken) return;
    state.loading = false;
    renderList();
    if (err.status === 401) return ctx.onAuthLost();
    if (!silent) toast(err.message, { error: true });
    updateHeader();
  }
}

function renderList({ fresh = null, animate = false } = {}) {
  const list = $('.list');
  if (!list) return;
  list.classList.toggle('animate', animate);
  const end = $('.list-end');

  if (!state.items.length) {
    end.textContent = '';
    if (state.loading) {
      list.innerHTML = Array.from({ length: 6 }, () => SKELETON).join('');
      return;
    }
    list.innerHTML = emptyState().s;
    return;
  }

  let out = '';
  let lastDay = '';
  for (const m of state.items) {
    const day = dayLabel(m.date);
    if (day !== lastDay) {
      out += html`<div class="section-head">${day}</div>`.s;
      lastDay = day;
    }
    out += row(m, fresh?.has(m.id));
  }
  list.innerHTML = out;
  end.textContent = state.next ? (state.loading ? 'Loading…' : '') : state.items.length > 8 ? 'You’re all caught up' : '';
  if (fresh?.size) haptic();
}

function row(m, isFresh) {
  const domain = state.boot.domain;
  const isSent = m.folder === 'sent';
  const people = isSent ? [...m.to, ...m.cc] : [m.from];
  const first = people[0] || { address: '' };
  const name = isSent
    ? `To: ${displayName(first) || 'yourself'}${people.length > 1 ? ` +${people.length - 1}` : ''}`
    : displayName(m.from);
  const mine = localOf(m.mailbox, domain);
  const badStatus = ['bounced', 'complained', 'failed'].includes(m.status);
  return html`<button class="row ${!isSent && !m.read ? 'unread' : ''} ${isFresh ? 'fresh' : ''}" data-id="${m.id}" role="listitem">
      ${avatar(first)}
      <div class="row-main">
        <div class="row-top"><span class="row-name">${name}</span><span class="row-time">${listTime(m.date)}</span></div>
        <div class="row-subject">${m.subject || 'No Subject'}</div>
        ${m.snippet ? html`<div class="row-snippet">${m.snippet}</div>` : ''}
        <div class="row-meta">
          ${isSent ? html`<span class="pill sent">${icon('plane', 'ico-xs')}Sent</span>` : ''}
          ${mine ? html`<span class="pill">${isSent ? 'from' : 'to'} ${mine}@</span>` : ''}
          ${badStatus ? html`<span class="pill bad">${m.status === 'complained' ? 'Spam report' : 'Bounced'}</span>` : ''}
          ${m.attachmentCount ? html`<span class="pill">${icon('clip', 'ico-xs')}${m.attachmentCount > 0 ? m.attachmentCount : ''}</span>` : ''}
        </div>
      </div>
    </button>`.s;
}

const SKELETON = `<div class="skeleton-row"><div class="sk" style="width:40px;height:40px;border-radius:50%"></div>
  <div style="flex:1"><div class="sk" style="width:45%;height:14px;margin:4px 0 8px"></div>
  <div class="sk" style="width:80%;height:12px;margin-bottom:6px"></div><div class="sk" style="width:65%;height:12px"></div></div></div>`;

function emptyState() {
  if (state.q) {
    return html`<div class="empty"><div class="empty-art">${icon('search')}</div>
      <h3>No results</h3><p>Nothing matches “${state.q}”.</p></div>`;
  }
  if (state.folder === 'inbox') {
    return html`<div class="empty"><div class="empty-art">${icon('inbox')}</div>
      <h3>No mail yet</h3>
      <p>Anything sent to any address @${state.boot?.domain || 'your domain'} lands here, attachments and all.</p></div>`;
  }
  return html`<div class="empty"><div class="empty-art">${icon('plane')}</div>
    <h3>Send your first email</h3>
    <p>Tap Compose and send from any address you like @${state.boot?.domain || 'your domain'}.</p></div>`;
}

// ---------- Pull to refresh & background refresh ----------

function setupPullToRefresh(scroller, ptr) {
  let startY = null;
  let dist = 0;
  let busy = false;
  scroller.addEventListener(
    'touchstart',
    (e) => {
      startY = scroller.scrollTop <= 0 && !busy ? e.touches[0].clientY : null;
      dist = 0;
    },
    { passive: true },
  );
  scroller.addEventListener(
    'touchmove',
    (e) => {
      if (startY == null) return;
      dist = e.touches[0].clientY - startY;
      if (dist <= 0 || scroller.scrollTop > 0) {
        ptr.style.opacity = '0';
        return;
      }
      ptr.style.opacity = String(Math.min(1, dist / 80));
      ptr.style.transform = `translateY(${Math.min(dist * 0.4, 48)}px) rotate(${dist * 3}deg)`;
    },
    { passive: true },
  );
  scroller.addEventListener('touchend', async () => {
    if (startY == null) return;
    startY = null;
    if (dist > 80 && !busy) {
      busy = true;
      haptic();
      ptr.classList.add('loading');
      ptr.style.transform = 'translateY(40px)';
      ptr.style.opacity = '1';
      await loadList({ reset: true, silent: true });
      busy = false;
      ptr.classList.remove('loading');
    }
    ptr.style.transition = 'opacity .25s, transform .25s';
    ptr.style.opacity = '0';
    ptr.style.transform = '';
    setTimeout(() => (ptr.style.transition = ''), 260);
  });
}

function backgroundRefresh() {
  if (document.visibilityState !== 'visible' || !state.boot || !$('.home')) return;
  if (document.body.classList.contains('sheet-open')) return;
  if ($('.scroller')?.scrollTop > 200) return;
  loadList({ reset: true, silent: true });
}

setInterval(backgroundRefresh, 30000);
document.addEventListener('visibilitychange', backgroundRefresh);
window.addEventListener('online', () => {
  updateHeader();
  backgroundRefresh();
});
window.addEventListener('offline', updateHeader);
