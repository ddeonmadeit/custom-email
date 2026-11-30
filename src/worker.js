// Cloudflare Worker: serves the app (from /public) and its small JSON API.
//
//   GET    /api/bootstrap                         settings, counts, setup status
//   PUT    /api/settings                          save default name/address/signature
//   GET    /api/messages?folder=&q=&before=       list (all | inbox | sent)
//   GET    /api/messages/:id                      full message
//   PATCH  /api/messages/:id                      { read }
//   DELETE /api/messages/:id
//   GET    /api/messages/:id/attachments/:attId   download link for a received file
//   POST   /api/send                              send from anything@yourdomain
//   GET    /api/contacts                          people you've emailed or heard from
//   POST   /api/webhooks/resend                   incoming mail + delivery updates
import {
  ensureSchema,
  listMessages,
  getMessage,
  getByProviderId,
  insertMessage,
  setRead,
  setStatusByProviderId,
  deleteMessage,
  stats,
  touchContacts,
  listContacts,
  getSettings,
  saveSettings,
  tooManyFailures,
  recordFailure,
  toSummary,
  toMessage,
} from './db.js';
import { sendEmail, getReceivedEmail, getReceivedAttachment, verifyWebhook } from './resend.js';
import {
  HttpError,
  json,
  isEmail,
  normalizeLocalPart,
  cleanDisplayName,
  formatAddress,
  parseAddress,
  textToHtml,
  htmlToText,
  snippetFrom,
  safeEqual,
  base64Size,
} from './util.js';

const MAX_RECIPIENTS = 50;
const MAX_ATTACHMENTS = 10;

const mailDomain = (env) => String(env.MAIL_DOMAIN || 'deonmade.com').trim().toLowerCase();
const maxAttachmentBytes = (env) => Math.round(Number(env.MAX_ATTACHMENT_MB || 8) * 1024 * 1024);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    try {
      if (!env.DB) {
        throw new HttpError(503, 'The database is not connected. Check the DB binding in wrangler.jsonc.', {
          code: 'setup',
        });
      }
      await ensureSchema(env.DB);

      if (url.pathname === '/api/webhooks/resend' && request.method === 'POST') {
        return await handleWebhook(request, env);
      }

      const route = matchRoute(request.method, url.pathname);
      if (!route) throw new HttpError(404, 'Not found.');
      await authorize(request, env);
      return await route.handler({ request, env, ctx, url, params: route.params });
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message, ...err.extra }, err.status);
      }
      console.error(err);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
};

const ROUTES = [
  ['GET', /^\/api\/bootstrap$/, handleBootstrap],
  ['PUT', /^\/api\/settings$/, handleSaveSettings],
  ['GET', /^\/api\/messages$/, handleList],
  ['GET', /^\/api\/messages\/([\w-]{1,64})$/, handleGet],
  ['PATCH', /^\/api\/messages\/([\w-]{1,64})$/, handlePatch],
  ['DELETE', /^\/api\/messages\/([\w-]{1,64})$/, handleDelete],
  ['GET', /^\/api\/messages\/([\w-]{1,64})\/attachments\/([\w.-]{1,128})$/, handleAttachment],
  ['POST', /^\/api\/send$/, handleSend],
  ['GET', /^\/api\/contacts$/, handleContacts],
];

function matchRoute(method, path) {
  for (const [m, re, handler] of ROUTES) {
    if (m !== method) continue;
    const match = path.match(re);
    if (match) return { handler, params: match.slice(1) };
  }
  return null;
}

async function authorize(request, env) {
  if (!env.APP_PASSCODE) {
    throw new HttpError(503, 'Almost there: set the APP_PASSCODE secret to finish setup.', { code: 'setup' });
  }
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  if (await tooManyFailures(env.DB, ip)) {
    throw new HttpError(429, 'Too many wrong codes. Try again in 15 minutes.', { code: 'locked' });
  }
  const header = request.headers.get('authorization') || '';
  let code = '';
  try {
    code = header.startsWith('Bearer ') ? decodeURIComponent(header.slice(7)) : '';
  } catch {
    code = '';
  }
  if (!code || !(await safeEqual(code, env.APP_PASSCODE))) {
    await recordFailure(env.DB, ip);
    throw new HttpError(401, 'That access code is not right.', { code: 'auth' });
  }
}

async function readJson(request, maxBytes) {
  const length = Number(request.headers.get('content-length') || 0);
  if (length > maxBytes) throw new HttpError(413, 'That is too large to send.');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'That is too large to send.');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
}

function defaults(env, prefs) {
  return {
    fromName: prefs.fromName ?? env.DEFAULT_FROM_NAME ?? '',
    localPart: prefs.localPart ?? env.DEFAULT_LOCAL_PART ?? 'hello',
    signature: prefs.signature ?? '',
  };
}

