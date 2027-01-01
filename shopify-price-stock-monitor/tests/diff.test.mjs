import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  diffSnapshots,
  formatDiscordPayload,
  formatMarkdownSummary,
  formatSlackBlocks,
  shouldPreserveBaseline,
} from '../src/diff.mjs';

function makeProduct(id, overrides = {}) {
  const handle = overrides.handle ?? `product-${id}`;
  const variants = overrides.variants ?? [
    {
      id: id * 100 + 1,
      title: 'Default / M',
      sku: `SKU-${id}-M`,
      price: 100,
      compareAtPrice: null,
      available: true,
      grams: 300,
    },
  ];
  const prices = variants.map((v) => v.price).filter((p) => typeof p === 'number');
  return {
    recordType: 'product',
    storeDomain: overrides.storeDomain ?? 'fixture.example',
    productId: id,
    handle,
    title: overrides.title ?? `Canvas Trainer ${id}`,
    url: overrides.url ?? `https://www.fixture.example/products/${handle}`,
    vendor: overrides.vendor ?? 'Fictional Outfitters',
    productType: overrides.productType ?? 'Shoes',
    tags: overrides.tags ?? ['runners'],
    publishedAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-12-14T00:00:00Z',
    inStock: variants.some((v) => v.available === true),
    priceMin: prices.length ? Math.min(...prices) : null,
    priceMax: prices.length ? Math.max(...prices) : null,
    compareAtPriceMax: null,
    maxDiscountPct: null,
    currency: 'currency' in overrides ? overrides.currency : 'USD',
    variantCount: variants.length,
    variants,
    images: [],
    descriptionText: 'A fictional canvas trainer.',
  };
}

function makeSnapshot(products, overrides = {}) {
  return {
    storeDomain: overrides.storeDomain ?? 'fixture.example',
    capturedAt: overrides.capturedAt ?? '2026-12-14T09:00:00.000Z',
    incomplete: overrides.incomplete ?? false,
    incompleteReasons: overrides.incompleteReasons ?? [],
    maxProductsPerStore: overrides.maxProductsPerStore ?? 500,
    products,
  };
}

