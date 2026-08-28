import test from 'node:test';
import assert from 'node:assert/strict';
import { matchRoute, buildUpstreamHeaders, mergeCookieHeaders, filterSetCookies } from '../storefront-api/policy.mjs';

test('allows only declared Ajax routes and methods', () => {
  assert.equal(matchRoute('GET', '/products/ambient-pantry-box.js').kind, 'product');
  assert.equal(matchRoute('GET', '/search/suggest.json').kind, 'search');
  assert.equal(matchRoute('GET', '/cart.js').kind, 'cart-read');
  assert.equal(matchRoute('POST', '/cart/add.js').kind, 'cart-write');
  assert.equal(matchRoute('GET', '/admin/api.json'), null);
  assert.equal(matchRoute('POST', '/products/ambient-pantry-box.js'), null);
  assert.equal(matchRoute('GET', '/products/../admin.js'), null);
});

test('drops secrets and keeps supported representation headers', () => {
  const headers = buildUpstreamHeaders(new Headers({
    accept: 'application/json', 'content-type': 'application/json', authorization: 'secret', host: 'evil.test',
  }));
  assert.equal(headers.get('accept'), 'application/json');
  assert.equal(headers.get('content-type'), 'application/json');
  assert.equal(headers.has('authorization'), false);
  assert.equal(headers.has('host'), false);
});

test('keeps auth server-side and forwards only client cart cookies', () => {
  assert.equal(mergeCookieHeaders('storefront_digest=server', 'cart=abc; cart_currency=USD; bad=x'), 'storefront_digest=server; cart=abc; cart_currency=USD');
  assert.deepEqual(filterSetCookies([
    'cart=next; Path=/; Secure',
    'storefront_digest=secret; Domain=.myshopify.com; Path=/',
  ]), ['cart=next; Path=/; Secure']);
});
