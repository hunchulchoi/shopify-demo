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

test('cart exposes every estimator amount as a merchant cent setting', async () => {
  const cart = await read('theme/sections/cart.liquid');
  const defaults = {
    ground_rate: 1299,
    ground_threshold: 10000,
    cold_rate: 2499,
    cold_threshold: 15000,
    frozen_rate: 3499,
    frozen_threshold: 20000,
    regional_surcharge: 2000,
  };

  for (const [id, value] of Object.entries(defaults)) {
    assert.match(cart, new RegExp(`"type": "number",\\s+"id": "${id}",\\s+"label": ".*\\(cents\\)",\\s+"default": ${value}`));
  }
});

test('number settings use Shopify-supported schema attributes', async () => {
  const cart = await read('theme/sections/cart.liquid');
  assert.doesNotMatch(cart, /"type": "number"[\s\S]*?"min":/);
});

test('cart exposes safely rendered merchant estimator copy with defaults', async () => {
  const cart = await read('theme/sections/cart.liquid');
  const settings = {
    estimator_heading: 'Estimate shipping',
    estimator_explanation: 'Enter your ZIP code for a delivery estimate before checkout.',
    estimator_disclaimer: 'This estimate is not a checkout rate. Final shipping options and charges are confirmed at checkout.',
  };

  for (const [id, value] of Object.entries(settings)) {
    assert.match(cart, new RegExp(`"id": "${id}"[\\s\\S]*?"default": "${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(cart, new RegExp(`section\\.settings\\.${id}[^}]*\\| escape`));
  }
});

test('cart passes merchant cent settings to the estimator unchanged', async () => {
  const snippet = await read('theme/snippets/cart-shipping-data.liquid');
  assert.match(snippet, /"rateCents": \{\{ section\.settings\.ground_rate \| json \}\}/);
  assert.match(snippet, /"thresholdCents": \{\{ section\.settings\.frozen_threshold \| json \}\}/);
  assert.match(snippet, /"surchargeCents": \{\{ section\.settings\.regional_surcharge \| json \}\}/);
  assert.doesNotMatch(snippet, /times: 100/);
});

test('cart provides shipping group and threshold rendering hooks', async () => {
  const cart = await read('theme/sections/cart.liquid');
  for (const hook of [
    'data-shipping-groups', 'data-shipping-group', 'data-group-subtotal',
    'data-threshold-progress', 'data-threshold-message',
  ]) assert.match(cart, new RegExp(hook));
});

test('cart loads the shipping group module once with its estimator data', async () => {
  const cart = await read('theme/sections/cart.liquid');
  assert.match(cart, /<script src="\{\{ 'shipping-estimator\.js' \| asset_url \}\}" type="module"><\/script>/);
});

test('cart estimator has accessible ZIP and result hooks', async () => {
  const cart = await read('theme/sections/cart.liquid');
  assert.match(cart, /data-shipping-estimator-form/);
  assert.match(cart, /data-shipping-zip/);
  assert.match(cart, /inputmode="numeric"/);
  assert.match(cart, /pattern="\[0-9\]\{5\}"/);
  assert.match(cart, /aria-live="polite"/);
  assert.match(cart, /data-shipping-estimate-result/);
});

test('cart estimator has a localized no-JavaScript fallback and no initially live controls', async () => {
  const cart = await read('theme/sections/cart.liquid');
  const locale = JSON.parse(await read('theme/locales/en.default.json'));

  assert.equal(typeof locale.cart.shipping_estimator.javascript_unavailable, 'string');
  assert.match(
    cart,
    /<noscript>[\s\S]*?\{\{ 'cart\.shipping_estimator\.javascript_unavailable' \| t \}\}[\s\S]*?<\/noscript>/,
  );
  assert.match(cart, /<div class="cart__shipping-estimator-controls" data-shipping-estimator-controls hidden>/);
  const zipInput = /<input[^>]*data-shipping-zip[^>]*>/s.exec(cart)?.[0];
  assert.ok(zipInput);
  assert.match(zipInput, /\sdisabled(?:\s|>)/);
  assert.match(cart, /<button type="button" data-shipping-estimate-submit disabled>/);
});

test('threshold progress is named by its localized group heading', async () => {
  const cart = await read('theme/sections/cart.liquid');
  assert.match(cart, /id="ShippingGroup-{{ section\.id }}-{{ shipping_group }}"/);
  assert.match(
    cart,
    /<progress[^>]+aria-labelledby="ShippingGroup-{{ section\.id }}-{{ shipping_group }}"[^>]*data-threshold-progress/,
  );
});

test('cart supplies locale-derived region labels to the estimator', async () => {
  const cart = await read('theme/sections/cart.liquid');
  const locale = JSON.parse(await read('theme/locales/en.default.json'));

  for (const code of ['contiguous', 'alaska', 'hawaii', 'military', 'unsupported']) {
    assert.equal(typeof locale.cart.shipping_estimator.regions[code], 'string');
    assert.match(cart, new RegExp(`data-region-${code}="\\{\\{ 'cart\\.shipping_estimator\\.regions\\.${code}' \\| t \\| escape \\}\\}"`));
  }
});

test('regional restriction copy remains estimate-only', async () => {
  const locale = JSON.parse(await read('theme/locales/en.default.json'));
  const message = locale.cart.shipping_estimator.cold_frozen_regional_restriction;

  assert.match(message, /estimate/i);
  assert.match(message, /checkout/i);
  assert.doesNotMatch(message, /items are unavailable/i);
});

test('cart preserves native cart actions while estimates remain checkout-authoritative', async () => {
  const cart = await read('theme/sections/cart.liquid');
  const locale = JSON.parse(await read('theme/locales/en.default.json'));

  assert.match(cart, /<form class="cart__form" action="\{\{ routes\.cart_url \}\}" method="post">/);
  assert.match(cart, /name="updates\[\]"/);
  assert.match(cart, /href="\{\{ item\.url_to_remove \}\}"/);
  assert.match(cart, /<button class="cart__checkout" type="submit" name="checkout">/);
  assert.match(cart, /data-checkout-authority="\{\{ section\.settings\.estimator_disclaimer \| escape \}\}"/);
  assert.match(locale.cart.shipping_estimator.checkout_authority, /Final shipping options and charges are confirmed at checkout\./);
  assert.doesNotMatch(cart, /name="(?:attributes|properties|checkout\[[^\]]+\])[^\"]*shipping/i);
});

test('cart estimator stacks its ZIP controls on narrow screens', async () => {
  const cart = await read('theme/sections/cart.liquid');
  assert.match(
    cart,
    /@media \(max-width: 599px\) \{[\s\S]*?\.cart__shipping-estimator-input-row \{\s*flex-direction: column;/,
  );
});
