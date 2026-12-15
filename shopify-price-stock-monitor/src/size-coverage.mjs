// The browser and the offline examples run this same module. Nothing leaves the caller.
const REQUIRED = ['id', 'item_group_id', 'color', 'size', 'availability', 'link'];
const DIMENSIONS = [
  'size_system', 'size_type', 'fit', 'width', 'length', 'inseam', 'gender',
  'age_group', 'material', 'pattern', 'style', 'condition',
];
const SCOPE = ['feed_label', 'data_source_label', 'content_language', 'language',
  'target_country', 'country', 'country_code', 'market', 'currency', 'channel'];
const MAX_BYTES = 8 * 1024 * 1024;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\ufffd]/u;
const FORMULA = /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u;
const key = value => value.normalize('NFC').toLowerCase();
const safeText = value => !UNSAFE_TEXT.test(value) && !FORMULA.test(value);

function readFeed(text) {
  if (typeof text !== 'string' || !text.length) throw new Error('Choose a CSV or TSV feed with a header and offers.');
  if (text.length > MAX_BYTES || new TextEncoder().encode(text).length > MAX_BYTES) {
    throw new Error('The feed exceeds 8 MiB. Choose a smaller selection of complete styles.');
  }

  // Detect the separator outside quoted cells. Preserve physical row numbers for review.
  let delimiter = '', field = '', quoted = false, closed = false;
  let fields = [], line = 1, start = 1, cells = 0;
  const records = [];
  function endField() {
    if (field.length > 16_384) throw new Error('A feed cell exceeds 16,384 characters.');
    if (fields.length >= 128 || ++cells > 1_000_000) throw new Error('Use at most 128 columns and 1,000,000 cells.');
    fields.push(field);
    field = '';
    closed = false;
  }
  function endRecord() {
    if (!fields.length && !field && !closed) return;
    endField();
    if (records.length >= 20_001) throw new Error('Use at most 20,000 offers per feed.');
    records.push({ row: start, fields });
    fields = [];
  }
  const malformed = () => new Error('Check the quotes and column count on feed row ' + start + '.');
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (field.length > 16_384) throw new Error('A feed cell exceeds 16,384 characters.');
    if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      line++;
      if (quoted) field += '\n';
      else {
        endRecord();
        start = line;
      }
    } else if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += c;
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === delimiter || (!delimiter && (c === ',' || c === '\t'))) {
      delimiter = c;
      endField();
    } else if (closed) throw malformed();
    else if (c === '"') {
      if (field) throw malformed();
      quoted = true;
    } else field += c;
  }
  if (quoted) throw malformed();
  endRecord();
  const header = records.shift();
  const names = header?.fields.map(raw => {
    const name = raw.trim().toLowerCase().replace(/^g:/, '').replace(/[ -]+/g, '_');
    // A populated slot must remain occupied even under a common alternate header.
    const slot = /^(?:(custom_label_[0-4])_)?\[(custom_label_[0-4])\]$/.exec(name);
    if (slot?.[1] && slot[1] !== slot[2]) throw new Error('Use unambiguous custom label column names.');
    return slot?.[2] ?? name.replace(/^custom_?label_?([0-4])$/, 'custom_label_$1');
  }) ?? [];
  const columns = new Map(names.map((name, i) => [name, i]));
  if (columns.size !== names.length || names.some(name => !name || !safeText(name))) {
    throw new Error('Use unique, non-empty feed column names.');
  }
  if (REQUIRED.some(name => !columns.has(name))) throw new Error('Required feed columns are ' + REQUIRED.join(', ') + '.');
  if (!records.length) throw new Error('Include at least one offer below the header.');
  for (const record of records) {
    if (record.fields.length !== names.length) {
      throw new Error('Check the column count on feed row ' + record.row + '.');
    }
  }
  return { columns, records };
}

function normalizeSizes(input) {
  if (!Array.isArray(input) || !input.length || input.length > 20) {
    throw new Error('Choose 1 to 20 core sizes.');
  }
  const sizes = Array.from(input, value => {
    if (typeof value !== 'string' || !value.trim() || value.length > 100 || !safeText(value)) {
      throw new Error('Each core size must be a plain text label of 1 to 100 characters.');
    }
    return value.trim();
  });
  if (new Set(sizes.map(key)).size !== sizes.length) throw new Error('Choose distinct core sizes.');
  return sizes;
}

