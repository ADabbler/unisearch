import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createCli } from '../src/cli/program.js';
import { capture, context, temporary } from './helpers.js';

const docId = 'a'.repeat(64);
const uniqueId = 'paper:10.1234/fixture';
const key = 'fixture-sciverse-token';
const sourceUrl = 'https://example.org/papers/fixture';
const field = {
  name: 'title',
  type: 'String',
  searchable: true,
  filterable: true,
  sortable: false,
  default_returned: true,
  operators: ['FILTER_OP_EQ'],
  sample_values: ['Fixture value'],
};
const paper = {
  title: 'Fixture paper',
  abstract: 'Trilingual summary 摘要',
  doi: '10.1234/fixture',
  unique_id: uniqueId,
  doc_id: docId,
  author: [{ name: 'Fixture Author' }],
  access_oa_url: 'ftp://example.org/fixture',
  locations: [{ landing_page_url: sourceUrl }],
};
const searchResults = {
  results: [paper],
  total_count: 120,
  total_pages: 12,
  page: 1,
  page_size: 10,
  next_cursor: 'cursor+/?=',
  recall: { mode: 'relaxed', relaxation_applied: true, total_count_relation: 'gte' },
  search_time_ms: 12,
};
const snippet = {
  chunk_id: 'chunk-1',
  doc_id: docId,
  title: paper.title,
  abstract: paper.abstract,
  chunk: '𠀀α',
  offset: 2,
  page_no: 0,
  score: 0.75,
  model_name: 'fixture-retriever',
  model_version: '2',
};

type Call = { url: URL; body: unknown; authorization?: string };
type Handler = (response: ServerResponse) => void;

function reply(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, {
    'content-type': 'application/json',
    'x-request-id': 'fixture-request',
  });
  response.end(JSON.stringify(data));
}

