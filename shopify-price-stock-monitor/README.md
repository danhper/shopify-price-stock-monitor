# Shopify Price & Stock Monitor

Compare prices and stock by variant on public Shopify catalogs you have permission to monitor. The Node.js 22+ CLI and GitHub Actions template use Shopify Store Intelligence in catalog-only mode. Complete catalog checks can also detect product additions and removals. [Shopify Store Intelligence](https://apify.com/danhper/shopify-store-intelligence)

## Check popular sizes before a promotion

[Use the browser checker](https://signalbeam.dev/shopify-size-availability?source=github) or [try the local example](examples/size-coverage/). Compare colors and sizes in a Google Shopping feed, optionally with a Shopify snapshot. Export a review CSV or a proposed custom label file without uploading anything.

## Try it offline

Run from the folder containing `src/monitor.mjs`.

```sh
node src/monitor.mjs --demo
node src/monitor.mjs --stores demo.signalbeam.example --max-products 10 --dry-run
```

Use `--dry-run` to preview the exact input before spending anything. Unknown or repeated flags stop before any request. Supply a domain or the final HTTPS root for each store. A path, port, query, fragment or empty entry stops the whole check before a run or a snapshot update.

The offline demo shows a fictional price drop and restock. The dry run previews the separate ten-product Actor example with zero paid events. The CLI accepts `demo.signalbeam.example` and its `demo.signalbeam.dev` alias only in previews. Keep them separate from live stores. Neither command needs a token, starts a run, sends alerts or saves a baseline.

## Cost per live check

The base rate is $0.0008 per exported product, including all of its variants. Every live check starts one Actor run, even when prices and stock stay the same. The monitor sets the Apify run limit to $0.0008 × the product limit per store × the number of distinct storefront domains.

| Products across all monitored stores | At the base rate per check | Daily checks for 30 days |
| --- | ---: | ---: |
| 25 | $0.02 | $0.60 |
| 100 | $0.08 | $2.40 |
| 500 | $0.40 | $12.00 |
| 1,000 | $0.80 | $24.00 |

Apify requires a run ceiling of at least $0.01 for this Actor. At the base rate, the combined product limits must cover at least 13 products. Smaller ceilings fail before an Actor starts.

Check the Actor's current rates and your plan's platform charges before enabling paid checks. The JSON report shows the requested run ceiling and an estimate based on exported products. See Apify for the settled charge. [Apify run limits](https://docs.apify.com/api/v2/actors-runs-post)

## Run a live check

Live checks require written permission from Shopify and each merchant for this service to access the chosen public sources automatically and for your planned data use. Review the [Shopify terms](https://www.shopify.com/legal/terms), [API terms](https://www.shopify.com/legal/api-terms) and store terms. Ownership, a public page or an allowed robots rule alone is insufficient. This tool makes unsigned requests. Never supply cookies, signatures or private links.

Set `STORE_URLS` to the final HTTPS roots and preview the spending ceiling. Use the exact host, including `www` if applicable. Redirects to another origin stop the check.

```sh
node src/monitor.mjs --max-products 25 --dry-run
```

To start a **paid** check, set `APIFY_TOKEN` privately using [Apify token settings](https://console.apify.com/settings/integrations). The following command costs up to $0.02 per store in product charges.

```sh
node src/monitor.mjs --max-products 25 --authorized-sources
```

- Pass `--authorized-sources` or set `SHOPIFY_AUTHORIZED_SOURCES` to `true` only after confirming those permissions for the entire list. This sends `authorizedSources` to the Actor. It cannot grant or verify permission. Clear it whenever the scope changes.
- Set `--stores` or `STORE_URLS` to a comma-separated list of domains or HTTPS roots.
- Set `--max-products` or `MAX_PRODUCTS_PER_STORE` to the product limit for each store. The default is 100.
- Set `--collection` or `COLLECTION_HANDLE` to monitor the same Shopify collection handle on each selected store. Each storefront and collection scope has its own baseline.
- Set `--snapshot-dir` or `SNAPSHOT_DIR` to choose where to keep snapshots locally. The default is `snapshots`.
- Set `SLACK_WEBHOOK_URL` or `DISCORD_WEBHOOK_URL` to receive alerts.

## Check a saved pair

Use [Shopify Variant Watch](../skills/shopify-variant-watch/SKILL.md) for a free comparison of two dated snapshots. It works on the current `products` section of each file. Save a copy of the earlier snapshot before you refresh the monitor. You can restrict the report to exact variant IDs, including targets missing from both files. It never sends an alert or starts a live check.

## How the baseline works

Use the **same exact host** every time. For example, `shop.test` and `www.shop.test` need separate runs and separate `--snapshot-dir` paths. The CLI checks both the latest sample and any retained complete catalog before starting a paid run. Older snapshots work if the product URLs confirm the host. If they’re missing or disagree, keep those files and start in a fresh directory. An unexpected host in a new export also stops delivery and snapshot updates, but the run may already have incurred charges.

A successful check reaching the product limit is a **sample**. For example, 25 products at the exact $0.02 ceiling can use the entire budget. The first check saves those products, and later checks report price and stock changes for products observed in consecutive checks. Product order and sample membership can change. Samples keep any previous complete catalog available for future complete comparisons.

Catalog additions and removals require a complete previous catalog and a complete current catalog. A drop of more than 40% from the previous complete catalog withholds both alerts and keeps that catalog available. Price and stock changes on products observed in both checks can still be reported.

A failed Actor run, failed catalog page, unverified storefront, inconsistent output or spending limit reached before all stores hit their product limits stops the check before baseline updates. If a requested store returns no products, the monitor cannot verify its coverage from the Actor output. Check the final store URL and collection handle.

Delivery occurs before baselines advance. If a webhook fails after another channel already received an alert, the delivered alert can appear again. Review the run in Apify before starting another paid check after an error or timeout. A fresh live invocation starts a fresh billable run.

## Storefront and currency

Product links and market paths such as `/en-gb` are rejected. For a single collection, supply just the handle with `--collection`. Otherwise the check uses the root catalog. Confirm the same market for both checks, since stores can vary prices by location even within one currency.

A price alert requires two nonnegative prices and matching three-letter currency codes. When either code is missing or changes, each store’s JSON report shows how many variant comparisons it skipped in `diff.summary.priceComparisonsSkippedCurrency`. The monitor still reports changes between explicit in-stock and sold-out values.

The monitor alerts when the price changes by at least 0.01 in the store’s currency. It compares the original amounts and keeps extra decimal places in the alert. A move from KWD 10.004 to 10.006 stays below the threshold. The next move from 10.006 to 10.016 triggers an alert.

## Daily checks with GitHub Actions

1. Use the template to make a **private** copy. Open **Daily Shopify Price & Stock Monitor** and run it with **live** unchecked to try the offline demo.
2. In **Settings → Secrets and variables → Actions**, add `APIFY_TOKEN` as a secret. Add the optional notification URLs as secrets.
3. Set the repository variable `SHOPIFY_STORE_URLS` to authorized stores only. Choose `MAX_PRODUCTS_PER_STORE` and optionally `COLLECTION_HANDLE`. Once you have the written permissions above, set the repository variable `SHOPIFY_AUTHORIZED_SOURCES` to `true`. The default 100-product limit costs up to $0.08 per store per live run.
4. Use **Run workflow** on the default branch with **live** checked. Verify the spending limit in the job log and confirm that a complete or sampled baseline was saved.
5. Set `ENABLE_DAILY_MONITOR` to true to opt into a new paid check every day at 09:00 UTC. Set it to false to stop future scheduled checks. GitHub runner and cache allowances depend on your plan.

Re-running an existing workflow will stop before the paid step. For a new live check, use **Run workflow** and select **live** again. Successful live checks save baselines to the Actions cache. Use the cache with trusted collaborators. Cache eviction starts a fresh baseline. For durable local storage, use a dedicated private directory and one monitor process.

## Related links

- [Catalog and variant SKU export](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export)
- [Free Shopify store check](https://signalbeam.dev/shopify-checker?utm_source=github&utm_campaign=monitor-setup)
- [Store profile, app detection and pricing](https://apify.com/danhper/shopify-store-intelligence)