// Read the path literally. URL normalization could otherwise turn a different path into a product.
function productLink(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\]/.test(value) || !safeText(value)) return {};
  const parsed = /^https:\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i.exec(value);
  const host = parsed?.[1].toLowerCase();
  if (!host || host.length > 253 || !/^[a-z]{2,63}$/.test(host.split('.').at(-1)) || !host.includes('.') ||
      !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return {};
  const handle = /^\/products\/([a-z0-9][a-z0-9-]{0,254})$/.exec(parsed[2])?.[1];
  if (!handle || parsed[4]) return { host };
  const url = 'https://' + host + '/products/' + handle;
  if (!parsed[3]) return { host, handle, url };
  const params = new URLSearchParams(parsed[3]);
  const ids = params.getAll('variant');
  if (ids.length !== 1 || !/^[1-9]\d{0,19}$/.test(ids[0]) ||
      [...params.keys()].some(k => !/^(variant|utm_[a-z_]+|gclid|fbclid|srsltid|gbraid|wbraid|msclkid)$/.test(k))) {
    return { host };
  }
  return { host, handle, url, variantId: ids[0] };
}

function catalogId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)) return value;
  throw new Error('Use the unmodified catalog with exact positive product and variant IDs.');
}

function utcTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return '';
  const date = new Date(value);
  const iso = value.length === 20 ? value.slice(0, -1) + '.000Z' : value;
  return Number.isFinite(+date) && date.toISOString() === iso ? value : '';
}

function catalogIndex(catalog, checkHost, checkCurrency) {
  if (!Array.isArray(catalog) || !catalog.length || catalog.length > 10_000) {
    throw new Error('Use a raw catalog JSON array of 1 to 10,000 products.');
  }
  const variants = new Map(), productIds = new Map(), handles = new Map();
  let total = 0;
  for (const product of catalog) {
    const { host, handle, variantId } = productLink(product?.url);
    if (!handle || variantId || product.recordType !== 'product' || product.handle !== handle ||
        product.storeDomain !== host.replace(/^www\./, '') || !Array.isArray(product.variants)) {
      throw new Error('Use a catalog-only export with matching store, product links, handles and nested variants.');
    }
    checkHost(host);
    checkCurrency(product.currency);
    total += product.variants.length;
    if (total > 100_000) throw new Error('Use no more than 100,000 catalog variants.');
    const entry = { handle, checkedAt: utcTime(product.scrapedAt), productId: catalogId(product.productId) };
    if (product.variantCount !== undefined && product.variantCount !== product.variants.length) {
      entry.issue = 'The catalog variant count is incomplete.';
    }
    for (const [index, id] of [[productIds, entry.productId], [handles, handle]]) {
      if (index.has(id)) entry.issue = index.get(id).issue = 'The catalog repeats a product ID or handle.';
      index.set(id, entry);
    }
    for (const variant of product.variants) {
      const id = catalogId(variant?.id);
      variants.set(id, variants.has(id) ? null : { product: entry, available: variant.available });
    }
  }
  return variants;
}

function checkCatalog(row, index, handle, productId) {
  const observation = index.get(row.variantId);
  if (observation === null) return 'The catalog repeats this variant ID.';
  if (!observation || observation.product.handle !== handle) return 'The catalog lacks this exact product and variant pair.';
  const { product, available } = observation;
  if (product.issue) return product.issue;
  if (productId && productId !== product.productId) return 'The Shopify product IDs disagree.';
  if (!product.checkedAt || typeof available !== 'boolean') return 'The catalog lacks a valid UTC timestamp or availability.';
  row.catalogAvailable = available;
  row.checkedAt = product.checkedAt;
  if (['in_stock', 'out_of_stock'].includes(row.feedAvailability) &&
      (row.feedAvailability === 'in_stock') !== available) return 'Feed and catalog availability disagree.';
  return '';
}

