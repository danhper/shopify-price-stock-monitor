import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => JSON.parse(readFileSync(new URL('../../' + path, import.meta.url), 'utf8'));
const workflow = read('n8n/shopify-price-stock-alerts.json');
const node = id => workflow.nodes.find(n => n.id === id);
const compare = new Function('$input', '$getWorkflowStaticData', node('code-shopify-diff').parameters.jsCode);
const bundled = read('skills/shopify-variant-watch/assets/before.json');
// Model an authorized source in memory. The unmodified .example fixtures are blocked in the workflow.
const simulatedStore = rows => rows.map(row => ({
  ...row, storeDomain: 'shop.test', url: row.url.replace('demo.example', 'shop.test'),
}));
const before = simulatedStore(bundled);
const after = simulatedStore(read('skills/shopify-variant-watch/assets/after.json'));

// Run only the embedded Code node. Simulate n8n serializing static data after each success.
function monitor(data = {}) {
  return (...products) => {
    const input = { all: () => products.map(json => ({ json })) };
    const output = compare(input, scope => {
      assert.equal(scope, 'global');
      return data;
    });
    data = JSON.parse(JSON.stringify(data));
    return output.map(item => item.json);
  };
}

function product(variant = {}, fields = {}) {
  return {
    ...before[0],
    variants: [{ ...before[0].variants[0], ...variant }],
    variantCount: 1,
    ...fields,
  };
}

test('the inactive template caps a catalog-only run and routes just alerts to Slack', () => {
  assert.equal(workflow.active, false);
  const http = node('http-shopify-apify');
  const url = new URL(http.parameters.url);
  const body = JSON.parse(http.parameters.jsonBody);
  assert.equal(url.origin, 'https://api.apify.com');
  assert.equal(url.searchParams.has('token'), false);
  assert.equal(http.parameters.genericAuthType, 'httpHeaderAuth');
  assert.equal(body.mode, 'catalog_only');
  assert.equal(body.authorizedSources, false);
  assert.equal(body.inStockOnly, false);
  assert.deepEqual(body.storeUrls, ['https://demo.signalbeam.example']);
  assert.equal(body.maxProductsPerStore, 10);
  assert.equal(url.searchParams.get('maxTotalChargeUsd'), '0.01');
  assert.equal(url.searchParams.get('restartOnError'), 'false');
  assert.equal(http.alwaysOutputData, true);
  const gate = node('if-shopify-alerts');
  assert.equal(gate.parameters.conditions.conditions[0].leftValue, '={{ $json.hasAlerts }}');
  assert.equal(gate.parameters.conditions.conditions[0].rightValue, true);
  const [yes, no] = workflow.connections[gate.name].main;
  assert.equal(yes[0].node, node('slack-shopify-alert').name);
  assert.deepEqual(no, []);
});

test('fictional rows cannot write history, mix with live results or reach Slack', () => {
  const demo = product({}, { storeDomain: 'demo.signalbeam.example', synthetic: true });
  const run = (...products) => compare({ all: () => products.map(json => ({ json })) },
    () => assert.fail('Preview must not access live static data'));
  const [{ json }] = run(...Array.from({ length: 10 }, (_, i) => ({ ...demo, productId: i + 1 })));
  assert.equal(json.synthetic, true);
  assert.equal(json.productCount, 10);
  assert.equal(json.isBaseline, false);
  assert.equal(json.hasAlerts, false);
  assert.equal(json.alertCount, 0);
  assert.equal(json.slackText, undefined);
  assert.match(json.note, /Fictional/);
  for (const input of [
    [demo, product()], [product(), demo], [{ ...demo, synthetic: false }],
    [product({}, { synthetic: true })], [product({}, { storeDomain: 'www.demo.signalbeam.dev' })], bundled,
  ]) assert.throws(() => run(...input), /separate/);
});

test('the sample reports a price drop, a restock and a stockout only for matching IDs', () => {
  const run = monitor();
  const [first] = run(...before);
  assert.equal(first.isBaseline, true);
  assert.equal(first.hasAlerts, false);
  const [second] = run(...after);
  assert.equal(second.alertCount, 3);
  assert.equal(second.hasAlerts, true);
  assert.match(second.slackText, /USD 80\.00 → \*USD 64\.00\* \(-20%\)/);
  assert.match(second.slackText, /variant 31 — Back in stock/);
  assert.match(second.slackText, /variant 32 — Out of stock/);
  assert.doesNotMatch(second.slackText, /variant 3[34]/);
  assert.equal(run(...after)[0].hasAlerts, false);
});