describe('diffSnapshots — core change detection', () => {
  it('keeps the exact product host consistent across every observation, including the last complete catalog', () => {
    const www = makeProduct(1);
    const root = makeProduct(1, { url: 'https://fixture.example/products/product-1' });
    for (const [old, current] of [
      [[root], [www]], [[www], [root]], [null, [root, www]],
      [{ products: [www], incomplete: true, lastCompleteSnapshot: [root] }, [www]],
      [[www], [{ ...www, url: 'https://shop.test/products/product-1' }]],
    ]) assert.throws(() => diffSnapshots(old, current), /storefront host/i);
    assert.equal(diffSnapshots([www], [www]).summary.totalEvents, 0);
  });
  it('returns baseline report with zero alerts when no previous snapshot exists', () => {
    const current = makeSnapshot([makeProduct(1), makeProduct(2)]);
    const diff = diffSnapshots(null, current);

    assert.equal(diff.isBaseline, true);
    assert.equal(diff.currentProductCount, 2);
    assert.equal(diff.events.length, 0);
    assert.equal(diff.summary.totalEvents, 0);
    assert.equal(shouldPreserveBaseline(diff), false);
  });

  it('detects price_drop and price_increase across variants with exact percentages', () => {
    const prev = makeSnapshot([
      makeProduct(1, {
        title: 'Tree Dasher 2',
        variants: [
          { id: 101, title: 'Black / 10', sku: 'TD2-BLK-10', price: 135, compareAtPrice: null, available: true, grams: 400 },
          { id: 102, title: 'White / 10', sku: 'TD2-WHT-10', price: 100, compareAtPrice: null, available: true, grams: 400 },
        ],
      }),
    ]);

    const curr = makeSnapshot([
      makeProduct(1, {
        title: 'Tree Dasher 2',
        variants: [
          { id: 101, title: 'Black / 10', sku: 'TD2-BLK-10', price: 108, compareAtPrice: 135, available: true, grams: 400 },
          { id: 102, title: 'White / 10', sku: 'TD2-WHT-10', price: 115, compareAtPrice: null, available: true, grams: 400 },
        ],
      }),
    ]);

    const diff = diffSnapshots(prev, curr);
    assert.equal(diff.summary.priceDrops, 1);
    assert.equal(diff.summary.priceIncreases, 1);

    const drop = diff.events.find((e) => e.type === 'price_drop');
    assert.equal(drop.sku, 'TD2-BLK-10');
    assert.equal(drop.oldPrice, 135);
    assert.equal(drop.newPrice, 108);
    assert.equal(drop.priceDelta, -27);
    assert.equal(drop.pctChange, -20);
    assert.equal(drop.compareAtPrice, 135);

    const increase = diff.events.find((e) => e.type === 'price_increase');
    assert.equal(increase.sku, 'TD2-WHT-10');
    assert.equal(increase.oldPrice, 100);
    assert.equal(increase.newPrice, 115);
    assert.equal(increase.priceDelta, 15);
    assert.equal(increase.pctChange, 15);
  });

  it('detects restock (false -> true) and out_of_stock (true -> false) while ignoring unknown availability', () => {
    const prev = makeSnapshot([
      makeProduct(1, {
        variants: [
          { id: 201, title: 'Size 9', sku: 'SKU-9', price: 98, compareAtPrice: null, available: false, grams: 300 },
          { id: 202, title: 'Size 10', sku: 'SKU-10', price: 98, compareAtPrice: null, available: true, grams: 300 },
          { id: 203, title: 'Size 11', sku: 'SKU-11', price: 98, compareAtPrice: null, available: null, grams: 300 },
        ],
      }),
    ]);

    const curr = makeSnapshot([
      makeProduct(1, {
        variants: [
          { id: 201, title: 'Size 9', sku: 'SKU-9', price: 98, compareAtPrice: null, available: true, grams: 300 },
          { id: 202, title: 'Size 10', sku: 'SKU-10', price: 98, compareAtPrice: null, available: false, grams: 300 },
          { id: 203, title: 'Size 11', sku: 'SKU-11', price: 98, compareAtPrice: null, available: true, grams: 300 },
        ],
      }),
    ]);

    const diff = diffSnapshots(prev, curr);
    assert.equal(diff.summary.restocks, 1);
    assert.equal(diff.summary.outOfStock, 1);
    assert.equal(diff.summary.totalEvents, 2);

    const restock = diff.events.find((e) => e.type === 'restock');
    assert.equal(restock.variantId, 201);
    assert.equal(restock.oldAvailable, false);
    assert.equal(restock.newAvailable, true);

    const oos = diff.events.find((e) => e.type === 'out_of_stock');
    assert.equal(oos.variantId, 202);
    assert.equal(oos.oldAvailable, true);
    assert.equal(oos.newAvailable, false);
  });

  it('detects new_product and removed_product on complete snapshots within normal drop bounds', () => {
    const prevProducts = Array.from({ length: 10 }, (_, idx) => makeProduct(idx + 1));
    // Remove product #10 (10% drop <= 40%) and add product #11
    const currProducts = [...prevProducts.slice(0, 9), makeProduct(11, { title: 'Canvas Trainer Pro' })];

    const diff = diffSnapshots(makeSnapshot(prevProducts), makeSnapshot(currProducts));

    assert.equal(diff.summary.removalsSuppressed, false);
    assert.equal(diff.summary.newProducts, 1);
    assert.equal(diff.summary.removedProducts, 1);
    assert.equal(diff.events.find((e) => e.type === 'new_product')?.productId, 11);
    assert.equal(diff.events.find((e) => e.type === 'removed_product')?.productId, 10);
    assert.equal(shouldPreserveBaseline(diff), false);
  });
});

