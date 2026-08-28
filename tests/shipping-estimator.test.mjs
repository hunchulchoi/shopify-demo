import test from 'node:test';
import assert from 'node:assert/strict';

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
