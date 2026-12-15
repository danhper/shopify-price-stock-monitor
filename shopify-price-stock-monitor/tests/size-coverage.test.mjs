import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { sizeCoverage } from '../src/size-coverage.mjs';

const fixture = name => readFileSync(new URL('../examples/size-coverage/' + name, import.meta.url), 'utf8');
const sample = fixture('feed.csv');
const current = JSON.parse(fixture('catalog.json'));
const sizes = ['S', 'M', 'L'];
const label = 'custom_label_0';
const options = { coreSizes: sizes, label };
const origin = 'https://demo.example/products/studio-tee';
const link = id => origin + '?variant=' + id;

function offer(number, size, extra = {}) {
  return { id: String(number).padStart(4, '0'), item_group_id: 'tee', color: 'Ink',
    size, link: link(number), availability: 'in_stock', ...extra };
}

function table(items, delimiter = ',') {
  const names = [...new Set(items.flatMap(Object.keys))];
  const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  return [names, ...items.map(item => names.map(name => item[name]))]
    .map(values => values.map(quote).join(delimiter)).join('\r\n');
}

const single = (fields = {}, extra = {}) => sizeCoverage(table([offer(35, 'S', fields)]),
  { coreSizes: ['S'], label, ...extra });

function blocked(result) {
  assert.equal(result.counts.proposed, 0);
  assert.equal(result.proposalTsv, '');
  assert.ok(result.proposalReason);
  for (const row of result.rows) {
    assert.equal(row.status, 'review');
    assert.ok(row.reason);
    assert.equal(row.proposedLabel, '');
  }
}

test('sample distinguishes a thin color with only XL from a healthy or entirely unavailable color', () => {
  const { groups, counts, proposalTsv, rows } = sizeCoverage(sample, { ...options, catalog: current });
  assert.deepEqual(counts, { groups: 5, offers: 15, ready: 1, thin: 1, unavailable: 1, review: 2, proposed: 7 });
  assert.deepEqual(groups.map(group => [group.color, group.status]), [
    ['Olive', 'thin'], ['Ink', 'ready'], ['Clay', 'unavailable'], ['Pine', 'review'], ['Marine', 'review'],
  ]);
  assert.deepEqual(groups[0].unavailableSizes, sizes);
  assert.deepEqual(groups[1].availableSizes, sizes);
  assert.deepEqual(groups[3].missingSizes, ['M']);
  assert.deepEqual(groups[3].unavailableSizes, []);
  assert.deepEqual(groups[4].unknownSizes, ['M']);
  assert.equal(rows[13].feedAvailability, 'in_stock');
  assert.equal(rows[13].catalogAvailable, false);
  assert.equal(rows[13].checkedAt, current[1].scrapedAt);
  assert.match(rows[13].reason, /disagree/);
  assert.equal(rows[14].reason, 'Review this group because of feed row 15.');
  assert.equal(proposalTsv, [
    'id\tcustom_label_0', '0001\tsize_thin', '0002\tsize_thin', '0003\tsize_thin',
    '0004\tsize_thin', '0005\tsize_ready', '0006\tsize_ready', '0007\tsize_ready', '',
  ].join('\r\n'));
});

test('catalog is optional and all outputs are deterministic without modifying caller data', () => {
  const input = structuredClone(current);
  const result = sizeCoverage(sample, options);
  assert.deepEqual(result.counts, { groups: 5, offers: 15, ready: 2, thin: 1, unavailable: 1, review: 1, proposed: 10 });
  assert.equal(result.storeDomain, 'demo.example');
  assert.deepEqual(result.coreSizes, sizes);
  assert.ok(result.rows.every(row => row.catalogAvailable === null && row.checkedAt === ''));
  const check = () => sizeCoverage(sample, { ...options, catalog: current });
  assert.deepEqual(check(), check());
  assert.deepEqual(current, input);
});

test('reads UTF-8 BOM, TSV, escaped quotes and multiline cells, retaining physical source line numbers', () => {
  const feed = table([
    offer(35, 's', { color: 'Blue, "Ink"', title: 'Product\nline 2', availability: 'In Stock' }),
    offer(36, 'm', { color: 'Blue, "Ink"', availability: 'Out of Stock' }),
  ], '\t').replace('item_group_id', 'Item Group ID');
  const result = sizeCoverage('\ufeff' + feed, { coreSizes: [' S ', ' M '], label: 'custom_label_4' });
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].color, 'Blue, "Ink"');
  assert.deepEqual(result.groups[0].availableSizes, ['S']);
  assert.deepEqual(result.groups[0].unavailableSizes, ['M']);
  assert.equal(result.groups[0].status, 'thin');
  assert.deepEqual(result.rows.map(row => row.row), [2, 4]);
  assert.equal(result.proposalTsv, 'id\tcustom_label_4\r\n0035\tsize_thin\r\n0036\tsize_thin\r\n');
  assert.match(result.reviewCsv, /"Blue, ""Ink"""/);
  assert.doesNotMatch(result.reviewCsv, /line 2/);
});

