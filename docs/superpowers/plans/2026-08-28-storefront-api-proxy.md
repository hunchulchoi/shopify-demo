# Storefront API Proxy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Shopify product JSON, predictive search, and Cart Ajax APIs work through `shopify-demo.devfor.link` without exposing storefront credentials.

**Architecture:** A small Node HTTP service validates a fixed Ajax route set, authenticates server-side to the password-protected Shopify origin, and forwards safe requests and cart cookies. A high-priority Traefik router sends only those Ajax routes to the service; normal theme and `/jest/` routes stay unchanged.

**Tech Stack:** Node.js 22 built-in HTTP/fetch APIs, `node:test`, Docker Compose, Traefik v3 labels, shell/curl smoke tests.

**Spec:** `docs/superpowers/specs/2026-08-28-storefront-api-proxy-design.md`

## Global Constraints

- Never modify, push to, or publish the live `Horizon` theme `#156516974729`.
- Upstream host is `us-food-shipping-dev.myshopify.com`; public host is `shopify-demo.devfor.link`.
- Storefront password comes only from `SHOPIFY_FLAG_STORE_PASSWORD`; fail startup when empty.
- Accept only the Ajax paths and methods listed in the spec; reject every other path.
- Maximum request body is exactly 256 KiB.
- Never log or return passwords, authentication-cookie values, authorization headers, or request bodies.
- Checkout stays authoritative; this plan does not change Shopify shipping settings.
- Run `npm run theme:check` after theme-adjacent repository changes even though no theme file is expected to change.
- This plan implements the API-proxy subsystem only. Shipping parity audit receives its own implementation plan after public API verification.

## File Structure

- Create `storefront-api/policy.mjs`: pure path, method, header, and cookie policy.
- Create `storefront-api/session.mjs`: password authentication and in-memory upstream session.
- Create `storefront-api/proxy.mjs`: one-request upstream forwarding with bounded bodies and safe response copying.
- Create `storefront-api/server.mjs`: HTTP server, readiness endpoint, dependency wiring, and shutdown.
- Create `Dockerfile.storefront-api`: minimal runtime image containing only the proxy files.
- Create `tests/storefront-api-policy.test.mjs`: pure policy regression tests.
- Create `tests/storefront-api-session.test.mjs`: fake-origin authentication and refresh tests.
- Create `tests/storefront-api-proxy.test.mjs`: real local HTTP integration tests against a fake Shopify origin.
- Create `tests/storefront-api-compose.test.mjs`: static Docker/Traefik security contract tests.
- Create `tests/storefront-api-smoke.sh`: deployed public-domain product/search/cart flow.
- Modify `compose.yaml`: add the service, health check, network, and precise routers.
- Modify `package.json`: add focused proxy and smoke scripts.
- Modify `README.md`: document API routes, startup requirement, verification, and rollback.

---

### Task 1: Route, Header, and Cookie Policy

**Files:**
- Create: `storefront-api/policy.mjs`
- Create: `tests/storefront-api-policy.test.mjs`

**Interfaces:**
- Produces: `matchRoute(method, pathname) -> { kind, method, pathname } | null`
- Produces: `buildUpstreamHeaders(requestHeaders) -> Headers`
- Produces: `mergeCookieHeaders(authCookie, clientCookie) -> string`
- Produces: `filterSetCookies(values) -> string[]`

- [ ] **Step 1: Write failing policy tests**

```js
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
```

- [ ] **Step 2: Run policy tests and verify RED**

Run: `node --test tests/storefront-api-policy.test.mjs`

Expected: FAIL because `storefront-api/policy.mjs` does not exist.

- [ ] **Step 3: Implement the pure policy**

```js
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
```

- [ ] **Step 4: Run policy and existing tests**

Run: `node --test tests/storefront-api-policy.test.mjs && npm test`

Expected: all PASS.

- [ ] **Step 5: Commit Task 1**

```bash
git add storefront-api/policy.mjs tests/storefront-api-policy.test.mjs
git commit -m "feat: define storefront API proxy policy"
```

### Task 2: Storefront Password Session

**Files:**
- Create: `storefront-api/session.mjs`
- Create: `tests/storefront-api-session.test.mjs`

**Interfaces:**
- Consumes: a `fetchImpl(url, init)` compatible with global `fetch`
- Produces: `createStorefrontSession({ origin, password, fetchImpl })`
- Session methods: `authenticate() -> Promise<void>`, `getCookie() -> Promise<string>`, `refresh() -> Promise<string>`

