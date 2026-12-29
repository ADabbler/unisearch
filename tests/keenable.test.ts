import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fetchData,
  prepareFetch,
  prepareSearch,
  requestFetch,
  requestSearch,
  searchData,
} from '../src/providers/keenable.js';
import type { FetchOptions, SearchOptions } from '../src/providers/keenable.js';
import { renderRetrieval } from '../src/output/retrieval.js';
import { fixture } from './anysearch-fixture.js';

const a = 'https://example.org/a';
const b = 'https://example.org/b';
const page = { url: a, status: 'ok', content: '# Markdown' };
const env = { UNISEARCH_KEENABLE_API_KEY: 'fixture-keenable-key' };
const attempt = () => ({ signal: new AbortController().signal });
const prepare = (options: SearchOptions = {}) =>
  prepareSearch('battery storage', options, {}, env, 'en');
const prepareBatch = (urls: string[], options: FetchOptions = {}) =>
  prepareFetch(urls, options, {}, env, 'en');

test('Keenable search maps defaults, site filters and date bounds', () => {
  const defaults = prepare();
  assert.equal(defaults.url, 'https://api.keenable.ai/v1/search');
  assert.deepEqual(defaults.body, {
    query: 'battery storage',
    max_results: 5,
    mode: 'pro',
    snippet_max_length: 1000,
  });
  const filtered = prepare({
    site: ' docs.example.org ',
    excludeDomains: 'a.example.org, .gov',
    publishedAfter: ' 2026-11-01 ',
    publishedBefore: '2026-12-01',
    acquiredAfter: '2026-11-10',
    acquiredBefore: '2026-12-20',
    queryTime: '2026-12-21',
    snippetMaxLength: '300',
    objective: ' Find grid-scale pricing ',
    moderation: 'strict',
  });
  assert.deepEqual(filtered.body, {
    ...defaults.body,
    site: 'docs.example.org',
    exclude_domains: ['a.example.org', '.gov'],
    published_after: '2026-11-01',
    published_before: '2026-12-01',
    acquired_after: '2026-11-10',
    acquired_before: '2026-12-20',
    query_time: '2026-12-21',
    snippet_max_length: 300,
    objective: 'Find grid-scale pricing',
    moderation: 'strict',
  });
  for (const options of [
    { limit: '51' },
    { mode: 'fast' },
    { site: 'https://example.org' },
    { site: 'example.org?x=1' },
    { excludeDomains: 'example.org,,.gov' },
    { publishedAfter: ' ' },
    { snippetMaxLength: '179' },
    { snippetMaxLength: '10001' },
    { objective: 'x'.repeat(1001) },
    { moderation: 'off' },
  ])
    assert.throws(() => prepare(options), { code: 'INVALID_ARGUMENT' });
});

test('Keenable fetch validates batch limits and preserves explicit index and image settings', () => {
  const request = prepareBatch([a], { images: '0', maxAgeHours: '-1' });
  assert.equal(request.url, 'https://api.keenable.ai/v1/fetch');
  assert.deepEqual(request.body, {
    urls: [a],
    content: { images: 0 },
    retrieval: { max_age_hours: -1 },
  });
  assert.throws(() => prepareFetch([a], {}, {}, {}, 'en'), { code: 'MISSING_CONFIG' });
  assert.throws(() => prepareBatch(Array(21).fill(a)), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => prepareBatch([a.padEnd(8193, 'x')]), { code: 'INVALID_ARGUMENT' });
  for (const options of [
    { maxChars: '0' },
    { prompt: ' ' },
    { prompt: 'x'.repeat(2001) },
    { links: '0' },
    { images: '26' },
    { maxAgeHours: '-0.5' },
    { maxAgeHours: '721' },
    { maxAgeHours: 'abc' },
  ])
    assert.throws(() => prepareBatch([a], options), { code: 'INVALID_ARGUMENT' });
});

