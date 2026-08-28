# Shipping Estimator MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a progressive-enhancement cart shipping estimator that groups products by shipping type, tracks type-specific free-shipping thresholds, classifies US ZIP codes, and estimates mixed-cart shipping without claiming authority over Checkout rates.

**Architecture:** Liquid normalizes cart lines and merchant settings into one JSON boundary. A pure JavaScript rule engine classifies ZIP codes and calculates group results; a separate DOM controller renders progress and estimates. Shopify cart submission remains unchanged when JavaScript or estimator data fails.

**Tech Stack:** Shopify Liquid, JSON theme assets, browser ES modules, Node.js built-in test runner, Shopify Theme Check

**Spec:** `docs/superpowers/specs/2026-08-28-shipping-estimator-mvp-design.md`

## Global Constraints

- Shopify Checkout remains authoritative for available methods and final rates.
- Product behavior comes only from `custom.temperature_type` and `custom.shipping_type`; never infer it from titles, tags, or handles.
- Supported shipping types are exactly `ground`, `cold`, `frozen`, `free`, and `restricted`.
- Unknown or blank shipping types fail closed and never receive a guessed rate.
- Free items do not contribute to another shipping group's threshold.
- Any unavailable group makes the mixed-cart total unavailable.
- Region restrictions override free-shipping threshold eligibility.
- No live theme may be modified or published.
- Run `npm run theme:check` after every Liquid, JSON, CSS, or JavaScript theme change.

## File Map

- Create `theme/assets/shipping-rules.json`: ordered ZIP exception ranges and region metadata.
- Create `theme/assets/shipping-estimator.js`: pure calculator exports plus progressive-enhancement DOM controller.
- Create `theme/snippets/cart-shipping-data.liquid`: single Liquid-to-JavaScript JSON boundary.
- Modify `theme/sections/cart.liquid`: shipping groups, progress UI, ZIP form, results, settings, and module loading.
- Modify `theme/locales/en.default.json`: estimator and group copy.
- Modify `package.json`: Node test command.
- Create `tests/shipping-estimator.test.mjs`: rule-engine unit tests.
- Create `tests/cart-shipping-theme.test.mjs`: structural theme contract tests.

---

### Task 1: ZIP Classification and Shipping Rule Engine

**Files:**
- Create: `theme/assets/shipping-rules.json`
- Create: `theme/assets/shipping-estimator.js`
- Create: `tests/shipping-estimator.test.mjs`
- Modify: `package.json`

**Interfaces:**
- Produces: `normalizeZip(value): string`
- Produces: `classifyZip(zip, regionRules): { code: string, label: string }`
- Produces: `groupCartItems(items): Record<string, ShippingGroup>`
- Produces: `calculateThreshold(subtotalCents, thresholdCents): ThresholdResult`
- Produces: `estimateShipping(items, zip, config, regionRules): EstimateResult`
- `ShippingGroup`: `{ shippingType, subtotalCents, quantity, temperatureTypes, items }`
- `ThresholdResult`: `{ thresholdCents, remainingCents, progressPercent, qualified }`
- `EstimateResult`: `{ ok, region, groups, totalCents, warnings }`

- [ ] **Step 1: Add the Node test command**

Add this script to `package.json` without changing existing Shopify scripts:

```json
"test": "node --test tests/*.test.mjs"
```

- [ ] **Step 2: Write failing ZIP and threshold tests**

Create `tests/shipping-estimator.test.mjs` with literal fixtures:

```js
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeZip,
  classifyZip,
  calculateThreshold,
} from '../theme/assets/shipping-estimator.js';

const regions = [
  { code: 'military', label: 'Military address', ranges: [[9000, 9899], [34000, 34099], [96200, 96699]] },
  { code: 'unsupported', label: 'Unsupported US territory', ranges: [[600, 999], [96900, 96999]] },
  { code: 'alaska', label: 'Alaska', ranges: [[99500, 99999]] },
  { code: 'hawaii', label: 'Hawaii', ranges: [[96700, 96899]] },
];

test('normalizes only a five-digit ZIP', () => {
  assert.equal(normalizeZip(' 99501 '), '99501');
  assert.equal(normalizeZip('9950'), '');
  assert.equal(normalizeZip('99A01'), '');
});

test('classifies exception ranges before contiguous ZIPs', () => {
  assert.equal(classifyZip('99501', regions).code, 'alaska');
  assert.equal(classifyZip('96815', regions).code, 'hawaii');
  assert.equal(classifyZip('96205', regions).code, 'military');
  assert.equal(classifyZip('00601', regions).code, 'unsupported');
  assert.equal(classifyZip('10001', regions).code, 'contiguous');
  assert.equal(classifyZip('bad', regions).code, 'invalid');
});

test('qualifies at the exact threshold and caps progress', () => {
  assert.deepEqual(calculateThreshold(9999, 10000), {
    thresholdCents: 10000,
    remainingCents: 1,
    progressPercent: 99.99,
    qualified: false,
  });
  assert.equal(calculateThreshold(10000, 10000).qualified, true);
  assert.equal(calculateThreshold(12500, 10000).progressPercent, 100);
});
```

- [ ] **Step 3: Run tests and verify missing-module failure**

Run: `npm test`

Expected: FAIL because `theme/assets/shipping-estimator.js` does not exist.

- [ ] **Step 4: Add ordered region data**

Create `theme/assets/shipping-rules.json`:

```json
{
  "regions": [
    { "code": "military", "label": "Military address", "ranges": [[9000, 9899], [34000, 34099], [96200, 96699]] },
    { "code": "unsupported", "label": "Unsupported US territory", "ranges": [[600, 999], [96900, 96999]] },
    { "code": "alaska", "label": "Alaska", "ranges": [[99500, 99999]] },
    { "code": "hawaii", "label": "Hawaii", "ranges": [[96700, 96899]] }
  ],
  "fallback": { "code": "contiguous", "label": "Contiguous United States" }
}
```

- [ ] **Step 5: Implement ZIP and threshold primitives**

Create `theme/assets/shipping-estimator.js` with these exports:

```js
export function normalizeZip(value) {
  const normalized = String(value ?? '').trim();
  return /^\d{5}$/.test(normalized) ? normalized : '';
}

export function classifyZip(value, regionRules) {
  const zip = normalizeZip(value);
  if (!zip) return { code: 'invalid', label: 'Invalid ZIP code' };
  const numericZip = Number(zip);
  const match = regionRules.find((region) =>
    region.ranges.some(([start, end]) => numericZip >= start && numericZip <= end),
  );
  return match
    ? { code: match.code, label: match.label }
    : { code: 'contiguous', label: 'Contiguous United States' };
}

export function calculateThreshold(subtotalCents, thresholdCents) {
  const safeSubtotal = Math.max(0, subtotalCents);
  const safeThreshold = Math.max(0, thresholdCents);
  const qualified = safeThreshold === 0 || safeSubtotal >= safeThreshold;
  return {
    thresholdCents: safeThreshold,
    remainingCents: Math.max(0, safeThreshold - safeSubtotal),
    progressPercent: safeThreshold === 0 ? 100 : Math.min(100, (safeSubtotal / safeThreshold) * 100),
    qualified,
  };
}
```

- [ ] **Step 6: Run primitive tests**

Run: `npm test`

Expected: all three tests PASS.

- [ ] **Step 7: Add failing group and mixed-cart tests**

Append tests covering literal cart inputs:

