import { randomBytes } from 'node:crypto';

const AUTHENTICATION_COOKIE_NAMES = new Set(['storefront_digest', '_shopify_essential']);
const PROXY_SESSION_COOKIE = 'shopify_demo_proxy_session';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_CLIENT_SESSION_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_CLIENT_SESSIONS = 1_000;

function setCookieValues(headers) {
  return headers.getSetCookie?.() || [headers.get('set-cookie')].filter(Boolean);
}

function applyAuthenticationCookies(jar, headers) {
  for (const value of setCookieValues(headers)) {
    const [pair, ...attributes] = value.split(';');
    const separator = pair.indexOf('=');
    if (separator < 1) continue;
    const name = pair.slice(0, separator).trim();
    if (!AUTHENTICATION_COOKIE_NAMES.has(name)) continue;
    const cookieValue = pair.slice(separator + 1).trim();
    const removed = cookieValue === '' || attributes.some((attribute) => /^\s*Max-Age=0\s*$/i.test(attribute));
    if (removed) jar.delete(name);
    else jar.set(name, `${name}=${cookieValue}`);
  }
}

function cookieHeader(jar) {
  return [...jar.values()].join('; ');
}

function redirectsToPassword(response, origin) {
  if (response.status === 401) return true;
  if (response.status < 300 || response.status >= 400) return false;
  const location = response.headers.get('location');
  if (!location) return false;
  try {
    return new URL(location, origin).pathname === '/password';
  } catch {
    return false;
  }
}

function parseCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) return trimmed.slice(name.length + 1);
  }
  return '';
}

function timeoutError() {
  const error = new Error('Storefront authentication timed out');
  error.name = 'TimeoutError';
  return error;
}

function createJar() {
  return { cookies: new Map(), pending: undefined };
}

export function createStorefrontSession({
  origin,
  password,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  clientSessionTtlMs = DEFAULT_CLIENT_SESSION_TTL_MS,
  maxClientSessions = DEFAULT_MAX_CLIENT_SESSIONS,
  now = Date.now,
  createId = () => randomBytes(24).toString('base64url'),
}) {
  if (!origin || !password) throw new Error('Storefront origin and password are required');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Storefront authentication timeout must be positive');
  if (!Number.isFinite(clientSessionTtlMs) || clientSessionTtlMs <= 0) throw new Error('Client session TTL must be positive');
  if (!Number.isInteger(maxClientSessions) || maxClientSessions < 1) throw new Error('Maximum client sessions must be positive');

  const readinessJar = createJar();
  const clientJars = new Map();
  let readinessClaimed = false;

  async function boundedFetch(url, init) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(timeoutError());
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() => fetchImpl(url, { ...init, signal: controller.signal })),
        deadline,
      ]);
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw timeoutError();
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function authenticateJar(jar) {
    if (jar.cookies.size) return;

    jar.pending ||= (async () => {
      const response = await boundedFetch(`${origin}/password`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password }),
      });
      const candidate = new Map();
      applyAuthenticationCookies(candidate, response.headers);
      if (
        response.status < 300
        || response.status >= 400
        || redirectsToPassword(response, origin)
        || candidate.size === 0
      ) {
        await response.body?.cancel();
        throw new Error('Shopify storefront authentication cookie was not issued');
      }
      await response.body?.cancel();

      const validation = await boundedFetch(`${origin}/cart.js`, {
        method: 'GET',
        redirect: 'manual',
        headers: { cookie: cookieHeader(candidate) },
      });
      applyAuthenticationCookies(candidate, validation.headers);
      const validated = validation.status >= 200
        && validation.status < 300
        && !redirectsToPassword(validation, origin);
      await validation.body?.cancel();
      if (!validated) throw new Error('Shopify storefront authentication validation failed');

      jar.cookies = candidate;
    })();

    try {
      await jar.pending;
    } finally {
      jar.pending = undefined;
    }
  }

  function pruneClientJars(currentTime) {
    for (const [id, entry] of clientJars) {
      if (entry.expiresAt <= currentTime) clientJars.delete(id);
    }
  }

  function evictOldestClientJar() {
    let oldestId;
    let oldestAccess = Infinity;
    for (const [id, entry] of clientJars) {
      if (entry.lastAccess < oldestAccess) {
        oldestId = id;
        oldestAccess = entry.lastAccess;
      }
    }
    if (oldestId !== undefined) clientJars.delete(oldestId);
  }

  function newClientId() {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const id = createId();
      if (typeof id === 'string' && id && !clientJars.has(id)) return id;
    }
    throw new Error('Unable to allocate a proxy session');
  }

  function resolveClient(clientCookieHeader = '') {
    const currentTime = now();
    pruneClientJars(currentTime);
    const requestedId = parseCookie(clientCookieHeader, PROXY_SESSION_COOKIE);
    let id = requestedId;
    let entry = clientJars.get(id);
    if (!entry) {
      if (clientJars.size >= maxClientSessions) evictOldestClientJar();
      id = newClientId();
      entry = {
        jar: readinessClaimed ? createJar() : readinessJar,
        lastAccess: currentTime,
        expiresAt: currentTime + clientSessionTtlMs,
      };
      readinessClaimed = true;
      clientJars.set(id, entry);
    } else {
      entry.lastAccess = currentTime;
      entry.expiresAt = currentTime + clientSessionTtlMs;
    }
    const maxAge = Math.max(1, Math.floor(clientSessionTtlMs / 1000));
    return {
      id,
      setCookie: `${PROXY_SESSION_COOKIE}=${id}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`,
    };
  }

  function jarFor(id) {
    return id === undefined ? readinessJar : clientJars.get(id)?.jar;
  }

  async function authenticate(id) {
    const jar = jarFor(id);
    if (!jar) throw new Error('Unknown proxy session');
    await authenticateJar(jar);
  }

  return {
    authenticate,
    resolveClient,
    async getCookie(id) {
      await authenticate(id);
      return cookieHeader(jarFor(id).cookies);
    },
    async refresh(id) {
      const jar = jarFor(id);
      if (!jar) throw new Error('Unknown proxy session');
      jar.cookies.clear();
      await authenticate(id);
      return cookieHeader(jar.cookies);
    },
    captureCookies(id, headers) {
      const jar = jarFor(id);
      if (jar) applyAuthenticationCookies(jar.cookies, headers);
    },
  };
}
