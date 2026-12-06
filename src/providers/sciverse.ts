import { fieldAt, hasNonfiniteNumber, isObject } from '../config/fields.js';
import type { ResolvedField } from '../config/resolve.js';
import { operationConfig } from '../config/status.js';
import type { OperationDefinition } from '../config/status.js';
import { AppError, failure } from '../errors.js';
import type { AttemptContext, AttemptResult } from '../execution.js';
import type { Language, MessageKey } from '../i18n/messages.js';
import type { OutputFile } from '../output/file.js';
import { success } from '../result.js';
import type { JsonObject, JsonValue } from '../result.js';
import {
  configuredSecrets,
  redactDiagnostics,
  redactSecrets,
  transportError,
} from './transport.js';
import { responseData } from './sciverse-response.js';

const provider = 'sciverse';
const endpoints = {
  catalog: 'meta-catalog',
  search: 'meta-search',
  semantic: 'agentic-search',
  read: 'content',
  relations: 'meta-paper-relations',
  resource: 'resource',
};
export type Operation = keyof typeof endpoints;
export const operations: OperationDefinition[] = Object.keys(endpoints).map((operation) => ({
  provider,
  operation,
  required: [
    'providers.sciverse.api_key',
    'providers.sciverse.base_url',
    'execution.timeout_seconds',
    'execution.retries',
  ],
}));

const collections = ['papers', 'authors', 'sources'] as const;
const boosts = ['NONE', 'MILD', 'STRONG'] as const;
const relations = {
  citations: 'CITATIONS',
  references: 'REFERENCES',
  'related-works': 'RELATED_WORKS',
} as const;
const sortOrders = ['SORT_ORDER_ASC', 'SORT_ORDER_DESC'] as const;
const filterOperators = [
  'EQ',
  'NE',
  'GT',
  'GTE',
  'LT',
  'LTE',
  'IN',
  'NIN',
  'CONTAINS',
  'MATCH',
  'MATCH_PHRASE',
].map((operator) => 'FILTER_OP_' + operator);

export interface Options {
  timeout?: number;
  collection?: string;
  includeSampleValues?: boolean;
  doi?: string;
  yearFrom?: string;
  yearTo?: string;
  fields?: string;
  filters?: string;
  sort?: string;
  page?: string;
  limit?: string;
  cursor?: string;
  allowRelaxation?: boolean;
  freshnessBoost?: string;
  impactBoost?: string;
  languageAffinity?: string;
  topK?: string;
  subQueries?: string;
  offset?: string;
  full?: boolean;
  relation?: string;
  type?: string;
  output?: string;
}

export interface Request {
  operation: Operation;
  url: string;
  args: JsonObject;
  method: 'GET' | 'POST';
  apiKey: string;
  secrets: string[];
  timeout: number;
  retries: number;
  requestLimit: number;
}

function invalidOption(
  option: string,
  key: MessageKey = 'sciverseInvalidOption',
  extra: JsonObject = {},
): never {
  throw new AppError('INVALID_ARGUMENT', key, { option, ...extra });
}

function nonempty(value: string, option: string): string {
  if (!value.trim()) invalidOption(option);
  return value;
}

function integer(
  value: string,
  option: string,
  minimum = Number.MIN_SAFE_INTEGER,
  maximum?: number,
): number {
  const number = Number(value);
  if (
    !/^-?\d+$/.test(value) ||
    !Number.isSafeInteger(number) ||
    number < minimum ||
    (maximum !== undefined && number > maximum)
  ) {
    if (maximum !== undefined) invalidOption(option, 'sciverseIntegerRange', { minimum, maximum });
    if (minimum === 0) invalidOption(option, 'sciverseNonnegativeInteger', { minimum });
    if (minimum === 1) invalidOption(option, 'sciversePositiveInteger', { minimum });
    invalidOption(option, 'sciverseInteger');
  }
  return number;
}

function enumeration<T extends string>(value: string, allowed: readonly T[], option: string): T {
  if (!allowed.some((entry) => entry === value))
    invalidOption(option, 'sciverseEnum', { allowed: allowed.join(', ') });
  return value as T;
}

function json(value: string, option: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    invalidOption(option, 'sciverseJson');
  }
  if (hasNonfiniteNumber(parsed)) invalidOption(option, 'sciverseJson');
  return parsed;
}

