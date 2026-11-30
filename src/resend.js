// Thin wrapper around the Resend REST API (https://resend.com/docs).
import { HttpError, base64ToBytes } from './util.js';

function apiBase(env) {
  // RESEND_API_BASE exists only so the app can be tested against a local mock.
  return (env.RESEND_API_BASE || 'https://api.resend.com').replace(/\/+$/, '');
}

async function call(env, path, { method = 'GET', body, headers = {} } = {}) {
  if (!env.RESEND_API_KEY) {
    throw new HttpError(503, 'Sending is not set up yet: add the RESEND_API_KEY secret.', { code: 'setup' });
  }
  let res;
  try {
    res = await fetch(`${apiBase(env)}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
        'user-agent': 'custom-email-pwa/1.0',
        ...headers,
      },
      body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  } catch (err) {
    throw new HttpError(502, 'Could not reach the email service. Try again in a moment.');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = data?.message || `Email service error (${res.status})`;
    const status = res.status === 429 ? 429 : res.status >= 500 ? 502 : 400;
    throw new HttpError(status, message, { code: data?.name || 'provider_error' });
  }
  return data;
}

export function sendEmail(env, payload, idempotencyKey) {
  return call(env, '/emails', {
    method: 'POST',
    body: payload,
    headers: idempotencyKey ? { 'idempotency-key': idempotencyKey } : {},
  });
}

export function getReceivedEmail(env, emailId) {
  return call(env, `/emails/receiving/${encodeURIComponent(emailId)}`);
}

export function getReceivedAttachment(env, emailId, attachmentId) {
  return call(
    env,
    `/emails/receiving/${encodeURIComponent(emailId)}/attachments/${encodeURIComponent(attachmentId)}`,
  );
}

// Resend signs webhooks with Svix: HMAC-SHA256 over "id.timestamp.body",
// keyed with the base64 part of the signing secret (whsec_...).
export async function verifyWebhook(env, request, rawBody) {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, 'RESEND_WEBHOOK_SECRET is not set.', { code: 'setup' });

  const id = request.headers.get('svix-id');
  const timestamp = request.headers.get('svix-timestamp');
  const signatures = request.headers.get('svix-signature');
  if (!id || !timestamp || !signatures) throw new HttpError(401, 'Missing signature headers.');

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(age) || age > 5 * 60) throw new HttpError(401, 'Stale webhook.');

  const keyBytes = base64ToBytes(secret.replace(/^whsec_/, ''));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'verify',
  ]);
  const signed = new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`);

  for (const part of signatures.split(' ')) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    let sigBytes;
    try {
      sigBytes = base64ToBytes(sig);
    } catch {
      continue;
    }
    if (await crypto.subtle.verify('HMAC', key, sigBytes, signed)) return;
  }
  throw new HttpError(401, 'Bad webhook signature.');
}
