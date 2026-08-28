# Task 5 Report: Fail-Closed Contracts and Documentation

## RED

- Added a native-cart/Checkout-authority contract test and a structural narrow-screen estimator-control test in `tests/cart-shipping-theme.test.mjs`.
- To prove the native Checkout assertion is effective, temporarily removed `name="checkout"` from the cart submit button and ran `node --test --test-name-pattern='cart preserves native cart actions while estimates remain checkout-authoritative' tests/cart-shipping-theme.test.mjs`; it failed (1 test file failed). The native control was restored immediately.

## GREEN

- The contract confirms the standard cart POST action, `updates[]`, item remove URL, and `name="checkout"` are still present.
- It confirms the localized Checkout-authority disclaimer is connected to the estimator, and rejects shipping values in cart attributes, line-item properties, or Checkout fields.
- The responsive contract confirms the ZIP controls stack at the existing 599px breakpoint.
- `README.md` documents the Theme Editor location, default rates/thresholds/surcharge, metafield enum values, estimator-only limitation, fail-closed cases, and validation commands.

## Local verification

- `npm test` — 2 test files passed, 0 failed.
- `npm run theme:check` — 43 files inspected, 0 offenses.
- `git diff --check` — clean.
- `docker compose config --quiet` — skipped: `SHOPIFY_CLI_THEME_TOKEN` is absent in this worktree. No Compose or Shopify theme process was started.

## Deferred to controller after integration into main

- Steps 5–7: development-theme synchronization logs, isolated-cart HTTP checks, desktop/mobile browser scenarios and screenshots, and HTTPS `/cart` response verification.
- No live theme was modified or published; no estimate is written into cart or Checkout data.
