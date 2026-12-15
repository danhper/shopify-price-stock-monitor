import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Evaluate only the template code and expressions against local fixtures.
const workflow = JSON.parse(readFileSync(new URL('ats-hiring-signals-alerts.json', import.meta.url), 'utf8'));
const [note, trigger, prepare, http, review, gate, slack] = workflow.nodes;
function evaluate(source, globals) {
  return structuredClone(runInNewContext(source, globals, {
    timeout: 800, contextCodeGeneration: { strings: false, wasm: false },
  }));
}
function expression(code, json) {
  return evaluate(/^=\{\{ (.*) \}\}$/.exec(code)[1], { $json: json });
}
function execute(node, inputs, state, extras, code = node.parameters.jsCode) {
  assert.equal(node.parameters.mode, 'runOnceForAllItems');
  const result = evaluate('(function(){\n' + code + '\n})()', {
    $input: { all: () => inputs.map(json => ({ json })) },
    $getWorkflowStaticData: scope => {
      assert.equal(scope, 'global');
      assert.ok(state, 'No alert history access in demo mode');
      return state;
    },
    ...extras,
  });
  assert.equal(result.length, 1);
  return result[0].json;
}
function plan(options, state, inputs = [{}]) {
  // Simulate editing just the settings block above the preflight checks.
  const patch = options === undefined ? '' : 'Object.assign(options, ' + JSON.stringify(options) + ');';
  const code = prepare.parameters.jsCode.replace('\n};', '\n};\n' + patch);
  const result = execute(prepare, inputs, state, {}, code);
  assert.deepEqual(JSON.parse(expression(http.parameters.jsonBody, result)), result.actorInput);
  return result;
}
const index = (overrides = {}, state = {}) => plan({ mode: 'index', ...overrides }, state);
function check(request, body, state, statusCode = 201) {
  const result = execute(review, [{ statusCode, body }], state, {
    $: name => {
      assert.equal(name, prepare.name);
      return { first: () => ({ json: request }) };
    },
  });
  const conditions = gate.parameters.conditions.conditions;
  assert.equal(conditions.length, 1);
  assert.equal(expression(conditions[0].leftValue, result), result.matchCount > 0);
  assert.equal(expression(slack.parameters.text, result), result.slackText);
  return result;
}

// Same selected fields and identifier format as the Jobs Actor. The Stripe
// and Linear paths are from published example data, never requested here.
function row(sourceBoard = 'greenhouse:stripe', domain = 'stripe.com', externalId = '6042172',
  url = 'https://stripe.com/jobs/search?gh_jid=6042172') {
  const source = sourceBoard.split(':')[0];
  const digest = createHash('sha256').update(source + ':' + externalId + ':' + url).digest('hex');
  return {
    domain, source, sourceBoard, sourceType: 'ats', externalId, indexId: sourceBoard + ':' + externalId,
    id: source + '_' + digest.slice(0, 16), url, title: 'Backend Engineer, Core Technology',
    location: 'London', salaryMinUsd: 150000, salaryMaxUsd: 180000,
  };
}
const stripe = row();
const ashbyId = '069c4628-88d7-4e4d-b393-c996fc7f3076';
const linear = row('ashby:linear', 'linear.app', ashbyId, 'https://jobs.ashbyhq.com/linear/' + ashbyId);
const greenhouse = n => row('greenhouse:anthropic', 'anthropic.com', String(n),
  'https://job-boards.greenhouse.io/anthropic/jobs/' + n);

test('inactive daily template uses a single capped request, no retries and a user-selected Slack channel', () => {
  assert.equal(workflow.active, false);
  assert.deepEqual(workflow.pinData, {});
  assert.equal(workflow.settings.saveManualExecutions, false);
  assert.deepEqual(workflow.nodes.map(node => node.type.split('.').pop()),
    ['stickyNote', 'scheduleTrigger', 'code', 'httpRequest', 'code', 'if', 'slack']);
  assert.deepEqual(trigger.parameters.rule.interval, [{ field: 'cronExpression', expression: '0 9 * * *' }]);
  const next = node => workflow.connections[node.name].main.map(branch => branch.map(n => n.node));
  for (const [a, b] of [[trigger, prepare], [prepare, http], [http, review], [review, gate]]) {
    assert.deepEqual(next(a), [[b.name]]);
  }
  assert.deepEqual(next(gate), [[slack.name], []]);
  const condition = gate.parameters.conditions.conditions[0];
  assert.deepEqual(condition.operator, { type: 'boolean', operation: 'equals' });
  assert.equal(condition.rightValue, true);
  const p = http.parameters;
  assert.equal(p.url, 'https://api.apify.com/v2/actors/danhper~ats-remote-jobs-engine/run-sync-get-dataset-items');
  assert.equal(p.method, 'POST');
  assert.equal(p.genericAuthType, 'httpHeaderAuth');
  assert.ok(p.sendQuery && p.sendBody && p.specifyBody === 'json' && p.options.response.response.fullResponse);
  const params = p.queryParameters.parameters;
  assert.equal(params.length, 5);
  assert.deepEqual(Object.fromEntries(params.map(({ name, value }) => [name, value])), {
    timeout: '120', restartOnError: 'false', maxTotalChargeUsd: '0.01', format: 'json',
    fields: 'id,externalId,indexId,source,sourceType,sourceBoard,synthetic,domain,title,location,url,salaryMinUsd,salaryMaxUsd',
  });
  assert.equal(p.options.redirect.redirect.followRedirects, false);
  assert.equal(http.retryOnFail, false);
  assert.equal(slack.retryOnFail, false);
  assert.equal(slack.parameters.channelId.value, '');
  assert.deepEqual(slack.parameters.otherOptions, { unfurl_links: false, unfurl_media: false, link_names: false });
  assert.doesNotMatch(JSON.stringify(workflow), /[?&]token=|apify_api_|workers\.dev|remoteBoards/);
  for (const text of ['careers.example', '$0.002', '$0.01', 'watchlistName']) assert.ok(note.parameters.content.includes(text));
});

