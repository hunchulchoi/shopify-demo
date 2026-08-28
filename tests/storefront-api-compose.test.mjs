import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('routes exact Ajax paths to an isolated service', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');
  const storefrontApi = compose.slice(0, compose.indexOf('\n  theme:'));

  assert.match(compose, /^  storefront-api:/m);
  assert.match(storefrontApi, /dockerfile: Dockerfile\.storefront-api/);
  assert.match(storefrontApi, /SHOPIFY_FLAG_STORE_PASSWORD: \$\{SHOPIFY_FLAG_STORE_PASSWORD:\?/);
  assert.match(storefrontApi, /PathRegexp\(`\^\/products\/\[a-z0-9]\[a-z0-9-]\*\\\.js\$`\)/);
  for (const path of [
    '/search/suggest.json',
    '/cart.js',
    '/cart/add.js',
    '/cart/change.js',
    '/cart/update.js',
    '/cart/clear.js',
  ]) {
    assert.match(storefrontApi, new RegExp(`Path\\(\\\`${path.replace('.', '\\.')}\\\`\\)`));
  }
  assert.match(storefrontApi, /healthcheck:\n\s+test: \["CMD", "node", "-e", .*\/healthz/);
  assert.match(storefrontApi, /networks:\n\s+- traefik/);
  assert.match(storefrontApi, /traefik\.docker\.network: "traefik_default"/);
  assert.match(storefrontApi, /shopify-demo-storefront-api\.tls: "true"/);
  assert.match(storefrontApi, /shopify-demo-storefront-api\.priority: "200"/);
  assert.match(storefrontApi, /loadbalancer\.server\.port: "4180"/);
  assert.doesNotMatch(storefrontApi, /^\s+volumes:/m);

  assert.match(compose, /traefik\.http\.routers\.shopify-demo\.rule: "Host\(`shopify-demo\.devfor\.link`\)"/);
  assert.match(compose, /traefik\.http\.routers\.shopify-demo-jest\.rule: "Host\(`shopify-demo\.devfor\.link`\) && PathPrefix\(`\/jest`\)"/);
});

test('proxy image copies only runtime source', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile.storefront-api', import.meta.url), 'utf8');

  assert.match(dockerfile, /COPY storefront-api/);
  assert.doesNotMatch(dockerfile, /COPY\s+\.\s+/);
  assert.doesNotMatch(dockerfile, /theme|tests|\.env/);
});