function reviewFile(rows) {
  const headers = Object.keys(rows[0]);
  function csv(value) {
    const text = String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, ' ');
    return '"' + (FORMULA.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
  }
  return [headers.join(','), ...rows.map(row => headers.map(name => csv(row[name])).join(','))].join('\r\n') + '\r\n';
}

function flagDuplicate(index, value, row, message) {
  if (!value) return;
  if (index.has(value)) {
    index.get(value).reason ||= message;
    row.reason ||= message;
  } else index.set(value, row);
}

function summarize(members, coreSizes) {
  const { itemGroupId, color, details } = members[0];
  const bySize = new Map();
  for (const row of members) flagDuplicate(bySize, key(row.size), row, 'A size repeats in this style, color and fit.');
  const availableSizes = [], unavailableSizes = [], missingSizes = [], unknownSizes = [];
  for (const size of coreSizes) {
    const record = bySize.get(key(size));
    if (!record) missingSizes.push(size);
    else if (record.reason) unknownSizes.push(size);
    else if (record.feedAvailability === 'in_stock') availableSizes.push(size);
    else unavailableSizes.push(size);
  }

  let status = 'review';
  const conflict = members.find(row => row.reason);
  let reason = conflict?.reason;
  if (!reason && missingSizes.length) reason = 'The feed omits at least one requested size.';
  if (!reason && availableSizes.length === coreSizes.length) {
    status = 'ready';
    reason = 'All requested sizes are available.';
  } else if (!reason && members.some(row => row.feedAvailability === 'in_stock')) {
    status = 'thin';
    reason = 'At least one requested size is unavailable, but another size is available.';
  } else if (!reason) {
    status = 'unavailable';
    reason = 'Every listed size is unavailable.';
  }
  for (const row of members) {
    row.status = status;
    row.reason ||= conflict ? 'Review this group because of feed row ' + conflict.row + '.' : reason;
  }
  return { itemGroupId, color, details, status, reason, availableSizes, unavailableSizes,
    missingSizes, unknownSizes, offers: members.length };
}

/**
 * Compare one market's complete offer groups. A catalog, when provided, must
 * corroborate the feed. A label is an explicit request for a separate proposal.
 * No row can change availability, prices, listings or campaigns.
 */
