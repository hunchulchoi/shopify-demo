import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorefrontSession } from '../storefront-api/session.mjs';

function passwordRedirect(cookie, location = '/') {
  return new Response(null, {
    status: 302,
    headers: [
      ['location', location],
      ...[].concat(cookie || []).map((value) => ['set-cookie', value]),
    ],
  });
}

test('authenticates with a password form and validates the candidate jar on a protected endpoint', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/password')) {
      return passwordRedirect([
        'storefront_digest=ok; Path=/; HttpOnly',
        'cart=cart-id; Path=/',
        'cart_currency=USD; Path=/',
        'localization=US; Path=/',
        'unrelated=value; Path=/',
      ]);
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  assert.equal(await session.getCookie(), 'storefront_digest=ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://shop.test/password');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(calls[0].init.body.toString(), 'password=pw');
  assert.equal(calls[1].url, 'https://shop.test/cart.js');
  assert.equal(calls[1].init.method, 'GET');
  assert.equal(calls[1].init.redirect, 'manual');
  assert.equal(calls[1].init.headers.cookie, 'storefront_digest=ok');
  assert.ok(calls.every(({ init }) => init.signal instanceof AbortSignal));
});

test('keeps a validated Shopify essential cookie as mutable server-side session state', async () => {
  let call = 0;
  const fetchImpl = async () => {
    call += 1;
    if (call === 1) return passwordRedirect('_shopify_essential=candidate; Path=/; HttpOnly');
    return new Response('{}', {
      status: 200,
      headers: { 'set-cookie': '_shopify_essential=validated; Path=/; HttpOnly' },
    });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  assert.equal(await session.getCookie(), '_shopify_essential=validated');
});

test('rejects a wrong password redirect even when Shopify issues an essential cookie', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return passwordRedirect('_shopify_essential=wrong-password-state; Path=/; HttpOnly', '/password');
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'wrong', fetchImpl });

  await assert.rejects(() => session.getCookie(), /authentication cookie/);
  assert.equal(calls, 1);
});

test('rejects a candidate cookie that the protected validation request sends back to password', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return passwordRedirect('storefront_digest=unproven; Path=/');
    return new Response(null, { status: 302, headers: { location: '/password' } });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  await assert.rejects(() => session.getCookie(), /validation failed/);
  assert.equal(calls, 2);
});

test('coalesces concurrent authentication and rejects an absent password-session cookie', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return passwordRedirect('cart=cart-id; Path=/');
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  await assert.rejects(() => Promise.all([session.getCookie(), session.getCookie()]), /authentication cookie/);
  assert.equal(calls, 1);
});

test('refresh replaces the cached password-session cookie after revalidation', async () => {
  let authentication = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/password')) {
      authentication += 1;
      return passwordRedirect(`storefront_digest=session-${authentication}; Path=/`);
    }
    return new Response('{}', { status: 200 });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  assert.equal(await session.getCookie(), 'storefront_digest=session-1');
  assert.equal(await session.refresh(), 'storefront_digest=session-2');
});

test('rejects a password-session cookie issued without a redirect response', async () => {
  const fetchImpl = async () => new Response('', { status: 200, headers: { 'set-cookie': 'storefront_digest=ok; Path=/' } });
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  await assert.rejects(() => session.getCookie(), /authentication cookie/);
});

test('bounds password authentication even when the fetch implementation never settles', async () => {
  const fetchImpl = async () => new Promise(() => {});
  const session = createStorefrontSession({
    origin: 'https://shop.test',
    password: 'pw',
    fetchImpl,
    timeoutMs: 10,
  });
  const deadline = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('test deadline exceeded')), 150);
  });

  await assert.rejects(Promise.race([session.authenticate(), deadline]), /authentication timed out/);
});

test('expires idle client jars and evicts the least-recently-used jar at capacity', () => {
  let currentTime = 1_000;
  const ids = ['client-a', 'client-b', 'client-c', 'client-d', 'client-e'];
  const session = createStorefrontSession({
    origin: 'https://shop.test',
    password: 'pw',
    fetchImpl: async () => { throw new Error('authentication is not part of this test'); },
    clientSessionTtlMs: 100,
    maxClientSessions: 2,
    now: () => currentTime,
    createId: () => ids.shift(),
  });

  const first = session.resolveClient('');
  const second = session.resolveClient('');
  currentTime += 10;
  assert.equal(session.resolveClient(`shopify_demo_proxy_session=${first.id}`).id, first.id);

  const third = session.resolveClient('');
  assert.equal(third.id, 'client-c');
  assert.equal(session.resolveClient(`shopify_demo_proxy_session=${second.id}`).id, 'client-d');

  currentTime += 101;
  assert.equal(session.resolveClient(`shopify_demo_proxy_session=${first.id}`).id, 'client-e');
});
