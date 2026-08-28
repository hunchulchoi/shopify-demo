import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';

import { createApp, startServer } from '../storefront-api/server.mjs';
import { createStorefrontSession } from '../storefront-api/session.mjs';

const PASSWORD = 'password-fixture-do-not-leak';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeIdleConnections?.();
  });
}

function rawRequest(base, path, options = {}) {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path,
      method: options.method || 'GET',
      headers: options.headers,
    }, async (response) => {
      const body = await requestBody(response);
      resolve({ status: response.statusCode, body, headers: response.headers });
    });
    request.once('error', reject);
    request.end(options.body);
  });
}

async function availablePort() {
  const server = http.createServer();
  await listen(server);
  const { port } = server.address();
  await close(server);
  return port;
}

async function waitForHealthy(url, child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited early with ${child.exitCode}`);
    try {
      const response = await fetch(url);
      if (response.status === 200) return;
    } catch {
      // The child may not have bound the port yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('server did not become healthy');
}

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  response.end(JSON.stringify(value));
}

function createBrowser(base) {
  const cookies = new Map();
  return {
    async request(path, options = {}) {
      const headers = new Headers(options.headers);
      if (cookies.size) headers.set('cookie', [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; '));
      const response = await fetch(`${base}${path}`, { ...options, headers });
      for (const value of response.headers.getSetCookie()) {
        const [pair, ...attributes] = value.split(';');
        const separator = pair.indexOf('=');
        const name = pair.slice(0, separator);
        const cookieValue = pair.slice(separator + 1);
        if (attributes.some((attribute) => /^\s*Max-Age=0\s*$/i.test(attribute))) cookies.delete(name);
        else cookies.set(name, cookieValue);
      }
      return response;
    },
    cookie(name) {
      return cookies.get(name);
    },
  };
}

async function createHarness({
  timeoutMs = 1_000,
  sessionTimeoutMs = 1_000,
  maxBodyBytes = 256 * 1024,
  authenticationCookieName = 'storefront_digest',
  cartStateInAuthenticationCookie = false,
} = {}) {
  const state = {
    authCalls: 0,
    authenticationMutation: 0,
    addAttempts: 0,
    cartItems: new Map(),
    authenticationCookies: new Set(),
    authenticationCartIds: new Map(),
    expireNext: null,
    failNextAdd: false,
    stallNextAuth: false,
    slowNextProduct: false,
    lastSearchUrl: '',
    lastSearchHeaders: {},
  };

  const originServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://origin.test');
    if (url.pathname === '/password' && request.method === 'POST') {
      state.authCalls += 1;
      await requestBody(request);
      if (state.stallNextAuth) {
        state.stallNextAuth = false;
        return;
      }
      const authenticationCookie = `auth-${state.authCalls}`;
      state.authenticationCookies.add(authenticationCookie);
      state.authenticationCartIds.set(authenticationCookie, `auth-cart-${state.authCalls}`);
      response.writeHead(302, {
        location: '/',
        'set-cookie': `${authenticationCookieName}=${authenticationCookie}; Path=/; HttpOnly`,
      });
      response.end();
      return;
    }

    if (state.expireNext === request.method) {
      state.expireNext = null;
      response.writeHead(request.method === 'GET' ? 302 : 401, { location: '/password' });
      response.end();
      return;
    }

    const cookie = request.headers.cookie || '';
    const authenticationCookie = new RegExp(`(?:^|;\\s*)${authenticationCookieName}=([^;]+)`).exec(cookie)?.[1];
    if (!state.authenticationCookies.has(authenticationCookie)) {
      response.writeHead(302, { location: '/password' });
      response.end();
      return;
    }

    if (url.pathname === '/products/ambient-pantry-box.js' && request.method === 'GET') {
      if (state.slowNextProduct) {
        state.slowNextProduct = false;
        setTimeout(() => json(response, 200, { handle: 'ambient-pantry-box' }), 60);
        return;
      }
      json(response, 200, { handle: 'ambient-pantry-box' }, {
        'cache-control': 'public, max-age=60',
        'x-upstream-secret': PASSWORD,
      });
      return;
    }

    if (url.pathname === '/search/suggest.json' && request.method === 'GET') {
      state.lastSearchUrl = request.url;
      state.lastSearchHeaders = { ...request.headers };
      json(response, 200, { query: url.searchParams.get('q') });
      return;
    }

    if (url.pathname === '/cart/add.js' && request.method === 'POST') {
      state.addAttempts += 1;
      if (state.failNextAdd) {
        state.failNextAdd = false;
        request.socket.destroy(new Error(`${PASSWORD}: simulated reset`));
        return;
      }
      const body = await requestBody(request);
      const cartId = /(?:^|;\s*)cart=([^;]+)/.exec(cookie)?.[1]
        || (cartStateInAuthenticationCookie ? state.authenticationCartIds.get(authenticationCookie) : 'cart-one');
      const quantity = request.headers['content-type']?.startsWith('application/json')
        ? JSON.parse(body).quantity
        : Number(new URLSearchParams(body).get('quantity'));
      state.cartItems.set(cartId, (state.cartItems.get(cartId) || 0) + quantity);
      let responseCookies;
      if (cartStateInAuthenticationCookie) {
        const nextAuthenticationCookie = `${authenticationCookie}-m${++state.authenticationMutation}`;
        state.authenticationCookies.delete(authenticationCookie);
        state.authenticationCookies.add(nextAuthenticationCookie);
        state.authenticationCartIds.set(nextAuthenticationCookie, cartId);
        responseCookies = [
          `${authenticationCookieName}=${nextAuthenticationCookie}; Domain=127.0.0.1; Path=/; HttpOnly`,
          'unrelated=drop-me; Path=/',
        ];
      } else {
        responseCookies = [
          `cart=${cartId}; Domain=127.0.0.1; Path=/; HttpOnly`,
          `${authenticationCookieName}=${authenticationCookie}; Domain=127.0.0.1; Path=/; HttpOnly`,
          'unrelated=drop-me; Path=/',
        ];
      }
      json(response, 200, { quantity }, {
        'set-cookie': responseCookies,
      });
      return;
    }

    if (url.pathname === '/cart.js' && request.method === 'GET') {
      const cartId = /(?:^|;\s*)cart=([^;]+)/.exec(cookie)?.[1]
        || (cartStateInAuthenticationCookie ? state.authenticationCartIds.get(authenticationCookie) : undefined);
      json(response, 200, { item_count: state.cartItems.get(cartId) || 0 });
      return;
    }

    if (['/cart/update.js', '/cart/change.js', '/cart/clear.js'].includes(url.pathname) && request.method === 'POST') {
      const cartId = /(?:^|;\s*)cart=([^;]+)/.exec(cookie)?.[1]
        || (cartStateInAuthenticationCookie ? state.authenticationCartIds.get(authenticationCookie) : undefined);
      const input = JSON.parse(await requestBody(request));
      let quantity = 0;
      if (url.pathname === '/cart/update.js') quantity = Number(Object.values(input.updates)[0]);
      if (url.pathname === '/cart/change.js') quantity = Number(input.quantity);
      state.cartItems.set(cartId, quantity);
      json(response, 200, { item_count: quantity });
      return;
    }

    json(response, 404, { error: 'not found' });
  });

  const origin = await listen(originServer);
  const session = createStorefrontSession({ origin, password: PASSWORD, timeoutMs: sessionTimeoutMs });
  const proxyServer = createApp({ origin, session, timeoutMs, maxBodyBytes });
  const proxy = await listen(proxyServer);

  return {
    origin,
    proxy,
    state,
    async close() {
      await close(proxyServer);
      await close(originServer);
    },
  };
}

test('overrides public upstream caching when issuing or refreshing a proxy-session cookie', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  const browser = createBrowser(harness.proxy);

  const response = await browser.request('/products/ambient-pantry-box.js');

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.ok(response.headers.getSetCookie()
    .some((value) => value.startsWith('shopify_demo_proxy_session=')));

  const refreshed = await browser.request('/products/ambient-pantry-box.js');
  assert.equal(refreshed.headers.get('cache-control'), 'private, no-store');
  assert.ok(refreshed.headers.getSetCookie()
    .some((value) => value.startsWith('shopify_demo_proxy_session=')));
});

test('preserves safe upstream caching when no proxy-session cookie is issued', async (t) => {
  const session = {
    authenticate: async () => {},
    getCookie: async () => 'storefront_digest=authenticated',
    refresh: async () => 'storefront_digest=refreshed',
  };
  const fetchImpl = async () => new Response('{"handle":"ambient-pantry-box"}', {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'public, max-age=60',
    },
  });
  const server = createApp({ origin: 'https://origin.example', session, fetchImpl });
  const proxy = await listen(server);
  t.after(() => close(server));

  const response = await fetch(`${proxy}/products/ambient-pantry-box.js`);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(response.headers.getSetCookie().length, 0);
});

test('passes product/search and preserves one client cart', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  const browser = createBrowser(harness.proxy);

  const product = await browser.request('/products/ambient-pantry-box.js');
  assert.equal(product.status, 200);
  assert.equal((await product.json()).handle, 'ambient-pantry-box');
  assert.equal(product.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(product.headers.has('x-upstream-secret'), false);

  const search = await browser.request('/search/suggest.json?q=frozen%20food&resources[type]=product', {
    headers: { accept: 'application/json', authorization: PASSWORD, 'x-shopify-access-token': PASSWORD },
  });
  assert.deepEqual(await search.json(), { query: 'frozen food' });
  assert.equal(harness.state.lastSearchUrl, '/search/suggest.json?q=frozen%20food&resources[type]=product');
  assert.equal(harness.state.lastSearchHeaders.accept, 'application/json');
  assert.equal(harness.state.lastSearchHeaders.authorization, undefined);
  assert.equal(harness.state.lastSearchHeaders['x-shopify-access-token'], undefined);
  assert.doesNotMatch(harness.state.lastSearchHeaders.cookie, /shopify_demo_proxy_session/);

  const add = await browser.request('/cart/add.js', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  assert.equal(add.status, 200);
  const setCookies = add.headers.getSetCookie();
  const cartSetCookie = setCookies.find((value) => value.startsWith('cart='));
  assert.ok(cartSetCookie);
  assert.doesNotMatch(cartSetCookie, /Domain=/i);
  assert.ok(setCookies.some((value) => value.startsWith('shopify_demo_proxy_session=')));
  assert.ok(setCookies.every((value) => !/storefront_digest|unrelated/.test(value)));

  const cart = await browser.request('/cart.js');
  assert.equal((await cart.json()).item_count, 1);
});

test('keeps Shopify essential authentication cookie server-side end to end', async (t) => {
  const harness = await createHarness({ authenticationCookieName: '_shopify_essential' });
  t.after(harness.close);
  const browser = createBrowser(harness.proxy);

  const product = await browser.request('/products/ambient-pantry-box.js');
  assert.equal(product.status, 200);
  assert.equal((await product.json()).handle, 'ambient-pantry-box');

  const add = await browser.request('/cart/add.js', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  assert.equal(add.status, 200);
  const setCookies = add.headers.getSetCookie();
  assert.ok(setCookies.some((value) => value.startsWith('cart=')));
  assert.ok(setCookies.some((value) => value.startsWith('shopify_demo_proxy_session=')));
  assert.ok(setCookies.every((value) => !/_shopify_essential/.test(value)));
});

test('keeps two browser carts isolated in mutable Shopify essential jars', async (t) => {
  const harness = await createHarness({
    authenticationCookieName: '_shopify_essential',
    cartStateInAuthenticationCookie: true,
  });
  t.after(harness.close);
  const firstBrowser = createBrowser(harness.proxy);
  const secondBrowser = createBrowser(harness.proxy);

  const firstAdd = await firstBrowser.request('/cart/add.js', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  const secondAdd = await secondBrowser.request('/cart/add.js', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 2 }),
  });

  assert.equal(firstAdd.status, 200);
  assert.equal(secondAdd.status, 200);
  assert.notEqual(
    firstBrowser.cookie('shopify_demo_proxy_session'),
    secondBrowser.cookie('shopify_demo_proxy_session'),
  );
  assert.ok([...firstAdd.headers.getSetCookie(), ...secondAdd.headers.getSetCookie()]
    .every((value) => !/_shopify_essential/.test(value)));
  assert.match(
    firstAdd.headers.getSetCookie().find((value) => value.startsWith('shopify_demo_proxy_session=')),
    /; HttpOnly; Secure; SameSite=Lax$/,
  );

  const firstCart = await firstBrowser.request('/cart.js');
  const secondCart = await secondBrowser.request('/cart.js');
  assert.equal((await firstCart.json()).item_count, 1);
  assert.equal((await secondCart.json()).item_count, 2);
});

test('forwards the supported cart update, change, and clear mutations', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  const browser = createBrowser(harness.proxy);

  await browser.request('/cart/add.js', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  const headers = { 'content-type': 'application/json' };

  const update = await browser.request('/cart/update.js', {
    method: 'POST', headers, body: JSON.stringify({ updates: { 48022445392009: 3 } }),
  });
  assert.equal(update.status, 200);
  assert.equal((await update.json()).item_count, 3);

  const change = await browser.request('/cart/change.js', {
    method: 'POST', headers, body: JSON.stringify({ id: 48022445392009, quantity: 2 }),
  });
  assert.equal(change.status, 200);
  assert.equal((await change.json()).item_count, 2);

  const clear = await browser.request('/cart/clear.js', {
    method: 'POST', headers, body: '{}',
  });
  assert.equal(clear.status, 200);
  assert.equal((await clear.json()).item_count, 0);
});

test('rejects unknown routes, oversized bodies, encoded paths, and unsupported methods', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);

  assert.equal((await fetch(`${harness.proxy}/admin/api.json`)).status, 404);
  assert.equal((await fetch(`${harness.proxy}/cart.js`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${harness.proxy}/products/%61mbient-pantry-box.js`)).status, 404);
  assert.equal((await fetch(`${harness.proxy}/products/%252e%252e%252fadmin.js`)).status, 404);
  assert.equal((await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'x'.repeat(262145),
  })).status, 413);
  assert.equal(harness.state.addAttempts, 0);
});