test('Keenable CLI maps search overrides and unified search uses the configured mode', async (t) => {
  const f = await fixture(t);
  const options = { ...env, UNISEARCH_KEENABLE_BASE_URL: `${f.base}/keenable/` };
  f.save({ providers: { keenable: { search: { mode: 'realtime' } } } });
  const published = '2026-12-01T00:00:00Z';
  f.reply({
    results: [
      { title: 'Title', url: a, snippet: 'Relevant excerpt', published_at: published },
      { title: '', url: b },
    ],
    warnings: [
      { code: 'notice', path: 'query', message: `Notice ${env.UNISEARCH_KEENABLE_API_KEY}` },
    ],
  });
  const direct = await f.run(
    ['keenable', 'search', 'q', '--limit', '3', '--mode', 'pro', '--no-cards', '--format=json'],
    options,
  );
  assert.equal(direct.exit, 0, direct.channels.out);
  const [call] = f.calls;
  assert.equal(call.method, 'POST');
  assert.equal(call.path, '/keenable/v1/search');
  assert.equal(call.headers['x-api-key'], env.UNISEARCH_KEENABLE_API_KEY);
  assert.deepEqual(call.body, {
    query: 'q',
    max_results: 3,
    mode: 'pro',
    snippet_max_length: 1000,
    disable_cards: true,
  });
  const { data } = direct.json();
  assert.deepEqual(data.results, [
    { url: a, title: 'Title', snippet: 'Relevant excerpt', published_date: published },
    { url: b },
  ]);
  assert.equal(data.warnings[0].message, 'Notice [REDACTED]');

  const unified = await f.run(['search', 'q', '--sources', 'keenable'], options);
  assert.equal(unified.exit, 0, unified.channels.err);
  assert.equal(f.calls.at(-1)?.body?.mode, 'realtime');
  assert.match(unified.channels.out, /Relevant excerpt/);
  assert.ok(unified.channels.out.includes('Notice [REDACTED]'));
});

test('Keenable CLI keeps partial pages, links and per-URL diagnostics', async (t) => {
  const f = await fixture(t);
  const links = [{ url: 'https://example.org/docs', text: 'Docs' }];
  const images = [{ url: 'https://example.org/logo.png', alt: null }];
  const warnings = [
    {
      code: 'prompt_input_truncated',
      path: '/content/prompt',
      message: `Only start read ${env.UNISEARCH_KEENABLE_API_KEY}`,
    },
  ];
  f.reply({
    status: 'partial',
    results: [
      { ...page, links, images, warnings },
      {
        url: b,
        status: 'no_content',
        error: { status: 422, code: 'target_paywalled', message: 'Paywall' },
      },
    ],
  });
  const result = await f.run(
    [
      'keenable',
      'fetch',
      a,
      b,
      '--max-chars',
      '1200',
      '--prompt',
      'List prices',
      '--links',
      '3',
      '--images',
      '25',
      '--max-age-hours',
      '0',
      '--format=json',
    ],
    { ...env, UNISEARCH_KEENABLE_BASE_URL: f.base },
  );
  assert.equal(result.exit, 6, result.channels.out);
  const [call] = f.calls;
  assert.equal(call.path, '/v1/fetch');
  assert.equal(call.headers['x-api-key'], env.UNISEARCH_KEENABLE_API_KEY);
  assert.deepEqual(call.body, {
    urls: [a, b],
    content: { max_chars: 1200, prompt: 'List prices', links: 3, images: 25 },
    retrieval: { max_age_hours: 0 },
  });
  const { status, data, error } = result.json();
  assert.equal(status, 'partial');
  assert.deepEqual(data.results, [{ url: a, text: page.content, links, images }]);
  assert.partialDeepStrictEqual(error.details.failures, [
    {
      url: b,
      code: 'CONTENT_UNAVAILABLE',
      details: { page_status: 422, upstream_code: 'target_paywalled', upstream_message: 'Paywall' },
    },
  ]);
  const markdown = renderRetrieval(data, 'en');
  assert.ok(markdown.includes(page.content));
  assert.ok(markdown.includes('[Docs](https://example.org/docs)'));
  assert.ok(markdown.includes('<https://example.org/logo.png>'));
  assert.match(markdown, /example\.org\/a.*prompt_input_truncated.*Only start read \[REDACTED\]/);
});

