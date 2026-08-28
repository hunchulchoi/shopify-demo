# Task 1 report: ZIP classification and shipping rule engine

## Implementation

- Added the `npm test` Node test script while preserving all existing Shopify scripts.
- Added ordered region rules for military addresses, unsupported territories, Alaska, and Hawaii.
- Added import-safe browser module exports for ZIP normalization/classification and threshold calculations.
- Added stable cart grouping that preserves item order, sums final line prices, tracks quantity and temperature types, and keeps free-shipping lines separate.
- Added per-group estimation with thresholds, mixed-cart rate summation, Alaska ground surcharge, regional cold/frozen restrictions, fail-closed unavailable groups, and deduplicated warnings.

## Files

- `package.json`
- `theme/assets/shipping-rules.json`
- `theme/assets/shipping-estimator.js`
- `tests/shipping-estimator.test.mjs`

## RED/GREEN evidence

- RED: `npm test` failed with `ERR_MODULE_NOT_FOUND` for the intentionally absent `theme/assets/shipping-estimator.js`.
- GREEN: after the initial implementation, the test suite found the missing Alaska ground surcharge (`1299 !== 3299`); adding the surcharge made all tests pass.

## Tests

- `npm test` — 8 tests, 8 passed, 0 failed.
- `npm run theme:check` — 42 files inspected, no offenses.
- `git diff --check` — clean.

## Self-review

The estimator has no authoritative checkout-rate behavior; it only calculates a display estimate. The module exports remain safe to import in Node because browser registration is guarded by `typeof window !== 'undefined'`. Existing unrelated `package-lock.json` changes were preserved and not staged.

## Concerns

The current warning strings for invalid ZIPs, unsupported regions, military addresses, and unknown shipping groups are stable machine-readable codes but are intentionally not locale-facing text; later UI work should map them through locale settings.

## Fix round 1

Reviewer feedback identified that `free` was looked up in `config` before being marked available, although no `config.free` rule exists. Added a zero-rate special rule before lookup and added regression coverage for free-only carts and paid-plus-free carts.

- RED: `npm test` failed both new tests; free-only and mixed carts returned `ok: false` because `free-unavailable` was emitted.
- GREEN: `npm test` — 10 tests, 10 passed, 0 failed.
- `npm run theme:check` — 42 files inspected, no offenses.
- `git diff --check` — clean.
