#!/usr/bin/env node
/**
 * Shopify Price & Stock Monitor CLI
 *
 * Calls `danhper/shopify-store-intelligence` in `catalog_only` mode ($0.80 / 1,000 products),
 * compares each store against `snapshots/<store>.json`, preserves baselines on partial/capped runs,
 * and posts Slack or Discord alerts when configured.
 *
 * Zero external dependencies — Node.js 22+ ESM.
 */

import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  diffSnapshots,
  formatDiscordPayload,
  formatSlackBlocks,
  shouldPreserveBaseline,
} from './diff.mjs';

const APIFY_API_BASE = 'https://api.apify.com/v2';
const ACTOR_ID = 'danhper~shopify-store-intelligence';
const TERMINAL_RUN_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = 'true';
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

export function normalizeStoreDomain(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    return new URL(withProto).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return trimmed.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0] || null;
  }
}

export function toSnapshotFilePath(snapshotDir, storeDomain) {
  const safeName = String(storeDomain)
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '_')
    .replace(/^\.+|\.+$/g, '');
  return path.join(snapshotDir, `${safeName || 'store'}.json`);
}

async function apifyFetchJson(url, token, options = {}) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(135_000),
    redirect: 'error',
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers ?? {}),
    },
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Apify API ${response.status} on ${url}: ${text.slice(0, 400)}`);
  }

  return text ? JSON.parse(text) : null;
}

async function startAndWaitForRun(token, actorInput, maxCharge, waitSeconds = 120) {
  const runResponse = await apifyFetchJson(
    `${APIFY_API_BASE}/acts/${ACTOR_ID}/runs?waitForFinish=${waitSeconds}&maxTotalChargeUsd=${maxCharge}`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(actorInput),
    },
  );

  let run = runResponse?.data;
  if (!run?.id) {
    throw new Error('Unexpected Apify API response: missing run ID.');
  }

  // Poll with bounded backoff if run takes longer than initial waitForFinish window
  const maxPollAttempts = 24; // up to ~4 extra minutes
  for (let attempt = 0; attempt < maxPollAttempts && !TERMINAL_RUN_STATUSES.has(run.status); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const pollResponse = await apifyFetchJson(`${APIFY_API_BASE}/actor-runs/${run.id}`, token, {
      method: 'GET',
    });
    run = pollResponse?.data ?? run;
  }

  return run;
}

async function fetchAllDatasetItems(token, datasetId) {
  const items = [];
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const url = `${APIFY_API_BASE}/datasets/${datasetId}/items?clean=true&format=json&limit=${pageSize}&offset=${offset}`;
    const page = await apifyFetchJson(url, token, { method: 'GET' });
    if (!Array.isArray(page) || page.length === 0) break;
    items.push(...page);
    if (page.length < pageSize) break;
    offset += page.length;
  }

  return items;
}

async function fetchRunOutputSummary(token, keyValueStoreId) {
  if (!keyValueStoreId) return null;
  for (const key of ['SUMMARY', 'OUTPUT']) {
    try {
      const data = await apifyFetchJson(
        `${APIFY_API_BASE}/key-value-stores/${keyValueStoreId}/records/${key}`,
        token,
        { method: 'GET' },
      );
      if (data) return data;
    } catch {
      // try fallback key
    }
  }
  return null;
}

async function loadSnapshot(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveSnapshot(filePath, snapshot) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = filePath + '.' + randomUUID() + '.tmp';
  await fs.writeFile(temp, JSON.stringify(snapshot) + '\n', { mode: 0o600, flag: 'wx' });
  await fs.rename(temp, filePath);
}

async function postWebhook(url, payload, label) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`${label} webhook failed (${response.status})`);
  }
}

export function buildConfig(argv, env) {
  const cli = parseArgs(argv);
  const rawStores = cli.stores ?? env.STORE_URLS ?? '';
  const storeUrls = rawStores
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const maxProductsPerStore = Number(cli['max-products'] ?? env.MAX_PRODUCTS_PER_STORE ?? '100');
  if (!Number.isInteger(maxProductsPerStore) || maxProductsPerStore < 1 || maxProductsPerStore > 10000) {
    throw new Error('Set --max-products to an integer from 1 to 10000.');
  }

  return {
    apifyToken: env.APIFY_TOKEN ?? '',
    storeUrls,
    maxProductsPerStore,
    collectionHandle: (cli.collection ?? env.COLLECTION_HANDLE ?? '').trim() || undefined,
    snapshotDir: path.resolve(cli['snapshot-dir'] ?? env.SNAPSHOT_DIR ?? 'snapshots'),
    slackWebhookUrl: (env.SLACK_WEBHOOK_URL ?? '').trim() || null,
    discordWebhookUrl: (env.DISCORD_WEBHOOK_URL ?? '').trim() || null,
    notifyOnNoChanges: String(cli['notify-on-no-changes'] ?? env.NOTIFY_ON_NO_CHANGES ?? 'false').toLowerCase() === 'true',
    dryRun: String(cli['dry-run'] ?? env.DRY_RUN ?? 'false').toLowerCase() === 'true',
  };
}

export async function runMonitor(config) {
  if (!config.storeUrls || config.storeUrls.length === 0) {
    throw new Error('No Shopify stores specified. Pass --stores https://www.allbirds.com or set STORE_URLS.');
  }

  const actorInput = {
    storeUrls: config.storeUrls,
    mode: 'catalog_only',
    maxProductsPerStore: config.maxProductsPerStore,
    inStockOnly: false,
    includeFullDescription: false,
    ...(config.collectionHandle ? { collectionHandle: config.collectionHandle } : {}),
  };

  const maxCharge = config.storeUrls.length * config.maxProductsPerStore * 8 / 10000;
  if (config.dryRun) {
    return {
      actorId: ACTOR_ID,
      dryRun: true,
      note: 'Dry run enabled — no Apify run was started and no credits were billed.',
      actorInput,
      estimatedMaxCostUsd: maxCharge,
    };
  }

  if (!config.apifyToken) {
    throw new Error('Missing APIFY_TOKEN. Use --dry-run for a free cost preview or get a token at https://console.apify.com/settings/integrations');
  }
  const run = await startAndWaitForRun(config.apifyToken, actorInput, maxCharge);
  const [items, runSummary] = await Promise.all([
    run.defaultDatasetId ? fetchAllDatasetItems(config.apifyToken, run.defaultDatasetId) : Promise.resolve([]),
    fetchRunOutputSummary(config.apifyToken, run.defaultKeyValueStoreId),
  ]);

  const capturedAt = new Date().toISOString();
  const productsByDomain = new Map();

  for (const rawUrl of config.storeUrls) {
    const domain = normalizeStoreDomain(rawUrl);
    if (domain && !productsByDomain.has(domain)) {
      productsByDomain.set(domain, []);
    }
  }

  for (const item of items) {
    if (!item || (item.recordType && item.recordType !== 'product')) continue;
    const domain = normalizeStoreDomain(item.storeDomain ?? item.url) ?? 'unknown-store';
    if (!productsByDomain.has(domain)) {
      productsByDomain.set(domain, []);
    }
    productsByDomain.get(domain).push(item);
  }

  const failedDomainReasons = new Map();
  if (Array.isArray(runSummary?.failedStores)) {
    for (const failure of runSummary.failedStores) {
      const domain = normalizeStoreDomain(failure?.inputUrl);
      if (domain) {
        failedDomainReasons.set(domain, failure.reason ?? 'store_failed');
      }
    }
  }

  const runIncompleteReasons = [];
  if (!runSummary || !Array.isArray(runSummary.failedStores) || !run.defaultDatasetId) {
    runIncompleteReasons.push('missing_run_summary_or_dataset');
  } else if (runSummary.storesNotShopify > 0) {
    runIncompleteReasons.push('unverified_store');
  }
  if (run.status !== 'SUCCEEDED') {
    runIncompleteReasons.push(`run_status_${String(run.status).toLowerCase()}`);
  }
  if (runSummary?.chargeLimitReached || runSummary?.productChargeLimitReached) {
    runIncompleteReasons.push('apify_charge_limit_reached');
  }

  const storeReports = [];

  for (const [storeDomain, products] of productsByDomain.entries()) {
    const incompleteReasons = [...runIncompleteReasons];
    if (failedDomainReasons.has(storeDomain)) {
      incompleteReasons.push(`store_failed:${failedDomainReasons.get(storeDomain)}`);
    }
    if (products.length >= config.maxProductsPerStore) {
      incompleteReasons.push(`hit_max_products_cap_${config.maxProductsPerStore}`);
    }

    const currentSnapshot = {
      schemaVersion: 1,
      actorId: ACTOR_ID,
      mode: 'catalog_only',
      storeDomain,
      capturedAt,
      runId: run.id,
      runStatus: run.status,
      maxProductsPerStore: config.maxProductsPerStore,
      incomplete: incompleteReasons.length > 0,
      incompleteReasons,
      productCount: products.length,
      products,
    };

    const scope = config.collectionHandle
      ? path.join(config.snapshotDir, 'collection-' + encodeURIComponent(config.collectionHandle))
      : config.snapshotDir;
    const snapshotPath = toSnapshotFilePath(scope, storeDomain);
    const previousSnapshot = await loadSnapshot(snapshotPath);
    const diff = diffSnapshots(previousSnapshot, currentSnapshot);

    // Advance only after delivery. A failed notification must remain retryable.
    const notifications = [];
    const unexpectedGap = incompleteReasons.some((reason) => !reason.startsWith('hit_max_products_cap_'));
    if (diff.summary.totalEvents > 0 || unexpectedGap || diff.summary.removedProductsSuppressed > 0 || config.notifyOnNoChanges) {
      if (config.slackWebhookUrl) {
        await postWebhook(config.slackWebhookUrl, formatSlackBlocks(diff), 'Slack');
        notifications.push('slack');
      }
      if (config.discordWebhookUrl) {
        await postWebhook(config.discordWebhookUrl, { ...formatDiscordPayload(diff), allowed_mentions: { parse: [] } }, 'Discord');
        notifications.push('discord');
      }
    }

    let snapshotAction = 'saved';
    if (!previousSnapshot) {
      if (currentSnapshot.incomplete && products.length === 0) {
        snapshotAction = 'skipped_empty_incomplete_initial_run';
      } else {
        await saveSnapshot(snapshotPath, currentSnapshot);
        snapshotAction = currentSnapshot.incomplete ? 'saved_incomplete_baseline' : 'saved_initial_baseline';
      }
    } else if (shouldPreserveBaseline(diff)) {
      if (products.length > 0 && diff.summary.totalEvents > 0) {
        // Merge freshly observed products into the existing baseline so already-reported
        // price/stock changes don't re-alert on subsequent capped/partial runs, while
        // preserving un-fetched products so no false removals occur.
        const mergedByKey = new Map(
          (previousSnapshot.products ?? []).map((p) => [String(p.productId ?? p.handle), p]),
        );
        for (const p of products) {
          mergedByKey.set(String(p.productId ?? p.handle), p);
        }
        const mergedProducts = [...mergedByKey.values()];
        await saveSnapshot(snapshotPath, {
          ...previousSnapshot,
          capturedAt,
          runId: run.id,
          incomplete: true,
          incompleteReasons,
          productCount: mergedProducts.length,
          products: mergedProducts,
        });
        snapshotAction = 'merged_partial_into_baseline';
      } else {
        snapshotAction = 'preserved_previous_baseline';
      }
    } else {
      await saveSnapshot(snapshotPath, currentSnapshot);
      snapshotAction = 'updated_baseline';
    }

    storeReports.push({
      storeDomain,
      snapshotPath,
      snapshotAction,
      incomplete: currentSnapshot.incomplete,
      incompleteReasons,
      notificationsSent: notifications,
      diff,
    });
  }

  const totalProductsFetched = items.filter((item) => !item?.recordType || item.recordType === 'product').length;
  return {
    actorId: ACTOR_ID,
    runId: run.id,
    runStatus: run.status,
    capturedAt,
    estimatedProductEventCostUsd: Math.round(totalProductsFetched * 0.0008 * 10_000) / 10_000,
    totalProductsFetched,
    stores: storeReports,
  };
}

async function main() {
  try {
    if (process.argv.includes('--demo')) {
      const { demo } = await import('./sample.mjs');
      console.log(JSON.stringify(demo(), null, 2));
      return;
    }
    const config = buildConfig(process.argv.slice(2), process.env);
    const report = await runMonitor(config);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (report.stores?.some((store) => store.incompleteReasons.some((r) => !r.startsWith('hit_max_products_cap_')))) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