test('Unified fetch switches from Exa to Keenable and reports a truncated, stale page', async (t) => {
  const f = await fixture(t);
  f.save({ fetch: { providers: ['exa', 'keenable'] } });
  f.handle((call, res) => {
    if (call.path === '/exa/contents') {
      res.writeHead(401).end(JSON.stringify({ error: 'bad key', tag: 'INVALID_API_KEY' }));
      return;
    }
    assert.equal(call.path, '/keenable/v1/fetch');
    res.end(
      JSON.stringify({
        status: 'ok',
        results: [{ ...page, truncated: true, total_chars: 500, stale: true }],
      }),
    );
  });
  const result = await f.run(['fetch', a], {
    ...env,
    UNISEARCH_EXA_API_KEY: 'fixture-exa',
    UNISEARCH_KEENABLE_BASE_URL: `${f.base}/keenable`,
  });
  assert.equal(result.exit, 0, result.channels.err);
  assert.deepEqual(f.calls.at(-1)?.body, { urls: [a] });
  assert.match(result.channels.out, /exa → keenable/);
  assert.match(result.channels.out, /truncated.*500/i);
  assert.match(result.channels.out, /older|stale/i);
});

test('Keenable rejects malformed results and retains usable pages on batch mismatches', () => {
  assert.throws(() => searchData({ results: [{ title: 'x', url: 'ftp://bad' }] }), {
    code: 'INVALID_RESPONSE',
  });
  const missingUrl = fetchData(
    { status: 'ok', results: [{ status: 'ok', content: 'Body' }] },
    { urls: [a] },
    'en',
  );
  assert.equal(missingUrl.outcome.result.error?.code, 'INVALID_RESPONSE');
  assert.equal(missingUrl.outcome.result.data, undefined);

  for (const [status, urls, reason] of [
    ['ok', [a, b], 'result_count_mismatch'],
    ['failed', [a], 'status_result_mismatch'],
  ] as const) {
    const { outcome } = fetchData({ status, results: [page] }, { urls: [...urls] }, 'en');
    assert.equal(outcome.exitCode, 4);
    assert.equal(outcome.result.error?.code, 'INVALID_RESPONSE');
    assert.equal(outcome.result.error?.details?.reason, reason);
    assert.equal(outcome.result.data?.results[0].text, page.content);
    if (urls.length === 2)
      assert.partialDeepStrictEqual(outcome.result.error?.details?.failures, [{ url: b }]);
  }
});

test('Keenable maps service and target errors and honors explicit retry instructions', async () => {
  const request = prepareBatch([a]);
  for (const [status, body, code, retry] of [
    [401, { type: 'authentication_error' }, 'AUTHENTICATION_ERROR', false],
    [402, { type: 'billing_error' }, 'QUOTA_EXCEEDED', false],
    [408, {}, 'TIMEOUT', true],
    [429, { type: 'rate_limit_error', retryable: false }, 'RATE_LIMITED', false],
    [400, { type: 'invalid_request_error' }, 'INVALID_ARGUMENT', false],
    [403, { code: 'private_url_not_allowed' }, 'INVALID_ARGUMENT', false],
    [429, { type: 'target_error', retryable: true }, 'CONTENT_UNAVAILABLE', true],
    [422, { type: 'api_error', retryable: true }, 'UPSTREAM_ERROR', true],
    [502, {}, 'UPSTREAM_ERROR', false],
  ] as const) {
    const result = await requestFetch(request, attempt(), 'en', async () =>
      Response.json(body, { status }),
    );
    assert.equal(result.outcome.result.error?.code, code, String(status));
    assert.equal(result.retry, retry, String(status));
  }
  const blocked = await requestFetch(request, attempt(), 'en', async () =>
    Response.json(
      { type: 'target_error', code: 'target_blocked' },
      {
        status: 403,
        headers: { 'X-Request-Id': 'req-err' },
      },
    ),
  );
  assert.deepEqual(blocked.outcome.result.error?.details, {
    provider: 'keenable',
    page_status: 403,
    upstream_type: 'target_error',
    upstream_code: 'target_blocked',
    request_id: 'req-err',
  });
  const search = prepare();
  const limited = await requestSearch(search, attempt(), 'en', async () =>
    Response.json({ type: 'rate_limit_error', retry_after_seconds: 3 }, { status: 429 }),
  );
  assert.equal(limited.retry, true);
  assert.equal(limited.retryAfter, '3');
  const rejected = await requestSearch(search, attempt(), 'en', async () =>
    Response.json({ type: 'api_error' }, { status: 422 }),
  );
  assert.equal(rejected.retry, false);
});