test('does not combine different size systems, fits, colors, attributes or distinct styles', () => {
  for (const attribute of ['item_group_id', 'color', 'fit', 'size_system', 'size_type', 'width', 'inseam',
    'gender', 'age_group', 'material', 'pattern', 'style', 'condition']) {
    const feed = table([offer(1, 'S', { [attribute]: 'First' }), offer(2, 'M', { [attribute]: 'Second' })]);
    const result = sizeCoverage(feed, { coreSizes: ['S', 'M'], label });
    assert.equal(result.counts.groups, 2, attribute);
    blocked(result);
  }
  const tricky = table([offer(1, 'S', { color: 'Blue|Gray', fit: 'Tall' }),
    offer(2, 'M', { color: 'Blue', fit: 'Gray|Tall' })]);
  assert.equal(sizeCoverage(tricky, { coreSizes: ['S', 'M'] }).groups.length, 2);
});

test('refuses to infer size, color or group from SKU, title, ID or adjacent rows', () => {
  for (const name of ['color', 'size', 'item_group_id', 'id']) {
    blocked(single({ [name]: '', title: 'Ink / S', sku: 'TEE-Ink-S', product_type: 'Shirts' }));
  }
  blocked(single({ size: 'One size' }));
  blocked(single({ size: 'XL' }));
  blocked(single({ variant_option: 'dimension:other' }));
  const result = sizeCoverage(table([offer(35, 'S'), offer(36, 'M')]), options);
  blocked(result);
  assert.deepEqual(result.groups[0].missingSizes, ['L']);
  assert.deepEqual(result.groups[0].unavailableSizes, []);
});

test('nonstandard availability, paused or excluded offers put the entire group on hold', () => {
  for (const fields of [
    { availability: 'preorder' }, { availability: 'backorder' }, { availability: '' }, { availability: 'false' },
    { availability: 'maybe' }, { pause: 'ads' }, { excluded_destination: 'Shopping_ads' },
    { expiration_date: '2027-01-01' }, { availability_date: '2026-12-15' }, { status: 'Disapproved' },
    { included_destination: 'Display_ads' }, { product_status: 'Pending' }, { approval_status: 'Rejected' },
  ]) {
    const result = sizeCoverage(table([offer(35, 'S'), offer(36, 'M', fields)]), { coreSizes: ['S', 'M'], label });
    blocked(result);
    assert.deepEqual(result.groups[0].unknownSizes, ['M']);
    assert.deepEqual(result.groups[0].unavailableSizes, []);
  }
});

test('rejects duplicate offer IDs, case-only differences, repeated variant IDs and duplicate sizes across the file', () => {
  for (const fields of [{ id: 'SKU' }, { id: 'sku' }, { link: link(35) }]) {
    const result = sizeCoverage(table([offer(35, 'S', { id: 'SKU' }), offer(36, 'S', { color: 'Green', ...fields })]),
      { coreSizes: ['S'], label });
    assert.equal(result.groups.length, 2);
    blocked(result);
  }
  blocked(sizeCoverage(table([offer(35, 'S'), offer(36, 's')]), { coreSizes: ['S'], label }));
  const result = sizeCoverage(table([offer(35, 'S'), offer(36, 'M'), offer(37, 'L')]), options);
  assert.equal(result.counts.proposed, 3);
});

test('labels are opt-in and a single occupied cell blocks the whole requested slot without losing the review', () => {
  const report = sizeCoverage(sample, { coreSizes: sizes });
  assert.equal(report.proposalTsv, '');
  assert.equal(report.counts.proposed, 0);
  assert.equal(report.reviewCsv.trimEnd().split('\r\n').length, 16);
  for (const name of ['custom_label_0', 'Custom label 0', 'g:custom_label_0', 'customLabel0', 'Custom label 0 [custom_label_0]']) {
    const feed = table([offer(1, 'S'), offer(2, 'S', { color: 'Red', [name]: 'clearance' })]);
    const taken = sizeCoverage(feed, { coreSizes: ['S'], label });
    assert.equal(taken.counts.ready, 2);
    assert.equal(taken.proposalTsv, '');
    assert.match(taken.proposalReason, /already/);
    assert.equal(sizeCoverage(feed, { coreSizes: ['S'], label: 'custom_label_3' }).counts.proposed, 2);
  }
  for (const value of ['custom_label_5', 'id', 'custom_label_1\n', 'custom_label_2\tprice', [], 3]) {
    assert.throws(() => single({}, { label: value }), /custom label/);
  }
});

