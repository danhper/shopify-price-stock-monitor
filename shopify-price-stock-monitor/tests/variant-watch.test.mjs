import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareFiles } from '../../skills/shopify-variant-watch/scripts/compare.mjs';

const BEFORE = '2025-01-01T00:00:00Z';
const AFTER = '2025-01-02T00:00:00Z';
const STORE = 'alpha.example';

function variant(id, price = 10, available = true) {
  return { id, price, available, sku: `SKU-${id}` };
}

function product(scrapedAt, variants, fields = {}) {
  return {
    recordType: 'product',
    storeDomain: STORE,
    productId: 1201,
    handle: 'everyday-shoe',
    title: 'Everyday Shoe',
    productTitle: 'Everyday Shoe',
    descriptionText: 'DESCRIPTION_THAT_MUST_NOT_APPEAR',
    currency: 'USD',
    scrapedAt,
    variants,
    ...fields,
  };
}

function snapshot(capturedAt, products, fields = {}) {
  return {
    schemaVersion: 2,
    mode: 'catalog_only',
    runStatus: 'SUCCEEDED',
    storeDomain: STORE,
    capturedAt,
    maxProductsPerStore: 50,
    incomplete: false,
    productCount: products.length,
    products,
    ...fields,
  };
}

async function files(t) {
  const directory = await mkdtemp(join(tmpdir(), 'shopify-variant-watch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const before = join(directory, 'before.json');
  const after = join(directory, 'after.json');
  const watch = join(directory, 'watch.json');
  return {
    directory, before, after, watch,
    async compare(left, right, watched) {
      await writeFile(before, JSON.stringify(left));
      await writeFile(after, JSON.stringify(right));
      if (watched === undefined) return compareFiles([before, after]);
      await writeFile(watch, JSON.stringify(watched));
      return compareFiles([before, after, '--watch', watch]);
    },
  };
}

test('a linked skill runs from the caller’s directory and stays quiet on import', async (t) => {
  const { directory: cwd } = await files(t);
  const skill = fileURLToPath(new URL('../../skills/shopify-variant-watch/', import.meta.url));
  const alias = 'linked skill';
  await symlink(skill, join(cwd, alias), 'junction');
  const cli = join(alias, 'scripts', 'compare.mjs');
  const asset = name => join(alias, 'assets', name + '.json');
  const run = (...args) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  const sample = run(cli, asset('before'), asset('after'), '--watch', asset('watch'));
  assert.equal(sample.status, 0, sample.stderr);
  const { variants, summary } = JSON.parse(sample.stdout);
  assert.equal(summary.watchedPairs, 5);
  assert.deepEqual(variants.find(v => v.variantId === 31).changes, ['price_drop', 'restock']);
  assert.deepEqual(variants.find(v => v.variantId === 34).reviewReasons, ['absent_after']);

  const missing = run(cli);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Usage:/);
  const imported = run('--input-type=module', '-e', "await import('./linked skill/scripts/compare.mjs')", 'nonexistent');
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, '');
  assert.equal(imported.stderr, '');
});

test('keeps display labels for sizes and colors without treating their text as an ID', async (t) => {
  const input = await files(t);
  const before = [product(BEFORE, [{...variant(31, 80, false), title: ' Olive / M\n ' }])];
  const after = [product(AFTER, [
    {...variant(31, 64, true), title: 'Green / Medium'},
    {...variant(32, 80, false), title: 'Olive / M'},
  ])];
  const {variants} = await input.compare(before, after);
  assert.equal(variants.length, 2);
  assert.equal(variants[0].before.variantTitle, 'Olive / M');
  assert.equal(variants[0].after.variantTitle, 'Green / Medium');
  assert.deepEqual(variants[0].changes, ['price_drop', 'restock']);
  assert.equal(variants[1].status, 'not_observed');
  assert.equal(variants[1].before, null);
});

