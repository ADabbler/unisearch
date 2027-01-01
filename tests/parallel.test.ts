import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCli } from '../src/cli/program.js';
import { prepareDoctorBatch } from '../src/doctor.js';
import type { JsonObject } from '../src/result.js';
import { combinedSearch, prepareCombinedSearch } from '../src/search.js';
import { capture, context, temporary } from './helpers.js';
import { initializeResult } from './zhipu-mcp-fixture.js';

const url = 'https://mcp.parallel.ai/mcp?tools=web_search';
const hit = {
  url: 'https://example.org/reference',
  title: '参考资料',
  excerpts: ['原文摘录'],
  publish_date: '2025-04-01',
};
const data = { results: [hit] };
const reply = (id: number, result: unknown) => ({ jsonrpc: '2.0', id, result });
const session = 'fixture-session';
const query = '开发者 工具';
const plan = (retries = 0) =>
  prepareCombinedSearch(query, { sources: 'parallel' }, { execution: { retries } }, {}, 'zh');

function fixture(tool: (body: Record<string, unknown>) => Response, issued = true) {
  const calls: string[] = [];
  const transport: typeof fetch = async (endpoint, init) => {
    assert.equal(endpoint, url);
    assert.equal(init?.redirect, 'manual');
    assert.ok(init.signal);
    const headers = new Headers(init.headers);
    assert.match(headers.get('user-agent')!, /^unisearch\/\d+\.\d+\.\d+/);
    assert.ok(![...headers.keys()].some((key) => /auth|api-key|cookie/i.test(key)));
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const method = init.method === 'DELETE' ? 'DELETE' : body.method;
    calls.push(method);
    if (method === 'initialize') {
      assert.equal(headers.get('mcp-session-id'), null);
      assert.equal(headers.get('user-agent'), 'unisearch/' + body.params.clientInfo.version);
      return Response.json(reply(1, { ...initializeResult, protocolVersion: '2025-06-18' }), {
        headers: issued ? { 'mcp-session-id': session } : {},
      });
    }
    assert.equal(headers.get('mcp-protocol-version'), '2025-06-18');
    assert.equal(headers.get('mcp-session-id'), issued ? session : null);
    if (method === 'DELETE') {
      assert.equal(init.signal.aborted, false);
      return new Response(null, { status: 405 });
    }
    assert.equal(init.method, 'POST');
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    assert.equal(method, 'tools/call');
    assert.equal(body.params.name, 'web_search');
    return tool(body.params.arguments);
  };
  return { transport, calls };
}
const sequence = ['initialize', 'notifications/initialized', 'tools/call'];

