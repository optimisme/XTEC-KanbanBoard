// Thin REST client. Sends the session cookie and the CSRF token.
import { hasUnsavedWork } from './ui.js';

let csrfToken = '';

// Identifies this tab. The server echoes it in the real-time notice of every
// change made from here, so the tab does not reload what it has just drawn.
export const clientId = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

export class ApiError extends Error {
  constructor(status, body) {
    super((body && body.message) || "S'ha produït un error inesperat.");
    this.status = status;
    this.code = body && body.code;
    this.details = body && body.details;
  }
}

async function request(method, url, body, retried = false) {
  const options = { method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
  if (method !== 'GET') {
    options.headers['X-CSRF-Token'] = csrfToken;
    options.headers['X-Client-Id'] = clientId;
  }
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new ApiError(0, { message: "No s'ha pogut connectar amb el servidor." });
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data && data.error;
    // The token is from an older session (the page was left open): a new one
    // is read and the request is sent once more.
    if (response.status === 403 && error && error.code === 'invalid_csrf_token' && !retried) {
      const renewed = await loadSession().then(() => true, () => false);
      if (renewed) return request(method, url, body, true);
    }
    // The session ended: back to the login screen, unless that would throw
    // away something the person is still writing.
    if (response.status === 401 && url.startsWith('/api/') && url !== '/api/session') {
      if (hasUnsavedWork()) {
        throw new ApiError(401, { code: 'unauthenticated', message: 'La sessió ha caducat. Copia el text que no vulguis perdre i torna a carregar la pàgina.' });
      }
      window.location.reload();
    }
    throw new ApiError(response.status, error);
  }
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  del: (url) => request('DELETE', url),
};

export async function loadSession() {
  const session = await request('GET', '/api/session');
  csrfToken = session.csrf_token;
  return session;
}

export function setCsrfToken(token) {
  csrfToken = token;
}