```js
import { groupCartItems, estimateShipping } from '../theme/assets/shipping-estimator.js';

const config = {
  ground: { rateCents: 1299, thresholdCents: 10000 },
  cold: { rateCents: 2499, thresholdCents: 15000 },
  frozen: { rateCents: 3499, thresholdCents: 20000 },
  surchargeCents: 2000,
};

const item = (shippingType, linePriceCents, temperatureType = 'ambient') => ({
  key: `${shippingType}-${linePriceCents}`,
  title: shippingType,
  quantity: 1,
  linePriceCents,
  temperatureType,
  shippingType,
});

test('groups final line prices without adding free items to ground', () => {
  const groups = groupCartItems([item('ground', 6000), item('ground', 3000), item('free', 10900)]);
  assert.equal(groups.ground.subtotalCents, 9000);
  assert.equal(groups.free.subtotalCents, 10900);
});

test('sums independently calculated mixed-cart rates', () => {
  const result = estimateShipping(
    [item('ground', 5000), item('cold', 8000, 'refrigerated'), item('frozen', 9000, 'frozen')],
    '10001', config, regions,
  );
  assert.equal(result.ok, true);
  assert.equal(result.totalCents, 1299 + 2499 + 3499);
});

test('applies threshold per group at equality', () => {
  const result = estimateShipping(
    [item('ground', 10000), item('cold', 15000, 'refrigerated')],
    '10001', config, regions,
  );
  assert.equal(result.totalCents, 0);
});

test('adds Alaska surcharge to ground and rejects cold', () => {
  const ground = estimateShipping([item('ground', 5000)], '99501', config, regions);
  assert.equal(ground.totalCents, 3299);
  const mixed = estimateShipping(
    [item('ground', 5000), item('cold', 8000, 'refrigerated')],
    '99501', config, regions,
  );
  assert.equal(mixed.ok, false);
  assert.equal(mixed.totalCents, null);
  assert.deepEqual(mixed.warnings, ['cold-region-unavailable']);
});

test('fails closed for military, restricted, and unknown groups', () => {
  assert.equal(estimateShipping([item('ground', 5000)], '96205', config, regions).ok, false);
  assert.equal(estimateShipping([item('ground', 5000)], '00601', config, regions).ok, false);
  assert.equal(estimateShipping([item('restricted', 5000)], '10001', config, regions).ok, false);
  assert.equal(estimateShipping([item('', 5000)], '10001', config, regions).ok, false);
});
```

- [ ] **Step 8: Run tests and verify missing-export failure**

Run: `npm test`

Expected: FAIL because `groupCartItems` and `estimateShipping` are not exported.

- [ ] **Step 9: Implement grouping and estimation**

Implement `groupCartItems` and `estimateShipping`. Preserve item order within each group. Return one group result per present type with `subtotalCents`, `rateCents`, `threshold`, and `available`. Treat `free` as zero, `restricted` and unknown as unavailable, Military as entirely unavailable, and Alaska/Hawaii Cold or Frozen as unavailable. Deduplicate warning codes.

Use this result skeleton exactly:

```js
{
  ok: warnings.length === 0,
  region,
  groups: groupResults,
  totalCents: warnings.length === 0 ? availableRatesTotal : null,
  warnings: [...new Set(warnings)],
}
```

- [ ] **Step 10: Run rule-engine tests**

Run: `npm test`

Expected: all tests PASS with zero failures.

- [ ] **Step 11: Commit the rule engine**

```bash
git add package.json tests/shipping-estimator.test.mjs theme/assets/shipping-estimator.js theme/assets/shipping-rules.json
git commit -m "feat: add shipping estimate rule engine"
```

---

### Task 2: Liquid Data Boundary and Merchant Settings

**Files:**
- Create: `theme/snippets/cart-shipping-data.liquid`
- Create: `tests/cart-shipping-theme.test.mjs`
- Modify: `theme/sections/cart.liquid`

**Interfaces:**
- Consumes: calculator config keys `ground`, `cold`, `frozen`, and `surchargeCents` from Task 1.
- Produces: `<script type="application/json" data-shipping-estimator-data>` containing `{ items, config, rulesUrl }`.
- Each item exactly matches the normalized item contract in the spec.

- [ ] **Step 1: Write failing theme-contract tests**

Create `tests/cart-shipping-theme.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('cart serializes metafield-driven shipping data through one snippet', async () => {
  const cart = await read('theme/sections/cart.liquid');
  const snippet = await read('theme/snippets/cart-shipping-data.liquid');
  assert.match(cart, /render 'cart-shipping-data'/);
  assert.match(snippet, /metafields\.custom\.temperature_type/);
  assert.match(snippet, /metafields\.custom\.shipping_type/);
  assert.doesNotMatch(snippet, /product\.tags|product\.handle/);
  assert.match(snippet, /data-shipping-estimator-data/);
});

test('cart exposes every estimator amount as a merchant setting', async () => {
  const cart = await read('theme/sections/cart.liquid');
  for (const id of [
    'ground_rate', 'ground_threshold', 'cold_rate', 'cold_threshold',
    'frozen_rate', 'frozen_threshold', 'regional_surcharge',
  ]) assert.match(cart, new RegExp(`"id": "${id}"`));
});
```

- [ ] **Step 2: Run tests and verify missing-snippet failure**

Run: `npm test`