test('joins exact variant and store pairs and reports only supported observed changes', async (t) => {
  const input = await files(t);
  const before = [
    product(BEFORE, [variant(5, 11, false), variant(7), variant(12), variant(15)], { storeDomain: 'Alpha.example.' }),
    product(BEFORE, [variant(5), variant(17)], { storeDomain: 'beta.example' }),
    { recordType: 'store_profile', contacts: { emails: ['PRIVATE_PROFILE_DATA'] } },
  ];
  const after = [
    product(AFTER, [variant(5, '9.00'), variant(7), variant(12)], { productId: 1444, productTitle: 'Renamed Shoe' }),
    product(AFTER, [variant(5, 30, false)], { storeDomain: 'beta.example' }),
  ];
  const watch = [5, '7', 15, 99].map(variantId => ({storeDomain: STORE,variantId}));
  watch.push({storeDomain: 'beta.example',variantId: 5}, {storeDomain: 'beta.example',variantId: 17});
  const report = await input.compare(before, after, watch);
  assert.deepEqual(report.variants.map((row) => [row.storeDomain, row.variantId, row.status, row.changes]), [
    [STORE, 5, 'changed', ['price_drop', 'restock']],
    [STORE, 7, 'unchanged', []],
    [STORE, 15, 'not_observed', []],
    [STORE, 99, 'not_observed', []],
    ['beta.example', 5, 'changed', ['price_increase', 'out_of_stock']],
    ['beta.example', 17, 'not_observed', []],
  ]);
  const first = report.variants[0];
  assert.deepEqual(first.before, {
    observedAt: '2025-01-01T00:00:00.000Z',
    sku: 'SKU-5',
    variantTitle: null,
    productTitle: 'Everyday Shoe',
    sourceUrl: 'https://alpha.example/products/everyday-shoe?variant=5',
    price: 11,
    currency: 'USD',
    available: false,
  });
  assert.equal(first.after.productTitle, 'Renamed Shoe');
  assert.equal(first.after.sourceUrl, 'https://alpha.example/products/everyday-shoe?variant=5');
  assert.deepEqual(report.variants[3].reviewReasons, ['absent_before', 'absent_after']);
  assert.equal(report.summary.watchedMissingBoth, 1);
  assert.equal(report.summary.unchangedPairs, 1);
  assert.equal(report.coverage.before.productCount, 2);
  assert.equal(report.coverage.before.completeness, 'unknown');
  assert.doesNotMatch(JSON.stringify(report), /DESCRIPTION_THAT_MUST_NOT_APPEAR|PRIVATE_PROFILE_DATA|other\.example/);
  assert.deepEqual(report, await input.compare([...before].reverse(), [...after].reverse(), [...watch].reverse()));
});

test('holds cross-file host conflicts for review without suppressing a different store', async (t) => {
  const input = await files(t);
  const earlier = product(BEFORE, [variant(5, 11, false)]);
  const later = product(AFTER, [variant(5, 9, true)]);
  const www = 'www.' + STORE;
  const report = await input.compare(
    [{ ...earlier, storeDomain: www }, { ...earlier, storeDomain: 'beta.example' }],
    [later, { ...later, storeDomain: 'beta.example' }],
  );
  assert.deepEqual(report.variants[0].reviewReasons, ['store_alias_conflict']);
  assert.equal(report.variants[0].status, 'review');
  assert.deepEqual(report.variants[0].changes, []);
  assert.deepEqual(report.variants[1].changes, ['price_drop', 'restock']);
  assert.equal(report.summary.changedPairs, 1);
  assert.equal(report.summary.reviewPairs, 1);
  assert.equal(report.summary.changes.price_drop, 1);
  assert.equal(report.summary.changes.restock, 1);

  const watched = await input.compare([earlier], [later], [{ storeDomain: www, variantId: 5 }]);
  assert.deepEqual(watched.variants[0].reviewReasons, ['watch_store_alias_conflict']);
  assert.equal(watched.variants[0].status, 'review');
  assert.equal(watched.summary.changedPairs, 0);

  const mismatch = await input.compare(snapshot(BEFORE, [earlier], { storeDomain: www }), snapshot(AFTER, [later]));
  assert.ok(mismatch.variants[0].reviewReasons.includes('variant_outside_snapshot_store'));
  assert.equal(mismatch.summary.changedPairs, 0);
  assert.equal(mismatch.coverage.before.reviewReasons.product_outside_snapshot_store, 1);
});

test('uses exact product URL hosts when the exporter normalizes the store field', async (t) => {
  const input = await files(t);
  const url = 'https://www.alpha.example/products/everyday-shoe';
  const earlier = product(BEFORE, [variant(5, 11, false)], { url });
  const later = product(AFTER, [variant(5, 9, true)], { url: url + '?omit=this' });
  const watch = [{ storeDomain: 'WWW.Alpha.example.', variantId: 5 }];
  const good = await input.compare(snapshot(BEFORE, [earlier]), snapshot(AFTER, [later]), watch);
  assert.deepEqual(good.variants[0].changes, ['price_drop', 'restock']);
  assert.equal(good.variants[0].after.sourceUrl, url + '?variant=5');
  assert.equal(good.summary.reviewPairs, 0);

  for (const different of [undefined, 'https://alpha.example/products/everyday-shoe']) {
    const conflict = await input.compare([earlier], [{ ...later, url: different }]);
    assert.deepEqual(conflict.variants[0].reviewReasons, ['store_alias_conflict']);
    assert.equal(conflict.summary.changedPairs, 0);
  }
  const watched = await input.compare([earlier], [later], [{ storeDomain: STORE, variantId: 5 }]);
  assert.deepEqual(watched.variants[0].reviewReasons, ['watch_store_alias_conflict']);
  assert.deepEqual(watched.variants[0].changes, []);
});