test('rejects raw backslash and dot-segment paths before URL normalization', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);

  for (const path of ['/cart\\add.js', '/foo/../cart/add.js', '/foo/%2e%2e/cart/add.js']) {
    const response = await rawRequest(harness.proxy, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"quantity":1}',
    });
    assert.equal(response.status, 404, path);
  }
  assert.equal(harness.state.addAttempts, 0);
});

test('accepts Shopify JSON/form bodies and rejects unsupported content types', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);

  const unsupported = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'id=48022445392009&quantity=1',
  });
  assert.equal(unsupported.status, 415);
  assert.equal(harness.state.addAttempts, 0);

  const form = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: 'id=48022445392009&quantity=1',
  });
  assert.equal(form.status, 200);
  assert.equal(harness.state.addAttempts, 1);
});

test('refreshes authentication once after explicit GET and POST authentication responses', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  const browser = createBrowser(harness.proxy);

  assert.equal((await browser.request('/products/ambient-pantry-box.js')).status, 200);
  assert.equal(harness.state.authCalls, 1);

  harness.state.expireNext = 'GET';
  const product = await browser.request('/products/ambient-pantry-box.js');
  assert.equal(product.status, 200);
  assert.equal(harness.state.authCalls, 2);

  harness.state.expireNext = 'POST';
  const add = await browser.request('/cart/add.js', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'id=48022445392009&quantity=2',
  });
  assert.equal(add.status, 200);
  assert.equal(harness.state.authCalls, 3);
  assert.equal(harness.state.addAttempts, 1);
});

