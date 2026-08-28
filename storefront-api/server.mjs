import http from 'node:http';
import { pathToFileURL } from 'node:url';

import { createProxyHandler } from './proxy.mjs';
import { createStorefrontSession } from './session.mjs';

function healthResponse(response, ready) {
  response.writeHead(ready ? 200 : 503, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify({ status: ready ? 'ok' : 'unavailable' }));
}

export function createApp(options) {
  const { session } = options;
  const proxyHandler = createProxyHandler(options);
  let ready = false;

  Promise.resolve()
    .then(() => session.authenticate())
    .then(() => { ready = true; })
    .catch(() => { ready = false; });

  return http.createServer(async (request, response) => {
    let pathname;
    try {
      pathname = new URL(request.url, 'http://proxy.invalid').pathname;
    } catch {
      pathname = '';
    }
    if (request.method === 'GET' && pathname === '/healthz') {
      healthResponse(response, ready);
      return;
    }
    await proxyHandler(request, response);
  });
}

function environmentConfig(environment) {
  const rawOrigin = environment.SHOPIFY_STOREFRONT_ORIGIN?.trim();
  const password = environment.SHOPIFY_FLAG_STORE_PASSWORD;
  if (!rawOrigin || !password) throw new Error('Required storefront environment is missing');

  const originUrl = new URL(rawOrigin);
  if (!['http:', 'https:'].includes(originUrl.protocol)) throw new Error('Storefront origin must use HTTP');

  const host = environment.STOREFRONT_API_HOST?.trim() || '127.0.0.1';
  const port = Number(environment.STOREFRONT_API_PORT || 4180);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid storefront API port');
  const authTimeoutMs = Number(environment.STOREFRONT_API_AUTH_TIMEOUT_MS || 10_000);
  if (!Number.isInteger(authTimeoutMs) || authTimeoutMs < 1) throw new Error('Invalid storefront authentication timeout');
  return { origin: originUrl.origin, password, host, port, authTimeoutMs };
}

export async function startServer(environment = process.env) {
  const { origin, password, host, port, authTimeoutMs } = environmentConfig(environment);
  const session = createStorefrontSession({ origin, password, timeoutMs: authTimeoutMs });
  await session.authenticate();
  const server = createApp({ origin, session });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      process.off('SIGTERM', shutdown);
      process.off('SIGINT', shutdown);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

const entrypoint = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (entrypoint) {
  startServer().catch(() => {
    console.error('Storefront API failed to start');
    process.exitCode = 1;
  });
}
