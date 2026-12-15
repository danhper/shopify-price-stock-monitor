import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Evaluate only the template code and expressions against local fixtures.
// No n8n runtime, network requests, credentials or outbound deliveries are used.
const workflow = JSON.parse(readFileSync(new URL('ats-hiring-signals-alerts.json', import.meta.url), 'utf8'));
const [note, trigger, prepare, http, verify] = workflow.nodes;

function evaluate(source, globals) {
  return structuredClone(runInNewContext(source, globals, {
    timeout: 800, contextCodeGeneration: { strings: false, wasm: false },
  }));
}
function expression(code, json) {
  return evaluate(/^=\{\{ (.*) \}\}$/.exec(code)[1], { $json: json });
}
function execute(node, inputs, extras = {}, code = node.parameters.jsCode) {
  assert.equal(node.parameters.mode, 'runOnceForAllItems');
  const result = evaluate('(function(){\n' + code + '\n})()', {
    $input: { all: () => inputs.map(json => ({ json })) },
    $getWorkflowStaticData: () => {
      assert.fail('Fictional demo must never read or write static alert history');
    },
    ...extras,
  });
  assert.equal(result.length, 1);
  return result[0].json;
}
function plan(options, inputs = [{}]) {
  // Simulate editing the options block in Prepare fictional demo or passing manual input.
  const patch = options === undefined ? '' : 'Object.assign(options, ' + JSON.stringify(options) + ');';
  const code = prepare.parameters.jsCode.replace('\n};', '\n};\n' + patch);
  const result = execute(prepare, inputs, {}, code);
  assert.deepEqual(JSON.parse(expression(http.parameters.jsonBody, result)), result.actorInput);
  return result;
}
function check(request, body, statusCode = 201) {
  return execute(verify, [{ statusCode, body }], {
    $: name => {
      assert.equal(name, prepare.name);
      return { first: () => ({ json: request }) };
    },
  });
}

function sampleRow(externalId, title, location) {
  const url = 'https://careers.example/jobs/' + externalId;
  const digest = createHash('sha256').update('sample:' + externalId + ':' + url).digest('hex');
  return {
    id: 'sample_' + digest.slice(0, 16),
    externalId,
    source: 'sample',
    sourceType: 'sample',
    sourceBoard: 'sample:careers.example',
    synthetic: true,
    domain: 'careers.example',
    company: 'Example Employer (fictional)',
    title,
    location,
    url,
  };
}
const platformRow = sampleRow('platform', 'Platform Engineer', 'London, United Kingdom');
const dataRow = sampleRow('data', 'Senior Data Engineer', 'Remote - United States');
const designRow = sampleRow('design', 'Product Designer', 'Toronto, Canada');

