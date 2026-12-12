import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createCli } from '../src/cli/program.js';
import { combinedSearch, prepareCombinedSearch } from '../src/search.js';
import type { CombinedData } from '../src/search.js';
import { requestModel } from '../src/providers/model.js';
import { prepareModel } from '../src/providers/model-config.js';
import { renderCombinedSearch, renderSearchExecution } from '../src/output/search.js';
import { execute } from '../src/output/index.js';
import type { JsonObject } from '../src/result.js';
import { capture, context, markdownNodes, temporary } from './helpers.js';

const answer = {
  model: 'actual',
  status: 'completed',
  output: [
    {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Complete answer.' }],
    },
  ],
};
const env = {
  UNISEARCH_MODEL_API_KEY: 'model-secret',
  UNISEARCH_MODEL_ID: 'primary',
  UNISEARCH_MODEL_BASE_URL: 'https://fixture.example',
  UNISEARCH_EXA_API_KEY: 'exa-secret',
  UNISEARCH_RETRIES: '0',
  UNISEARCH_LANG: 'en',
};
async function server(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const instance = createServer(handler);
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  t.after(async () => {
    instance.closeAllConnections();
    await new Promise<void>((done) => instance.close(() => done()));
  });
  const address = instance.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}
async function body(req: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString());
}

test('Unified search defaults to model and replaces source lists without requiring unused model settings', async (t) => {
  const root = temporary(t);
  const file = join(root, 'config.json');
  const requests: string[] = [];
  const base = await server(t, (req, res) => {
    requests.push(req.url!);
    res.end(JSON.stringify({ results: [] }));
  });
  const environment: NodeJS.ProcessEnv = {
    UNISEARCH_LANG: 'en',
    UNISEARCH_CONFIG_PATH: file,
    UNISEARCH_EXA_API_KEY: 'fixture-exa',
    UNISEARCH_EXA_BASE_URL: `${base}/exa`,
    UNISEARCH_TAVILY_API_KEY: 'fixture-tavily',
    UNISEARCH_TAVILY_BASE_URL: `${base}/tavily`,
    UNISEARCH_RETRIES: '0',
  };
  const run = async (args: string[]) => {
    const channels = capture();
    const exit = await createCli('test', { config: context(root, environment), channels }).run([
      ...args,
      ...(args[0] === 'config' ? [] : ['--format=json']),
    ]);
    return { exit, json: JSON.parse(channels.out) };
  };
  writeFileSync(file, '{}');
  const defaultSources = await run(['config', 'get', 'search.providers']);
  assert.deepEqual(defaultSources.json.data.value, ['model']);
  assert.equal((await run(['search', 'q'])).exit, 3);
  assert.deepEqual(requests, []);
  writeFileSync(
    file,
    JSON.stringify({
      search: { providers: ['tavily', 'exa'] },
      providers: { model: { enabled: false, base_url: 42 } },
    }),
  );
  const configured = await run(['search', 'q']);
  assert.equal(configured.exit, 0);
  assert.deepEqual(configured.json.data.sources, [
    { provider: 'tavily', data: { results: [] } },
    { provider: 'exa', data: { results: [] } },
  ]);
  assert.deepEqual(requests.toSorted(), ['/exa/search', '/tavily/search']);
  requests.length = 0;
  writeFileSync(file, JSON.stringify({ search: { providers: ['unknown'] } }));
  const override = await run(['search', 'q', '--sources', 'exa']);
  assert.equal(override.exit, 0);
  assert.deepEqual(override.json.data.sources, [{ provider: 'exa', data: { results: [] } }]);
  assert.deepEqual(requests, ['/exa/search']);
});

