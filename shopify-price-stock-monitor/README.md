# Shopify Price & Stock Monitor

A zero-dependency Node.js 22+ tool and ready-to-fork GitHub Actions workflow that tracks competitor Shopify catalogs daily for **price drops, price increases, restocks, out-of-stock transitions, new launches, and catalog removals** — powered by [`danhper/shopify-store-intelligence`](https://apify.com/danhper/shopify-store-intelligence) in `catalog_only` mode.

## Cost Math (`catalog_only` mode: `$0.80 / 1,000 products`)

Each daily snapshot calls `danhper/shopify-store-intelligence` with `mode: "catalog_only"`, which charges `$0.0008` per exported product (with all variant SKUs, prices, compare-at discounts, and stock availability included inside each product record — no separate store-profile fee, no browser proxy costs):

| Monitored Catalog Size | Daily Cost | Monthly Cost (30 days) |
| --- | ---: | ---: |
| 100 products (e.g., 1 store or collection) | `$0.08 / day` | **`$2.40 / mo`** |
| **500 products** (e.g., 2–3 competitor stores) | **`$0.40 / day`** | **`$12.00 / mo`** |
| 1,000 products | `$0.80 / day` | **`$24.00 / mo`** |
| 2,500 products | `$2.00 / day` | **`$60.00 / mo`** |

> **Transparent billing note:** Every scheduled full snapshot processes the store's products and incurs product events even on days when no prices or stock levels change. Use `COLLECTION_HANDLE` or `MAX_PRODUCTS_PER_STORE` to cap spend predictably.

## Built-In Safety Guard (Zero False-Alarm Removal Alerts)

Partial scrapes, temporary store rate limits (`429`/`503`), or hitting `maxProductsPerStore` can make a naive diff engine fire hundreds of bogus "product removed" alerts and corrupt your baseline.

`src/diff.mjs` enforces two strict guards automatically:
1. **Incomplete-snapshot suppression:** Whenever `currentSnapshot.incomplete === true` (run failed, Apify charge limit hit, store error, or `maxProductsPerStore` cap reached), all `removed_product` alerts are suppressed while still reporting real price/stock changes on products that *were* fetched.
2. **>40% drop circuit breaker:** Even if no error flag was set, if the current product count drops by **more than 40%** compared to the previous baseline, `removed_product` alerts are suppressed and the previous healthy baseline in `snapshots/<store>.json` is **preserved** rather than overwritten.

## Quick Start (Local CLI)

Requires **Node.js 22+** (zero `npm install` needed).

```bash
export APIFY_TOKEN="apify_api_..."
export STORE_URLS="https://www.allbirds.com,https://colourpop.com"
export MAX_PRODUCTS_PER_STORE=500

# Optional: send Block Kit / Embed alerts to Slack or Discord
export SLACK_WEBHOOK_URL="https://hooks.slack.com/services/..."
# export DISCORD_WEBHOOK_URL="https://discord.com/api/webhooks/..."

# First run saves snapshots/<store>.json baselines (no noise)
node src/monitor.mjs

# Subsequent runs diff against snapshots/<store>.json and emit alerts + JSON report
node src/monitor.mjs
```

### CLI Options

```bash
node src/monitor.mjs \
  --stores "https://www.allbirds.com,https://colourpop.com" \
  --max-products 500 \
  --collection "best-sellers" \
  --snapshot-dir "./snapshots" \
  --dry-run
```

## Fork & Run Daily on GitHub Actions ($0 Hosting)

1. Copy this folder into a repository (or fork it).
2. In **Settings → Secrets and variables → Actions**:
   - Add **Secrets**:
     - `APIFY_TOKEN` — your Apify API token ([console.apify.com/settings/integrations](https://console.apify.com/settings/integrations))
     - `SLACK_WEBHOOK_URL` — Slack Incoming Webhook URL (optional)
     - `DISCORD_WEBHOOK_URL` — Discord Webhook URL (optional)
   - Add **Repository Variables**:
     - `SHOPIFY_STORE_URLS` — comma-separated list of Shopify URLs (e.g. `https://www.allbirds.com,https://colourpop.com`)
     - `MAX_PRODUCTS_PER_STORE` — e.g. `500`
3. Trigger **Actions → Daily Shopify Price & Stock Monitor → Run workflow** once to establish your initial `snapshots/*.json` baseline.
4. Every day at **09:00 UTC**, the workflow fetches fresh catalog snapshots, posts concise Slack/Discord alerts when prices or stock change, and commits updated baselines back to `snapshots/`.

## Running Tests

```bash
node --test tests/diff.test.mjs
```

## Related Apify Listings

- Full Actor: [`danhper/shopify-store-intelligence`](https://apify.com/danhper/shopify-store-intelligence)
- Pre-configured Catalog Export Task: [`danhper/shopify-products-catalog-export`](https://apify.com/danhper/shopify-products-catalog-export)
- Free Instant Shopify Checker: [`sitelens-ai.daniel-191.workers.dev/shopify-checker`](https://sitelens-ai.daniel-191.workers.dev/shopify-checker)
