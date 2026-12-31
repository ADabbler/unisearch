import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import { AppError } from '../src/errors.js';
import { text } from '../src/i18n/messages.js';
import { fieldAt, parseInput } from '../src/config/fields.js';
import { localStatus } from '../src/config/status.js';
import { modelSearch, prepareModel } from '../src/providers/model-config.js';
import { chatAnswer, responseAnswer, streamAnswer } from '../src/providers/model-response.js';
import { modelBody, requestModel, searchInstructions } from '../src/providers/model.js';
import { combinedSearch, prepareCombinedSearch } from '../src/search.js';
import type { AttemptContext, ExecutionClock } from '../src/execution.js';
import type { JsonObject } from '../src/result.js';
import { interruptedResponse } from './helpers.js';

const modelEnv: NodeJS.ProcessEnv = {
  UNISEARCH_MODEL_BASE_URL: 'https://fixture.example/prefix/',
  UNISEARCH_MODEL_API_KEY: 'fixture-model-key',
  UNISEARCH_MODEL_ID: 'primary',
};
const response = (text = 'Complete answer.'): JsonObject => ({
  model: 'reported-model',
  status: 'completed',
  output: [
    {
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text }],
    },
  ],
});
const chat = (content = 'Complete answer.'): JsonObject => ({
  model: 'reported-model',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
});
const prepare = (values = {}, options = {}, env = modelEnv) =>
  prepareModel(' q ', options, values, env, 'en');
const rejects = (fn: () => unknown, code = 'INVALID_CONFIG', key?: AppError['key']) =>
  assert.throws(
    fn,
    (error) =>
      error instanceof AppError && error.code === code && (key === undefined || error.key === key),
  );

test('Model connection requires explicit ID, address and key, supports independent environment fields and both protocols', () => {
  for (const field of [
    'UNISEARCH_MODEL_ID',
    'UNISEARCH_MODEL_BASE_URL',
    'UNISEARCH_MODEL_API_KEY',
  ]) {
    const env = { ...modelEnv };
    delete env[field];
    rejects(() => prepare({}, {}, env), 'MISSING_CONFIG');
  }
  const initial = prepare();
  assert.equal(initial.baseUrl, 'https://fixture.example/prefix');
  assert.deepEqual(initial.tools, []);
  assert.equal(modelBody(initial, initial.candidates[0], searchInstructions).tools, undefined);
  assert.equal(initial.stream, false);
  assert.equal(initial.timeout, 300);
  assert.equal(initial.retries, 2);
  assert.deepEqual(initial.candidates, [{ id: 'primary' }]);
  const request = prepareModel(
    'q',
    {},
    { providers: { model: { model: { id: 'saved', effort: 'high' } } } },
    { ...modelEnv, UNISEARCH_MODEL_PROTOCOL: 'chat-completions', UNISEARCH_MODEL_STREAM: 'true' },
    'en',
  );
  assert.equal(request.baseUrl, 'https://fixture.example/prefix');
  assert.deepEqual(request.candidates, [{ id: 'primary', effort: 'high' }]);
  assert.equal(request.stream, true);
  rejects(() => prepare({ providers: { model: { protocol: 'guess' } } }));
});

test('Tools mechanically expand strings, preserve objects and order, replace defaults and reject complete duplicates', () => {
  const tools = [
    'arbitrary_hosted',
    { type: 'code_interpreter', container: { type: 'auto' } },
    { type: 'web_search', filters: { allowed_domains: ['example.org'] } },
  ];
  assert.deepEqual(prepare({ providers: { model: { tools } } }).tools, [
    { type: 'arbitrary_hosted' },
    ...tools.slice(1),
  ]);
  assert.deepEqual(prepare({ providers: { model: { tools: [] } } }).tools, []);
  for (const tools of [
    null,
    {},
    [''],
    ['two words'],
    [{ name: 'web_search' }],
    [false],
    ['x_search', { type: 'x_search' }],
    [
      { type: 't', a: 1 },
      { a: 1, type: 't' },
    ],
  ])
    rejects(() => prepare({ providers: { model: { tools } } }));
  assert.deepEqual(parseInput(fieldAt('providers.model.tools'), '["web_search"]'), ['web_search']);
  assert.equal(parseInput(fieldAt('providers.model.model.effort'), 'none'), 'none');
});

test('Candidate identity includes each effort and forbids saved duplicates including omitted/default', () => {
  const values = {
    providers: {
      model: {
        model: { id: 'same', effort: 'high' },
        fallback_models: [{ id: 'same', effort: 'low' }, { id: 'other' }],
      },
    },
  };
  const env = {
    UNISEARCH_MODEL_API_KEY: 'fixture',
    UNISEARCH_MODEL_BASE_URL: 'https://fixture.example',
  };
  assert.deepEqual(prepare(values, {}, env).candidates, [
    { id: 'same', effort: 'high' },
    { id: 'same', effort: 'low' },
    { id: 'other' },
  ]);
  for (const fallback_models of [
    [{ id: 'same', effort: 'high' }],
    [{ id: 'x' }, { id: 'x', effort: 'default' }],
  ])
    rejects(() =>
      prepare({ providers: { model: { ...values.providers.model, fallback_models } } }),
    );
  rejects(() =>
    prepare({
      providers: {
        model: { model: { id: 'x' }, fallback_models: [{ id: 'x', effort: 'default' }] },
      },
    }),
  );
  for (const fallback_models of [
    [{ id: 'x', reasoning_effort: 'high' }],
    ['x'],
    [{ id: '' }],
    [{ id: 'x', effort: ' ' }],
    [{ id: 'x', protocol: 'bad' }],
    [{ id: 'x', tools: 'web_search' }],
    [{ id: 'x', tools: [''] }],
    [{ id: 'x' }, { id: 'x', protocol: 'chat-completions' }],
    [{ id: 'x', tools: [] }, { id: 'x' }],
  ])
    rejects(() => prepare({ providers: { model: { fallback_models } } }));
  assert.deepEqual(
    prepare({
      providers: { model: { model: { id: 'saved' }, fallback_models: [{ id: 'primary' }] } },
    }).candidates,
    [{ id: 'primary' }],
  );
});

test('CLI selection uses first matching saved effort, independent backups and explicit overrides without parsing parentheses', () => {
  const values = {
    providers: {
      model: {
        model: { id: 'primary', effort: 'high' },
        fallback_models: [
          { id: 'backup', effort: 'low' },
          { id: 'backup', effort: 'high' },
        ],
      },
    },
  };
  assert.deepEqual(prepare(values, { model: 'backup' }).candidates, [
    { id: 'backup', effort: 'low' },
  ]);
  assert.deepEqual(prepare(values, { model: 'backup', effort: 'none' }).candidates, [
    { id: 'backup', effort: 'none' },
  ]);
  assert.deepEqual(prepare(values, { model: 'new(high)' }).candidates, [{ id: 'new(high)' }]);
  assert.deepEqual(prepare(values, { effort: 'default' }).candidates, [
    { id: 'primary' },
    ...values.providers.model.fallback_models,
  ]);
  assert.deepEqual(prepare(values, { fallback: false }).candidates, [
    { id: 'primary', effort: 'high' },
  ]);
  rejects(() => prepare(values, { effort: ' ' }), 'INVALID_ARGUMENT');
  rejects(() => prepare(values, { model: '' }), 'INVALID_ARGUMENT');
});

