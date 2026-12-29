import { fieldAt, isObject, parseInput } from '../config/fields.js';
import { operationConfig } from '../config/status.js';
import type { OperationDefinition } from '../config/status.js';
import type { ResolvedField } from '../config/resolve.js';
import { AppError, failure, httpFailure } from '../errors.js';
import type { AttemptContext, AttemptResult } from '../execution.js';
import { colon, text } from '../i18n/messages.js';
import type { Language, MessageKey } from '../i18n/messages.js';
import { success } from '../result.js';
import type { JsonObject, Outcome } from '../result.js';
import { validPageUrl } from './firecrawl-response.js';
import { configuredSecrets, redactDiagnostics, transportError } from './transport.js';

export const keenableRequestLimit = 60;

export const keenableSearch: OperationDefinition = {
  provider: 'keenable',
  operation: 'search',
  required: [
    'providers.keenable.api_key',
    'providers.keenable.base_url',
    'providers.keenable.search.limit',
    'providers.keenable.search.mode',
    'execution.timeout_seconds',
    'execution.retries',
  ],
};
export const keenableFetch: OperationDefinition = {
  provider: 'keenable',
  operation: 'fetch',
  required: [
    'providers.keenable.api_key',
    'providers.keenable.base_url',
    'execution.timeout_seconds',
    'execution.retries',
  ],
};
export const keenableOperations = [keenableSearch, keenableFetch];

export interface SearchOptions {
  limit?: string;
  mode?: string;
  site?: string;
  excludeDomains?: string;
  publishedAfter?: string;
  publishedBefore?: string;
  acquiredAfter?: string;
  acquiredBefore?: string;
  queryTime?: string;
  snippetMaxLength?: string;
  objective?: string;
  cards?: boolean;
  moderation?: string;
  timeout?: number;
}
export interface FetchOptions {
  maxChars?: string;
  prompt?: string;
  links?: string;
  images?: string;
  maxAgeHours?: string;
  timeout?: number;
}
export interface SearchRequest {
  url: string;
  apiKey: string;
  readsPage: boolean;
  body: JsonObject;
  timeout: number;
  retries: number;
  secrets: string[];
}
export interface FetchRequest extends SearchRequest {
  urls: string[];
}

export type SearchResult = JsonObject & {
  url: string;
  title?: string;
  published_date?: string;
  acquired_at?: string;
  snippet?: string;
};
export type SearchNotice = JsonObject & { code: string; path: string; message: string };
export type SearchData = JsonObject & {
  provider: 'keenable';
  results: SearchResult[];
  warnings?: SearchNotice[];
  warning?: string;
};
export type FetchPage = JsonObject & {
  url: string;
  title?: string;
  published_date?: string;
  author?: string;
  text: string;
  links?: { url: string; text: string | null }[];
  images?: { url: string; alt: string | null }[];
  truncated?: boolean;
  total_chars?: number;
  stale?: boolean;
};
export type FetchData = JsonObject & {
  provider: 'keenable';
  results: FetchPage[];
  warnings?: string[];
};

function invalid(key: MessageKey, option: string): never {
  throw new AppError('INVALID_ARGUMENT', key, { option });
}

function excludeDomainList(input: string): string[] {
  const list = input.split(',').map((item) => item.trim());
  if (list.length > 2000 || list.some((item) => !item || Buffer.byteLength(item) > 2048))
    invalid('keenableDomains', '--exclude-domains');
  return list;
}

function integerOption(
  input: string | undefined,
  option: string,
  minimum: number,
  maximum: number | undefined,
  key: MessageKey,
): number | undefined {
  if (input === undefined) return undefined;
  try {
    return parseInput(
      { path: option, kind: 'integer', minimum, maximum, invalidMessage: key },
      input,
    ) as number;
  } catch (error) {
    if (error instanceof AppError) invalid(key, option);
    throw error;
  }
}