function metaArray(value: string, name: 'filters' | 'sort'): JsonObject[] {
  const option = '--' + name;
  const structureError = name === 'filters' ? 'sciverseFiltersArray' : 'sciverseSortArray';
  const data = json(value, option);
  if (!Array.isArray(data)) invalidOption(option, structureError);
  return data.map((entry: unknown): JsonObject => {
    if (!isObject(entry) || typeof entry.field !== 'string' || !entry.field.trim())
      invalidOption(option, structureError);
    if (name === 'filters') {
      if (
        !Object.hasOwn(entry, 'value') ||
        Object.keys(entry).some((key) => !['field', 'operator', 'value'].includes(key))
      )
        invalidOption(option, structureError);
      const operator = entry.operator === undefined ? 'FILTER_OP_EQ' : entry.operator;
      if (typeof operator !== 'string') invalidOption(option, structureError);
      return {
        field: entry.field,
        operator: enumeration(operator, filterOperators, option),
        value: entry.value as JsonValue,
      };
    }
    if (Object.keys(entry).some((key) => !['field', 'order'].includes(key)))
      invalidOption(option, structureError);
    const order = entry.order === undefined ? 'SORT_ORDER_DESC' : entry.order;
    if (typeof order !== 'string') invalidOption(option, structureError);
    return { field: entry.field, order: enumeration(order, sortOrders, option) };
  });
}

function semanticFilters(value: string): JsonObject {
  const parsed = json(value, '--filters');
  if (!isObject(parsed)) invalidOption('--filters', 'sciverseFilterObject');
  if (Object.hasOwn(parsed, 'doc_id')) {
    const original = parsed.doc_id;
    const ids = Array.isArray(original) ? original : [original];
    if (!ids.every((id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id)))
      invalidOption('--filters', 'sciverseDocFilter');
    if (Array.isArray(original)) parsed.doc_id = [...new Set(ids)];
  }
  return parsed as JsonObject;
}

function argumentsFor(
  operation: Operation,
  value: string | undefined,
  options: Options,
): JsonObject {
  switch (operation) {
    case 'catalog':
      return {
        collection: enumeration(options.collection ?? 'papers', collections, '--collection'),
        ...(options.includeSampleValues ? { include_sample_values: true } : {}),
      };
    case 'search': {
      const collection = enumeration(options.collection ?? 'papers', collections, '--collection');
      for (const [option, entry] of [
        ['--doi', options.doi],
        ['--year-from', options.yearFrom],
        ['--year-to', options.yearTo],
        ['--freshness-boost', options.freshnessBoost],
        ['--impact-boost', options.impactBoost],
        ['--language-affinity', options.languageAffinity],
      ] as const)
        if (entry !== undefined && collection !== 'papers')
          invalidOption(option, 'sciversePapersOption');

      const page = integer(options.page ?? '1', '--page', 1);
      const limit = integer(options.limit ?? '10', '--limit', 1, 200);
      const query = value === undefined ? undefined : nonempty(value, 'QUERY');
      const cursor =
        options.cursor === undefined ? undefined : nonempty(options.cursor, '--cursor');
      if (cursor !== undefined && page > 1) invalidOption('--cursor', 'sciverseCursorPage');
      if (cursor === undefined && page * limit > 10_000)
        invalidOption('--page', 'sciverseShallowPage');

      const filters = options.filters === undefined ? [] : metaArray(options.filters, 'filters');
      if (options.doi !== undefined)
        filters.push({
          field: 'doi',
          operator: 'FILTER_OP_EQ',
          value: nonempty(options.doi, '--doi'),
        });
      const from =
        options.yearFrom === undefined ? undefined : integer(options.yearFrom, '--year-from');
      const to = options.yearTo === undefined ? undefined : integer(options.yearTo, '--year-to');
      if (from !== undefined && to !== undefined && from > to)
        invalidOption('--year-from', 'sciverseYears');
      if (from !== undefined)
        filters.push({
          field: 'publication_published_year',
          operator: 'FILTER_OP_GTE',
          value: from,
        });
      if (to !== undefined)
        filters.push({ field: 'publication_published_year', operator: 'FILTER_OP_LTE', value: to });

      const sort = options.sort === undefined ? [] : metaArray(options.sort, 'sort');
      const ranking: JsonObject = {};
      for (const [option, key, entry] of [
        ['--freshness-boost', 'freshness_boost', options.freshnessBoost],
        ['--impact-boost', 'impact_boost', options.impactBoost],
        ['--language-affinity', 'language_affinity', options.languageAffinity],
      ] as const) {
        if (entry === undefined) continue;
        ranking[key] = enumeration(entry, boosts, option);
        if (entry !== 'NONE' && (query === undefined || sort.length || cursor !== undefined))
          invalidOption(option, 'sciverseBoostConflict');
      }
      const fields = options.fields?.split(',').map((value) => nonempty(value, '--fields').trim());
      return {
        collection,
        page,
        page_size: limit,
        allow_relaxation: options.allowRelaxation ?? false,
        ...(query === undefined ? {} : { query }),
        ...(cursor === undefined ? {} : { cursor }),
        ...(fields ? { fields } : {}),
        ...(filters.length ? { filters } : {}),
        ...(sort.length ? { sort } : {}),
        ...ranking,
      };
    }
    case 'semantic': {
      const query = nonempty(value!, 'QUERY');
      let length = 0;
      for (const _ of query) if (++length > 4096) invalidOption('QUERY', 'sciverseQueryLength');
      return {
        query,
        top_k: integer(options.topK ?? '10', '--top-k', 1, 100),
        sub_queries: integer(options.subQueries ?? '0', '--sub-queries', 0, 4),
        ...(options.filters === undefined ? {} : { filters: semanticFilters(options.filters) }),
      };
    }
    case 'read':
      if (options.full && (options.offset !== undefined || options.limit !== undefined))
        invalidOption('--full', 'sciverseFullConflict');
      return {
        doc_id: nonempty(value!, 'DOC_ID'),
        ...(options.full
          ? {}
          : {
              offset: integer(options.offset ?? '0', '--offset', 0),
              limit: integer(options.limit ?? '4096', '--limit', 1, 524_288),
            }),
      };
    case 'relations':
      return {
        unique_id: nonempty(value!, 'UNIQUE_ID'),
        relation:
          relations[
            enumeration(
              options.relation ?? 'citations',
              ['citations', 'references', 'related-works'],
              '--relation',
            )
          ],
        page: integer(options.page ?? '1', '--page', 1),
        page_size: integer(options.limit ?? '25', '--limit', 1, 200),
      };
    case 'resource': {
      const fileName = nonempty(value!, 'RESOURCE');
      const type = enumeration(options.type ?? 'image', ['image', 'file'], '--type');
      if (!options.output?.trim()) invalidOption('--output', 'sciverseOutputRequired');
      if (
        type === 'image' &&
        (fileName.startsWith('/') ||
          fileName.includes('\\') ||
          /^[a-z][a-z\d+.-]*:/i.test(fileName) ||
          fileName.split('/').includes('..'))
      )
        invalidOption('RESOURCE', 'sciverseResourcePath');
      return { file_name: fileName, type, ...(type === 'file' ? { collection: 'papers' } : {}) };
    }
  }
}