test('unchanged demo prepares the fictional two-job input, skips Slack and never reads or writes history', () => {
  const request = plan();
  assert.deepEqual(request.actorInput, {
    searchIndex: false, companyBoards: [], liveCompanyDomains: ['careers.example'],
    titleKeywords: ['engineer'], maxJobsPerCompany: 2, maxJobs: 2,
  });
  const rows = [
    { title: 'Platform Engineer', location: 'London, United Kingdom' },
    { title: 'Senior Data Engineer', location: 'Remote - United States' },
  ].map(r => ({ ...r, synthetic: true, domain: 'careers.example', source: 'sample', sourceType: 'sample' }));
  const sample = check(request, rows);
  assert.equal(sample.preview.length, 2);
  assert.equal(sample.hasMatches, false);
  assert.equal(sample.slackText, '');
  for (const body of [[], [stripe, rows[1]], rows.slice(0, 1), [rows[0], { ...rows[1], synthetic: false }]]) {
    assert.throws(() => check(request, body), /Unexpected job results/);
  }
  assert.throws(() => check(index(), rows, {}));
});

test('index search sends filters, prior IDs and an optional named watchlist before charging', () => {
  const state = { seenJobIds: [linear.id] };
  assert.deepEqual(index().actorInput, {
    searchIndex: true, companyBoards: [], companyDomains: ['stripe.com', 'linear.app', 'anthropic.com'],
    maxJobsPerCompany: 2, maxJobs: 5, titleKeywords: ['engineer'], salaryMatch: 'floor', excludeJobIds: [],
  });
  const settings = { companyDomains: [' WWW.Stripe.COM ', 'stripe.com'], titleKeywords: [' engineer '],
    minSalaryUsd: 150000, watchlistName: 'team-engineering' };
  const request = index(settings, state);
  assert.deepEqual(request.actorInput, { ...index().actorInput, companyDomains: ['stripe.com'],
    minSalaryUsd: 150000, watchlistName: 'team-engineering', excludeJobIds: [linear.id] });
  const result = check(request, [stripe], state);
  assert.equal(result.hasMatches, true);
  assert.match(result.slackText, /\$150,000–\$180,000 USD\/year/);
  assert.ok(result.slackText.includes('<' + stripe.url + '|Posting>'));
  const again = index(settings, state);
  assert.deepEqual(again.actorInput.excludeJobIds, [linear.id, stripe.id]);
  assert.throws(() => check(again, [stripe], state));
  assert.equal(check(again, [], state, 200).hasMatches, false);
});

test('bad modes, settings, history or limits stop before the paid request', () => {
  for (const options of [
    { mode: 'live' }, { liveCompanyDomains: ['stripe.com'] }, { companyBoards: ['ashby:linear'] },
    { companyDomains: ['careers.example'] }, { companyDomains: [] }, { companyDomains: ['https://stripe.com'] },
    { maxJobs: 6 }, { maxJobs: '2' }, { maxJobs: 1.5 }, { maxJobsPerCompany: 0 }, { maxJobsPerCompany: 6 },
    { titleKeywords: [''] }, { titleKeywords: [] }, { titleKeywords: ['engineer', 4] }, { minSalaryUsd: '150000' },
    { minSalaryUsd: 999 }, { watchlistName: 'name--bad' }, { salaryMatch: 'overlap' },
  ]) assert.throws(() => index(options));
  for (const seenJobIds of [null, ['bad-id'], Array(5001).fill(stripe.id)]) {
    assert.throws(() => index({}, { seenJobIds }));
  }
  assert.throws(() => plan({ mode: 'index' }, {}, [{}, {}]));
});

