import { scenarios, makeItem, shippingConfig } from './fixtures/shipping-scenarios.mjs';
import { calculateScenario } from './shipping-estimator-page-model.mjs';

const form = document.querySelector('#estimator-form');
const presets = document.querySelector('#presets');
const results = document.querySelector('#results');
const zipInput = document.querySelector('#zip');
const typeInput = document.querySelector('#shipping-type');
const amountInput = document.querySelector('#amount');

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const formatMoney = (cents) => money.format(cents / 100);

function render(result) {
  results.replaceChildren();
  const summary = document.createElement('div');
  summary.className = `summary ${result.ok ? 'ok' : 'warning'}`;
  const total = result.totalCents === null ? 'Unavailable' : formatMoney(result.totalCents);
  summary.textContent = `${result.region.label} · Estimated shipping ${total}`;
  results.append(summary);

  for (const group of result.groups) {
    const card = document.createElement('article');
    card.className = 'result-card';
    const remaining = group.threshold.remainingCents > 0
      ? `${formatMoney(group.threshold.remainingCents)} to free shipping`
      : 'Threshold reached';
    card.innerHTML = '<h3></h3><p class="rate"></p><p class="threshold"></p><div class="track"><span></span></div>';
    card.querySelector('h3').textContent = group.shippingType;
    card.querySelector('.rate').textContent = group.available ? formatMoney(group.rateCents) : 'Unavailable';
    card.querySelector('.threshold').textContent = remaining;
    card.querySelector('.track span').style.width = `${group.threshold.progressPercent}%`;
    results.append(card);
  }

  if (result.warnings.length) {
    const warning = document.createElement('p');
    warning.className = 'warning-list';
    warning.textContent = `Warnings: ${result.warnings.join(', ')}`;
    results.append(warning);
  }
}

function runCustom() {
  const amountCents = Math.max(0, Math.round(Number(amountInput.value) * 100));
  render(calculateScenario({ zip: zipInput.value, items: [makeItem(typeInput.value, amountCents)] }));
}

for (const scenario of scenarios) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = scenario.name;
  button.addEventListener('click', () => {
    zipInput.value = scenario.zip;
    render(calculateScenario(scenario));
  });
  presets.append(button);
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  runCustom();
});

document.querySelector('#rules').textContent = [
  `Ground ${formatMoney(shippingConfig.ground.rateCents)} / free at ${formatMoney(shippingConfig.ground.thresholdCents)}`,
  `Cold ${formatMoney(shippingConfig.cold.rateCents)} / free at ${formatMoney(shippingConfig.cold.thresholdCents)}`,
  `Frozen ${formatMoney(shippingConfig.frozen.rateCents)} / free at ${formatMoney(shippingConfig.frozen.thresholdCents)}`,
].join(' · ');

render(calculateScenario(scenarios[0]));
