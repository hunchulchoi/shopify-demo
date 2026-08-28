const AUTHENTICATION_COOKIE_NAMES = new Set(['storefront_digest', '_shopify_essential']);
const EXCLUDED_COOKIE_NAMES = new Set(['cart', 'cart_currency', 'localization']);

function authenticationCookies(headers) {
  const values = headers.getSetCookie?.() || [headers.get('set-cookie')].filter(Boolean);
  return values
    .map((value) => value.split(';', 1)[0])
    .filter((value) => {
      const name = value.split('=', 1)[0];
      return AUTHENTICATION_COOKIE_NAMES.has(name) && !EXCLUDED_COOKIE_NAMES.has(name);
    });
}

export function createStorefrontSession({ origin, password, fetchImpl = fetch }) {
  if (!origin || !password) throw new Error('Storefront origin and password are required');

  let cookie = '';
  let pending;

  async function authenticate() {
    if (cookie) return;

    pending ||= (async () => {
      const response = await fetchImpl(`${origin}/password`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password }),
      });
      const nextCookie = authenticationCookies(response.headers).join('; ');
      if (response.status < 300 || response.status >= 400 || !nextCookie) {
        throw new Error('Shopify storefront authentication cookie was not issued');
      }
      cookie = nextCookie;
    })();

    try {
      await pending;
    } finally {
      pending = undefined;
    }
  }

  return {
    authenticate,
    async getCookie() {
      await authenticate();
      return cookie;
    },
    async refresh() {
      cookie = '';
      await authenticate();
      return cookie;
    },
  };
}
