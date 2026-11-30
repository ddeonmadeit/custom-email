// D1 (Cloudflare's free SQLite database) holds every email you send and
// receive, your contacts and your settings. Tables are created on first use,
// so there is no migration step.

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    folder TEXT NOT NULL,
    provider_id TEXT UNIQUE,
    message_id TEXT,
    in_reply_to TEXT,
    mailbox TEXT,
    from_addr TEXT NOT NULL,
    from_name TEXT,
    to_json TEXT NOT NULL DEFAULT '[]',
    cc_json TEXT NOT NULL DEFAULT '[]',
    bcc_json TEXT NOT NULL DEFAULT '[]',
    reply_to TEXT,
    subject TEXT,
    text_body TEXT,
    html_body TEXT,
    snippet TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    attachment_count INTEGER NOT NULL DEFAULT 0,
    headers_json TEXT,
    raw_file_id TEXT,
    status TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_created ON messages (created_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_folder ON messages (folder, created_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS contacts (
    email TEXT PRIMARY KEY,
    name TEXT,
    uses INTEGER NOT NULL DEFAULT 0,
    last_used INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    shard TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    size INTEGER NOT NULL,
    refs INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'upload',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_files_refs ON files (refs, created_at)`,
  `CREATE TABLE IF NOT EXISTS auth_failures (ip TEXT NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_auth_failures ON auth_failures (ip, at)`,
];

let schemaReady = false;

export async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  // Databases created by the first version of the app lack this column.
  try {
    await db.prepare('ALTER TABLE messages ADD COLUMN raw_file_id TEXT').run();
  } catch {
    /* already there */
  }
  schemaReady = true;
}

const SUMMARY_COLUMNS = `id, folder, mailbox, from_addr, from_name, to_json, cc_json, subject, snippet,
  attachment_count, status, is_read, created_at`;

function parseList(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function toSummary(row) {
  return {
    id: row.id,
    folder: row.folder,
    mailbox: row.mailbox,
    from: { address: row.from_addr, name: row.from_name || null },
    to: parseList(row.to_json),
    cc: parseList(row.cc_json),
    subject: row.subject || '',
    snippet: row.snippet || '',
    attachmentCount: row.attachment_count || 0,
    status: row.status || null,
    read: !!row.is_read,
    date: row.created_at,
  };
}

export function toMessage(row) {
  return {
    ...toSummary(row),
    bcc: parseList(row.bcc_json),
    replyTo: row.reply_to || null,
    text: row.text_body || '',
    html: row.html_body || null,
    attachments: parseList(row.attachments_json),
    messageId: row.message_id || null,
    inReplyTo: row.in_reply_to || null,
    rawFileId: row.raw_file_id || null,
  };
}

function likePattern(q) {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function listMessages(db, { folder = 'all', before = null, beforeId = null, q = '', limit = 40 }) {
  const where = [];
  const binds = [];
  if (folder === 'inbox' || folder === 'sent') {
    where.push('folder = ?');
    binds.push(folder);
  }
  if (before) {
    where.push('(created_at < ? OR (created_at = ? AND id < ?))');
    binds.push(before, before, beforeId || '');
  }
  if (q) {
    const p = likePattern(q);
    where.push(
      `(subject LIKE ? ESCAPE '\\' OR from_addr LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\'
        OR to_json LIKE ? ESCAPE '\\' OR snippet LIKE ? ESCAPE '\\' OR mailbox LIKE ? ESCAPE '\\')`,
    );
    binds.push(p, p, p, p, p, p);
  }
  const sql = `SELECT ${SUMMARY_COLUMNS} FROM messages
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY created_at DESC, id DESC LIMIT ?`;
  binds.push(limit + 1);
  const { results } = await db.prepare(sql).bind(...binds).all();
  const items = results.slice(0, limit).map(toSummary);
  const last = items[items.length - 1];
  return {
    items,
    next: results.length > limit && last ? { before: last.date, beforeId: last.id } : null,
  };
}

export async function getMessage(db, id) {
  return db.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first();
}

export async function getByProviderId(db, providerId) {
  return db.prepare('SELECT id FROM messages WHERE provider_id = ?').bind(providerId).first();
}

export async function insertMessage(db, m) {
  await db
    .prepare(
      `INSERT INTO messages (id, folder, provider_id, message_id, in_reply_to, mailbox, from_addr, from_name,
        to_json, cc_json, bcc_json, reply_to, subject, text_body, html_body, snippet, attachments_json,
        attachment_count, headers_json, raw_file_id, status, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id) DO NOTHING`,
    )
    .bind(
      m.id,
      m.folder,
      m.providerId ?? null,
      m.messageId ?? null,
      m.inReplyTo ?? null,
      m.mailbox ?? null,
      m.fromAddr,
      m.fromName ?? null,
      JSON.stringify(m.to ?? []),
      JSON.stringify(m.cc ?? []),
      JSON.stringify(m.bcc ?? []),
      m.replyTo ?? null,
      m.subject ?? '',
      m.text ?? '',
      m.html ?? null,
      m.snippet ?? '',
      JSON.stringify(m.attachments ?? []),
      m.attachmentCount ?? (m.attachments ?? []).length,
      m.headers ? JSON.stringify(m.headers) : null,
      m.rawFileId ?? null,
      m.status ?? null,
      m.read ? 1 : 0,
      m.createdAt ?? Date.now(),
    )
    .run();
}

export async function setRead(db, id, read) {
  await db.prepare('UPDATE messages SET is_read = ? WHERE id = ?').bind(read ? 1 : 0, id).run();
}

export async function setStatusByProviderId(db, providerId, status) {
  await db.prepare('UPDATE messages SET status = ? WHERE provider_id = ?').bind(status, providerId).run();
}

export async function deleteMessage(db, id) {
  const res = await db.prepare('DELETE FROM messages WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function stats(db) {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const startOfMonth = new Date(startOfDay);
  startOfMonth.setUTCDate(1);
  const [folders, usage, mailboxes, files] = await db.batch([
    db.prepare(
      `SELECT folder, COUNT(*) AS total, SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread
       FROM messages GROUP BY folder`,
    ),
    db
      .prepare(
        `SELECT SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS today,
                COUNT(*) AS month
         FROM messages WHERE folder = 'sent' AND created_at >= ?`,
      )
      .bind(startOfDay.getTime(), startOfMonth.getTime()),
    db.prepare(
      `SELECT mailbox, MAX(created_at) AS last FROM messages
       WHERE mailbox IS NOT NULL GROUP BY mailbox ORDER BY last DESC LIMIT 20`,
    ),
    db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM files WHERE refs > 0`),
  ]);
  const by = Object.fromEntries(folders.results.map((r) => [r.folder, r]));
  return {
    inbox: by.inbox?.total ?? 0,
    unread: by.inbox?.unread ?? 0,
    sent: by.sent?.total ?? 0,
    today: usage.results[0]?.today ?? 0,
    month: usage.results[0]?.month ?? 0,
    mailboxes: mailboxes.results.map((r) => r.mailbox),
    files: files.results[0]?.n ?? 0,
    fileBytes: files.results[0]?.bytes ?? 0,
  };
}

