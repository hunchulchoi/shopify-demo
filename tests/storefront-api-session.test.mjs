import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorefrontSession } from '../storefront-api/session.mjs';

test('authenticates with a password form and retains only the upstream password-session cookie', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response('', {
      status: 302,
      headers: [
        ['set-cookie', 'storefront_digest=ok; Path=/; HttpOnly'],
        ['set-cookie', 'cart=cart-id; Path=/'],
        ['set-cookie', 'cart_currency=USD; Path=/'],
        ['set-cookie', 'localization=US; Path=/'],
        ['set-cookie', 'unrelated=value; Path=/'],
      ],
    });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  assert.equal(await session.getCookie(), 'storefront_digest=ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://shop.test/password');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(calls[0].init.body.toString(), 'password=pw');
});

test('accepts Shopify essential cookie as the current password session', async () => {
  const fetchImpl = async () => new Response('', {
    status: 302,
    headers: { 'set-cookie': '_shopify_essential=current-session; Path=/; HttpOnly' },
  });
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  assert.equal(await session.getCookie(), '_shopify_essential=current-session');
});

test('coalesces concurrent authentication and rejects an absent password-session cookie', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response('', { status: 302, headers: { 'set-cookie': 'cart=cart-id; Path=/' } });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  await assert.rejects(() => Promise.all([session.getCookie(), session.getCookie()]), /authentication cookie/);
  assert.equal(calls, 1);
});

test('refresh replaces the cached password-session cookie', async () => {
  const values = ['storefront_digest=first; Path=/', 'storefront_digest=second; Path=/'];
  const fetchImpl = async () => new Response('', { status: 302, headers: { 'set-cookie': values.shift() } });
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  assert.equal(await session.getCookie(), 'storefront_digest=first');
  assert.equal(await session.refresh(), 'storefront_digest=second');
});

test('rejects a password-session cookie issued without a redirect response', async () => {
  const fetchImpl = async () => new Response('', { status: 200, headers: { 'set-cookie': 'storefront_digest=ok; Path=/' } });
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });

  await assert.rejects(() => session.getCookie(), /authentication cookie/);
});