function connection(
  definition: OperationDefinition,
  timeout: number | undefined,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
  overrides: Record<string, ResolvedField> = {},
) {
  if (timeout !== undefined) {
    const field = fieldAt('execution.timeout_seconds');
    overrides[field.path] = { field, value: timeout, source: 'cli', problems: [] };
  }
  const settings = operationConfig(values, env, language, definition, overrides);
  const base = settings['providers.keenable.base_url'].value as string;
  return {
    settings,
    request: {
      url: `${base.replace(/\/+$/, '')}/v1/${definition.operation}`,
      apiKey: settings['providers.keenable.api_key'].value as string,
      secrets: configuredSecrets(values, env),
      timeout: settings['execution.timeout_seconds'].value as number,
      retries: settings['execution.retries'].value as number,
    },
  };
}

export function prepareSearch(
  query: string,
  options: SearchOptions,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
): SearchRequest {
  const term = query.trim();
  if (!term) throw new AppError('INVALID_ARGUMENT', 'emptyQuery');
  const overrides: Record<string, ResolvedField> = {};
  for (const [path, input, option] of [
    ['providers.keenable.search.limit', options.limit, '--limit'],
    ['providers.keenable.search.mode', options.mode, '--mode'],
  ] as const) {
    if (input === undefined) continue;
    const field = fieldAt(path);
    try {
      const value = parseInput(field, input);
      overrides[path] = { field, value, source: 'cli', problems: [] };
    } catch (error) {
      if (error instanceof AppError) invalid(error.key, option);
      throw error;
    }
  }
  const snippetMaxLength = integerOption(
    options.snippetMaxLength,
    '--snippet-max-length',
    180,
    10000,
    'keenableSnippetLength',
  );
  const filters: JsonObject = {};
  if (options.site !== undefined) {
    const site = options.site.trim();
    if (!site || /[\s?#]/u.test(site) || site.includes('://')) invalid('keenableSite', '--site');
    filters.site = site;
  }
  if (options.excludeDomains !== undefined)
    filters.exclude_domains = excludeDomainList(options.excludeDomains);
  for (const [input, key, option] of [
    [options.publishedAfter, 'published_after', '--published-after'],
    [options.publishedBefore, 'published_before', '--published-before'],
    [options.acquiredAfter, 'acquired_after', '--acquired-after'],
    [options.acquiredBefore, 'acquired_before', '--acquired-before'],
    [options.queryTime, 'query_time', '--query-time'],
  ] as const) {
    if (input === undefined) continue;
    const value = input.trim();
    if (!value) invalid('keenableFilterValue', option);
    filters[key] = value;
  }
  if (options.objective !== undefined) {
    const objective = options.objective.trim();
    if ([...objective].length > 1000) invalid('keenableObjective', '--objective');
    if (objective) filters.objective = objective;
  }
  if (options.cards === false) filters.disable_cards = true;
  if (options.moderation !== undefined) {
    if (options.moderation !== 'moderate' && options.moderation !== 'strict')
      invalid('keenableModeration', '--moderation');
    filters.moderation = options.moderation;
  }
  const { settings, request } = connection(
    keenableSearch,
    options.timeout,
    values,
    env,
    language,
    overrides,
  );
  return {
    ...request,
    // Keenable bills a lone URL or site path as a fetch unless domain exclusions force search.
    readsPage:
      !filters.exclude_domains && (validPageUrl(term) || /^site:[^\s/]+\/\S+$/iu.test(term)),
    body: {
      query,
      max_results: settings['providers.keenable.search.limit'].value as number,
      mode: settings['providers.keenable.search.mode'].value as string,
      snippet_max_length: snippetMaxLength ?? 1000,
      ...filters,
    },
  };
}

export function prepareFetch(
  urls: string[],
  options: FetchOptions,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
): FetchRequest {
  if (!urls.length || urls.length > 20) invalid('keenableUrlCount', 'URL');
  for (const url of urls) {
    if (!validPageUrl(url)) invalid('invalidPageUrl', 'URL');
    if ([...url].length > 8192) invalid('keenableUrlLength', 'URL');
  }
  const maxChars = integerOption(options.maxChars, '--max-chars', 1, undefined, 'keenableMaxChars');
  let prompt: string | undefined;
  if (options.prompt !== undefined) {
    prompt = options.prompt.trim();
    if (!prompt || [...prompt].length > 2000) invalid('keenablePrompt', '--prompt');
  }
  const links = integerOption(options.links, '--links', 1, 1000, 'keenableLinks');
  const images = integerOption(options.images, '--images', 0, 25, 'keenableImages');
  let maxAgeHours: number | undefined;
  if (options.maxAgeHours !== undefined) {
    const raw = options.maxAgeHours.trim();
    const value = /^-?(?:\d+\.?\d*|\.\d+)$/u.test(raw) ? Number(raw) : NaN;
    if (value !== -1 && !(value >= 0 && value <= 720))
      invalid('keenableMaxAgeHours', '--max-age-hours');
    maxAgeHours = value;
  }
  const { request } = connection(keenableFetch, options.timeout, values, env, language);
  const content: JsonObject = {
    ...(maxChars !== undefined ? { max_chars: maxChars } : {}),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(links !== undefined ? { links } : {}),
    ...(images !== undefined ? { images } : {}),
  };
  return {
    ...request,
    readsPage: true,
    urls,
    body: {
      urls,
      ...(Object.keys(content).length ? { content } : {}),
      ...(maxAgeHours !== undefined ? { retrieval: { max_age_hours: maxAgeHours } } : {}),
    },
  };
}

function responseError(key: MessageKey = 'keenableInvalidResponse'): AppError {
  return new AppError('INVALID_RESPONSE', key, { provider: 'keenable', http_status: 200 });
}

function optionalString(item: Record<string, unknown>, key: string): string | undefined {
  const value = item[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw responseError();
  return value.trim() ? value : undefined;
}

function noticesData(value: unknown): SearchNotice[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw responseError();
  const notices = value.map((entry): SearchNotice => {
    if (!isObject(entry)) throw responseError();
    const { code, path, message } = entry;
    if (typeof code !== 'string' || typeof path !== 'string' || typeof message !== 'string')
      throw responseError();
    return { code, path, message };
  });
  return notices.length ? notices : undefined;
}

export function searchData(body: unknown): SearchData {
  if (!isObject(body) || !Array.isArray(body.results))
    throw responseError('keenableInvalidResults');
  const results = body.results.map((item): SearchResult => {
    if (!isObject(item) || !validPageUrl(item.url) || typeof item.title !== 'string')
      throw responseError();
    const result: SearchResult = { url: item.url };
    if (item.title.trim()) result.title = item.title;
    const published = optionalString(item, 'published_at');
    if (published) result.published_date = published;
    const acquired = optionalString(item, 'acquired_at');
    if (acquired) result.acquired_at = acquired;
    const snippet = optionalString(item, 'snippet');
    if (snippet) result.snippet = snippet;
    return result;
  });
  const warnings = noticesData(body.warnings);
  const warning = optionalString(body, 'warning');
  return {
    provider: 'keenable',
    results,
    ...(warnings ? { warnings } : {}),
    ...(warning ? { warning } : {}),
  };
}

function pageReferences<T>(
  value: unknown,
  label: 'text' | 'alt',
  create: (url: string, caption: string | null) => T,
): T[] {
  if (!Array.isArray(value)) throw responseError();
  return value.map((entry) => {
    if (!isObject(entry) || typeof entry.url !== 'string' || !entry.url.trim())
      throw responseError();
    const caption = entry[label];
    if (caption !== null && typeof caption !== 'string') throw responseError();
    return create(entry.url, caption);
  });
}

type UrlFailure = {
  url: string;
  code: 'CONTENT_UNAVAILABLE' | 'INVALID_RESPONSE';
  message: string;
  details?: JsonObject & { retryable?: boolean; retry_after_seconds?: number };
};

function fetchPage(item: Record<string, unknown>, url: string): FetchPage {
  if (typeof item.content !== 'string') throw responseError();
  const page: FetchPage = { url, text: item.content };
  const title = optionalString(item, 'title');
  if (title) page.title = title;
  const published = optionalString(item, 'published_at');
  if (published) page.published_date = published;
  const author = optionalString(item, 'author');
  if (author) page.author = author;
  if (item.links !== undefined)
    page.links = pageReferences(item.links, 'text', (url, text) => ({ url, text }));
  if (item.images !== undefined)
    page.images = pageReferences(item.images, 'alt', (url, alt) => ({ url, alt }));
  for (const field of ['truncated', 'stale'] as const) {
    const value = item[field];
    if (value === undefined) continue;
    if (typeof value !== 'boolean') throw responseError();
    page[field] = value;
  }
  const total = item.total_chars;
  if (total !== undefined) {
    if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) throw responseError();
    page.total_chars = total;
  }
  return page;
}

function pageFailure(item: Record<string, unknown>, url: string, language: Language): UrlFailure {
  const { status, error } = item;
  if (
    (status !== 'invalid_url' && status !== 'no_content' && status !== 'failed') ||
    !isObject(error)
  )
    throw responseError();
  const details: JsonObject = {};
  if (error.status !== undefined) {
    if (
      typeof error.status !== 'number' ||
      !Number.isInteger(error.status) ||
      error.status < 100 ||
      error.status > 599
    )
      throw responseError();
    details.page_status = error.status;
  }
  const code = optionalString(error, 'code');
  if (code) details.upstream_code = code;
  const message = optionalString(error, 'message') ?? optionalString(error, 'error');
  if (message) details.upstream_message = message;
  if (typeof error.retryable === 'boolean') details.retryable = error.retryable;
  const wait = error.retry_after_seconds;
  if (typeof wait === 'number' && Number.isInteger(wait) && wait >= 1)
    details.retry_after_seconds = wait;
  return {
    url,
    code: 'CONTENT_UNAVAILABLE',
    message: text(language, 'keenableContentUnavailable'),
    ...(Object.keys(details).length ? { details } : {}),
  };
}

function pageError({ url, details, ...cause }: UrlFailure) {
  return { ...cause, details: { ...details, url } };
}

function failedBatch(failures: UrlFailure[], language: Language): Outcome<FetchData> {
  if (failures.length === 1) {
    return {
      result: { status: 'error', error: pageError(failures[0]) },
      exitCode: 4,
    };
  }
  const code = failures[0].code;
  return {
    result: {
      status: 'error',
      error: {
        code: failures.every((item) => item.code === code) ? code : 'UPSTREAM_ERROR',
        message: text(language, 'fetchAllFailed'),
        details: { failures },
      },
    },
    exitCode: 4,
  };
}

export function fetchData(
  body: unknown,
  request: { urls: string[] },
  language: Language,
): AttemptResult<FetchData> {
  if (!isObject(body) || !Array.isArray(body.results))
    return { outcome: failure(responseError('keenableInvalidResults'), language), retry: false };
  const results: FetchPage[] = [];
  const failures: UrlFailure[] = [];
  const warnings: string[] = [];
  const entries = body.results;
  let okCount = 0;
  for (const [index, url] of request.urls.entries()) {
    const item = entries[index];
    try {
      if (item === undefined) throw responseError('keenableMissingResult');
      if (!isObject(item)) throw responseError();
      // The batch status counts upstream successes, even if their contents are malformed.
      if (item.status === 'ok') okCount++;
      if (!validPageUrl(item.url)) throw responseError();
      if (item.status !== 'ok') {
        failures.push(pageFailure(item, url, language));
        continue;
      }
      const page = fetchPage(item, item.url);
      const prefix = request.urls.length > 1 ? `${page.url} · ` : '';
      for (const notice of noticesData(item.warnings) ?? [])
        warnings.push(`${prefix}[${notice.code}] ${notice.message}`);
      if (!page.text.trim()) {
        failures.push({
          url,
          code: 'CONTENT_UNAVAILABLE',
          message: text(language, 'keenableEmptyContent'),
        });
        continue;
      }
      if (page.truncated) {
        const total =
          page.total_chars === undefined
            ? ''
            : ` · ${text(language, 'keenableTotalChars')}${colon(language)}${page.total_chars}`;
        warnings.push(`${prefix}${text(language, 'keenableTruncatedWarning')}${total}`);
      }
      if (page.stale) warnings.push(`${prefix}${text(language, 'keenableStaleWarning')}`);
      results.push(page);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'INVALID_RESPONSE') throw error;
      failures.push({ url, code: error.code, message: text(language, error.key) });
    }
  }
  const data: FetchData | undefined = results.length
    ? { provider: 'keenable', results, ...(warnings.length ? { warnings } : {}) }
    : undefined;
  let status = 'partial';
  if (okCount === entries.length) status = 'ok';
  else if (okCount === 0) status = 'failed';
  const countMismatch = entries.length !== request.urls.length;
  if (countMismatch || body.status !== status) {
    const details: JsonObject = {
      http_status: 200,
      reason: countMismatch ? 'result_count_mismatch' : 'status_result_mismatch',
    };
    if (failures.length) {
      if (request.urls.length === 1) details.causes = [pageError(failures[0])];
      else details.failures = failures;
    }
    const key = countMismatch ? 'keenableResultCount' : 'keenableStatusMismatch';
    return {
      outcome: failure(
        new AppError('INVALID_RESPONSE', key, details),
        language,
        data ? success(data) : undefined,
      ),
      retry: false,
    };
  }
  if (data) {
    if (!failures.length) return { outcome: success(data), retry: false };
    return {
      outcome: {
        result: {
          status: 'partial',
          data,
          error: {
            code: 'PARTIAL_FAILURE',
            message: text(language, 'fetchPartial'),
            details: { failures },
          },
        },
        exitCode: 6,
      },
      retry: false,
    };
  }
  // A retry resubmits the entire batch. Honor the longest wait across failed pages.
  const outcome = failedBatch(failures, language);
  if (!failures.every(({ details }) => details?.retryable === true))
    return { outcome, retry: false };
  const wait = Math.max(...failures.map(({ details }) => details?.retry_after_seconds ?? 0));
  return { outcome, retry: true, ...(wait ? { retryAfter: String(wait) } : {}) };
}

export function httpError(
  status: number,
  body?: Record<string, unknown>,
): { code: AppError['code']; key: MessageKey; retry: boolean } {
  const type = typeof body?.type === 'string' ? body.type : undefined;
  const retry =
    typeof body?.retryable === 'boolean'
      ? body.retryable
      : status === 408 || status === 429 || (status >= 500 && status < 600);
  if (body?.code === 'private_url_not_allowed')
    return { code: 'INVALID_ARGUMENT', key: 'keenablePrivateUrl', retry: false };
  if (type === 'authentication_error' || (!type && status === 401))
    return { code: 'AUTHENTICATION_ERROR', key: 'keenableAuth', retry: false };
  if (type === 'billing_error' || (!type && status === 402))
    return { code: 'QUOTA_EXCEEDED', key: 'keenableQuota', retry: false };
  if (type === 'target_error')
    return { code: 'CONTENT_UNAVAILABLE', key: 'keenableContentUnavailable', retry };
  if (type === 'permission_error' || (!type && status === 403))
    return { code: 'ACCESS_DENIED', key: 'keenableAccess', retry: false };
  if (type === 'rate_limit_error' || (!type && status === 429))
    return { code: 'RATE_LIMITED', key: 'keenableRate', retry };
  if (type === 'api_error') return { code: 'UPSTREAM_ERROR', key: 'keenableUpstream', retry };
  if (type === 'invalid_request_error' || [400, 404, 405, 409, 413, 422].includes(status))
    return { code: 'INVALID_ARGUMENT', key: 'keenableArgument', retry };
  if (status === 408 || status === 504) return { code: 'TIMEOUT', key: 'requestTimeout', retry };
  return { code: 'UPSTREAM_ERROR', key: 'keenableUpstream', retry };
}

async function requestKeenable<T extends JsonObject>(
  request: SearchRequest,
  context: AttemptContext,
  language: Language,
  parse: (body: unknown, safe: (value: string) => string) => AttemptResult<T>,
  transport: typeof fetch,
): Promise<AttemptResult<T>> {
  const safe = (value: string) => redactDiagnostics(value, request.secrets) as string;
  // A fetch may still finish and bill every page after the client loses the response.
  context.retryAllowed = !request.readsPage;
  try {
    let response: Response;
    let bytes: ArrayBuffer;
    try {
      response = await transport(request.url, {
        method: 'POST',
        headers: {
          'X-API-Key': request.apiKey,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request.body),
        signal: context.signal,
        redirect: 'manual',
      });
      context.httpStatus = response.status;
      if (!request.readsPage)
        context.retryAllowed = response.status === 200 || httpError(response.status).retry;
      const id = response.headers.get('x-request-id');
      if (id) context.requestId = safe(id);
      bytes = await response.arrayBuffer();
    } catch (error) {
      const mapped = transportError(error, context, 'keenable', 'keenableNetwork', safe);
      if (!mapped) throw error;
      context.retryAllowed = mapped.retry;
      return { outcome: failure(mapped.error, language), retry: mapped.retry };
    }
    let body: unknown;
    let invalidBody = false;
    try {
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      invalidBody = true;
    }
    const record = isObject(body) ? body : undefined;
    if (typeof record?.id === 'string' && record.id) context.responseId = safe(record.id);
    if (!context.requestId && typeof record?.request_id === 'string' && record.request_id)
      context.requestId = safe(record.request_id);
    if (response.status === 200) {
      if (invalidBody) throw responseError();
      const attempt = parse(body, safe);
      context.retryAllowed = attempt.retry;
      const { result } = attempt.outcome;
      if (result.error) {
        if (context.requestId)
          result.error.details = { ...result.error.details, request_id: context.requestId };
        result.error = redactDiagnostics(result.error, request.secrets) as typeof result.error;
      }
      return attempt;
    }
    if (!record) invalidBody = true;
    const mapped = httpError(response.status, record);
    const retry =
      mapped.retry && (!request.readsPage || response.status < 500 || record?.retryable === true);
    context.retryAllowed = retry;
    const details: JsonObject = { provider: 'keenable' };
    if (mapped.code === 'CONTENT_UNAVAILABLE') details.page_status = response.status;
    else details.http_status = response.status;
    for (const [source, target] of [
      ['message', 'upstream_message'],
      ['error', 'upstream_message'],
      ['code', 'upstream_code'],
      ['type', 'upstream_type'],
      ['param', 'upstream_param'],
    ] as const) {
      const value = record?.[source];
      if (value === undefined || value === null || value === '' || details[target] !== undefined)
        continue;
      if (typeof value !== 'string') invalidBody = true;
      else details[target] = safe(value);
    }
    if (context.requestId) details.request_id = context.requestId;
    const retryAfter =
      response.headers.get('retry-after') ??
      (typeof record?.retry_after_seconds === 'number'
        ? String(record.retry_after_seconds)
        : undefined);
    return {
      outcome: httpFailure(mapped, details, language, invalidBody),
      retry,
      ...(retryAfter !== undefined ? { retryAfter } : {}),
    };
  } catch (error) {
    if (context.signal.aborted) throw error;
    context.retryAllowed = false;
    const outcome = failure<T>(error, language);
    if (context.requestId && outcome.result.error)
      outcome.result.error.details = {
        ...outcome.result.error.details,
        request_id: context.requestId,
      };
    return { outcome, retry: false };
  }
}

export function requestSearch(
  request: SearchRequest,
  context: AttemptContext,
  language: Language,
  transport: typeof fetch = fetch,
): Promise<AttemptResult<SearchData>> {
  return requestKeenable(
    request,
    context,
    language,
    (body, safe) => {
      const data = searchData(body);
      for (const notice of data.warnings ?? []) {
        notice.code = safe(notice.code);
        notice.path = safe(notice.path);
        notice.message = safe(notice.message);
      }
      if (data.warning) data.warning = safe(data.warning);
      return { outcome: success(data), retry: false };
    },
    transport,
  );
}

export function requestFetch(
  request: FetchRequest,
  context: AttemptContext,
  language: Language,
  transport: typeof fetch = fetch,
): Promise<AttemptResult<FetchData>> {
  return requestKeenable(
    request,
    context,
    language,
    (body) => {
      const attempt = fetchData(body, request, language);
      const data = attempt.outcome.result.data;
      if (data?.warnings)
        data.warnings = redactDiagnostics(data.warnings, request.secrets) as string[];
      return attempt;
    },
    transport,
  );
}
