export const regionRules = [
  { code: 'military', label: 'Military address', ranges: [[9000, 9899], [34000, 34099], [96200, 96699]] },
  { code: 'unsupported', label: 'Unsupported US territory', ranges: [[600, 999], [96799, 96799], [96900, 96999]] },
  { code: 'alaska', label: 'Alaska', ranges: [[99500, 99999]] },
  { code: 'hawaii', label: 'Hawaii', ranges: [[96700, 96899]] },
];

export const shippingConfig = {
  ground: { rateCents: 1299, thresholdCents: 10000 },
  cold: { rateCents: 2499, thresholdCents: 15000 },
  frozen: { rateCents: 3499, thresholdCents: 20000 },
  surchargeCents: 2000,
};

export function makeItem(shippingType, linePriceCents, temperatureType = 'ambient') {
  return {
    key: `${shippingType}-${linePriceCents}`,
    title: shippingType,
    quantity: 1,
    linePriceCents,
    temperatureType,
    shippingType,
  };
}

export const scenarios = [
  {
    name: 'Contiguous ground', zip: '10001',
    items: [makeItem('ground', 5000)],
    expected: { region: 'contiguous', totalCents: 1299, warnings: [] },
  },
  {
    name: 'Alaska surcharge', zip: '99501',
    items: [makeItem('ground', 10000)],
    expected: { region: 'alaska', totalCents: 2000, warnings: [] },
  },
  {
    name: 'Hawaii cold restriction', zip: '96815',
    items: [makeItem('cold', 8000, 'refrigerated')],
    expected: { region: 'hawaii', totalCents: null, warnings: ['cold-region-unavailable'] },
  },
  {
    name: 'American Samoa unsupported', zip: '96799',
    items: [makeItem('ground', 5000)],
    expected: { region: 'unsupported', totalCents: null, warnings: ['unsupported-region'] },
  },
  {
    name: 'Threshold reached', zip: '10001',
    items: [makeItem('ground', 10000)],
    expected: { region: 'contiguous', totalCents: 0, warnings: [] },
  },
  {
    name: 'Mixed cart', zip: '10001',
    items: [makeItem('ground', 5000), makeItem('cold', 8000, 'refrigerated'), makeItem('frozen', 9000, 'frozen')],
    expected: { region: 'contiguous', totalCents: 7297, warnings: [] },
  },
  {
    name: 'Free shipping item', zip: '10001',
    items: [makeItem('free', 10900)],
    expected: { region: 'contiguous', totalCents: 0, warnings: [] },
  },
  {
    name: 'Restricted item', zip: '10001',
    items: [makeItem('restricted', 5999, 'frozen')],
    expected: { region: 'contiguous', totalCents: null, warnings: ['restricted-unavailable'] },
  },
  {
    name: 'Invalid ZIP', zip: '12A',
    items: [makeItem('ground', 5000)],
    expected: { region: 'invalid', totalCents: null, warnings: ['invalid-zip'] },
  },
];