async function handleBootstrap({ env }) {
  const [prefs, counts] = await Promise.all([getSettings(env.DB), stats(env.DB)]);
  return json({
    domain: mailDomain(env),
    settings: defaults(env, prefs),
    stats: counts,
    sending: !!env.RESEND_API_KEY,
    receiving: !!env.RESEND_WEBHOOK_SECRET,
    limits: {
      maxAttachmentBytes: maxAttachmentBytes(env),
      maxRecipients: MAX_RECIPIENTS,
      dailyFree: Number(env.DAILY_LIMIT || 100),
      monthlyFree: Number(env.MONTHLY_LIMIT || 3000),
    },
  });
}

async function handleSaveSettings({ request, env }) {
  const body = await readJson(request, 64 * 1024);
  const current = await getSettings(env.DB);
  const next = { ...current };
  if ('fromName' in body) next.fromName = cleanDisplayName(body.fromName);
  if ('localPart' in body) {
    const local = normalizeLocalPart(body.localPart);
    if (!local) throw new HttpError(400, 'Use letters, numbers, dots or dashes for the address.');
    next.localPart = local;
  }
  if ('signature' in body) next.signature = String(body.signature ?? '').slice(0, 2000);
  await saveSettings(env.DB, next);
  return json({ settings: defaults(env, next) });
}

async function handleList({ env, url }) {
  const folder = url.searchParams.get('folder') || 'all';
  const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
  const before = Number(url.searchParams.get('before')) || null;
  const beforeId = url.searchParams.get('beforeId') || null;
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 40, 1), 100);
  const [page, counts] = await Promise.all([
    listMessages(env.DB, { folder, q, before, beforeId, limit }),
    stats(env.DB),
  ]);
  return json({ ...page, stats: counts });
}

async function handleGet({ env, params }) {
  const row = await getMessage(env.DB, params[0]);
  if (!row) throw new HttpError(404, 'That email no longer exists.');
  if (row.folder === 'inbox' && !row.is_read) {
    await setRead(env.DB, row.id, true);
    row.is_read = 1;
  }
  return json({ message: toMessage(row) });
}

async function handlePatch({ request, env, params }) {
  const body = await readJson(request, 4096);
  const row = await getMessage(env.DB, params[0]);
  if (!row) throw new HttpError(404, 'That email no longer exists.');
  if ('read' in body) await setRead(env.DB, row.id, !!body.read);
  return json({ ok: true });
}

async function handleDelete({ env, params }) {
  const removed = await deleteMessage(env.DB, params[0]);
  if (!removed) throw new HttpError(404, 'That email no longer exists.');
  return json({ ok: true });
}

async function handleAttachment({ env, params }) {
  const row = await getMessage(env.DB, params[0]);
  if (!row) throw new HttpError(404, 'That email no longer exists.');
  if (row.folder !== 'inbox' || !row.provider_id) {
    throw new HttpError(404, 'Files you send are not kept on the server. The original is still on your device.');
  }
  try {
    const att = await getReceivedAttachment(env, row.provider_id, params[1]);
    return json({ url: att.download_url, filename: att.filename, expiresAt: att.expires_at || null });
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) {
      throw new HttpError(404, 'This file has expired on the free plan (received files are kept for 30 days).');
    }
    throw err;
  }
}

async function handleContacts({ env }) {
  return json({ contacts: await listContacts(env.DB) });
}

function cleanRecipients(list, label) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new HttpError(400, `Invalid ${label} list.`);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const parsed =
      typeof item === 'string' ? parseAddress(item) : { address: String(item?.address ?? '').trim().toLowerCase(), name: item?.name };
    if (!isEmail(parsed.address)) {
      throw new HttpError(400, `"${String(parsed.address).slice(0, 80)}" is not a valid email address.`, {
        code: 'bad_recipient',
        address: parsed.address,
      });
    }
    if (seen.has(parsed.address)) continue;
    seen.add(parsed.address);
    out.push({ address: parsed.address, name: cleanDisplayName(parsed.name) || null });
  }
  return out;
}

