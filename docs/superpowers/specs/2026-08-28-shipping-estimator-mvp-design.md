# Shipping Estimator MVP Design

## Purpose

Build a cart-side shipping estimator for the Shopify development theme. It groups products by shipping type, shows type-specific free-shipping progress, classifies a five-digit US ZIP code, and estimates mixed-cart shipping costs. The estimate is informational. Shopify Checkout remains authoritative for available methods and final rates.

## Scope

The MVP includes:

1. A shipping-rule data model with editable example rates and thresholds.
2. Cart grouping and subtotals for Ground, Cold, Frozen, Free, and Restricted items.
3. Free-shipping progress for Ground, Cold, and Frozen groups.
4. ZIP classification for the contiguous United States, Alaska, Hawaii, military ZIP ranges, invalid input, and unsupported destinations.
5. Mixed-cart estimates calculated from independent shipping groups.

The MVP excludes Shopify Checkout rate synchronization, carrier-service integration, delivery-date promises, WMS integration, and authoritative shipping eligibility.

## Product Data Contract

The estimator reads only these existing product metafields:

- `custom.temperature_type`: `ambient`, `refrigerated`, or `frozen`
- `custom.shipping_type`: `ground`, `cold`, `frozen`, `free`, or `restricted`

Product titles, tags, handles, and prices are not used to infer shipping behavior. Unknown or blank shipping types are treated as unsupported and never silently assigned a rate.

The browser calculator consumes a normalized item shape:

```json
{
  "key": "cart-line-key",
  "title": "Product title",
  "quantity": 1,
  "linePriceCents": 2499,
  "temperatureType": "ambient",
  "shippingType": "ground"
}
```

This boundary allows a future WMS, Metaobject, or app API to replace the input source without changing cart presentation logic.

## Default Shipping Rules

Theme section settings hold merchant-editable example rates and thresholds. Money values are stored as integer cents in the JavaScript model.

| Shipping group | Base rate | Free-shipping threshold |
| --- | ---: | ---: |
| Ground | $12.99 | $100.00 |
| Cold | $24.99 | $150.00 |
| Frozen | $34.99 | $200.00 |
| Free | $0.00 | Always free |
| Restricted | No estimate | Not applicable |

Alaska and Hawaii add a $20.00 surcharge to Ground. Cold, Frozen, and Restricted groups are not estimated for Alaska or Hawaii. Military ZIP destinations are not estimated. These are editable example rules, not delivery guarantees.

## ZIP Classification

`assets/shipping-rules.json` contains ordered ZIP prefix or numeric-range rules and region labels. The calculator normalizes input to five digits before classification.

Classification results:

- `contiguous`: valid five-digit ZIP not matched by an exception rule
- `alaska`: Alaska ZIP ranges
- `hawaii`: Hawaii ZIP ranges
- `military`: APO/FPO/DPO ZIP ranges
- `invalid`: blank, nonnumeric, or not exactly five digits
- `unsupported`: a valid range explicitly excluded by configuration

Rules are evaluated in file order, with exception ranges before the contiguous fallback. The UI does not claim that ZIP classification proves deliverability.

## Calculation Rules

The calculator groups cart lines by `shippingType` and sums each group's final line prices.

For Ground, Cold, and Frozen:

1. Compare that group's subtotal with its own threshold.
2. If subtotal meets or exceeds the threshold, estimated group shipping is zero.
3. Otherwise apply the group's base rate.
4. Apply region rules after threshold evaluation. A region restriction overrides free-shipping eligibility.

Free-group items always have zero estimated shipping and do not contribute to another group's threshold. Restricted or unknown-group items produce an unavailable result and a warning.

Mixed-cart estimated shipping is the sum of all available group estimates. If any group is unavailable, the total is presented as unavailable instead of showing an incomplete total. The UI still shows available per-group estimates for explanation.

Threshold remaining is `max(0, threshold - group subtotal)`. Progress is capped between 0% and 100%. Exact equality qualifies for free shipping.

## Cart Experience

The existing premium cart layout remains the foundation. Each line keeps its product image, metafield-driven badges, quantity control, remove action, and line total.

The enhanced cart adds:

- Shipping-type group labels and subtotals
- A progress bar for Ground, Cold, and Frozen thresholds
- Remaining-amount or threshold-achieved copy
- A five-digit ZIP input and explicit Estimate button
- Region classification and a per-group cost breakdown
- Mixed-cart estimated total when every group is available
- Warning cards for Alaska, Hawaii, Military, Restricted, unknown, and invalid cases
- Persistent ZIP and latest result using browser storage

