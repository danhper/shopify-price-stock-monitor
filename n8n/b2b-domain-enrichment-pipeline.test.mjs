import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercise the actual template code and expressions with local fixtures.
// No n8n server, credentials, website requests or Slack calls are involved.
const workflow = JSON.parse(readFileSync(new URL('b2b-domain-enrichment-pipeline.json', import.meta.url), 'utf8'));
const node = name => workflow.nodes.find(n => n.name === name);
const prepare = 'Prepare domain audit';
const review = 'Filter DMARC & Tech Signals';
const webhook = node('Inbound Domains Webhook');
const http = node('Run Domain Lead Intelligence');
const slack = node('Notify Sales Channel in Slack');
const reply = node('Respond to Webhook');
const gate = node('Qualified Signal?');
const notes = node('Setup & Usage Notes').parameters.content;
const sample = JSON.parse(notes.match(/```json\n([\s\S]+?)\n```/)[1]);
const evaluate = (code, context) => structuredClone(runInNewContext(code, context, {
  timeout: 800, contextCodeGeneration: { strings: false, wasm: false },
}));
function expression(value, context) {
  const match = /^=\{\{(.*)\}\}$/.exec(value);
  return match ? evaluate(match[1], context) : value;
}
function execute(name, items, context = {}) {
  const source = node(name).parameters.jsCode;
  const results = evaluate('(function(){\n' + source + '\n})()', {
    $input: { all: () => items.map(json => ({ json })) }, ...context,
  });
  assert.equal(results.length, 1);
  return results[0].json;
}
function request(body) {
  const plan = execute(prepare, [{ body, headers: { authorization: 'private-header' } }]);
  const context = { $json: plan };
  const params = http.parameters.queryParameters.parameters.map(p => [p.name, expression(p.value, context)]);
  assert.equal(new Set(params.map(([name]) => name)).size, params.length);
  const query = Object.fromEntries(params);
  return { plan, query, body: JSON.parse(expression(http.parameters.jsonBody, context)) };
}
const lookup = (expected, json) => name => {
  assert.equal(name, expected);
  return { first: () => ({ json }) };
};
function audit(body, rows, statusCode = 201) {
  const { plan } = request(body);
  const result = execute(review, [{ statusCode, body: rows }], { $: lookup(prepare, plan) });
  const context = { $json: result };
  const qualified = expression(gate.parameters.conditions.conditions[0].leftValue, context);
  const text = expression(slack.parameters.text, context);
  const response = JSON.parse(expression(reply.parameters.responseBody, { $: lookup(review, result) }));
  assert.equal(qualified, response.qualifiedCount > 0);
  assert.deepEqual(Object.keys(response).sort(), ['enrichedCount', 'leads', 'ok', 'qualifiedCount']);
  assert.deepEqual(response.leads.map(row => row.domain), plan.actorInput.domains);
  return { qualified, text, response };
}
const row = (domain, extras = {}) => ({
  domain, mode: 'standard', status: 'ok', techNames: null, mailProvider: 'Google Workspace',
  dmarcStatus: 'reject', spfStatus: 'hardfail', dns: { deliverabilityScore: 80 },
  aiReadiness: { score: 70, hasLlmsTxt: false }, ...extras,
});

test('inactive authenticated webhook uses one capped Actor call and an explicit Slack destination', () => {
  assert.equal(workflow.active, false);
  assert.deepEqual(workflow.pinData, {});
  assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
  assert.equal(workflow.settings.saveDataErrorExecution, 'none');
  assert.equal(workflow.settings.saveManualExecutions, false);
  assert.deepEqual(workflow.nodes.map(n => n.type.split('.').at(-1)),
    ['stickyNote', 'webhook', 'code', 'httpRequest', 'code', 'if', 'slack', 'respondToWebhook']);
  const next = name => workflow.connections[name].main.map(branch => branch.map(n => n.node));
  assert.deepEqual(next(webhook.name), [[prepare]]);
  assert.deepEqual(next(prepare), [[http.name]]);
  assert.deepEqual(next(http.name), [[review]]);
  assert.deepEqual(next(review), [[gate.name]]);
  assert.deepEqual(next(gate.name), [[slack.name], [reply.name]]);
  assert.deepEqual(next(slack.name), [[reply.name]]);
  assert.equal(webhook.parameters.httpMethod, 'POST');
  assert.equal(webhook.parameters.authentication, 'headerAuth');
  assert.notDeepEqual(webhook.credentials, http.credentials);
  assert.equal(http.parameters.method, 'POST');
  assert.equal(http.parameters.url, 'https://api.apify.com/v2/actors/danhper~domain-lead-intelligence/run-sync-get-dataset-items');
  assert.equal(http.parameters.genericAuthType, 'httpHeaderAuth');
  assert.equal(http.parameters.authentication, 'genericCredentialType');
  assert.ok(http.parameters.sendQuery && http.parameters.sendBody && http.parameters.specifyBody === 'json');
  assert.equal(http.retryOnFail, false);
  assert.equal(http.parameters.options.redirect.redirect.followRedirects, false);
  assert.equal(http.parameters.options.response.response.fullResponse, true);
  assert.equal(slack.parameters.channelId.value, '');
  assert.equal(slack.parameters.otherOptions.unfurl_links, false);
  assert.equal(slack.parameters.otherOptions.unfurl_media, false);
  assert.doesNotMatch(JSON.stringify(workflow), /apify_api_|[?&]token=|\$env\b|workers\.dev|stripe\.com|linear\.app/);
});

