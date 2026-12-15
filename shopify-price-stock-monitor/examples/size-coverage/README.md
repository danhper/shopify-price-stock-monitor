# Check the sizes shoppers can still buy

A tee can still appear available when only XL remains. If most customers buy S, M or L, that distinction matters before sending traffic to a particular color. Use this report to review a promotion or spot a disagreement between a feed and the store.

[Try the sample in your browser](https://signalbeam.dev/shopify-size-availability?source=github) or run it locally. Both paths use the same code. Neither requires an account or sends files to a server.

## Run the fictional example

From the repository root, using Node.js 22 or later, run the following. The sample uses [15 offers](feed.csv) and a [matching Shopify export format](catalog.json). No network access is required.

```sh
node --input-type=module <<'NODE'
import { readFileSync } from "node:fs";
import { sizeCoverage } from "./shopify-price-stock-monitor/src/size-coverage.mjs";
const sample = "./shopify-price-stock-monitor/examples/size-coverage/";
const feed = readFileSync(sample + "feed.csv", "utf8");
const catalog = JSON.parse(readFileSync(sample + "catalog.json", "utf8"));
const report = sizeCoverage(feed, { coreSizes: ["S", "M", "L"], catalog });
console.table(report.groups.map(({color, status, reason}) => ({color, status, reason})));
NODE
```

| Color | What the check finds | Suggested review |
| --- | --- | --- |
| Olive | S, M and L are sold out. XL is available. | Check whether the planned promotion still fits. |
| Ink | All three sizes are available. | Confirm stock in the target market. |
| Clay | Every listed size is sold out. | Review the offer availability. |
| Pine | No M row in the feed. | Check whether M exists for this product. |
| Marine | The feed and catalog disagree on M. | Check the exact variant and snapshot time. |

Omit `catalog` to analyze only the claims in your feed. Marine will then appear fully stocked. This is why an independent check can help.

## Use your own feed

1. Export a complete UTF-8 CSV or TSV for one authorized storefront, market, language and currency. Use the original `id`, `item_group_id`, `color`, `size`, `availability` and `link` columns. Include fields such as `size_system`, `size_type`, `fit` or `width` wherever they vary. Split the feed by product type if core sizes differ. Keep all rows for each group together.
2. Use direct HTTPS product links such as `https://demo.example/products/studio-tee?variant=31`. Keep the same hostname in the feed and catalog. Without an exact variant, the group needs review. Text from a variant title is never used to infer a match.
3. Choose up to 20 sizes. Letter case is ignored. Use one spelling consistently. A missing row, preorder or backorder needs review. A size counts as sold out only when expressly marked `out_of_stock`.
4. Optionally add a recent catalog for the same market. The [Shopify export builder](https://signalbeam.dev/shopify-checker?source=github#shopify-builder) prepares input for the paid Apify exporter. Choose catalog only, keep sold-out products, set limits, check the price in Console and download raw JSON. A 25-product snapshot costs up to $0.02 in product fees. A 2,000-product snapshot costs up to $1.60. The current product price includes platform usage for that run. A repeated export can charge again. Unmatched rows go to review.
5. Download the review CSV and import ID columns as text. Check the source links and snapshot dates before acting. The browser accepts a feed up to 8 MiB and 20,000 offers and an optional raw JSON file up to 16 MiB. It cannot confirm the stock seen by every shopper or determine whether Google approved an offer.

## Optional custom labels

Only choose a [custom label](https://support.google.com/merchants/answer/6324473?hl=en) after checking it is unused in both the feed and destination rules. Any preexisting value in that column blocks the whole proposal. The checker cannot see other feeds or account settings.

The sample proposal contains seven [original offer IDs](https://support.google.com/merchants/answer/6324405?hl=en). All four Olive offers share `size_thin`, including the remaining XL. All three Ink offers share `size_ready`. The other eight are omitted. A label describes the group. It does not indicate whether the individual offer can be purchased.

Review IDs, language and feed label before combining [supplemental data](https://support.google.com/merchants/answer/14990942?hl=en). Omission can leave an earlier value in place. The output contains no stock, price or campaign fields. Nothing is uploaded or applied.
