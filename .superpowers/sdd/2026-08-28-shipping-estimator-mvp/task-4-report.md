# Task 4 Report: ZIP Estimator and Mixed-Cart Result UI

## RED

- Added the estimator accessibility-hook contract and ran `npm test`; it failed because `data-shipping-estimator-form` was absent.
- Added the mixed-cart formatting contract and ran `npm test`; it failed because `shipping-estimator.js` did not export `formatEstimateRows`.

## GREEN

- Added the non-form ZIP estimator below the cart subtotal, with an explicit `type="button"` control, keyboard Enter support, live result region, per-group rows, total, warnings, and checkout-authority disclaimer.
- Added progressive enhancement that parses embedded metafield-driven cart data, fetches and validates regional rules, restores/persists only a normalized ZIP, handles unavailable states safely, and focuses the relevant control or result heading.
- Added localized estimator copy and responsive order-summary styling. Dynamic result content is rendered through `textContent`.
- Exported `formatEstimateRows`; unavailable mixed carts keep their available group rates while returning a `null` total.

## Verification

- `npm test` — 2 test files passed, 0 failed.
- `npm run theme:check` — 43 files inspected, 0 offenses.
- JSON parse checks for `shipping-rules.json` and `en.default.json` — both passed.
- `git diff --check` — clean.

## Self-review

- Checkout remains authoritative; this UI only displays estimates.
- The estimator is a `section`, not a nested form, and the cart module remains loaded once after its embedded JSON.
- Group threshold hooks and unknown-group aggregation remain intact. Regional restrictions make the estimate total unavailable while preserving available row rates.

## Fix round 1: regional threshold-card override

- RED: Added a focused presentation-state test for threshold-qualified Alaska cold and Hawaii frozen groups. `npm test` failed because `getShippingGroupPresentation` was not exported.
- GREEN: Estimator submission now re-renders group cards from `EstimateResult`. Any unavailable group receives the localized unavailable message, `data-shipping-group-state="unavailable"`, and zero/hidden progress; available groups retain their threshold state.
- Verification: `npm test` — 2 test files passed, 0 failed; `npm run theme:check` — 43 files, 0 offenses; both required JSON files parsed; `git diff --check` was clean.
