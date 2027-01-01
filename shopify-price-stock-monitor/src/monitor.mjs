#!/usr/bin/env node
/**
 * Shopify Price & Stock Monitor CLI
 *
 * Calls danhper/shopify-store-intelligence in catalog_only mode and keeps
 * a verified baseline for each storefront and collection scope.
 */

import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkedHost,
  diffSnapshots,
  formatDiscordPayload,
  formatSlackBlocks,
  getCompleteSnapshot,
  shouldPreserveBaseline,
  snapshotStoreHost,
} from './diff.mjs';

const APIFY_API_BASE = 'https://api.apify.com/v2';
const ACTOR_ID = 'danhper~shopify-store-intelligence';
const SAMPLE_STORE = 'demo.signalbeam.example';
const SAMPLE_ALIAS = 'demo.signalbeam.dev';
const MINIMUM_RUN_CHARGE_USD = 0.01;
const TERMINAL_RUN_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);
const WAIT_SECONDS = 60;
const MAX_STATUS_READS = 5;

function parseArgs(argv) {
  const args = Object.create(null);
  const booleans = new Set(['dry-run', 'notify-on-no-changes', 'authorized-sources']);
  const values = new Set(['stores', 'collection', 'max-products', 'snapshot-dir']);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(token);
    if (!match || (!booleans.has(match[1]) && !values.has(match[1]))) {
      throw new Error('Unknown command option. Check the README or use --demo for an offline sample.');
    }
    const [, key, inline] = match;
    if (key in args) throw new Error('Duplicate --' + key + ' option.');
    const next = argv[i + 1];
    if (inline !== undefined) args[key] = inline;
    else if (next && !next.startsWith('--')) args[key] = argv[++i];
    else if (booleans.has(key)) args[key] = 'true';
    if (!args[key]?.trim()) throw new Error('Missing value for --' + key + '.');
  }
  return args;
}

function booleanSetting(value, name) {
  if (value === undefined || value === '') return false;
  const setting = String(value).trim().toLowerCase();
  if (setting === 'true') return true;
  if (setting === 'false') return false;
  throw new Error('Set ' + name + ' to true or false.');
}

export function normalizeStoreDomain(raw) {
  return normalizeStoreHost(raw)?.replace(/^www\./, '') || null;
}