async function fixture(t: TestContext) {
  const root = temporary(t);
  const calls: Call[] = [];
  const handlers = new Map<string, Handler>([
    [
      '/meta-catalog',
      (response) =>
        reply(response, {
          fields: [field],
          default_fields: ['title'],
          filter_operators: field.operators,
        }),
    ],
    ['/meta-search', (response) => reply(response, searchResults)],
    ['/agentic-search', (response) => reply(response, { hits: [snippet] })],
    [
      '/content',
      (response) =>
        reply(response, {
          text: snippet.chunk,
          bytes_returned: Buffer.byteLength(snippet.chunk),
          text_length: 7,
          next_offset: 4,
          more: true,
        }),
    ],
    [
      '/meta-paper-relations',
      (response) =>
        reply(response, {
          items: [{ id: paper.doi, id_type: 'doi', title: paper.title }],
          page: 1,
          page_size: 25,
          total_count: 1,
          total_pages: 1,
          code: 'SUCCESS',
          biz_code: 0,
        }),
    ],
  ]);
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const raw = Buffer.concat(parts);
    const url = new URL(request.url!, 'http://localhost');
    const call = {
      url,
      authorization: request.headers.authorization,
      body: raw.length ? JSON.parse(raw.toString('utf8')) : undefined,
    };
    calls.push(call);
    const handler = handlers.get(url.pathname);
    if (handler) handler(response);
    else reply(response, { code: 'NOT_FOUND' }, 404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const file = join(root, 'config.json');
  writeFileSync(file, JSON.stringify({ providers: { sciverse: { api_key: key } } }));
  const env = {
    UNISEARCH_CONFIG_PATH: file,
    UNISEARCH_LANG: 'en',
    UNISEARCH_SCIVERSE_BASE_URL: 'http://127.0.0.1:' + address.port,
  };
  async function run(args: string[], replacements: NodeJS.ProcessEnv = {}) {
    const channels = capture();
    const cli = createCli('test', { config: context(root, { ...env, ...replacements }), channels });
    const exit = await cli.run(args);
    return { exit, out: channels.out, json: () => JSON.parse(channels.out) };
  }
  return { root, calls, handlers, run };
}

test('SciVerse reports configured status locally and honors the catalog credential override', async (t) => {
  const f = await fixture(t);
  const status = await f.run(['status', '--json']);
  assert.equal(status.exit, 0);
  assert.deepEqual(
    status
      .json()
      .data.services.find((entry: { provider: string }) => entry.provider === 'sciverse'),
    {
      provider: 'sciverse',
      state: 'ready',
    },
  );
  assert.equal(f.calls.length, 0);

  const catalog = await f.run(
    [
      'sciverse',
      'catalog',
      '--collection',
      'authors',
      '--include-sample-values',
      '--format',
      'json',
    ],
    {
      UNISEARCH_SCIVERSE_API_KEY: 'fixture-override',
    },
  );
  assert.equal(catalog.exit, 0);
  assert.deepEqual(catalog.json().data.fields, [field]);
  assert.equal(f.calls[0].authorization, 'Bearer fixture-override');
  assert.deepEqual(Object.fromEntries(f.calls[0].url.searchParams), {
    collection: 'authors',
    include_sample_values: 'true',
  });
});

test('SciVerse search composes REST filters and reports pagination and diagnostics', async (t) => {
  const f = await fixture(t);
  const args = [
    'sciverse',
    'search',
    'graphene',
    '--doi',
    paper.doi,
    '--year-from',
    '2021',
    '--filters',
    '[{"field":"language","value":"en"}]',
    '--sort',
    '[{"field":"publication_published_year"}]',
    '--fields',
    'title,doi,unique_id,doc_id,abstract',
  ];
  const first = await f.run([...args, '--format', 'json', '--verbose']);
  assert.equal(first.exit, 0);
  assert.deepEqual(f.calls[0].body, {
    collection: 'papers',
    query: 'graphene',
    page: 1,
    page_size: 10,
    allow_relaxation: false,
    fields: ['title', 'doi', 'unique_id', 'doc_id', 'abstract'],
    filters: [
      { field: 'language', operator: 'FILTER_OP_EQ', value: 'en' },
      { field: 'doi', operator: 'FILTER_OP_EQ', value: paper.doi },
      { field: 'publication_published_year', operator: 'FILTER_OP_GTE', value: 2021 },
    ],
    sort: [{ field: 'publication_published_year', order: 'SORT_ORDER_DESC' }],
  });
  const { data, meta } = first.json();
  assert.equal(data.next_cursor, searchResults.next_cursor);
  assert.equal(data.search_time_ms, undefined);
  assert.equal(meta.search_time_ms, searchResults.search_time_ms);
  const markdown = await f.run(
    ['sciverse', 'search', 'graphene', '--cursor', searchResults.next_cursor, '--allow-relaxation'],
    { UNISEARCH_SCIVERSE_API_KEY: 'results' },
  );
  assert.equal(markdown.exit, 0);
  assert.ok(markdown.out.includes(uniqueId) && markdown.out.includes(docId));
  assert.ok(markdown.out.includes(searchResults.next_cursor));
  assert.ok(markdown.out.includes(sourceUrl));
  assert.deepEqual(f.calls.at(-1)!.body, {
    collection: 'papers',
    query: 'graphene',
    page: 1,
    page_size: 10,
    cursor: searchResults.next_cursor,
    allow_relaxation: true,
  });

  const before = f.calls.length;
  const conflict = await f.run([
    'sciverse',
    'search',
    '--cursor',
    'abc',
    '--page',
    '2',
    '--format',
    'json',
  ]);
  assert.equal(conflict.exit, 2);
  assert.equal(conflict.json().error.details.option, '--cursor');
  assert.equal(f.calls.length, before);
});

test('SciVerse semantic and read retain evidence and code-point offsets', async (t) => {
  const f = await fixture(t);
  const query = [
    'sciverse',
    'semantic',
    'fixture question',
    '--sub-queries',
    '2',
    '--filters',
    JSON.stringify({ doc_id: [docId, docId] }),
  ];
  const semantic = await f.run([...query, '--format', 'json', '--verbose']);
  assert.equal(semantic.exit, 0);
  assert.deepEqual(f.calls[0].body, {
    query: 'fixture question',
    top_k: 10,
    sub_queries: 2,
    filters: { doc_id: [docId] },
  });
  const { data, meta } = semantic.json();
  const hit = data.hits[0];
  assert.equal(hit.score, snippet.score);
  assert.equal(hit.model_name, undefined);
  assert.deepEqual(meta.scoring_models, [
    {
      chunk_id: snippet.chunk_id,
      model_name: snippet.model_name,
      model_version: snippet.model_version,
    },
  ]);
  const markdown = await f.run(query);
  assert.ok(markdown.out.includes(snippet.chunk) && markdown.out.includes(docId));
  assert.ok(!markdown.out.includes(paper.abstract));

  const read = await f.run([
    'sciverse',
    'read',
    hit.doc_id,
    '--offset',
    String(hit.offset),
    '--format',
    'json',
    '--verbose',
  ]);
  assert.equal(read.exit, 0);
  assert.deepEqual(Object.fromEntries(f.calls.at(-1)!.url.searchParams), {
    doc_id: docId,
    offset: '2',
    limit: '4096',
  });
  assert.equal(read.json().data.text, snippet.chunk);
  assert.equal(read.json().data.next_offset, 4);
  assert.equal(read.json().data.bytes_returned, undefined);
  assert.equal(read.json().meta.bytes_returned, Buffer.byteLength(snippet.chunk));

  f.handlers.set('/content', (response) =>
    reply(response, {
      text: '',
      bytes_returned: 0,
      next_offset: 4,
      more: false,
    }),
  );
  const end = await f.run(['sciverse', 'read', docId, '--offset', '4', '--format', 'json']);
  assert.equal(end.exit, 0);
  assert.equal(end.json().data.text, '');
  assert.equal(end.json().data.more, false);
  assert.equal(end.json().data.next_offset, 4);
  const unavailable = await f.run(['sciverse', 'read', docId, '--full', '--format', 'json']);
  assert.deepEqual(Object.fromEntries(f.calls.at(-1)!.url.searchParams), { doc_id: docId });
  assert.equal(unavailable.exit, 4);
  assert.equal(unavailable.json().error.code, 'CONTENT_UNAVAILABLE');
});

test('SciVerse maps citation directions and exposes API failures without retrying quota errors', async (t) => {
  const f = await fixture(t);
  const cited = await f.run([
    'sciverse',
    'relations',
    uniqueId,
    '--relation',
    'references',
    '--format',
    'json',
  ]);
  assert.equal(cited.exit, 0);
  assert.deepEqual(f.calls[0].body, {
    unique_id: uniqueId,
    relation: 'REFERENCES',
    page: 1,
    page_size: 25,
  });
  assert.equal(cited.json().data.items[0].id_type, 'doi');

  f.handlers.set('/agentic-search', (response) =>
    reply(response, { code: 'EMPTY_RESULT', message: key }, 429),
  );
  const quota = await f.run(['sciverse', 'semantic', 'fixture', '--format', 'json']);
  assert.equal(quota.exit, 4);
  assert.equal(quota.json().error.code, 'RATE_LIMITED');
  assert.equal(quota.json().error.details.request_id, 'fixture-request');
  assert.ok(!quota.out.includes(key));
  assert.equal(f.calls.length, 2);

  f.handlers.set('/agentic-search', (response) => {
    response.writeHead(429, { 'content-type': 'application/json' });
    response.end('{"code":1e400}');
  });
  const malformedQuota = await f.run(['sciverse', 'semantic', 'fixture', '--format', 'json']);
  assert.equal(malformedQuota.exit, 4);
  assert.equal(malformedQuota.json().error.code, 'RATE_LIMITED');

  f.handlers.set('/agentic-search', (response) => {
    response.writeHead(401, {
      'content-type': 'application/json',
      'content-length': '100',
      connection: 'close',
    });
    response.end('{"message":');
  });
  const denied = await f.run(['sciverse', 'semantic', 'fixture', '--format', 'json']);
  assert.equal(denied.exit, 3);
  assert.equal(denied.json().error.code, 'AUTHENTICATION_ERROR');
  assert.equal(denied.json().error.details.http_status, 401);

  f.handlers.set('/meta-search', (response) =>
    reply(response, { ...searchResults, next_cursor: [] }),
  );
  const invalid = await f.run(['sciverse', 'search', 'fixture', '--format', 'json']);
  assert.equal(invalid.exit, 4);
  assert.equal(invalid.json().error.code, 'INVALID_RESPONSE');
  assert.equal(invalid.json().error.details.field, 'next_cursor');
});

test('SciVerse preserves the target on a partial download and saves binary bytes separately from JSON', async (t) => {
  const f = await fixture(t);
  const path = join(f.root, 'asset.bin');
  const original = Buffer.from([4, 51, 12]);
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  writeFileSync(path, original);
  const args = ['sciverse', 'resource', 'figures/A & B.png', '--output', path, '--format', 'json'];
  f.handlers.set('/resource', (response) => {
    response.writeHead(206, { 'content-type': 'image/png' });
    response.end(image);
  });
  const partial = await f.run(args);
  assert.equal(partial.exit, 4);
  assert.equal(partial.json().error.code, 'INVALID_RESPONSE');
  assert.deepEqual(readFileSync(path), original);

  f.handlers.set('/resource', (response) => {
    response.writeHead(200, { 'content-type': 'image/png' });
    response.write(image.subarray(0, 2));
    response.end(image.subarray(2));
  });
  const saved = await f.run(args);
  assert.equal(saved.exit, 0);
  assert.equal(f.calls.at(-1)!.url.searchParams.get('file_name'), 'figures/A & B.png');
  assert.deepEqual(readFileSync(path), image);
  assert.equal(saved.json().data.path, path);
  assert.equal(saved.json().data.bytes, image.length);
  assert.equal(saved.json().data.mime_type, 'image/png');
  assert.ok(!readdirSync(f.root).some((entry) => entry.endsWith('.tmp')));

  const sourceArgs = [
    'sciverse',
    'resource',
    docId,
    '--type',
    'file',
    '--output',
    path,
    '--format',
    'json',
  ];
  const permissionError = { code: 'forbidden', message: '无文档下载权限' };
  f.handlers.set('/resource', (response) => reply(response, { error: permissionError }, 403));
  const denied = await f.run(sourceArgs);
  assert.deepEqual(Object.fromEntries(f.calls.at(-1)!.url.searchParams), {
    file_name: docId,
    type: 'file',
    collection: 'papers',
  });
  assert.equal(denied.exit, 3);
  assert.equal(denied.json().error.code, 'ACCESS_DENIED');
  assert.equal(denied.json().error.details.upstream_code, permissionError.code);
  assert.equal(denied.json().error.details.upstream_message, permissionError.message);
  assert.deepEqual(readFileSync(path), image);

  const pdf = Buffer.from('%PDF-1.7\n');
  f.handlers.set('/resource', (response) => {
    response.writeHead(200, { 'content-type': 'application/pdf' });
    response.end(pdf);
  });
  const source = await f.run(sourceArgs);
  assert.equal(source.exit, 0);
  assert.equal(source.json().data.mime_type, 'application/pdf');
  assert.deepEqual(readFileSync(path), pdf);
});
