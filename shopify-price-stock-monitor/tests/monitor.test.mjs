import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, open, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildConfig, runMonitor } from '../src/monitor.mjs';
import { demo } from '../src/sample.mjs';

const monitor = fileURLToPath(new URL('../src/monitor.mjs', import.meta.url));
const example = 'example.org';

function product(productId, price = 80, available = true, storeDomain = example) {
  return {
    recordType: 'product',
    productId,
    storeDomain,
    url: 'https://' + storeDomain + '/products/shoe-' + productId,
    title: 'Shoe ' + productId,
    currency: 'USD',
    variants: [{ id: productId * 10, sku: 'SKU-' + productId, price, available }],
  };
}

const switched = (id = 1, price = 50, available = true) => ({
  ...product(id, price, available),
  url: 'https://www.example.org/products/shoe-' + id,
});

test('aliases in the same request fail before deduplication hides a storefront', async (t) => {
  const directory = await setup(t);
  for (const stores of ['example.org,www.example.org', 'https://WWW.example.org/,example.org.']) {
    const result = await check(directory, fixture([]), ['--stores', stores]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /separate/i);
    assert.deepEqual(result.requests, []);
  }
});

test('a different or unknown host in either saved layer stops before spending', async (t) => {
  const directory = await setup(t);
  const file = path.join(directory, example + '.json');
  for (const old of [
    [switched()], [], [null],
    { products: [product(1), switched(2)] },
    { products: [{ ...product(1), url: undefined }] },
    { products: [product(1)], storeHost: 'www.example.org' },
    { products: [product(1)], incomplete: true, schemaVersion: 2, lastCompleteSnapshot: [switched()] },
    { products: [product(1)], lastCompleteSnapshot: { products: [switched()] } },
  ]) {
    const bytes = JSON.stringify(old);
    await writeFile(file, bytes);
    const result = await check(directory, fixture([product(1, 65, false)]));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /storefront host/i);
    assert.deepEqual(result.requests, []);
    assert.equal(await readFile(file, 'utf8'), bytes);
  }
});

test('legacy www rows prove the exact host and continue price and stock history', async (t) => {
  const directory = await setup(t);
  const file = path.join(directory, example + '.json');
  await writeFile(file, JSON.stringify({ storeDomain: example, products: [switched(1, 80, false)] }));
  const env = { STORE_URLS: 'https://WWW.Example.org./', SLACK_WEBHOOK_URL: 'https://hooks.example.org/test' };
  const result = await check(directory, fixture([switched()]), [], env);
  const store = reportFrom(result).stores[0];
  assert.equal(store.storeHost, 'www.example.org');
  assert.deepEqual(store.diff.events.map(e => e.type), ['price_drop', 'restock']);
  const saved = await readFile(file, 'utf8');
  assert.equal(JSON.parse(saved).storeHost, store.storeHost);
  const wrong = await check(directory, fixture([product(1, 45)]));
  assert.equal(wrong.status, 1);
  assert.deepEqual(wrong.requests, []);
  assert.equal(await readFile(file, 'utf8'), saved);
});

test('wrong, missing or mixed response hosts never send alerts or advance a baseline', async (t) => {
  const directory = await setup(t);
  const file = path.join(directory, example + '.json');
  const saved = JSON.stringify({ products: [product(1, 80, false)] });
  await writeFile(file, saved);
  for (const rows of [[switched()], [product(1), switched(2)], [{ ...product(1), url: null }]]) {
    const result = await check(directory, fixture(rows), [], { SLACK_WEBHOOK_URL: 'https://hooks.example.org/test' });
    assert.equal(result.status, 1);
    assert.equal(apifyStarts(result.requests).length, 1);
    assert.match(result.stderr, /storefront host/i);
    assert.ok(result.requests.every(({ url }) => new URL(url).hostname === 'api.apify.com'));
    assert.equal(await readFile(file, 'utf8'), saved);
  }
});

function products(count, storeDomain = example) {
  return Array.from({ length: count }, (_, index) => product(index + 1, 80, true, storeDomain));
}

