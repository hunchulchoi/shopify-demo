# Shopify Theme Development Instructions

## Project scope

This repository is for theme development against the Shopify development store:

- Store: `US Food Shipping Dev`
- Domain: `us-food-shipping-dev.myshopify.com`
- Theme source: `theme/`
- Production/live theme: `Horizon` (`#156516974729`)

Never modify, push to, or publish the live `Horizon` theme. Use only a development theme during normal work. If a persistent remote preview is needed, push an unpublished theme with `npm run theme:push:unpublished`.

## Development commands

```bash
npm run theme:dev
npm run theme:check
npm run theme:push:unpublished
```

Run `npm run theme:check` after editing Liquid, JSON templates, sections, blocks, snippets, CSS, or JavaScript.

## Test products

The development store contains these active products with inventory 100:

| Product | Price | Weight | `custom.temperature_type` | `custom.shipping_type` |
|---|---:|---:|---|---|
| `[TEST] Ambient Pantry Box` | $24.99 | 2 lb | `ambient` | `ground` |
| `[TEST] Refrigerated Meal Kit` | $39.99 | 3 lb | `refrigerated` | `cold` |
| `[TEST] Frozen Dumplings` | $29.99 | 4 lb | `frozen` | `frozen` |
| `[TEST] Free Shipping Snack Bundle` | $109.00 | 5 lb | `ambient` | `free` |
| `[TEST] Heavy Value Pack` | $79.99 | 15 lb | `ambient` | `ground` |
| `[TEST] Restricted Frozen Seafood` | $59.99 | 6 lb | `frozen` | `restricted` |

Use the product metafields rather than title, tags, or handles when rendering temperature or shipping behavior in the theme.

## Theme conventions

- Keep merchant-editable content in section/block settings and locale files.
- Avoid hard-coded store URLs, product IDs, theme IDs, prices, and shipping claims.
- Render translated strings through locale keys where practical.
- Preserve Shopify section rendering and Theme Editor compatibility.
- Prefer small reusable snippets and blocks over duplicated Liquid.
- Keep JavaScript progressive-enhancement friendly.
- Do not implement authoritative shipping-rate calculations in Liquid. The theme may display estimates or labels, but checkout rates must come from Shopify shipping settings or a delivery app.

## Safety

- Do not publish a theme without explicit approval.
- Do not delete products, metafield definitions, themes, or store settings.
- Do not add real payment credentials or customer data.