Expected: FAIL reading `theme/snippets/cart-shipping-data.liquid`.

- [ ] **Step 3: Create normalized JSON snippet**

Create `theme/snippets/cart-shipping-data.liquid`. Build JSON manually with Liquid delimiters, apply `| json` to every string, and avoid trailing commas with `forloop.last`:

```liquid
<script type="application/json" data-shipping-estimator-data>
  {
    "items": [
      {% for item in cart.items %}
        {
          "key": {{ item.key | json }},
          "title": {{ item.product.title | json }},
          "quantity": {{ item.quantity | json }},
          "linePriceCents": {{ item.final_line_price | json }},
          "temperatureType": {{ item.product.metafields.custom.temperature_type.value | downcase | json }},
          "shippingType": {{ item.product.metafields.custom.shipping_type.value | downcase | json }}
        }{% unless forloop.last %},{% endunless %}
      {% endfor %}
    ],
    "config": {
      "ground": { "rateCents": {{ section.settings.ground_rate | times: 100 | json }}, "thresholdCents": {{ section.settings.ground_threshold | times: 100 | json }} },
      "cold": { "rateCents": {{ section.settings.cold_rate | times: 100 | json }}, "thresholdCents": {{ section.settings.cold_threshold | times: 100 | json }} },
      "frozen": { "rateCents": {{ section.settings.frozen_rate | times: 100 | json }}, "thresholdCents": {{ section.settings.frozen_threshold | times: 100 | json }} },
      "surchargeCents": {{ section.settings.regional_surcharge | times: 100 | json }}
    },
    "rulesUrl": {{ 'shipping-rules.json' | asset_url | json }}
  }
</script>
```

- [ ] **Step 4: Add cart render call and numeric settings**

Render the snippet once inside the nonempty cart branch. Add seven `number` settings with defaults `12.99`, `100`, `24.99`, `150`, `34.99`, `200`, and `20`. Set `min: 0` and use descriptive labels including “estimate”.

- [ ] **Step 5: Run contract and Theme Check**

Run:

```bash
npm test
npm run theme:check
```

Expected: all Node tests PASS; Theme Check reports zero offenses.

- [ ] **Step 6: Commit the data boundary**

```bash
git add tests/cart-shipping-theme.test.mjs theme/snippets/cart-shipping-data.liquid theme/sections/cart.liquid
git commit -m "feat: expose cart shipping estimate data"
```

---

### Task 3: Shipping Groups and Threshold Presentation

**Files:**
- Modify: `theme/sections/cart.liquid`
- Modify: `theme/locales/en.default.json`
- Modify: `tests/cart-shipping-theme.test.mjs`

**Interfaces:**
- Consumes: normalized embedded data and `calculateThreshold` from Tasks 1–2.
- Produces: elements keyed by `data-shipping-group`, `data-threshold-progress`, `data-threshold-message`, and `data-group-subtotal`.

- [ ] **Step 1: Add failing structural tests**

Append:

```js
test('cart provides shipping group and threshold rendering hooks', async () => {
  const cart = await read('theme/sections/cart.liquid');
  for (const hook of [
    'data-shipping-groups', 'data-shipping-group', 'data-group-subtotal',
    'data-threshold-progress', 'data-threshold-message',
  ]) assert.match(cart, new RegExp(hook));
});
```

- [ ] **Step 2: Run tests and verify missing-hook failure**

Run: `npm test`

Expected: FAIL on `data-shipping-groups`.

- [ ] **Step 3: Render progressive-enhancement group containers**

Below the cart items, add a `cart__shipping-groups` region. Render containers for Ground, Cold, Frozen, Free, and Restricted with localized headings and hidden empty state. Each rate-bearing group contains a semantic `<progress max="100" value="0">`, subtotal output, and message output. JavaScript unhides groups present in embedded cart data.

- [ ] **Step 4: Add locale keys**

Add `cart.shipping_estimator.groups` keys for `ground`, `cold`, `frozen`, `free`, `restricted`, and `unknown`. Add messages for `group_subtotal`, `threshold_remaining`, `threshold_met`, `always_free`, and `estimate_unavailable`. Preserve existing English locale JSON validity.

- [ ] **Step 5: Style group cards and progress bars**