test('whole title phrases and literal punctuation match, embedded letters and salary ceilings alone do not', () => {
  const request = index({ titleKeywords: ['AI', 'data engineer', 'C++'], minSalaryUsd: 150000 });
  for (const title of ['AI/ML', 'Sr. DATA  Engineer', 'C++ Developer']) {
    assert.equal(check(request, [{ ...stripe, title }], {}).matchCount, 1);
  }
  for (const title of ['Email Developer', 'ÉAI', 'AI2', 'Data Engineering', 'C Developer']) {
    assert.throws(() => check(request, [{ ...stripe, title }], {}));
  }
  for (const salaryMinUsd of [130000, 0, null, undefined, '150000', true, NaN, Infinity, 190000]) {
    assert.throws(() => check(index({ minSalaryUsd: 150000 }), [{ ...stripe, salaryMinUsd }], {}));
  }
  assert.throws(() => check(index(), [{ ...stripe, salaryMinUsd: 0 }], {}));
  assert.match(check(index(), [{ ...stripe, salaryMinUsd: null }], {}).slackText, /up to \$180,000/);
  assert.match(check(index(), [{ ...stripe, salaryMinUsd: null, salaryMaxUsd: null }], {}).slackText, /Pay unknown/);
});

test('malformed, foreign, duplicate or over-limit rows never advance history, even after a good row', () => {
  const state = {};
  const request = index();
  for (const body of [
    [stripe, null], [stripe, stripe], [stripe, { ...stripe, id: greenhouse(123).id }], { error: 'private' }, [greenhouse(1), greenhouse(2), greenhouse(3)],
    [stripe, linear, greenhouse(1), greenhouse(2), greenhouse(3), greenhouse(4)],
    ...[{ id: 'bad' }, { synthetic: true }, { domain: 'other.org' }, { source: 'lever' }, { indexId: 'wrong' },
      { title: [] }, { location: null }, { salaryMaxUsd: '180000' }, { url: null }, { url: stripe.url },
      { url: 'javascript:alert(1)' }, { url: linear.url + '|<!here>>' }, { url: linear.url.replace('.com/', '.com@evil.example/') }].map(change => [stripe, { ...linear, ...change }]),
  ]) assert.throws(() => check(request, body, state), /Unexpected job results/);
  assert.throws(() => check(request, [stripe], state, 500));
  assert.deepEqual(state, {});
});

test('only exact provider paths or the known Stripe posting path can be linked, text cannot inject Slack commands', () => {
  const euGreenhouse = row('greenhouse:eonio', 'eon.io', '4123456101',
    'https://job-boards.eu.greenhouse.io/eonio/jobs/4123456101');
  const lever = row('lever:example', 'other.org', 'abc-123', 'https://jobs.lever.co/example/abc-123');
  const request = index({ companyDomains: [...index().actorInput.companyDomains, euGreenhouse.domain, lever.domain] });
  for (const r of [linear, stripe, greenhouse(123), euGreenhouse, lever]) {
    const out = check(request, [r], {});
    assert.equal(out.matchCount, 1);
    assert.ok(out.slackText.includes('<' + r.url + '|Posting>'));
  }
  for (const url of [
    'https://boards.eu.greenhouse.io/eonio/jobs/4123456101',
    'https://job-boards.eu.greenhouse.io/other/jobs/4123456101',
  ]) {
    const out = check(request, [{ ...euGreenhouse, url }], {});
    assert.ok(out.slackText.includes('See Apify ID `' + euGreenhouse.id + '`'));
    assert.doesNotMatch(out.slackText, /[<>]|https?:/);
  }
  const noise = '` <!channel> <@U12345> @here #general | *bold* https://evil.example/path\n\u202e';
  for (const url of [
    'https://evil.example/' + ashbyId, linear.url.replace('linear/', 'another/'),
    linear.url + '?token=secret', linear.url + '#fragment', linear.url + '-wrong-id',
    linear.url.replace('https:', 'http:'),
  ]) {
    const result = check(request, [{ ...linear, title: 'Engineer ' + noise, location: noise, url, applyUrl: stripe.url }], {});
    assert.ok(result.slackText.includes(linear.id));
    assert.doesNotMatch(result.slackText, /[<>@#|*!\u202e]|https?:|evil\.example|secret|javascript:/);
    assert.equal(result.slackText.split('\n').length, 2);
  }
});

test('all five alerts fit one Slack message and only the last 5,000 IDs remain', () => {
  const state = { seenJobIds: Array.from({ length: 5000 }, (_, i) => 'lever_' + i.toString(16).padStart(16, '0')) };
  const rows = [stripe, linear, greenhouse(1), greenhouse(2), greenhouse(3)]
    .map(r => ({ ...r, title: 'Engineer ' + 'X'.repeat(900), location: 'Paris '.repeat(300) }));
  const result = check(index({ maxJobsPerCompany: 3 }, state), rows, state);
  assert.equal(result.matchCount, 5);
  assert.ok(result.slackText.length < 4000);
  for (const r of rows) assert.ok(result.slackText.includes(r.url));
  assert.equal(state.seenJobIds.length, 5000);
  assert.equal(state.seenJobIds[0], 'lever_0000000000000005');
});
