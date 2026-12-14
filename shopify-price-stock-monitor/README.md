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

## When removals are suppressed

Partial scrapes, temporary store rate limits (`429`/`503`), or hitting `maxProductsPerStore` can make a naive diff engine fire hundreds of bogus "product removed" alerts and corrupt your baseline.

`src/diff.mjs` enforces two strict guards automatically:
1. **Incomplete-snapshot suppression:** Whenever `currentSnapshot.incomplete === true` (run failed, Apify charge limit hit, store error, or `maxProductsPerStore` cap reached), all `removed_product` alerts are suppressed while still reporting real price/stock changes on products that *were* fetched.
2. **>40% drop circuit breaker:** Even if no error flag was set, if the current product count drops by **more than 40%** compared to the previous baseline, `removed_product` alerts are suppressed and missing products stay in the baseline. Observed prices and availability can still advance.

## Quick start

Run from the folder containing `src/monitor.mjs`, with Node.js 22 or newer.

```sh
node src/monitor.mjs --demo
node src/monitor.mjs --stores example.com --max-products 100 --dry-run
```

The first command uses a local fixture. The second previews your input and spending limit. Neither reads credentials or calls Apify. For a live run, put an [Apify token](https://console.apify.com/settings/integrations) in your environment as `APIFY_TOKEN` and replace the sample domain with one you have permission to monitor.

```sh
node src/monitor.mjs --stores example.com --max-products 100
```

Use `--stores` or `STORE_URLS` for comma-separated URLs. `--max-products` or `MAX_PRODUCTS_PER_STORE` limits each store separately (default 100). To monitor a collection, use `--collection` or `COLLECTION_HANDLE`. Pass `--snapshot-dir` or `SNAPSHOT_DIR` to choose where to keep snapshots. Store and collection checks keep separate baselines. To send alerts, configure `SLACK_WEBHOOK_URL` or `DISCORD_WEBHOOK_URL`. The monitor returns a nonzero status for failed or unverified runs. Failed notifications can be retried and might be delivered twice if one channel succeeds and another fails.

## Daily checks with GitHub Actions

1. Use the repository as a template to make a **private** copy. Never put API tokens in your code. Leave the workflow's live box unchecked to test an offline sample.
2. In **Settings → Secrets and variables → Actions**, add `APIFY_TOKEN` as a secret. Optionally add the two notification URLs as secrets.
3. Add a repository variable `SHOPIFY_STORE_URLS` with the comma-separated store list, plus `MAX_PRODUCTS_PER_STORE`. Start small. Product limits apply to each domain on every run.
4. Run **Daily Shopify Price & Stock Monitor** manually with the live box checked and confirm the baseline. To opt into daily paid checks at 09:00 UTC, set `ENABLE_DAILY_MONITOR` to `true`. Set it to `false` to stop. GitHub runner and cache allowances depend on your plan.

The workflow stores snapshots in the Actions cache, so only use it with trusted collaborators. Cache eviction starts a new baseline. A dedicated private local directory provides more durable storage.

## Related links

- [Catalog and variant SKU export](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export)
- [Free Shopify store check](https://signalbeam.dev/shopify-checker?utm_source=github&utm_campaign=monitor-setup)
- [Store profile, app detection and pricing](https://apify.com/danhper/shopify-store-intelligence)