test('Fallback entries inherit or override protocol and tools independently', () => {
  const request = prepare({
    providers: {
      model: {
        protocol: 'responses',
        tools: ['web_search'],
        model: { id: 'primary' },
        fallback_models: [
          { id: 'chat', protocol: 'chat-completions' },
          { id: 'no-tools', tools: [] },
          {
            id: 'custom',
            protocol: 'chat-completions',
            tools: [{ type: 'custom_tool', option: true }],
          },
          { id: 'chat-empty', protocol: 'chat-completions', tools: [] },
        ],
      },
    },
  });
  assert.deepEqual(request.candidates, [
    { id: 'primary' },
    { id: 'chat', protocol: 'chat-completions' },
    { id: 'no-tools', tools: [] },
    {
      id: 'custom',
      protocol: 'chat-completions',
      tools: [{ type: 'custom_tool', option: true }],
    },
    { id: 'chat-empty', protocol: 'chat-completions', tools: [] },
  ]);
  assert.deepEqual(request.tools, [{ type: 'web_search' }]);
  const primary = modelBody(request, request.candidates[0], 'instructions');
  const chat = modelBody(request, request.candidates[1], 'instructions');
  assert.equal(primary.store, false);
  assert.deepEqual(primary.tools, [{ type: 'web_search' }]);
  assert.equal(chat.store, undefined);
  assert.deepEqual(chat.messages, [
    { role: 'system', content: 'instructions' },
    { role: 'user', content: ' q ' },
  ]);
  assert.deepEqual(chat.tools, [{ type: 'web_search' }]);
  assert.equal(modelBody(request, request.candidates[2], 'instructions').tools, undefined);
  assert.deepEqual(modelBody(request, request.candidates[3], 'instructions').tools, [
    { type: 'custom_tool', option: true },
  ]);
  assert.equal(modelBody(request, request.candidates[4], 'instructions').tools, undefined);
  assert.deepEqual(
    parseInput(
      fieldAt('providers.model.fallback_models'),
      '[{"id":"chat","protocol":"chat-completions","tools":[]}]',
    ),
    [{ id: 'chat', protocol: 'chat-completions', tools: [] }],
  );
  rejects(
    () =>
      parseInput(fieldAt('providers.model.fallback_models'), '[{"id":"chat","protocol":"bad"}]'),
    'INVALID_ARGUMENT',
  );
});

test('CLI selection applies the saved protocol and tools with or without explicit effort', () => {
  const values = {
    providers: {
      model: {
        model: { id: 'primary' },
        fallback_models: [{ id: 'backup', effort: 'low', protocol: 'chat-completions', tools: [] }],
      },
    },
  };
  assert.deepEqual(prepare(values, { model: 'backup' }).candidates, [
    { id: 'backup', effort: 'low', protocol: 'chat-completions', tools: [] },
  ]);
  assert.deepEqual(prepare(values, { model: 'backup', effort: 'high' }).candidates, [
    { id: 'backup', effort: 'high', protocol: 'chat-completions', tools: [] },
  ]);
  assert.deepEqual(prepare(values, { model: 'primary', effort: 'high' }).candidates, [
    { id: 'primary', effort: 'high' },
  ]);
  assert.deepEqual(prepare(values, { model: 'new', effort: 'high' }).candidates, [
    { id: 'new', effort: 'high' },
  ]);
  assert.deepEqual(
    prepare(
      values,
      { model: 'backup', effort: 'high' },
      { ...modelEnv, UNISEARCH_MODEL_ID: 'backup' },
    ).candidates,
    [{ id: 'backup', effort: 'high' }],
  );
});

test('An explicitly selected backup validates only the protocol and tools it inherits', () => {
  const backup = { id: 'backup', protocol: 'chat-completions', tools: ['web_search'] };
  const select = (entry: JsonObject) => {
    const model = { protocol: 'invalid', tools: false, fallback_models: [entry] };
    return prepare({ providers: { model } }, { model: 'backup' });
  };
  const request = select(backup);
  const body = modelBody(request, request.candidates[0], 'instructions');
  assert.ok(Array.isArray(body.messages));
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  for (const field of ['protocol', 'tools']) {
    const entry: JsonObject = { ...backup };
    delete entry[field];
    assert.throws(
      () => select(entry),
      (error) =>
        error instanceof AppError &&
        error.code === 'INVALID_CONFIG' &&
        error.details?.field === `providers.model.${field}`,
    );
  }
});

test('Fallback protocol selects its endpoint and response parser', async () => {
  const plan = prepareCombinedSearch(
    'q',
    {},
    { providers: { model: { fallback_models: [{ id: 'backup', protocol: 'chat-completions' }] } } },
    modelEnv,
    'en',
  );
  const urls: string[] = [];
  const outcome = await combinedSearch(
    plan,
    new AbortController().signal,
    'en',
    {},
    {
      transport: async (url) => {
        urls.push(String(url));
        return urls.length === 1
          ? Response.json({ error: { code: 'model_not_found' } }, { status: 404 })
          : Response.json(chat('Fallback answer.'));
      },
    },
  );
  assert.equal(outcome.exitCode, 0);
  assert.deepEqual(urls, [
    'https://fixture.example/prefix/responses',
    'https://fixture.example/prefix/chat/completions',
  ]);
  assert.equal(
    outcome.result.data?.sources.find((source) => source.provider === 'model')?.data?.text,
    'Fallback answer.',
  );
  assert.deepEqual(
    (outcome.result.meta?.model_fallbacks as JsonObject[]).map(({ from, to }) => [from, to]),
    [['primary', 'backup']],
  );
});

test('Selection validates only visited entries, but never skips malformed visited structures', () => {
  const make = (fallback_models: unknown) => ({
    providers: { model: { model: { id: 'primary', effort: 42 }, fallback_models } },
  });
  const saved = make([{ id: 'unmatched', effort: false }, { id: 'chosen', effort: 'high' }, null]);
  assert.deepEqual(prepare(saved, { model: 'chosen' }).candidates, [
    { id: 'chosen', effort: 'high' },
  ]);
  rejects(() => prepare(make([null, { id: 'chosen' }]), { model: 'chosen' }));
  rejects(
    () => prepare(make(null), { model: 'chosen' }),
    'INVALID_CONFIG',
    'modelInvalidFallbacks',
  );
  rejects(() => prepare(make([{ id: 42 }, { id: 'chosen' }]), { model: 'chosen' }));
  rejects(() => prepare(make([{ id: 'chosen', effort: false }]), { model: 'chosen' }));
  assert.deepEqual(
    prepare(make([{ id: 'chosen', effort: false, protocol: 'chat-completions' }]), {
      model: 'chosen',
      effort: 'low',
    }).candidates,
    [{ id: 'chosen', effort: 'low', protocol: 'chat-completions' }],
  );
  rejects(
    () =>
      prepare(make([{ id: 'chosen', effort: false, protocol: 'bad' }]), {
        model: 'chosen',
        effort: 'low',
      }),
    'INVALID_CONFIG',
    'modelInvalidProtocol',
  );
  rejects(
    () => prepare(make([{ id: 'chosen', tools: [''] }]), { model: 'chosen' }),
    'INVALID_CONFIG',
    'modelInvalidTools',
  );
  assert.deepEqual(
    prepare(
      { providers: { model: { model: 42, fallback_models: [] } } },
      { model: 'chosen', effort: 'low' },
    ).candidates,
    [{ id: 'chosen', effort: 'low' }],
  );
  rejects(() =>
    prepare(
      { providers: { model: { model: 42, fallback_models: false } } },
      { model: 'chosen', effort: 'low' },
    ),
  );
  assert.deepEqual(prepare(make(false), { effort: 'none', fallback: false }).candidates, [
    { id: 'primary', effort: 'none' },
  ]);
  rejects(() => prepare({ providers: { model: { model: { id: 'primary', unknown: true } } } }));
});

