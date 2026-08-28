import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { createApp } from '../storefront-api/server.mjs';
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

async function requestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

function json(response, status, value, headers = {}) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  response.end(JSON.stringify(value));
}

async function createHarness({ timeoutMs = 100, maxBodyBytes = 256 * 1024 } = {}) {
  const state = {
    authCalls: 0,
    addAttempts: 0,
    cartItems: new Map(),
    expireNext: null,
    failNextAdd: false,
    slowNextProduct: false,
    lastSearchUrl: '',
    lastSearchHeaders: {},
  };

  const originServer = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://origin.test');
    if (url.pathname === '/password' && request.method === 'POST') {
      state.authCalls += 1;
      await requestBody(request);
      response.writeHead(302, {
        location: '/',
        'set-cookie': `storefront_digest=auth-${state.authCalls}; Path=/; HttpOnly`,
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
    if (!cookie.includes(`storefront_digest=auth-${state.authCalls}`)) {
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
      const cartId = /(?:^|;\s*)cart=([^;]+)/.exec(cookie)?.[1] || 'cart-one';
      const quantity = request.headers['content-type']?.startsWith('application/json')
        ? JSON.parse(body).quantity
        : Number(new URLSearchParams(body).get('quantity'));
      state.cartItems.set(cartId, (state.cartItems.get(cartId) || 0) + quantity);
      json(response, 200, { quantity }, {
        'set-cookie': [
          `cart=${cartId}; Domain=127.0.0.1; Path=/; HttpOnly`,
          `storefront_digest=auth-${state.authCalls}; Domain=127.0.0.1; Path=/; HttpOnly`,
          'unrelated=drop-me; Path=/',
        ],
      });
      return;
    }

    if (url.pathname === '/cart.js' && request.method === 'GET') {
      const cartId = /(?:^|;\s*)cart=([^;]+)/.exec(cookie)?.[1];
      json(response, 200, { item_count: state.cartItems.get(cartId) || 0 });
      return;
    }

    if (['/cart/update.js', '/cart/change.js', '/cart/clear.js'].includes(url.pathname) && request.method === 'POST') {
      const cartId = /(?:^|;\s*)cart=([^;]+)/.exec(cookie)?.[1];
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
  const session = createStorefrontSession({ origin, password: PASSWORD });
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

test('passes product/search and preserves one client cart', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);

  const product = await fetch(`${harness.proxy}/products/ambient-pantry-box.js`);
  assert.equal(product.status, 200);
  assert.equal((await product.json()).handle, 'ambient-pantry-box');
  assert.equal(product.headers.get('cache-control'), 'public, max-age=60');
  assert.equal(product.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(product.headers.has('x-upstream-secret'), false);

  const search = await fetch(`${harness.proxy}/search/suggest.json?q=frozen%20food&resources[type]=product`, {
    headers: { accept: 'application/json', authorization: PASSWORD, 'x-shopify-access-token': PASSWORD },
  });
  assert.deepEqual(await search.json(), { query: 'frozen food' });
  assert.equal(harness.state.lastSearchUrl, '/search/suggest.json?q=frozen%20food&resources[type]=product');
  assert.equal(harness.state.lastSearchHeaders.accept, 'application/json');
  assert.equal(harness.state.lastSearchHeaders.authorization, undefined);
  assert.equal(harness.state.lastSearchHeaders['x-shopify-access-token'], undefined);

  const add = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  assert.equal(add.status, 200);
  const setCookies = add.headers.getSetCookie();
  assert.equal(setCookies.length, 1);
  assert.doesNotMatch(setCookies[0], /Domain=/i);
  assert.doesNotMatch(setCookies[0], /storefront_digest/);
  assert.doesNotMatch(setCookies[0], /unrelated/);

  const cartCookie = setCookies[0].split(';', 1)[0];
  const cart = await fetch(`${harness.proxy}/cart.js`, { headers: { cookie: cartCookie } });
  assert.equal((await cart.json()).item_count, 1);
});

test('forwards the supported cart update, change, and clear mutations', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);

  const add = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  const cartCookie = add.headers.getSetCookie()[0].split(';', 1)[0];
  const headers = { 'content-type': 'application/json', cookie: cartCookie };

  const update = await fetch(`${harness.proxy}/cart/update.js`, {
    method: 'POST', headers, body: JSON.stringify({ updates: { 48022445392009: 3 } }),
  });
  assert.equal(update.status, 200);
  assert.equal((await update.json()).item_count, 3);

  const change = await fetch(`${harness.proxy}/cart/change.js`, {
    method: 'POST', headers, body: JSON.stringify({ id: 48022445392009, quantity: 2 }),
  });
  assert.equal(change.status, 200);
  assert.equal((await change.json()).item_count, 2);

  const clear = await fetch(`${harness.proxy}/cart/clear.js`, {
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

  assert.equal((await fetch(`${harness.proxy}/products/ambient-pantry-box.js`)).status, 200);
  assert.equal(harness.state.authCalls, 1);

  harness.state.expireNext = 'GET';
  const product = await fetch(`${harness.proxy}/products/ambient-pantry-box.js`);
  assert.equal(product.status, 200);
  assert.equal(harness.state.authCalls, 2);

  harness.state.expireNext = 'POST';
  const add = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'id=48022445392009&quantity=2',
  });
  assert.equal(add.status, 200);
  assert.equal(harness.state.authCalls, 3);
  assert.equal(harness.state.addAttempts, 1);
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