test('finishes authentication-response body cleanup before refreshing', async (t) => {
  const events = [];
  let calls = 0;
  const session = {
    authenticate: async () => {},
    getCookie: async () => 'storefront_digest=old',
    refresh: async () => {
      events.push('refresh');
      return 'storefront_digest=new';
    },
  };
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(new ReadableStream({
        cancel() {
          events.push('cancel-start');
          return new Promise((resolve) => setTimeout(() => {
            events.push('cancel-end');
            resolve();
          }, 10));
        },
      }), { status: 401 });
    }
    return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
  };
  const server = createApp({ origin: 'https://origin.example', session, fetchImpl });
  const proxy = await listen(server);
  t.after(() => close(server));

  const response = await fetch(`${proxy}/products/ambient-pantry-box.js`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(events, ['cancel-start', 'cancel-end', 'refresh']);
});

test('does not retry an ambiguous cart mutation network failure or expose error details', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  await fetch(`${harness.proxy}/products/ambient-pantry-box.js`);

  harness.state.failNextAdd = true;
  const response = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1, note: PASSWORD }),
  });
  const body = await response.text();
  assert.equal(response.status, 502);
  assert.equal(harness.state.addAttempts, 1);
  assert.doesNotMatch(body, new RegExp(PASSWORD));
  assert.deepEqual(JSON.parse(body), { error: 'Upstream request failed' });
});