describe('diffSnapshots — CRITICAL removal suppression guards', () => {
  it('suppresses removed_product alerts when currentSnapshot.incomplete === true', () => {
    const prevProducts = Array.from({ length: 10 }, (_, idx) => makeProduct(idx + 1));
    // Product #10 missing + product #1 has a real price drop, but current snapshot is flagged incomplete
    const currProducts = [
      makeProduct(1, {
        variants: [
          { id: 101, title: 'Default / M', sku: 'SKU-1-M', price: 80, compareAtPrice: 100, available: true, grams: 300 },
        ],
      }),
      ...prevProducts.slice(1, 9),
    ];

    const diff = diffSnapshots(
      makeSnapshot(prevProducts),
      makeSnapshot(currProducts, { incomplete: true, incompleteReasons: ['hit_max_products_cap_500'] }),
    );

    assert.equal(diff.summary.removalsSuppressed, true);
    assert.ok(diff.summary.suppressionReasons.includes('current_snapshot_incomplete'));
    assert.equal(diff.summary.removedProducts, 0);
    assert.equal(diff.summary.removedProductsSuppressed, 1);
    assert.equal(diff.events.filter((e) => e.type === 'removed_product').length, 0);

    // Real price drop on fetched product #1 is still surfaced
    assert.equal(diff.summary.priceDrops, 1);
    assert.equal(shouldPreserveBaseline(diff), true);
  });

  it('suppresses removed_product alerts when current product count drops by >40% unexpectedly', () => {
    const prevProducts = Array.from({ length: 10 }, (_, idx) => makeProduct(idx + 1));
    // Only 5 products returned (50% drop > 40% threshold), even though incomplete flag is false
    const currProducts = prevProducts.slice(0, 5);

    const diff = diffSnapshots(makeSnapshot(prevProducts), makeSnapshot(currProducts, { incomplete: false }));

    assert.equal(diff.summary.removalsSuppressed, true);
    assert.equal(diff.summary.removedProducts, 0);
    assert.equal(diff.summary.removedProductsSuppressed, 5);
    assert.equal(diff.events.filter((e) => e.type === 'removed_product').length, 0);
    assert.match(diff.summary.suppressionReasons[0], /unexpected_count_drop_50pct_exceeds_40pct/);
    assert.equal(shouldPreserveBaseline(diff), true);
  });

  it('suppresses removed_product alerts when current snapshot is empty (100% drop)', () => {
    const prevProducts = Array.from({ length: 5 }, (_, idx) => makeProduct(idx + 1));
    const diff = diffSnapshots(makeSnapshot(prevProducts), makeSnapshot([]));

    assert.equal(diff.summary.removalsSuppressed, true);
    assert.equal(diff.summary.removedProducts, 0);
    assert.equal(diff.summary.removedProductsSuppressed, 5);
    assert.equal(shouldPreserveBaseline(diff), true);
  });

  it('allows removal alerts at exact 40% boundary (not strictly greater than 40%) on complete snapshot', () => {
    const prevProducts = Array.from({ length: 10 }, (_, idx) => makeProduct(idx + 1));
    // 6 remaining = 40% drop (not > 40%)
    const currProducts = prevProducts.slice(0, 6);

    const diff = diffSnapshots(makeSnapshot(prevProducts), makeSnapshot(currProducts, { incomplete: false }));

    assert.equal(diff.summary.removalsSuppressed, false);
    assert.equal(diff.summary.removedProducts, 4);
    assert.equal(shouldPreserveBaseline(diff), false);
  });
});