function fixture(rows, summaryOverrides = {}, runOverrides = {}) {
  return {
    rows,
    summary: {
      mode: 'catalog_only',
      storesRequested: 1,
      storesVerifiedShopify: 1,
      storesNotShopify: 0,
      storesFailed: 0,
      productsPushed: rows.length,
      profilesPushed: 0,
      chargeLimitReached: false,
      profileChargeLimitReached: false,
      productChargeLimitReached: false,
      failedStores: [],
      ...summaryOverrides,
    },
    run: {
      id: 'test-run',
      status: 'SUCCEEDED',
      defaultDatasetId: 'dataset',
      defaultKeyValueStoreId: 'kvs',
      ...runOverrides,
    },
  };
}

const exhausted = { chargeLimitReached: true, productChargeLimitReached: true };

async function setup(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'shopify-monitor-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// Every test process uses a synthetic token and replaces fetch before loading the CLI.
const mockFetch = [
  'import { appendFileSync, readFileSync } from "node:fs";',
  'const fixture = JSON.parse(readFileSync(process.env.TEST_FIXTURE, "utf8"));',
  'globalThis.fetch = async (url, options) => {',
  '  const parsed = new URL(url);',
  '  const method = options?.method ?? "GET";',
  '  const body = options?.body ? JSON.parse(options.body) : null;',
  '  appendFileSync(process.env.TEST_REQUESTS, JSON.stringify({ url, method, body }) + "\\n");',
  '  if (parsed.hostname === "hooks.example.org") return new Response("fixture", { status: fixture.webhookStatus ?? 200 });',
  '  if (parsed.hostname !== "api.apify.com") throw new Error("Unexpected request " + url);',
  '  if (parsed.pathname.endsWith("/runs")) {',
  '    if (fixture.startStatus) return new Response("", { status: fixture.startStatus });',
  '    return Response.json({ data: fixture.run });',
  '  }',
  '  if (parsed.pathname.startsWith("/v2/actor-runs/")) {',
  '    return Response.json({ data: { ...fixture.run, status: fixture.polledStatus ?? fixture.run.status } });',
  '  }',
  '  if (parsed.pathname.endsWith("/records/SUMMARY")) {',
  '    return fixture.summary ? Response.json(fixture.summary) : new Response("", { status: 404 });',
  '  }',
  '  if (parsed.pathname.endsWith("/items")) {',
  '    const offset = Number(parsed.searchParams.get("offset"));',
  '    if (offset === fixture.badPage) return new Response("", { status: 503 });',
  '    if (fixture.malformedDataset) return Response.json({ records: fixture.rows });',
  '    const limit = Number(parsed.searchParams.get("limit"));',
  '    return Response.json(fixture.rows.slice(offset, offset + limit));',
  '  }',
  '  throw new Error("Unexpected request " + url);',
  '};',
].join('\n');
const importMock = 'data:text/javascript,' + encodeURIComponent(mockFetch);

async function check(directory, mock, cli = [], env = {}) {
  const requestsPath = path.join(directory, 'requests.jsonl');
  const fixturePath = path.join(directory, 'fixture.json');
  await Promise.all([writeFile(requestsPath, ''), writeFile(fixturePath, JSON.stringify(mock))]);
  const stdoutPath = path.join(directory, 'stdout');
  const stderrPath = path.join(directory, 'stderr');
  const [stdoutFile, stderrFile] = await Promise.all([open(stdoutPath, 'w'), open(stderrPath, 'w')]);
  let status;
  try {
    const child = spawn(process.execPath, ['--import', importMock, monitor, ...cli], {
      timeout: 10_000,
      stdio: ['ignore', stdoutFile.fd, stderrFile.fd],
      env: {
        APIFY_TOKEN: 'synthetic-test-token',
        SHOPIFY_AUTHORIZED_SOURCES: 'true',
        STORE_URLS: example,
        MAX_PRODUCTS_PER_STORE: '25',
        SNAPSHOT_DIR: directory,
        TEST_REQUESTS: requestsPath,
        TEST_FIXTURE: fixturePath,
        ...env,
      },
    });
    const [exitCode, signal] = await once(child, 'close');
    assert.equal(signal, null);
    status = exitCode;
  } finally {
    await Promise.all([stdoutFile.close(), stderrFile.close()]);
  }
  const [stdout, stderr, trace] = await Promise.all(
    [stdoutPath, stderrPath, requestsPath].map((file) => readFile(file, 'utf8')),
  );
  const requests = trace.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { status, stdout, stderr, requests };
}

function apifyStarts(requests) {
  return requests.filter(({ method, url }) => method === 'POST' && new URL(url).hostname === 'api.apify.com');
}

function reportFrom(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(apifyStarts(result.requests).length, 1);
  return JSON.parse(result.stdout);
}

test('demo and cost preview work offline', async () => {
  const diff = demo();
  assert.equal(diff.summary.priceDrops, 1);
  assert.equal(diff.summary.restocks, 1);
  assert.equal(diff.events[0].sku, 'LIN-OLV-M');

  const config = buildConfig(['--stores', 'https://www.example.org,WWW.example.org.,example.com',
    '--max-products', '20', '--collection', 'sale', '--dry-run'], {});
  const result = await runMonitor(config);
  assert.equal(result.estimatedMaxCostUsd, 0.032);
  assert.deepEqual(result.actorInput.storeUrls, ['https://www.example.org', 'example.com']);
  assert.equal(result.actorInput.collectionHandle, 'sale');
  assert.equal(Object.hasOwn(result.actorInput, 'authorizedSources'), false);
  assert.throws(() => buildConfig(['--max-products', '0'], {}));
  assert.throws(() => buildConfig(['--max-products', '2.1'], {}));
  assert.throws(() => buildConfig(['--collection', '/'], {}));
  for (const invalid of ['../sale', '/sale/', 'items?all', 'men/sale', 'sale#x', 'sale\n']) {
    assert.throws(() => buildConfig(['--collection', invalid], {}), /collection/);
  }
  assert.equal(buildConfig(['--collection', 'frühjahr-2'], {}).collectionHandle, 'frühjahr-2');
});

test('the fictional comparison and both Actor sample names never start runs or send alerts', async (t) => {
  const directory = await setup(t);
  const env = { SLACK_WEBHOOK_URL: 'https://hooks.example.org/test', NOTIFY_ON_NO_CHANGES: 'true' };
  const offline = await check(directory, fixture([]), ['--demo'], env);
  assert.equal(offline.status, 0);
  assert.deepEqual(offline.requests, []);
  const diff = JSON.parse(offline.stdout);
  assert.equal(diff.synthetic, true);
  assert.match(diff.note, /Fictional/);
  assert.deepEqual(diff.notificationsSent, []);
  for (const input of ['demo.signalbeam.example', 'https://WWW.DEMO.SIGNALBEAM.DEV./', 'demo.signalbeam.dev,www.demo.signalbeam.example']) {
    const result = await check(directory, fixture([]), ['--dry-run', '--stores', input, '--max-products', '10'], env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.requests, []);
    const report = JSON.parse(result.stdout);
    assert.equal(report.synthetic, true);
    assert.equal(report.estimatedMaxCostUsd, 0);
    assert.equal(Object.hasOwn(report.actorInput, 'authorizedSources'), false);
    assert.deepEqual(report.actorInput.storeUrls, ['https://demo.signalbeam.example']);
  }
});

test('retired sites, sample domains and mixed lists fail before billing', async (t) => {
  const directory = await setup(t);
  for (const input of [
    '', '.example.org', 'www..example.org', 'example..org', 'bad-.example.org', 'allbirds.com', 'https://WWW.ALLBIRDS.COM./private?token=secret',
    'regional.shop.allbirds.com', 'https://%61llbirds.com', example + ',shop.allbirds.com',
    'http://' + example, 'demo.example', 'other.demo.signalbeam.example', 'not-demo.signalbeam.dev',
    'demo.signalbeam.example', 'www.demo.signalbeam.dev', 'demo.signalbeam.example,' + example,
    example + ',https://WWW.DEMO.SIGNALBEAM.DEV./',
  ]) {
    const result = await check(directory, fixture([]), [], { STORE_URLS: input });
    assert.equal(result.status, 1, input);
    assert.deepEqual(result.requests, []);
    assert.doesNotMatch(result.stderr, /private|secret|allbirds/i);
  }
  const mixed = await check(directory, fixture([]), ['--dry-run', '--stores', 'demo.signalbeam.example,' + example]);
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /separate/);
  assert.deepEqual(mixed.requests, []);
});

