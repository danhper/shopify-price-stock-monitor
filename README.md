# Shopify price and stock monitor

Track the price and availability of **each size and color** on a public Shopify storefront you have permission to monitor. The first live run saves a baseline. Later runs report price drops, restocks, new products and suspected removals. Optional Slack and Discord webhooks deliver the changes.

[Preview the store checker](https://signalbeam.dev/shopify-checker?utm_source=github&utm_campaign=shopify-monitor) · [Export a SKU spreadsheet](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export) · [Set up daily monitoring](shopify-price-stock-monitor/README.md#daily-checks-with-github-actions)

**Want to check a storefront first?** [Connect the free SiteLens MCP server](mcp/README.md#connect-sitelens) and ask `audit_domain` for visible Shopify markers, key pages and email DNS. The repository includes client setup examples. SiteLens runs at `https://signalbeam.dev/mcp` and needs no API key.

## Check a Google Shopping feed by size

[Try the size checker](https://signalbeam.dev/shopify-size-availability?source=github) to find styles that still have stock but lack the sizes shoppers buy most. Compare a feed with an optional raw Shopify snapshot, review missing variants and download a CSV. All processing stays in your browser.

The [offline example](shopify-price-stock-monitor/examples/size-coverage/) runs the same analysis with Node.js and a fictional feed. No API key or paid run is needed.

## Compare two exports without a token

[Try an example in your browser](https://signalbeam.dev/shopify-variant-watch?source=github). Select **Try the sample** to see an olive shirt come back in stock at a lower price. To use your own data, choose two JSON exports for the same store, market and collection. Filter by a product link with a variant ID or a pair like `demo.example,31`. Download the changes as a CSV or JSON report. Files and watchlists stay on your device.

[Shopify Variant Watch](skills/shopify-variant-watch/SKILL.md) is a free agent skill that works offline. Give it two dated JSON exports and optionally a list of exact store and variant IDs. It reports price changes, restocks and sold-out variants. Missing observations get their own status. It never contacts stores or starts a paid run.

You can also [download the standalone ZIP](https://signalbeam.dev/.well-known/agent-skills/shopify-variant-watch.zip). See the MIT terms for the [comparison skill](skills/shopify-variant-watch/LICENSE) and the [monitor](shopify-price-stock-monitor/LICENSE).

From this repository’s root, try the fictional sample with Node.js 22 or newer.

```sh
cd skills/shopify-variant-watch
node scripts/compare.mjs assets/before.json assets/after.json --watch assets/watch.json
```

For an agent, install the [skill directory](skills/shopify-variant-watch) or copy it into your client’s skills folder. Try asking “Which variants dropped in price and came back in stock? Show me the ones the second export missed.”

### Install in Gemini CLI

```sh
gemini extensions install https://github.com/danhper/shopify-price-stock-monitor
gemini skills list
```

Restart an open session and look for `shopify-variant-watch`. Try “Use shopify-variant-watch on its bundled before, after and watch files. Which variant came back in stock? Which entries need review?” The comparison script uses Node.js 22 or newer. It reads local files and prints JSON. The extension registers no remote tools and needs no Apify credentials.

To remove the extension, run `gemini extensions uninstall shopify-variant-watch`.

## Try the monitor offline

Use Node.js 22 or newer. After cloning, both monitor commands work offline without dependencies, tokens or spending.

```sh
git clone https://github.com/danhper/shopify-price-stock-monitor.git
cd shopify-price-stock-monitor/shopify-price-stock-monitor
node src/monitor.mjs --demo
node src/monitor.mjs --stores demo.signalbeam.example --max-products 10 --dry-run
```

The dry run previews the fixed ten-product Actor example with zero paid events. The separate `--demo` command compares two fictional snapshots and reports two changes on the same SKU. Neither command creates a baseline or sends alerts.

| SKU | Variant | Yesterday | Today | Change |
| --- | --- | --- | --- | --- |
| LIN-OLV-M | Olive / M | $80, sold out | $64, available | 20% price drop and restock |

**Live checks on your authorized store cost up to $0.02 for 25 products.** Daily checks at that limit cost up to $0.60 over 30 days at the $0.80 per 1,000 product base rate. Variants are included. Review the rate and any platform charges in Apify. The author publishes the paid Actor. There is no separate fee for this monitor.

When a shop has more products than your limit, the sample can change. The monitor compares prices and stock for products present in consecutive checks and keeps the last complete catalog for membership changes. Use `--collection` to focus the sample. A short or failed check stops before advancing the baseline.

[Set up your first live check](shopify-price-stock-monitor/README.md#run-a-live-check) · [See what happens at the limit](shopify-price-stock-monitor/README.md#how-the-baseline-works)

## Choose your workflow

- **One spreadsheet** — Open [the Apify example](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export) for fictional data. For a paid export, replace the demo URL with your authorized store and set a product cap. Download **CSV by SKU**. A store can omit SKUs or restrict its catalog.
- **Daily changes** — Use [the CLI or GitHub Actions](shopify-price-stock-monitor/). Catalog additions and removals require complete checks and a drop of no more than 40% from the last complete catalog. Storefront availability does not give exact inventory levels.
- **n8n and Slack** — [Set up daily alerts](#n8n-setup-and-charges) for a small sample of products.
- **Local development** — Run `node --test tests/*.test.mjs` from the inner directory.

Follow the website and API terms for each store. Public access alone does not grant permission to automate checks. Keep tokens, store lists and catalog snapshots private.

### n8n setup and charges

To test the alert rules offline, run `node --test shopify-price-stock-monitor/tests/n8n-alerts.test.mjs` from this repository’s root. The test simulates three changes across two variants without contacting Slack, Apify or a store.

1. Import the [inactive workflow](n8n/shopify-price-stock-alerts.json). In **Run Shopify Catalog Export**, select a Header Auth credential with `Authorization` set to `Bearer YOUR_APIFY_TOKEN`. With the supplied `demo.signalbeam.example` input, Apify returns ten fictional products with zero paid Actor events. The comparison step writes no history and sends no Slack alerts.
2. For **paid live checks**, replace the demo URL with one permitted HTTPS storefront. Keep `inStockOnly` off. At $0.0008 per product, the 10-product limit costs up to $0.008 per run or $0.24 over 30 runs. The request URL sets a [shared Apify cap](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post) of `maxTotalChargeUsd=0.01`. Review both limits and any platform costs. Inspect Apify Runs before retrying a timeout.
3. Choose a Slack credential and channel. Check the daily schedule and time zone before publishing. **Manual live tests can incur charges and do not save the baseline.** [n8n saves static data](https://docs.n8n.io/code/cookbook/builtin/get-workflow-static-data/) after successful triggered runs. The first scheduled live check for each store starts silently.

The workflow matches store, product ID and variant ID in consecutive samples. Price alerts require a change of at least 0.01 in the same known currency. Stock alerts require two explicit availability values. A gap breaks the comparison. “First seen” means the product was absent from the last 500 remembered IDs. The template compares up to 500 products per store. A capped sample can include older products. Use the CLI for larger catalogs or removal checks.

### Hiring alerts in n8n

1. Import [Daily ATS Hiring Signals & Salary Alerts](n8n/ats-hiring-signals-alerts.json) and keep it inactive. In **Run ATS & Remote Jobs Engine**, select a Header Auth credential with `Authorization` set to `Bearer YOUR_APIFY_TOKEN`.
2. Leave **Prepare hiring search** in `demo` mode. The [Jobs Actor](https://apify.com/danhper/ats-remote-jobs-engine) returns a fictional Platform Engineer in London and a Senior Data Engineer in the US from `careers.example`. Run only through **Filter Keywords, Salary & Deduplicate** to inspect the preview before setting up Slack. This calls Apify with zero job charges, skips employer requests and leaves Slack and alert history untouched.
3. For **paid alerts**, configure a private Slack channel and credential. Change `mode: 'demo'` to `mode: 'index'` in **Prepare hiring search**. The example searches indexed listings at `stripe.com`, `linear.app` and `anthropic.com` for the title word `engineer`. It makes no live employer checks. Review the daily 09:00 trigger and workflow time zone before publishing.

**At most $0.01 per run** for five saved jobs at $0.002 each, up to two per employer. Thirty such runs cost up to $0.30. Keep both job limits and the [Apify spending cap](https://docs.apify.com/api/v2/actor-run-sync-get-dataset-items-post) of `maxTotalChargeUsd=0.01`. A manual index test can charge and send Slack alerts. Automatic retries are off. Check Apify Runs before retrying a timeout or failed alert.

Edit `companyDomains` and `titleKeywords` in the same node. Any whole title word or phrase can match, ignoring case. Set `minSalaryUsd` to `150000` to require an estimated annual minimum of $150,000. A $130,000–$180,000 range and jobs missing a minimum both fail that filter. Leave it at `null` to include unknown pay. The Actor applies these filters and excluded IDs before charging. Alerts link to recognized posting paths. Review other links by job ID in Apify.

[n8n saves](https://docs.n8n.io/code/cookbook/builtin/get-workflow-static-data/) the last 5,000 alerted IDs after successful triggered runs. Manual tests, failed runs, lost history or expired IDs can lead to repeat charges. Unseen matches can include older postings. To also skip jobs already delivered on Apify, set `watchlistName` to a unique non-sensitive name such as `team-engineering` before the first paid run and reuse it. The named Apify queue retains up to 10,000 IDs across filters and stops when full. It records delivery even if Slack fails. Check the Apify dataset for missed alerts. Renaming or deleting the queue can repeat charges.

Test the sample offline with `node --test n8n/ats-hiring-signals-alerts.test.mjs` from the repository root. No credentials are needed.

### Other tools

The [Hiring Signals](https://hiring.signalbeam.dev/?utm_source=github) and [SiteLens](https://signalbeam.dev/?utm_source=github) endpoints work without sign-up. Try the [MCP setup guide](mcp/README.md), [hiring alert setup](#hiring-alerts-in-n8n) or [authenticated domain enrichment workflow](n8n/b2b-domain-enrichment-pipeline.json). The n8n examples use paid Apify products. Configure credentials and limits before publishing them.