describe('formatters — Slack, Discord, and Markdown', () => {
  it('carries fictional labels into previews, events and every alert format', () => {
    const row = makeProduct(1, { storeDomain: 'shop.test', url: 'https://shop.test/products/product-1' });
    const next = { ...row, variants: [{ ...row.variants[0], price: 75 }] };
    const diff = diffSnapshots([{ ...row, synthetic: true }], [next]);
    assert.equal(diff.synthetic, true);
    assert.equal(diff.events[0].synthetic, true);
    assert.match(formatSlackBlocks(diff).text, /Fictional/);
    assert.match(formatSlackBlocks(diff).blocks[0].text.text, /Fictional/);
    assert.match(formatDiscordPayload(diff).embeds[0].title, /Fictional/);
    assert.match(formatMarkdownSummary(diff), /Fictional/);
    assert.equal(diffSnapshots(null, [makeProduct(1)]).synthetic, true);
    assert.equal(diffSnapshots([row], [next]).synthetic, undefined);
  });

  it('formats concise Slack Block Kit, Discord Embed, and Markdown summaries including suppression warnings', () => {
    const prevProducts = Array.from({ length: 10 }, (_, idx) => makeProduct(idx + 1));
    const currProducts = [
      makeProduct(1, {
        title: 'Canvas Trainer Go',
        variants: [
          { id: 101, title: 'Navy / 10', sku: 'CTG-NVY-10', price: 79, compareAtPrice: 110, available: true, grams: 350 },
        ],
      }),
      ...prevProducts.slice(1, 5),
    ];

    const diff = diffSnapshots(makeSnapshot(prevProducts), makeSnapshot(currProducts));
    const slack = formatSlackBlocks(diff);
    const discord = formatDiscordPayload(diff);
    const markdown = formatMarkdownSummary(diff);

    assert.ok(Array.isArray(slack.blocks));
    assert.ok(slack.text.includes('fixture.example'));
    assert.ok(slack.blocks.some((b) => b.text?.text?.includes('Removal alerts suppressed')));
    assert.ok(slack.blocks.some((b) => b.text?.text?.includes('CTG-NVY-10')));

    assert.equal(discord.embeds.length, 1);
    assert.ok(discord.embeds[0].description.includes('Removal alerts suppressed'));
    assert.ok(discord.embeds[0].description.includes('$79.00'));

    assert.ok(markdown.includes('Price Drops (1)'));
    assert.ok(markdown.includes('Removal alerts suppressed'));
  });
});

it('changing the storefront currency cannot produce a false price drop or Slack mention', () => {
  const one = (price, currency, available) => [{ productId: 2, storeDomain: 'example.org', title: '<!channel>', currency,
    variants: [{ id: 9, price, sku: '<@U123>', available }] }];
  const result = diffSnapshots(one(110, 'USD', false), one(100, 'GBP', true));
  assert.equal(result.summary.priceDrops, 0);
  assert.equal(result.summary.restocks, 1);
  assert.equal(result.summary.priceComparisonsSkippedCurrency, 1);
  assert.match(result.warnings[0], /1 matched variant.*changed currency/);
  assert.doesNotMatch(JSON.stringify(formatSlackBlocks(result)), /<!channel>|<@U123>/);
});