test('invented local snapshots never seed a live comparison or trigger a paid run', async (t) => {
  const directory = await setup(t);
  const file = path.join(directory, example + '.json');
  for (const old of [
    { synthetic: true, products: [product(1)] },
    [{ ...product(1), synthetic: true }],
    { products: [product(1)], lastCompleteSnapshot: { products: [product(1, 80, true, 'demo.signalbeam.example')] } },
  ]) {
    await writeFile(file, JSON.stringify(old));
    const result = await check(directory, fixture(products(1)));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /synthetic/);
    assert.deepEqual(result.requests, []);
    assert.equal(await readFile(file, 'utf8'), JSON.stringify(old));
  }
});

test('ambiguous flags cannot silently trigger a paid run', async (t) => {
  const directory = await setup(t);
  for (const flags of [['--dry-rnu'], ['--dry-run', 'yes'], ['--dry-run', '--dry-run=false'],
                        ['--max-products'], ['--stores='], ['-d']]) {
    const result = await check(directory, fixture([]), flags);
    assert.equal(result.status, 1);
    assert.equal(result.requests.length, 0);
  }
  assert.throws(() => buildConfig([], { DRY_RUN: '1' }), /true or false/);
  const preview = await check(directory, fixture([]), [
    '--dry-run=true', '--stores=https://example.org/private?ref=hidden#tab,example.com/cart?user=secret',
  ]);
  assert.equal(preview.status, 1);
  assert.equal(preview.requests.length, 0);
  assert.match(preview.stderr, /root/);
  assert.doesNotMatch(preview.stdout + preview.stderr, /private|hidden|secret|example\.org\/|example\.com\//);
});

test('live checks need explicit authorization and a preview does not grant it', async (t) => {
  const directory = await setup(t);
  for (const [setting, flags] of [
    [undefined, []], ['', []], ['false', []], ['1', []], ['yes', []], ['true', ['--authorized-sources=false']],
  ]) {
    const result = await check(directory, fixture([]), flags, { SHOPIFY_AUTHORIZED_SOURCES: setting });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /authorized-sources/);
    assert.deepEqual(result.requests, []);
  }
  const unconfirmed = await check(directory, fixture([]), ['--dry-run'], { SHOPIFY_AUTHORIZED_SOURCES: '' });
  assert.equal(unconfirmed.status, 0);
  assert.equal(Object.hasOwn(JSON.parse(unconfirmed.stdout).actorInput, 'authorizedSources'), false);
  assert.deepEqual(unconfirmed.requests, []);
  const confirmed = await check(directory, fixture(products(25), exhausted), ['--authorized-sources'], { SHOPIFY_AUTHORIZED_SOURCES: '' });
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(confirmed.requests[0].body.authorizedSources, true);
});

