/**
 * Deterministic snapshot diff engine for Shopify product catalogs exported by
 * `danhper/shopify-store-intelligence` (`catalog_only` mode).
 *
 * Zero external dependencies — Node.js 22+ ESM.
 */

export const DEFAULT_MAX_REMOVAL_DROP_RATIO = 0.4;

const EVENT_PRIORITY = {
  price_drop: 1,
  restock: 2,
  out_of_stock: 3,
  price_increase: 4,
  new_product: 5,
  removed_product: 6,
};

/**
 * Normalize a raw snapshot object or array of ProductRecords into a canonical shape.
 *
 * @param {object | Array | null | undefined} input
 * @returns {{
 *   storeDomain: string | null,
 *   capturedAt: string | null,
 *   incomplete: boolean,
 *   incompleteReasons: string[],
 *   maxProductsPerStore: number | null,
 *   products: Array<object>
 * }}
 */
export function normalizeSnapshot(input) {
  if (!input) {
    return {
      storeDomain: null,
      capturedAt: null,
      incomplete: false,
      incompleteReasons: [],
      maxProductsPerStore: null,
      products: [],
    };
  }

  if (Array.isArray(input)) {
    const products = input.filter((item) => item && (!item.recordType || item.recordType === 'product'));
    return {
      storeDomain: products[0]?.storeDomain ?? null,
      capturedAt: null,
      incomplete: false,
      incompleteReasons: [],
      maxProductsPerStore: null,
      products,
    };
  }

  const rawProducts = Array.isArray(input.products) ? input.products : [];
  const products = rawProducts.filter((item) => item && (!item.recordType || item.recordType === 'product'));

  return {
    storeDomain: input.storeDomain ?? products[0]?.storeDomain ?? null,
    capturedAt: input.capturedAt ?? null,
    incomplete: Boolean(input.incomplete),
    incompleteReasons: Array.isArray(input.incompleteReasons) ? [...input.incompleteReasons] : [],
    maxProductsPerStore:
      typeof input.maxProductsPerStore === 'number' && Number.isFinite(input.maxProductsPerStore)
        ? input.maxProductsPerStore
        : null,
    products,
  };
}

const HOST_ERROR = 'Unknown or conflicting storefront host. Use a separate snapshot directory for each exact host.';
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function checkedHost(value) {
  const host = typeof value === 'string' && value.toLowerCase().replace(/\.+$/, '');
  if (!host || host.length > 253 || !host.replace(/^www\./, '').includes('.') || !host.split('.').every(part => hostLabel.test(part))) {
    throw new Error(HOST_ERROR);
  }
  return host;
}

// The Actor removes www from storeDomain, but product URLs retain the actual source.
// The CLI requires that evidence even for legacy snapshots. Standalone, URL-free
// examples can still compare by domain alone.
export function snapshotStoreHost(input, expectedHost) {
  if (!input) return null;
  const { storeDomain, products } = normalizeSnapshot(input);
  if (expectedHost && !products.length) throw new Error(HOST_ERROR);
  const domain = storeDomain == null ? null : checkedHost(storeDomain);
  let host = expectedHost ?? null;
  if (input.storeHost !== undefined) {
    const declared = checkedHost(input.storeHost);
    if (host && host !== declared) throw new Error(HOST_ERROR);
    host = declared;
  }
  const requireUrls = Boolean(host) || products.some(product => product.url !== undefined);
  for (const product of products) {
    if (product.storeDomain !== undefined && checkedHost(product.storeDomain) !== domain) throw new Error(HOST_ERROR);
    if (!requireUrls) continue;
    const url = product.url;
    const match = typeof url === 'string' && !/[\\\s\p{Cc}\p{Cf}]/u.test(url) &&
      /^https:\/\/([a-z0-9.-]{1,253})(?:\/|$)/i.exec(url);
    if (!match) throw new Error(HOST_ERROR);
    const observed = checkedHost(match[1]);
    if (host && host !== observed) throw new Error(HOST_ERROR);
    host = observed;
  }
  if (domain && host && host !== domain && host !== 'www.' + domain) throw new Error(HOST_ERROR);
  return host ?? (products.length ? domain : null);
}