test('Keenable retries a non-JSON 5xx only for searches that do not read a page', async () => {
  for (const [query, options, retry] of [
    ['battery storage', {}, true],
    [a, {}, false],
    ['site:example.org/docs', {}, false],
    [a, { excludeDomains: 'example.net' }, true],
  ] as const) {
    const request = prepareSearch(query, options, {}, env, 'en');
    const result = await requestSearch(
      request,
      attempt(),
      'en',
      async () => new Response('Web server is down', { status: 521 }),
    );
    assert.equal(result.outcome.result.error?.details?.reason, 'error_body_invalid');
    assert.equal(result.retry, retry, query);
  }
});

test('Keenable avoids replaying billable reads when a response is interrupted', async () => {
  const interrupted = (status: number) => async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }));
        },
      }),
      { status },
    );
  const fetched = await requestFetch(prepareBatch([a]), attempt(), 'en', interrupted(200));
  assert.equal(fetched.outcome.result.error?.code, 'NETWORK_ERROR');
  assert.equal(fetched.retry, false);
  for (const [query, status, retry] of [
    ['battery storage', 200, true],
    ['battery storage', 401, false],
    [a, 200, false],
  ] as const) {
    const request = prepareSearch(query, {}, {}, env, 'en');
    const result = await requestSearch(request, attempt(), 'en', interrupted(status));
    assert.equal(result.outcome.result.error?.code, 'NETWORK_ERROR');
    assert.equal(result.retry, retry, `${query} HTTP ${status}`);
  }
});

test('Keenable retries only fully retryable batches and waits for the longest delay', () => {
  const invalid = { url: a, status: 'invalid_url', error: { status: 400, error: 'Invalid URL' } };
  const single = fetchData({ status: 'failed', results: [invalid] }, { urls: [a] }, 'en');
  assert.equal(single.outcome.exitCode, 4);
  assert.equal(single.outcome.result.error?.code, 'CONTENT_UNAVAILABLE');
  assert.deepEqual(single.outcome.result.error?.details, {
    url: a,
    page_status: 400,
    upstream_message: 'Invalid URL',
  });

  const timeout = (url: string, seconds: number) => ({
    url,
    status: 'failed',
    error: { status: 504, retryable: true, retry_after_seconds: seconds },
  });
  const urls = [a, b];
  const failed = timeout(b, 2);
  const batch = fetchData({ status: 'failed', results: [timeout(a, 4), failed] }, { urls }, 'en');
  assert.equal(batch.retry, true);
  assert.equal(batch.retryAfter, '4');
  const mixed = fetchData({ status: 'failed', results: [invalid, failed] }, { urls }, 'en');
  assert.equal(mixed.retry, false);
  const partial = fetchData({ status: 'partial', results: [page, failed] }, { urls }, 'en');
  assert.equal(partial.outcome.exitCode, 6);
  assert.equal(partial.retry, false);
});