test('Dedicated model search ignores the configured source list and shares model options with unified search', async (t) => {
  const root = temporary(t);
  const file = join(root, 'config.json');
  const requests: JsonObject[] = [];
  const base = await server(t, async (req, res) => {
    assert.equal(req.url, '/responses');
    requests.push(await body(req));
    res.end(JSON.stringify(answer));
  });
  writeFileSync(
    file,
    JSON.stringify({
      search: { providers: ['unknown'] },
      providers: { model: { fallback_models: [{ id: 'chosen', effort: 'high' }] } },
    }),
  );
  for (const command of [['model', 'search'], ['search']]) {
    const combined = command[0] === 'search';
    const channels = capture();
    const exit = await createCli('test', {
      config: context(root, {
        ...env,
        UNISEARCH_CONFIG_PATH: file,
        UNISEARCH_MODEL_BASE_URL: base,
        UNISEARCH_MODEL_ID: 'invalid default model',
      }),
      channels,
    }).run([
      ...command,
      'q',
      ...(combined ? ['--sources', 'model'] : []),
      '--model',
      'chosen',
      ...(combined ? ['--effort', 'low'] : []),
      '--no-stream',
      '--no-fallback',
      '--format=json',
    ]);
    assert.equal(exit, 0, channels.out);
    assert.deepEqual(JSON.parse(channels.out).data.sources, [
      { provider: 'model', data: { model: 'actual', text: 'Complete answer.' } },
    ]);
    const request = requests.at(-1)!;
    assert.equal(request.model, 'chosen');
    assert.equal(request.stream, false);
    assert.deepEqual(request.reasoning, { effort: combined ? 'low' : 'high' });
  }
  assert.equal(requests.length, 2);
});

test('Source validation and model-only options fail before requests when model is not selected', async (t) => {
  const root = temporary(t);
  const file = join(root, 'config.json');
  let calls = 0;
  const base = await server(t, (_req, res) => {
    calls++;
    res.end('{}');
  });
  const config = context(root, {
    ...env,
    UNISEARCH_CONFIG_PATH: file,
    UNISEARCH_EXA_BASE_URL: base,
  });
  writeFileSync(file, JSON.stringify({ search: { providers: ['exa'] } }));
  for (const options of [
    ['--model', 'primary'],
    ['--effort', 'low'],
    ['--stream'],
    ['--no-stream'],
    ['--no-fallback'],
  ]) {
    const channels = capture();
    assert.equal(
      await createCli('test', { config, channels }).run([
        'search',
        'q',
        ...options,
        '--format=json',
      ]),
      2,
    );
    assert.equal(JSON.parse(channels.out).error.code, 'INVALID_ARGUMENT');
  }
  for (const providers of [[], ['ctx7'], ['exa', 'exa'], ['unknown']]) {
    writeFileSync(file, JSON.stringify({ search: { providers } }));
    assert.equal(await createCli('test', { config, channels: capture() }).run(['search', 'q']), 3);
  }
  assert.equal(calls, 0);
});

test('Mixed search keeps requested model placement and reports failures without changing other sources', async () => {
  for (const modelOk of [true, false]) {
    const plan = prepareCombinedSearch(
      'q',
      { sources: 'exa,model', model: 'chosen', effort: 'low', stream: false, fallback: false },
      {},
      env,
      'en',
    );
    const requests: string[] = [];
    const result = await combinedSearch(
      plan,
      new AbortController().signal,
      'en',
      {},
      {
        transport: async (url, init) => {
          requests.push(String(url));
          if (String(url).endsWith('/responses')) {
            const request = JSON.parse(init!.body as string);
            assert.equal(request.model, 'chosen');
            assert.deepEqual(request.reasoning, { effort: 'low' });
            return modelOk
              ? Response.json(answer)
              : Response.json({ error: { message: 'Rejected' } }, { status: 401 });
          }
          assert.equal(JSON.parse(init!.body as string).model, undefined);
          return Response.json({ results: [] });
        },
      },
    );
    assert.equal(result.exitCode, modelOk ? 0 : 6);
    assert.deepEqual(
      result.result.data?.sources.map((source) => source.provider),
      modelOk ? ['exa', 'model'] : ['exa'],
    );
    assert.equal(requests.length, 2);
    if (!modelOk)
      assert.equal((result.result.error?.details?.failures?.[0] as JsonObject).provider, 'model');
  }
});