- [ ] **Step 1: Write fake-origin session tests**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorefrontSession } from '../storefront-api/session.mjs';

test('authenticates with a form body and stores cookies without logging credentials', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response('', { status: 302, headers: { 'set-cookie': 'storefront_digest=ok; Path=/; HttpOnly' } });
  };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });
  assert.equal(await session.getCookie(), 'storefront_digest=ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.body.toString(), 'password=pw');
});

test('coalesces concurrent authentication and rejects missing cookies', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response('', { status: 302 }); };
  const session = createStorefrontSession({ origin: 'https://shop.test', password: 'pw', fetchImpl });
  await assert.rejects(() => Promise.all([session.getCookie(), session.getCookie()]), /authentication cookie/);
  assert.equal(calls, 1);
});
```

- [ ] **Step 2: Run session tests and verify RED**

Run: `node --test tests/storefront-api-session.test.mjs`

Expected: FAIL because the session module does not exist.

- [ ] **Step 3: Implement password authentication**

Implement `createStorefrontSession` with a private cookie string and one in-flight authentication promise. POST `URLSearchParams({ password })` to `${origin}/password`, use `redirect: 'manual'`, extract only upstream authentication cookies, require a 3xx response and at least one authentication cookie, then clear the in-flight promise in `finally`. `refresh()` clears the cached cookie before calling `authenticate()`.

```js
export function createStorefrontSession({ origin, password, fetchImpl = fetch }) {
  if (!origin || !password) throw new Error('Storefront origin and password are required');
  let cookie = '';
  let pending;
  async function authenticate() {
    if (cookie) return;
    pending ||= (async () => {
      const response = await fetchImpl(`${origin}/password`, {
        method: 'POST', redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password }),
      });
      const values = response.headers.getSetCookie?.() || [response.headers.get('set-cookie')].filter(Boolean);
      cookie = values.map((value) => value.split(';', 1)[0]).join('; ');
      if (response.status < 300 || response.status >= 400 || !cookie) throw new Error('Shopify storefront authentication cookie was not issued');
    })();
    try { await pending; } finally { pending = undefined; }
  }
  return {
    authenticate,
    async getCookie() { await authenticate(); return cookie; },
    async refresh() { cookie = ''; await authenticate(); return cookie; },
  };
}
```

- [ ] **Step 4: Run session, policy, and existing tests**

Run: `node --test tests/storefront-api-session.test.mjs tests/storefront-api-policy.test.mjs && npm test`

Expected: all PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add storefront-api/session.mjs tests/storefront-api-session.test.mjs
git commit -m "feat: authenticate storefront proxy sessions"
```

### Task 3: HTTP Proxy and Cart Persistence

**Files:**
- Create: `storefront-api/proxy.mjs`
- Create: `storefront-api/server.mjs`
- Create: `tests/storefront-api-proxy.test.mjs`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 1 policy and Task 2 session
- Produces: `createProxyHandler({ origin, session, fetchImpl, timeoutMs, maxBodyBytes }) -> async (req, res)`
- Produces: `createApp(options) -> http.Server`
- Adds script: `test:proxy` runs all `tests/storefront-api-*.test.mjs`

- [ ] **Step 1: Write real HTTP integration tests**

Create one fake Shopify `http.Server` that implements `/password`, product JSON, search JSON, and cart endpoints. Assert:

