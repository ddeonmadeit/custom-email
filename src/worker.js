// Cloudflare Worker: serves the app (from /public), its JSON API, and receives
// email for your whole domain through Cloudflare Email Routing.
//
//   GET    /api/bootstrap                  settings, counts, setup status
//   PUT    /api/settings                   default name/address/signature
//   GET    /api/messages?folder=&q=&before= list (all | inbox | sent)
//   GET    /api/messages/:id               one email
//   PATCH  /api/messages/:id               { read } or details parsed by the app
//   DELETE /api/messages/:id               delete (and its files)
//   POST   /api/files                      upload an attachment (raw bytes)
//   GET    /api/files/:id                  download a stored file
//   DELETE /api/files/:id                  drop an attachment that was never sent
//   POST   /api/send                       send from anything@yourdomain
//   GET    /api/contacts                   people you've emailed or heard from
//   POST   /api/webhooks/resend            delivery updates (optional)
//
//   email()      every message sent to anything@yourdomain
//   scheduled()  daily tidy-up of attachments that were never sent
import PostalMime from 'postal-mime';
import {
  ensureSchema,
  listMessages,
  getMessage,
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
  updateParsedMeta,
  insertFile,
  getFile,
  getFiles,
  changeRefs,
  unusedFiles,
  deleteFileRows,
} from './db.js';
import { sendEmail, verifyWebhook } from './resend.js';
import { FileStore, shardFor, fileStore, signedFileUrl, verifyFileSignature, isInlineSafe } from './files.js';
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
} from './util.js';

export { FileStore };

const MAX_RECIPIENTS = 50;
const MAX_ATTACHMENTS = 20;
const FREE_STORAGE_BYTES = 5 * 1024 ** 3;
// Incoming mail up to this size is read in full on arrival; bigger messages
// (usually ones with large attachments) are stored as-is and the app fills in
// the details the first time you open them.
const FULL_PARSE_BYTES = 512 * 1024;
const PARTIAL_PARSE_BYTES = 192 * 1024;

const mailDomain = (env) => String(env.MAIL_DOMAIN || 'deonmade.com').trim().toLowerCase();
const maxAttachmentBytes = (env) => Math.round(Number(env.MAX_ATTACHMENT_MB || 25) * 1024 * 1024);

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
      // Resend fetches attachments through short-lived signed links.
      const signed = route.handler === handleDownload && url.searchParams.has('sig');
      if (!signed) await authorize(request, env);
      return await route.handler({ request, env, ctx, url, params: route.params });
    } catch (err) {
      if (err instanceof HttpError) {
        return json({ error: err.message, ...err.extra }, err.status);
      }
      console.error(err);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },

  async email(message, env, ctx) {
    await receiveEmail(message, env);
  },

  async scheduled(event, env, ctx) {
    await ensureSchema(env.DB);
    // Attachments added to an email that was never sent are removed after 30 days.
    const stale = await unusedFiles(env.DB, Date.now() - 30 * 24 * 3600 * 1000);
    await removeFiles(env, stale);
  },
};

const ROUTES = [
  ['GET', /^\/api\/bootstrap$/, handleBootstrap],
  ['PUT', /^\/api\/settings$/, handleSaveSettings],
  ['GET', /^\/api\/messages$/, handleList],
  ['GET', /^\/api\/messages\/([\w-]{1,64})$/, handleGet],
  ['PATCH', /^\/api\/messages\/([\w-]{1,64})$/, handlePatch],
  ['DELETE', /^\/api\/messages\/([\w-]{1,64})$/, handleDelete],
  ['POST', /^\/api\/files$/, handleUpload],
  ['GET', /^\/api\/files\/([\w-]{1,64})$/, handleDownload],
  ['DELETE', /^\/api\/files\/([\w-]{1,64})$/, handleDiscardFile],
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
  if (length > maxBytes) throw new HttpError(413, 'That is too large.');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'That is too large.');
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
    receiving: counts.inbox > 0,
    deliveryUpdates: !!env.RESEND_WEBHOOK_SECRET,
    limits: {
      maxAttachmentBytes: maxAttachmentBytes(env),
      maxAttachments: MAX_ATTACHMENTS,
      maxRecipients: MAX_RECIPIENTS,
      dailyFree: Number(env.DAILY_LIMIT || 100),
      monthlyFree: Number(env.MONTHLY_LIMIT || 3000),
      storageBytes: FREE_STORAGE_BYTES,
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
  const body = await readJson(request, 256 * 1024);
  const row = await getMessage(env.DB, params[0]);
  if (!row) throw new HttpError(404, 'That email no longer exists.');
  if ('read' in body) await setRead(env.DB, row.id, !!body.read);
  if (body.parsed && row.folder === 'inbox') {
    const p = body.parsed;
    const attachments = (Array.isArray(p.attachments) ? p.attachments : []).slice(0, 100).map((a) => ({
      filename: cleanDisplayName(a?.filename, 180) || 'file',
      size: Number(a?.size) || null,
      type: String(a?.type || '').slice(0, 120) || null,
    }));
    const text = String(p.text || '').slice(0, 100_000);
    await updateParsedMeta(env.DB, row.id, { snippet: snippetFrom(text), text, attachments });
  }
  return json({ ok: true });
}

