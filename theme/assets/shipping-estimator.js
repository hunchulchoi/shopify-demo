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
    const surcharge = ['alaska', 'hawaii'].includes(region.code) && group.shippingType === 'ground'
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

export function formatEstimateRows(result) {
  return (result?.groups || []).map(({ shippingType, rateCents, available }) => ({
    shippingType,
    rateCents: Number(rateCents) || 0,
    available: Boolean(available),
  }));
}

function replaceTemplate(template, value) {
  return String(template || '').replace(/\[(?:subtotal|amount)\]/, value);
}

export function getShippingGroupPresentation(group, config) {
  if (group.available === false || ['restricted', 'unknown'].includes(group.shippingType)) {
    return { state: 'unavailable', progressPercent: 0 };
  }
  if (group.shippingType === 'free') return { state: 'free', progressPercent: 100 };

  const threshold = group.threshold || calculateThreshold(
    group.subtotalCents,
    config[group.shippingType]?.thresholdCents ?? 0,
  );
  return {
    state: threshold.qualified ? 'qualified' : 'remaining',
    progressPercent: threshold.progressPercent,
  };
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
    const presentation = getShippingGroupPresentation(group, config);
    card.dataset.shippingGroupState = presentation.state;
    if (progress) {
      progress.value = presentation.progressPercent;
      progress.hidden = presentation.state === 'unavailable';
    }
    if (presentation.state === 'free') {
      if (message) message.textContent = message.dataset.alwaysFree || '';
    } else if (presentation.state === 'unavailable') {
      if (message) message.textContent = message.dataset.estimateUnavailable || '';
    } else {
      if (message) {
        message.textContent = presentation.state === 'qualified'
          ? message.dataset.thresholdMet || ''
          : replaceTemplate(
            message.dataset.thresholdRemainingTemplate,
            formatCurrency(Math.max(0, (group.threshold?.thresholdCents ?? config[group.shippingType]?.thresholdCents ?? 0) - group.subtotalCents)),
          );
      }
    }

    card.hidden = false;
    visibleGroups += 1;
  });

  container.hidden = visibleGroups === 0;
}

function getCurrencyFormatter() {
  const currency = globalThis.Shopify?.currency?.active || 'USD';
  const locale = document.documentElement.lang || 'en-US';
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
  return (cents) => formatter.format((Number(cents) || 0) / 100);
}

function warningMessage(warning, strings) {
  if (warning === 'invalid-zip') return strings.invalidZip;
  if (warning === 'unsupported-region') return strings.unsupportedRegion;
  if (warning === 'military-unavailable') return strings.militaryUnavailable;
  if (warning === 'cold-region-unavailable' || warning === 'frozen-region-unavailable') {
    return strings.coldFrozenRegionalRestriction;
  }
  if (warning === 'restricted-unavailable') return strings.restrictedItemWarning;
  return strings.unknownTypeWarning;
}

function estimatorStrings(root) {
  const { dataset } = root;
  return {
    invalidZip: dataset.invalidZip || 'Enter a valid five-digit ZIP code.',
    unsupportedRegion: dataset.unsupportedRegion || 'Shipping estimates are not available for this destination.',
    militaryUnavailable: dataset.militaryUnavailable || 'Shipping estimates are not available for military addresses.',
    coldFrozenRegionalRestriction: dataset.coldFrozenRegionalRestriction || 'Refrigerated and frozen items are unavailable for this destination.',
    restrictedItemWarning: dataset.restrictedItemWarning || 'This cart contains an item with restricted shipping.',
    unknownTypeWarning: dataset.unknownTypeWarning || 'A shipping estimate is unavailable for one or more items.',
    rulesLoadFailure: dataset.rulesLoadFailure || 'Shipping estimates are temporarily unavailable. You can still continue to checkout.',
    checkoutAuthority: dataset.checkoutAuthority || 'Final shipping options and charges are confirmed at checkout.',
    resultHeading: dataset.resultHeading || 'Shipping estimate',
    unavailable: dataset.unavailable || 'Unavailable',
    regionTemplate: dataset.regionTemplate || 'Delivery region: [region]',
    groupLabels: {
      ground: dataset.shippingGroupGround || 'Ground shipping',
      cold: dataset.shippingGroupCold || 'Refrigerated shipping',
      frozen: dataset.shippingGroupFrozen || 'Frozen shipping',
      free: dataset.shippingGroupFree || 'Free shipping',
      restricted: dataset.shippingGroupRestricted || 'Restricted shipping',
      unknown: dataset.shippingGroupUnknown || 'Shipping details',
    },
  };
}