test('store, product and variant IDs isolate rows with reused titles or SKUs', () => {
  const run = monitor();
  const other = product({ available: true }, { storeDomain: 'other.test', url: 'https://other.test/products/linen-shirt' });
  run(product(), other);
  const [result, unchanged] = run(product({ id: 99, price: 1, available: true }), other);
  assert.equal(result.hasAlerts, false);
  assert.equal(unchanged.hasAlerts, false);
  const [added] = run(product({ id: 99, available: false }, { productId: 8, priceMin: 80 }));
  assert.equal(added.alertCount, 1);
  assert.match(added.slackText, /First seen in sample \(from USD 80\.00\)/);
  assert.doesNotMatch(added.slackText, /Out of stock|Back in stock/);
});

test('switching the exact host starts over and discards even previously seen product IDs', () => {
  const run = monitor();
  const www = { url: 'https://www.shop.test/products/linen-shirt' };
  run(product(), product({}, { productId: 8 }));
  const [baseline] = run(product({ price: 10, available: true }, www));
  assert.equal(baseline.storeHost, 'www.shop.test');
  assert.equal(baseline.isBaseline, true);
  assert.equal(baseline.hasAlerts, false);
  const [same] = run(product({}, www), product({}, { productId: 8, ...www }));
  assert.equal(same.alertCount, 3);
  assert.match(same.slackText, /First seen/);
  assert.match(same.slackText, /Monitor — www\.shop\.test/);
  const [back] = run(product({ price: 10, available: true }));
  assert.equal(back.isBaseline, true);
  assert.equal(back.hasAlerts, false);
});

test('a hostless compact history restarts quietly even when IDs match', () => {
  const run = monitor({ shopifyBaselines: { 'shop.test': { products: before, seenProductIds: [before[0].productId] } } });
  const [first] = run(...after);
  assert.equal(first.isBaseline, true);
  assert.equal(first.hasAlerts, false);
  assert.equal(run(...before)[0].alertCount, 3);
});

test('unusable or mixed host rows clear only that store and cannot trigger a comparison', () => {
  const other = { storeDomain: 'other.test', url: 'https://other.test/products/linen-shirt' };
  for (const url of [
    null, undefined, 'http://shop.test/a', 'https://shop.test.attacker.test/', 'https://shop.test@other.test/a',
    'https://www.shop.test/a', 'https://shop.test:123/a', 'https://other.test/a',
  ]) {
    const run = monitor();
    run(product(), product({}, other));
    const result = run(product({ price: 1 }), product({}, { productId: 8, url }), product({ price: 10 }, other));
    assert.equal(result.length, 1);
    assert.equal(result[0].storeHost, 'other.test');
    assert.equal(result[0].alertCount, 1);
    assert.equal(run(product({ price: 5 }))[0].isBaseline, true);
  }
});

