import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../theme/sections/collection.liquid', import.meta.url), 'utf8');

test('collection grid uses responsive card columns without a 500px minimum', () => {
  assert.match(source, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(source, /@media\s*\(max-width:\s*900px\)[\s\S]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(source, /@media\s*\(max-width:\s*600px\)[\s\S]*grid-template-columns:\s*1fr/);
  assert.doesNotMatch(source, /minmax\(500px/);
});

test('collection card images stay square and contained by their cards', () => {
  assert.match(source, /\.collection-product__image\s*\{[\s\S]*aspect-ratio:\s*1/);
  assert.match(source, /\.collection-product__image img\s*\{[\s\S]*object-fit:\s*cover/);
  assert.match(source, /\.collection-product\s*\{[\s\S]*overflow:\s*hidden/);
});