// Fill in details the server couldn't read from a very large incoming email;
// the app sends them back after it opens the message.
export async function updateParsedMeta(db, id, { snippet, text, attachments }) {
  await db
    .prepare(
      `UPDATE messages SET snippet = ?, text_body = COALESCE(NULLIF(text_body, ''), ?),
         attachments_json = ?, attachment_count = ? WHERE id = ? AND folder = 'inbox'`,
    )
    .bind(snippet, text, JSON.stringify(attachments), attachments.length, id)
    .run();
}

// ---------- Files ----------

export async function insertFile(db, f) {
  await db
    .prepare(
      `INSERT INTO files (id, shard, name, type, size, refs, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(f.id, f.shard, f.name, f.type ?? null, f.size, f.refs ?? 0, f.kind ?? 'upload', f.createdAt ?? Date.now())
    .run();
}

export async function getFile(db, id) {
  return db.prepare('SELECT * FROM files WHERE id = ?').bind(id).first();
}

export async function getFiles(db, ids) {
  if (!ids.length) return [];
  const { results } = await db
    .prepare(`SELECT * FROM files WHERE id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all();
  return results;
}

export async function changeRefs(db, ids, delta) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const [, gone] = await db.batch([
    db.prepare(`UPDATE files SET refs = refs + ? WHERE id IN (${marks})`).bind(delta, ...ids),
    db.prepare(`SELECT id, shard FROM files WHERE refs <= 0 AND id IN (${marks})`).bind(...ids),
  ]);
  return gone.results; // files nothing points at any more
}

export async function unusedFiles(db, olderThan) {
  const { results } = await db
    .prepare('SELECT id, shard FROM files WHERE refs <= 0 AND created_at < ? LIMIT 200')
    .bind(olderThan)
    .all();
  return results;
}

export async function deleteFileRows(db, ids) {
  if (!ids.length) return;
  await db.prepare(`DELETE FROM files WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).run();
}

export async function touchContacts(db, people) {
  const now = Date.now();
  const stmts = people
    .filter((p) => p && p.address)
    .slice(0, 100)
    .map((p) =>
      db
        .prepare(
          `INSERT INTO contacts (email, name, uses, last_used) VALUES (?, ?, 1, ?)
           ON CONFLICT(email) DO UPDATE SET uses = uses + 1, last_used = excluded.last_used,
             name = COALESCE(excluded.name, contacts.name)`,
        )
        .bind(p.address.toLowerCase(), p.name || null, now),
    );
  if (stmts.length) await db.batch(stmts);
}

export async function listContacts(db) {
  const { results } = await db
    .prepare('SELECT email, name FROM contacts ORDER BY uses DESC, last_used DESC LIMIT 1000')
    .all();
  return results.map((r) => ({ address: r.email, name: r.name || null }));
}

export async function getSettings(db) {
  const row = await db.prepare(`SELECT value FROM settings WHERE key = 'prefs'`).first();
  try {
    return row ? JSON.parse(row.value) : {};
  } catch {
    return {};
  }
}

export async function saveSettings(db, prefs) {
  await db
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('prefs', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .bind(JSON.stringify(prefs))
    .run();
}

// Brute-force protection for the access code.
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;

export async function tooManyFailures(db, ip) {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM auth_failures WHERE ip = ? AND at > ?')
    .bind(ip, Date.now() - WINDOW_MS)
    .first();
  return (row?.n ?? 0) >= MAX_FAILURES;
}

export async function recordFailure(db, ip) {
  const now = Date.now();
  await db.batch([
    db.prepare('INSERT INTO auth_failures (ip, at) VALUES (?, ?)').bind(ip, now),
    db.prepare('DELETE FROM auth_failures WHERE at < ?').bind(now - WINDOW_MS),
  ]);
}