// The app posts multipart form data: a small "meta" JSON part plus each
// attachment as its own base64 text part. Parsing it this way (instead of one
// huge JSON body) keeps CPU time low enough for Cloudflare's free plan.
async function readSendBody(request, env) {
  const maxBytes = Math.ceil(maxAttachmentBytes(env) * 1.4) + 1024 * 1024;
  const type = request.headers.get('content-type') || '';
  if (!type.startsWith('multipart/form-data')) return readJson(request, maxBytes);

  const length = Number(request.headers.get('content-length') || 0);
  if (length > maxBytes) throw new HttpError(413, 'That is too large to send.');
  let form;
  try {
    form = await request.formData();
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
  let meta;
  try {
    meta = JSON.parse(String(form.get('meta') || ''));
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
  if (Array.isArray(meta.attachments)) {
    meta.attachments = meta.attachments.map((a) => {
      const part = form.get(String(a?.part ?? ''));
      return { ...a, content: typeof part === 'string' ? part : '' };
    });
  }
  return meta;
}

function cleanAttachments(list, env) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new HttpError(400, 'Invalid attachments.');
  if (list.length > MAX_ATTACHMENTS) throw new HttpError(400, `You can attach up to ${MAX_ATTACHMENTS} files.`);
  let total = 0;
  const out = list.map((a) => {
    const content = String(a?.content ?? '');
    const filename = cleanDisplayName(a?.filename, 180).replace(/[/\\]/g, '_') || 'attachment';
    if (!content) throw new HttpError(400, `"${filename}" is empty.`);
    // Base64 never contains quotes or backslashes; this cheap check lets us
    // splice the content into the outgoing JSON without re-encoding it.
    if (content.includes('"') || content.includes('\\') || content.includes('\n')) {
      throw new HttpError(400, `"${filename}" could not be read. Try attaching it again.`);
    }
    const size = base64Size(content);
    total += size;
    return { filename, content, size, type: String(a?.type ?? '').slice(0, 120) || null };
  });
  const limit = maxAttachmentBytes(env);
  if (total > limit) {
    throw new HttpError(413, `Attachments are limited to ${Math.round(limit / 1024 / 1024)} MB per email.`);
  }
  return out;
}

async function handleSend({ request, env }) {
  const body = await readSendBody(request, env);
  const domain = mailDomain(env);

  const local = normalizeLocalPart(body.localPart);
  if (!local) {
    throw new HttpError(
      400,
      `Pick a from address: letters, numbers, dots or dashes before @${domain}.`,
      { code: 'bad_from' },
    );
  }
  const fromAddr = `${local}@${domain}`;
  const fromName = cleanDisplayName(body.fromName);

  const to = cleanRecipients(body.to, 'To');
  const cc = cleanRecipients(body.cc, 'Cc');
  const bcc = cleanRecipients(body.bcc, 'Bcc');
  if (!to.length && !cc.length && !bcc.length) throw new HttpError(400, 'Add at least one recipient.');
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) {
    throw new HttpError(400, `You can send to up to ${MAX_RECIPIENTS} people at once.`);
  }

  const subject = String(body.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 400);
  const text = String(body.text ?? '').replace(/\r\n?/g, '\n').slice(0, 200_000);
  const attachments = cleanAttachments(body.attachments, env);
  if (!subject && !text.trim() && !attachments.length) throw new HttpError(400, 'There is nothing to send.');

  // A client-made id doubles as an idempotency key: a retried send after a
  // dropped connection will not go out twice.
  const id = /^[\w-]{8,64}$/.test(body.clientId || '') ? body.clientId : crypto.randomUUID();
  const existing = await getMessage(env.DB, id);
  if (existing) return json({ message: toSummary(existing), duplicate: true });

  // Keep replies threaded in the other person's mail app.
  const headers = {};
  let inReplyTo = null;
  if (body.replyToId) {
    const original = await getMessage(env.DB, String(body.replyToId));
    if (original?.message_id) {
      inReplyTo = original.message_id;
      let refs = '';
      try {
        refs = JSON.parse(original.headers_json || '{}').references || '';
      } catch {}
      headers['In-Reply-To'] = inReplyTo;
      headers['References'] = `${refs} ${inReplyTo}`.trim().slice(-1900);
    }
  }

  const payload = {
    from: formatAddress(fromName, fromAddr),
    to: to.map((r) => formatAddress(r.name, r.address)),
    subject: subject || '(no subject)',
    text,
    html: textToHtml(text),
  };
  if (cc.length) payload.cc = cc.map((r) => formatAddress(r.name, r.address));
  if (bcc.length) payload.bcc = bcc.map((r) => formatAddress(r.name, r.address));
  if (Object.keys(headers).length) payload.headers = headers;
  if (!payload.to.length) {
    // Resend needs a "to"; a Bcc-only send goes "to" yourself, like most mail apps.
    payload.to = [fromAddr];
  }

  let requestBody = JSON.stringify(payload);
  if (attachments.length) {
    // Splice attachments in as-is (already validated base64) to avoid the CPU
    // cost of JSON-encoding megabytes of text.
    const parts = attachments.map((a) => `{"filename":${JSON.stringify(a.filename)},"content":"${a.content}"}`);
    requestBody = `${requestBody.slice(0, -1)},"attachments":[${parts.join(',')}]}`;
  }

  const result = await sendEmail(env, requestBody, id);
  const now = Date.now();
  const record = {
    id,
    folder: 'sent',
    providerId: result?.id ?? null,
    inReplyTo,
    mailbox: fromAddr,
    fromAddr,
    fromName: fromName || null,
    to,
    cc,
    bcc,
    subject,
    text,
    snippet: snippetFrom(text),
    attachments: attachments.map((a) => ({ filename: a.filename, size: a.size, type: a.type })),
    status: 'sent',
    read: true,
    createdAt: now,
  };
  await insertMessage(env.DB, record);
  await touchContacts(env.DB, [...to, ...cc, ...bcc]);

  return json({
    message: toSummary({
      id,
      folder: 'sent',
      mailbox: fromAddr,
      from_addr: fromAddr,
      from_name: record.fromName,
      to_json: JSON.stringify(to),
      cc_json: JSON.stringify(cc),
      subject,
      snippet: record.snippet,
      attachment_count: record.attachments.length,
      status: 'sent',
      is_read: 1,
      created_at: now,
    }),
  });
}