test('Model config management stores typed tools and independent efforts and rejects duplicate candidates without modifying the file', async (t) => {
  const root = temporary(t);
  const file = join(root, 'config.json');
  const config = context(root, { UNISEARCH_CONFIG_PATH: file, UNISEARCH_LANG: 'en' });
  const fallbacks = [{ id: 'primary', effort: 'low' }, { id: 'primary' }, { id: 'backup' }];
  for (const [key, value] of [
    ['base_url', 'https://fixture.example/v1'],
    ['model.id', 'primary'],
    ['model.effort', 'high'],
    ['fallback_models', JSON.stringify(fallbacks)],
    ['tools', '["web_search",{"type":"custom_hosted","nested":{"flag":true}}]'],
    ['protocol', 'chat-completions'],
    ['stream', 'true'],
  ]) {
    assert.equal(
      await createCli('test', { config, channels: capture() }).run([
        'config',
        'set',
        `providers.model.${key}`,
        value,
      ]),
      0,
    );
    const channels = capture();
    assert.equal(
      await createCli('test', { config, channels }).run([
        'config',
        'get',
        `providers.model.${key}`,
      ]),
      0,
    );
    assert.equal(JSON.parse(channels.out).data.source, 'config');
  }
  const original = readFileSync(file, 'utf8');
  for (const args of [
    ['set', 'providers.model.model.effort', 'low'],
    ['unset', 'providers.model.model.effort'],
    ['set', 'providers.model.fallback_models', '[{"id":"primary","effort":"high"}]'],
    ['set', 'providers.model.tools', '["web_search",{"type":"web_search"}]'],
  ]) {
    const cli = createCli('test', { config, channels: capture() });
    assert.equal(await cli.run(['config', ...args]), 2);
    assert.equal(readFileSync(file, 'utf8'), original);
  }
  const channels = capture();
  assert.equal(await createCli('test', { config, channels }).run(['config', 'list']), 0);
  assert.deepEqual(JSON.parse(channels.out).data.values.providers.model.fallback_models, fallbacks);
});

test('Root search help, scalar validation and all selected prerequisites fail locally with zero requests', async (t) => {
  const root = temporary(t);
  let calls = 0;
  const base = await server(t, (_req, res) => {
    calls++;
    res.end(JSON.stringify(answer));
  });
  const config = context(root, {
    ...env,
    UNISEARCH_MODEL_BASE_URL: base,
    UNISEARCH_EXA_BASE_URL: base,
  });
  for (const args of [
    ['search'],
    ['search', ' '],
    ['search', 'q', '--model', 'a', '--model', 'b'],
    ['search', 'q', '--effort', 'a', '--effort', 'b'],
    ['search', 'q', '--stream', '--no-stream'],
    ['search', 'q', '--stream', '--stream'],
    ['search', 'q', '--no-stream', '--no-stream'],
    ['search', 'q', '--no-fallback', '--no-fallback'],
    ['search', 'q', '--sources', 'model,exa', '--sources', 'model,exa'],
    ...['', ',exa', 'exa,', 'exa,exa', ' exa', 'unknown-source', 'tavily,tavily'].map((value) => [
      'search',
      'q',
      '--sources',
      value,
    ]),
  ]) {
    const channels = capture();
    assert.equal(
      await createCli('test', { config, channels }).run([...args, '--format=json']),
      2,
      channels.out,
    );
  }
  for (const language of ['en', 'zh']) {
    const channels = capture();
    assert.equal(
      await createCli('test', {
        config: context(root, { UNISEARCH_LANG: language }),
        channels,
      }).run(['search', '--help']),
      0,
    );
    assert.match(channels.out, /--effort/);
  }
  const file = join(root, 'config.json');
  for (const exa of [{}, { enabled: false }, { search: { limit: 0 } }]) {
    writeFileSync(file, JSON.stringify({ providers: { exa } }));
    const environment: NodeJS.ProcessEnv = { ...config.env, UNISEARCH_CONFIG_PATH: file };
    if (!Object.keys(exa).length) delete environment.UNISEARCH_EXA_API_KEY;
    assert.equal(
      await createCli('test', { config: context(root, environment), channels: capture() }).run([
        'search',
        'q',
        '--sources',
        'model,exa',
      ]),
      3,
    );
  }
  assert.equal(
    await createCli('test', { config, channels: capture() }).run([
      'search',
      'q',
      '--output',
      join(root, 'missing', 'out'),
    ]),
    5,
  );
  assert.equal(calls, 0);
});

