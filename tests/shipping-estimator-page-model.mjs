import { estimateShipping } from '../theme/assets/shipping-estimator.js';
import { regionRules, shippingConfig } from './fixtures/shipping-scenarios.mjs';

export function calculateScenario({ items = [], zip = '' }) {
  return estimateShipping(items, zip, shippingConfig, regionRules);
}
