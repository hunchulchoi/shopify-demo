import { describe, expect, test } from '@jest/globals';
import { calculateScenario } from '../shipping-estimator-page-model.mjs';
import { scenarios } from '../fixtures/shipping-scenarios.mjs';

describe('shipping estimator test-page scenarios', () => {
  test.each(scenarios)('$name', (scenario) => {
    const result = calculateScenario(scenario);

    expect(result.region.code).toBe(scenario.expected.region);
    expect(result.totalCents).toBe(scenario.expected.totalCents);
    expect(result.warnings).toEqual(scenario.expected.warnings);
  });
});