test('the note uses training sites, limits the exported fields and keeps technology choices local', () => {
  assert.deepEqual(sample, { domains: ['books.toscrape.com', 'quotes.toscrape.com'], targetTech: ['Bootstrap', 'jQuery'] });
  const { plan, body, query } = request(sample);
  assert.deepEqual(body, {
    domains: sample.domains, includeContacts: false, maxPagesPerDomain: 1, includeDnsAudit: true,
    includeAiReadiness: true, companyResearch: false, hiringOnly: false, hiringIndexOnly: false, dnsOnly: false,
  });
  assert.equal(plan.estimatedMaxUsd, '0.006');
  assert.deepEqual(query, {
    timeout: '120', restartOnError: 'false', maxTotalChargeUsd: '0.01', format: 'json',
    fields: 'domain,mode,status,techNames,mailProvider,spfStatus,dmarcStatus,dmarcTesting,dns.deliverabilityScore,aiReadiness.score,aiReadiness.hasLlmsTxt',
  });
  assert.doesNotMatch(JSON.stringify({ plan, body, query }), /private-header/);
  assert.match(notes, /permission/);
  for (const price of ['0.003', '0.006', '0.01', '0.075', '0.08']) assert.ok(notes.includes('$' + price));
});

test('all 25 batch sizes have a rounded per-request ceiling on distinct normalized sites', () => {
  const domains = Array.from({ length: 26 }, (_, i) => 'team' + i + '.example.org');
  for (let i = 1; i <= 25; i++) {
    const { body, plan, query } = request({ domains: domains.slice(0, i) });
    assert.deepEqual(body.domains, domains.slice(0, i));
    assert.equal(plan.estimatedMaxUsd, (i * 0.003).toFixed(3));
    assert.equal(query.maxTotalChargeUsd, (Math.ceil(3 * i / 10) / 100).toFixed(2));
  }
  assert.throws(() => request({ domains }));
  const single = request({ domain: 'https://www.TEAM.example.org/' });
  const duplicates = request({ domains: Array(25).fill('team.example.org.') });
  assert.deepEqual(single, duplicates);
  assert.deepEqual(single.body.domains, ['team.example.org']);
  assert.equal(single.query.maxTotalChargeUsd, '0.01');
});

test('invalid hosts, mixed payloads, contact data and payment overrides stop before the HTTP node', () => {
  for (const candidate of [
    {}, null, { domains: [] }, { domains: 'example.org' }, { ...sample, domain: 'example.org' },
    { ...sample, includeContacts: true }, { ...sample, maxTotalChargeUsd: 50 }, { ...sample, targetTech: 'jQuery' },
    { ...sample, targetTech: ['<!channel>'] }, { ...sample, targetTech: ['test@example.org'] },
  ]) assert.throws(() => request(candidate));
  for (const input of [
    null, '', 1, '127.0.0.1', 'server.internal', 'localhost', 'allbirds.com', 'www.shop.allbirds.com',
    '<!channel>', 'https://test@example.org/', 'https://example.org?key=value', 'https://example.org/path',
    'example.org#fragment', 'example.org:7777', 'example.org\n<!here>', '`example.org`', 'www.www.example.org',
  ]) assert.throws(() => request({ domains: ['example.org', input] }));
  assert.throws(() => execute(prepare, [{ body: sample }, { body: sample }]));
});