test('matches exact variant ID and handle under one host, strips tracking and exposes no unrelated catalog cells', () => {
  const catalog = structuredClone(current);
  catalog[0].title = '=PRIVATE_TITLE()';
  catalog[0].descriptionText = 'PRIVATE_DESCRIPTION';
  catalog[0].variants[4].title = 'Do not infer sizes from this';
  catalog[0].variants[4].sku = 'PRIVATE_SKU';
  const report = single({ link: link(35) + '&utm_source=PRIVATE_AD&gclid=PRIVATE_CLICK' }, { catalog });
  assert.equal(report.rows[0].link, link(35));
  assert.equal(report.rows[0].catalogAvailable, true);
  assert.equal(report.rows[0].status, 'ready');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|infer sizes/);
  blocked(single({ shopify_variant_id: '36' }));
  for (const fields of [{ link: link(1000) }, { link: link(41) }, { shopify_product_id: '102' }]) {
    const result = single(fields, { catalog });
    blocked(result);
    assert.equal(result.rows[0].catalogAvailable, null);
  }
});

test('unknown catalog evidence never counts as an unavailable size', () => {
  for (const change of [
    list => list.push(structuredClone(list[0])),
    list => { list[0].variantCount++; },
    list => { list[0].variants[4].available = 'true'; },
    list => { delete list[0].variants[4].available; },
    list => { list[0].scrapedAt = '2026-02-31T00:00:00.000Z'; },
    list => { list[0].scrapedAt = null; },
    list => { list[1].productId = list[0].productId; },
    list => { list[1].variants[0].id = '35'; },
    list => { list[0].variants[0].id = 35; },
    list => { list.shift(); },
  ]) {
    const catalog = structuredClone(current);
    change(catalog);
    const report = single({}, { catalog });
    blocked(report);
    assert.deepEqual(report.groups[0].unknownSizes, ['S']);
    assert.deepEqual(report.groups[0].unavailableSizes, []);
    assert.equal(report.rows[0].catalogAvailable, null);
  }
});

test('retains numeric text exactly while rejecting unsafe numeric catalog IDs', () => {
  const catalog = structuredClone(current);
  catalog[0].variants[4].id = '9007199254740993';
  const result = single({ link: link('9007199254740993'), id: '000000000000000001234567890' }, { catalog });
  assert.equal(result.rows[0].variantId, '9007199254740993');
  assert.match(result.proposalTsv, /\r\n000000000000000001234567890\tsize_ready\r\n$/);
  for (const value of [1.25, 0, -1, 9007199254740992, '035', '35e0', null, true]) {
    catalog[0].variants[4].id = value;
    assert.throws(() => single({}, { catalog }), /positive product and variant IDs/);
  }
});

test('one store and one market only, including catalog evidence and optional source fields', () => {
  const mixed = table([offer(35, 'S'), offer(36, 'M', { link: link(36).replace('demo.', 'www.demo.') })]);
  assert.throws(() => sizeCoverage(mixed, options), /single storefront/);
  for (const field of ['language', 'feed_label', 'country', 'target_country', 'market', 'currency', 'content_language']) {
    const [first, second] = field === 'currency' ? ['CAD', 'USD'] : ['CA', 'US'];
    const feed = table([offer(35, 'S', { [field]: first }), offer(36, 'M', { [field]: second })]);
    assert.throws(() => sizeCoverage(feed, options), /one feed label/);
  }
  assert.throws(() => single({ link: link(35).replace('demo.', 'other.') }, { catalog: current }), /single storefront/);
  const catalog = structuredClone(current);
  catalog[1].url = catalog[1].url.replace('demo.', 'other.');
  catalog[1].storeDomain = 'other.example';
  assert.throws(() => single({}, { catalog }), /single storefront/);
  for (const bad of [null, [], {}, [null], [{ recordType: 'store_profile' }], [{ ...current[0], handle: 'other' }],
    [{ ...current[0], storeDomain: 'other.example' }], [{ ...current[0], url: link(35) }]]) {
    assert.throws(() => single({}, { catalog: bad }), /catalog/);
  }
});