test('a conflicting or malformed product URL cannot create alerts or pass through to a report', async (t) => {
  const input = await files(t);
  const before = [product(BEFORE, [variant(5)])];
  for (const url of ['https://other.example/products/avoid?look=here', 'https://alpha.example@other.example/',
    'https://other.example@alpha.example/', 'https://alpha.example:8080/', 'javascript:invalid', 12]) {
    const report = await input.compare(before, [product(AFTER, [variant(5, 8, false)], { url })]);
    const [row] = report.variants;
    assert.equal(row.status, 'review');
    assert.deepEqual(row.changes, []);
    assert.ok(row.reviewReasons.includes('after_invalid_product_host'));
    assert.equal(row.after.sourceUrl, null);
    assert.doesNotMatch(JSON.stringify(report), /other\.example|javascript:|look=here/);
  }
});

test('a watch file limits both rows and change counts to the requested pairs', async (t) => {
  const input = await files(t);
  const before = [product(BEFORE, [variant(10, 80), variant(20, 40)])];
  const after = [product(AFTER, [variant(10, 64), variant(20, 35)])];
  const filtered = await input.compare(before, after, [{ storeDomain: STORE, variantId: 10 }]);
  assert.deepEqual(filtered.variants.map(row => row.variantId), [10]);
  assert.equal(filtered.summary.changes.price_drop, 1);
  assert.equal((await input.compare(before, after)).summary.changes.price_drop, 2);
  assert.equal((await input.compare(before, after, [])).variants.length, 0);
  const malformed = await input.compare(before, after, [{ id: 10 }]);
  assert.equal(malformed.summary.invalidWatchEntries, 1);
  assert.equal(malformed.summary.changedPairs, 0);
  assert.deepEqual(malformed.variants, []);
});

test('uses only the current monitor products and reports limited coverage', async (t) => {
  const input = await files(t);
  const before = snapshot(BEFORE, [product(BEFORE, [variant(6, 8, true), variant(7)])]);
  const priorBaseline = snapshot(BEFORE, [product(BEFORE, [variant(7)])]);
  const after = snapshot(AFTER, [product(undefined, [variant(6, 9, false)])], {
    maxProductsPerStore: 1,
    incomplete: true,
    lastCompleteSnapshot: priorBaseline,
  });
  const report = await input.compare(before, after, [6, 7].map(variantId => ({ storeDomain: STORE, variantId })));
  assert.equal(report.coverage.after.completeness, 'sampled');
  assert.equal(report.coverage.after.scope.maxProductsPerStore, 1);
  assert.equal(report.coverage.scope, 'unrecorded_collection');
  assert.equal(report.variants[0].after.observedAt, '2025-01-02T00:00:00.000Z');
  assert.deepEqual(report.variants[0].changes, ['price_increase', 'out_of_stock']);
  assert.deepEqual(report.variants[1].reviewReasons, ['absent_after']);
  assert.equal(report.summary.watchedMissingAfter, 1);
});

test('retains stock evidence through price and currency problems and price evidence through bad availability', async (t) => {
  const input = await files(t);
  const report = await input.compare([
    product(BEFORE, [variant(1, 10, false)], { currency: 'GBP' }),
    product(BEFORE, [variant(2, 0, 'true')]),
    product(BEFORE, [variant(3, null, true)], { currency: null }),
  ], [
    product(AFTER, [variant(1, 20), variant(2, 1), variant(3, 20, false)]),
  ]);
  assert.deepEqual(report.variants.map((row) => row.changes), [
    ['restock'], ['price_increase'], ['out_of_stock'],
  ]);
  assert.deepEqual(report.variants.map((row) => row.reviewReasons), [
    ['currency_changed'], ['before_unknown_availability'], ['before_unknown_price', 'before_unknown_currency'],
  ]);
  assert.equal(report.summary.changedPairs, 3);
  assert.equal(report.summary.reviewPairs, 3);
});