test('malformed or duplicate identities cannot set a baseline or trigger comparisons', () => {
  const changed = product({ price: 10, available: true });
  for (const id of [undefined, null, '', '31', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(monitor()(product({ id })), []);
    assert.deepEqual(monitor()(product({}, { productId: id })), []);
  }
  const run = monitor();
  assert.deepEqual(run({ ...changed, recordType: 'store_profile' }, { ...changed, storeDomain: '' }), []);
  run(product());
  assert.deepEqual(run(product(), changed), []);
  assert.equal(run(changed)[0].isBaseline, true);
  const ambiguous = { ...changed, variants: [product().variants[0], changed.variants[0]] };
  assert.deepEqual(run(ambiguous), []);
  assert.equal(run(product())[0].hasAlerts, false);
});

test('missing variants, products and whole samples break the stock and price comparison', () => {
  const run = monitor();
  const stable = product({}, { productId: 8 });
  const changed = product({ price: 1, available: true });
  run(product(), stable);
  const [missing] = run(stable);
  assert.equal(missing.hasAlerts, false);
  assert.equal(missing.suppressedRemovals, 1);
  assert.equal(run(changed, stable)[0].hasAlerts, false);
  assert.equal(run(product({ id: 32 }))[0].hasAlerts, false);
  assert.equal(run(product())[0].hasAlerts, false);
  assert.deepEqual(run({}), []);
  assert.equal(run(changed)[0].isBaseline, true);
  assert.equal(run(product())[0].alertCount, 2);
});

test('currency must be known on both sides and agree, independent of stock changes', () => {
  for (const currency of [null, undefined, '', '???', 'XXX', 'ZZZ', 'USD USD', 123]) {
    const run = monitor();
    run(product({}, { currency }));
    const [result] = run(product({ price: 1, available: true }, { currency }));
    assert.equal(result.alertCount, 1);
    assert.match(result.slackText, /Back in stock/);
    assert.doesNotMatch(result.slackText, /→/);
    assert.equal(run(product({ price: 2, available: true }))[0].hasAlerts, false);
  }
  const run = monitor();
  run(product());
  assert.equal(run(product({ price: 20 }, { currency: 'GBP' }))[0].hasAlerts, false);
  assert.match(run(product({ price: 19.99 }, { currency: ' gbp ' }))[0].slackText, /GBP 20\.00 → \*GBP 19\.99\*/);
});

test('invalid price and stock values do not coerce to zero or false', () => {
  for (const price of [null, undefined, '', '  ', '12.50', true, false, [], {}, -1, NaN, Infinity, 1e20]) {
    const run = monitor();
    run(product());
    assert.equal(run(product({ price }))[0].hasAlerts, false);
    assert.equal(run(product({ price: 10 }))[0].hasAlerts, false);
  }
  const run = monitor();
  run(product({ price: 0, available: true }));
  assert.equal(run(product({ price: 0, available: 'false' }))[0].hasAlerts, false);
  assert.equal(run(product({ price: 0 }))[0].hasAlerts, false);
  const [up] = run(product({ price: 1 }));
  assert.match(up.slackText, /USD 0\.00 → \*USD 1\.00\*/);
  assert.doesNotMatch(up.slackText, /%|NaN|Infinity/);
  assert.match(run(product({ price: 0 }))[0].slackText, /USD 0\.00\* \(-100%\)/);
});

test('the 0.01 threshold applies to the difference and preserves three-decimal prices', () => {
  const run = monitor();
  const sample = price => product({ price }, { currency: 'KWD' });
  run(sample(10.004));
  assert.equal(run(sample(10.006))[0].hasAlerts, false);
  assert.match(run(sample(10.016))[0].slackText, /KWD 10\.006 → \*KWD 10\.016\*/);
  assert.match(run(sample(10.006))[0].slackText, /KWD 10\.016 → \*KWD 10\.006\*/);
});

test('availability and pricing evidence can change independently', () => {
  const run = monitor();
  run(product());
  assert.match(run(product({ price: null, available: true }))[0].slackText, /Back in stock/);
  assert.equal(run(product({ available: true }))[0].hasAlerts, false);
  assert.match(run(product({ price: 60, available: null }))[0].slackText, /USD 80\.00 → \*USD 60\.00\*/);
  assert.equal(run(product({ price: 60, available: false }))[0].hasAlerts, false);
});

test('Slack links use verified storefront paths and labels cannot inject mentions or extra lines', () => {
  const run = monitor();
  run(product());
  const attack = '<!channel> @here <@U111> `foo`\n<https://evil.example|go> *fake* & more';
  const [unsafe] = run(product({ available: true, title: attack, sku: attack }, {
    title: attack, url: 'https://shop.test/products/incorrect-handle',
  }));
  assert.doesNotMatch(unsafe.slackText, /[<>@]|evil\.example|\*fake\*|\nfoo/);
  assert.match(unsafe.slackText, /&amp; more/);
  const www = { url: 'https://www.shop.test/products/linen-shirt' };
  assert.equal(run(product({ available: true }, www))[0].isBaseline, true);
  const [safe] = run(product({}, www));
  assert.match(safe.slackText, /<https:\/\/www\.shop\.test\/products\/linen-shirt\?variant=31\|Linen shirt \(Olive \/ M\)>/);
  assert.deepEqual(run(product({}, { storeDomain: 'demo.example>\n<!channel>' })), []);
});

test('long labels leave room for whole Slack lines and the omitted count', () => {
  const run = monitor();
  const products = price => Array.from({ length: 36 }, (_, i) =>
    product({ price, sku: 's'.repeat(200), id: i + 1 }, { productId: i + 1, title: 'x'.repeat(500) }));
  run(...products(100));
  const [result] = run(...products(90));
  assert.equal(result.alertCount, 36);
  assert.ok(result.slackText.length <= 4000);
  const shown = result.slackText.match(/🔻/g).length;
  assert.ok(shown <= 25);
  assert.ok(result.slackText.includes('…and ' + (36 - shown) + ' more changes'));
});

test('legacy merged snapshots restart silently instead of comparing stale prices', () => {
  const run = monitor({ shopifyBaselines: { 'shop.test': { products: before } } });
  const [result] = run(...after);
  assert.equal(result.isBaseline, true);
  assert.equal(result.hasAlerts, false);
});
