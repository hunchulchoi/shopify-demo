export function normalizeZip(value) {
  const normalized = String(value ?? '').trim();
  return /^\d{5}$/.test(normalized) ? normalized : '';
}

const SHIPPING_TYPES = new Set(['ground', 'cold', 'frozen', 'free', 'restricted']);
const CONFIGURED_TYPES = ['ground', 'cold', 'frozen'];
const REGION_CODES = new Set(['military', 'unsupported', 'alaska', 'hawaii']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function isValidItem(item) {
  return isRecord(item)
    && typeof item.key === 'string'
    && typeof item.title === 'string'
    && Number.isInteger(item.quantity)
    && item.quantity > 0
    && isNonNegativeInteger(item.linePriceCents)
    && typeof item.temperatureType === 'string'
    && typeof item.shippingType === 'string';
}

function isValidConfig(config) {
  return isRecord(config)
    && CONFIGURED_TYPES.every((shippingType) => (
      isRecord(config[shippingType])
      && isNonNegativeInteger(config[shippingType].rateCents)
      && isNonNegativeInteger(config[shippingType].thresholdCents)
    ))
    && isNonNegativeInteger(config.surchargeCents);
}

export function isValidEstimatorData(data) {
  return isRecord(data)
    && Array.isArray(data.items)
    && data.items.every(isValidItem)
    && isValidConfig(data.config)
    && typeof data.rulesUrl === 'string'
    && data.rulesUrl.trim().length > 0;
}

function isValidRange(range) {
  return Array.isArray(range)
    && range.length === 2
    && range.every((boundary) => Number.isInteger(boundary) && boundary >= 0 && boundary <= 99999)
    && range[0] <= range[1];
}

function isValidRegion(region) {
  return isRecord(region)
    && REGION_CODES.has(region.code)
    && typeof region.label === 'string'
    && region.label.trim().length > 0
    && Array.isArray(region.ranges)
    && region.ranges.length > 0
    && region.ranges.every(isValidRange);
}

export function isValidShippingRules(rules) {
  if (!isRecord(rules) || !Array.isArray(rules.regions) || !rules.regions.every(isValidRegion)) return false;
  const codes = new Set(rules.regions.map(({ code }) => code));
  return rules.regions.length === REGION_CODES.size
    && REGION_CODES.size === codes.size
    && [...REGION_CODES].every((code) => codes.has(code));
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
  }, Object.create(null));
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
    const knownType = SHIPPING_TYPES.has(group.shippingType) && group.shippingType !== 'restricted';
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
    const baseRateCents = group.shippingType === 'free' || threshold.qualified
      ? 0
      : (rule?.rateCents ?? 0);
    const rateCents = baseRateCents + surcharge;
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
  if (threshold.qualified && Number(group.rateCents) > 0) {
    return { state: 'regional-surcharge', progressPercent: threshold.progressPercent };
  }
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
    } else if (presentation.state === 'regional-surcharge') {
      if (message) message.textContent = message.dataset.thresholdRegionalSurcharge || '';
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

function getCurrencyFormatter(documentRef = globalThis.document) {
  const currency = globalThis.Shopify?.currency?.active || 'USD';
  const locale = documentRef?.documentElement?.lang || 'en-US';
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
    regionLabels: {
      contiguous: dataset.regionContiguous || '',
      alaska: dataset.regionAlaska || '',
      hawaii: dataset.regionHawaii || '',
      military: dataset.regionMilitary || '',
      unsupported: dataset.regionUnsupported || '',
    },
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
  const documentRef = root.ownerDocument || globalThis.document;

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

function setEstimatorControls(root, enabled) {
  const controls = root.querySelector('[data-shipping-estimator-controls]');
  const input = root.querySelector('[data-shipping-zip]');
  const submit = root.querySelector('[data-shipping-estimate-submit]');
  if (controls) controls.hidden = !enabled;
  if (input) input.disabled = !enabled;
  if (submit) submit.disabled = !enabled;
}

function showUnavailable(root) {
  setEstimatorControls(root, false);
  const strings = estimatorStrings(root);
  setResultContent(root, {
    heading: strings.rulesLoadFailure,
    warnings: [strings.rulesLoadFailure],
    disclaimer: strings.checkoutAuthority,
  });
}

function restoreStoredZip(input, storage) {
  try {
    const zip = storage?.getItem('shopify-demo-shipping-zip');
    if (normalizeZip(zip)) input.value = zip;
  } catch {}
}

function persistZip(zip, storage) {
  try {
    storage?.setItem('shopify-demo-shipping-zip', zip);
  } catch {}
}

function getStorage(options) {
  if (Object.prototype.hasOwnProperty.call(options, 'storage')) return options.storage;
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export async function initializeShippingEstimator(root, options = {}) {
  if (!root?.matches?.('.cart')) return;
  const dataElement = root.querySelector('[data-shipping-estimator-data]');
  const form = root.querySelector('[data-shipping-estimator-form]');
  const input = form?.querySelector('[data-shipping-zip]');
  const submit = form?.querySelector('[data-shipping-estimate-submit]');
  if (!dataElement || !root || !form || !input || !submit) return;
  if (root.dataset.shippingEstimatorInitialized === 'true') return;
  root.dataset.shippingEstimatorInitialized = 'true';
  setEstimatorControls(form, false);

  let data;
  try {
    data = JSON.parse(dataElement.textContent);
    if (!isValidEstimatorData(data)) throw new Error('Shipping estimator data is invalid');
  } catch {
    showUnavailable(form);
    return;
  }

  const formatCurrency = getCurrencyFormatter(root.ownerDocument);
  renderShippingGroups(root, Object.values(groupCartItems(data.items)), data.config, formatCurrency);
  const storage = getStorage(options);
  restoreStoredZip(input, storage);

  let regionRules;
  try {
    const fetchFn = options.fetchFn || globalThis.fetch;
    if (typeof fetchFn !== 'function') throw new Error('Shipping rules fetch is unavailable');
    const response = await fetchFn(data.rulesUrl);
    if (!response.ok) throw new Error('Shipping rules request failed');
    const rules = await response.json();
    if (!isValidShippingRules(rules)) throw new Error('Shipping rules are invalid');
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

    const estimate = estimateShipping(data.items, zip, data.config, regionRules);
    renderShippingGroups(root, estimate.groups, data.config, formatCurrency);
    const rows = formatEstimateRows(estimate).map((row) => ({
      shippingType: strings.groupLabels[row.shippingType] || strings.groupLabels.unknown,
      rate: row.available ? formatCurrency(row.rateCents) : strings.unavailable,
    }));
    const warnings = estimate.warnings.map((warning) => warningMessage(warning, strings));
    const resultHeading = setResultContent(form, {
      heading: strings.resultHeading,
      region: strings.regionTemplate.replace(
        '[region]',
        strings.regionLabels[estimate.region.code] || strings.regionLabels.unsupported,
      ),
      rows,
      total: estimate.totalCents === null ? strings.unavailable : formatCurrency(estimate.totalCents),
      warnings,
      disclaimer: strings.checkoutAuthority,
    });
    persistZip(zip, storage);
    resultHeading?.focus();
  };

  submit.addEventListener('click', submitEstimate);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitEstimate();
    }
  });
  setEstimatorControls(form, true);
}

function cartSections(scope) {
  if (scope?.matches?.('.cart')) return [scope];
  return Array.from(scope?.querySelectorAll?.('.cart') || []);
}

export function initializeShippingEstimators(scope, options = {}) {
  return Promise.all(cartSections(scope).map((root) => initializeShippingEstimator(root, options)));
}

const startedDocuments = new WeakSet();

export async function startShippingEstimators(documentRef, options = {}) {
  if (!documentRef) return;
  if (!startedDocuments.has(documentRef)) {
    startedDocuments.add(documentRef);
    documentRef.addEventListener('shopify:section:load', (event) => (
      initializeShippingEstimators(event.target, options)
    ));
  }
  await initializeShippingEstimators(documentRef, options);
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
  startShippingEstimators(document);
}
