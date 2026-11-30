// Settings: default name/address, signature, usage, status, lock.
import { html, el, $, icon, openSheet, actionSheet, toast, debounce } from './ui.js';
import { api } from './api.js';
import { localOf } from './compose.js';

export function openSettings(ctx) {
  const { domain, settings, stats = {}, limits = {}, sending, receiving } = ctx.boot;
  const gb = (bytes) =>
    bytes >= 1024 ** 3
      ? `${+(bytes / 1024 ** 3).toFixed(2)} GB`
      : `${+(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  const pct = (n, of) => `${Math.min(100, Math.round(((n || 0) / (of || 1)) * 100))}%`;
  const num = (n) => Number(n || 0).toLocaleString();
  const addresses = [...new Set((stats.mailboxes || []).map((a) => localOf(a, domain)).filter(Boolean))];

  const view = el(html`<div class="sheet-inner">
      <header class="sheet-bar">
        <span></span>
        <div class="title">Settings</div>
        <button class="btn-text end strong" data-act="done">Done</button>
      </header>
      <div class="sheet-scroll">
        <div class="group-title">Sending as</div>
        <div class="group">
          <label class="cell"><span class="k">Name</span>
            <input name="fromName" value="${settings.fromName}" placeholder="Your name" autocomplete="name" /></label>
          <label class="cell"><span class="k">Address</span>
            <input name="localPart" value="${settings.localPart}" placeholder="hello" autocapitalize="none"
              autocorrect="off" spellcheck="false" /><span class="suffix">@${domain}</span></label>
        </div>
        <div class="group-foot">The default for new emails. You can change the address on any email before you send
          it: anything@${domain} works.</div>

        <div class="group-title">Signature</div>
        <div class="group">
          <div class="cell"><textarea name="signature" placeholder="Add a signature to new emails">${settings.signature}</textarea></div>
        </div>

        ${addresses.length
          ? html`<div class="group-title">Your addresses</div>
              <div class="group"><div class="addr-list">${addresses.map(
                (a) => html`<span class="pill">${icon('at', 'ico-xs')}${a}@${domain}</span>`,
              )}</div></div>
              <div class="group-foot">Everything you send and receive, from every address, stays together in this one app.</div>`
          : ''}

        <div class="group-title">Sending (free plan)</div>
        <div class="group">
          <div class="cell"><span class="k">Sent today</span><span class="v">${num(stats.today)} of ${num(limits.dailyFree)}</span></div>
          <div class="meter"><span style="width:${pct(stats.today, limits.dailyFree)}"></span></div>
          <div class="cell"><span class="k">This month</span><span class="v">${num(stats.month)} of ${num(limits.monthlyFree)}</span></div>
          <div class="meter"><span style="width:${pct(stats.month, limits.monthlyFree)}"></span></div>
        </div>
        <div class="group-foot">Receiving is unlimited. Sending allowance resets every day (UTC).</div>

        <div class="group-title">Storage (free)</div>
        <div class="group">
          <div class="cell"><span class="k">Emails</span><span class="v">${num((stats.inbox || 0) + (stats.sent || 0))}</span></div>
          <div class="cell"><span class="k">Attachments</span><span class="v">${gb(stats.fileBytes || 0)} of ${gb(limits.storageBytes || 5 * 1024 ** 3)}</span></div>
          <div class="meter"><span style="width:${pct(stats.fileBytes, limits.storageBytes)}"></span></div>
        </div>
        <div class="group-foot">Every email and attachment you send or receive is kept until you delete it.</div>

        <div class="group-title">Connection</div>
        <div class="group">
          <div class="cell"><span class="k">Domain</span><span class="v">${domain}</span></div>
          <div class="cell"><span class="k">Sending</span><span class="v">${sending ? 'On' : 'Not set up'}</span></div>
          <div class="cell"><span class="k">Receiving</span><span class="v">${receiving ? 'On' : 'Waiting for first email'}</span></div>
        </div>

        <div class="group-title">&nbsp;</div>
        <div class="group">
          <button class="cell btn danger" data-act="lock">Lock App on This Device</button>
        </div>
        <div class="about">DeonMade Mail · 1.0</div>
      </div>
    </div>`);

  const pending = {};
  const save = debounce(async () => {
    const body = { ...pending };
    for (const k of Object.keys(pending)) delete pending[k];
    if (!Object.keys(body).length) return;
    try {
      const res = await api('/api/settings', { method: 'PUT', body });
      Object.assign(ctx.boot.settings, res.settings);
    } catch (err) {
      toast(err.message, { error: true });
    }
  }, 500);

  view.addEventListener('input', (e) => {
    const input = e.target.closest('[name]');
    if (!input) return;
    if (input.name === 'localPart') {
      const cleaned = input.value.toLowerCase().replace(/[^a-z0-9._+-]/g, '');
      if (cleaned !== input.value) input.value = cleaned;
      if (!cleaned) return;
    }
    pending[input.name] = input.value;
    save();
  });

  $('[data-act="done"]', view).addEventListener('click', () => sheet.requestClose());
  $('[data-act="lock"]', view).addEventListener('click', async () => {
    const ok = await actionSheet({
      title: 'You will need your access code to open the app again on this device.',
      actions: [{ label: 'Lock App', value: true, style: 'destructive' }],
    });
    if (!ok) return;
    await sheet.close();
    ctx.lock();
  });

  const sheet = openSheet({
    content: view,
    className: 'grouped',
    label: 'Settings',
    onRequestClose: () => {
      document.activeElement?.blur?.();
      save();
      return true;
    },
  });
  return sheet;
}
