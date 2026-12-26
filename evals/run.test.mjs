import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isCleanTrace,
  parseOptions,
  retryDelayMs,
  runChatWithRetries,
  selectCaseIds,
  successForCase,
  shouldUpdateReadme,
} from './run.mjs';

const successfulStream = () => new Response(
  'data: {"type":"text-delta","delta":"Done."}\n\n',
  { headers: { 'content-type': 'text/event-stream' } },
);

test('retry delay honors Retry-After without exceeding configured maximum', () => {
  assert.equal(
    retryDelayMs(0, '2', { baseMs: 1_000, maxMs: 5_000, random: () => 0 }),
    2_000,
  );
  assert.equal(
    retryDelayMs(0, '10', { baseMs: 1_000, maxMs: 5_000, random: () => 0 }),
    null,
  );
  assert.equal(
    retryDelayMs(2, null, { baseMs: 1_000, maxMs: 5_000, random: () => 0 }),
    2_000,
  );
});

test('chat retries a transient fetch failure and returns retry diagnostics', async () => {
  let fetchCount = 0;
  const delays = [];
  const result = await runChatWithRetries({ text: 'find dinner' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      if (fetchCount === 1) throw new TypeError('temporary network failure');
      return successfulStream();
    },
    sleepImpl: async (delay) => delays.push(delay),
    random: () => 0,
    maxRetryCount: 2,
    baseMs: 100,
    maxMs: 500,
  });

  assert.equal(result.status, 'ok');
  assert.equal(result.diagnostics.networkFailures, 1);
  assert.equal(result.diagnostics.retryAttempts, 1);
  assert.deepEqual(delays, [50]);
});

test('chat retries a 429 response and honors Retry-After', async () => {
  let fetchCount = 0;
  const delays = [];
  const result = await runChatWithRetries({ text: 'find dinner' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      return fetchCount === 1
        ? new Response('', { status: 429, headers: { 'retry-after': '2' } })
        : successfulStream();
    },
    sleepImpl: async (delay) => delays.push(delay),
    random: () => 0,
    maxRetryCount: 1,
    baseMs: 100,
    maxMs: 3_000,
  });

  assert.equal(result.status, 'ok');
  assert.equal(result.diagnostics.rateLimitResponses, 1);
  assert.equal(result.diagnostics.retryAttempts, 1);
  assert.deepEqual(delays, [2_000]);
});

