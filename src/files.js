// Permanent, free storage for attachments and received emails.
//
// Files live in Durable Objects with SQLite storage (free plan: 5 GB). Each
// month gets its own store ("files-2026-11"), and every file is split into
// 1 MB rows. Bytes stream straight through, so the Worker does almost no CPU
// work even for large files.
import { DurableObject } from 'cloudflare:workers';
import { HttpError } from './util.js';

const CHUNK = 1024 * 1024;

export class FileStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS chunks (
        file_id TEXT NOT NULL,
        idx INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (file_id, idx)
      )`,
    );
  }

  /** Save a file from a stream or buffer. Returns its size in bytes. */
  async put(id, input, maxBytes = Number.MAX_SAFE_INTEGER) {
    const sql = this.ctx.storage.sql;
    let idx = 0;
    let total = 0;
    const write = (buffer) => {
      sql.exec('INSERT INTO chunks (file_id, idx, data) VALUES (?, ?, ?)', id, idx++, buffer);
    };
    try {
      if (input instanceof ReadableStream) {
        const reader = input.getReader();
        let buf = new Uint8Array(CHUNK);
        let fill = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
          total += bytes.byteLength;
          if (total > maxBytes) {
            await reader.cancel();
            throw new Error('TOO_LARGE');
          }
          let off = 0;
          while (off < bytes.byteLength) {
            const n = Math.min(CHUNK - fill, bytes.byteLength - off);
            buf.set(bytes.subarray(off, off + n), fill);
            fill += n;
            off += n;
            if (fill === CHUNK) {
              write(buf.buffer);
              buf = new Uint8Array(CHUNK);
              fill = 0;
            }
          }
        }
        if (fill) write(buf.buffer.slice(0, fill));
      } else {
        const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
        total = bytes.byteLength;
        if (total > maxBytes) throw new Error('TOO_LARGE');
        for (let off = 0; off < total; off += CHUNK) {
          const end = Math.min(off + CHUNK, total);
          write(bytes.buffer.slice(bytes.byteOffset + off, bytes.byteOffset + end));
        }
      }
    } catch (err) {
      sql.exec('DELETE FROM chunks WHERE file_id = ?', id);
      throw err;
    }
    return total;
  }

  /** Stream a file back, one 1 MB row at a time. Null if it doesn't exist. */
  async get(id) {
    const sql = this.ctx.storage.sql;
    const count = sql.exec('SELECT COUNT(*) AS n FROM chunks WHERE file_id = ?', id).one().n;
    if (!count) return null;
    let idx = 0;
    return new ReadableStream({
      pull(controller) {
        if (idx >= count) {
          controller.close();
          return;
        }
        const row = sql.exec('SELECT data FROM chunks WHERE file_id = ? AND idx = ?', id, idx++).one();
        controller.enqueue(new Uint8Array(row.data));
      },
    });
  }

  async delete(id) {
    this.ctx.storage.sql.exec('DELETE FROM chunks WHERE file_id = ?', id);
  }
}

export function shardFor(time = Date.now()) {
  const d = new Date(time);
  return `files-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function fileStore(env, shard) {
  if (!env.FILES) {
    throw new HttpError(503, 'File storage is not connected. Check the FILES binding in wrangler.jsonc.', {
      code: 'setup',
    });
  }
  return env.FILES.get(env.FILES.idFromName(shard));
}

// ---------- Signed links (so Resend can fetch an attachment once) ----------

const encoder = new TextEncoder();

async function linkKey(env) {
  const secret = env.FILE_LINK_SECRET || `files|${env.RESEND_API_KEY || ''}|${env.APP_PASSCODE || ''}`;
  const raw = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

const toBase64Url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export async function signedFileUrl(env, origin, id, ttlSeconds = 3 * 24 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = await crypto.subtle.sign('HMAC', await linkKey(env), encoder.encode(`${id}.${exp}`));
  return `${origin}/api/files/${id}?exp=${exp}&sig=${toBase64Url(sig)}`;
}

export async function verifyFileSignature(env, id, exp, sig) {
  if (!exp || !sig || Number(exp) < Date.now() / 1000) return false;
  const expected = await crypto.subtle.sign('HMAC', await linkKey(env), encoder.encode(`${id}.${exp}`));
  const a = toBase64Url(expected);
  if (a.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

// Types a browser can safely show in place. Anything else (HTML, SVG, scripts)
// is only ever downloaded, never rendered on the app's own origin.
const INLINE_SAFE =
  /^(image\/(png|jpe?g|gif|webp|heic|heif|avif|bmp)|video\/(mp4|quicktime|webm)|audio\/(mpeg|mp4|aac|wav|ogg|webm)|application\/pdf|text\/plain)$/i;

export function isInlineSafe(type) {
  return INLINE_SAFE.test(String(type || ''));
}
