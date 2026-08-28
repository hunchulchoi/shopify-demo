# Storefront API Proxy and Shipping Parity Audit Design

## Purpose

Make client-testable Ajax storefront links work at `https://shopify-demo.devfor.link` while the theme runs through Shopify CLI with a Theme Access password. Product JSON and predictive-search requests currently return `401`; the same Shopify origin endpoints return `200` after storefront-password authentication. The proxy will bridge only the required Ajax endpoints and will not replace normal theme-page routing.

The second part of the work audits cart estimates against Shopify Checkout. It reports mismatches but does not make the theme authoritative or change Shopify shipping settings without separate approval.

## Confirmed Failure

These public development-domain requests return `401` with an invalid-access-token response:

- `GET /products/ambient-pantry-box.js`
- `GET /search/suggest.json?q=dumpling&resources[type]=product`

After a successful storefront-password login, the equivalent `us-food-shipping-dev.myshopify.com` endpoints return `200`. Normal HTML routes remain served by the Shopify CLI development-theme proxy.

## Scope

### Included Ajax routes

- `GET /products/{handle}.js`
- `GET /search/suggest.json`
- `GET /cart.js`
- `POST /cart/add.js`
- `POST /cart/change.js`
- `POST /cart/update.js`
- `POST /cart/clear.js`

The product handle is restricted to Shopify-safe handle characters. Query strings are forwarded unchanged. Cart request bodies support Shopify's JSON and form encodings, subject to a body-size limit.

### Excluded routes

- Admin, Storefront GraphQL, Customer Account, and Checkout APIs
- HTML product, search, collection, cart, and checkout pages
- Arbitrary upstream paths or hosts
- Live-theme publication
- Automatic Shopify Shipping Profile or delivery-app changes

## Architecture

A dedicated `storefront-api` container joins `traefik_default`. A high-priority Traefik router selects only the included Ajax paths on `shopify-demo.devfor.link`. All other paths continue to the existing Shopify CLI theme container. The existing `/jest/` router remains independent.

The API service uses Node's built-in HTTP server and `fetch`; no web framework is required. Its upstream host is fixed by configuration to `us-food-shipping-dev.myshopify.com`. The storefront password is supplied through an environment variable and is never embedded in an image, source file, response, or log.

```text
Client
  ├─ HTML/theme route ───────────────> Shopify CLI theme container
  ├─ /jest/* ────────────────────────> Jest page container
  └─ allowed Ajax route ── Traefik ──> Storefront API proxy ──> Shopify origin
```

## Authentication and Cookie Flow

On startup, the proxy authenticates to the Shopify password page and stores the resulting upstream authentication cookies in memory. It fails readiness when authentication cannot be established.

For every allowed request:

1. The proxy combines its server-side storefront-authentication cookies with client storefront cookies relevant to localization and cart state.
2. It forwards the method, query, supported content type, accepted body, and selected safe headers to Shopify.
3. It returns the upstream status, content type, body, and client-relevant cart cookies.
4. It does not expose the server-side storefront-authentication cookies to the client.

Client cart cookies are preserved so multiple requests in one browser session address the same cart. `Set-Cookie` forwarding uses an explicit allowlist for cart and localization cookies and removes an upstream `Domain` attribute so cookies remain scoped to `shopify-demo.devfor.link`.

If Shopify redirects an Ajax request to `/password` or returns an authentication failure, the proxy refreshes its server-side password session once and retries the request once. It never retries cart mutations after an ambiguous network failure, preventing duplicate adds or updates.

## Request and Response Controls

- Accept only the routes and methods listed in this document.
- Reject traversal, encoded path ambiguity, malformed handles, and unsupported methods.
- Limit request bodies to 256 KiB.
- Apply an upstream timeout and return a generic `502` or `504` JSON error.
- Do not forward hop-by-hop headers, arbitrary `Host`, authorization headers, or client-supplied Shopify access tokens.
- Do not include secrets, cookie values, or request bodies in logs.
- Preserve useful Shopify response status codes and content types.
- Add `X-Content-Type-Options: nosniff`.

## Checkout Boundary

Checkout remains on Shopify's domain and remains authoritative. The proxy does not intercept Checkout or calculate real rates. Cart UI copy continues to label theme output as an estimate.

The parity audit creates a repeatable matrix using the existing test products:

- Ground below and at threshold
- Cold below and at threshold
- Frozen below and at threshold
- Mixed Ground/Cold/Frozen cart
- Free-shipping product mixed with a paid group
- Alaska and Hawaii Ground
- Alaska and Hawaii Cold/Frozen restrictions
- Restricted product

For each case, the report records cart groups, ZIP, theme estimate, checkout methods/rates observed, and mismatch. The report identifies whether correction belongs in estimator configuration, Shopify Shipping Profiles, or a delivery app. Any Shopify configuration mutation requires a new explicit approval.

## Tests

### Unit and integration tests

- Route allowlist and method rejection
- Handle and path validation
- Password-session acquisition and refresh
- Safe header forwarding
- Body limit and upstream timeout
- Cart-cookie preservation without authentication-cookie disclosure
- Product and search response passthrough
- Cart add, read, update, change, and clear flow
- No interception of HTML or unlisted API routes

Tests use a local fake Shopify upstream. They assert real HTTP behavior and never call the development store during the unit suite.

### Deployed smoke tests

- Public product JSON returns `200` and the expected handle.
- Public predictive search returns `200` and a product result.
- A cookie-jar cart flow adds an item, reads it, changes quantity, and clears it.
- Normal `/`, `/collections/all`, `/cart`, and `/jest/` routes still return their expected content.
- An unlisted path and `.env` are not exposed by the API service.
- Container health and Traefik routing are healthy.

## Delivery and Rollback

Implementation occurs on `feat/shipping-estimator-mvp` with checkpoint commits. Only development containers and an unpublished/development theme are used. The live `Horizon` theme is never changed.

Rollback removes the `storefront-api` container and its Traefik router, restoring all Ajax requests to the existing Shopify CLI behavior. No Shopify store data or theme is deleted.

## Success Criteria

- All included Ajax endpoints work from `shopify-demo.devfor.link` without client-side credentials.
- A client browser retains one cart across the supported cart API sequence.
- Server-side storefront credentials never reach the browser, logs, image, or repository.
- HTML theme and Jest routes remain unchanged.
- Automated tests, Theme Check, Compose validation, and deployed smoke tests pass.
- Shipping parity gaps are documented without presenting theme estimates as checkout rates.