Use existing badge colors: warm beige for Ground, light blue for Cold, indigo tint for Frozen, green for Free, and red for Restricted. Keep CSS scoped under `.cart__shipping-groups`. At `max-width: 599px`, group cards use one column and full-width progress bars.

- [ ] **Step 6: Add group rendering to the DOM controller**

In `shipping-estimator.js`, add `renderShippingGroups(root, groups, config, currencyFormatter)`. It fills subtotal, progress, and remaining text. It must use `textContent`, never `innerHTML`. Call it during initialization before ZIP submission.

- [ ] **Step 7: Run tests and Theme Check**

Run:

```bash
npm test
npm run theme:check
```

Expected: all tests PASS; zero Theme Check offenses.

- [ ] **Step 8: Commit threshold presentation**

```bash
git add theme/assets/shipping-estimator.js theme/sections/cart.liquid theme/locales/en.default.json tests/cart-shipping-theme.test.mjs tests/shipping-estimator.test.mjs
git commit -m "feat: show shipping thresholds by cart group"
```

---

### Task 4: ZIP Estimator and Mixed-Cart Result UI

**Files:**
- Modify: `theme/assets/shipping-estimator.js`
- Modify: `theme/sections/cart.liquid`
- Modify: `theme/locales/en.default.json`
- Modify: `tests/cart-shipping-theme.test.mjs`
- Modify: `tests/shipping-estimator.test.mjs`

**Interfaces:**
- Consumes: `estimateShipping`, `rulesUrl`, embedded items/config, and group rendering hooks.
- Produces: ZIP form hooks `data-shipping-estimator-form`, `data-shipping-zip`, and `data-shipping-estimate-result`.
- Persists only normalized ZIP under localStorage key `shopify-demo-shipping-zip`.

- [ ] **Step 1: Add failing estimator UI contract test**

Append:

```js
test('cart estimator has accessible ZIP and result hooks', async () => {
  const cart = await read('theme/sections/cart.liquid');
  assert.match(cart, /data-shipping-estimator-form/);
  assert.match(cart, /data-shipping-zip/);
  assert.match(cart, /inputmode="numeric"/);
  assert.match(cart, /pattern="\[0-9\]\{5\}"/);
  assert.match(cart, /aria-live="polite"/);
  assert.match(cart, /data-shipping-estimate-result/);
});
```

- [ ] **Step 2: Run tests and verify missing-form failure**

Run: `npm test`

Expected: FAIL on `data-shipping-estimator-form`.

- [ ] **Step 3: Add ZIP form and result markup**

Place estimator below subtotal in `.cart__summary`. Use a visible label, `maxlength="5"`, `autocomplete="postal-code"`, `inputmode="numeric"`, and `pattern="[0-9]{5}"`. Add an explicit submit button. Add a hidden result region with `aria-live="polite"`, region label, per-group list, total output, and warning list. Keep Checkout button outside the estimator's nested form by using a non-form container and a button click handler, or place the estimator outside the Shopify cart `<form>`; never nest forms.

- [ ] **Step 4: Add all estimator locale copy**

Add localized heading, explanation, ZIP label, ZIP placeholder, estimate button, region label, estimated total, invalid ZIP, unsupported region, Military unavailable, Cold/Frozen regional restriction, Restricted item warning, unknown type warning, rules-load failure, and Checkout-authority disclaimer.

- [ ] **Step 5: Implement progressive-enhancement initialization**

At module load:

1. Find `[data-shipping-estimator-data]` and parse JSON inside `try/catch`.
2. Fetch `rulesUrl`; require `response.ok` and an array at `rules.regions`.
3. Group items and render thresholds.
4. Restore a valid stored ZIP without calculating until explicit submission.
5. On submit, normalize ZIP, calculate, render region and per-group breakdown, then persist ZIP.
6. On invalid input, set localized error text and focus the input.
7. On success, focus a result heading with `tabindex="-1"`.
8. If parsing, fetch, or storage fails, preserve cart actions and show the localized unavailable state.

Guard DOM startup with `if (typeof document !== 'undefined')` so Node can import and test the pure exports without a browser global.

- [ ] **Step 6: Add rendering safety test**

Export a small `formatEstimateRows(result)` function that returns plain row objects `{ shippingType, rateCents, available }`. Unit-test that unavailable mixed carts return `totalCents: null` while retaining available row rates. DOM rendering must assign these strings through `textContent`.

