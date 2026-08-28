import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('routes exact Ajax paths to an isolated service', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');
  const storefrontApi = compose.slice(0, compose.indexOf('\n  theme:'));

  assert.match(compose, /^  storefront-api:/m);
  assert.match(storefrontApi, /dockerfile: Dockerfile\.storefront-api/);
  assert.match(storefrontApi, /SHOPIFY_FLAG_STORE_PASSWORD: \$\{SHOPIFY_FLAG_STORE_PASSWORD:\?/);
  assert.match(storefrontApi, /STOREFRONT_API_AUTH_TIMEOUT_MS: "10000"/);
  assert.match(storefrontApi, /^    read_only: true$/m);
  assert.match(storefrontApi, /^    security_opt:\n      - no-new-privileges:true$/m);
  assert.match(storefrontApi, /^    cap_drop:\n      - ALL$/m);
  const ruleLabels = storefrontApi.match(/^\s+traefik\.http\.routers\.[^.]+\.rule:/gm) || [];
  assert.deepEqual(ruleLabels.map((label) => label.trim()), [
    'traefik.http.routers.shopify-demo-storefront-api.rule:',
  ]);
  const ruleMatch = /traefik\.http\.routers\.shopify-demo-storefront-api\.rule: >-\n\s+([^\n]+)/.exec(storefrontApi);
  assert.ok(ruleMatch);
  const rule = ruleMatch[1].trim();
  assert.equal(rule, 'Host(`shopify-demo.devfor.link`) && (PathRegexp(`^/products/[a-z0-9][a-z0-9-]*\\.js$`) || Path(`/search/suggest.json`) || Path(`/cart.js`) || Path(`/cart/add.js`) || Path(`/cart/change.js`) || Path(`/cart/update.js`) || Path(`/cart/clear.js`))');
  assert.deepEqual([...rule.matchAll(/\b([A-Z][A-Za-z]+)\(/g)].map((match) => match[1]), [
    'Host', 'PathRegexp', 'Path', 'Path', 'Path', 'Path', 'Path', 'Path',
  ]);
  assert.doesNotMatch(rule, /PathPrefix\(/);
  assert.match(storefrontApi, /healthcheck:\n\s+test: \["CMD", "node", "-e", .*\/healthz/);
  assert.match(storefrontApi, /networks:\n\s+- traefik/);
  assert.match(storefrontApi, /traefik\.docker\.network: "traefik_default"/);
  assert.match(storefrontApi, /shopify-demo-storefront-api\.tls: "true"/);
  assert.match(storefrontApi, /shopify-demo-storefront-api\.priority: "200"/);
  assert.match(storefrontApi, /loadbalancer\.server\.port: "4180"/);
  assert.doesNotMatch(storefrontApi, /^\s+volumes:/m);

  assert.match(compose, /traefik\.http\.routers\.shopify-demo\.rule: "Host\(`shopify-demo\.devfor\.link`\)"/);
  assert.match(compose, /traefik\.http\.routers\.shopify-demo-jest\.rule: "Host\(`shopify-demo\.devfor\.link`\) && \(Path\(`\/jest`\) \|\| PathPrefix\(`\/jest\/`\)\)"/);
});

test('proxy image copies only runtime source', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile.storefront-api', import.meta.url), 'utf8');

  assert.match(dockerfile, /COPY storefront-api/);
  assert.match(dockerfile, /^USER node$/m);
  assert.doesNotMatch(dockerfile, /COPY\s+\.\s+/);
  assert.doesNotMatch(dockerfile, /theme|tests|\.env/);
});