test('Model status validates all candidates and optional effort, exposing four local states without keys', () => {
  for (const [values, env, state] of [
    [{}, {}, 'missing'],
    [{}, modelEnv, 'ready'],
    [{ providers: { model: { enabled: false } } }, {}, 'disabled'],
    [{ providers: { model: { model: { effort: 42 } } } }, modelEnv, 'invalid'],
    [{ providers: { model: { fallback_models: [{ id: '' }] } } }, modelEnv, 'invalid'],
    [
      { providers: { model: { fallback_models: [{ id: 'x', protocol: 'bad' }] } } },
      modelEnv,
      'invalid',
    ],
    [
      { providers: { model: { fallback_models: [{ id: 'x', tools: 'web_search' }] } } },
      modelEnv,
      'invalid',
    ],
  ] as const) {
    const result = localStatus(values, env, 'en', [modelSearch]);
    assert.equal(result.services[0].state, state);
    assert.doesNotMatch(JSON.stringify(result), /fixture-model-key/);
  }
});

test('Model requests map instructions, query and options to each protocol', () => {
  const query = ' q ';
  const instructions = 'Test search instructions.';
  const candidate = { id: 'primary(high)', effort: 'none' };
  const request = { ...prepare(), query, stream: true, tools: [{ type: 'web_search' }] };
  const common = { model: candidate.id, stream: true, tools: request.tools };

  assert.deepEqual(modelBody({ ...request, protocol: 'responses' }, candidate, instructions), {
    ...common,
    store: false,
    instructions,
    input: [{ role: 'user', content: query }],
    reasoning: { effort: 'none' },
  });
  assert.deepEqual(
    modelBody({ ...request, protocol: 'chat-completions' }, candidate, instructions),
    {
      ...common,
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content: query },
      ],
      reasoning_effort: 'none',
    },
  );
});

test('Both response protocols preserve complete text, actual model and structured citations only', () => {
  const content = '  # Heading\n```ts\nconst x = 1;\n```\n[link](https://example.org/plain) ';
  assert.deepEqual(responseAnswer(response(content)), { model: 'reported-model', text: content });
  assert.deepEqual(chatAnswer(chat(content)), { model: 'reported-model', text: content });
  const annotations = [
    { type: 'url_citation', url: 'https://example.org/a', title: 'A' },
    { type: 'url_citation', url: 'https://example.org/a', title: 'duplicate' },
    { type: 'url_citation', url: 'HTTPS://example.org/a#part', title: null },
    { type: 'file_citation', file_id: 'f' },
  ];
  const body = response() as any;
  body.output[0].content[0].annotations = annotations;
  body.output.push({ type: 'reasoning' }, { type: 'web_search_call' });
  body.output[0].content.push({ type: 'output_text', text: 'Second part' });
  assert.deepEqual(responseAnswer(body), {
    model: 'reported-model',
    text: 'Complete answer.\n\nSecond part',
    citations: [
      { url: 'https://example.org/a', title: 'A' },
      { url: 'HTTPS://example.org/a#part' },
    ],
  });
  const chatBody = chat() as any;
  chatBody.choices[0].message.tool_calls = [{ type: 'function', function: { name: 'lookup' } }];
  chatBody.choices[0].message.annotations = annotations.map((annotation) => ({
    type: annotation.type,
    url_citation: annotation,
  }));
  assert.deepEqual(chatAnswer(chatBody).citations, responseAnswer(body).citations);
  for (const citation of [
    { url: 'ftp://example.org' },
    { url: 'https://example.org', title: 42 },
    { title: 'missing' },
  ]) {
    body.output[0].content[0].annotations = [{ type: 'url_citation', ...citation }];
    rejects(() => responseAnswer(body), 'INVALID_RESPONSE');
  }
});

test('Malformed, incomplete and refused responses never return partial text', () => {
  for (const body of [
    {},
    { ...response(), model: '' },
    { ...response(), output: [] },
    { ...response(), output: [{ type: 'function_call', name: 'lookup' }] },
    { ...response(), output_text: 'SDK shortcut', output: [] },
    {
      ...response(),
      output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 42 }] },
      ],
    },
  ])
    rejects(() => responseAnswer(body), 'INVALID_RESPONSE');
  for (const status of ['failed', 'in_progress'])
    rejects(() => responseAnswer({ ...response(), status }), 'UPSTREAM_ERROR');
  assert.throws(
    () =>
      responseAnswer({
        ...response(),
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
      }),
    {
      code: 'UPSTREAM_ERROR',
      details: { reason: 'incomplete', upstream_code: 'max_output_tokens' },
    },
  );
  for (const reason of ['length', 'content_filter', 'tool_calls']) {
    const body = chat() as any;
    body.choices[0].finish_reason = reason;
    rejects(() => chatAnswer(body), 'UPSTREAM_ERROR');
  }
  const refused = chat() as any;
  refused.choices[0].message = { content: null, refusal: 'No.' };
  rejects(() => chatAnswer(refused), 'UPSTREAM_ERROR');
  refused.choices[0].message.content = 'I cannot verify this.';
  assert.equal(chatAnswer(refused).text, 'I cannot verify this.');
  const duplicated = chat() as any;
  duplicated.choices.push(duplicated.choices[0]);
  rejects(() => chatAnswer(duplicated), 'INVALID_RESPONSE');
});

test('Top-level citations are read strictly and keep only uncited URLs as searched sources', () => {
  const citations = ['https://example.org/a', 'https://example.org/b', 'https://example.org/a'];
  const body = response() as any;
  body.citations = citations;
  body.output[0].content[0].annotations = [
    { type: 'url_citation', url: 'https://example.org/b', title: 'B' },
    { type: 'url_citation', url: 'https://example.org/c' },
  ];
  const answer = responseAnswer(body);
  assert.deepEqual(answer.citations, [
    { url: 'https://example.org/b', title: 'B' },
    { url: 'https://example.org/c' },
  ]);
  assert.deepEqual(answer.searchedSources, ['https://example.org/a']);
  const chatBody = chat() as any;
  chatBody.citations = citations;
  chatBody.choices[0].message.annotations = [
    { type: 'url_citation', url_citation: { url: 'https://example.org/b', title: 'B' } },
  ];
  const chatResult = chatAnswer(chatBody);
  assert.deepEqual(chatResult.citations, [{ url: 'https://example.org/b', title: 'B' }]);
  assert.deepEqual(chatResult.searchedSources, ['https://example.org/a']);
  const uncited = response() as any;
  uncited.citations = citations;
  uncited.output[0].content[0].annotations = [];
  const fallback = responseAnswer(uncited);
  assert.deepEqual(fallback.citations, [
    { url: 'https://example.org/a' },
    { url: 'https://example.org/b' },
  ]);
  assert.equal(fallback.searchedSources, undefined);
  const empty = response() as any;
  empty.citations = null;
  assert.deepEqual(responseAnswer(empty), { model: 'reported-model', text: 'Complete answer.' });
  const emptyChat = chat() as any;
  emptyChat.citations = null;
  assert.deepEqual(chatAnswer(emptyChat), { model: 'reported-model', text: 'Complete answer.' });
  for (const value of ['https://example.org', [42], ['ftp://example.org'], [''], 'text']) {
    rejects(() => responseAnswer({ ...response(), citations: value }), 'INVALID_RESPONSE');
    rejects(() => chatAnswer({ ...chat(), citations: value }), 'INVALID_RESPONSE');
  }
});