test('rejects unsafe or ambiguous product links and market-specific routes', () => {
  for (const value of [
    origin, link(0), link('01'), link('2.1'), link(35) + '&variant=35', link(35) + '&country=US',
    link(35) + '&currency=USD', link(35) + '#details', link(35).replace('https', 'http'),
    link(35).replace('demo', 'user@demo'), link(35).replace('/products/', '/en-gb/products/'),
    link(35).replace('/products/', '/misc/../products/'), link(35).replace('/products/', '/%2e%2e/products/'),
    link(35).replace('demo.example', '127.0.0.1'), '//example.com', '=HYPERLINK("https://demo.example")',
    'javascript:alert(1)', 'https://demo.example\\@other.example/products/drop?variant=7',
  ]) {
    const result = single({ link: value });
    blocked(result);
    assert.equal(result.rows[0].link, '');
  }
});

test('neutralizes spreadsheet formula prefixes and control characters, never turning unsafe data into proposal IDs', () => {
  for (const value of ['=1+1', '+SUM(A1)', '-1+1', '@BAD', '   =BAD()', '\r\n=BAD()', '\t@BAD', '\u0000=1',
    '\u202e=1', '＝1', '＋BAD', '－1', '＠BAD', '=HYPERLINK("https://bad.example/test")']) {
    const result = single({ id: value });
    blocked(result);
    assert.match(result.reviewCsv, /"'\s*[=+\-@＝＋－＠]/);
    assert.equal(result.reviewCsv.split('\r\n').length, 3);
    assert.doesNotMatch(result.reviewCsv, /[\u0000\t\u202e]/);
  }
  for (const value of [' 0035', '0035 ', '0035\tready', 'bad\r\nrow', 'foo"bar', 'b'.repeat(51)]) {
    blocked(single({ id: value }));
  }
  for (const name of ['size', 'color', 'item_group_id', 'fit', 'availability']) blocked(single({ [name]: '=1' }));
});

test('blocks malformed CSV and bad core size values with useful errors', () => {
  for (const input of ['', null, 'a,b\n1,2', sample.split('\n')[0], sample.replace('color', 'size'),
    sample.replace('custom_label_0', 'item group id'), sample.replace('Olive', 'Oli"ve'),
    sample.replace('Olive', '"Olive"oops'), sample + '"unclosed', sample + 'too,few', sample + ',,,,,,,,,,,']) {
    assert.throws(() => sizeCoverage(input, options), /feed|column|offer|quote/);
  }
  for (const coreSizes of [null, [], ['M','m'], ['M','M '], [''], [4], ['@BAD'], ['Q'.repeat(101)], Array(21).fill('S')]) {
    assert.throws(() => sizeCoverage(sample, { coreSizes }), /size/);
  }
});

test('bounds parser, records and catalog work before producing a report', () => {
  assert.throws(() => sizeCoverage('a'.repeat(8 * 1024 * 1024 + 1), options), /8 MiB/);
  assert.throws(() => sizeCoverage('€'.repeat(3 * 1024 * 1024), options), /8 MiB/);
  assert.throws(() => sizeCoverage(','.repeat(129), options), /128 columns/);
  assert.throws(() => sizeCoverage('a'.repeat(16_385), options), /16,384/);
  assert.throws(() => sizeCoverage('one\n'.repeat(20_002), options), /20,000/);
  assert.throws(() => single({}, { catalog: Array(10_001).fill(current[0]) }), /10,000/);
  assert.throws(() => single({}, { catalog: [{ ...current[0], variants: Array(100_001) }] }), /100,000/);
});

test('detects conflicting market currencies in price fields or catalog products', () => {
  const feed = table([offer(35, 'S', { price: '20 USD' }), offer(36, 'M', { price: '20 EUR' })]);
  assert.throws(() => sizeCoverage(feed, options), /currency/);
  assert.throws(() => single({ currency: 'GBP' }, { catalog: current }), /currency/);
  assert.throws(() => single({ price: '20 USD', sale_price: '18 CAD' }), /currency/);
  assert.equal(single({ price: '20 USD', currency: 'usd' }, { catalog: current }).counts.ready, 1);
});

test('completeness takes precedence over every binary availability combination', () => {
  for (let mask = 0; mask < 16; mask++) {
    const offers = [...sizes, 'XL'].map((size, i) => offer(i + 1, size,
      { availability: mask & (1 << i) ? 'in_stock' : 'out_of_stock' }));
    const expected = (mask & 7) === 7 ? 'ready' : mask ? 'thin' : 'unavailable';
    const result = sizeCoverage(table(offers), options);
    assert.equal(result.groups[0].status, expected);
    assert.equal(result.counts.proposed, expected === 'unavailable' ? 0 : 4);
    assert.deepEqual(sizeCoverage(table(offers.toReversed()), options).groups, result.groups);
    blocked(sizeCoverage(table(offers.slice(1)), options));
    blocked(sizeCoverage(table([...offers, offer(5, 'XS', { availability: 'backorder' })]), options));
  }
});