function setResultContent(root, { heading, region = '', rows = [], total = '', warnings = [], disclaimer = '' }) {
  const result = root.querySelector('[data-shipping-estimate-result]');
  if (!result) return;

  const headingElement = result.querySelector('[data-shipping-estimate-heading]');
  const regionElement = result.querySelector('[data-shipping-estimate-region]');
  const rowsElement = result.querySelector('[data-shipping-estimate-groups]');
  const totalElement = result.querySelector('[data-shipping-estimate-total]');
  const warningsElement = result.querySelector('[data-shipping-estimate-warnings]');
  const disclaimerElement = result.querySelector('[data-shipping-estimate-disclaimer]');
  const documentRef = root.ownerDocument || document;

  if (headingElement) headingElement.textContent = heading;
  if (regionElement) regionElement.textContent = region;
  if (totalElement) totalElement.textContent = total;
  if (disclaimerElement) disclaimerElement.textContent = disclaimer;
  if (rowsElement) {
    rowsElement.replaceChildren();
    rows.forEach((row) => {
      const item = documentRef.createElement('li');
      const type = documentRef.createElement('span');
      const rate = documentRef.createElement('span');
      type.textContent = row.shippingType;
      rate.textContent = row.rate;
      item.append(type, rate);
      rowsElement.append(item);
    });
  }
  if (warningsElement) {
    warningsElement.replaceChildren();
    warnings.forEach((warning) => {
      const item = documentRef.createElement('li');
      item.textContent = warning;
      warningsElement.append(item);
    });
  }

  result.hidden = false;
  return headingElement;
}

function showUnavailable(root) {
  const strings = estimatorStrings(root);
  setResultContent(root, {
    heading: strings.rulesLoadFailure,
    warnings: [strings.rulesLoadFailure],
    disclaimer: strings.checkoutAuthority,
  });
}

function restoreStoredZip(input) {
  try {
    const zip = globalThis.localStorage?.getItem('shopify-demo-shipping-zip');
    if (normalizeZip(zip)) input.value = zip;
    return true;
  } catch {
    return false;
  }
}

function persistZip(zip) {
  try {
    globalThis.localStorage?.setItem('shopify-demo-shipping-zip', zip);
    return true;
  } catch {
    return false;
  }
}

async function initializeShippingEstimator() {
  const dataElement = document.querySelector('[data-shipping-estimator-data]');
  const root = document.querySelector('.cart');
  const form = document.querySelector('[data-shipping-estimator-form]');
  const input = form?.querySelector('[data-shipping-zip]');
  const submit = form?.querySelector('[data-shipping-estimate-submit]');
  if (!dataElement || !root || !form || !input || !submit) return;

  let data;
  try {
    data = JSON.parse(dataElement.textContent);
  } catch {
    showUnavailable(form);
    return;
  }

  const formatCurrency = getCurrencyFormatter();
  renderShippingGroups(root, Object.values(groupCartItems(data.items || [])), data.config || {}, formatCurrency);
  if (!restoreStoredZip(input)) {
    showUnavailable(form);
    return;
  }

  let regionRules;
  try {
    const response = await fetch(data.rulesUrl);
    if (!response.ok) throw new Error('Shipping rules request failed');
    const rules = await response.json();
    if (!Array.isArray(rules?.regions)) throw new Error('Shipping rules are invalid');
    regionRules = rules.regions;
  } catch {
    showUnavailable(form);
    return;
  }

  const submitEstimate = () => {
    const zip = normalizeZip(input.value);
    const strings = estimatorStrings(form);
    if (!zip) {
      setResultContent(form, { heading: strings.invalidZip, warnings: [strings.invalidZip] });
      input.focus();
      return;
    }

    const estimate = estimateShipping(data.items || [], zip, data.config || {}, regionRules);
    renderShippingGroups(root, estimate.groups, data.config || {}, formatCurrency);
    const rows = formatEstimateRows(estimate).map((row) => ({
      shippingType: strings.groupLabels[row.shippingType] || strings.groupLabels.unknown,
      rate: row.available ? formatCurrency(row.rateCents) : strings.unavailable,
    }));
    const warnings = estimate.warnings.map((warning) => warningMessage(warning, strings));
    const resultHeading = setResultContent(form, {
      heading: strings.resultHeading,
      region: strings.regionTemplate.replace('[region]', estimate.region.label),
      rows,
      total: estimate.totalCents === null ? strings.unavailable : formatCurrency(estimate.totalCents),
      warnings,
      disclaimer: strings.checkoutAuthority,
    });
    if (!persistZip(zip)) {
      showUnavailable(form);
      return;
    }
    resultHeading?.focus();
  };

  submit.addEventListener('click', submitEstimate);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitEstimate();
    }
  });
}

// Keep this module import-safe in Node while progressively enhancing cart pages in browsers.
if (typeof document !== 'undefined') {
  globalThis.ShippingEstimator = {
    normalizeZip,
    classifyZip,
    calculateThreshold,
    groupCartItems,
    estimateShipping,
    formatEstimateRows,
    renderShippingGroups,
  };
  initializeShippingEstimator();
}