On screens below 900px, the cart, order summary, and estimator stack in one column. Controls remain usable at 320px viewport width.

All customer-facing copy uses locale keys. Rates, thresholds, and surcharge values are section settings. The estimator includes a visible statement that Checkout determines final shipping methods and rates.

## Progressive Enhancement

Liquid renders the full cart, group summaries, settings, and normalized item data. JavaScript enhances threshold displays and ZIP estimates. If JavaScript fails or JSON cannot load:

- Cart updates and Checkout submission continue to work.
- Product badges and cart subtotals remain visible.
- The estimator shows a localized unavailable message or remains hidden.
- No guessed rate is submitted to Shopify.

The estimator never changes cart prices, line attributes, discounts, or Checkout parameters.

## Components

### `assets/shipping-estimator.js`

Pure calculation functions handle ZIP normalization, region classification, grouping, threshold progress, group rates, and mixed-cart totals. A small DOM adapter reads embedded data, handles form submission, persists the ZIP, and renders results.

### `assets/shipping-rules.json`

Contains region ranges and exception metadata. It contains no product IDs, store URLs, credentials, or authoritative delivery promises.

### `snippets/cart-shipping-data.liquid`

Serializes normalized cart lines and section settings as JSON using Shopify filters. It is the only Liquid-to-JavaScript data boundary for the estimator.

### `sections/cart.liquid`

Renders group summaries, progress containers, estimator form, result regions, fallbacks, and merchant settings. Existing Shopify cart form behavior remains unchanged.

### Locale files

Contain group names, progress messages, validation errors, regional warnings, estimated-total labels, and Checkout-authority disclaimers.

## Merchant Configuration

Cart section settings expose:

- Ground rate and threshold
- Cold rate and threshold
- Frozen rate and threshold
- Alaska/Hawaii Ground surcharge
- Estimator heading and explanatory note
- Checkout-authority disclaimer

Numeric settings have nonnegative minimums and safe defaults. Region ranges remain version-controlled JSON for the MVP because Shopify theme settings are unsuitable for large structured range tables.

## Future Integration Boundaries

The estimator separates rule input, cart normalization, calculation, and rendering. Later phases can:

- Replace JSON region data with Metaobjects or an app endpoint.
- Add WMS fields such as fulfillment profile, origin code, packaging class, and WMS SKU without changing current metafield meanings.
- Share the calculator's rule fixtures with an authoritative Shopify Function or delivery app.
- Compare cart estimates with Checkout rates in integration tests.

No MVP code claims Checkout synchronization.

## Error Handling

- Invalid ZIP: show inline validation; do not calculate.
- Unsupported region: show a region-specific warning; no total estimate.
- Restricted or unknown group: show affected group; no total estimate.
- Missing rules JSON: disable estimator and preserve cart functions.
- Malformed embedded item data: fail closed with an unavailable message.
- Browser storage unavailable: calculate normally without persistence.

Errors are announced through an `aria-live` result region. Focus remains on the ZIP field for validation errors and moves to the result heading after a successful explicit estimate.

## Testing

JavaScript unit tests cover:

- ZIP normalization and every region class
- Threshold below, equal to, and above the boundary
- Ground, Cold, Frozen, Free, Restricted, and unknown groups
- Alaska/Hawaii surcharge and unsupported temperature-controlled groups
- Military ZIP handling
- Mixed carts with all available groups
- Mixed carts containing one unavailable group
- Free items excluded from other thresholds
- Quantity and final-line-price grouping

Theme verification covers:

- `npm run theme:check`
- JSON validity
- Liquid rendering for empty and populated carts
- Metafield badges and normalized embedded data
- Cart update and Checkout controls without JavaScript
- Desktop and mobile layouts
- Live development-theme synchronization and HTTPS response

## Success Criteria

- Every supported cart line belongs to exactly one shipping group.
- Group subtotals use Shopify final line prices.
- Threshold progress and remaining amounts match unit-tested rules.
- Valid ZIP input produces the correct configured region result.
- Mixed-cart totals include every available group exactly once.
- Unavailable groups prevent a misleading total.
- Existing cart update, remove, and Checkout actions still work.
- No live theme is modified or published.
