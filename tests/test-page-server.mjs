import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const routes = new Map([
  ['/', './shipping-estimator.html'],
  ['/tests/shipping-estimator.html', './shipping-estimator.html'],
  ['/tests/shipping-estimator-page.mjs', './shipping-estimator-page.mjs'],
  ['/tests/shipping-estimator-page-model.mjs', './shipping-estimator-page-model.mjs'],
  ['/tests/fixtures/shipping-scenarios.mjs', './fixtures/shipping-scenarios.mjs'],
  ['/theme/assets/shipping-estimator.js', '../theme/assets/shipping-estimator.js'],
]);

const types = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const baseUrl = new URL('./', import.meta.url);
const host = process.env.TEST_PAGE_HOST || '127.0.0.1';

createServer((request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  const route = routes.get(pathname);
  if (!route) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  const fileUrl = new URL(route, baseUrl);
  const extension = fileURLToPath(fileUrl).match(/\.[^.]+$/)?.[0] || '';
  response.writeHead(200, { 'content-type': types[extension] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
  createReadStream(fileUrl).pipe(response);
}).listen(4173, host, () => {
  process.stdout.write(`Shipping estimator test page: http://${host}:4173\n`);
});
