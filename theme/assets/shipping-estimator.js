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

export function groupCartItems(items) {
  return items.reduce((groups, item) => {
    const shippingType = item.shippingType || '';
    if (!groups[shippingType]) {
      groups[shippingType] = {
        shippingType,
        subtotalCents: 0,
        quantity: 0,
        temperatureTypes: [],
        items: [],
      };
    }
    const group = groups[shippingType];
    group.subtotalCents += Number(item.linePriceCents) || 0;
    group.quantity += Number(item.quantity) || 0;
    if (item.temperatureType && !group.temperatureTypes.includes(item.temperatureType)) {
      group.temperatureTypes.push(item.temperatureType);
    }
    group.items.push(item);
    return groups;
  }, {});
}

export function estimateShipping(items, zip, config, regionRules) {
  const region = classifyZip(zip, regionRules);
  const warnings = [];
  const addWarning = (warning) => {
    if (!warnings.includes(warning)) warnings.push(warning);
  };
  if (region.code === 'invalid') addWarning('invalid-zip');
  if (region.code === 'military') addWarning('military-unavailable');
  if (region.code === 'unsupported') addWarning('unsupported-region');

  const groups = groupCartItems(items);
  const groupResults = Object.values(groups).map((group) => {
    const isFree = group.shippingType === 'free';
    const rule = isFree ? { rateCents: 0, thresholdCents: 0 } : config[group.shippingType];
    const knownType = ['ground', 'cold', 'frozen', 'free'].includes(group.shippingType);
    const available = Boolean(rule && knownType && !['military', 'unsupported', 'invalid'].includes(region.code));
    let groupAvailable = available;
    if (!knownType || !rule) addWarning(group.shippingType ? `${group.shippingType}-unavailable` : 'unknown-shipping-type');
    if (region.code === 'alaska' || region.code === 'hawaii') {
      if (['cold', 'frozen'].includes(group.shippingType)) {
        groupAvailable = false;
        addWarning(`${group.shippingType}-region-unavailable`);
      }
    }
    if (['military', 'unsupported', 'invalid'].includes(region.code)) groupAvailable = false;
    const threshold = calculateThreshold(group.subtotalCents, rule?.thresholdCents ?? 0);
    const surcharge = region.code === 'alaska' && group.shippingType === 'ground'
      ? (config.surchargeCents ?? 0)
      : 0;
    const rateCents = group.shippingType === 'free' || threshold.qualified
      ? 0
      : (rule?.rateCents ?? 0) + surcharge;
    return { ...group, rateCents, threshold, available: groupAvailable };
  });

  const availableRatesTotal = groupResults.reduce((total, group) => total + (group.available ? group.rateCents : 0), 0);
  return {
    ok: warnings.length === 0,
    region,
    groups: groupResults,
    totalCents: warnings.length === 0 ? availableRatesTotal : null,
    warnings: [...new Set(warnings)],
  };
}

function replaceTemplate(template, value) {
  return String(template || '').replace(/\[(?:subtotal|amount)\]/, value);
}

export function renderShippingGroups(root, groups, config, currencyFormatter) {
  const container = root?.querySelector?.('[data-shipping-groups]');
  if (!container) return;

  const formatCurrency = currencyFormatter || ((cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`);
  const knownGroupTypes = new Set(['ground', 'cold', 'frozen', 'free', 'restricted']);
  const groupByType = groups.reduce((groupMap, group) => {
    const shippingType = knownGroupTypes.has(group.shippingType) ? group.shippingType : 'unknown';
    const existing = groupMap.get(shippingType);
    groupMap.set(shippingType, {
      ...group,
      shippingType,
      subtotalCents: (existing?.subtotalCents || 0) + (Number(group.subtotalCents) || 0),
    });
    return groupMap;
  }, new Map());
  let visibleGroups = 0;

  container.querySelectorAll('[data-shipping-group]').forEach((card) => {
    const group = groupByType.get(card.dataset.shippingGroup);
    if (!group) {
      card.hidden = true;
      return;
    }

    const subtotal = card.querySelector('[data-group-subtotal]');
    if (subtotal) {
      subtotal.textContent = replaceTemplate(subtotal.dataset.groupSubtotalTemplate, formatCurrency(group.subtotalCents));
    }

    const message = card.querySelector('[data-threshold-message]');
    const progress = card.querySelector('[data-threshold-progress]');
    if (group.shippingType === 'free') {
      if (message) message.textContent = message.dataset.alwaysFree || '';
    } else if (['restricted', 'unknown'].includes(group.shippingType)) {
      if (message) message.textContent = message.dataset.estimateUnavailable || '';
    } else {
      const threshold = calculateThreshold(group.subtotalCents, config[group.shippingType]?.thresholdCents ?? 0);
      if (progress) progress.value = threshold.progressPercent;
      if (message) {
        message.textContent = threshold.qualified
          ? message.dataset.thresholdMet || ''
          : replaceTemplate(message.dataset.thresholdRemainingTemplate, formatCurrency(threshold.remainingCents));
      }
    }

    card.hidden = false;
    visibleGroups += 1;
  });

  container.hidden = visibleGroups === 0;
}

function initializeShippingGroups() {
  const dataElement = document.querySelector('[data-shipping-estimator-data]');
  const root = document.querySelector('.cart');
  if (!dataElement || !root) return;

  try {
    const data = JSON.parse(dataElement.textContent);
    const formatter = new Intl.NumberFormat(document.documentElement.lang || 'en-US', {
      style: 'currency',
      currency: window.Shopify?.currency?.active || 'USD',
    });
    renderShippingGroups(root, Object.values(groupCartItems(data.items || [])), data.config || {}, (cents) => formatter.format(cents / 100));
  } catch {
    // The cart remains fully functional when estimator data is unavailable.
  }
}

// Keep this module import-safe in Node while progressively enhancing cart pages in browsers.
if (typeof window !== 'undefined') {
  window.ShippingEstimator = {
    normalizeZip,
    classifyZip,
    calculateThreshold,
    groupCartItems,
    estimateShipping,
    renderShippingGroups,
  };
  initializeShippingGroups();
}
