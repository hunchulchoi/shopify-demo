import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('routes only /jest through a dedicated test-page service', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');

  assert.match(compose, /^  jest-page:/m);
  assert.match(compose, /Host\(`shopify-demo\.devfor\.link`\) && \(Path\(`\/jest`\) \|\| PathPrefix\(`\/jest\/`\)\)/);
  assert.doesNotMatch(compose, /PathPrefix\(`\/jest`\)/);
  assert.match(compose, /replacepathregex\.regex: "\^\/jest\/\?\(\.\*\)"/);
  assert.match(compose, /loadbalancer\.server\.port: "4173"/);
  assert.match(compose, /TEST_PAGE_HOST: 0\.0\.0\.0/);
});

test('Jest page image contains no store credentials or theme source', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile.jest', import.meta.url), 'utf8');

  assert.doesNotMatch(dockerfile, /COPY\s+\.\s+/);
  assert.doesNotMatch(dockerfile, /\.env|SHOPIFY_CLI_THEME_TOKEN/);
  assert.match(dockerfile, /COPY tests/);
  assert.match(dockerfile, /COPY theme\/assets\/shipping-estimator\.js/);
});

test('test page keeps module requests under the /jest route', async () => {
  const html = await readFile(new URL('./shipping-estimator.html', import.meta.url), 'utf8');

  assert.match(html, /<base href="\/jest\/">/);
  assert.match(html, /src="tests\/shipping-estimator-page\.mjs"/);
});

test('test page identifies itself as a development-only public lab', async () => {
  const html = await readFile(new URL('./shipping-estimator.html', import.meta.url), 'utf8');

  assert.match(html, /Development-only public lab\./);
  assert.doesNotMatch(html, /Local-only harness\./);
});

test('ZIP field offers representative regional examples', async () => {
  const html = await readFile(new URL('./shipping-estimator.html', import.meta.url), 'utf8');

  assert.match(html, /<input id="zip"[^>]*list="zip-examples"/);
  assert.match(html, /<datalist id="zip-examples">/);
  for (const zip of ['10001', '99501', '96815', '96205', '00601']) {
    assert.match(html, new RegExp(`<option value="${zip}"`));
  }
});