export function prepare(
  operation: Operation,
  value: string | undefined,
  options: Options,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
): Request {
  const args = argumentsFor(operation, value, options);
  const overrides: Record<string, ResolvedField> = {};
  if (options.timeout !== undefined) {
    const field = fieldAt('execution.timeout_seconds');
    overrides[field.path] = { field, value: options.timeout, source: 'cli', problems: [] };
  }
  const settings = operationConfig(
    values,
    env,
    language,
    operations.find((item) => item.operation === operation)!,
    overrides,
  );
  const base = settings['providers.sciverse.base_url'].value as string;
  const apiKey = settings['providers.sciverse.api_key'].value as string;
  const timeout = settings['execution.timeout_seconds'].value as number;
  const retries = settings['execution.retries'].value as number;
  const method =
    operation === 'catalog' || operation === 'read' || operation === 'resource' ? 'GET' : 'POST';
  const url = new URL(base.replace(/\/+$/, '') + '/' + endpoints[operation]);
  if (method === 'GET')
    for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value));
  let requestLimit = 30;
  if (operation === 'resource' || (operation === 'read' && options.full)) requestLimit = timeout;
  else if (operation === 'semantic' || operation === 'read') requestLimit = 60;
  return {
    operation,
    args,
    method,
    url: url.toString(),
    apiKey,
    timeout,
    retries,
    requestLimit,
    secrets: configuredSecrets(values, env),
  };
}

const transient = new Set([500, 502, 503, 504]);

function statusError(
  status: number,
  operation: Operation,
  code: unknown,
): [AppError['code'], MessageKey] {
  if (operation === 'semantic' && code === 'EMPTY_RESULT' && (status === 200 || status === 400))
    return ['CONTENT_UNAVAILABLE', 'sciverseNoPassages'];
  if (status === 400) return ['INVALID_ARGUMENT', 'sciverseArgument'];
  if (status === 401) return ['AUTHENTICATION_ERROR', 'sciverseAuth'];
  if (status === 403) return ['ACCESS_DENIED', 'sciverseAccess'];
  if (status === 404) {
    if (operation === 'read') return ['CONTENT_UNAVAILABLE', 'sciverseReadUnavailable'];
    if (operation === 'relations') return ['CONTENT_UNAVAILABLE', 'sciversePaperNotFound'];
    if (operation === 'resource') return ['CONTENT_UNAVAILABLE', 'sciverseResourceNotFound'];
  }
  if (status === 429) return ['RATE_LIMITED', 'sciverseRate'];
  return ['UPSTREAM_ERROR', 'sciverseUpstream'];
}