export function getCompleteSnapshot(snapshot) {
  return snapshot?.incomplete ? snapshot.lastCompleteSnapshot ?? null : snapshot ?? null;
}

function isSyntheticSnapshot(snapshot) {
  const fictional = row => row?.synthetic === true || /(^|\.)(example|demo\.signalbeam\.dev)\.*$/i.test(row?.storeDomain);
  const rows = Array.isArray(snapshot) ? snapshot : snapshot?.products;
  return fictional(snapshot) || (Array.isArray(rows) && rows.some(fictional));
}

function getProductKey(product) {
  if (product.productId !== undefined && product.productId !== null) {
    return `id:${product.productId}`;
  }
  if (product.handle) {
    return `handle:${String(product.handle).toLowerCase()}`;
  }
  return `title:${String(product.title ?? '').toLowerCase()}`;
}

function getVariantKey(variant, index) {
  if (variant.id !== undefined && variant.id !== null) {
    return `id:${variant.id}`;
  }
  if (variant.sku) {
    return `sku:${String(variant.sku).trim()}`;
  }
  if (variant.title) {
    return `title:${String(variant.title).trim().toLowerCase()}`;
  }
  return `idx:${index}`;
}

function normalizeCurrency(value) {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  return /^[a-zA-Z]{3}$/.test(code) ? code.toUpperCase() : null;
}

function toFinitePrice(value) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    value = Number(value);
  }
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER / 100) return null;
  return value || 0;
}