```js
test('passes product/search and preserves one client cart', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  const product = await fetch(`${harness.proxy}/products/ambient-pantry-box.js`);
  assert.equal(product.status, 200);
  assert.equal((await product.json()).handle, 'ambient-pantry-box');

  const add = await fetch(`${harness.proxy}/cart/add.js`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 48022445392009, quantity: 1 }),
  });
  const cartCookie = add.headers.getSetCookie()[0].split(';', 1)[0];
  const cart = await fetch(`${harness.proxy}/cart.js`, { headers: { cookie: cartCookie } });
  assert.equal((await cart.json()).item_count, 1);
  assert.doesNotMatch(add.headers.get('set-cookie'), /storefront_digest/);
});

test('rejects unknown routes, oversized bodies, and unsupported methods', async (t) => {
  const harness = await createHarness();
  t.after(harness.close);
  assert.equal((await fetch(`${harness.proxy}/admin/api.json`)).status, 404);
  assert.equal((await fetch(`${harness.proxy}/cart.js`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${harness.proxy}/cart/add.js`, { method: 'POST', body: 'x'.repeat(262145) })).status, 413);
});
```

Also test: query preservation, safe content types, one authentication refresh on `/password` redirect, no retry after an ambiguous POST network failure, timeout `504`, and generic error bodies without secrets.

- [ ] **Step 2: Run integration tests and verify RED**

Run: `node --test tests/storefront-api-proxy.test.mjs`

Expected: FAIL because proxy/server modules do not exist.

- [ ] **Step 3: Implement bounded streaming proxy**

`proxy.mjs` must validate the decoded URL once, collect at most `maxBodyBytes`, construct the upstream URL from the fixed origin plus pathname/query, set the merged cookie, and use `AbortSignal.timeout(timeoutMs)`. Copy only `content-type`, `cache-control`, and allowed `Set-Cookie` values; set `X-Content-Type-Options: nosniff`.

For a GET response that is `401` or redirects to `/password`, refresh the session and retry once. For POST, refresh only when Shopify returned an explicit authentication response before processing; never retry a thrown network/timeout error.

`server.mjs` must expose `GET /healthz` as `200` only after `session.authenticate()` succeeds, otherwise pass requests to the proxy handler. Bind `STOREFRONT_API_HOST` default `127.0.0.1` and port default `4180`. Validate required environment at startup and install `SIGTERM`/`SIGINT` graceful shutdown.

- [ ] **Step 4: Add the focused test script**

```json
"test:proxy": "node --test tests/storefront-api-*.test.mjs"
```

- [ ] **Step 5: Run proxy and full tests**

Run: `npm run test:proxy && npm test && npm run test:jest`

Expected: all PASS; error responses contain no password fixture.

- [ ] **Step 6: Commit Task 3**

```bash
git add storefront-api/proxy.mjs storefront-api/server.mjs tests/storefront-api-proxy.test.mjs package.json package-lock.json
git commit -m "feat: proxy storefront Ajax APIs"
```

### Task 4: Docker and Precise Traefik Routing

**Files:**
- Create: `Dockerfile.storefront-api`
- Create: `tests/storefront-api-compose.test.mjs`
- Modify: `compose.yaml`

**Interfaces:**
- Consumes: `node storefront-api/server.mjs`, port `4180`, `/healthz`
- Produces: Compose service `storefront-api`; Traefik router `shopify-demo-storefront-api`

- [ ] **Step 1: Write failing Compose contract tests**

```js
test('routes exact Ajax paths to an isolated service', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');
  assert.match(compose, /^  storefront-api:/m);
  assert.match(compose, /dockerfile: Dockerfile\.storefront-api/);
  assert.match(compose, /SHOPIFY_FLAG_STORE_PASSWORD: \$\{SHOPIFY_FLAG_STORE_PASSWORD:\?/);
  assert.match(compose, /PathRegexp\(`\/products\/\[a-z0-9-]\+\\\.js/);
  assert.match(compose, /Path\(`\/search\/suggest\.json`,`\/cart\.js`,`\/cart\/add\.js`,`\/cart\/change\.js`,`\/cart\/update\.js`,`\/cart\/clear\.js`\)/);
  assert.match(compose, /loadbalancer\.server\.port: "4180"/);
});

test('proxy image copies only runtime source', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile.storefront-api', import.meta.url), 'utf8');
  assert.match(dockerfile, /COPY storefront-api/);
  assert.doesNotMatch(dockerfile, /COPY\s+\.\s+/);
  assert.doesNotMatch(dockerfile, /theme|tests|\.env/);
});
```

- [ ] **Step 2: Run Compose tests and verify RED**

Run: `node --test tests/storefront-api-compose.test.mjs`

Expected: FAIL because the service and Dockerfile do not exist.

- [ ] **Step 3: Add minimal runtime image and service**

```dockerfile
FROM node:22-bookworm-slim
WORKDIR /app
COPY storefront-api ./storefront-api
EXPOSE 4180
CMD ["node", "storefront-api/server.mjs"]
```

Add a Compose service with `SHOPIFY_STOREFRONT_ORIGIN=https://us-food-shipping-dev.myshopify.com`, required `SHOPIFY_FLAG_STORE_PASSWORD`, `STOREFRONT_API_HOST=0.0.0.0`, port `4180`, `init: true`, a Node `/healthz` health check, `traefik_default`, router priority `200`, TLS, and two exact router matchers: the product-handle regexp and explicit search/cart paths. Do not mount repository volumes.

- [ ] **Step 4: Validate config and image contents**

Run:

```bash
node --test tests/storefront-api-compose.test.mjs
docker compose --env-file .env config --quiet
docker build -f Dockerfile.storefront-api -t shopify-demo-storefront-api:test .
docker run --rm --entrypoint sh shopify-demo-storefront-api:test -c 'test ! -e /app/.env && test ! -d /app/theme && test ! -d /app/tests'
```

Expected: tests/config/build pass and the image-content assertion exits `0`.

- [ ] **Step 5: Run all repository checks**

Run: `npm run test:proxy && npm test && npm run test:jest && npm run theme:check && git diff --check`

Expected: all PASS and Theme Check reports zero offenses.

- [ ] **Step 6: Commit Task 4**

```bash
git add Dockerfile.storefront-api compose.yaml tests/storefront-api-compose.test.mjs
git commit -m "feat: route storefront Ajax APIs through Traefik"
```

### Task 5: Public Smoke Test, Documentation, and Deployment

**Files:**
- Create: `tests/storefront-api-smoke.sh`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- Adds script: `test:proxy:smoke` runs the deployed public-domain flow
- Produces: documented startup, verification, and rollback commands

- [ ] **Step 1: Write the smoke script before deployment**

```bash
#!/usr/bin/env bash
set -euo pipefail
base_url="${STOREFRONT_PUBLIC_URL:-https://shopify-demo.devfor.link}"
cookie_jar="$(mktemp)"
trap 'rm -f "$cookie_jar"' EXIT

product="$(curl --fail --silent --show-error "$base_url/products/ambient-pantry-box.js")"
node -e 'const x=JSON.parse(process.argv[1]); if(x.handle!=="ambient-pantry-box") process.exit(1)' "$product"
search="$(curl --fail --silent --show-error "$base_url/search/suggest.json?q=dumpling&resources[type]=product")"
node -e 'const x=JSON.parse(process.argv[1]); if(!x.resources?.results?.products?.length) process.exit(1)' "$search"
curl --fail --silent --show-error -c "$cookie_jar" -b "$cookie_jar" -H 'content-type: application/json' -d '{"id":48022445392009,"quantity":1}' "$base_url/cart/add.js" >/dev/null
cart="$(curl --fail --silent --show-error -c "$cookie_jar" -b "$cookie_jar" "$base_url/cart.js")"
node -e 'const x=JSON.parse(process.argv[1]); if(x.item_count!==1) process.exit(1)' "$cart"
curl --fail --silent --show-error -c "$cookie_jar" -b "$cookie_jar" -X POST "$base_url/cart/clear.js" >/dev/null
for path in / /collections/all /cart /jest/; do curl --fail --silent --show-error -H 'Accept: text/html' -o /dev/null "$base_url$path"; done
```

- [ ] **Step 2: Run smoke test and verify RED**

Run: `bash tests/storefront-api-smoke.sh`

Expected: FAIL at product JSON with the currently reproduced `401`.

- [ ] **Step 3: Document operation and rollback**

Add README commands:

```bash
docker compose --project-name shopify-demo --env-file .env up -d --build storefront-api
npm run test:proxy:smoke
docker compose --project-name shopify-demo stop storefront-api
```

State that `.env` needs a real Shopify storefront password, not an arbitrary token; the API service never publishes a theme.

- [ ] **Step 4: Deploy only the proxy service**

Run: `docker compose --project-name shopify-demo --env-file .env up -d --build --no-deps storefront-api`

Expected: service becomes healthy; existing theme and Jest containers remain running.

- [ ] **Step 5: Run public verification**

Run:

```bash
npm run test:proxy:smoke
docker compose --project-name shopify-demo --env-file .env ps
curl --silent --output /dev/null --write-out '%{http_code}\n' https://shopify-demo.devfor.link/.env
```

Expected: smoke PASS, all three services healthy/running, `.env` is not exposed, and normal HTML/Jest routes still pass.

- [ ] **Step 6: Run final checks**

Run: `npm run test:proxy && npm test && npm run test:jest && npm run theme:check && docker compose --env-file .env config --quiet && git diff --check && git status --short`

Expected: every command succeeds; only intended Task 5 files are modified.

- [ ] **Step 7: Commit and push Task 5**

```bash
git add tests/storefront-api-smoke.sh package.json README.md
git commit -m "test: verify public storefront Ajax APIs"
git push origin feat/shipping-estimator-mvp
```

- [ ] **Step 8: Request final code review**

Review the complete range from the plan's starting SHA through Task 5. Fix all Critical and Important findings, re-run Step 6 and the public smoke test, commit fixes separately, then request re-review until approved.