test('Local HTTP barrier proves parallel execution and exact model/Exa mappings without feeding supplemental data to the model', async (t) => {
  const root = temporary(t);
  const waiting: ServerResponse[] = [];
  const requests: { url: string; headers: IncomingMessage['headers']; body: JsonObject }[] = [];
  const base = await server(t, (req, res) => {
    void body(req).then((data) => {
      requests.push({ url: req.url!, headers: req.headers, body: data });
      waiting.push(res);
      if (waiting.length === 2)
        for (const [index, pending] of waiting.entries())
          pending.end(
            JSON.stringify(
              requests[index].url.endsWith('/responses')
                ? { ...answer, citations: ['https://example.org/cited'] }
                : { results: [] },
            ),
          );
    });
  });
  const file = join(root, 'config.json');
  writeFileSync(
    file,
    JSON.stringify({ providers: { exa: { search: { limit: 3, search_type: 'lite' } } } }),
  );
  const channels = capture();
  const config = context(root, {
    ...env,
    UNISEARCH_CONFIG_PATH: file,
    UNISEARCH_MODEL_BASE_URL: `${base}/prefix`,
    UNISEARCH_EXA_BASE_URL: base,
  });
  assert.equal(
    await createCli('test', { config, channels }).run([
      'search',
      ' q ',
      '--sources',
      'model,exa',
      '--timeout',
      '2',
      '--format=json',
      '--verbose',
    ]),
    0,
    channels.out,
  );
  assert.equal(requests.length, 2);
  const model = requests.find((request) => request.url === '/prefix/responses')!;
  const exa = requests.find((request) => request.url === '/search')!;
  assert.equal(model.headers.authorization, 'Bearer model-secret');
  assert.equal(model.headers.accept, 'application/json');
  assert.equal(model.body.store, false);
  assert.deepEqual(model.body.input, [{ role: 'user', content: ' q ' }]);
  assert.deepEqual(exa.body, {
    query: ' q ',
    numResults: 3,
    type: 'lite',
    contents: { text: false, highlights: true },
  });
  assert.equal(exa.headers['x-api-key'], 'exa-secret');
  const result = JSON.parse(channels.out);
  assert.deepEqual(result.data, {
    sources: [
      {
        provider: 'model',
        data: {
          model: 'actual',
          text: 'Complete answer.',
          citations: [{ url: 'https://example.org/cited' }],
        },
      },
      { provider: 'exa', data: { results: [] } },
    ],
  });
  assert.deepEqual(
    result.meta.attempts.map((entry: JsonObject) => entry.provider),
    ['model', 'exa'],
  );
  assert.equal(channels.err, '');
});

test('Four actual combinations preserve data, deterministic failure order and model exit classification in JSON and files', async (t) => {
  const root = temporary(t);
  const file = join(root, 'result.json');
  for (const [modelOk, exaOk, expected, status] of [
    [true, true, 0, 'success'],
    [true, false, 6, 'partial'],
    [false, true, 6, 'partial'],
    [false, false, 4, 'error'],
  ] as const) {
    const base = await server(t, (req, res) => {
      if (req.url === '/responses') {
        res.statusCode = modelOk ? 200 : 401;
        res.end(JSON.stringify(modelOk ? answer : { error: { message: 'Rejected' } }));
      } else {
        res.statusCode = exaOk ? 200 : 503;
        res.end(JSON.stringify(exaOk ? { results: [] } : { error: 'Unavailable' }));
      }
    });
    writeFileSync(file, 'old');
    const config = context(root, {
      ...env,
      UNISEARCH_MODEL_BASE_URL: base,
      UNISEARCH_EXA_BASE_URL: base,
    });
    const channels = capture();
    assert.equal(
      await createCli('test', { config, channels }).run([
        'search',
        'q',
        '--sources',
        'model,exa',
        '--format=json',
        '--output',
        file,
      ]),
      expected,
    );
    const result = JSON.parse(modelOk || exaOk ? readFileSync(file, 'utf8') : channels.out);
    assert.equal(result.status, status);
    assert.equal(
      Boolean(
        result.data?.sources.find((source: { provider: string }) => source.provider === 'model')
          ?.data,
      ),
      modelOk,
    );
    assert.equal(
      Boolean(
        result.data?.sources.filter((source: { provider: string }) => source.provider !== 'model')
          .length,
      ),
      exaOk,
    );
    assert.deepEqual(
      result.error?.details.failures.map((entry: JsonObject) => entry.provider) ?? [],
      [...(!modelOk ? ['model'] : []), ...(!exaOk ? ['exa'] : [])],
    );
    if (!modelOk && !exaOk) assert.equal(readFileSync(file, 'utf8'), 'old');
    if (modelOk || exaOk) assert.equal(channels.out, '');
    if (expected && (modelOk || exaOk)) assert.match(channels.err, /result.json/);
  }
});

