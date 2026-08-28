# Shopify Demo Theme

Shopify theme development workspace for `us-food-shipping-dev.myshopify.com`.

## Start development

```bash
npm install
npm run theme:dev
```

Shopify CLI uploads `theme/` as a development theme and prints local preview, Theme Editor, and shareable preview URLs.

## Start with Docker and Traefik

The Docker development server is routed through the external `traefik_default`
network at `https://shopify-demo.devfor.link`.

Create a Theme Access password and provide it as an environment variable before
starting the service. Compose stops with an explanatory error when it is absent:

```bash
export SHOPIFY_CLI_THEME_TOKEN='your-theme-access-password'
export SHOPIFY_FLAG_STORE_PASSWORD='your-storefront-password'
docker compose up --build
```

Theme files are bind-mounted, so local edits continue to hot reload. Keep the
tokens outside the repository; `.env` files are excluded from the Docker build
context. `SHOPIFY_FLAG_STORE_PASSWORD` is required only while storefront
password protection is enabled under **Online Store > Preferences**. When
Theme Editor JSON differs, the container keeps the local repository files and
uploads them to the development theme.

Stop the development server with:

```bash
docker compose down
```

This command creates or updates only a Shopify development theme. It does not
publish the live `Horizon` theme.

### Operate the storefront Ajax API proxy

The public proxy needs `SHOPIFY_FLAG_STORE_PASSWORD` in `.env` to be the real
Shopify storefront password configured under **Online Store > Preferences**.
An arbitrary API token does not authenticate the password-protected storefront.
The proxy service authenticates server-side and never pushes or publishes a
Shopify theme.

Build and start the proxy service in the existing Compose project:

```bash
docker compose --project-name shopify-demo --env-file .env up -d --build storefront-api
```

The proxy accepts only these seven storefront Ajax routes:

- `GET /products/{handle}.js`
- `GET /search/suggest.json`
- `GET /cart.js`
- `POST /cart/add.js`
- `POST /cart/update.js`
- `POST /cart/change.js`
- `POST /cart/clear.js`

Verify product JSON, predictive search, an isolated cart
add/read/update/change/clear flow, and the normal theme and Jest routes on the
public development domain:

```bash
npm run test:proxy:smoke
```

The smoke test uses its own cookie jar and clears its test cart. Override the
target only when testing another authorized development deployment:

```bash
STOREFRONT_PUBLIC_URL=https://development.example.com npm run test:proxy:smoke
```

Roll back the public Ajax API routes by stopping only the proxy service. The
theme and Jest services remain running:

```bash
docker compose --project-name shopify-demo stop storefront-api
```

## Validate

```bash
npm test
npm run theme:check
docker compose up -d --build
```

## Cart shipping estimator

The Cart section provides a ZIP-based shipping **estimate** for the development
theme. Shopify Checkout remains the authority for available shipping methods
and final charges; this theme does not calculate, submit, or synchronize
Checkout rates.

Configure the estimator in **Online Store > Themes > Customize > Cart** by
selecting the Cart section. Rates, thresholds, and the regional surcharge are
stored as integer cents. The default example configuration is:

| Group | Rate | Free-shipping threshold |
| --- | ---: | ---: |
| Ground | $12.99 | $100.00 |
| Refrigerated | $24.99 | $150.00 |
| Frozen | $34.99 | $200.00 |
| Free | $0.00 | Always free |
| Restricted | No estimate | Not applicable |

Ground adds a $20.00 example surcharge for Alaska and Hawaii. Refrigerated,
frozen, restricted, unknown, military, and unsupported-destination cases fail
closed: the estimate total is unavailable rather than guessed. These values
are examples, not delivery promises.

Shipping behavior comes only from product metafields:

- `custom.temperature_type`: `ambient`, `refrigerated`, or `frozen`
- `custom.shipping_type`: `ground`, `cold`, `frozen`, `free`, or `restricted`

Blank or unknown shipping types are unavailable. The estimator is progressive
enhancement only: cart Update, Remove, and Checkout continue to use Shopify's
standard controls without JavaScript, and estimates are never written to cart
attributes, line-item properties, or Checkout fields.

## Codex

Start Codex from the repository root so it reads `AGENTS.md`:

```bash
cd /Users/hunchulchoi/projects/workspace/myside/shopify-demo
codex
```

The live `Horizon` theme must not be edited or published from this project.
