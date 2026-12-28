import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCli } from '../src/cli/program.js';
import {
  prepareSearch,
  prepareFetch,
  requestSearch,
  requestFetch,
  searchData,
  fetchData,
} from '../src/providers/keenable.js';
import type { SearchOptions, FetchOptions } from '../src/providers/keenable.js';
import type { AttemptContext } from '../src/execution.js';
import { renderFetch, renderSearch } from '../src/output/keenable.js';
import { operationName } from '../src/i18n/providers.js';
import { capture, context, temporary } from './helpers.js';

const env = {
  UNISEARCH_KEENABLE_API_KEY: 'fixture-keenable-key',
  UNISEARCH_LANG: 'en',
};
const attempt = (): AttemptContext => ({ signal: new AbortController().signal });
const prepare = (options: SearchOptions = {}, values = {}) =>
  prepareSearch('battery storage', options, values, env, 'en');
const prepareBatch = (urls: string[], options: FetchOptions = {}, values = {}) =>
  prepareFetch(urls, options, values, env, 'en');

test('Keenable search preparation maps defaults, filters and validates options', () => {
  const defaults = prepare();
  assert.equal(defaults.url, 'https://api.keenable.ai/v1/search');
  assert.deepEqual(defaults.body, {
    query: 'battery storage',
    max_results: 5,
    mode: 'pro',
    snippet_max_length: 1000,
  });
  const custom = prepare(
    {
      limit: '20',
      mode: 'realtime',
      site: ' docs.example.org ',
      excludeDomains: 'a.com,.gov',
      publishedAfter: ' 7d ',
      publishedBefore: '2026-12-01',
      acquiredAfter: '2h',
      acquiredBefore: '2026-12-20',
      queryTime: 'now',
      snippetMaxLength: '300',
      objective: ' Find grid-scale pricing ',
      disableCards: true,
      moderation: 'strict',
    },
    { providers: { keenable: { base_url: 'https://keenable.example/' } } },
  );
  assert.equal(custom.url, 'https://keenable.example/v1/search');
  assert.deepEqual(custom.body, {
    query: 'battery storage',
    max_results: 20,
    mode: 'realtime',
    site: 'docs.example.org',
    exclude_domains: ['a.com', '.gov'],
    published_after: '7d',
    published_before: '2026-12-01',
    acquired_after: '2h',
    acquired_before: '2026-12-20',
    query_time: 'now',
    snippet_max_length: 300,
    objective: 'Find grid-scale pricing',
    disable_cards: true,
    moderation: 'strict',
  });
  for (const options of [
    { limit: '0' },
    { limit: '51' },
    { mode: 'fast' },
    { site: 'https://example.org' },
    { site: '  ' },
    { site: 'example.org?x=1' },
    { site: 'example.org#frag' },
    { excludeDomains: '*.example.org' },
    { excludeDomains: 'example.org/path' },
    { publishedAfter: ' ' },
    { snippetMaxLength: '179' },
    { snippetMaxLength: '10001' },
    { objective: 'x'.repeat(1001) },
    { moderation: 'off' },
  ] satisfies SearchOptions[])
    assert.throws(() => prepare(options), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => prepareSearch('  ', {}, {}, env, 'en'), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => prepareFetch(['https://example.org'], {}, { providers: {} }, {}, 'en'), {
    code: 'MISSING_CONFIG',
  });
  assert.throws(
    () =>
      prepareBatch(
        ['https://example.org'],
        {},
        {
          providers: { keenable: { enabled: false } },
        },
      ),
    { code: 'SERVICE_DISABLED' },
  );
});

test('Keenable fetch preparation builds content and retrieval bodies and validates limits', () => {
  assert.deepEqual(prepareBatch(['https://example.org']).body, { urls: ['https://example.org'] });
  const request = prepareBatch(['https://a.example/1', 'https://b.example/2'], {
    maxChars: '1200',
    prompt: 'List the pricing tiers',
    maxAgeHours: '0',
  });
  assert.equal(request.url, 'https://api.keenable.ai/v1/fetch');
  assert.deepEqual(request.body, {
    urls: ['https://a.example/1', 'https://b.example/2'],
    content: { max_chars: 1200, prompt: 'List the pricing tiers' },
    retrieval: { max_age_hours: 0 },
  });
  assert.deepEqual(prepareBatch(['https://example.org'], { maxAgeHours: '-1' }).body.retrieval, {
    max_age_hours: -1,
  });
  for (const [urls, options] of [
    [[], {}],
    [Array(21).fill('https://example.org'), {}],
    [`https://example.org/${'a'.repeat(8200)}`, {}],
    [['https://example.org'], { maxChars: '0' }],
    [['https://example.org'], { prompt: ' ' }],
    [['https://example.org'], { prompt: 'x'.repeat(2001) }],
    [['https://example.org'], { maxAgeHours: '-0.5' }],
    [['https://example.org'], { maxAgeHours: '721' }],
    [['https://example.org'], { maxAgeHours: 'abc' }],
  ] as [string[], FetchOptions][])
    assert.throws(() => prepareBatch(urls, options), { code: 'INVALID_ARGUMENT' });
});