test('verified scores, technology labels and DMARC review reach the requested domains in order', () => {
  const [first, second] = sample.domains;
  const { response, text, qualified } = audit({ ...sample, targetTech: [' JQUERY ', 'jQuery', 'bootstrap'] }, [
    row(second),
    row(first, { techNames: 'Bootstrap | jQuery | React', dns: undefined, 'dns.deliverabilityScore': 79,
      aiReadiness: undefined, 'aiReadiness.score': 69, 'aiReadiness.hasLlmsTxt': true, dmarcStatus: 'missing' }),
  ]);
  assert.equal(response.ok, true);
  assert.equal(response.enrichedCount, 2);
  assert.equal(response.qualifiedCount, 1);
  assert.equal(qualified, true);
  const [lead, quiet] = response.leads;
  assert.equal(lead.emailProvider, 'Google Workspace');
  assert.equal(lead.techCount, 3);
  assert.equal(lead.hasLlmsTxt, true);
  assert.equal(lead.spfStrictness, 'hardfail');
  assert.deepEqual(lead.matchedTech, ['jQuery', 'Bootstrap']);
  assert.deepEqual(lead.signals, [
    'review_dmarc:missing', 'low_deliverability:79/100', 'tech_match:jQuery,Bootstrap', 'low_ai_readiness:69/100',
  ]);
  assert.equal(quiet.qualified, false);
  assert.equal(quiet.hasLlmsTxt, false);
  assert.ok(text.includes('`' + first + '`'));
  assert.ok(text.includes('`jQuery, Bootstrap`'));
  assert.ok(!text.includes(second));
});

test('untrusted text, personal channels and raw DNS records never enter Slack or the webhook result', () => {
  const [domain] = sample.domains;
  const untrusted = '` <!channel> <@U000000> test@example.org https://example.org/private\n+12345678900';
  const sent = audit({ domain, targetTech: ['Next.js'] }, [
    row(domain, {
      company: { title: untrusted }, contacts: { emails: [untrusted], socials: { linkedin: untrusted } },
      mailProvider: untrusted, dmarcStatus: untrusted, spfStatus: untrusted, dmarcTesting: untrusted,
      dns: { deliverabilityScore: untrusted, dmarc: { record: untrusted } },
      techNames: 'Next.js | ' + untrusted, aiReadiness: { score: untrusted, hasLlmsTxt: untrusted },
    }),
    row(untrusted, { techNames: 'Next.js' }),
  ]);
  assert.equal(sent.qualified, true);
  assert.ok(sent.text.includes('`Next.js`'));
  assert.doesNotMatch(JSON.stringify(sent), /@|channel|https:|private|12345678900|linkedin|publicEmails|title/);
  const [lead] = sent.response.leads;
  assert.deepEqual(lead.matchedTech, ['Next.js']);
  for (const key of ['deliverabilityScore', 'aiReadinessScore', 'hasLlmsTxt', 'emailProvider', 'dmarcPolicy', 'spfStrictness']) {
    assert.equal(lead[key], null);
  }
});

test('missing evidence is unknown and errors, duplicate rows and foreign results never qualify', () => {
  const [domain, other] = sample.domains;
  const plain = row(domain);
  const unknown = audit({ domain }, [row(domain, { dns: null, aiReadiness: null, dmarcStatus: 'unknown' })]);
  assert.equal(unknown.qualified, false);
  assert.equal(unknown.response.leads[0].deliverabilityScore, null);
  assert.equal(unknown.response.leads[0].hasLlmsTxt, null);
  for (const [records, status] of [
    [[], 201], [[row(other)], 201], [[plain, plain], 201], [[row(domain, { mode: 'dns_only' })], 201],
    [[row(domain, { status: 'error', dmarcStatus: 'missing', techNames: 'HubSpot' })], 201],
    [[row(domain, { dmarcStatus: 'missing' })], 500], [{ error: 'private-error' }, 403],
  ]) {
    const result = audit({ domain }, records, status);
    assert.equal(result.qualified, false);
    assert.equal(result.response.ok, false);
    assert.equal(result.response.enrichedCount, 0);
    assert.deepEqual(result.response.leads, [{ domain, status: 'error', qualified: false, signals: [] }]);
    assert.doesNotMatch(JSON.stringify(result), /private-error/);
  }
  const partial = audit(sample, [row(domain, { dmarcTesting: true })]);
  assert.equal(partial.response.ok, false);
  assert.equal(partial.response.enrichedCount, 1);
  assert.equal(partial.response.qualifiedCount, 1);
});

test('long alerts stay bounded with a visible remainder and all results in the webhook', () => {
  const domains = Array.from({ length: 25 }, (_, i) => [i, ...Array(4).fill('a'.repeat(55)), 'example.org'].join('.'));
  const { text, response } = audit({ domains }, domains.map(domain => row(domain, { dmarcStatus: 'none' })));
  assert.equal(response.qualifiedCount, 25);
  assert.ok(text.length < 4000);
  assert.match(text, /webhook response for \d+ more/);
});