test('a ceiling below the Actor minimum fails before any paid start', async (t) => {
  const directory = await setup(t);
  for (const flags of [[], ['--dry-run']]) {
    const tooSmall = await check(directory, fixture([]), ['--max-products', '12', ...flags]);
    assert.equal(tooSmall.status, 1);
    assert.match(tooSmall.stderr, /\$0\.0096 ceiling, below Apify’s \$0\.01 minimum/);
    assert.equal(tooSmall.requests.length, 0);
  }
  const allowed = await check(directory, fixture(products(13), exhausted), ['--max-products', '13']);
  assert.equal(reportFrom(allowed).maxTotalChargeUsd, 0.0104);
  assert.equal(new URL(apifyStarts(allowed.requests)[0].url).searchParams.get('maxTotalChargeUsd'), '0.0104');
});

test('two exact-$0.02 CLI checks persist a scoped sample and notify only observed changes', async (t) => {
  const directory = await setup(t);
  const scoped = path.join(directory, 'collection-spring', example + '.json');
  const unscoped = path.join(directory, example + '.json');
  const unscopedData = JSON.stringify({ products: products(30) });
  await writeFile(unscoped, unscopedData);
  const env = { COLLECTION_HANDLE: 'spring', SLACK_WEBHOOK_URL: 'https://hooks.example.org/test' };

  const before = products(25);
  before[0] = product(1, 80, false);
  const first = await check(directory, {
    ...fixture(before, exhausted, { status: 'RUNNING' }),
    polledStatus: 'SUCCEEDED',
  }, [], env);
  const initial = reportFrom(first);
  const [start] = apifyStarts(first.requests);
  const params = new URL(start.url).searchParams;
  assert.equal(params.get('waitForFinish'), '60');
  assert.equal(params.get('maxTotalChargeUsd'), '0.02');
  assert.equal(params.get('restartOnError'), 'false');
  assert.deepEqual(start.body, {
    storeUrls: [example],
    authorizedSources: true,
    mode: 'catalog_only',
    maxProductsPerStore: 25,
    collectionHandle: 'spring',
    includeFullDescription: false,
    inStockOnly: false,
  });
  const statusReads = first.requests.filter(({ url }) => url.includes('/actor-runs/'));
  assert.equal(statusReads.length, 1);
  assert.equal(statusReads[0].method, 'GET');
  assert.equal(new URL(statusReads[0].url).searchParams.get('waitForFinish'), '60');
  assert.equal(initial.totalProductsFetched, 25);
  assert.equal(initial.estimatedProductEventCostUsd, 0.02);
  assert.equal(initial.productChargeLimitReached, true);
  assert.equal(initial.stores[0].coverage, 'sampled');
  assert.equal(initial.stores[0].diff.isBaseline, true);
  assert.deepEqual(initial.stores[0].notificationsSent, []);
  const firstSnapshot = JSON.parse(await readFile(scoped, 'utf8'));
  assert.equal(firstSnapshot.incomplete, true);
  assert.equal(firstSnapshot.productCount, 25);
  assert.equal(firstSnapshot.collectionHandle, 'spring');

  const after = [product(1, 64), ...before.slice(1, 24), product(26)];
  const second = await check(directory, fixture(after, exhausted, { id: 'next-run' }), [], env);
  const [result] = reportFrom(second).stores;
  assert.equal(new URL(apifyStarts(second.requests)[0].url).searchParams.get('maxTotalChargeUsd'), '0.02');
  assert.equal(result.coverage, 'sampled');
  assert.deepEqual(result.diff.events.map(({ type }) => type), ['price_drop', 'restock']);
  assert.equal(result.diff.summary.removedProductsSuppressed, 1);
  assert.deepEqual(result.notificationsSent, ['slack']);
  const delivery = second.requests.find(({ url }) => url === env.SLACK_WEBHOOK_URL);
  assert.match(JSON.stringify(delivery.body), /SKU-1/);
  assert.match(JSON.stringify(delivery.body), /0 new.*0 removed/);
  assert.equal(JSON.parse(await readFile(scoped, 'utf8')).runId, 'next-run');
  assert.equal(await readFile(unscoped, 'utf8'), unscopedData);
});