test('Keenable search and fetch responses preserve citations, truncation and partial failures', () => {
  const search = searchData({
    id: 'srh_1',
    query: 'q',
    mode: 'pro',
    results: [
      {
        id: 'srh_1.1',
        title: 'Title',
        url: 'https://example.org/a',
        snippet: 'Relevant excerpt',
        published_at: '2026-12-01T00:00:00Z',
      },
      { id: 'srh_1.2', title: '', url: 'https://example.org/b' },
    ],
    warnings: [{ code: 'deprecated_parameter', path: 'safety_mode', message: 'Use moderation' }],
  });
  assert.deepEqual(search.results[0], {
    url: 'https://example.org/a',
    title: 'Title',
    snippet: 'Relevant excerpt',
    published_date: '2026-12-01T00:00:00Z',
  });
  assert.deepEqual(search.results[1], { url: 'https://example.org/b' });
  assert.match(renderSearch(search, 'en'), /Relevant excerpt/);
  assert.match(renderSearch(search, 'en'), /deprecated\\_parameter|deprecated_parameter/);
  assert.throws(() => searchData({ results: [{ title: 'x', url: 'ftp://bad' }] }), {
    code: 'INVALID_RESPONSE',
  });

  const urls = ['https://example.org/a', 'https://example.org/missing'];
  const partial = fetchData(
    {
      id: 'fch_1',
      status: 'partial',
      results: [
        {
          id: 'fch_1.1',
          url: 'https://example.org/a',
          status: 'ok',
          title: 'Page A',
          content: '# Markdown',
          truncated: true,
          total_chars: 9000,
          stale: true,
          warnings: [
            { code: 'prompt_input_truncated', path: 'content.prompt', message: 'Only start read' },
          ],
        },
        {
          id: 'fch_1.2',
          url: urls[1],
          status: 'no_content',
          error: {
            status: 422,
            code: 'target_paywalled',
            message: 'Paywall',
            type: 'target_error',
          },
        },
      ],
    },
    { urls },
    'en',
  );
  assert.equal(partial.exitCode, 6);
  assert.equal(partial.result.status, 'partial');
  assert.equal(partial.result.data?.results[0].url, 'https://example.org/a');
  assert.equal(partial.result.data?.results[0].truncated, true);
  assert.equal(partial.result.data?.results[0].stale, true);
  assert.ok(partial.result.data?.warnings?.some((item) => /content was truncated/i.test(item)));
  assert.ok(partial.result.data?.warnings?.some((item) => /older indexed copy/.test(item)));
  const failure = (partial.result.error?.details?.failures as Record<string, unknown>[])[0];
  assert.equal(failure.url, urls[1]);
  assert.deepEqual(failure.details, {
    page_status: 422,
    upstream_code: 'target_paywalled',
    upstream_message: 'Paywall',
  });
  const markdown = renderFetch(partial.result.data!, 'en');
  assert.match(markdown, /# Markdown/);
  assert.match(markdown, /Truncated \(total characters\): 9000/);
  assert.match(markdown, /prompt_input_truncated/);

  const singleFailure = fetchData(
    {
      status: 'failed',
      results: [
        { url: urls[0], status: 'invalid_url', error: { status: 400, code: 'invalid_parameter' } },
      ],
    },
    { urls: [urls[0]] },
    'en',
  );
  assert.equal(singleFailure.exitCode, 4);
  assert.equal(singleFailure.result.error?.code, 'CONTENT_UNAVAILABLE');
  assert.equal(singleFailure.result.error?.details?.page_status, 400);

  const mismatch = fetchData({ status: 'ok', results: [] }, { urls: [urls[0]] }, 'en');
  assert.equal(mismatch.exitCode, 4);
  assert.equal(mismatch.result.error?.code, 'INVALID_RESPONSE');
  assert.equal(mismatch.result.error?.details?.reason, 'result_count_mismatch');

  const invalidStatus = fetchData(
    {
      status: 'unexpected',
      results: [{ url: urls[0], status: 'ok', content: 'Body' }],
    },
    { urls: [urls[0]] },
    'en',
  );
  assert.equal(invalidStatus.exitCode, 4);
  assert.equal(invalidStatus.result.error?.details?.reason, undefined);
  assert.equal(invalidStatus.result.data?.results[0].text, 'Body');
});

test('Keenable HTTP requests send X-API-Key, map typed errors and honor retry policy', async () => {
  const searchReq = prepare();
  let seenInit: RequestInit | undefined;
  const ok = await requestSearch(searchReq, attempt(), 'en', async (_url, init) => {
    seenInit = init;
    return Response.json(
      {
        id: 'srh_ok',
        query: 'q',
        mode: 'pro',
        results: [],
        warnings: [
          {
            code: 'deprecated_parameter',
            path: 'x',
            message: `key=${env.UNISEARCH_KEENABLE_API_KEY}`,
          },
        ],
      },
      { headers: { 'X-Request-Id': 'req-1' } },
    );
  });
  assert.equal(ok.outcome.exitCode, 0);
  assert.equal(
    (seenInit?.headers as Record<string, string>)['X-API-Key'],
    env.UNISEARCH_KEENABLE_API_KEY,
  );
  assert.match(JSON.stringify(ok.outcome.result.data), /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(ok.outcome.result.data), /fixture-keenable-key/);

  const fetchedWarnings = await requestFetch(
    prepareBatch(['https://example.org']),
    attempt(),
    'en',
    async () =>
      Response.json({
        status: 'ok',
        results: [
          {
            url: 'https://example.org',
            status: 'ok',
            content: 'Body',
            warnings: [
              {
                code: 'prompt_input_truncated',
                path: '/content/prompt',
                message: `key=${env.UNISEARCH_KEENABLE_API_KEY}`,
              },
            ],
          },
        ],
      }),
  );
  assert.match(fetchedWarnings.outcome.result.data?.warnings?.[0] ?? '', /\[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(fetchedWarnings.outcome.result.data), /fixture-keenable-key/);

  for (const [status, body, code, retry] of [
    [
      401,
      { type: 'authentication_error', code: 'invalid_api_key', message: 'Bad key' },
      'AUTHENTICATION_ERROR',
      false,
    ],
    [
      402,
      { type: 'billing_error', code: 'insufficient_credits', message: 'No funds' },
      'QUOTA_EXCEEDED',
      false,
    ],
    [
      429,
      {
        type: 'rate_limit_error',
        code: 'public_domain_requires_api_key',
        message: 'Need key',
        retryable: false,
      },
      'RATE_LIMITED',
      false,
    ],
    [
      400,
      {
        type: 'invalid_request_error',
        code: 'invalid_parameter',
        param: 'max_results',
        message: 'Out of range',
      },
      'INVALID_ARGUMENT',
      false,
    ],
    [
      403,
      { type: 'target_error', code: 'target_blocked', message: 'Blocked' },
      'CONTENT_UNAVAILABLE',
      false,
    ],
    [
      503,
      { type: 'api_error', code: 'fetcher_unavailable', message: 'Down', retryable: true },
      'UPSTREAM_ERROR',
      true,
    ],
    [
      422,
      {
        type: 'api_error',
        code: 'search_failed_upstream',
        message: 'Search backend failed',
        retryable: true,
      },
      'UPSTREAM_ERROR',
      true,
    ],
    [
      429,
      {
        type: 'target_error',
        code: 'target_rate_limited',
        message: 'Target rate limited',
        retryable: true,
      },
      'CONTENT_UNAVAILABLE',
      true,
    ],
    [
      403,
      { type: 'permission_error', code: 'private_url_not_allowed', message: 'Private URL' },
      'INVALID_ARGUMENT',
      false,
    ],
  ] as const) {
    const context = attempt();
    const result = await requestFetch(
      prepareBatch(['https://example.org']),
      context,
      'en',
      async () => Response.json(body, { status, headers: { 'X-Request-Id': 'req-err' } }),
    );
    assert.equal(result.outcome.result.error?.code, code, `${status}: ${code}`);
    assert.equal(result.retry, retry, `${status}: retry`);
    assert.equal(context.httpStatus, status);
    assert.equal(context.requestId, 'req-err');
    if (status === 403 && code === 'CONTENT_UNAVAILABLE') {
      assert.equal(result.outcome.result.error?.details?.page_status, 403);
      assert.equal(result.outcome.result.error?.details?.http_status, undefined);
    }
  }
  const limited = await requestSearch(prepare(), attempt(), 'en', async () =>
    Response.json(
      {
        type: 'rate_limit_error',
        code: 'rate_limit_per_second',
        message: 'Slow down',
        retryable: true,
        retry_after_seconds: 3,
      },
      { status: 429 },
    ),
  );
  assert.equal(limited.retry, true);
  assert.equal(limited.retryAfter, '3');

  const nonObject = await requestSearch(prepare(), attempt(), 'en', async () =>
    Response.json(['bad'], { status: 503 }),
  );
  assert.equal(nonObject.outcome.result.error?.details?.reason, 'error_body_invalid');

  for (const status of [401, 200]) {
    let allowedWhileReading: boolean | undefined;
    const context = attempt();
    await requestSearch(prepare(), context, 'en', async () => {
      const body = status === 200 ? '{"results":[]}' : '{"message":"bad key"}';
      return {
        status,
        headers: new Headers(),
        arrayBuffer: async () => {
          allowedWhileReading = context.retryAllowed;
          return new TextEncoder().encode(body).buffer as ArrayBuffer;
        },
      } as unknown as Response;
    });
    assert.equal(allowedWhileReading, status === 200, `retryAllowed on headers ${status}`);
  }

  const pageRetry = await requestFetch(
    prepareBatch(['https://example.org/a']),
    attempt(),
    'en',
    async () =>
      Response.json({
        status: 'failed',
        results: [
          {
            url: 'https://example.org/a',
            status: 'failed',
            error: {
              status: 504,
              type: 'target_error',
              code: 'target_timeout',
              message: 'Timeout',
              retryable: true,
              retry_after_seconds: 4,
            },
          },
        ],
      }),
  );
  assert.equal(pageRetry.outcome.exitCode, 4);
  assert.equal(pageRetry.retry, true);
  assert.equal(pageRetry.retryAfter, '4');

  const partialRetry = await requestFetch(
    prepareBatch(['https://example.org/a', 'https://example.org/b']),
    attempt(),
    'en',
    async () =>
      Response.json({
        status: 'partial',
        results: [
          { url: 'https://example.org/a', status: 'ok', content: 'Body' },
          {
            url: 'https://example.org/b',
            status: 'failed',
            error: { status: 504, type: 'target_error', code: 'target_timeout', retryable: true },
          },
        ],
      }),
  );
  assert.equal(partialRetry.outcome.exitCode, 6);
  assert.equal(partialRetry.retry, false);
});

test('Keenable CLI supports dedicated commands, unified search/fetch fallback and doctor', async (t) => {
  const calls: { method: string; path: string; key?: string; body?: Record<string, unknown> }[] =
    [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    calls.push({
      method: req.method!,
      path: req.url!,
      key: req.headers['x-api-key'] as string | undefined,
      ...(raw ? { body: JSON.parse(raw) } : {}),
    });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/keenable/v1/auth/user') {
      res.end(JSON.stringify({ user_id: 'u1', org_id: 'o1' }));
      return;
    }
    if (req.url === '/exa/search') {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'bad key', tag: 'INVALID_API_KEY' }));
      return;
    }
    if (req.url?.endsWith('/v1/search')) {
      res.end(
        JSON.stringify({
          id: 'srh_cli',
          query: 'q',
          mode: 'pro',
          results: [
            { id: 'srh_cli.1', title: 'Result', url: 'https://example.org/r', snippet: 'Snippet' },
          ],
        }),
      );
      return;
    }
    const requestedUrl = (calls.at(-1)?.body?.urls as string[] | undefined)?.[0];
    res.end(
      JSON.stringify(
        requestedUrl === 'https://example.org/truncated'
          ? {
              id: 'fch_trunc',
              status: 'ok',
              results: [
                {
                  id: 'fch_trunc.1',
                  url: requestedUrl,
                  status: 'ok',
                  content: 'Partial body',
                  truncated: true,
                  total_chars: 500,
                  stale: true,
                },
              ],
            }
          : {
              id: 'fch_cli',
              status: 'ok',
              results: [
                {
                  id: 'fch_cli.1',
                  url: 'https://example.org/p',
                  status: 'ok',
                  content: 'Body text',
                },
              ],
            },
      ),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const root = temporary(t);
  writeFileSync(
    join(root, 'config.json'),
    JSON.stringify({ fetch: { providers: ['exa', 'keenable'] } }),
  );
  const config = context(root, {
    ...env,
    UNISEARCH_CONFIG_PATH: join(root, 'config.json'),
    UNISEARCH_EXA_API_KEY: 'fixture-exa-key',
    UNISEARCH_EXA_BASE_URL: `${base}/exa`,
    UNISEARCH_KEENABLE_BASE_URL: `${base}/keenable`,
    UNISEARCH_RETRIES: '0',
  });
  const run = async (args: string[], format = 'json') => {
    const channels = capture();
    const formatArgs = args[0] === 'doctor' ? ['--json'] : [`--format=${format}`];
    const exit = await createCli('test', { config, channels }).run([...args, ...formatArgs]);
    return {
      exit,
      json: format === 'json' || args[0] === 'doctor' ? JSON.parse(channels.out) : undefined,
      channels,
    };
  };

  const searched = await run(['keenable', 'search', 'q', '--limit', '3', '--mode', 'realtime']);
  assert.equal(searched.exit, 0, JSON.stringify(searched.json));
  assert.equal(searched.json.data.results[0].snippet, 'Snippet');
  assert.equal(calls.at(-1)!.path, '/keenable/v1/search');
  assert.deepEqual(calls.at(-1)!.body, {
    query: 'q',
    max_results: 3,
    mode: 'realtime',
    snippet_max_length: 1000,
  });

  const fetched = await run(['keenable', 'fetch', 'https://example.org/p', '--max-age-hours', '0']);
  assert.equal(fetched.exit, 0, JSON.stringify(fetched.json));
  assert.equal(fetched.json.data.provider, 'keenable');
  assert.deepEqual(calls.at(-1)!.body, {
    urls: ['https://example.org/p'],
    retrieval: { max_age_hours: 0 },
  });

  const unifiedSearch = await run(['search', 'q', '--sources', 'keenable']);
  assert.equal(unifiedSearch.exit, 0);
  assert.equal(unifiedSearch.json.data.sources[0].provider, 'keenable');

  const unifiedFetch = await run(['fetch', 'https://example.org/p']);
  assert.equal(unifiedFetch.exit, 0, JSON.stringify(unifiedFetch.json));
  assert.equal(unifiedFetch.json.data.provider, 'keenable');
  assert.equal(unifiedFetch.json.meta.service_fallbacks[0].from, 'exa');
  assert.equal(unifiedFetch.json.meta.service_fallbacks[0].to, 'keenable');

  const unifiedTruncated = await run(['fetch', 'https://example.org/truncated'], 'markdown');
  assert.equal(unifiedTruncated.exit, 0, unifiedTruncated.channels.out);
  assert.match(unifiedTruncated.channels.out, /Page content was truncated/);
  assert.match(unifiedTruncated.channels.out, /older indexed copy/);

  const helpChannels = capture();
  assert.equal(
    await createCli('test', { config, channels: helpChannels }).run([
      'keenable',
      'search',
      '--help',
    ]),
    0,
  );
  assert.match(helpChannels.out, /1–50/);
  assert.doesNotMatch(helpChannels.out, /1–100/);

  const searchHelpChannels = capture();
  assert.equal(
    await createCli('test', { config, channels: searchHelpChannels }).run(['search', '--help']),
    0,
  );
  assert.match(searchHelpChannels.out, /keenable/);

  const doctor = await run(['doctor', 'keenable']);
  assert.equal(doctor.exit, 0, JSON.stringify(doctor.json));
  assert.equal(calls.at(-1)!.path, '/keenable/v1/auth/user');
  assert.equal(calls.at(-1)!.key, env.UNISEARCH_KEENABLE_API_KEY);
  assert.equal(operationName('auth', 'zh'), '凭证验证');
  assert.equal(operationName('auth', 'en'), 'auth');
  for (const call of calls) {
    if (call.path.startsWith('/keenable/')) assert.equal(call.key, env.UNISEARCH_KEENABLE_API_KEY);
    else if (call.path.startsWith('/exa/')) assert.equal(call.key, 'fixture-exa-key');
  }
});
