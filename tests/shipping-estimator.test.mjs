import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as shippingEstimator from '../theme/assets/shipping-estimator.js';

import {
  normalizeZip,
  classifyZip,
  calculateThreshold,
  groupCartItems,
  estimateShipping,
  formatEstimateRows,
  getShippingGroupPresentation,
  renderShippingGroups,
} from '../theme/assets/shipping-estimator.js';

const regions = [
  { code: 'military', label: 'Military address', ranges: [[9000, 9899], [34000, 34099], [96200, 96699]] },
  { code: 'unsupported', label: 'Unsupported US territory', ranges: [[600, 999], [96799, 96799], [96900, 96999]] },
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
  assert.equal(classifyZip('96799', regions).code, 'unsupported');
  assert.equal(classifyZip('10001', regions).code, 'contiguous');
  assert.equal(classifyZip('bad', regions).code, 'invalid');
});

test('production shipping rules classify American Samoa before the Hawaii range', async () => {
  const rules = JSON.parse(await readFile(new URL('../theme/assets/shipping-rules.json', import.meta.url), 'utf8'));

  assert.equal(classifyZip('96799', rules.regions).code, 'unsupported');
  assert.equal(classifyZip('96815', rules.regions).code, 'hawaii');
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

test('treats a free-only cart as available with zero shipping', () => {
  const result = estimateShipping([item('free', 10900)], '10001', config, regions);
  assert.equal(result.ok, true);
  assert.equal(result.totalCents, 0);
  assert.equal(result.groups[0].available, true);
  assert.equal(result.groups[0].rateCents, 0);
});

test('keeps a paid rate unaffected when a free group is present', () => {
  const result = estimateShipping([item('ground', 5000), item('free', 10900)], '10001', config, regions);
  assert.equal(result.ok, true);
  assert.equal(result.totalCents, 1299);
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

test('adds the $20 ground surcharge in Hawaii', () => {
  const ground = estimateShipping([item('ground', 5000)], '96815', config, regions);
  assert.equal(ground.totalCents, 3299);
});

test('keeps regional ground surcharges at and above the free-shipping threshold', () => {
  for (const [zip, region] of [['99501', 'alaska'], ['96815', 'hawaii']]) {
    for (const subtotalCents of [10000, 12500]) {
      const result = estimateShipping([item('ground', subtotalCents)], zip, config, regions);
      const ground = result.groups[0];

      assert.equal(result.region.code, region);
      assert.equal(result.totalCents, 2000);
      assert.equal(ground.rateCents, 2000);
      assert.deepEqual(getShippingGroupPresentation(ground, config), {
        state: 'regional-surcharge',
        progressPercent: 100,
      });
    }
  }
});

test('uses unavailable presentation for cold and frozen groups blocked in Alaska or Hawaii', () => {
  const alaskaCold = estimateShipping([item('cold', 15000, 'refrigerated')], '99501', config, regions).groups[0];
  const hawaiiFrozen = estimateShipping([item('frozen', 20000, 'frozen')], '96815', config, regions).groups[0];

  assert.deepEqual(getShippingGroupPresentation(alaskaCold, config), {
    state: 'unavailable',
    progressPercent: 0,
  });
  assert.deepEqual(getShippingGroupPresentation(hawaiiFrozen, config), {
    state: 'unavailable',
    progressPercent: 0,
  });
});

test('formats mixed-cart rows without hiding available rates when total is unavailable', () => {
  const result = estimateShipping(
    [item('ground', 5000), item('cold', 8000, 'refrigerated')],
    '99501', config, regions,
  );

  assert.equal(result.totalCents, null);
  assert.deepEqual(formatEstimateRows(result), [
    { shippingType: 'ground', rateCents: 3299, available: true },
    { shippingType: 'cold', rateCents: 2499, available: false },
  ]);
});

test('fails closed for military, restricted, and unknown groups', () => {
  assert.equal(estimateShipping([item('ground', 5000)], '96205', config, regions).ok, false);
  assert.equal(estimateShipping([item('ground', 5000)], '00601', config, regions).ok, false);
  assert.equal(estimateShipping([item('restricted', 5000)], '10001', config, regions).ok, false);
  assert.equal(estimateShipping([item('', 5000)], '10001', config, regions).ok, false);
});

test('groups reserved shipping-type keys without touching object prototypes', () => {
  const groups = groupCartItems([item('__proto__', 500), item('constructor', 700)]);

  assert.equal(Object.getPrototypeOf(groups), null);
  assert.equal(groups.__proto__.subtotalCents, 500);
  assert.equal(groups.constructor.subtotalCents, 700);
  assert.equal(estimateShipping([item('__proto__', 500)], '10001', config, regions).ok, false);
});

test('rejects malformed embedded estimator data at the browser boundary', () => {
  const validData = {
    items: [item('ground', 5000)],
    config,
    rulesUrl: '/assets/shipping-rules.json',
  };
  const malformed = [
    null,
    [],
    {},
    { ...validData, items: {} },
    { ...validData, items: [{}] },
    { ...validData, items: [{ ...item('ground', 5000), quantity: -1 }] },
    { ...validData, items: [{ ...item('ground', 5000), linePriceCents: '5000' }] },
    { ...validData, config: null },
    { ...validData, config: { ...config, surchargeCents: -1 } },
    { ...validData, config: { ...config, ground: { rateCents: 1299, thresholdCents: '10000' } } },
    { ...validData, rulesUrl: '' },
  ];

  assert.equal(shippingEstimator.isValidEstimatorData(validData), true);
  for (const value of malformed) assert.equal(shippingEstimator.isValidEstimatorData(value), false);
});

test('rejects malformed region and range data before classification', () => {
  const validRules = { regions };
  const malformed = [
    null,
    [],
    {},
    { regions: {} },
    { regions: [{}] },
    { regions: [{ code: 'alaska', label: 'Alaska', ranges: {} }] },
    { regions: [{ code: 'alaska', label: 'Alaska', ranges: [[99500]] }] },
    { regions: [{ code: 'alaska', label: 'Alaska', ranges: [[99999, 99500]] }] },
    { regions: [{ code: 'alaska', label: 'Alaska', ranges: [[99500, 100000]] }] },
    { regions: [{ code: '__proto__', label: 'Bad', ranges: [[99500, 99999]] }] },
    { regions: [...regions, regions[0]] },
  ];

  assert.equal(shippingEstimator.isValidShippingRules(validRules), true);
  for (const value of malformed) assert.equal(shippingEstimator.isValidShippingRules(value), false);
});

function estimatorFixture(data) {
  const listeners = new Map();
  const makeList = () => ({
    children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); },
  });
  const heading = { textContent: '', focusCount: 0, focus() { this.focusCount += 1; } };
  const region = { textContent: '' };
  const total = { textContent: '' };
  const disclaimer = { textContent: '' };
  const rows = makeList();
  const warnings = makeList();
  const result = {
    hidden: true,
    querySelector: (selector) => ({
      '[data-shipping-estimate-heading]': heading,
      '[data-shipping-estimate-region]': region,
      '[data-shipping-estimate-groups]': rows,
      '[data-shipping-estimate-total]': total,
      '[data-shipping-estimate-warnings]': warnings,
      '[data-shipping-estimate-disclaimer]': disclaimer,
    })[selector],
  };
  const input = {
    value: '',
    disabled: true,
    focus() {},
    addEventListener(type, listener) { listeners.set(`input:${type}`, listener); },
  };
  const submit = {
    disabled: true,
    addEventListener(type, listener) { listeners.set(`submit:${type}`, listener); },
  };
  const controls = { hidden: true };
  const form = {
    dataset: {
      rulesLoadFailure: 'Estimate unavailable',
      checkoutAuthority: 'Checkout decides',
      resultHeading: 'Shipping estimate',
      unavailable: 'Unavailable',
      regionTemplate: 'Delivery region: [region]',
      regionContiguous: 'Localized contiguous region',
      regionAlaska: 'Localized Alaska region',
      regionHawaii: 'Localized Hawaii region',
      regionMilitary: 'Localized military region',
      regionUnsupported: 'Localized unsupported region',
      shippingGroupGround: 'Ground shipping',
    },
    querySelector: (selector) => ({
      '[data-shipping-zip]': input,
      '[data-shipping-estimate-submit]': submit,
      '[data-shipping-estimator-controls]': controls,
      '[data-shipping-estimate-result]': result,
    })[selector],
  };
  const groups = { hidden: true, querySelectorAll: () => [] };
  const documentRef = {
    documentElement: { lang: 'en-US' },
    createElement: () => ({ textContent: '', append() {} }),
  };
  form.ownerDocument = documentRef;
  const section = {
    dataset: {},
    ownerDocument: documentRef,
    matches: (selector) => selector === '.cart',
    querySelector: (selector) => ({
      '[data-shipping-estimator-data]': { textContent: JSON.stringify(data) },
      '[data-shipping-estimator-form]': form,
      '[data-shipping-groups]': groups,
    })[selector],
  };
  return { section, form, controls, input, submit, result, heading, region, total, warnings, listeners };
}

test('keeps estimator controls inert until valid shipping rules finish loading', async () => {
  const fixture = estimatorFixture({
    items: [item('ground', 5000)],
    config,
    rulesUrl: '/assets/shipping-rules.json',
  });
  let releaseRules;
  const rulesPending = new Promise((resolve) => { releaseRules = resolve; });
  const initialization = shippingEstimator.initializeShippingEstimator(fixture.section, {
    fetchFn: async () => ({ ok: true, json: async () => rulesPending }),
    storage: null,
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.controls.hidden, true);
  assert.equal(fixture.input.disabled, true);
  assert.equal(fixture.submit.disabled, true);

  releaseRules({ regions });
  await initialization;
  assert.equal(fixture.controls.hidden, false);
  assert.equal(fixture.input.disabled, false);
  assert.equal(fixture.submit.disabled, false);
});

test('storage failures remain best-effort and never replace an estimate', async () => {
  const fixture = estimatorFixture({
    items: [item('ground', 5000)],
    config,
    rulesUrl: '/assets/shipping-rules.json',
  });
  let fetchCount = 0;
  const fetchFn = async () => {
    fetchCount += 1;
    return { ok: true, json: async () => ({ regions }) };
  };
  const storage = {
    getItem() { throw new Error('storage read denied'); },
    setItem() { throw new Error('storage write denied'); },
  };

  await shippingEstimator.initializeShippingEstimator(fixture.section, { fetchFn, storage });
  assert.equal(fetchCount, 1);
  assert.equal(typeof fixture.listeners.get('submit:click'), 'function');

  fixture.input.value = '10001';
  fixture.listeners.get('submit:click')();

  assert.equal(fixture.heading.textContent, 'Shipping estimate');
  assert.equal(fixture.region.textContent, 'Delivery region: Localized contiguous region');
  assert.equal(fixture.total.textContent, '$12.99');
  assert.equal(fixture.heading.focusCount, 1);
});

test('malformed embedded or fetched rule data renders the unavailable state', async () => {
  const invalidData = estimatorFixture({ items: [], config: {}, rulesUrl: '/rules.json' });
  invalidData.controls.hidden = false;
  invalidData.input.disabled = false;
  invalidData.submit.disabled = false;
  await shippingEstimator.initializeShippingEstimator(invalidData.section, {
    fetchFn: async () => { throw new Error('must not fetch invalid data'); },
    storage: null,
  });
  assert.equal(invalidData.heading.textContent, 'Estimate unavailable');
  assert.equal(invalidData.controls.hidden, true);
  assert.equal(invalidData.input.disabled, true);
  assert.equal(invalidData.submit.disabled, true);

  const invalidRules = estimatorFixture({ items: [], config, rulesUrl: '/rules.json' });
  invalidRules.controls.hidden = false;
  invalidRules.input.disabled = false;
  invalidRules.submit.disabled = false;
  await shippingEstimator.initializeShippingEstimator(invalidRules.section, {
    fetchFn: async () => ({ ok: true, json: async () => ({ regions: [{ code: 'alaska', ranges: [[99999, 99500]] }] }) }),
    storage: null,
  });
  assert.equal(invalidRules.heading.textContent, 'Estimate unavailable');
  assert.equal(invalidRules.controls.hidden, true);
  assert.equal(invalidRules.input.disabled, true);
  assert.equal(invalidRules.submit.disabled, true);
});

test('section initialization is scoped and idempotent', async () => {
  const first = estimatorFixture({ items: [], config, rulesUrl: '/rules.json' });
  const second = estimatorFixture({ items: [], config, rulesUrl: '/rules.json' });
  let fetchCount = 0;
  const options = {
    fetchFn: async () => {
      fetchCount += 1;
      return { ok: true, json: async () => ({ regions }) };
    },
    storage: null,
  };
  const scope = { querySelectorAll: () => [first.section, second.section] };

  await shippingEstimator.initializeShippingEstimators(scope, options);
  await shippingEstimator.initializeShippingEstimator(first.section, options);

  assert.equal(fetchCount, 2);
  assert.equal(first.listeners.size, 2);
  assert.equal(second.listeners.size, 2);
});

test('Theme Editor section loads initialize only the loaded cart section', async () => {
  const initial = estimatorFixture({ items: [], config, rulesUrl: '/rules.json' });
  const loaded = estimatorFixture({ items: [], config, rulesUrl: '/rules.json' });
  let sectionLoad;
  let fetchCount = 0;
  const documentRef = {
    querySelectorAll: () => [initial.section],
    addEventListener(type, listener) {
      if (type === 'shopify:section:load') sectionLoad = listener;
    },
  };
  const options = {
    fetchFn: async () => {
      fetchCount += 1;
      return { ok: true, json: async () => ({ regions }) };
    },
    storage: null,
  };

  await shippingEstimator.startShippingEstimators(documentRef, options);
  await sectionLoad({ target: { querySelectorAll: () => [loaded.section] } });

  assert.equal(fetchCount, 2);
  assert.equal(loaded.listeners.size, 2);
});

test('renders blank and unsupported shipping types in the unavailable unknown group', () => {
  const unknownSubtotal = { dataset: { groupSubtotalTemplate: 'Group subtotal: [subtotal]' }, textContent: '' };
  const unknownMessage = { dataset: { estimateUnavailable: 'Estimate unavailable' }, textContent: '' };
  const unknownCard = {
    dataset: { shippingGroup: 'unknown' },
    hidden: true,
    querySelector: (selector) => ({
      '[data-group-subtotal]': unknownSubtotal,
      '[data-threshold-message]': unknownMessage,
      '[data-threshold-progress]': null,
    })[selector],
  };
  const container = {
    hidden: true,
    querySelectorAll: () => [unknownCard],
  };
  const root = { querySelector: () => container };

  renderShippingGroups(root, [
    { shippingType: '', subtotalCents: 500 },
    { shippingType: 'overnight', subtotalCents: 1200 },
  ], config, (cents) => `$${(cents / 100).toFixed(2)}`);

  assert.equal(container.hidden, false);
  assert.equal(unknownCard.hidden, false);
  assert.equal(unknownSubtotal.textContent, 'Group subtotal: $17.00');
  assert.equal(unknownMessage.textContent, 'Estimate unavailable');
});