test('inactive manual-only template has no schedule, webhook, Slack or email nodes and caps the demo call', () => {
  assert.equal(workflow.active, false);
  assert.deepEqual(workflow.pinData, {});
  assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
  assert.equal(workflow.settings.saveDataErrorExecution, 'none');
  assert.equal(workflow.settings.saveExecutionProgress, false);
  assert.equal(workflow.settings.saveManualExecutions, false);
  assert.deepEqual(workflow.nodes.map(node => node.type.split('.').pop()),
    ['stickyNote', 'manualTrigger', 'code', 'httpRequest', 'code']);
  assert.equal(new Set(workflow.nodes.map(n => n.id)).size, workflow.nodes.length);
  assert.deepEqual(trigger.parameters, {});
  assert.deepEqual(workflow.connections, {
    [trigger.name]: { main: [[{ node: prepare.name, type: 'main', index: 0 }]] },
    [prepare.name]: { main: [[{ node: http.name, type: 'main', index: 0 }]] },
    [http.name]: { main: [[{ node: verify.name, type: 'main', index: 0 }]] },
  });
  const p = http.parameters;
  assert.equal(p.url, 'https://api.apify.com/v2/actors/danhper~ats-remote-jobs-engine/run-sync-get-dataset-items');
  assert.equal(p.method, 'POST');
  assert.equal(p.authentication, 'genericCredentialType');
  assert.equal(p.genericAuthType, 'httpHeaderAuth');
  assert.ok(p.sendQuery && p.sendBody && p.specifyBody === 'json');
  assert.deepEqual(p.options.response.response, {
    fullResponse: true, neverError: true, responseFormat: 'json',
  });
  assert.equal(p.options.redirect.redirect.followRedirects, false);
  assert.equal(http.retryOnFail, false);
  const params = p.queryParameters.parameters;
  assert.deepEqual(Object.fromEntries(params.map(({ name, value }) => [name, value])), {
    timeout: '120',
    restartOnError: 'false',
    maxTotalChargeUsd: '0.01',
    format: 'json',
    fields: 'id,externalId,source,sourceType,sourceBoard,synthetic,domain,company,title,location,url',
  });
  const serialized = JSON.stringify(workflow);
  assert.doesNotMatch(serialized, /[?&]token=|apify_api_|\$env\b|process\.env|workers\.dev|remoteBoards|n8n-nodes-base\.(?:scheduleTrigger|webhook|slack|emailSend|gmail)/i);
  const emails = note.parameters.content.match(/[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi);
  assert.deepEqual(emails, ['contact@signalbeam.dev']);
  for (const text of ['careers.example', 'paused', '/api/links?domain=stripe.com', 'find_careers_pages', 'inactive']) {
    assert.ok(note.parameters.content.includes(text), text);
  }
});

test('unchanged demo prepares careers.example with searchIndex and authorizedSources false and verifies synthetic rows', () => {
  const request = plan();
  assert.deepEqual(request, {
    demo: true,
    actorInput: {
      searchIndex: false,
      authorizedSources: false,
      companyBoards: [],
      liveCompanyDomains: ['careers.example'],
      titleKeywords: ['engineer'],
      maxJobsPerCompany: 2,
      maxJobs: 2,
    },
  });
  const out = check(request, [platformRow, dataRow]);
  assert.deepEqual(out, {
    demo: true,
    synthetic: true,
    domain: 'careers.example',
    jobCount: 2,
    chargedJobEvents: 0,
    preview: [
      {
        domain: 'careers.example',
        synthetic: true,
        externalId: 'platform',
        title: 'Platform Engineer',
        location: 'London, United Kingdom',
        url: 'https://careers.example/jobs/platform',
      },
      {
        domain: 'careers.example',
        synthetic: true,
        externalId: 'data',
        title: 'Senior Data Engineer',
        location: 'Remote - United States',
        url: 'https://careers.example/jobs/data',
      },
    ],
  });
});

test('demo filter variations match whole Unicode words on careers.example within the three-row fictional catalog', () => {
  const london = plan({ titleKeywords: [' Engineer '], locations: [' London ', 'london'], maxJobs: 2 });
  assert.deepEqual(london.actorInput.locations, ['London']);
  const one = check(london, [platformRow], 200);
  assert.equal(one.jobCount, 1);
  assert.equal(one.preview[0].externalId, 'platform');

  const allThree = plan({ titleKeywords: [], maxJobsPerCompany: 3, maxJobs: 3 });
  assert.equal(check(allThree, [platformRow, dataRow, designRow]).jobCount, 3);

  const none = plan({ titleKeywords: ['accountant'] });
  assert.deepEqual(check(none, []).preview, []);

  const phrase = plan({ titleKeywords: ['DATA  engineer'], maxJobs: 2 });
  assert.equal(check(phrase, [dataRow]).jobCount, 1);
  for (const nonMatch of ['engineering', 'Éengineer', 'engineer2', 'C++']) {
    const req = plan({ titleKeywords: [nonMatch] });
    assert.deepEqual(check(req, []).preview, []);
    assert.throws(() => check(req, [platformRow]), /Unexpected demo results/);
  }
});

test('stale index or live modes, authorizedSources, real or unapproved domains and invalid caps fail before HTTP', () => {
  const rejected = [
    { mode: 'index' },
    { mode: 'live' },
    { mode: 'direct' },
    { searchIndex: true },
    { authorizedSources: true },
    { authorizedSources: 'false' },
    { searchIndex: 'false' },
    { companyDomains: ['stripe.com'] },
    { companyBoards: ['ashby:linear'] },
    { companyBoards: ['smartrecruiters:Visa'] },
    { watchlistName: 'team-engineering' },
    { skipEmployersFor14Days: true },
    { newWithinDays: 7 },
    { postedAtLeastDaysAgo: 14 },
    { minSalaryUsd: 150000 },
    { salaryMatch: 'floor' },
    { excludeJobIds: [platformRow.id] },
    { liveCompanyDomains: [] },
    { liveCompanyDomains: ['stripe.com'] },
    { liveCompanyDomains: ['allbirds.com'] },
    { liveCompanyDomains: ['smartrecruiters.com'] },
    { liveCompanyDomains: ['careers.smartrecruiters.com'] },
    { liveCompanyDomains: ['signalbeam.dev'] },
    { liveCompanyDomains: ['sub.careers.example'] },
    { liveCompanyDomains: ['https://careers.example'] },
    { liveCompanyDomains: ['careers.example', 'stripe.com'] },
    { maxJobs: 0 },
    { maxJobs: 4 },
    { maxJobs: '2' },
    { maxJobsPerCompany: 0 },
    { maxJobsPerCompany: 3, maxJobs: 2 },
    { titleKeywords: [''] },
    { titleKeywords: [42] },
    { locations: ['   '] },
  ];
  for (const bad of rejected) {
    assert.throws(() => plan(bad), JSON.stringify(bad));
    assert.throws(() => plan(undefined, [bad]), 'incoming ' + JSON.stringify(bad));
  }
  assert.throws(() => plan(undefined, []));
  assert.throws(() => plan(undefined, [{}, {}]));
  assert.throws(() => plan(undefined, [null]));
  assert.throws(() => plan(undefined, [['careers.example']]));
});

test('real ATS rows, tampered plans, untrusted fields and HTTP errors are rejected without echoing raw error bodies', () => {
  const request = plan();
  const realStripe = {
    id: 'greenhouse_0123456789abcdef',
    externalId: '6042172',
    source: 'greenhouse',
    sourceType: 'ats',
    sourceBoard: 'greenhouse:stripe',
    domain: 'stripe.com',
    title: 'Platform Engineer',
    location: 'London, United Kingdom',
    url: 'https://stripe.com/jobs/search?gh_jid=6042172',
  };
  for (const body of [
    [],
    [platformRow],
    [dataRow, platformRow],
    [realStripe, dataRow],
    [platformRow, { ...dataRow, synthetic: false }],
    [platformRow, { ...dataRow, synthetic: undefined }],
    [platformRow, { ...dataRow, domain: 'stripe.com' }],
    [platformRow, { ...dataRow, source: 'greenhouse' }],
    [platformRow, { ...dataRow, sourceType: 'ats' }],
    [platformRow, { ...dataRow, sourceBoard: 'greenhouse:stripe' }],
    [platformRow, { ...dataRow, company: 'Stripe' }],
    [platformRow, { ...dataRow, externalId: 'wrong' }],
    [platformRow, { ...dataRow, url: 'https://evil.example/jobs/data' }],
    [platformRow, { ...dataRow, id: 'greenhouse_0123456789abcdef' }],
    [platformRow, { ...dataRow, id: platformRow.id }],
    { error: 'private-upstream-token-leak' },
  ]) {
    assert.throws(() => check(request, body), /Unexpected demo results/);
  }
  for (const status of [400, 401, 403, 429, 500, 503]) {
    assert.throws(
      () => check(request, { error: 'private-secret-in-error' }, status),
      err => !/private-secret-in-error/.test(err.message) && /Unexpected demo results/.test(err.message),
    );
  }
  for (const tampered of [
    { ...request, demo: false },
    { ...request, actorInput: { ...request.actorInput, searchIndex: true } },
    { ...request, actorInput: { ...request.actorInput, authorizedSources: true } },
    { ...request, actorInput: { ...request.actorInput, liveCompanyDomains: ['stripe.com'] } },
    { ...request, actorInput: { ...request.actorInput, companyBoards: ['ashby:linear'] } },
  ]) {
    assert.throws(() => check(tampered, [platformRow, dataRow]), /Unexpected demo results/);
  }

  // Extra untrusted properties on an otherwise valid synthetic row never enter preview output.
  const noisy = check(request, [
    { ...platformRow, summary: '<!channel> https://evil.example', applyUrl: 'javascript:alert(1)' },
    dataRow,
  ]);
  assert.doesNotMatch(JSON.stringify(noisy), /evil\.example|channel|javascript:/);
});