export function sizeCoverage(feedText, { coreSizes, catalog, label } = {}) {
  const sizes = normalizeSizes(coreSizes);
  if (label != null && (typeof label !== 'string' || (label && !/^custom_label_[0-4]$/.test(label)))) {
    throw new Error('Choose a custom label from custom_label_0 to custom_label_4 or leave it unset.');
  }
  const { columns, records } = readFeed(feedText);
  const dims = DIMENSIONS.filter(d => columns.has(d));
  const scope = SCOPE.filter(d => columns.has(d));
  const scopeKey = fields => JSON.stringify(scope.map(d => key(fields[columns.get(d)].trim())));
  const market = scopeKey(records[0].fields);
  const labelTaken = label && columns.has(label) && records.some(({ fields }) => fields[columns.get(label)] !== '');
  let storeDomain = '';
  function checkHost(host) {
    if (!host) return;
    if (storeDomain && host !== storeDomain) throw new Error('Use a single storefront hostname in the feed and catalog.');
    storeDomain = host;
  }
  let currency = '';
  function checkCurrency(value) {
    if (!value) return;
    if (typeof value !== 'string' || !/^[A-Za-z]{3}$/.test(value) || (currency && currency !== value.toUpperCase())) {
      throw new Error('Use one currency for the store and market being reviewed.');
    }
    currency = value.toUpperCase();
  }
  const index = catalog === undefined ? null : catalogIndex(catalog, checkHost, checkCurrency);
  const ids = new Map(), variants = new Map(), buckets = new Map();
  const rows = records.map(({ row: line, fields }) => {
    if (scopeKey(fields) !== market) throw new Error('Use one feed label, language and market per report.');
    const read = name => fields[columns.get(name)] ?? '';
    checkCurrency(read('currency').trim());
    for (const name of ['price', 'sale_price']) checkCurrency(/\s([a-z]{3})$/i.exec(read(name).trim())?.[1]);
    const id = read('id');
    const size = read('size').trim();
    const color = read('color').trim();
    const itemGroupId = read('item_group_id').trim();
    const values = dims.map(d => read(d).trim());
    const details = dims.map((name, i) => values[i] && name.replaceAll('_', ' ') + ' ' + values[i]).filter(Boolean).join(' · ');
    const product = productLink(read('link'));
    checkHost(product.host);
    const variantId = product.variantId ?? '';
    const feedAvailability = read('availability').trim().toLowerCase().replaceAll(' ', '_');
    const row = {
      row: line, id, itemGroupId, color, details, size,
      link: variantId ? product.url + '?variant=' + variantId : '',
      variantId, feedAvailability, catalogAvailable: null, checkedAt: '',
      status: '', reason: '', proposedLabel: '',
    };

    // Limit IDs to a single spreadsheet-safe token. Never trim, construct or replace an offer ID.
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,49}$/.test(id)) row.reason = 'Check the offer ID. Use an unmodified, safe 1 to 50 character ID.';
    else if (!itemGroupId || !color || !size) row.reason = 'Provide the item group ID, color and size for every offer.';
    else if (itemGroupId.length > 50 || [size, color, ...values].some(v => v.length > 100) ||
        [...REQUIRED, ...dims, ...scope].some(name => !safeText(read(name)))) {
      row.reason = 'Check for oversized, unsafe or formula-like cells.';
    } else if (!variantId) row.reason = 'Use a direct HTTPS product link with one explicit variant ID and no market override.';
    else if (read('shopify_variant_id') && read('shopify_variant_id') !== variantId) {
      row.reason = 'The Shopify variant ID and product link disagree.';
    } else if (!['in_stock', 'out_of_stock'].includes(feedAvailability)) {
      row.reason = 'Confirm availability. Preorders, backorders and unknown values require review.';
    } else if (['excluded_destination', 'pause', 'expiration_date', 'availability_date'].some(name => read(name).trim()) ||
        (read('included_destination').trim() && key(read('included_destination').trim()) !== 'shopping_ads') ||
        ['approval_status', 'product_status', 'status'].some(name =>
          read(name).trim() && !['approved', 'eligible', 'active'].includes(key(read(name).trim())))) {
      row.reason = 'Check the destination, pause or dated restrictions before labeling this group.';
    } else if (['variant_option', 'variant_options'].some(name => read(name).trim())) {
      row.reason = 'Use separate size, color and fit columns for variant options.';
    }
    if (index && variantId) {
      const issue = checkCatalog(row, index, product.handle, read('shopify_product_id'));
      row.reason ||= issue;
    }
    // Detect collisions across the entire file, including different styles or colors.
    flagDuplicate(ids, key(id.trim()), row, 'This offer ID is repeated or differs only by letter case.');
    flagDuplicate(variants, variantId, row, 'This variant ID appears in more than one offer.');
    const group = JSON.stringify([itemGroupId, color, ...values].map(key));
    if (!buckets.has(group)) buckets.set(group, []);
    buckets.get(group).push(row);
    return row;
  });

  const counts = { groups: buckets.size, offers: rows.length, ready: 0, thin: 0, unavailable: 0, review: 0, proposed: 0 };
  const groups = Array.from(buckets.values(), members => {
    const group = summarize(members, sizes);
    counts[group.status]++;
    return group;
  });
  const proposal = [];
  let proposalReason = '';
  if (!label) proposalReason = 'Choose an unused custom label to prepare a proposal.';
  else if (labelTaken) proposalReason = 'That custom label already has a value in this feed. Choose an unused label.';
  else {
    for (const row of rows) {
      if (row.status !== 'ready' && row.status !== 'thin') continue;
      row.proposedLabel = 'size_' + row.status;
      proposal.push(row.id + '\t' + row.proposedLabel);
    }
    if (!proposal.length) proposalReason = 'No complete ready or thin groups qualify for labels.';
  }
  counts.proposed = proposal.length;
  const proposalTsv = proposal.length ? 'id\t' + label + '\r\n' + proposal.join('\r\n') + '\r\n' : '';
  return { storeDomain, coreSizes: sizes, counts, groups, rows, reviewCsv: reviewFile(rows), proposalTsv, proposalReason };
}
