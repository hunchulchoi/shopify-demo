const PRODUCT = /^\/products\/[a-z0-9][a-z0-9-]*\.js$/;
const ROUTES = new Map([
  ['GET /search/suggest.json', 'search'], ['GET /cart.js', 'cart-read'],
  ['POST /cart/add.js', 'cart-write'], ['POST /cart/change.js', 'cart-write'],
  ['POST /cart/update.js', 'cart-write'], ['POST /cart/clear.js', 'cart-write'],
]);
const CLIENT_COOKIES = new Set(['cart', 'cart_currency', 'localization']);
const RESPONSE_COOKIES = new Set(['cart', 'cart_currency', 'localization']);

export function matchRoute(method, pathname) {
  if (method === 'GET' && PRODUCT.test(pathname)) return { kind: 'product', method, pathname };
  const kind = ROUTES.get(`${method} ${pathname}`);
  return kind ? { kind, method, pathname } : null;
}

export function buildUpstreamHeaders(source) {
  const output = new Headers();
  for (const name of ['accept', 'accept-language', 'content-type', 'user-agent']) {
    const value = source.get(name);
    if (value) output.set(name, value);
  }
  return output;
}

export function mergeCookieHeaders(authCookie, clientCookie = '') {
  const safe = clientCookie.split(';').map((part) => part.trim()).filter((part) => CLIENT_COOKIES.has(part.split('=', 1)[0]));
  return [authCookie, ...safe].filter(Boolean).join('; ');
}

export function filterSetCookies(values) {
  return values.filter((value) => RESPONSE_COOKIES.has(value.split('=', 1)[0])).map((value) => value.replace(/;\s*Domain=[^;]+/i, ''));
}
