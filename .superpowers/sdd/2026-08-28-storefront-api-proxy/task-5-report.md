# Task 5 Report: Public Smoke Test, Documentation, and Deployment

## Status

PASS. The public storefront Ajax API flow is deployed on
`https://shopify-demo.devfor.link`, the `storefront-api` container is healthy,
and the existing theme and Jest containers remained running. No Shopify theme
push or publish command was run.

## RED

Before deploying `storefront-api`, ran:

```bash
bash tests/storefront-api-smoke.sh
```

The script failed at the first product JSON request with curl exit 22 and HTTP
401, matching the planned pre-deployment failure.

Two additional RED/GREEN compatibility checks were required after the first
deployment attempt:

- A valid Shopify password POST returned `_shopify_essential`, while the proxy
  accepted only the legacy `storefront_digest` cookie. A new session test failed
  with `Shopify storefront authentication cookie was not issued` before the
  cookie allowlist was updated.
- Traefik 3.7 rejected the router because `Path()` received six parameters. A
  new Compose test failed until each exact Ajax path used its own `Path()`
  matcher.

## Deployment

Deployed only the proxy service with the repository-root `.env`:

```bash
docker compose --project-name shopify-demo \
  --env-file /home/choi/project/workspace/shopify-demo/.env \
  up -d --build --no-deps storefront-api
```

Final service state:

- `shopify-demo-storefront-api-1`: running, healthy
- `shopify-demo-theme-1`: still running from before the deployment
- `shopify-demo-jest-page-1`: still running from before the deployment

## GREEN and public verification

```bash
npm run test:proxy:smoke
```

Passed product JSON, predictive search, isolated cart add/read/clear, theme HTML
routes, and `/jest/`. The script uses a temporary cookie jar and sends a JSON
cart-clear request both in the normal flow and from its exit trap.

`GET https://shopify-demo.devfor.link/.env` returned HTTP 401, so the file is
not publicly exposed.

## Final checks

- `npm run test:proxy`: 23 passed, 0 failed
- `npm test`: 64 passed, 0 failed
- `npm run test:jest`: 8 passed, 0 failed
- `npm run theme:check`: 43 files inspected, 0 offenses
- `docker compose --env-file /home/choi/project/workspace/shopify-demo/.env config --quiet`: passed
- `git diff --check`: passed
- Public smoke after deployment: passed

## Concerns

- One intermediate public smoke run reached cart add, then the original
  content-type-less clear request was rejected with 415. Its temporary cookie
  jar was already removed, leaving only an unreachable anonymous test cart on
  Shopify. The final script fixes both normal and trap cleanup with an explicit
  JSON request, and the verified GREEN run cleared its own cart.
- The Shopify cookie and Traefik matcher fixes modify four files beyond the
  original Task 5 file list. They are minimal deployment blockers covered by
  focused regression tests. A fifth extra file raises the general proxy test
  harness timeout from 100 ms to 1,000 ms after a final full-suite run exposed
  load-sensitive 504 flakiness; the dedicated timeout behavior test still uses
  an explicit 10 ms timeout.
- Final code review was not delegated because the task dispatch explicitly
  prohibited spawning reviewers.

## Review fix round 1 of 5

Addressed all four review findings without changing the deployed proxy runtime
or publishing a Shopify theme.

### RED / mutation evidence

- Tightened the Compose test to require the one exact
  `shopify-demo-storefront-api` router rule and its exact matcher sequence. A
  deliberate `PathPrefix('/api')` widening failed the test with an exact-rule
  mismatch; restoring the allowlist returned the Compose test to 2/2 passing.
- Added a real proxy integration flow authenticated by `_shopify_essential`.
  A deliberate response-cookie allowlist mutation made the new test fail
  (`2 !== 1` response cookies); restoring the production allowlist made it pass.
- The expanded public smoke initially reproduced HTTP 400 at `cart/change.js`
  when addressing the line by variant ID. Its dirty-cart trap cleared that test
  cart. Switching to Shopify's line selector (`{"line":1,"quantity":3}`)
  made the complete public flow pass.

### Strengthened smoke behavior

`tests/storefront-api-smoke.sh` now:

- marks the cart dirty before add so ambiguous failures also trigger cleanup;
- semantically verifies add, read, update, change, and clear responses;
- re-reads `/cart.js` after clear and requires `item_count === 0` with no items;
- keeps cart clear idempotent and uses it from the exit trap while dirty; and
- identifies the HTML routes by unique content: `storefront-home`,
  `collection-products`, the Cart section, and `Shipping estimator lab`.

Every round-1 public run that reached cart add either cleared normally or ran
the cleanup trap with its retained cookie jar.

### Round-1 verification

- `npm run test:proxy`: 24 passed, 0 failed
- `npm run test:proxy:smoke`: passed all named stages
- `npm test`: 65 passed, 0 failed
- `npm run test:jest`: 8 passed, 0 failed
- `npm run theme:check`: 43 files inspected, 0 offenses
- `bash -n tests/storefront-api-smoke.sh`: passed
- `docker compose --env-file /home/choi/project/workspace/shopify-demo/.env config --quiet`: passed
- `git diff --check`: passed