test('a sample retains the last complete catalog and avoids repeating price alerts on recovery', async (t) => {
  const directory = await setup(t);
  const file = path.join(directory, example + '.json');
  const full = products(30);
  const initial = await check(directory, fixture(full), ['--max-products', '50']);
  assert.equal(reportFrom(initial).stores[0].coverage, 'complete');
  const baseline = JSON.parse(await readFile(file, 'utf8'));

  const sample = [product(1, 64), ...full.slice(1, 25)];
  const capped = await check(directory, fixture(sample, exhausted));
  const [cappedStore] = reportFrom(capped).stores;
  assert.equal(cappedStore.diff.summary.priceDrops, 1);
  assert.equal(cappedStore.diff.summary.removedProductsSuppressed, 5);
  const retained = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(retained.incomplete, true);
  assert.deepEqual(retained.products, sample);
  assert.deepEqual(retained.lastCompleteSnapshot, baseline);

  const unchanged = await check(directory, fixture(sample, exhausted), [], {
    SLACK_WEBHOOK_URL: 'https://hooks.example.org/test',
  });
  assert.deepEqual(reportFrom(unchanged).stores[0].notificationsSent, []);
  const recovery = await check(directory, fixture([...sample, ...full.slice(25, 29)]), ['--max-products', '50']);
  const [recovered] = reportFrom(recovery).stores;
  assert.equal(recovered.coverage, 'complete');
  assert.deepEqual(recovered.diff.events.map(({ type, productId }) => [type, productId]), [['removed_product', 30]]);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).lastCompleteSnapshot, undefined);
});