test('Inline reasoning and model-written sources leave the answer text', () => {
  const answer = 'Answer before.<think>secret</think>Answer after.';
  assert.equal(responseAnswer(response(answer)).text, 'Answer before.Answer after.');
  assert.equal(chatAnswer(chat(answer)).text, 'Answer before.Answer after.');
  assert.equal(chatAnswer(chat('Body<think>a</think><think>b</think>Text')).text, 'BodyText');
  const example = [
    'Use `<think>example</think>` in XML.',
    '~~~xml\n<think>sample</think>\n~~~',
    '<span title="<think>attribute</think>">example</span>',
    '<pre>\n<think>literal</think>\n</pre>',
    '<!-- example\n\n<think>literal</think>\n\n-->',
  ].join('\n\n');
  const reasoning = '<think>outer <think>inner</think> tail</think>';
  assert.equal(responseAnswer(response(`${reasoning}\n\n${example}`)).text, example);
  assert.equal(
    responseAnswer(response('No block <thinking>x</thinking> here')).text,
    'No block <thinking>x</thinking> here',
  );
  rejects(() => responseAnswer(response('<think>only</think>')), 'INVALID_RESPONSE');
  rejects(() => chatAnswer(chat('<think>only</think>')), 'INVALID_RESPONSE');
  const refused = chat() as any;
  refused.choices[0].message = { content: '<think>only</think>', refusal: 'No.' };
  rejects(() => chatAnswer(refused), 'UPSTREAM_ERROR');
});

test('Sources headings and trailing link blocks become structured sources', () => {
  const answer =
    'Body text.\n\n## Sources\n- [Example](https://example.org/a)\n- [Test](https://example.org/b)';
  assert.deepEqual(responseAnswer(response(answer)), {
    model: 'reported-model',
    text: 'Body text.',
    citations: [
      { url: 'https://example.org/a', title: 'Example' },
      { url: 'https://example.org/b', title: 'Test' },
    ],
  });
  const links = 'Body text.\n\nhttps://example.org/a\nhttps://example.org/b';
  assert.deepEqual(chatAnswer(chat(links)), {
    model: 'reported-model',
    text: 'Body text.',
    citations: [{ url: 'https://example.org/a' }, { url: 'https://example.org/b' }],
  });
  // Inline citations carry their URL in the answer text, so they stay there
  // without adding a second copy to the structured sources.
  const inline = 'Cites [[1]](https://example.org/a) and [[2]](https://example.org/b).';
  assert.deepEqual(responseAnswer(response(inline)), { model: 'reported-model', text: inline });
  const comparison =
    'Two options:\n\n- [A](https://example.org/a) is faster.\n- [B](https://example.org/b) works offline.';
  assert.equal(responseAnswer(response(comparison)).text, comparison);
  const code = 'Example input:\n\n    https://example.org/a\n    https://example.org/b';
  assert.equal(chatAnswer(chat(code)).text, code);
  const codeBeforeSources = 'Example input:\r\n\r\n    value  ';
  assert.deepEqual(
    chatAnswer(chat(`${codeBeforeSources}\r\n\r\n## Sources\r\nhttps://example.org/a`)),
    {
      model: 'reported-model',
      text: codeBeforeSources,
      citations: [{ url: 'https://example.org/a' }],
    },
  );
  const emphasis = 'Body.\n\n*https://example.org/a*\n*https://example.org/b*';
  assert.deepEqual(chatAnswer(chat(emphasis)), { model: 'reported-model', text: emphasis });
  const prose =
    'Body text.\n\n## Sources\nSee the [Example](https://example.org/a) page for details.';
  assert.deepEqual(responseAnswer(response(prose)), { model: 'reported-model', text: prose });
  const zh = '正文。\n\n参考资料：\n- [A](https://example.org/a)\n- B HTTPS://example.org/b';
  assert.deepEqual(chatAnswer(chat(zh)), {
    model: 'reported-model',
    text: '正文。',
    citations: [
      { url: 'https://example.org/a', title: 'A' },
      { url: 'HTTPS://example.org/b', title: 'B' },
    ],
  });
  const trailing = 'Body text.\n\nhttps://example.org/a.';
  assert.deepEqual(chatAnswer(chat(trailing)), { model: 'reported-model', text: trailing });
  const named = 'Body.\n\n## Sources\n- [Example](https://example.org/a)';
  assert.deepEqual(chatAnswer(chat(named)), {
    model: 'reported-model',
    text: 'Body.',
    citations: [{ url: 'https://example.org/a', title: 'Example' }],
  });
  const single = 'Body text.\n\nhttps://example.org/a';
  assert.deepEqual(chatAnswer(chat(single)), { model: 'reported-model', text: single });
  const proseItem =
    'Body.\n\n## References\n- [Example](https://example.org/a) — chapter 3 gives the measurements.';
  assert.deepEqual(chatAnswer(chat(proseItem)), { model: 'reported-model', text: proseItem });
  const ordered =
    'Body.\n\n## Sources\n- Album https://en.wikipedia.org/wiki/Help!\n- [Titled](https://example.org/b)';
  assert.deepEqual(chatAnswer(chat(ordered)).citations, [
    { url: 'https://en.wikipedia.org/wiki/Help!', title: 'Album' },
    { url: 'https://example.org/b', title: 'Titled' },
  ]);
  const parens =
    'Body.\n\n[Company](https://en.wikipedia.org/wiki/X_(company))\nhttps://example.org/b';
  assert.deepEqual(chatAnswer(chat(parens)), {
    model: 'reported-model',
    text: 'Body.',
    citations: [
      { url: 'https://en.wikipedia.org/wiki/X_(company)', title: 'Company' },
      { url: 'https://example.org/b' },
    ],
  });
  const linksOnly =
    '**来源：**\n- [First](https://example.org/a)\n- [Second](https://example.org/b)';
  assert.deepEqual(chatAnswer(chat(linksOnly)), { model: 'reported-model', text: linksOnly });
});

function byteStream(content: string | Uint8Array, chunkSize = 1, close = true) {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += chunkSize)
        controller.enqueue(bytes.slice(i, i + chunkSize));
      if (close) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, cancelled: () => cancelled };
}
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
test('Responses return the answer alongside tool calls in JSON and SSE', async () => {
  const commentary = {
    type: 'message',
    role: 'assistant',
    phase: 'commentary',
    content: [{ type: 'output_text', text: 'Searching.' }],
  };
  const tool = { type: 'custom_tool_call', name: 'lookup', call_id: '123' };
  const body = response();
  body.output = [
    commentary,
    tool,
    { type: 'function_call', name: 'fetch' },
    ...(body.output as JsonObject[]),
  ];
  const expected = { model: 'reported-model', text: 'Complete answer.' };
  assert.deepEqual(responseAnswer(body), expected);
  const stream =
    event({ type: 'response.output_item.added', output_index: 0, item: commentary }) +
    event({ type: 'response.output_text.delta', output_index: 0, delta: 'Searching.' }) +
    event({ type: 'response.output_item.added', item: tool }) +
    event({ type: 'response.completed', response: body });
  assert.deepEqual(
    await streamAnswer(byteStream(stream).stream, 'responses', () => {
      assert.fail('Commentary counted as answer text');
    }),
    expected,
  );

  rejects(() => responseAnswer({ ...body, output: [commentary, tool] }), 'INVALID_RESPONSE');
});

