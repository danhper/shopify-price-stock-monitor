# Shopify price and stock monitor

Track the price and availability of **each size and color** on a public Shopify storefront. The first run saves a baseline. Later runs report price drops, restocks, new products and suspected removals. Optional Slack and Discord webhooks deliver the changes.

[Preview the store checker](https://signalbeam.dev/shopify-checker?utm_source=github&utm_campaign=shopify-monitor) · [Export a SKU spreadsheet](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export) · [Set up daily monitoring](shopify-price-stock-monitor/README.md#daily-checks-with-github-actions)

## Try it offline

Use Node.js 22 or newer. No dependencies, tokens, network access or spending for these two commands.

```sh
git clone https://github.com/danhper/shopify-price-stock-monitor.git
cd shopify-price-stock-monitor/shopify-price-stock-monitor
node src/monitor.mjs --demo
node src/monitor.mjs --stores example.com --max-products 100 --dry-run
```

The demo compares two fictional snapshots and reports two changes on the same SKU.

| SKU | Variant | Yesterday | Today | Change |
| --- | --- | --- | --- | --- |
| LIN-OLV-M | Olive / M | $80, sold out | $64, available | 20% price drop and restock |

**Live checks cost $0.80 per 1,000 products on Apify.** One 100-product store costs up to $0.08 per run or $2.40 over 30 daily checks at that rate. Variants are included. The author publishes the paid Actor. There is no separate fee for this monitor.

## Choose your workflow

- **One spreadsheet** — Open [the Apify example](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export), set the URL and product cap, then download **CSV by SKU**. A store can omit SKUs or restrict its catalog.
- **Daily changes** — Use [the CLI or GitHub Actions](shopify-price-stock-monitor/). A failed catalog page, a capped check or an unexpected drop over 40% suppresses removal alerts. Storefront availability does not give exact inventory levels.
- **n8n and Slack** — Import [the Shopify workflow](n8n/shopify-price-stock-alerts.json), set an HTTP Header Auth credential and choose a channel. The workflow compares only observed products. Use the CLI for removal detection or large catalogs.
- **Local development** — Run `node --test tests/*.test.mjs` from the inner directory.

Use only public sources you have permission to monitor. Keep tokens, store lists and catalog snapshots private.

### Other tools

The [Hiring Signals](https://hiring.signalbeam.dev/?utm_source=github) and [SiteLens](https://signalbeam.dev/?utm_source=github) endpoints work without sign-up. Try the [MCP setup guide](mcp/README.md), [hiring alerts](n8n/ats-hiring-signals-alerts.json) or [authenticated domain enrichment workflow](n8n/b2b-domain-enrichment-pipeline.json). The n8n examples use paid Apify products. Configure credentials and limits before publishing them.