async function handleDelete({ env, params }) {
  const row = await getMessage(env.DB, params[0]);
  if (!row || !(await deleteMessage(env.DB, row.id))) throw new HttpError(404, 'That email no longer exists.');
  const fileIds = [row.raw_file_id, ...JSON.parse(row.attachments_json || '[]').map((a) => a.id)].filter(Boolean);
  await releaseFiles(env, fileIds);
  return json({ ok: true });
}

async function handleContacts({ env }) {
  return json({ contacts: await listContacts(env.DB) });
}

// ---------- Files ----------

function cleanFilename(name) {
  return cleanDisplayName(name, 180).replace(/[/\\]/g, '_') || 'file';
}

async function handleUpload({ request, env }) {
  const limit = maxAttachmentBytes(env);
  const length = Number(request.headers.get('content-length') || 0);
  if (!request.body) throw new HttpError(400, 'No file was sent.');
  if (length > limit) {
    throw new HttpError(413, `Attachments can be up to ${Math.round(limit / 1048576)} MB per email.`);
  }
  let name = 'file';
  try {
    name = decodeURIComponent(request.headers.get('x-file-name') || 'file');
  } catch {}
  const file = {
    id: crypto.randomUUID(),
    shard: shardFor(),
    name: cleanFilename(name),
    type: (request.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().slice(0, 120),
    refs: 0,
    kind: 'upload',
  };
  try {
    file.size = await fileStore(env, file.shard).put(file.id, request.body, limit);
  } catch (err) {
    if (String(err?.message).includes('TOO_LARGE')) {
      throw new HttpError(413, `Attachments can be up to ${Math.round(limit / 1048576)} MB per email.`);
    }
    throw err;
  }
  await insertFile(env.DB, file);
  return json({ file: { id: file.id, filename: file.name, size: file.size, type: file.type } });
}

async function handleDownload({ env, url, params }) {
  const id = params[0];
  if (url.searchParams.has('sig')) {
    const ok = await verifyFileSignature(env, id, url.searchParams.get('exp'), url.searchParams.get('sig'));
    if (!ok) throw new HttpError(403, 'This link has expired.');
  }
  const file = await getFile(env.DB, id);
  if (!file) throw new HttpError(404, 'That file no longer exists.');
  const stream = await fileStore(env, file.shard).get(id);
  if (!stream) throw new HttpError(404, 'That file no longer exists.');
  const disposition = isInlineSafe(file.type) ? 'inline' : 'attachment';
  return new Response(stream, {
    headers: {
      'content-type': file.type || 'application/octet-stream',
      'content-length': String(file.size),
      'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'content-security-policy': "sandbox; default-src 'none'",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
}

async function handleDiscardFile({ env, params }) {
  const file = await getFile(env.DB, params[0]);
  if (file && file.refs <= 0) await removeFiles(env, [file]);
  return json({ ok: true });
}

async function removeFiles(env, files) {
  for (const f of files) {
    try {
      await fileStore(env, f.shard).delete(f.id);
    } catch (err) {
      console.error('Could not delete file', f.id, err);
    }
  }
  await deleteFileRows(
    env.DB,
    files.map((f) => f.id),
  );
}

async function releaseFiles(env, ids) {
  const gone = await changeRefs(env.DB, ids, -1);
  await removeFiles(env, gone);
}

// ---------- Sending ----------

function cleanRecipients(list, label) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new HttpError(400, `Invalid ${label} list.`);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const parsed =
      typeof item === 'string'
        ? parseAddress(item)
        : { address: String(item?.address ?? '').trim().toLowerCase(), name: item?.name };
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

async function handleSend({ request, env, url }) {
  const body = await readJson(request, 512 * 1024);
  const domain = mailDomain(env);

  const local = normalizeLocalPart(body.localPart);
  if (!local) {
    throw new HttpError(400, `Pick a from address: letters, numbers, dots or dashes before @${domain}.`, {
      code: 'bad_from',
    });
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

  // Attachments were uploaded ahead of time; here they're referenced by id.
  const fileIds = [...new Set((Array.isArray(body.attachments) ? body.attachments : []).map(String))];
  if (fileIds.length > MAX_ATTACHMENTS) {
    throw new HttpError(400, `You can attach up to ${MAX_ATTACHMENTS} files.`);
  }
  const found = await getFiles(env.DB, fileIds);
  const files = fileIds.map((id) => found.find((f) => f.id === id));
  if (files.some((f) => !f)) throw new HttpError(400, 'An attachment is missing. Remove it and attach it again.');
  const totalSize = files.reduce((n, f) => n + f.size, 0);
  if (totalSize > maxAttachmentBytes(env)) {
    throw new HttpError(413, `Attachments can be up to ${Math.round(maxAttachmentBytes(env) / 1048576)} MB per email.`);
  }
  if (!subject && !text.trim() && !files.length) throw new HttpError(400, 'There is nothing to send.');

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
  if (!payload.to.length) payload.to = [fromAddr]; // Bcc-only: "to" yourself, like most mail apps
  if (files.length) {
    // Resend downloads each file from a private, expiring link.
    payload.attachments = await Promise.all(
      files.map(async (f) => ({ filename: f.name, path: await signedFileUrl(env, url.origin, f.id) })),
    );
  }

  const result = await sendEmail(env, payload, id);
  const now = Date.now();
  const attachments = files.map((f) => ({ id: f.id, filename: f.name, size: f.size, type: f.type }));
  await insertMessage(env.DB, {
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
    attachments,
    status: 'sent',
    read: true,
    createdAt: now,
  });
  await changeRefs(env.DB, fileIds, +1);
  await touchContacts(env.DB, [...to, ...cc, ...bcc]);

  return json({
    message: toSummary({
      id,
      folder: 'sent',
      mailbox: fromAddr,
      from_addr: fromAddr,
      from_name: fromName || null,
      to_json: JSON.stringify(to),
      cc_json: JSON.stringify(cc),
      subject,
      snippet: snippetFrom(text),
      attachment_count: attachments.length,
      status: 'sent',
      is_read: 1,
      created_at: now,
    }),
  });
}

// ---------- Receiving (Cloudflare Email Routing) ----------

const people = (list) =>
  (Array.isArray(list) ? list : [])
    .flatMap((p) => (Array.isArray(p?.group) ? p.group : [p]))
    .filter((p) => p?.address)
    .map((p) => ({ address: String(p.address).toLowerCase(), name: cleanDisplayName(p.name) || null }));

async function receiveEmail(message, env) {
  await ensureSchema(env.DB);

  // Optional safety copy to another inbox you own (e.g. Gmail).
  if (env.FORWARD_TO) {
    try {
      await message.forward(env.FORWARD_TO);
    } catch (err) {
      console.error('Backup forward failed', err);
    }
  }

  const raw = await new Response(message.raw).arrayBuffer();
  const size = raw.byteLength;
  const complete = size <= FULL_PARSE_BYTES;

  let parsed = null;
  try {
    parsed = await PostalMime.parse(complete ? raw : raw.slice(0, PARTIAL_PARSE_BYTES));
  } catch (err) {
    console.error('Could not read email', err);
  }

  // Keep the original email exactly as received, attachments and all.
  const rawFile = { id: crypto.randomUUID(), shard: shardFor(), name: 'message.eml', type: 'message/rfc822', size, refs: 1, kind: 'raw' };
  await fileStore(env, rawFile.shard).put(rawFile.id, raw);
  await insertFile(env.DB, rawFile);

  const from =
    people([parsed?.from])[0] || { ...parseAddress(message.headers.get('from') || message.from), name: null };
  const to = people(parsed?.to);
  const cc = people(parsed?.cc);
  const text = (parsed?.text || htmlToText(parsed?.html || '')).slice(0, 100_000);
  const contentType = message.headers.get('content-type') || '';

  let attachments = [];
  let attachmentCount = 0;
  if (complete && parsed) {
    attachments = parsed.attachments
      .filter((a) => !(a.disposition === 'inline' && a.contentId))
      .map((a) => ({ filename: a.filename || 'file', size: a.content?.byteLength ?? null, type: a.mimeType || null }));
    attachmentCount = attachments.length;
  } else if (/multipart\/mixed/i.test(contentType)) {
    attachmentCount = -1; // has files; the app lists them when you open it
  }

  await insertMessage(env.DB, {
    id: crypto.randomUUID(),
    folder: 'inbox',
    messageId: parsed?.messageId || message.headers.get('message-id') || null,
    inReplyTo: parsed?.inReplyTo || message.headers.get('in-reply-to') || null,
    mailbox: String(message.to || '').toLowerCase() || to[0]?.address || null,
    fromAddr: from.address,
    fromName: from.name,
    to,
    cc,
    bcc: [],
    replyTo: people(parsed?.replyTo)[0]?.address || null,
    subject: String(parsed?.subject ?? message.headers.get('subject') ?? '').slice(0, 998),
    text,
    html: null,
    snippet: snippetFrom(text),
    attachments,
    attachmentCount,
    headers: parsed?.references ? { references: String(parsed.references).slice(0, 4000) } : null,
    rawFileId: rawFile.id,
    status: null,
    read: false,
    createdAt: Date.now(),
  });
  await touchContacts(env.DB, [from]);
}

// ---------- Delivery updates from Resend (optional) ----------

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
  if (STATUS_EVENTS[event?.type] && data.email_id) {
    await setStatusByProviderId(env.DB, data.email_id, STATUS_EVENTS[event.type]);
  }
  return json({ ok: true });
}
