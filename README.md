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

## Validate

```bash
npm run theme:check
```

## Codex

Start Codex from the repository root so it reads `AGENTS.md`:

```bash
cd /Users/hunchulchoi/projects/workspace/myside/shopify-demo
codex
```

The live `Horizon` theme must not be edited or published from this project.