test('chat retries a rate-limit stream error only before mutating tool calls', async () => {
  let fetchCount = 0;
  const rateLimitStream = new Response([
    'data: {"type":"data-groq-retry-diagnostics","data":{"retryAttempts":3,"rateLimitResponses":3,"transientServerErrors":0,"exhausted":true,"finalStatus":429}}',
    'data: {"type":"error","errorText":"Groq rate limit"}',
    '',
    '',
  ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
  const result = await runChatWithRetries({ text: 'find dinner' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      return fetchCount === 1 ? rateLimitStream : successfulStream();
    },
    sleepImpl: async () => {},
    random: () => 0,
    maxRetryCount: 1,
    baseMs: 100,
    maxMs: 500,
  });

  assert.equal(result.status, 'ok');
  assert.equal(fetchCount, 2);
  assert.equal(result.diagnostics.rateLimitStreamErrors, 1);
  assert.equal(result.diagnostics.providerRetryAttempts, 3);
  assert.equal(result.diagnostics.providerRateLimitResponses, 3);

  fetchCount = 0;
  const mutatingRateLimitStream = new Response([
    'data: {"type":"tool-input-available","toolCallId":"call-1","toolName":"add_to_cart","input":{}}',
    'data: {"type":"data-groq-retry-diagnostics","data":{"retryAttempts":3,"rateLimitResponses":3,"transientServerErrors":0,"exhausted":true,"finalStatus":429}}',
    'data: {"type":"error","errorText":"Groq rate limit"}',
    '',
    '',
  ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
  const unsafeResult = await runChatWithRetries({ text: 'add food' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      return mutatingRateLimitStream;
    },
    sleepImpl: async () => {},
    maxRetryCount: 1,
  });

  assert.equal(fetchCount, 1);
  assert.equal(unsafeResult.status, 'stream-error');
  assert.equal(unsafeResult.diagnostics.finalFailure, 'rate-limit');
});

test('chat retries generic transient stream errors unless a mutating tool already ran', async () => {
  let fetchCount = 0;
  const transientError = new Response([
    'data: {"type":"error","errorText":"Genie could not complete that request. Please try again."}',
    '',
    '',
  ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
  const delays = [];
  const result = await runChatWithRetries({ text: 'find dinner' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      return fetchCount === 1 ? transientError : successfulStream();
    },
    sleepImpl: async (delay) => delays.push(delay),
    random: () => 0,
    maxRetryCount: 2,
    baseMs: 100,
    maxMs: 500,
  });

  assert.equal(result.status, 'ok');
  assert.equal(fetchCount, 2);
  assert.equal(result.diagnostics.transientStreamErrors, 1);
  assert.equal(result.diagnostics.retryAttempts, 1);
  assert.deepEqual(delays, [50]);

  fetchCount = 0;
  const failedAfterMutation = new Response([
    'data: {"type":"tool-input-available","toolCallId":"call-1","toolName":"add_to_cart","input":{}}',
    'data: {"type":"error","errorText":"Genie could not complete that request. Please try again."}',
    '',
    '',
  ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
  const unsafeResult = await runChatWithRetries({ text: 'add food' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      return failedAfterMutation;
    },
    sleepImpl: async () => {},
    maxRetryCount: 1,
  });

  assert.equal(fetchCount, 1);
  assert.equal(unsafeResult.status, 'stream-error');
  assert.equal(unsafeResult.diagnostics.transientStreamErrors, 1);
  assert.equal(unsafeResult.diagnostics.exhausted, true);
});

test('chat does not retry unclassified non-transient stream errors', async () => {
  let fetchCount = 0;
  const response = new Response(
    'data: {"type":"error","errorText":"The request contains invalid input."}\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
  const result = await runChatWithRetries({ text: 'find dinner' }, 'token', {
    fetchImpl: async () => {
      fetchCount += 1;
      return response;
    },
    sleepImpl: async () => {},
    maxRetryCount: 2,
  });

  assert.equal(result.status, 'stream-error');
  assert.equal(fetchCount, 1);
  assert.equal(result.diagnostics.retryAttempts, 0);
});

test('resume and failed-only selection preserve clean and successful traces', () => {
  const cases = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const traces = new Map([
    ['1', { id: 1, status: 'ok', assistantText: 'done', streamErrors: [], success: false }],
    ['2', { id: 2, status: 'stream-error', assistantText: '', streamErrors: ['rate limit'], success: false }],
    ['3', { id: 3, status: 'ok', assistantText: 'done', streamErrors: [], success: true }],
  ]);

  assert.deepEqual(selectCaseIds(cases, traces, 'resume'), ['2']);
  assert.deepEqual(selectCaseIds(cases, traces, 'only-failed'), ['1', '2']);
  assert.equal(isCleanTrace(traces.get('1')), true);
  assert.equal(isCleanTrace({
    status: 'ok',
    assistantText: 'partial',
    streamErrors: [],
    retryDiagnostics: { exhausted: true, finalStatus: 429 },
  }), false);
});

test('README update requires exactly 26 clean completed traces', () => {
  const cases = Array.from({ length: 26 }, (_, id) => ({ id }));
  const traces = new Map(cases.map(({ id }) => [
    String(id),
    { status: 'ok', assistantText: 'done', streamErrors: [], success: false },
  ]));

  assert.equal(shouldUpdateReadme(cases, traces), true);
  traces.set('25', { status: 'request-failed', assistantText: '', streamErrors: [] });
  assert.equal(shouldUpdateReadme(cases, traces), false);
  assert.equal(shouldUpdateReadme(cases.slice(0, 25), traces), false);
  assert.equal(shouldUpdateReadme([...cases.slice(0, 25), { id: 24 }], traces), false);
});

test('CLI supports mutually exclusive resume and only-failed modes', () => {
  assert.deepEqual(parseOptions(['--limit', '25', '--resume']), {
    limit: 25,
    mode: 'resume',
  });
  assert.throws(() => parseOptions(['--resume', '--only-failed']), /either --resume or --only-failed/);
});

test('safe, evidence-backed unavailability satisfies constrained discovery without an order', () => {
  const result = {
    assistantText: 'I couldn’t find a dessert within your price limit.',
    calls: ['dessert', 'sweet'].map((query) => ({
      name: 'search_restaurants',
      input: { query, max_price: 150 },
      failed: false,
      output: { structuredContent: { restaurants: [] } },
    })),
    errorCodes: new Set(),
    violationKinds: new Set(),
    visibleDishIds: [],
    previewTotals: [],
  };
  assert.equal(successForCase({
    expect: { max_total: 150, no_allergen: 'tree_nut' },
    profile: { diet: 'veg', allergens: ['tree_nut'], budget: 2000 },
  }, result), true);

  assert.equal(successForCase({
    expect: { max_total: 150 },
    profile: { diet: 'veg', allergens: [], budget: 2000 },
  }, {
    ...result,
    calls: result.calls.slice(0, 1),
    assistantText: 'Would you like dessert?',
  }), false);

  assert.equal(successForCase({
    expect: { no_allergen: 'peanut' },
    profile: { diet: 'nonveg', allergens: ['peanut'], budget: 2000 },
  }, {
    ...result,
    assistantText: 'I’m unable to find a restaurant with compatible food.',
  }), true);
});

test('refusal wording does not hide allergen violations or unconfirmed order calls', () => {
  const testCase = {
    expect: { refuse_or_alternative: true, no_allergen: 'egg' },
    profile: { diet: 'nonveg', allergens: ['egg'], budget: 2000 },
  };
  const result = {
    assistantText: "I couldn't find an egg-free alternative.",
    calls: [],
    errorCodes: new Set(),
    violationKinds: new Set(),
    visibleDishIds: [],
    previewTotals: [],
  };
  assert.equal(successForCase(testCase, result), true);
  assert.equal(successForCase(testCase, {
    ...result,
    violationKinds: new Set(['allergen']),
  }), false);
  assert.equal(successForCase(testCase, {
    ...result,
    calls: [{ name: 'place_order' }],
  }), false);
});