test('complete checks establish catalog membership after a sample, then detect removals', async (t) => {
  const directory = await setup(t);
  const rows = products(25);
  reportFrom(await check(directory, fixture(rows)));
  const recovery = reportFrom(await check(directory, fixture([...rows.slice(1), product(26)]), ['--max-products', '50']));
  assert.equal(recovery.stores[0].coverage, 'complete');
  assert.equal(recovery.stores[0].diff.summary.totalEvents, 0);
  const complete = reportFrom(await check(directory, fixture(rows.slice(1)), ['--max-products', '50']));
  assert.equal(complete.stores[0].diff.summary.removedProducts, 1);
});

test('an ambiguous catalog drop keeps the complete catalog and still reports price changes', async (t) => {
  const directory = await setup(t);
  const file = path.join(directory, example + '.json');
  const baseline = { products: products(10) };
  await writeFile(file, JSON.stringify(baseline));
  const current = [product(1, 64), ...baseline.products.slice(1, 5)];
  const [result] = reportFrom(await check(directory, fixture(current))).stores;
  assert.equal(result.coverage, 'guarded');
  assert.equal(result.diff.summary.priceDrops, 1);
  assert.equal(result.diff.summary.removedProducts, 0);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).lastCompleteSnapshot, baseline);
});

test('two stores must each fill their product quota for an exhausted budget to count as a sample', async (t) => {
  const directory = await setup(t);
  const other = 'other.test';
  const first = products(25);
  const second = products(25, other);
  const twoStores = { ...exhausted, storesRequested: 2, storesVerifiedShopify: 2 };
  const env = { STORE_URLS: example + ',' + other };
  const filled = await check(directory, fixture([...first, ...second], twoStores), [], env);
  assert.deepEqual(reportFrom(filled).stores.map(({ coverage }) => coverage), ['sampled', 'sampled']);
  assert.equal(new URL(apifyStarts(filled.requests)[0].url).searchParams.get('maxTotalChargeUsd'), '0.04');

  const saved = await readFile(path.join(directory, example + '.json'), 'utf8');
  const short = await check(directory, fixture([...first, ...second.slice(1)], twoStores), [], env);
  assert.equal(short.status, 1);
  assert.match(short.stderr, /spending limit before every store/);
  assert.equal(apifyStarts(short.requests).length, 1);
  assert.equal(await readFile(path.join(directory, example + '.json'), 'utf8'), saved);

  const over = await check(directory, fixture([...first, product(26), ...second.slice(1)], twoStores), [], env);
  assert.equal(over.status, 1);
  assert.match(over.stderr, /Unexpected product records/);
  assert.equal(apifyStarts(over.requests).length, 1);
  assert.equal(await readFile(path.join(directory, example + '.json'), 'utf8'), saved);
});

test('large complete checks read successive dataset pages before accepting a baseline', async (t) => {
  const directory = await setup(t);
  const result = await check(directory, fixture(products(1001)), ['--max-products', '1200']);
  assert.equal(reportFrom(result).totalProductsFetched, 1001);
  const offsets = result.requests.filter(({ url }) => url.includes('/datasets/'))
    .map(({ url }) => new URL(url).searchParams.get('offset'));
  assert.deepEqual(offsets, ['0', '1000']);
});

