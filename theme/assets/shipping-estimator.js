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

// Keep this module import-safe in Node; browser initialization belongs to consumers.
if (typeof window !== 'undefined') {
  window.ShippingEstimator = { normalizeZip, classifyZip, calculateThreshold, groupCartItems, estimateShipping };
}