// Align the decimal values as printed in JSON. Binary subtraction alone can
// miss a change of exactly 0.01, and rounding each price can create one.
function decimalParts(price) {
  const [mantissa, exponent = '0'] = String(price).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { units: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

function priceDelta(before, after) {
  if (before === after) return 0;
  const a = decimalParts(before);
  const b = decimalParts(after);
  const scale = Math.max(a.scale, b.scale);
  const rescale = part => part.units * 10n ** BigInt(scale - part.scale);
  return Number(`${rescale(b) - rescale(a)}e${-scale}`);
}

function percentChange(delta, oldPrice) {
  if (oldPrice === 0) return null;
  const percent = Math.round((delta / oldPrice) * 10000) / 100;
  return Number.isFinite(percent) ? percent : null;
}

function formatMoney(amount, currency) {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return 'N/A';
  const code = normalizeCurrency(currency) ?? '';
  const twoPlaces = amount.toFixed(2);
  const fixed = Number(twoPlaces) === amount ? twoPlaces : String(amount);
  if (code === 'USD') return `$${fixed}`;
  if (code === 'EUR') return `€${fixed}`;
  if (code === 'GBP') return `£${fixed}`;
  return code ? `${code} ${fixed}` : fixed;
}

function compareEvents(a, b) {
  const prioDiff = (EVENT_PRIORITY[a.type] ?? 99) - (EVENT_PRIORITY[b.type] ?? 99);
  if (prioDiff !== 0) return prioDiff;

  // Largest price drops / increases first for readability
  if ((a.type === 'price_drop' || a.type === 'price_increase') && a.pctChange !== b.pctChange) {
    return Math.abs(b.pctChange ?? 0) - Math.abs(a.pctChange ?? 0);
  }

  const titleCmp = String(a.productTitle ?? '').localeCompare(String(b.productTitle ?? ''));
  if (titleCmp !== 0) return titleCmp;

  const variantCmp = String(a.variantTitle ?? '').localeCompare(String(b.variantTitle ?? ''));
  if (variantCmp !== 0) return variantCmp;

  return String(a.variantId ?? a.productId ?? '').localeCompare(String(b.variantId ?? b.productId ?? ''));
}

/**
 * Compare a previous Shopify catalog snapshot against a current snapshot.
 *
 * Compare price and stock on products present in both observations.
 * Compare catalog membership only with a complete current snapshot and a
 * complete prior snapshot. A drop over the configured threshold also
 * suppresses catalog changes.
 *
 * @param {object | Array | null | undefined} previousInput
 * @param {object | Array} currentInput
 * @param {{ maxRemovalDropRatio?: number, minPriceDelta?: number }} [options]
 */
export function diffSnapshots(previousInput, currentInput, options = {}) {
  const maxRemovalDropRatio =
    typeof options.maxRemovalDropRatio === 'number' && Number.isFinite(options.maxRemovalDropRatio)
      ? options.maxRemovalDropRatio
      : DEFAULT_MAX_REMOVAL_DROP_RATIO;
  const minPriceDelta =
    Number.isFinite(options.minPriceDelta) && options.minPriceDelta >= 0
      ? options.minPriceDelta
      : 0.01;

  const sources = [currentInput, previousInput, previousInput?.lastCompleteSnapshot];
  const hosts = new Set(sources.map(source => snapshotStoreHost(source)).filter(Boolean));
  if (hosts.size > 1) throw new Error(HOST_ERROR);
  const [storeHost] = hosts;
  const current = normalizeSnapshot(currentInput);
  const synthetic = sources.some(isSyntheticSnapshot);
  const storeDomain = current.storeDomain ?? normalizeSnapshot(previousInput).storeDomain ?? 'unknown-store';

  // First run: establish baseline without emitting false alerts
  if (!previousInput) {
    return {
      ...(synthetic ? { synthetic: true } : {}),
      storeDomain,
      isBaseline: true,
      storeHost,
      previousCapturedAt: null,
      currentCapturedAt: current.capturedAt,
      previousProductCount: 0,
      currentProductCount: current.products.length,
      currentIncomplete: current.incomplete,
      events: [],
      warnings: [],
      summary: {
        totalEvents: 0,
        priceDrops: 0,
        priceIncreases: 0,
        restocks: 0,
        outOfStock: 0,
        newProducts: 0,
        removedProducts: 0,
        removedProductsSuppressed: 0,
        removalsSuppressed: current.incomplete,
        suppressionReasons: current.incomplete ? ['current_snapshot_incomplete'] : [],
        unexpectedCountDrop: false,
        priceComparisonsSkippedCurrency: 0,
      },
    };
  }

  const previous = normalizeSnapshot(previousInput);
  const completeBaseline = getCompleteSnapshot(previousInput);
  const previousCatalog = normalizeSnapshot(completeBaseline);
  const previousCount = previous.products.length;
  const currentCount = current.products.length;

  const prevProductMap = new Map();
  for (const product of previous.products) {
    prevProductMap.set(getProductKey(product), product);
  }

  const currProductMap = new Map();
  for (const product of current.products) {
    currProductMap.set(getProductKey(product), product);
  }

  const previousCatalogMap = completeBaseline
    ? new Map(previousCatalog.products.map((product) => [getProductKey(product), product]))
    : prevProductMap;
  const suppressionReasons = [];
  if (!completeBaseline) suppressionReasons.push('previous_catalog_unverified');
  if (current.incomplete) suppressionReasons.push('current_snapshot_incomplete');

  let unexpectedCountDrop = false;
  const previousCatalogCount = previousCatalogMap.size;
  if (!current.incomplete && completeBaseline && previousCatalogCount > 0) {
    const dropRatio = (previousCatalogCount - currProductMap.size) / previousCatalogCount;
    if (dropRatio > maxRemovalDropRatio) {
      unexpectedCountDrop = true;
      suppressionReasons.push(
        `unexpected_count_drop_${Math.round(dropRatio * 100)}pct_exceeds_${Math.round(maxRemovalDropRatio * 100)}pct`,
      );
    }
  }
  const removalsSuppressed = suppressionReasons.length > 0;

  const events = [];
  let removedProductsSuppressed = 0;
  let priceComparisonsSkippedCurrency = 0;
  let skippedDueToMissingCurrency = false;
  let skippedDueToChangedCurrency = false;

  // 1. Detect new products and variant-level price / stock transitions
  for (const [productKey, currProduct] of currProductMap.entries()) {
    const prevProduct = prevProductMap.get(productKey);

    if (!removalsSuppressed && !previousCatalogMap.has(productKey)) {
      events.push({
        type: 'new_product',
        storeDomain: currProduct.storeDomain ?? storeDomain,
        productId: currProduct.productId ?? null,
        handle: currProduct.handle ?? null,
        productTitle: currProduct.title ?? currProduct.handle ?? 'Untitled Product',
        url: currProduct.url ?? null,
        vendor: currProduct.vendor ?? null,
        productType: currProduct.productType ?? null,
        currency: normalizeCurrency(currProduct.currency),
        priceMin: toFinitePrice(currProduct.priceMin),
        priceMax: toFinitePrice(currProduct.priceMax),
        inStock: typeof currProduct.inStock === 'boolean' ? currProduct.inStock : null,
        variantCount: Array.isArray(currProduct.variants) ? currProduct.variants.length : 0,
      });
    }
    if (!prevProduct) continue;

    const prevVariants = Array.isArray(prevProduct.variants) ? prevProduct.variants : [];
    const currVariants = Array.isArray(currProduct.variants) ? currProduct.variants : [];

    const prevVariantMap = new Map();
    prevVariants.forEach((v, idx) => {
      prevVariantMap.set(getVariantKey(v, idx), v);
    });

    const prevCurrency = normalizeCurrency(prevProduct.currency);
    const currCurrency = normalizeCurrency(currProduct.currency);
    const currencyMissing = prevCurrency === null || currCurrency === null;
    const currencyChanged = !currencyMissing && prevCurrency !== currCurrency;
    const currenciesComparable = !currencyMissing && !currencyChanged;
    const currency = currCurrency;

    currVariants.forEach((currVariant, idx) => {
      const variantKey = getVariantKey(currVariant, idx);
      const prevVariant = prevVariantMap.get(variantKey);
      if (!prevVariant) return;

      const base = {
        storeDomain: currProduct.storeDomain ?? storeDomain,
        productId: currProduct.productId ?? null,
        handle: currProduct.handle ?? null,
        productTitle: currProduct.title ?? currProduct.handle ?? 'Untitled Product',
        url: currProduct.url ?? null,
        variantId: currVariant.id ?? null,
        variantTitle: currVariant.title ?? 'Default Title',
        sku: currVariant.sku ?? null,
        currency,
      };

      // Price comparison (only when both prices are valid numbers and currencies are comparable)
      const oldPrice = toFinitePrice(prevVariant.price);
      const newPrice = toFinitePrice(currVariant.price);
      if (oldPrice !== null && newPrice !== null) {
        if (currenciesComparable) {
          const delta = priceDelta(oldPrice, newPrice);
          if (delta !== 0 && Math.abs(delta) >= minPriceDelta) {
            const pctChange = percentChange(delta, oldPrice);
            events.push({
              ...base,
              type: delta < 0 ? 'price_drop' : 'price_increase',
              oldPrice,
              newPrice,
              priceDelta: delta,
              pctChange,
              compareAtPrice: toFinitePrice(currVariant.compareAtPrice),
              available: typeof currVariant.available === 'boolean' ? currVariant.available : null,
            });
          }
        } else {
          priceComparisonsSkippedCurrency += 1;
          if (currencyMissing) skippedDueToMissingCurrency = true;
          if (currencyChanged) skippedDueToChangedCurrency = true;
        }
      }

      // Stock availability transitions (strict boolean checks to ignore unknown/null)
      if (prevVariant.available === false && currVariant.available === true) {
        events.push({
          ...base,
          type: 'restock',
          price: newPrice,
          oldAvailable: false,
          newAvailable: true,
        });
      } else if (prevVariant.available === true && currVariant.available === false) {
        events.push({
          ...base,
          type: 'out_of_stock',
          price: newPrice,
          oldAvailable: true,
          newAvailable: false,
        });
      }
    });
  }

  // 2. Detect removed products (guarded against incomplete/truncated snapshots)
  for (const [productKey, prevProduct] of previousCatalogMap.entries()) {
    if (currProductMap.has(productKey)) continue;

    if (removalsSuppressed) {
      removedProductsSuppressed += 1;
      continue;
    }

    events.push({
      type: 'removed_product',
      storeDomain: prevProduct.storeDomain ?? storeDomain,
      productId: prevProduct.productId ?? null,
      handle: prevProduct.handle ?? null,
      productTitle: prevProduct.title ?? prevProduct.handle ?? 'Untitled Product',
      url: prevProduct.url ?? null,
      vendor: prevProduct.vendor ?? null,
      productType: prevProduct.productType ?? null,
      currency: normalizeCurrency(prevProduct.currency),
      lastPriceMin: toFinitePrice(prevProduct.priceMin),
      lastPriceMax: toFinitePrice(prevProduct.priceMax),
    });
  }

  events.sort(compareEvents);

  const warnings = [];
  if (priceComparisonsSkippedCurrency > 0) {
    const reason =
      skippedDueToMissingCurrency && skippedDueToChangedCurrency
        ? 'missing or changed currency'
        : skippedDueToMissingCurrency
          ? 'missing currency'
          : 'changed currency';
    const noun = priceComparisonsSkippedCurrency === 1 ? 'variant' : 'variants';
    warnings.push(
      `Skipped price comparisons for ${priceComparisonsSkippedCurrency} matched ${noun} due to ${reason}.`,
    );
  }

  const summary = {
    totalEvents: events.length,
    priceDrops: events.filter((e) => e.type === 'price_drop').length,
    priceIncreases: events.filter((e) => e.type === 'price_increase').length,
    restocks: events.filter((e) => e.type === 'restock').length,
    outOfStock: events.filter((e) => e.type === 'out_of_stock').length,
    newProducts: events.filter((e) => e.type === 'new_product').length,
    removedProducts: events.filter((e) => e.type === 'removed_product').length,
    removedProductsSuppressed,
    removalsSuppressed,
    suppressionReasons,
    unexpectedCountDrop,
    priceComparisonsSkippedCurrency,
  };

  return {
    ...(synthetic ? { synthetic: true } : {}),
    storeDomain,
    isBaseline: false,
    storeHost,
    previousCapturedAt: previous.capturedAt,
    currentCapturedAt: current.capturedAt,
    previousProductCount: previousCount,
    currentProductCount: currentCount,
    currentIncomplete: current.incomplete,
    events: synthetic ? events.map(event => ({ ...event, synthetic: true })) : events,
    warnings,
    summary,
  };
}

/**
 * Determine whether the existing baseline snapshot must be preserved instead of overwritten.
 * Never overwrite a healthy baseline with an incomplete or unexpectedly truncated scrape.
 *
 * @param {ReturnType<typeof diffSnapshots>} diffResult
 * @returns {boolean}
 */
export function shouldPreserveBaseline(diffResult) {
  if (!diffResult) return true;
  if (diffResult.currentIncomplete) return true;
  if (diffResult.summary?.unexpectedCountDrop) return true;
  return false;
}

function formatEventLine(event, style = 'slack') {
  const clean = (value) => String(value ?? '').replace(/[\r\n<>|`]/g, ' ').slice(0, 180);
  const link = (label, url) => {
    if (!url || !/^https?:\/\/[^\s<>|()]+$/i.test(url)) return label;
    return style === 'slack' ? `<${url}|${label}>` : `[${label}](${url})`;
  };
  const bold = (text) => (style === 'slack' ? `*${text}*` : `**${text}**`);

  const titleLink = link(clean(event.productTitle), event.url);
  const variantSuffix =
    event.variantTitle && event.variantTitle !== 'Default Title' ? ` (${clean(event.variantTitle)})` : '';
  const skuSuffix = event.sku ? ` \`${clean(event.sku)}\`` : '';

  switch (event.type) {
    case 'price_drop': {
      const pct = event.pctChange !== null ? ` (${event.pctChange}%)` : '';
      return `• 🔻 ${titleLink}${variantSuffix}${skuSuffix}: ${formatMoney(event.oldPrice, event.currency)} → ${bold(formatMoney(event.newPrice, event.currency))}${pct}`;
    }
    case 'price_increase': {
      const pct = event.pctChange !== null ? ` (+${event.pctChange}%)` : '';
      return `• 🔺 ${titleLink}${variantSuffix}${skuSuffix}: ${formatMoney(event.oldPrice, event.currency)} → ${bold(formatMoney(event.newPrice, event.currency))}${pct}`;
    }
    case 'restock':
      return `• ✅ ${titleLink}${variantSuffix}${skuSuffix}: Back in stock (${formatMoney(event.price, event.currency)})`;
    case 'out_of_stock':
      return `• 🚫 ${titleLink}${variantSuffix}${skuSuffix}: Out of stock (${formatMoney(event.price, event.currency)})`;
    case 'new_product':
      return `• 🆕 ${titleLink}: New product (${formatMoney(event.priceMin, event.currency)}, ${event.variantCount} variants)`;
    case 'removed_product':
      return `• 🗑️ ${titleLink}: Removed from catalog (last ${formatMoney(event.lastPriceMin, event.currency)})`;
    default:
      return `• ${titleLink}`;
  }
}

/**
 * Format a concise Markdown summary suitable for Discord, GitHub Actions job summaries, or logs.
 *
 * @param {ReturnType<typeof diffSnapshots>} diffResult
 * @param {{ maxItemsPerSection?: number, style?: 'markdown' | 'slack' }} [options]
 */
export function formatMarkdownSummary(diffResult, options = {}) {
  const maxItemsPerSection = options.maxItemsPerSection ?? 10;
  const style = options.style ?? 'markdown';
  const bold = (text) => (style === 'slack' ? `*${text}*` : `**${text}**`);
  const { storeDomain, summary, events, previousProductCount, currentProductCount } = diffResult;

  const lines = [];
  lines.push(bold(`${diffResult.synthetic ? 'Fictional example — ' : ''}Shopify Catalog Monitor — ${diffResult.storeHost ?? storeDomain}`));

  if (diffResult.isBaseline) {
    const label = diffResult.currentIncomplete ? 'Sample baseline' : 'Baseline';
    lines.push(`${label} saved (${currentProductCount} products).`);
    return lines.join('\n');
  }

  const statParts = [
    `Observed products: ${previousProductCount} → ${currentProductCount}`,
    `🔻 Drops: ${summary.priceDrops}`,
    `🔺 Increases: ${summary.priceIncreases}`,
    `✅ Restocks: ${summary.restocks}`,
    `🚫 OOS: ${summary.outOfStock}`,
    `🆕 New: ${summary.newProducts}`,
    `🗑️ Removed: ${summary.removedProducts}`,
  ];
  lines.push(statParts.join(' · '));

  if (summary.removalsSuppressed) {
    lines.push(
      `⚠️ ${bold('Removal alerts suppressed')} (${summary.removedProductsSuppressed} products omitted from removal alerts). Catalog additions are also withheld for this check.`,
    );
  }

  if (summary.priceComparisonsSkippedCurrency > 0) {
    const reason =
      diffResult.warnings?.[0] ??
      `Skipped price comparisons for ${summary.priceComparisonsSkippedCurrency} matched variants due to missing or changed currency.`;
    lines.push(`⚠️ ${bold('Price alerts skipped')}: ${reason}`);
  }

  if (events.length === 0) {
    lines.push('No price or stock changes detected.');
    return lines.join('\n');
  }

  const sections = [
    ['price_drop', 'Price Drops'],
    ['restock', 'Restocks'],
    ['out_of_stock', 'Out of Stock'],
    ['price_increase', 'Price Increases'],
    ['new_product', 'New Products'],
    ['removed_product', 'Removed Products'],
  ];

  for (const [type, heading] of sections) {
    const group = events.filter((e) => e.type === type);
    if (group.length === 0) continue;
    lines.push('');
    lines.push(`${bold(`${heading} (${group.length})`)}`);
    for (const item of group.slice(0, maxItemsPerSection)) {
      lines.push(formatEventLine(item, style));
    }
    if (group.length > maxItemsPerSection) {
      lines.push(`• _…and ${group.length - maxItemsPerSection} more_`);
    }
  }

  return lines.join('\n');
}

/**
 * Format a Slack Incoming Webhook payload using Block Kit.
 *
 * @param {ReturnType<typeof diffSnapshots>} diffResult
 * @param {{ maxItemsPerSection?: number }} [options]
 */
export function formatSlackBlocks(diffResult, options = {}) {
  const maxItemsPerSection = options.maxItemsPerSection ?? 8;
  const { storeDomain, summary, events, previousProductCount, currentProductCount } = diffResult;

  const host = diffResult.storeHost ?? storeDomain;
  const baselineLabel = diffResult.currentIncomplete ? 'Sample baseline' : 'Baseline';
  const title = diffResult.synthetic ? 'Fictional example — Shopify Monitor' : 'Shopify Monitor';
  const fallbackText = diffResult.isBaseline
    ? `${title} (${host}): ${baselineLabel} saved (${currentProductCount} products).`
    : `${title} (${host}): ${summary.totalEvents} changes (${summary.priceDrops} drops, ${summary.restocks} restocks, ${summary.outOfStock} OOS).`;

  const blocks = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `${title}: ${host}`,
        emoji: true,
      },
    },
  ];

  if (diffResult.isBaseline) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `${baselineLabel} saved with *${currentProductCount}* products.`,
      },
    });
  } else {
    blocks.push({
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Observed Products*\n${previousProductCount} → ${currentProductCount}` },
        { type: 'mrkdwn', text: `*Price Changes*\n🔻 ${summary.priceDrops} drops · 🔺 ${summary.priceIncreases} increases` },
        { type: 'mrkdwn', text: `*Inventory*\n✅ ${summary.restocks} restocks · 🚫 ${summary.outOfStock} OOS` },
        { type: 'mrkdwn', text: `*Catalog Diff*\n🆕 ${summary.newProducts} new · 🗑️ ${summary.removedProducts} removed` },
      ],
    });

    if (summary.removalsSuppressed) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `⚠️ *Removal alerts suppressed* (${summary.removedProductsSuppressed} products omitted from removal alerts). Catalog additions are also withheld for this check.`,
        },
      });
    }

    if (summary.priceComparisonsSkippedCurrency > 0) {
      const reason =
        diffResult.warnings?.[0] ??
        `Skipped price comparisons for ${summary.priceComparisonsSkippedCurrency} matched variants due to missing or changed currency.`;
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `⚠️ *Price alerts skipped*: ${reason}`,
        },
      });
    }

    const sections = [
      ['price_drop', 'Price Drops'],
      ['restock', 'Restocks'],
      ['out_of_stock', 'Out of Stock'],
      ['price_increase', 'Price Increases'],
      ['new_product', 'New Products'],
      ['removed_product', 'Removed Products'],
    ];

    for (const [type, heading] of sections) {
      const group = events.filter((e) => e.type === type);
      if (group.length === 0) continue;

      const lines = group.slice(0, maxItemsPerSection).map((e) => formatEventLine(e, 'slack'));
      if (group.length > maxItemsPerSection) {
        lines.push(`• _…and ${group.length - maxItemsPerSection} more_`);
      }

      blocks.push({ type: 'divider' });
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${heading} (${group.length})*\n${lines.join('\n')}`.slice(0, 2950),
        },
      });
    }
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `Powered by <https://apify.com/danhper/shopify-store-intelligence|danhper/shopify-store-intelligence> (\`catalog_only\` · $0.80 / 1k products)`,
      },
    ],
  });

  return {
    text: fallbackText,
    blocks,
  };
}

/**
 * Format a Discord Incoming Webhook payload with an embed.
 *
 * @param {ReturnType<typeof diffSnapshots>} diffResult
 * @param {{ maxItemsPerSection?: number }} [options]
 */
export function formatDiscordPayload(diffResult, options = {}) {
  const markdown = formatMarkdownSummary(diffResult, {
    maxItemsPerSection: options.maxItemsPerSection ?? 8,
    style: 'markdown',
  });

  const color = diffResult.summary.removalsSuppressed
    ? 0xf59e0b // amber warning
    : diffResult.summary.priceDrops > 0 || diffResult.summary.restocks > 0
      ? 0x10b981 // emerald
      : 0x3b82f6; // blue

  return {
    embeds: [
      {
        title: `${diffResult.synthetic ? 'Fictional example — ' : ''}Shopify Price & Stock Monitor — ${diffResult.storeHost ?? diffResult.storeDomain}`,
        description: markdown.slice(0, 4000),
        color,
        footer: {
          text: 'Powered by apify.com/danhper/shopify-store-intelligence ($0.80 / 1k products)',
        },
        timestamp: diffResult.currentCapturedAt ?? new Date().toISOString(),
      },
    ],
  };
}