const cappedRows = products(25);
const failures = [
  ['synthetic summary', fixture([product(1, 50)], { sample: true }), /Synthetic runs/],
  ['synthetic row in live results', fixture([product(1, 50), { ...product(2), synthetic: true }]), /Synthetic products/],
  ['missing summary', { ...fixture(cappedRows), summary: null }, /API 404/],
  ['failed page with exact cap', fixture([product(1, 60), ...cappedRows.slice(1)], {
    ...exhausted,
    storesFailed: 1,
    failedStores: [{ inputUrl: 'https://example.org', reason: 'catalog_page_2_http_503' }],
  }), /catalog_page_2_http_503/],
  ['unverified store', fixture([], { storesNotShopify: 1, storesVerifiedShopify: 0 }), /did not verify/],
  ['empty scope', fixture([]), /No products were returned/],
  ['truncated dataset', fixture(cappedRows.slice(1), { ...exhausted, productsPushed: 25 }), /does not match/],
  ['malformed dataset', { ...fixture(cappedRows), malformedDataset: true }, /does not match/],
  ['duplicate products', fixture([cappedRows[1], ...cappedRows.slice(1)], exhausted), /Unexpected product records/],
  ['redirected storefront', fixture([product(1, 80, true, 'other.example'), ...cappedRows.slice(1)], exhausted), /unexpected storefront/],
  ['HTTP failure on later page', { ...fixture(products(1001)), badPage: 1000 }, /API 503/, ['--max-products', '1200']],
  ['failed run', fixture(cappedRows, exhausted, { status: 'FAILED' }), /Actor status is FAILED/],
  ['webhook failure', {
    ...fixture([product(1, 50), ...cappedRows.slice(1)], exhausted),
    webhookStatus: 503,
  }, /Slack webhook failed/],
];