test('Responses SSE decodes fragmented UTF-8, CRLF, multiline data and ignores deltas in favor of final response', async () => {
  const stream = byteStream(
    ': heartbeat\r\n\r\n' +
      event({ type: 'response.output_text.delta', delta: 'must not repeat' }) +
      `event: response.completed\r\ndata: {"type":"response.completed",\r\ndata: "response":${JSON.stringify(response('中文🙂'))}}\r\n\r\n`,
    1,
    false,
  );
  assert.deepEqual(await streamAnswer(stream.stream, 'responses'), {
    model: 'reported-model',
    text: '中文🙂',
  });
  assert.equal(stream.cancelled(), true);
});
test('Chat SSE collects choice zero through stop and reads trailing citations until DONE or EOF', async () => {
  const chunk = (delta: unknown, finish_reason: unknown = null) => ({
    model: 'actual',
    choices: [{ index: 0, delta, finish_reason }],
  });
  const source =
    event({ model: 'actual', choices: [{ index: 1, delta: { content: 'Other choice' } }] }) +
    event(chunk({ tool_calls: [{ index: 0, type: 'function', function: { name: 'lookup' } }] })) +
    event(chunk({ content: '中文' })) +
    event(chunk({ content: ' answer' }, 'stop')) +
    event({ choices: [], usage: {} }) +
    'data: [DONE]\n\n';
  const stream = byteStream(source, 7, false);
  assert.deepEqual(await streamAnswer(stream.stream, 'chat-completions'), {
    model: 'actual',
    text: '中文 answer',
  });
  assert.equal(stream.cancelled(), true);
  const cited =
    event({ model: '', choices: [], prompt_filter_results: [] }) +
    event({ model: 'actual', choices: [{ index: 0, delta: { content: 'Body' } }] }) +
    event({
      model: 'actual',
      citations: ['https://example.org/a'],
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    }) +
    event({
      model: '',
      choices: [
        {
          index: 0,
          finish_reason: null,
          content_filter_results: { violence: { filtered: false } },
        },
      ],
    }) +
    event({ model: 'actual', citations: ['https://example.org/b'], choices: [], usage: {} }) +
    ': heartbeat';
  assert.deepEqual(await streamAnswer(byteStream(cited).stream, 'chat-completions'), {
    model: 'actual',
    text: 'Body',
    citations: [{ url: 'https://example.org/a' }, { url: 'https://example.org/b' }],
  });
  for (const text of [
    'data: [DONE]\n\n',
    event(chunk({ content: 'partial' })),
    event(chunk({ content: 'Body' }, 'stop')) + event(chunk({ content: 'late text' })),
    event(chunk({ content: 'Body' }, 'stop')) + 'data: {',
    'data: nope\n\n',
    event({ choices: 'bad' }),
  ])
    await assert.rejects(streamAnswer(byteStream(text).stream, 'chat-completions'), {
      code: 'INVALID_RESPONSE',
    });
  await assert.rejects(
    streamAnswer(
      byteStream(
        event(chunk({ content: 'partial' })) +
          event({ model: '', choices: [{ index: 0, finish_reason: 'content_filter' }] }),
      ).stream,
      'chat-completions',
    ),
    { code: 'UPSTREAM_ERROR', details: { reason: 'refusal' } },
  );
});
test('SSE malformed encoding, reserved fields and error terminals are explicit failures', async () => {
  for (const source of [
    'data: {bad}\n\n',
    event({ type: 'response.output_text.delta', delta: 42 }),
    event({ type: 'response.completed', response: {} }),
    event({ type: 42 }),
    new Uint8Array([100, 97, 116, 97, 58, 32, 0xff, 10, 10]),
  ])
    await assert.rejects(streamAnswer(byteStream(source).stream, 'responses'), {
      code: 'INVALID_RESPONSE',
    });
  for (const type of ['response.failed', 'response.incomplete', 'error'])
    await assert.rejects(streamAnswer(byteStream(event({ type })).stream, 'responses'), {
      code: 'UPSTREAM_ERROR',
    });
});

test('HTTP error classification uses structured facts, never infers model scope from generic status or prose', async () => {
  const cases = [
    [401, {}, 'AUTHENTICATION_ERROR', false, undefined],
    [403, {}, 'ACCESS_DENIED', false, undefined],
    [402, { code: 402 }, 'QUOTA_EXCEEDED', false, undefined],
    [429, { code: 'insufficient_quota' }, 'QUOTA_EXCEEDED', false, undefined],
    [404, { code: 'model_not_found' }, 'MODEL_UNAVAILABLE', false, 'model'],
    [404, { message: 'model not found' }, 'UPSTREAM_ERROR', false, undefined, 'model not found'],
    [429, { message: text('en', 'modelRate') }, 'RATE_LIMITED', true, 'model'],
    [429, { param: 'model' }, 'RATE_LIMITED', true, 'model'],
    [503, {}, 'UPSTREAM_ERROR', true, undefined],
    [503, { param: 'model' }, 'UPSTREAM_ERROR', true, 'model'],
    [400, {}, 'INVALID_ARGUMENT', false, undefined],
    [
      422,
      { code: 'unsupported_value', param: 'reasoning.effort' },
      'INVALID_ARGUMENT',
      false,
      'candidate',
    ],
    [408, {}, 'TIMEOUT', true, undefined],
    [504, {}, 'TIMEOUT', true, undefined],
    [302, {}, 'UPSTREAM_ERROR', false, undefined],
  ] as const;
  for (const [status, error, code, retry, fallback, upstreamMessage] of cases) {
    const result = await requestModel(
      prepare(),
      { id: 'primary' },
      'prompt',
      { signal: new AbortController().signal },
      'en',
      async () => Response.json({ error }, { status }),
    );
    assert.equal(result.outcome.result.error?.code, code, `${status}`);
    assert.equal(result.retry, retry);
    assert.equal(result.fallback, fallback);
    if ('message' in error)
      assert.equal(result.outcome.result.error?.details?.upstream_message, upstreamMessage);
    if ('code' in error) {
      assert.equal(result.outcome.result.error?.details?.upstream_code, error.code);
      assert.equal(result.outcome.result.error?.details?.reason, undefined);
    }
  }
});

function controlledClock() {
  let now = 0;
  let live = 0;
  const timers = new Set<{ due: number; callback: () => void }>();
  const caps: number[] = [];
  const waits: number[] = [];
  const clock: ExecutionClock = {
    now: () => now,
    wallNow: () => Date.UTC(2026, 8, 30) + now,
    async sleep(ms, signal) {
      signal.throwIfAborted();
      waits.push(ms);
      now += ms;
    },
    schedule(ms, callback) {
      caps.push(ms);
      live++;
      const timer = { due: now + ms, callback };
      timers.add(timer);
      return () => {
        timers.delete(timer);
        live--;
      };
    },
  };
  return {
    clock,
    caps,
    waits,
    advance(ms: number) {
      now += ms;
    },
    elapse(ms: number) {
      const target = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a.due - b.due)[0];
        if (!next || next.due > target) break;
        now = next.due;
        timers.delete(next);
        next.callback();
      }
      now = target;
    },
    live: () => live,
  };
}