test('Fixed search persists two anonymous sources, keeps partial results and can be undone', async (t) => {
  const root = temporary(t);
  const file = join(root, 'config.json');
  const config = context(root, {
    UNISEARCH_CONFIG_PATH: file,
    UNISEARCH_LANG: 'en',
    UNISEARCH_RETRIES: '0',
  });
  async function cli(exit: number, ...args: string[]) {
    const channels = capture();
    assert.equal(await createCli('test', { config, channels }).run(args), exit);
    assert.equal(channels.err, '');
    return channels.out;
  }
  let fail = false;
  const { transport, calls } = fixture((args) => {
    assert.deepEqual(args.search_queries, [query]);
    assert.ok(String(args.objective).includes(query));
    assert.notEqual(args.objective, query);
    return fail
      ? new Response(null, { status: 429 })
      : Response.json(
          reply(2, { structuredContent: { ...data, session_id: 'private' }, content: [] }),
        );
  });
  const spy = t.mock.method(
    globalThis,
    'fetch',
    async (endpoint: string | URL | Request, init?: RequestInit) => {
      if (String(endpoint) === 'https://api.anysearch.com/v1/search')
        return Response.json({
          code: 0,
          message: 'success',
          data: {
            results: [{ url: 'https://example.org/other', title: 'Other', snippet: 'Original' }],
          },
        });
      return transport(endpoint, init);
    },
  );
  await cli(0, 'config', 'set', 'search.providers', '["anysearch","parallel"]');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).search.providers, [
    'anysearch',
    'parallel',
  ]);
  const markdown = await cli(0, 'search', query);
  assert.ok(markdown.includes('## AnySearch'));
  assert.ok(markdown.indexOf('## AnySearch') < markdown.indexOf('## Parallel'));
  for (const part of [
    '[Other](https://example.org/other)',
    '### 1. [参考资料](https://example.org/reference)',
    '原文摘录',
    hit.publish_date,
  ])
    assert.ok(markdown.includes(part));
  assert.deepEqual(calls, [...sequence, 'DELETE']);
  const json = ['search', query, '--format', 'json'];
  const single = JSON.parse(await cli(0, ...json, '--sources', 'parallel'));
  assert.deepEqual(single.data.sources, [{ provider: 'parallel', data }]);
  fail = true;
  const partial = JSON.parse(await cli(6, ...json));
  assert.equal(partial.status, 'partial');
  assert.deepEqual(
    partial.data.sources.map((x: { provider: string }) => x.provider),
    ['anysearch'],
  );
  assert.equal(partial.error.details.failures[0].provider, 'parallel');
  assert.equal(partial.error.details.failures[0].code, 'RATE_LIMITED');
  const count = calls.length;
  assert.equal(JSON.parse(await cli(0, ...json, '--auto')).data.sources[0].provider, 'anysearch');
  assert.equal(calls.length, count);
  const total = spy.mock.callCount();
  await cli(0, 'config', 'set', 'providers.parallel.enabled', 'false');
  assert.equal(JSON.parse(await cli(3, ...json)).error.code, 'SERVICE_DISABLED');
  await cli(0, 'config', 'unset', 'search.providers');
  assert.equal(JSON.parse(await cli(3, ...json)).error.code, 'MISSING_CONFIG');
  assert.equal(spy.mock.callCount(), total);
});

test('Parallel is fixed-only and rejects unsupported filters before dispatch', () => {
  const saved = { search: { providers: ['parallel'] } };
  const auto = prepareCombinedSearch(query, { auto: true }, saved, {}, 'en');
  assert.deepEqual(
    auto.sources.map((s) => s.provider),
    ['anysearch'],
  );
  assert.equal(auto.routing, undefined);
  assert.throws(
    () =>
      prepareCombinedSearch(
        query,
        { auto: true },
        saved,
        { UNISEARCH_EXA_API_KEY: 'fixture' },
        'en',
      ),
    { code: 'MISSING_CONFIG' },
  );
  assert.ok(
    !prepareDoctorBatch(undefined, saved, {}, 'en').checks.some(
      (check) => String(check.provider) === 'parallel',
    ),
  );
  for (const input of ['   ', 'site:example.org guide', '"exact match"'])
    assert.throws(
      () => prepareCombinedSearch(input, { sources: 'anysearch,parallel' }, {}, {}, 'en'),
      { code: 'INVALID_ARGUMENT' },
    );
  const long = '文档'.repeat(150);
  const [source] = prepareCombinedSearch(long, {}, saved, {}, 'zh').sources;
  assert.equal(source.provider, 'parallel');
  assert.equal(source.request.arguments.objective, long);
  assert.equal(source.request.arguments.search_queries[0].length, 200);
});

test('Stateless SSE skips notifications, requests and unrelated replies and stops before EOF', {
  timeout: 3000,
}, async () => {
  let closed = false;
  const { transport, calls } = fixture((args) => {
    assert.deepEqual(Object.keys(args).sort(), ['objective', 'search_queries']);
    const events = [
      { jsonrpc: '2.0', method: 'notifications/progress' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      reply(99, {}),
      reply(2, { content: [{ type: 'text', text: JSON.stringify(data) }] }),
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events)
          for (const byte of Buffer.from('data: ' + JSON.stringify(event) + '\r\n\r\n'))
            controller.enqueue(Uint8Array.of(byte));
      },
      cancel() {
        closed = true;
      },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }, false);
  const result = await combinedSearch(
    plan(),
    new AbortController().signal,
    'zh',
    {},
    { transport },
  );
  assert.deepEqual(result.result.data?.sources, [{ provider: 'parallel', data }]);
  assert.deepEqual(calls, sequence);
  assert.ok(closed);
});

