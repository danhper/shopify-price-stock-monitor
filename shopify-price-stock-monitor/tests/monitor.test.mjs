import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMonitor, buildConfig } from '../src/monitor.mjs';
import { demo } from '../src/sample.mjs';

test('demo gives a real two-event diff without a token', () => {
  const diff = demo();
  assert.equal(diff.summary.priceDrops, 1);
  assert.equal(diff.summary.restocks, 1);
  assert.equal(diff.events[0].sku, 'LIN-OLV-M');
});

test('cost preview works offline and rejects ambiguous product caps', async () => {
  const config = buildConfig(['--stores','example.com,example.org','--max-products','20','--dry-run'], {});
  const result = await runMonitor(config);
  assert.equal(result.estimatedMaxCostUsd, 0.032);
  assert.throws(() => buildConfig(['--max-products','0'], {}));
  assert.throws(() => buildConfig(['--max-products','2.1'], {}));
});

for (const testCase of ['missing summary','failed page','notification failure','success']) {
  test(testCase, async (t) => {
    const snapshotDir = await mkdtemp(path.join(os.tmpdir(), 'monitor-test-'));
    t.after(() => rm(snapshotDir, { recursive: true, force: true }));
    const config = buildConfig(['--stores','example.org','--max-products','500'], { APIFY_TOKEN:'fixture', SNAPSHOT_DIR:snapshotDir });
    const product = (id, price=50) => ({storeDomain:'example.org',productId:id, title:'Shoe', variants:[{id,price,available:true}]});
    const old = { products:Array.from({length:400}, (_, i)=>product(i)) };
    const sample = old.products.slice(0, 250);
    if (testCase === 'notification failure') {
      sample[0] = product(0, 20);
      config.slackWebhookUrl = 'https://hooks.example.org/alert';
    }
    const file = path.join(snapshotDir, 'example.org.json');
    await writeFile(file,JSON.stringify(old));
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.includes('hooks.example.org')) return new Response('fixture', {status:503});
      if (url.includes('/runs?')) {
        assert.equal(new URL(url).searchParams.get('maxTotalChargeUsd'), '0.4');
        return Response.json({data:{id:'run',status:'SUCCEEDED',defaultDatasetId:'ds',defaultKeyValueStoreId:'kvs'}});
      }
      if (url.includes('/datasets/')) return Response.json(sample);
      if (url.includes('/records/')) {
        if (testCase === 'missing summary') return new Response('', {status:404});
        const failedStores = testCase === 'failed page' ? [{inputUrl:'https://example.org',reason:'catalog_page_2_http_503'}] : [];
        return Response.json({ failedStores });
      }
      throw new Error('Unexpected fixture URL');
    });
    if (testCase === 'notification failure') {
      await assert.rejects(runMonitor(config), /webhook failed/);
    } else {
      const report = await runMonitor(config);
      const { diff, incomplete } = report.stores[0];
      assert.equal(incomplete, testCase !== 'success');
      assert.equal(diff.summary.removedProducts,testCase === 'success' ? 150 : 0);
    }
    const after = JSON.parse(await readFile(file, 'utf8'));
    if (testCase !== 'success') assert.deepEqual(after,old);
    else assert.equal(after.products.length,250);
  });
}

test('changing the storefront currency cannot produce a false price drop or Slack mention', async () => {
  const { diffSnapshots, formatSlackBlocks } = await import('../src/diff.mjs');
  const one = (price, currency, available) => [{ productId: 2, storeDomain:'example.org', title:'<!channel>', currency,
    variants: [{id:9, price, sku:'<@U123>', available}] }];
  const result = diffSnapshots(one(110,'USD',false), one(100,'GBP',true));
  assert.equal(result.summary.priceDrops,0);
  assert.equal(result.summary.restocks,1);
  assert.doesNotMatch(JSON.stringify(formatSlackBlocks(result)), /<!channel>|<@U123>/);
});