function timedModelStream(
  time: ReturnType<typeof controlledClock>,
  signal: AbortSignal,
  frames: [number, string | Error | (() => void)][],
): Response {
  let abort!: () => void;
  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        abort = () => controller.error(new DOMException('aborted', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
      },
      async pull(controller) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        const frame = frames.shift();
        if (!frame) {
          signal.removeEventListener('abort', abort);
          controller.close();
          return;
        }
        time.elapse(frame[0]);
        if (signal.aborted) return;
        if (typeof frame[1] === 'function') frame[1]();
        else if (frame[1] instanceof Error) {
          signal.removeEventListener('abort', abort);
          controller.error(frame[1]);
        } else controller.enqueue(new TextEncoder().encode(frame[1]));
      },
      cancel() {
        signal.removeEventListener('abort', abort);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

function textDelta(protocol: 'responses' | 'chat-completions', text: string): string {
  if (protocol === 'responses') return event({ type: 'response.output_text.delta', delta: text });
  return event({ model: 'reported-model', choices: [{ index: 0, delta: { content: text } }] });
}

function streamComplete(protocol: 'responses' | 'chat-completions'): string {
  if (protocol === 'responses') return event({ type: 'response.completed', response: response() });
  return event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n';
}

test('Both model protocols accept CR and fragmented CRLF and require complete SSE events', async () => {
  for (const protocol of ['responses', 'chat-completions'] as const)
    for (const ending of ['\r', '\r\n']) {
      const source = (
        textDelta(protocol, 'Complete answer.') + streamComplete(protocol)
      ).replaceAll('\n', ending);
      const { stream } = byteStream(source);
      let progress = 0;
      assert.deepEqual(await streamAnswer(stream, protocol, () => progress++), {
        model: 'reported-model',
        text: 'Complete answer.',
      });
      assert.equal(progress, 1);
      assert.equal(stream.locked, false);
      await assert.rejects(
        streamAnswer(byteStream(source.slice(0, -ending.length)).stream, protocol),
        { code: 'INVALID_RESPONSE' },
      );
    }
});

test('Streaming models can complete beyond twice the timeout while supplements retain their original deadline', async () => {
  for (const protocol of ['responses', 'chat-completions'] as const)
    for (const supplement of ['completed', 'pending']) {
      const time = controlledClock();
      const abort = new AbortController();
      let modelSignal!: AbortSignal;
      let modelCalls = 0;
      let extraCalls = 0;
      const plan = prepareCombinedSearch(
        'q',
        { stream: true, timeout: 1, sources: 'model,exa' },
        { providers: { model: { protocol } } },
        { ...modelEnv, UNISEARCH_EXA_API_KEY: 'fixture-exa-key' },
        'en',
      );
      const result = await combinedSearch(
        plan,
        abort.signal,
        'en',
        {},
        {
          clock: time.clock,
          transport: async (url, init) => {
            const signal = init!.signal!;
            if (String(url).endsWith('/search')) {
              extraCalls++;
              if (supplement === 'completed') return Response.json({ results: [] });
              return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener(
                  'abort',
                  () => reject(new DOMException('aborted', 'AbortError')),
                  { once: true },
                );
              });
            }
            modelCalls++;
            modelSignal = signal;
            return timedModelStream(time, signal, [
              [900, textDelta(protocol, 'Complete ')],
              [900, textDelta(protocol, 'answer.')],
              [900, streamComplete(protocol)],
            ]);
          },
        },
      );
      assert.equal(time.clock.now(), 2700);
      assert.equal(result.exitCode, supplement === 'completed' ? 0 : 6);
      assert.equal(
        result.result.data?.sources.find((source) => source.provider === 'model')?.data?.text,
        'Complete answer.',
      );
      if (supplement === 'completed') {
        assert.deepEqual(
          result.result.data?.sources.filter(
            (source: { provider: string }) => source.provider !== 'model',
          ),
          [{ provider: 'exa', data: { results: [] } }],
        );
      } else {
        const failures = result.result.error?.details?.failures as JsonObject[];
        assert.equal(failures.length, 1);
        assert.equal(failures[0].provider, 'exa');
        assert.equal(failures[0].code, 'TIMEOUT');
        assert.equal((failures[0].details as JsonObject).timeout_scope, 'total');
      }
      assert.equal(modelCalls, 1);
      assert.equal(extraCalls, 1);
      assert.equal(time.live(), 0);
      assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
      assert.equal(getEventListeners(modelSignal, 'abort').length, 0);
    }
});

test('Heartbeats and empty model deltas never extend the initial or stream idle timeout', async () => {
  for (const protocol of ['responses', 'chat-completions'] as const)
    for (const started of [false, true]) {
      const time = controlledClock();
      const record: JsonObject = {};
      let calls = 0;
      const plan = prepareCombinedSearch(
        'q',
        { stream: true, timeout: 1 },
        { providers: { model: { protocol, fallback_models: [{ id: 'backup' }] } } },
        modelEnv,
        'en',
      );
      const frames: [number, string][] = started ? [[500, textDelta(protocol, 'partial')]] : [];
      frames.push(
        [400, ': heartbeat\n\n'],
        [
          100,
          protocol === 'responses'
            ? event({ type: 'response.web_search_call.in_progress' })
            : event({
                model: 'reported-model',
                choices: [{ index: 0, delta: { role: 'assistant' } }],
              }),
        ],
        [300, textDelta(protocol, '')],
        [200, streamComplete(protocol)],
      );
      const result = await combinedSearch(plan, new AbortController().signal, 'en', record, {
        clock: time.clock,
        transport: async (_url, init) => {
          calls++;
          return timedModelStream(time, init!.signal!, frames);
        },
      });
      const failures = result.result.error?.details?.failures as JsonObject[];
      assert.equal(failures[0].code, 'TIMEOUT');
      assert.equal(
        (failures[0].details as JsonObject).timeout_scope,
        started ? 'stream_idle' : 'total',
      );
      assert.equal(result.result.data, undefined);
      assert.equal(calls, 1);
      assert.equal(time.live(), 0);
    }
});

test('Errors and incomplete streams after model text never retry or fall back', async () => {
  for (const protocol of ['responses', 'chat-completions'] as const)
    for (const fault of [
      'data: {bad}\n\n',
      event({ error: { code: 'model_not_found' } }),
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
      }),
      undefined,
    ]) {
      const time = controlledClock();
      let calls = 0;
      const plan = prepareCombinedSearch(
        'q',
        { stream: true },
        { providers: { model: { protocol, fallback_models: [{ id: 'backup' }] } } },
        modelEnv,
        'en',
      );
      const frames: [number, string | Error][] = [[100, textDelta(protocol, 'partial')]];
      if (fault !== undefined) frames.push([100, fault]);
      const result = await combinedSearch(
        plan,
        new AbortController().signal,
        'en',
        {},
        {
          clock: time.clock,
          transport: async (_url, init) => {
            calls++;
            return timedModelStream(time, init!.signal!, frames);
          },
        },
      );
      assert.equal(result.exitCode, 4);
      assert.equal(calls, 1);
      assert.equal(result.result.data, undefined);
      assert.equal(time.live(), 0);
    }
});

test('User cancellation still stops a model stream after its original deadline', async () => {
  const time = controlledClock();
  const abort = new AbortController();
  const plan = prepareCombinedSearch('q', { stream: true, timeout: 1 }, {}, modelEnv, 'en');
  const result = await combinedSearch(
    plan,
    abort.signal,
    'en',
    {},
    {
      clock: time.clock,
      transport: async (_url, init) =>
        timedModelStream(time, init!.signal!, [
          [900, textDelta('responses', 'partial')],
          [200, () => abort.abort()],
        ]),
    },
  );
  assert.equal(time.clock.now(), 1100);
  assert.equal(result.exitCode, 130);
  assert.equal(result.result.error?.code, 'CANCELLED');
  assert.equal(result.result.data, undefined);
  assert.equal(time.live(), 0);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
});

test('Same-ID effort fallback uses independent settings, shared prompt/time, no text fragments and concise summaries', async () => {
  const plan = prepareCombinedSearch(
    ' q ',
    {},
    {
      providers: {
        model: {
          model: { id: 'primary', effort: 'high' },
          fallback_models: [
            { id: 'primary', effort: 'low' },
            { id: 'backup', effort: 'medium' },
          ],
        },
      },
    },
    modelEnv,
    'en',
  );
  const bodies: any[] = [];
  const time = controlledClock();
  const record: JsonObject = {};
  const outcome = await combinedSearch(plan, new AbortController().signal, 'en', record, {
    clock: time.clock,
    transport: async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      time.advance(10_000);
      let body = response();
      if (bodies.length === 1) body = response(' ');
      else if (bodies.length === 2) body = { ...response(), status: 'incomplete' };
      return Response.json(body, { headers: { 'x-request-id': `request-${bodies.length}` } });
    },
  });
  assert.equal(outcome.exitCode, 0);
  assert.deepEqual(
    bodies.map((body) => [body.model, body.reasoning.effort]),
    [
      ['primary', 'high'],
      ['primary', 'low'],
      ['backup', 'medium'],
    ],
  );
  assert.equal(new Set(bodies.map((body) => body.instructions)).size, 1);
  assert.equal(
    bodies[0].instructions,
    `${searchInstructions}\n\nCurrent UTC time: 2026-09-30T00:00:00.000Z`,
  );
  assert.equal(bodies[0].input[0].content, ' q ');
  assert.deepEqual(time.caps, [300000, 290000, 280000]);
  assert.deepEqual(
    (outcome.result.meta!.model_fallbacks as JsonObject[]).map(({ from, to }) => [from, to]),
    [
      ['primary(high)', 'primary(low)'],
      ['primary(low)', 'backup(medium)'],
    ],
  );
  assert.deepEqual(
    (record.attempts as JsonObject[]).map((entry) => entry.request_id),
    ['request-1', 'request-2', 'request-3'],
  );
  assert.equal(time.live(), 0);
});