test('returns a generic 504 response when the upstream times out', async (t) => {
  const harness = await createHarness({ timeoutMs: 10 });
  t.after(harness.close);
  await fetch(`${harness.proxy}/cart.js`);

  harness.state.slowNextProduct = true;
  const response = await fetch(`${harness.proxy}/products/ambient-pantry-box.js`);
  const body = await response.text();
  assert.equal(response.status, 504);
  assert.deepEqual(JSON.parse(body), { error: 'Upstream request timed out' });
  assert.doesNotMatch(body, new RegExp(PASSWORD));
});

test('returns a generic 504 when password-session refresh times out', async (t) => {
  const harness = await createHarness({ sessionTimeoutMs: 100 });
  t.after(harness.close);
  const browser = createBrowser(harness.proxy);
  assert.equal((await browser.request('/products/ambient-pantry-box.js')).status, 200);

  harness.state.expireNext = 'GET';
  harness.state.stallNextAuth = true;
  const response = await browser.request('/products/ambient-pantry-box.js');
  const body = await response.text();

  assert.equal(response.status, 504);
  assert.deepEqual(JSON.parse(body), { error: 'Upstream request timed out' });
  assert.doesNotMatch(body, new RegExp(PASSWORD));
});

test('health is ready only after authentication succeeds', async (t) => {
  let releaseAuthentication;
  const session = {
    authenticate: () => new Promise((resolve) => { releaseAuthentication = resolve; }),
    getCookie: async () => '',
    refresh: async () => '',
  };
  const server = createApp({ origin: 'http://127.0.0.1:1', session });
  const proxy = await listen(server);
  t.after(() => close(server));

  assert.equal((await fetch(`${proxy}/healthz`)).status, 503);
  releaseAuthentication();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await fetch(`${proxy}/healthz`)).status, 200);
});

