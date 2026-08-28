import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  buildUpstreamHeaders,
  filterSetCookies,
  matchRoute,
  mergeCookieHeaders,
} from './policy.mjs';

const PRODUCT_PATH = /^\/products\/[a-z0-9][a-z0-9-]*\.js$/;
const AJAX_PATHS = new Set([
  '/search/suggest.json',
  '/cart.js',
  '/cart/add.js',
  '/cart/change.js',
  '/cart/update.js',
  '/cart/clear.js',
]);
const POST_CONTENT_TYPES = new Set([
  'application/json',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
]);

class BodyTooLargeError extends Error {}

function sendJson(response, status, value) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(value));
}

function requestHeaders(request) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) headers.set(name, value.join(', '));
    else if (value !== undefined) headers.set(name, value);
  }
  return headers;
}

function parseRequestUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) return null;
  const queryStart = rawUrl.indexOf('?');
  const rawPathname = queryStart === -1 ? rawUrl : rawUrl.slice(0, queryStart);
  const parsed = new URL(rawUrl, 'http://proxy.invalid');
  if (parsed.pathname !== rawPathname) return null;
  const decodedPath = decodeURIComponent(parsed.pathname);
  if (decodedPath !== parsed.pathname) return null;
  return { pathname: decodedPath, search: parsed.search };
}

function isKnownPath(pathname) {
  return PRODUCT_PATH.test(pathname) || AJAX_PATHS.has(pathname);
}

async function boundedBody(request, maximum) {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maximum) {
    request.resume();
    throw new BodyTooLargeError();
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) {
      request.resume();
      throw new BodyTooLargeError();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function setCookieValues(headers) {
  return headers.getSetCookie?.() || [headers.get('set-cookie')].filter(Boolean);
}

function isAuthenticationResponse(response, origin) {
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

function isTimeout(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError';
}

async function forwardResponse(upstream, response, additionalCookies = []) {
  response.statusCode = upstream.status;
  for (const name of ['content-type', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) response.setHeader(name, value);
  }
  const cookies = [...filterSetCookies(setCookieValues(upstream.headers)), ...additionalCookies];
  if (cookies.length) response.setHeader('set-cookie', cookies);
  if (additionalCookies.length) response.setHeader('cache-control', 'private, no-store');
  response.setHeader('x-content-type-options', 'nosniff');

  if (!upstream.body) {
    response.end();
    return;
  }
  await pipeline(Readable.fromWeb(upstream.body), response);
}

export function createProxyHandler({
  origin,
  session,
  fetchImpl = fetch,
  timeoutMs = 10_000,
  maxBodyBytes = 256 * 1024,
}) {
  const upstreamOrigin = new URL(origin).origin;

  return async function proxyHandler(request, response) {
    let parsed;
    try {
      parsed = parseRequestUrl(request.url);
    } catch {
      sendJson(response, 400, { error: 'Invalid request URL' });
      return;
    }

    if (!parsed) {
      sendJson(response, 404, { error: 'Not found' });
      return;
    }

    const route = matchRoute(request.method, parsed.pathname);
    if (!route) {
      if (isKnownPath(parsed.pathname)) {
        response.setHeader('allow', parsed.pathname === '/cart.js' || PRODUCT_PATH.test(parsed.pathname) || parsed.pathname === '/search/suggest.json'
          ? 'GET'
          : 'POST');
        sendJson(response, 405, { error: 'Method not allowed' });
      } else {
        sendJson(response, 404, { error: 'Not found' });
      }
      return;
    }

    let body;
    try {
      body = request.method === 'POST' ? await boundedBody(request, maxBodyBytes) : undefined;
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJson(response, 413, { error: 'Request body too large' });
      } else {
        sendJson(response, 400, { error: 'Invalid request body' });
      }
      return;
    }

    const sourceHeaders = requestHeaders(request);
    if (request.method === 'POST') {
      const contentType = sourceHeaders.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (!POST_CONTENT_TYPES.has(contentType)) {
        sendJson(response, 415, { error: 'Unsupported content type' });
        return;
      }
    }
    const upstreamUrl = `${upstreamOrigin}${parsed.pathname}${parsed.search}`;
    const clientSession = session.resolveClient?.(sourceHeaders.get('cookie') || '');
    const clientSessionId = clientSession?.id;

    const sendUpstream = async (authCookie) => {
      const headers = buildUpstreamHeaders(sourceHeaders);
      const cookie = mergeCookieHeaders(authCookie, sourceHeaders.get('cookie') || '');
      if (cookie) headers.set('cookie', cookie);
      return fetchImpl(upstreamUrl, {
        method: route.method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    };

    try {
      let upstream = await sendUpstream(await session.getCookie(clientSessionId));
      if (isAuthenticationResponse(upstream, upstreamOrigin)) {
        await upstream.body?.cancel();
        upstream = await sendUpstream(await session.refresh(clientSessionId));
      }
      if (!isAuthenticationResponse(upstream, upstreamOrigin)) {
        session.captureCookies?.(clientSessionId, upstream.headers);
      }
      await forwardResponse(upstream, response, [clientSession?.setCookie].filter(Boolean));
    } catch (error) {
      if (!response.headersSent) {
        sendJson(response, isTimeout(error) ? 504 : 502, {
          error: isTimeout(error) ? 'Upstream request timed out' : 'Upstream request failed',
        });
      } else {
        response.destroy();
      }
    }
  };
}
