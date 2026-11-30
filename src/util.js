// Small shared helpers for the Worker.

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

// Pragmatic address check: one @, a sane local part, and a dotted domain.
const EMAIL_RE =
  /^[^\s@<>(),;:"[\]\\]{1,64}@(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isEmail(value) {
  return typeof value === 'string' && EMAIL_RE.test(value);
}

// The part before @yourdomain. Letters, numbers and . _ + - ; no leading,
// trailing or doubled dots.
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

export function normalizeLocalPart(value) {
  const local = String(value ?? '').trim().toLowerCase();
  if (!LOCAL_RE.test(local) || local.includes('..')) return null;
  return local;
}

// Strip anything that could break out of a header or display name.
export function cleanDisplayName(value, max = 80) {
  return String(value ?? '')
    .replace(/[\r\n\t\0]+/g, ' ')
    .replace(/[<>"\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function formatAddress(name, address) {
  if (!name) return address;
  // Quote names containing RFC 5322 specials.
  const needsQuotes = /[,;:()@[\].]/.test(name);
  return `${needsQuotes ? `"${name}"` : name} <${address}>`;
}

// Split "Jane Doe <jane@x.com>" into parts. Falls back to the raw string.
export function parseAddress(value) {
  const str = String(value ?? '').trim();
  const m = str.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || null, address: m[2].trim().toLowerCase() };
  return { name: null, address: str.toLowerCase() };
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function linkify(escaped) {
  return escaped.replace(
    /\b(https?:\/\/[^\s<]+[^\s<.,;:!?)'"\]])/g,
    (url) => `<a href="${url}" style="color:#0b5cff">${url}</a>`,
  );
}

// Turn the plain text typed in the app into a clean, minimal HTML email.
// Lines starting with ">" (quoted replies) become a soft blockquote.
export function textToHtml(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let quote = [];
  const flushQuote = () => {
    if (!quote.length) return;
    out.push(
      `<blockquote style="margin:8px 0;padding:0 0 0 12px;border-left:3px solid #d0d5dd;color:#555">${quote.join('<br>')}</blockquote>`,
    );
    quote = [];
  };
  for (const line of lines) {
    if (/^>\s?/.test(line)) {
      quote.push(linkify(escapeHtml(line.replace(/^>\s?/, ''))));
    } else {
      flushQuote();
      out.push(linkify(escapeHtml(line)) + '<br>');
    }
  }
  flushQuote();
  const body = out.join('\n').replace(/(<br>\n?)+$/, '');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#ffffff"><div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#111111;word-wrap:break-word">${body}</div></body></html>`;
}

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

export function snippetFrom(text, max = 180) {
  // Skip quoted reply lines so the preview shows the new content.
  const fresh = String(text ?? '')
    .split('\n')
    .filter((l) => !/^\s*>/.test(l))
    .join(' ');
  return fresh.replace(/\s+/g, ' ').trim().slice(0, max);
}

const encoder = new TextEncoder();

export async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(String(value))));
}

// Constant-time comparison of two strings (via their hashes).
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// Approximate decoded size of a base64 string.
export function base64Size(b64) {
  const len = b64.length;
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((len * 3) / 4) - pad;
}