test('returns generic errors when authentication itself fails', async (t) => {
  const session = {
    authenticate: async () => { throw new Error(PASSWORD); },
    getCookie: async () => { throw new Error(PASSWORD); },
    refresh: async () => { throw new Error(PASSWORD); },
  };
  const server = createApp({ origin: 'https://origin.example', session });
  const proxy = await listen(server);
  t.after(() => close(server));

  const response = await fetch(`${proxy}/products/ambient-pantry-box.js`);
  const body = await response.text();
  assert.equal(response.status, 502);
  assert.deepEqual(JSON.parse(body), { error: 'Upstream request failed' });
  assert.doesNotMatch(body, new RegExp(PASSWORD));
});

test('startServer rejects missing credentials and invalid ports before binding', async () => {
  await assert.rejects(() => startServer({}), /Required storefront environment/);
  await assert.rejects(() => startServer({
    SHOPIFY_STOREFRONT_ORIGIN: 'https://origin.example',
    SHOPIFY_FLAG_STORE_PASSWORD: PASSWORD,
    STOREFRONT_API_PORT: 'not-a-port',
  }), /Invalid storefront API port/);
  await assert.rejects(() => startServer({
    SHOPIFY_STOREFRONT_ORIGIN: 'https://origin.example',
    SHOPIFY_FLAG_STORE_PASSWORD: PASSWORD,
    STOREFRONT_API_AUTH_TIMEOUT_MS: '0',
  }), /Invalid storefront authentication timeout/);
});

test('startServer bounds stalled password authentication before binding', async (t) => {
  const originServer = http.createServer(async (request) => {
    await requestBody(request);
  });
  const origin = await listen(originServer);
  t.after(async () => {
    originServer.closeAllConnections?.();
    await close(originServer);
  });
  const port = await availablePort();
  const start = startServer({
    SHOPIFY_STOREFRONT_ORIGIN: origin,
    SHOPIFY_FLAG_STORE_PASSWORD: PASSWORD,
    STOREFRONT_API_HOST: '127.0.0.1',
    STOREFRONT_API_PORT: String(port),
    STOREFRONT_API_AUTH_TIMEOUT_MS: '10',
  });
  const deadline = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('test deadline exceeded')), 200);
  });

  await assert.rejects(Promise.race([start, deadline]), /authentication timed out/);
});

test('the server entrypoint authenticates, becomes healthy, and exits cleanly on SIGTERM', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  const port = await availablePort();
  const child = spawn(process.execPath, ['storefront-api/server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      SHOPIFY_STOREFRONT_ORIGIN: harness.origin,
      SHOPIFY_FLAG_STORE_PASSWORD: PASSWORD,
      STOREFRONT_API_HOST: '127.0.0.1',
      STOREFRONT_API_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });

  await waitForHealthy(`http://127.0.0.1:${port}/healthz`, child);
  child.kill('SIGTERM');
  const [code, signal] = await new Promise((resolve) => child.once('exit', (...args) => resolve(args)));
  assert.equal(code, 0);
  assert.equal(signal, null);
  assert.doesNotMatch(Buffer.concat(output).toString(), new RegExp(PASSWORD));
});
