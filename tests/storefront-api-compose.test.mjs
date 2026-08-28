import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('routes exact Ajax paths to an isolated service', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');

  assert.match(compose, /^  storefront-api:/m);
  assert.match(compose, /dockerfile: Dockerfile\.storefront-api/);
  assert.match(compose, /SHOPIFY_FLAG_STORE_PASSWORD: \$\{SHOPIFY_FLAG_STORE_PASSWORD:\?/);
  assert.match(compose, /PathRegexp\(`\/products\/\[a-z0-9-]\+\\\.js/);
  assert.match(compose, /Path\(`\/search\/suggest\.json`,`\/cart\.js`,`\/cart\/add\.js`,`\/cart\/change\.js`,`\/cart\/update\.js`,`\/cart\/clear\.js`\)/);
  assert.match(compose, /loadbalancer\.server\.port: "4180"/);
});

test('proxy image copies only runtime source', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile.storefront-api', import.meta.url), 'utf8');

  assert.match(dockerfile, /COPY storefront-api/);
  assert.doesNotMatch(dockerfile, /COPY\s+\.\s+/);
  assert.doesNotMatch(dockerfile, /theme|tests|\.env/);
});