export async function request(
  request: Request,
  context: AttemptContext,
  language: Language,
  options: { transport?: typeof fetch; diagnostics?: JsonObject; file?: OutputFile } = {},
): Promise<AttemptResult<JsonObject>> {
  const safe = (value: string) => redactDiagnostics(value, request.secrets) as string;
  const redactFields = (object: JsonObject): JsonObject =>
    Object.fromEntries(
      Object.entries(object).map(([key, value]) => [key, redactSecrets(value, request.secrets)]),
    );
  const { operation, args } = request;
  const details = () => ({
    provider,
    operation,
    ...(context.httpStatus === undefined ? {} : { http_status: context.httpStatus }),
    ...(context.requestId ? { request_id: context.requestId } : {}),
  });
  context.operation = operation;
  try {
    const image = args.type === 'image';
    const resourceMime = image ? 'image/*' : 'application/pdf, application/octet-stream';
    const response = await (options.transport ?? fetch)(request.url, {
      method: request.method,
      headers: {
        Accept: operation === 'resource' ? resourceMime : 'application/json',
        Authorization: 'Bearer ' + request.apiKey,
        ...(request.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(request.method === 'POST' ? { body: JSON.stringify(args) } : {}),
      redirect: 'manual',
      signal: context.signal,
    });
    context.httpStatus = response.status;
    const retry = transient.has(response.status);
    context.retryAllowed = response.status === 200 || retry;
    const id = response.headers.get('x-request-id');
    if (id?.trim()) context.requestId = safe(id);
    if (operation === 'resource' && response.ok) {
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      const validMime =
        mime &&
        (image
          ? /^image\/[^/\s]+$/.test(mime)
          : ['application/pdf', 'application/octet-stream'].includes(mime));
      if (response.status !== 200 || !validMime || !response.body) {
        context.retryAllowed = false;
        await response.body?.cancel();
        throw new AppError('INVALID_RESPONSE', 'sciverseInvalidResource');
      }
      const file = options.file!;
      const bytes = await file.stage(response.body, context.signal);
      if (!bytes) throw new AppError('INVALID_RESPONSE', 'sciverseInvalidResource');
      return {
        outcome: success({
          provider,
          type: args.type,
          file_name: redactSecrets(args.file_name, request.secrets),
          path: file.path,
          mime_type: mime,
          bytes,
        }),
        retry: false,
      };
    }
    let raw: ArrayBuffer | undefined;
    let bodyReadCode: JsonValue | undefined;
    try {
      raw = await response.arrayBuffer();
    } catch (error) {
      if (response.status === 200) throw error;
      const mapped = transportError(error, context, provider, 'sciverseNetwork', safe);
      if (!mapped) throw error;
      bodyReadCode = mapped.error.details?.system_code;
    }
    let body: unknown;
    if (raw !== undefined) {
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      } catch {
        body = undefined;
      }
    }
    const object = isObject(body) ? (body as JsonObject) : undefined;
    if (!context.requestId && typeof object?.request_id === 'string' && object.request_id.trim())
      context.requestId = safe(object.request_id);
    const upstreamError = isObject(object?.error) ? object.error : object;
    const code = upstreamError?.code;
    const biz = object?.biz_code;
    const successCode = code === undefined || code === 'SUCCESS' || code === 0;
    if (
      operation !== 'resource' &&
      response.status === 200 &&
      successCode &&
      (biz === undefined || biz === 0)
    ) {
      const { data, diagnostics } = responseData(operation, args, object);
      if (options.diagnostics) Object.assign(options.diagnostics, redactFields(diagnostics));
      return {
        outcome: success({ provider, ...redactFields(data) }),
        retry: false,
      };
    }

    const [name, key] = statusError(response.status, operation, code);
    const errorCode = successCode ? biz : code;
    context.retryAllowed = retry;
    const diagnostic: JsonObject = details();
    if (bodyReadCode !== undefined) diagnostic.system_code = bodyReadCode;
    if (typeof errorCode === 'string') diagnostic.upstream_code = safe(errorCode);
    else if (typeof errorCode === 'number' && Number.isFinite(errorCode))
      diagnostic.upstream_code = errorCode;
    if (typeof upstreamError?.message === 'string')
      diagnostic.upstream_message = safe(upstreamError.message);
    const error = new AppError(name, key, diagnostic);
    const after = retry ? response.headers.get('retry-after') : null;
    return {
      outcome: failure(error, language),
      retry,
      ...(after !== null ? { retryAfter: after } : {}),
    };
  } catch (error) {
    if (error instanceof AppError) {
      if (error.code !== 'INVALID_RESPONSE' && error.code !== 'CONTENT_UNAVAILABLE') throw error;
      return {
        outcome: failure(
          new AppError(error.code, error.key, { ...details(), ...error.details }),
          language,
        ),
        retry: false,
      };
    }
    const mapped = transportError(error, context, provider, 'sciverseNetwork', safe);
    if (!mapped) throw error;
    return { outcome: failure(mapped.error, language), retry: mapped.retry };
  }
}