describe('diffSnapshots — currency and price safety', () => {
  it('skips price alerts when both currencies are missing or invalid, warns with variant count, and preserves stock transitions', () => {
    const prev = makeSnapshot([
      makeProduct(1, {
        currency: null,
        variants: [
          { id: 101, title: 'S', sku: 'S-1', price: 100, available: false },
          { id: 102, title: 'M', sku: 'M-1', price: 100, available: true },
        ],
      }),
      makeProduct(2, {
        currency: '  ',
        variants: [{ id: 201, title: 'L', sku: 'L-2', price: '50.00', available: true }],
      }),
    ]);
    const curr = makeSnapshot([
      makeProduct(1, {
        currency: null,
        variants: [
          { id: 101, title: 'S', sku: 'S-1', price: 50, available: true },
          { id: 102, title: 'M', sku: 'M-1', price: 50, available: false },
        ],
      }),
      makeProduct(2, {
        currency: 'US',
        variants: [{ id: 201, title: 'L', sku: 'L-2', price: '25.00', available: true }],
      }),
    ]);

    const diff = diffSnapshots(prev, curr);
    assert.equal(diff.summary.priceDrops, 0);
    assert.equal(diff.summary.priceIncreases, 0);
    assert.equal(diff.summary.restocks, 1);
    assert.equal(diff.summary.outOfStock, 1);
    assert.equal(diff.summary.priceComparisonsSkippedCurrency, 3);
    assert.equal(diff.warnings.length, 1);
    assert.match(diff.warnings[0], /3 matched variants.*missing currency/);
    assert.ok(formatMarkdownSummary(diff).includes('Price alerts skipped'));
    assert.ok(formatSlackBlocks(diff).blocks.some((b) => b.text?.text?.includes('Price alerts skipped')));
  });

  it('normalizes three-letter ASCII currency codes and allows same-currency alerts', () => {
    const prev = makeSnapshot([
      makeProduct(1, {
        currency: ' usd ',
        variants: [{ id: 101, title: 'M', sku: 'SKU-1', price: '100.00', available: true }],
      }),
    ]);
    const curr = makeSnapshot([
      makeProduct(1, {
        currency: 'USD',
        variants: [{ id: 101, title: 'M', sku: 'SKU-1', price: '80.50', available: true }],
      }),
    ]);

    const diff = diffSnapshots(prev, curr);
    assert.equal(diff.summary.priceDrops, 1);
    assert.equal(diff.summary.priceComparisonsSkippedCurrency, 0);
    assert.deepEqual(diff.warnings, []);
    assert.equal(diff.events[0].currency, 'USD');
    assert.equal(diff.events[0].oldPrice, 100);
    assert.equal(diff.events[0].newPrice, 80.5);
  });

  const sample = (price, available = true) => [makeProduct(1, {
    currency: 'KWD',
    variants: [{ id: 101, price, compareAtPrice: 12.125, available }],
  })];

  it('compares the actual price difference before formatting, independently of stock', () => {
    const small = diffSnapshots(sample('10.004', false), sample(10.006));
    assert.deepEqual(small.events.map(e => e.type), ['restock']);
    assert.equal(small.events[0].price, 10.006);
    assert.match(formatMarkdownSummary(small), /KWD 10\.006/);
    assert.equal(diffSnapshots(sample(10.006), sample(10.004)).events.length, 0);
    assert.equal(diffSnapshots(sample(10.006), sample(10.01599)).events.length, 0);
  });

  it('reports exact decimal threshold crossings and shows the observed amounts on every channel', () => {
    const up = diffSnapshots(sample('10.006'), sample(10.016));
    assert.equal(up.events.length, 1);
    assert.equal(up.events[0].type, 'price_increase');
    assert.equal(up.events[0].oldPrice, 10.006);
    assert.equal(up.events[0].newPrice, 10.016);
    assert.equal(up.events[0].priceDelta, 0.01);
    assert.equal(up.events[0].compareAtPrice, 12.125);
    for (const output of [formatMarkdownSummary(up), formatDiscordPayload(up).embeds[0].description,
      JSON.stringify(formatSlackBlocks(up))]) {
      assert.match(output, /KWD 10\.006 → \*{1,2}KWD 10\.016\*{1,2}/);
    }
    const down = diffSnapshots(sample(10.016), sample('10.006'));
    assert.equal(down.events[0].type, 'price_drop');
    assert.equal(down.events[0].priceDelta, -0.01);
    assert.equal(diffSnapshots(sample(10.006), sample(10.017)).events[0].priceDelta, 0.011);
  });

  it('allows smaller custom thresholds without ever alerting on an unchanged price', () => {
    const options = { minPriceDelta: 0.001 };
    assert.equal(diffSnapshots(sample(10.004), sample(10.005), options).events[0].priceDelta, 0.001);
    assert.equal(diffSnapshots(sample(10.004), sample(10.0049), options).events.length, 0);
    assert.equal(diffSnapshots(sample(10), sample(10), { minPriceDelta: 0 }).events.length, 0);
    assert.equal(diffSnapshots(sample(10), sample(10.001), { minPriceDelta: -1 }).events.length, 0);
    const tiny = diffSnapshots(sample(1e-7), sample(2e-7), { minPriceDelta: 0 });
    assert.equal(tiny.events[0].priceDelta, 1e-7);
    assert.equal(tiny.events[0].pctChange, 100);
    const extreme = diffSnapshots(sample(Number.MIN_VALUE), sample(10));
    assert.equal(extreme.events[0].pctChange, null);
    assert.doesNotMatch(formatMarkdownSummary(extreme), /Infinity|NaN/);
  });

  it('preserves valid zero prices and rejects whitespace, booleans, and non-decimal strings', () => {
    const prev = makeSnapshot([
      makeProduct(1, {
        currency: 'USD',
        variants: [
          { id: 101, title: 'Zero to paid', sku: 'Z2P', price: '0.00', available: true },
          { id: 102, title: 'Paid to zero', sku: 'P2Z', price: 20, available: true },
          { id: 103, title: 'Whitespace', sku: 'WS', price: '   ', available: true },
          { id: 104, title: 'Boolean false', sku: 'BF', price: false, available: true },
          { id: 105, title: 'Boolean true', sku: 'BT', price: true, available: true },
          { id: 106, title: 'Hex string', sku: 'HEX', price: '0x10', available: true },
          { id: 107, title: 'Sci string', sku: 'SCI', price: '1e2', available: true },
        ],
      }),
    ]);
    const curr = makeSnapshot([
      makeProduct(1, {
        currency: 'USD',
        variants: [
          { id: 101, title: 'Zero to paid', sku: 'Z2P', price: 10, available: true },
          { id: 102, title: 'Paid to zero', sku: 'P2Z', price: 0, available: true },
          { id: 103, title: 'Whitespace', sku: 'WS', price: 15, available: true },
          { id: 104, title: 'Boolean false', sku: 'BF', price: 15, available: true },
          { id: 105, title: 'Boolean true', sku: 'BT', price: 15, available: true },
          { id: 106, title: 'Hex string', sku: 'HEX', price: 15, available: true },
          { id: 107, title: 'Sci string', sku: 'SCI', price: 15, available: true },
        ],
      }),
    ]);

    const diff = diffSnapshots(prev, curr);
    assert.equal(diff.summary.priceIncreases, 1);
    assert.equal(diff.summary.priceDrops, 1);
    assert.equal(diff.summary.totalEvents, 2);
    const increase = diff.events.find((e) => e.sku === 'Z2P');
    assert.equal(increase.oldPrice, 0);
    assert.equal(increase.newPrice, 10);
    assert.equal(increase.pctChange, null);
    const drop = diff.events.find((e) => e.sku === 'P2Z');
    assert.equal(drop.oldPrice, 20);
    assert.equal(drop.newPrice, 0);
    assert.equal(drop.pctChange, -100);
  });
});

it('never carries a previous currency into a new stock event or infers ASCII from Unicode', () => {
  const one = (price, currency, available) => [{
    productId: 17, storeDomain: 'example.org', currency,
    variants: [{ id: 1, price, available }],
  }];
  for (const currency of [null, undefined, 'UſD', 'usd1']) {
    const d = diffSnapshots(one(33, 'USD', false), one(26, currency, true));
    assert.equal(d.events.length, 1);
    assert.equal(d.events[0].type, 'restock');
    assert.equal(d.events[0].currency, null);
    assert.equal(d.summary.priceComparisonsSkippedCurrency, 1);
  }
  const d = diffSnapshots(one(15, 'EUR', true), one(1e308, 'EUR', true));
  assert.equal(d.events.length, 0);
});