- [ ] **Step 7: Load the module from cart**

Add once after the estimator JSON:

```liquid
<script src="{{ 'shipping-estimator.js' | asset_url }}" type="module"></script>
```

Do not add synchronous scripts to the global layout.

- [ ] **Step 8: Style the estimator**

Match the dark-green order-summary card. Use a white ZIP input, gold focus outline, clear warning panels, and a separated cost breakdown. At 320px width, input and button stack with no horizontal overflow. Respect `prefers-reduced-motion` for progress transitions.

- [ ] **Step 9: Run automated verification**

Run:

```bash
npm test
npm run theme:check
node -e "JSON.parse(require('fs').readFileSync('theme/assets/shipping-rules.json'))"
node -e "JSON.parse(require('fs').readFileSync('theme/locales/en.default.json'))"
```

Expected: all tests PASS, both JSON files parse, and Theme Check reports zero offenses.

- [ ] **Step 10: Commit estimator UI**

```bash
git add theme/assets/shipping-estimator.js theme/sections/cart.liquid theme/locales/en.default.json tests
git commit -m "feat: add cart ZIP shipping estimator"
```

---

### Task 5: Live Integration, Responsive Verification, and Documentation

**Files:**
- Modify: `README.md`
- Modify: `tests/cart-shipping-theme.test.mjs`

**Interfaces:**
- Consumes: complete estimator from Tasks 1–4.
- Produces: documented merchant defaults, limitations, and repeatable validation commands.

- [ ] **Step 1: Add final fail-closed contract tests**

Append tests asserting the cart still contains Shopify's standard `action="{{ routes.cart_url }}"`, `name="updates[]"`, and `name="checkout"`, and that estimator copy contains Checkout-authority language. Run `npm test` and verify any missing contract fails before changing production code.

- [ ] **Step 2: Fix only failing progressive-enhancement contracts**

Ensure cart Update, Remove, and Checkout work without JavaScript. Do not write shipping estimates into line-item properties, cart attributes, or checkout fields.

- [ ] **Step 3: Document configuration and limitations**

Add a README section listing default rates, thresholds, surcharge, metafield enum values, Theme Editor location, estimate-only limitation, and commands:

```bash
npm test
npm run theme:check
docker compose up -d --build
```

- [ ] **Step 4: Run full local verification**

Run:

```bash
npm test
npm run theme:check
git diff --check
docker compose config --quiet
```

Expected: all Node tests PASS, Theme Check has zero offenses, diff check exits 0, and Compose config is valid.

- [ ] **Step 5: Verify live development-theme synchronization**

Confirm container logs report synchronization for every changed theme file. Use a temporary cookie jar to add one Ground, one Cold, and one Frozen test product to an isolated cart session. Fetch `/cart` and assert HTTP 200 plus estimator data, three group hooks, ZIP form, and Checkout control.

- [ ] **Step 6: Verify estimator cases in browser**

At desktop 1440×1000 and mobile 390×844, verify:

- `10001`: Ground, Cold, and Frozen rates sum independently.
- Exact threshold fixture: affected group becomes free.
- `99501`: Ground surcharge shown; Cold/Frozen make total unavailable.
- `96815`: same Hawaii behavior.
- `96205`: Military warning and unavailable total.
- Invalid `1234`: inline validation, no calculation.
- Restricted product: warning and unavailable total.
- Reload: ZIP restored; cart actions still work.

Record viewport screenshots under `/tmp`; do not commit them.

- [ ] **Step 7: Run final fresh verification**

Run again after browser findings are fixed:

```bash
npm test
npm run theme:check
git diff --check
curl --fail --silent --show-error --output /dev/null --write-out '%{http_code}\n' https://shopify-demo.devfor.link/cart
```

Expected: tests PASS, Theme Check zero offenses, diff check clean, and `/cart` returns `200`.

- [ ] **Step 8: Commit documentation and integration fixes**

```bash
git add README.md tests/cart-shipping-theme.test.mjs theme
git commit -m "docs: document shipping estimator MVP"
```

- [ ] **Step 9: Request code review**

Use `requesting-code-review`. Review against the spec success criteria, Shopify live-theme safety, calculation boundaries, accessibility, mobile overflow, and evidence from the final verification run. Fix findings through new failing tests before completion.
