// Talks to the Worker API. The access code is kept on this device only.

const CODE_KEY = 'mail.code';

export const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage full or blocked */
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};

export const getCode = () => store.get(CODE_KEY, '');
export const setCode = (code) => store.set(CODE_KEY, code);
export const clearCode = () => store.remove(CODE_KEY);

export class ApiError extends Error {
  constructor(message, status, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
    this.offline = status === 0;
  }
}

export async function api(path, { method = 'GET', body, code = getCode(), signal } = {}) {
  const headers = { authorization: `Bearer ${encodeURIComponent(code || '')}` };
  let payload = body;
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload, signal, cache: 'no-store' });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError("You're offline. Check your connection and try again.", 0);
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw new ApiError(data.error || `Something went wrong (${res.status}).`, res.status, data);
  }
  return data;
}