test('CLI stream overrides are independent of stored defaults and both protocols stop after terminal events without EOF', async (t) => {
  const root = temporary(t);
  const file = join(root, 'config.json');
  const streams: boolean[] = [];
  const base = await server(t, (req, res) => {
    void body(req).then((data) => {
      streams.push(data.stream as boolean);
      const isChat = req.url === '/chat/completions';
      const chatBody = {
        model: 'actual',
        choices: [{ index: 0, message: { content: 'Complete answer.' }, finish_reason: 'stop' }],
      };
      if (!data.stream) {
        res.end(JSON.stringify(isChat ? chatBody : answer));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (isChat)
        res.write(
          `data: ${JSON.stringify({ model: 'actual', choices: [{ index: 0, delta: { content: 'Complete answer.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
        );
      else
        res.write(`data: ${JSON.stringify({ type: 'response.completed', response: answer })}\n\n`);
    });
  });
  for (const protocol of ['responses', 'chat-completions'])
    for (const saved of [false, true])
      for (const flag of [undefined, '--stream', '--no-stream']) {
        writeFileSync(
          file,
          JSON.stringify({ providers: { model: { stream: saved, protocol, tools: [] } } }),
        );
        const channels = capture();
        const config = context(root, {
          ...env,
          UNISEARCH_CONFIG_PATH: file,
          UNISEARCH_MODEL_BASE_URL: base,
        });
        assert.equal(
          await createCli('test', { config, channels }).run([
            'search',
            'q',
            '--timeout',
            '1',
            '--format=json',
            ...(flag ? [flag] : []),
          ]),
          0,
          channels.out,
        );
        assert.equal(streams.at(-1), flag === undefined ? saved : flag === '--stream');
        assert.equal(
          JSON.parse(channels.out).data.sources.find(
            (source: { provider: string }) => source.provider === 'model',
          )?.data.text,
          'Complete answer.',
        );
      }
});

test('Transport format mismatches, bad UTF-8 and JSON are explicit and never trigger protocol switches', async () => {
  for (const stream of [false, true]) {
    const request = prepareModel('q', { stream }, {}, env, 'en');
    let calls = 0;
    const result = await requestModel(
      request,
      request.candidates[0],
      'prompt',
      { signal: new AbortController().signal },
      'en',
      async () => {
        calls++;
        return stream
          ? Response.json(answer)
          : new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    );
    assert.equal(result.outcome.result.error?.code, 'INVALID_RESPONSE');
    assert.equal(calls, 1);
  }
  for (const body of ['bad JSON', new Uint8Array([0xff])]) {
    const request = prepareModel('q', {}, {}, env, 'en');
    const result = await requestModel(
      request,
      request.candidates[0],
      'prompt',
      { signal: new AbortController().signal },
      'en',
      async () => new Response(body),
    );
    assert.equal(result.outcome.result.error?.code, 'INVALID_RESPONSE');
  }
});

test('Internal programming failures cancel pending siblings with exit 5, never masquerade as user cancellation', async () => {
  const plan = prepareCombinedSearch('q', { sources: 'model,exa' }, {}, env, 'en');
  let aborted = false;
  const result = await combinedSearch(
    plan,
    new AbortController().signal,
    'en',
    {},
    {
      transport: async (url, init) => {
        if (String(url).endsWith('/responses')) {
          await Promise.resolve();
          throw new TypeError('private internal details');
        }
        return new Promise((_resolve, reject) => {
          init!.signal!.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(new DOMException('aborted', 'AbortError'));
            },
            { once: true },
          );
        });
      },
    },
  );
  assert.equal(result.exitCode, 5);
  assert.equal(result.result.error?.code, 'INTERNAL_ERROR');
  assert.equal(aborted, true);
  assert.doesNotMatch(JSON.stringify(result), /CANCELLED|private internal/);
});

test('Combined search retains a completed Exa response after an internal model failure', async () => {
  const plan = prepareCombinedSearch('q', { sources: 'model,exa' }, {}, env, 'en');
  const result = await combinedSearch(
    plan,
    new AbortController().signal,
    'en',
    {},
    {
      transport: async (url) => {
        if (!String(url).endsWith('/responses')) return Response.json({ results: [] });
        await new Promise<void>((resolve) => setImmediate(resolve));
        throw new TypeError('internal');
      },
    },
  );
  assert.equal(result.exitCode, 5);
  assert.deepEqual(result.result.data, {
    sources: [{ provider: 'exa', data: { results: [] } }],
  });
});

test('All known credentials are redacted across provider failures and verbose request IDs', async () => {
  const plan = prepareCombinedSearch(
    'q',
    { sources: 'model,exa' },
    { providers: { tavily: { api_key: 'third-secret' } } },
    env,
    'en',
  );
  const record: JsonObject = {};
  const result = await combinedSearch(plan, new AbortController().signal, 'en', record, {
    transport: async (url) => {
      const model = String(url).endsWith('/responses');
      return Response.json(
        {
          error: model
            ? { message: 'exa-secret third-secret model-secret', code: 'custom' }
            : 'model-secret third-secret exa-secret',
        },
        { status: 401, headers: { 'x-request-id': 'model-secret exa-secret third-secret' } },
      );
    },
  });
  assert.doesNotMatch(JSON.stringify({ result, record }), /model-secret|exa-secret|third-secret/);
  assert.match(JSON.stringify(result), /REDACTED/);
});

test('Verbose execution details remain outside Markdown files', async (t) => {
  const root = temporary(t);
  const file = join(root, 'result.md');
  const channels = capture();
  const plan = prepareCombinedSearch('q', { sources: 'model,exa' }, {}, env, 'en');
  const record: JsonObject = {};
  assert.equal(
    await execute(
      () =>
        combinedSearch(plan, new AbortController().signal, 'en', record, {
          transport: async (url) =>
            Response.json(String(url).endsWith('/responses') ? answer : { results: [] }),
        }),
      {
        output: file,
        cwd: root,
        language: 'en',
        format: 'markdown',
        verbose: true,
        renderData: renderCombinedSearch,
        execution: { data: record, markdown: renderSearchExecution },
      },
      channels,
    ),
    0,
  );
  assert.equal(channels.out, '');
  assert.match(channels.err, /model\/primary.*HTTP 200/);
  assert.doesNotMatch(channels.err, /Complete answer/);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /HTTP 200/);
});

test(
  'Search SIGINT cancels a pending model stream and reports completed Exa data',
  { timeout: 5000 },
  async (t) => {
    const root = temporary(t);
    const output = join(root, 'old.json');
    writeFileSync(output, 'old');
    const modelRequested = Promise.withResolvers<void>();
    const exaRead = Promise.withResolvers<void>();
    const hit = { url: 'https://example.org/exa', title: 'Completed Exa result' };
    const base = await server(t, (req, res) => {
      if (req.url === '/search') {
        res.end(JSON.stringify({ results: [hit] }));
      } else {
        assert.equal(req.url, '/responses');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"type":"response.output_text.delta","delta":"partial"}\n\n');
        modelRequested.resolve();
      }
    });
    const nativeFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
      const response = await nativeFetch(...args);
      if (String(args[0]) === `${base}/search`) {
        const arrayBuffer = response.arrayBuffer.bind(response);
        response.arrayBuffer = async () => {
          const bytes = await arrayBuffer();
          // Let Exa map the completed body before the CLI handles the signal.
          setImmediate(exaRead.resolve);
          return bytes;
        };
      }
      return response;
    });
    const channels = capture();
    const pending = createCli('test', {
      config: context(root, {
        ...env,
        UNISEARCH_MODEL_BASE_URL: base,
        UNISEARCH_EXA_BASE_URL: base,
      }),
      channels,
    }).run([
      'search',
      'q',
      '--stream',
      '--sources',
      'model,exa',
      '--format=json',
      '--output',
      output,
    ]);

    const earlyExit = await Promise.race([
      Promise.all([modelRequested.promise, exaRead.promise]).then(() => undefined),
      pending,
    ]);
    assert.equal(
      earlyExit,
      undefined,
      `Search exited before both providers were ready.\n${channels.out}${channels.err}`,
    );
    process.emit('SIGINT');
    assert.equal(await pending, 130);
    const result = JSON.parse(channels.out);
    assert.equal(result.error.code, 'CANCELLED');
    assert.deepEqual(result.data, { sources: [{ provider: 'exa', data: { results: [hit] } }] });
    assert.equal(readFileSync(output, 'utf8'), 'old');
  },
);

test('Standalone answers render before citations and combined answers stay inside their source group', () => {
  const body = '## Answer\n\n```js\nexample()\n```';
  const data: CombinedData = {
    sources: [
      {
        provider: 'model',
        data: {
          model: 'm',
          text: body,
          citations: [
            { url: 'https://example.org/a' },
            { url: 'https://example.org/b_(c)?q=&copy;', title: 'B (c) &copy;' },
          ],
        },
      },
    ],
  };
  const markdown = renderCombinedSearch(data, 'en');
  assert.deepEqual(markdownNodes(markdown, 'ATXHeading2', 'CodeText', 'Autolink'), [
    '## Answer',
    'example()',
    '<https://example.org/a>',
  ]);
  const grouped = renderCombinedSearch(
    {
      sources: [
        ...data.sources,
        { provider: 'exa', data: { results: [{ url: 'https://example.org/' }] } },
      ],
    },
    'en',
  );
  assert.deepEqual(markdownNodes(grouped, 'CodeText', 'Autolink'), [
    body,
    '<https://example.org/a>',
    '<https://example.org/>',
  ]);
  assert.ok(markdown.includes('- [B (c) \\&copy;](<https://example.org/b_(c)?q=\\&copy;>)'));
});

test('Markdown renders an exact summary and body duplicate once per search result', () => {
  const url = 'https://example.org/';
  const body = '# Original\n\nThe complete text.';
  const excerpt = 'The complete text.';
  const results = [body, excerpt].map((summary) => ({ url, text: body, summary }));
  for (const provider of ['tavily', 'deepseek', 'firecrawl'] as const) {
    const markdown = renderCombinedSearch({ sources: [{ provider, data: { results } }] }, 'en');
    assert.deepEqual(markdownNodes(markdown, 'CodeText'), [body, body], provider);
    assert.ok(
      markdownNodes(markdown, 'Paragraph').some((p) => p.endsWith(excerpt)),
      provider,
    );
  }
});

test('Verbose searched sources link supplied URLs and omit empty lists', () => {
  const base: JsonObject = { elapsed_ms: 5, attempts: [{ provider: 'model', duration_ms: 5 }] };
  assert.equal(
    renderSearchExecution({ ...base, searched_sources: [] }, 'en'),
    renderSearchExecution(base, 'en'),
  );
  const markdown = renderSearchExecution(
    { ...base, searched_sources: ['https://example.org/a', 'https://example.org/b_(c)'] },
    'en',
  );
  assert.match(markdown, /<https:\/\/example\.org\/a>/);
  assert.ok(markdown.includes('<https://example.org/b_(c)>'));
});