test('flags ambiguous matches and exact IDs that cannot be recovered from malformed input', async (t) => {
  const input = await files(t);
  await writeFile(input.before, JSON.stringify([
    product(BEFORE, [variant(1), variant('1'), variant(2), variant('UNSAFE_LITERAL')]),
    product(BEFORE, [variant(3)], { storeDomain: 'www.alpha.example' }),
  ]).replace('"UNSAFE_LITERAL"', '4.0000000000000001'));
  await writeFile(input.after, JSON.stringify([product(AFTER, [
    variant(1, 3), variant(2, 4), variant(3, 5), variant(4, 6), variant('9007199254740993'),
  ])]));
  await writeFile(input.watch, JSON.stringify([
    ...[1, 2, 3, 4].map(variantId => ({ storeDomain: STORE, variantId })),
    { storeDomain: STORE, variantId: 6 },
    { storeDomain: 'www.alpha.example', variantId: '6' },
    { storeDomain: STORE, variantId: '9007199254740993' },
  ]));
  const report = await compareFiles([input.before, input.after, '--watch', input.watch]);
  assert.equal(report.coverage.before.reviewReasons.invalid_variant_id, 1);
  assert.equal(report.coverage.after.reviewReasons.invalid_variant_id, 1);
  assert.equal(report.coverage.before.reviewReasons.duplicate_variant, 1);
  assert.equal(report.summary.invalidWatchEntries, 1);
  assert.equal(report.summary.changedPairs, 0);
  assert.ok(report.variants[0].reviewReasons.includes('duplicate_before'));
  assert.ok(report.variants[1].reviewReasons.includes('before_store_alias_conflict'));
  assert.ok(report.variants[3].reviewReasons.includes('absent_before'));
  assert.ok(report.variants[4].reviewReasons.includes('watch_store_alias_conflict'));
  assert.ok(report.variants[4].reviewReasons.includes('duplicate_watch_pair'));
});

test('rejects reversed time, contradictory scopes, and unsafe evidence links', async (t) => {
  const input = await files(t);
  const report = await input.compare(
    snapshot(AFTER, [product(AFTER, [variant(2)], { handle: '../wrong' }), product(AFTER, [variant(3)], { storeDomain: 'beta.example' })], { collectionHandle: 'shoes' }),
    snapshot(BEFORE, [product(BEFORE, [variant(2, 2, false), variant(3, 2, false)])], { collectionHandle: 'shirts' }),
  );
  assert.deepEqual(report.coverage.reviewReasons, ['collection_scope_mismatch', 'capture_time_reversed']);
  assert.equal(report.coverage.before.reviewReasons.product_outside_snapshot_store, 1);
  assert.equal(report.variants[0].before.sourceUrl, null);
  assert.deepEqual(report.variants[0].changes, []);
  assert.ok(report.variants[0].reviewReasons.includes('observation_time_reversed'));
  assert.ok(report.variants[0].reviewReasons.includes('before_invalid_handle'));
  assert.equal(report.variants[0].status, 'review');
  const badDate = await input.compare([product('2025-02-30T00:00:00Z', [variant(5)])], [
    product(AFTER, [variant(5, 1, false)]),
  ]);
  assert.deepEqual(badDate.variants[0].changes, []);
  assert.deepEqual(badDate.variants[0].reviewReasons, ['before_unknown_observation_time']);
});

test('fails closed on invalid arguments, malformed JSON, and non-regular files', async (t) => {
  const input = await files(t);
  await writeFile(input.before, '[]');
  await writeFile(input.after, '[]');
  await assert.rejects(compareFiles([input.before, input.after, '--wat', input.watch]), /Usage/);
  await assert.rejects(compareFiles([input.before, input.after, '--watch']), /Usage/);
  await assert.rejects(compareFiles(['https://alpha.example', input.after]), /Usage/);
  await assert.rejects(compareFiles([input.directory, input.after]), /regular file/);
  if (process.platform !== 'win32') {
    await symlink(input.before, input.watch);
    await assert.rejects(compareFiles([input.watch, input.after]), /regular file/);
  }
  await writeFile(input.after, '[bogus]');
  await assert.rejects(compareFiles([input.before, input.after]), /valid UTF-8 JSON/);
  await writeFile(input.after, Buffer.from([0x22, 0xff, 0x22]));
  await assert.rejects(compareFiles([input.before, input.after]), /valid UTF-8 JSON/);
  await writeFile(input.after, '{"schemaVersion":1,"products":[]}');
  await assert.rejects(compareFiles([input.before, input.after]), /version 2/);
});

test('bounds file and aggregate record input', async (t) => {
  const input = await files(t);
  await writeFile(input.before, '[]');
  await writeFile(input.after, '[]');
  await truncate(input.after, 16 * 1024 * 1024 + 1);
  await assert.rejects(compareFiles([input.before, input.after]), /16 MiB/);
  const observations = [product(AFTER, Array.from({ length: 50_000 }, () => variant(5)))];
  await assert.rejects(input.compare(observations, observations), /100,000 record limit/);
});