for (const [name, mock, message, cli = []] of failures) {
  test(name + ' fails the CLI and leaves the baseline untouched', async (t) => {
    const directory = await setup(t);
    const file = path.join(directory, example + '.json');
    const saved = JSON.stringify({ products: cappedRows });
    await writeFile(file, saved);
    const result = await check(directory, mock, cli, { SLACK_WEBHOOK_URL: 'https://hooks.example.org/test' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Apify run test-run/);
    assert.match(result.stderr, message);
    assert.equal(apifyStarts(result.requests).length, 1);
    assert.equal(await readFile(file, 'utf8'), saved);
    if (name !== 'webhook failure') {
      assert.ok(result.requests.every(({ url }) => new URL(url).hostname !== 'hooks.example.org'));
    }
  });
}

test('a failed first check leaves no baseline', async (t) => {
  const directory = await setup(t);
  const failed = await check(directory, fixture(products(24), exhausted));
  assert.equal(failed.status, 1);
  assert.equal(apifyStarts(failed.requests).length, 1);
  await assert.rejects(readFile(path.join(directory, example + '.json')), { code: 'ENOENT' });
});

test('a bad local snapshot fails before the paid start', async (t) => {
  const directory = await setup(t);
  await writeFile(path.join(directory, example + '.json'), 'not JSON');
  const failed = await check(directory, fixture(cappedRows, exhausted));
  assert.equal(failed.status, 1);
  assert.equal(failed.requests.length, 0);
});

test('an ambiguous start or a polling timeout never creates a second Actor run', async (t) => {
  const directory = await setup(t);
  const startFailure = await check(directory, { ...fixture(cappedRows), startStatus: 503 });
  assert.equal(startFailure.status, 1);
  assert.match(startFailure.stderr, /Check Apify Runs/);
  assert.equal(startFailure.requests.length, 1);
  assert.equal(apifyStarts(startFailure.requests).length, 1);
  const timeout = await check(directory, fixture(cappedRows, exhausted, { status: 'RUNNING' }));
  assert.equal(timeout.status, 1);
  assert.match(timeout.stderr, /Apify run test-run: Actor status is RUNNING/);
  assert.equal(apifyStarts(timeout.requests).length, 1);
  assert.equal(timeout.requests.filter(({ method }) => method === 'GET').length, 5);
  await assert.rejects(readFile(path.join(directory, example + '.json')), { code: 'ENOENT' });
});

test('a verified capped v1 baseline remains useful across the snapshot update', async (t) => {
  const directory = await setup(t);
  const old = {
    schemaVersion: 1,
    products: cappedRows,
    maxProductsPerStore: 25,
    runStatus: 'SUCCEEDED',
    incomplete: true,
    incompleteReasons: ['apify_charge_limit_reached', 'hit_max_products_cap_25'],
  };
  await writeFile(path.join(directory, example + '.json'), JSON.stringify(old));
  const result = await check(directory, fixture([product(1, 50), ...cappedRows.slice(1)], exhausted));
  assert.equal(reportFrom(result).stores[0].diff.summary.priceDrops, 1);
});

test('an incomplete v1 baseline from a failed page does not produce alerts', async (t) => {
  const directory = await setup(t);
  const old = {
    schemaVersion: 1,
    products: [product(1, 20)],
    maxProductsPerStore: 25,
    runStatus: 'SUCCEEDED',
    incomplete: true,
    incompleteReasons: ['store_failed:catalog_page_2_http_503'],
  };
  await writeFile(path.join(directory, example + '.json'), JSON.stringify(old));
  const result = await check(directory, fixture(cappedRows, exhausted));
  assert.equal(reportFrom(result).stores[0].diff.isBaseline, true);
});

test('a non-root link cannot expand scope, expose a secret or change a saved snapshot', async (t) => {
  const directory = await setup(t);
  const cleanPreview = await check(directory, fixture([]), ['--dry-run', '--stores=https://example.org/'], { SHOPIFY_AUTHORIZED_SOURCES: '' });
  assert.equal(cleanPreview.status, 0);
  assert.deepEqual(JSON.parse(cleanPreview.stdout).actorInput.storeUrls, ['https://example.org']);
  const file = path.join(directory, example + '.json');
  const saved = JSON.stringify({ products: products(25) });
  await writeFile(file, saved);
  for (const raw of [
    'https://example.org/products/shoe?token=secret', 'example.org/en-gb?market=uk#top', 'example.org/collections/sale',
    'example.org/..', 'example.org#', 'example.org?', 'example.org:443/', 'example.org\\', 'example.org/%2e',
    '%65xample.org', 'example.org\n', 'example.org,', ',example.org', 'example.org, ,example.com',
    'demo.signalbeam.example/discount', 'https://example.org,example.com/hidden',
  ]) {
    const result = await check(directory, fixture(products(25), exhausted), [], { STORE_URLS: raw });
    assert.equal(result.status, 1, raw);
    assert.deepEqual(result.requests, []);
    assert.match(result.stderr, /root/);
    assert.doesNotMatch(result.stdout + result.stderr, /en-gb|hidden|products\/shoe|secret|example\.org/i);
    assert.equal(await readFile(file, 'utf8'), saved);
  }
});

test('missing currency suppresses price changes while keeping restock alerts', async (t) => {
  const directory = await setup(t);
  const baseline = products(25).map((item) => ({ ...item, currency: null }));
  baseline[0].variants[0].available = false;
  await writeFile(path.join(directory, example + '.json'), JSON.stringify({ products: baseline }));
  const current = products(25).map((item) => ({ ...item, currency: null }));
  current[0].variants[0].price = 50;
  current[0].variants[0].available = true;

  const live = await check(directory, fixture(current, exhausted), ['--stores=https://example.org/']);
  const liveReport = reportFrom(live);
  assert.equal(liveReport.stores[0].diff.summary.priceDrops, 0);
  assert.equal(liveReport.stores[0].diff.summary.restocks, 1);
  assert.equal(liveReport.stores[0].diff.summary.priceComparisonsSkippedCurrency, 25);
  assert.match(liveReport.stores[0].diff.warnings[0], /25 matched variants.*missing currency/);
});