// ---------- Incoming mail & delivery updates (from Resend) ----------

const STATUS_EVENTS = {
  'email.delivered': 'delivered',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.delivery_delayed': 'delayed',
  'email.failed': 'failed',
};

async function handleWebhook(request, env) {
  const raw = await request.text();
  await verifyWebhook(env, request, raw);
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
  const data = event?.data || {};
  if (event?.type === 'email.received') {
    await storeIncoming(env, data);
  } else if (STATUS_EVENTS[event?.type] && data.email_id) {
    await setStatusByProviderId(env.DB, data.email_id, STATUS_EVENTS[event.type]);
  }
  return json({ ok: true });
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return null;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  if (!key) return null;
  const v = headers[key];
  return Array.isArray(v) ? v.join(' ') : v == null ? null : String(v);
}

async function storeIncoming(env, data) {
  if (!data.email_id) return;
  if (await getByProviderId(env.DB, data.email_id)) return; // already saved (webhook retry)

  const email = await getReceivedEmail(env, data.email_id);
  const domain = mailDomain(env);

  const toList = (email.to || data.to || []).map(parseAddress);
  const ccList = (email.cc || data.cc || []).map(parseAddress);
  const candidates = [...(email.received_for || data.received_for || []).map(parseAddress), ...toList, ...ccList];
  const mailbox =
    candidates.find((p) => p.address.endsWith(`@${domain}`))?.address || candidates[0]?.address || null;

  const fromHeader = headerValue(email.headers, 'from');
  const fromParsed = parseAddress(fromHeader || email.from || data.from || '');
  const fromAddr = parseAddress(email.from || data.from || '').address || fromParsed.address;

  let html = typeof email.html === 'string' ? email.html : null;
  if (html && html.length > 1_200_000) {
    // Very large inline images would not fit in one database row.
    html = html.replace(/src=(["'])data:[^"']{5000,}\1/gi, 'src=""');
    if (html.length > 1_200_000) html = null;
  }
  const text = typeof email.text === 'string' && email.text.trim() ? email.text : htmlToText(html || '');

  const attachments = (email.attachments || [])
    .filter((a) => !(a.content_disposition === 'inline' && a.content_id))
    .map((a) => ({ id: a.id, filename: a.filename || 'file', size: a.size ?? null, type: a.content_type || null }));

  const replyTo = Array.isArray(email.reply_to) ? email.reply_to[0] : email.reply_to;
  const references = headerValue(email.headers, 'references');
  const created = Date.parse(email.created_at || data.created_at || '') || Date.now();

  await insertMessage(env.DB, {
    id: crypto.randomUUID(),
    folder: 'inbox',
    providerId: data.email_id,
    messageId: email.message_id || data.message_id || null,
    inReplyTo: headerValue(email.headers, 'in-reply-to'),
    mailbox,
    fromAddr,
    fromName: cleanDisplayName(fromParsed.name) || null,
    to: toList.map((p) => ({ address: p.address, name: p.name })),
    cc: ccList.map((p) => ({ address: p.address, name: p.name })),
    bcc: [],
    replyTo: replyTo ? parseAddress(replyTo).address : null,
    subject: String(email.subject ?? data.subject ?? '').slice(0, 998),
    text: text.slice(0, 500_000),
    html,
    snippet: snippetFrom(text),
    attachments,
    headers: references ? { references: references.slice(0, 4000) } : null,
    status: null,
    read: false,
    createdAt: created,
  });
  await touchContacts(env.DB, [{ address: fromAddr, name: cleanDisplayName(fromParsed.name) || null }]);
}