test('Parallel rejects malformed, oversized and failed replies and releases every session', async () => {
  const oversized = ['text/event-stream', 'application/json'].map(
    (type) => new Response(' '.repeat(2 * 1024 * 1024 + 1), { headers: { 'content-type': type } }),
  );
  const invalid = [
    Response.json(reply(2, { structuredContent: { results: [{ url: 'javascript:void(0)' }] } })),
    Response.json(reply(2, { structuredContent: { results: [{ ...hit, excerpts: [2] }] } })),
    Response.json(reply(1, {})),
    new Response('data: broken\n\n', { headers: { 'content-type': 'text/event-stream' } }),
    ...oversized,
  ];
  for (const response of [
    ...invalid,
    Response.json(reply(2, { isError: true, content: [{ type: 'text', text: session }] })),
    Response.json({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: session } }),
    Response.redirect('https://example.org/redirect'),
  ]) {
    const { transport, calls } = fixture(() => response);
    const result = await combinedSearch(
      plan(),
      new AbortController().signal,
      'zh',
      {},
      { transport },
    );
    assert.equal(
      result.result.error?.code,
      invalid.includes(response) ? 'INVALID_RESPONSE' : 'UPSTREAM_ERROR',
    );
    if (oversized.includes(response))
      assert.equal(
        result.result.error?.details?.failures?.[0].details?.reason,
        'response_too_large',
      );
    assert.ok(!JSON.stringify(result).includes(session));
    assert.deepEqual(calls, [...sequence, 'DELETE']);
  }
});

test('Failed negotiation closes the issued session without masking the error', async () => {
  const calls: string[] = [];
  const transport: typeof fetch = async (endpoint, init) => {
    assert.equal(endpoint, url);
    calls.push(init!.method!);
    if (init?.method === 'DELETE') {
      assert.equal(new Headers(init.headers).get('mcp-session-id'), session);
      throw new TypeError('cleanup failed');
    }
    return Response.json(reply(1, { ...initializeResult, protocolVersion: 'unsupported' }), {
      headers: { 'mcp-session-id': session },
    });
  };
  const result = await combinedSearch(
    plan(),
    new AbortController().signal,
    'en',
    {},
    { transport },
  );
  assert.equal(result.result.error?.code, 'INVALID_RESPONSE');
  assert.equal(result.result.error.details?.failures?.[0].details?.reason, 'unsupported_protocol');
  assert.deepEqual(calls, ['POST', 'DELETE']);
});

test('Parallel honors Retry-After and closes the session before retrying', async () => {
  let first = true;
  const { transport, calls } = fixture(() => {
    if (!first) return Response.json(reply(2, { structuredContent: { results: [] } }));
    first = false;
    return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
  });
  const record: JsonObject = {};
  const result = await combinedSearch(plan(1), new AbortController().signal, 'en', record, {
    transport,
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.result.data?.sources, [{ provider: 'parallel', data: { results: [] } }]);
  assert.deepEqual(calls, [...sequence, 'DELETE', ...sequence, 'DELETE']);
  assert.equal((record.attempts as JsonObject[])[0].wait_source, 'retry_after');
});

test('Cancellation interrupts an open stream and still attempts cleanup', {
  timeout: 3000,
}, async () => {
  const stop = new AbortController();
  let cancelled = false;
  const { transport, calls } = fixture(
    () =>
      new Response(
        new ReadableStream({
          pull() {
            setImmediate(() => stop.abort());
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  const result = await combinedSearch(plan(), stop.signal, 'en', {}, { transport });
  assert.equal(result.exitCode, 130);
  assert.ok(cancelled);
  assert.deepEqual(calls, [...sequence, 'DELETE']);
});