test('Model-wide unavailability skips other effort for the ID and an unaffordable retry wait switches models', async () => {
  for (const limited of [false, true])
    for (const retries of [0, 2]) {
      const plan = prepareCombinedSearch(
        'q',
        {},
        {
          execution: { retries },
          providers: {
            model: {
              model: { id: 'primary', effort: 'high' },
              fallback_models: [{ id: 'primary', effort: 'low' }, { id: 'backup' }],
            },
          },
        },
        modelEnv,
        'en',
      );
      const calls: string[] = [];
      const time = controlledClock();
      const result = await combinedSearch(
        plan,
        new AbortController().signal,
        'en',
        {},
        {
          clock: time.clock,
          transport: async (_url, init) => {
            const body = JSON.parse(init!.body as string);
            calls.push(
              `${body.model}${body.reasoning?.effort ? `(${body.reasoning.effort})` : ''}`,
            );
            if (limited)
              return Response.json(
                { error: { param: 'model' } },
                { status: 429, headers: { 'retry-after': '300' } },
              );
            return calls.length === 1
              ? Response.json({ error: { code: 'model_not_found' } }, { status: 404 })
              : Response.json(response());
          },
        },
      );
      assert.deepEqual(calls, ['primary(high)', 'backup']);
      assert.equal(result.exitCode, limited ? 4 : 0);
      assert.deepEqual(time.waits, []);
      assert.equal(
        result.result.error?.details?.failures?.[0].details?.reason,
        limited && retries ? 'retry_wait_exceeds_budget' : undefined,
      );
      assert.deepEqual(
        (result.result.meta?.model_fallbacks as JsonObject[]).map(({ from, to }) => [from, to]),
        [['primary(high)', 'backup']],
      );
    }
});

test('A retry wait taking too much of the budget switches models, and the latest verdict decides the fallback', async () => {
  const run = async (
    fallbacks: { id: string; effort?: string }[],
    replies: Record<string, (step: number) => Response>,
    main: { id: string; effort?: string } = { id: 'primary' },
  ) => {
    const plan = prepareCombinedSearch(
      'q',
      {},
      {
        execution: { retries: 2 },
        providers: { model: { model: main, fallback_models: fallbacks } },
      },
      modelEnv,
      'en',
    );
    const calls: string[] = [];
    const time = controlledClock();
    const outcome = await combinedSearch(
      plan,
      new AbortController().signal,
      'en',
      {},
      {
        clock: time.clock,
        transport: async (_url, init) => {
          const body = JSON.parse(init!.body as string);
          const label = `${body.model}${body.reasoning?.effort ? `(${body.reasoning.effort})` : ''}`;
          const step = calls.filter((entry) => entry === label).length;
          calls.push(label);
          return replies[label]!(step);
        },
      },
    );
    return { calls, time, outcome };
  };
  const retry = (status: number, retryAfter: string) =>
    Response.json(
      { error: { param: 'model' } },
      { status, headers: { 'retry-after': retryAfter } },
    );
  const effort = () =>
    Response.json(
      { error: { code: 'unsupported_value', param: 'reasoning_effort' } },
      { status: 422 },
    );
  const large = await run([{ id: 'backup' }], {
    primary: () => retry(429, '180'),
    backup: () => Response.json(response()),
  });
  assert.deepEqual(large.calls, ['primary', 'backup']);
  assert.deepEqual(large.time.waits, []);
  assert.equal(large.outcome.exitCode, 0);
  const small = await run([{ id: 'backup' }], {
    primary: (step) => (step ? Response.json(response()) : retry(429, '60')),
    backup: () => Response.json(response()),
  });
  assert.deepEqual(small.calls, ['primary', 'primary']);
  assert.deepEqual(small.time.waits, [60_000]);
  assert.equal(small.outcome.exitCode, 0);
  const undecided = await run([{ id: 'backup' }], {
    primary: (step) =>
      step
        ? Response.json(response())
        : Response.json({ error: {} }, { status: 503, headers: { 'retry-after': '200' } }),
    backup: () => Response.json(response()),
  });
  assert.deepEqual(undecided.calls, ['primary', 'primary']);
  assert.deepEqual(undecided.time.waits, [200_000]);
  assert.equal(undecided.outcome.exitCode, 0);
  const interrupted = await run([], {
    primary: (step) => (step ? Response.json(response()) : interruptedResponse(503, '7')),
  });
  assert.deepEqual(interrupted.time.waits, [7000]);
  assert.equal(interrupted.outcome.exitCode, 0);
  const mixed = await run([{ id: 'backup' }], {
    primary: (step) => (step ? Response.json({ error: {} }, { status: 500 }) : retry(429, '1')),
    backup: () => Response.json(response()),
  });
  assert.deepEqual(mixed.calls, ['primary', 'primary', 'primary', 'backup']);
  assert.equal(mixed.outcome.exitCode, 0);
  const refused = await run([{ id: 'backup' }], {
    primary: (step) =>
      step
        ? Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 })
        : retry(429, '1'),
    backup: () => Response.json(response()),
  });
  assert.deepEqual(refused.calls, ['primary', 'primary']);
  assert.equal(refused.outcome.result.error?.code, 'AUTHENTICATION_ERROR');
  const later = await run([{ id: 'backup' }, { id: 'third' }], {
    primary: effort,
    backup: () => retry(429, '200'),
    third: () => Response.json(response()),
  });
  assert.deepEqual(later.calls, ['primary', 'backup', 'third']);
  assert.deepEqual(later.time.waits, []);
  assert.equal(later.outcome.exitCode, 0);
  const last = await run([{ id: 'backup' }], {
    primary: effort,
    backup: (step) => (step ? Response.json(response()) : retry(429, '200')),
  });
  assert.deepEqual(last.calls, ['primary', 'backup', 'backup']);
  assert.deepEqual(last.time.waits, [200_000]);
  assert.equal(last.outcome.exitCode, 0);
  const alone = await run([], {
    primary: () => retry(429, '100'),
  });
  assert.deepEqual(alone.calls, ['primary', 'primary', 'primary']);
  assert.deepEqual(alone.time.waits, [100_000, 100_000]);
  assert.equal(alone.outcome.exitCode, 4);
  const replaced = await run(
    [{ id: 'primary', effort: 'low' }],
    {
      'primary(high)': (step) =>
        step === 0
          ? Response.json(
              { error: { param: 'model' } },
              { status: 429, headers: { 'retry-after': '1' } },
            )
          : effort(),
      'primary(low)': () => Response.json(response()),
    },
    { id: 'primary', effort: 'high' },
  );
  assert.deepEqual(replaced.calls, ['primary(high)', 'primary(high)', 'primary(low)']);
  assert.equal(replaced.outcome.exitCode, 0);
});