function normalizeStoreHost(raw) {
  // Reject paths and credentials before URL parsing can erase evidence of them.
  if (typeof raw !== 'string' || /[\p{Cc}\p{Cf}]/u.test(raw) ||
      !/^(?:https:\/\/)?[^\s\\/:?#@%]+\/?$/i.test(raw.trim())) return null;
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed))) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProto);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    return checkedHost(url.hostname);
  } catch {
    return null;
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
    signal: AbortSignal.timeout(75_000),
    redirect: 'error',
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Apify API ${response.status}`);
  }
  return response.json();
}

async function startRun(token, actorInput, maxCharge) {
  const params = new URLSearchParams({
    waitForFinish: String(WAIT_SECONDS),
    maxTotalChargeUsd: String(maxCharge),
    restartOnError: 'false',
  });
  try {
    const response = await apifyFetchJson(`${APIFY_API_BASE}/acts/${ACTOR_ID}/runs?${params}`, token, {
      method: 'POST',
      body: JSON.stringify(actorInput),
    });
    if (typeof response?.data?.id !== 'string' || !response.data.id) {
      throw new Error('Apify response did not include a run ID.');
    }
    return response.data;
  } catch (error) {
    throw new Error('Could not confirm the Actor start. Check Apify Runs before starting another paid check. ' + error.message);
  }
}

async function waitForRun(token, run) {
  const url = `${APIFY_API_BASE}/actor-runs/${encodeURIComponent(run.id)}?waitForFinish=${WAIT_SECONDS}`;
  for (let attempt = 0; attempt < MAX_STATUS_READS && !TERMINAL_RUN_STATUSES.has(run.status); attempt += 1) {
    const response = await apifyFetchJson(url, token);
    if (response?.data?.id !== run.id || typeof response.data.status !== 'string') {
      throw new Error('Apify returned an invalid run status.');
    }
    run = response.data;
  }
  if (run.status !== 'SUCCEEDED') {
    throw new Error(`Actor status is ${run.status}. Check its status in Apify before starting another paid check.`);
  }
  return run;
}

function validateSummary(summary, storeCount, maxProducts) {
  if (summary?.sample || summary?.synthetic) throw new Error('Synthetic runs cannot supply a live baseline.');
  if (
    summary?.mode !== 'catalog_only' ||
    summary.storesRequested !== storeCount ||
    summary.profilesPushed !== 0 ||
    !Array.isArray(summary.failedStores) ||
    !Number.isInteger(summary.productsPushed) ||
    summary.productsPushed < 0 ||
    summary.productsPushed > storeCount * maxProducts ||
    typeof summary.productChargeLimitReached !== 'boolean' ||
    summary.chargeLimitReached !== summary.productChargeLimitReached ||
    summary.profileChargeLimitReached !== false
  ) {
    throw new Error('Missing or inconsistent Actor SUMMARY for catalog_only.');
  }
  if (summary.failedStores.length > 0) {
    const failures = summary.failedStores.map((store) =>
      typeof store?.reason === 'string' && /^[a-z0-9_]{1,80}$/.test(store.reason) ? store.reason : 'check_failed');
    throw new Error(`Store checks failed: ${failures.join(', ')}`);
  }
  if (summary.storesFailed !== 0 || summary.storesNotShopify !== 0 || summary.storesVerifiedShopify !== storeCount) {
    throw new Error('Apify did not verify every requested Shopify store.');
  }
}

async function fetchCatalog(token, datasetId, expectedCount, storeDomains, maxProducts) {
  const catalogs = new Map(storeDomains.map((domain) => [domain, new Map()]));
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const url = `${APIFY_API_BASE}/datasets/${encodeURIComponent(datasetId)}/items` +
      `?clean=true&format=json&limit=${pageSize}&offset=${offset}`;
    const page = await apifyFetchJson(url, token);
    if (!Array.isArray(page) || page.length > pageSize || offset + page.length > expectedCount) {
      throw new Error('Apify dataset does not match the product count in SUMMARY.');
    }
    for (const item of page) {
      if (item?.synthetic) throw new Error('Synthetic products cannot supply a live baseline.');
      const domain = normalizeStoreDomain(item?.storeDomain);
      const catalog = catalogs.get(domain);
      if (!catalog) {
        throw new Error('Apify returned a product for an unexpected storefront. Use the final storefront URL after redirects.');
      }
      if (
        (item.recordType && item.recordType !== 'product') ||
        !Number.isSafeInteger(item.productId) ||
        !Array.isArray(item.variants) ||
        item.variants.some((variant) => !variant || typeof variant !== 'object') ||
        catalog.has(item.productId) ||
        catalog.size >= maxProducts
      ) {
        throw new Error(`Unexpected product records for ${domain}.`);
      }
      catalog.set(item.productId, item);
    }
    offset += page.length;
    if (page.length < pageSize) break;
  }

  if (offset !== expectedCount) {
    throw new Error('Apify dataset does not match the product count in SUMMARY.');
  }
  return catalogs;
}

function hasProducts(snapshot) {
  return Array.isArray(snapshot) || Array.isArray(snapshot?.products);
}

async function loadSnapshot(filePath, storeDomain, storeHost) {
  try {
    const snapshot = JSON.parse(await fs.readFile(filePath, 'utf-8'));
    if (!hasProducts(snapshot) ||
        (snapshot.lastCompleteSnapshot && (!hasProducts(snapshot.lastCompleteSnapshot) || snapshot.lastCompleteSnapshot.incomplete))) {
      throw new Error(`Invalid snapshot at ${filePath}`);
    }
    for (const saved of [snapshot, snapshot.lastCompleteSnapshot].filter(Boolean)) {
      const conflicts = row => row?.synthetic ||
        (row?.storeDomain !== undefined && normalizeStoreDomain(row.storeDomain) !== storeDomain);
      if (conflicts(saved) || (saved.products ?? saved).some(conflicts)) {
        throw new Error('Cannot compare a synthetic or different storefront baseline. Use a separate snapshot directory.');
      }
      snapshotStoreHost(saved, storeHost);
    }
    if (!snapshot.incomplete || snapshot.schemaVersion === 2) return snapshot;

    // Older monitors could record partial fetch errors as if the products were a baseline.
    const capReason = `hit_max_products_cap_${snapshot.maxProductsPerStore}`;
    const reasons = snapshot.incompleteReasons;
    if (snapshot.runStatus === 'SUCCEEDED' &&
        snapshot.products.length === snapshot.maxProductsPerStore &&
        Array.isArray(reasons) && reasons.includes(capReason) &&
        reasons.every((reason) => reason === capReason || reason === 'apify_charge_limit_reached')) {
      return snapshot;
    }
    return null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveSnapshot(filePath, snapshot) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(snapshot) + '\n', { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, filePath);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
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
  const storeUrls = rawStores === '' ? [] : rawStores.split(',');
  const maxProductsPerStore = Number(cli['max-products'] ?? env.MAX_PRODUCTS_PER_STORE ?? '100');
  if (!Number.isInteger(maxProductsPerStore) || maxProductsPerStore < 1 || maxProductsPerStore > 10000) {
    throw new Error('Set --max-products to an integer from 1 to 10000.');
  }
  const rawCollection = cli.collection ?? env.COLLECTION_HANDLE ?? '';
  const collectionHandle = rawCollection.trim() || undefined;
  if (rawCollection && (/[\p{Cc}\p{Cf}]/u.test(rawCollection) || !collectionHandle ||
      !/^[\p{L}\p{M}\p{N}_-]+$/u.test(collectionHandle))) {
    throw new Error('Set --collection to a Shopify collection handle.');
  }

  return {
    apifyToken: env.APIFY_TOKEN ?? '',
    storeUrls,
    maxProductsPerStore,
    collectionHandle,
    snapshotDir: path.resolve(cli['snapshot-dir'] ?? env.SNAPSHOT_DIR ?? 'snapshots'),
    slackWebhookUrl: (env.SLACK_WEBHOOK_URL ?? '').trim() || null,
    discordWebhookUrl: (env.DISCORD_WEBHOOK_URL ?? '').trim() || null,
    notifyOnNoChanges: booleanSetting(cli['notify-on-no-changes'] ?? env.NOTIFY_ON_NO_CHANGES, 'notify-on-no-changes'),
    dryRun: booleanSetting(cli['dry-run'] ?? env.DRY_RUN, 'dry-run'),
    authorizedSources: booleanSetting(cli['authorized-sources'] ?? env.SHOPIFY_AUTHORIZED_SOURCES, 'authorized-sources'),
  };
}

export async function runMonitor(config) {
  if (!config.storeUrls?.length) {
    throw new Error('Use --demo for a fictional offline example or supply authorized stores via --stores or STORE_URLS.');
  }

  const storeByDomain = new Map();
  for (const raw of config.storeUrls) {
    const host = normalizeStoreHost(raw);
    const domain = host?.replace(/^www\./, '');
    if (!domain) throw new Error('Use only domains or HTTPS roots in --stores. For a collection, supply its handle via --collection.');
    const url = raw.trim();
    if (domain === SAMPLE_STORE || domain === SAMPLE_ALIAS) {
      storeByDomain.set(SAMPLE_STORE, `https://${SAMPLE_STORE}`);
      continue;
    }
    if (/(^|\.)(allbirds\.com|signalbeam\.dev|example)$/.test(domain)) {
      throw new Error('This domain is unavailable for monitoring. Use --demo or choose a permitted storefront.');
    }
    const scheme = /^https?:\/\//i.test(url);
    if (!storeByDomain.has(domain)) {
      storeByDomain.set(domain, scheme ? 'https://' + host : host);
    } else if (normalizeStoreHost(storeByDomain.get(domain)) !== host) {
      throw new Error('Monitor different storefront hosts in separate runs with separate snapshot directories.');
    }
  }
  const storeDomains = [...storeByDomain.keys()];
  const sample = storeByDomain.has(SAMPLE_STORE);
  if (sample && storeDomains.length > 1) throw new Error('Keep the synthetic example separate from live stores.');
  if (sample && !config.dryRun) {
    throw new Error('Use --dry-run to preview the synthetic Actor input or --demo to compare fictional snapshots offline.');
  }
  const { maxProductsPerStore } = config;
  const totalProductLimit = storeDomains.length * maxProductsPerStore;
  const actorInput = {
    storeUrls: [...storeByDomain.values()],
    ...(config.authorizedSources === true && !sample ? { authorizedSources: true } : {}),
    mode: 'catalog_only',
    maxProductsPerStore,
    inStockOnly: false,
    includeFullDescription: false,
    ...(config.collectionHandle ? { collectionHandle: config.collectionHandle } : {}),
  };
  const maxCharge = sample ? 0 : totalProductLimit * 8 / 10_000;
  if (!sample && maxCharge < MINIMUM_RUN_CHARGE_USD) {
    throw new Error(`The product limits give a $${maxCharge} ceiling, below Apify’s $${MINIMUM_RUN_CHARGE_USD} minimum for this Actor.`);
  }
  if (config.dryRun) {
    return {
      actorId: ACTOR_ID,
      dryRun: true,
      ...(sample ? { synthetic: true } : {}),
      note: sample
        ? 'Fictional catalog with no paid Actor events. No Apify run was started.'
        : 'No Apify run was started. Live checks require written permission from Shopify and each store and the --authorized-sources confirmation.',
      actorInput,
      estimatedMaxCostUsd: maxCharge,
    };
  }
  if (config.authorizedSources !== true) {
    throw new Error('Use --authorized-sources only with written permission from Shopify and each store for automated access and your data use. Preview for free with --dry-run.');
  }
  if (!config.apifyToken) {
    throw new Error('Missing APIFY_TOKEN. Use --dry-run for a free cost preview or get a token at https://console.apify.com/settings/integrations');
  }

  const scope = config.collectionHandle
    ? path.join(config.snapshotDir, `collection-${encodeURIComponent(config.collectionHandle)}`)
    : config.snapshotDir;
  const stores = await Promise.all(storeDomains.map(async (storeDomain) => {
    const snapshotPath = toSnapshotFilePath(scope, storeDomain);
    const storeHost = normalizeStoreHost(storeByDomain.get(storeDomain));
    return { storeDomain, storeHost, snapshotPath, previous: await loadSnapshot(snapshotPath, storeDomain, storeHost) };
  }));

  const token = config.apifyToken;
  const startedRun = await startRun(token, actorInput, maxCharge);
  try {
    const run = await waitForRun(token, startedRun);
    if (!run.defaultKeyValueStoreId || !run.defaultDatasetId) {
      throw new Error('Successful Actor run is missing its summary or dataset storage.');
    }
    const summaryUrl = `${APIFY_API_BASE}/key-value-stores/${encodeURIComponent(run.defaultKeyValueStoreId)}/records/SUMMARY`;
    const summary = await apifyFetchJson(summaryUrl, token);
    validateSummary(summary, stores.length, maxProductsPerStore);
    if (summary.productChargeLimitReached && summary.productsPushed !== totalProductLimit) {
      throw new Error('Apify exhausted the spending limit before every store reached its product limit.');
    }
    const catalogs = await fetchCatalog(token, run.defaultDatasetId, summary.productsPushed, storeDomains, maxProductsPerStore);
    const emptyStore = stores.find(({ storeDomain }) => catalogs.get(storeDomain).size === 0);
    if (emptyStore) {
      throw new Error(`No products were returned for ${emptyStore.storeDomain}. Check the storefront URL and collection.`);
    }

    const capturedAt = new Date().toISOString();
    const results = stores.map(({ storeDomain, storeHost, snapshotPath, previous }) => {
      const products = [...catalogs.get(storeDomain).values()];
      const capped = products.length === maxProductsPerStore;
      const snapshot = {
        schemaVersion: 2,
        actorId: ACTOR_ID,
        mode: 'catalog_only',
        storeDomain,
        storeHost,
        capturedAt,
        ...(config.collectionHandle ? { collectionHandle: config.collectionHandle } : {}),
        runId: run.id,
        runStatus: run.status,
        maxProductsPerStore,
        incomplete: capped,
        incompleteReasons: capped ? [`hit_max_products_cap_${maxProductsPerStore}`] : [],
        productCount: products.length,
        products,
      };
      const diff = diffSnapshots(previous, snapshot);
      const preserveComplete = shouldPreserveBaseline(diff);
      let coverage = 'complete';
      let snapshotAction = previous ? 'updated_baseline' : 'saved_initial_baseline';
      if (preserveComplete) {
        coverage = capped ? 'sampled' : 'guarded';
        snapshotAction = capped ? 'saved_sample_baseline' : 'saved_guarded_observations';
        snapshot.incomplete = true;
        if (!capped) snapshot.incompleteReasons = diff.summary.suppressionReasons;
        const lastCompleteSnapshot = getCompleteSnapshot(previous);
        if (lastCompleteSnapshot) snapshot.lastCompleteSnapshot = lastCompleteSnapshot;
      }

      return {
        snapshot,
        report: {
          storeDomain,
          storeHost,
          snapshotPath,
          coverage,
          snapshotAction,
          incomplete: snapshot.incomplete,
          incompleteReasons: snapshot.incompleteReasons,
          notificationsSent: [],
          diff,
        },
      };
    });

    // Finish delivery before advancing any local state.
    for (const { report } of results) {
      if (report.diff.summary.totalEvents === 0 && report.coverage !== 'guarded' && !config.notifyOnNoChanges) continue;
      if (config.slackWebhookUrl) {
        await postWebhook(config.slackWebhookUrl, formatSlackBlocks(report.diff), 'Slack');
        report.notificationsSent.push('slack');
      }
      if (config.discordWebhookUrl) {
        await postWebhook(config.discordWebhookUrl, { ...formatDiscordPayload(report.diff), allowed_mentions: { parse: [] } }, 'Discord');
        report.notificationsSent.push('discord');
      }
    }
    for (const { snapshot, report } of results) {
      await saveSnapshot(report.snapshotPath, snapshot);
    }

    return {
      actorId: ACTOR_ID,
      runId: run.id,
      runStatus: run.status,
      capturedAt,
      maxTotalChargeUsd: maxCharge,
      productChargeLimitReached: summary.productChargeLimitReached,
      estimatedProductEventCostUsd: summary.productsPushed * 8 / 10_000,
      totalProductsFetched: summary.productsPushed,
      stores: results.map(({ report }) => report),
    };
  } catch (error) {
    throw new Error(`Apify run ${startedRun.id}: ${error.message}`);
  }
}

async function main() {
  try {
    if (process.argv.includes('--demo')) {
      if (process.argv.length !== 3) throw new Error('Use --demo by itself to compare fictional snapshots offline.');
      const { demo } = await import('./sample.mjs');
      console.log(JSON.stringify(demo(), null, 2));
      return;
    }
    const config = buildConfig(process.argv.slice(2), process.env);
    const report = await runMonitor(config);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