test('Model retries preserve settings, per-candidate counts and Exa is never restarted by fallback', async () => {
  for (const retries of [0, 2]) {
    const plan = prepareCombinedSearch(
      'q',
      { sources: 'model,exa' },
      {
        execution: { retries },
        providers: {
          model: {
            model: { id: 'primary', effort: 'high' },
            fallback_models: [{ id: 'backup', effort: 'low' }],
          },
        },
      },
      { ...modelEnv, UNISEARCH_EXA_API_KEY: 'fixture-exa' },
      'en',
    );
    const time = controlledClock();
    const record: JsonObject = {};
    const bodies: any[] = [];
    let exaCalls = 0;
    const outcome = await combinedSearch(plan, new AbortController().signal, 'en', record, {
      clock: time.clock,
      transport: async (url, init) => {
        if (String(url).endsWith('/search')) {
          exaCalls++;
          return Response.json({ results: [] });
        }
        const body = JSON.parse(init!.body as string);
        bodies.push(body);
        return body.model === 'primary'
          ? Response.json(
              { error: { param: 'model', message: 'temporarily unavailable' } },
              { status: 503 },
            )
          : Response.json(response());
      },
    });
    assert.equal(outcome.exitCode, 0);
    assert.equal(exaCalls, 1);
    assert.equal(bodies.length, retries + 2);
    for (const body of bodies.slice(0, -1)) assert.deepEqual(body, bodies[0]);
    assert.equal(bodies.at(-1).reasoning.effort, 'low');
    assert.deepEqual(time.waits, retries ? [1000, 2000] : []);
    assert.equal((record.attempts as JsonObject[]).length, retries + 3);
  }
});

test('Generic connection failures, policy refusals and account errors never cause model fallback', async () => {
  const plan = prepareCombinedSearch(
    'q',
    {},
    { execution: { retries: 0 }, providers: { model: { fallback_models: [{ id: 'backup' }] } } },
    modelEnv,
    'en',
  );
  for (const body of [
    { ...response(), status: 'failed' },
    { ...response(), status: 'incomplete', incomplete_details: { reason: 'content_filter' } },
    { ...response(), error: { code: 'insufficient_quota', message: 'quota' } },
  ]) {
    let calls = 0;
    const outcome = await combinedSearch(
      plan,
      new AbortController().signal,
      'en',
      {},
      {
        transport: async () => {
          calls++;
          return Response.json(body);
        },
      },
    );
    assert.equal(outcome.exitCode, 4);
    assert.equal(calls, 1);
    assert.equal(outcome.result.meta, undefined);
  }
  for (const code of ['ENOTFOUND', 'ECONNRESET']) {
    let calls = 0;
    const outcome = await combinedSearch(
      plan,
      new AbortController().signal,
      'en',
      {},
      {
        transport: async () => {
          calls++;
          throw new TypeError('fetch failed', {
            cause: Object.assign(new Error('private'), { code }),
          });
        },
      },
    );
    assert.equal(outcome.result.error?.code, 'NETWORK_ERROR');
    assert.equal(calls, 1);
  }
});

test('Responses reports rate limits in HTTP 200 and retries only before text starts', async () => {
  const headers = { 'retry-after': '7' };
  for (const format of ['json', 'stream', 'stream-after-text'] as const) {
    const request = prepare({}, { stream: format !== 'json' });
    const error = { code: 'rate_limit_exceeded', message: 'Fixture rate limit' };
    const failed = { status: 'failed', error };
    const hasText = format === 'stream-after-text';
    const context: AttemptContext = { signal: new AbortController().signal };
    const result = await requestModel(
      request,
      request.candidates[0],
      'prompt',
      context,
      'en',
      async () => {
        if (format === 'json') return Response.json(failed, { headers });
        const text = hasText ? textDelta('responses', 'partial answer') : '';
        return new Response(text + event({ type: 'response.failed', response: failed }), {
          headers: { ...headers, 'content-type': 'text/event-stream' },
        });
      },
    );
    assert.equal(result.outcome.exitCode, 4);
    assert.equal(result.outcome.result.error?.code, 'RATE_LIMITED');
    assert.equal(result.outcome.result.error?.details?.upstream_code, error.code);
    assert.equal(result.outcome.result.data, undefined);
    assert.equal(result.retry, !hasText);
    assert.equal(context.retryAfterHeader, headers['retry-after']);
    assert.equal(result.fallback, hasText ? undefined : 'model');
  }
});

test('Model requests retain upstream error details from JSON and SSE', async () => {
  for (const [protocol, format, code, expected] of [
    ['responses', 'sse', 'model_not_found', 'MODEL_UNAVAILABLE'],
    ['responses', 'json', 'insufficient_quota', 'QUOTA_EXCEEDED'],
    ['responses', 'incomplete', 'fixture-model-key', 'UPSTREAM_ERROR'],
    ['chat-completions', 'sse', 429, 'UPSTREAM_ERROR'],
    ['chat-completions', 'sse-choice', 'model_not_found', 'MODEL_UNAVAILABLE'],
    ['chat-completions', 'choice', 502, 'UPSTREAM_ERROR'],
  ] as const) {
    const request = prepare(
      { providers: { model: { protocol } } },
      { stream: format !== 'choice' },
    );
    const result = await requestModel(
      request,
      request.candidates[0],
      'prompt',
      { signal: new AbortController().signal },
      'en',
      async () => {
        const error = { code, message: 'fixture-model-key details' };
        if (format === 'incomplete')
          return Response.json({ status: 'incomplete', incomplete_details: { reason: code } });
        if (format === 'json') return Response.json({ error });
        if (format === 'choice')
          return Response.json({
            choices: [
              { message: { role: 'assistant', content: 'partial' }, finish_reason: 'error', error },
            ],
          });
        const choice = { index: 0, finish_reason: 'error', delta: { content: '' } };
        let body;
        if (protocol === 'responses') body = { type: 'response.failed', response: { error } };
        else if (format === 'sse-choice') body = { choices: [{ ...choice, error }] };
        else body = { error, choices: [choice] };
        return new Response(event(body), { headers: { 'content-type': 'text/event-stream' } });
      },
    );
    assert.equal(result.outcome.result.error?.code, expected);
    assert.equal(
      result.outcome.result.error?.details?.upstream_code,
      format === 'incomplete' ? '[REDACTED]' : code,
    );
    if (format === 'incomplete') assert.equal(result.fallback, 'candidate');
    else assert.equal(result.fallback, expected === 'MODEL_UNAVAILABLE' ? 'model' : undefined);
    assert.doesNotMatch(JSON.stringify(result), /fixture-model-key/);
  }
});

test('Model attempts can exceed 30 seconds, explicit 600-second budgets remain shared and exhaustion prevents fallback', async () => {
  for (const elapsed of [31000, 599000, 600000]) {
    const time = controlledClock();
    const record: JsonObject = {};
    let calls = 0;
    const plan = prepareCombinedSearch(
      'q',
      { timeout: 600 },
      { providers: { model: { fallback_models: [{ id: 'backup' }] } } },
      modelEnv,
      'en',
    );
    const outcome = await combinedSearch(plan, new AbortController().signal, 'en', record, {
      clock: time.clock,
      transport: async () => {
        calls++;
        time.advance(elapsed);
        return Response.json(response());
      },
    });
    assert.equal(outcome.exitCode, elapsed === 600000 ? 4 : 0);
    assert.deepEqual(time.caps, [600000]);
    assert.equal(calls, 1);
    assert.equal(time.live(), 0);
  }
});

test('Invalid model options are reported before missing connection settings', () => {
  for (const options of [{ model: '' }, { model: 'two words' }, { effort: ' ' }]) {
    assert.throws(
      () => prepareModel('q', options, {}, {}, 'en'),
      (error) =>
        error instanceof AppError &&
        error.code === 'INVALID_ARGUMENT' &&
        error.details?.option === ('model' in options ? '--model' : '--effort'),
    );
  }
});

test('Non-finite nested tool parameters fail locally instead of being sent as null', () => {
  const tools = '[{"type":"hosted","options":{"limits":[1e400]}}]';
  rejects(() => parseInput(fieldAt('providers.model.tools'), tools), 'INVALID_ARGUMENT');
  rejects(() => prepare({ providers: { model: { tools: JSON.parse(tools) } } }));
  const valid = [{ type: 'hosted', options: { limits: [1e300, null, 0] } }];
  assert.deepEqual(prepare({ providers: { model: { tools: valid } } }).tools, valid);
});
