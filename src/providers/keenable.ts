import { fieldAt, isObject, parseInput } from '../config/fields.js';
import { operationConfig } from '../config/status.js';
import type { OperationDefinition } from '../config/status.js';
import type { ResolvedField } from '../config/resolve.js';
import { AppError, failure, httpFailure } from '../errors.js';
import type { AttemptContext, AttemptResult } from '../execution.js';
import { text } from '../i18n/messages.js';
import type { Language, MessageKey } from '../i18n/messages.js';
import { success } from '../result.js';
import type { JsonObject, JsonValue, Outcome } from '../result.js';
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
    'providers.keenable.search.snippet_max_length',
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
  disableCards?: boolean;
  moderation?: string;
  timeout?: number;
}
export interface FetchOptions {
  maxChars?: string;
  prompt?: string;
  maxAgeHours?: string;
  timeout?: number;
}
export interface SearchRequest {
  url: string;
  apiKey: string;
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
  const list = input.split(',');
  if (list.length > 1000) invalid('keenableDomains', '--exclude-domains');
  for (const item of list) {
    const host = item.startsWith('.') ? item.slice(1) : item;
    if (!host || /[\s:@/?#*\\]/u.test(host) || host.endsWith('.'))
      invalid('keenableDomains', '--exclude-domains');
    try {
      if (!new URL(`https://${host}`).hostname) invalid('keenableDomains', '--exclude-domains');
    } catch {
      invalid('keenableDomains', '--exclude-domains');
    }
  }
  return list;
}

function optionalText(value: string | undefined, option: string): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) invalid('keenableFilterValue', option);
  return trimmed;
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

export function prepareSearch(
  query: string,
  options: SearchOptions,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
): SearchRequest {
  if (!query.trim()) throw new AppError('INVALID_ARGUMENT', 'emptyQuery');
  const overrides: Record<string, ResolvedField> = {};
  for (const [path, input, option] of [
    ['providers.keenable.search.limit', options.limit, '--limit'],
    ['providers.keenable.search.mode', options.mode, '--mode'],
    [
      'providers.keenable.search.snippet_max_length',
      options.snippetMaxLength,
      '--snippet-max-length',
    ],
  ] as const) {
    if (input === undefined) continue;
    const field = fieldAt(path);
    let value: JsonValue;
    try {
      value = parseInput(field, input);
    } catch (error) {
      if (error instanceof AppError) throw new AppError('INVALID_ARGUMENT', error.key, { option });
      throw error;
    }
    overrides[path] = { field, value, source: 'cli', problems: [] };
  }
  if (options.timeout !== undefined)
    overrides['execution.timeout_seconds'] = {
      field: fieldAt('execution.timeout_seconds'),
      value: options.timeout,
      source: 'cli',
      problems: [],
    };
  const filters: JsonObject = {};
  if (options.site !== undefined) {
    const site = options.site.trim();
    if (!site || /\s/u.test(site) || /[?#]/u.test(site) || site.includes('://'))
      invalid('keenableSite', '--site');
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
    const value = optionalText(input, option);
    if (value !== undefined) filters[key] = value;
  }
  if (options.objective !== undefined) {
    const objective = options.objective.trim();
    if ([...objective].length > 1000) invalid('keenableObjective', '--objective');
    if (objective) filters.objective = objective;
  }
  if (options.disableCards) filters.disable_cards = true;
  if (options.moderation !== undefined) {
    if (options.moderation !== 'moderate' && options.moderation !== 'strict')
      invalid('keenableModeration', '--moderation');
    filters.moderation = options.moderation;
  }
  const settings = operationConfig(values, env, language, keenableSearch, overrides);
  return {
    url: `${(settings['providers.keenable.base_url'].value as string).replace(/\/+$/, '')}/v1/search`,
    apiKey: settings['providers.keenable.api_key'].value as string,
    secrets: configuredSecrets(values, env),
    timeout: settings['execution.timeout_seconds'].value as number,
    retries: settings['execution.retries'].value as number,
    body: {
      query,
      max_results: settings['providers.keenable.search.limit'].value as number,
      mode: settings['providers.keenable.search.mode'].value as string,
      snippet_max_length: settings['providers.keenable.search.snippet_max_length'].value as number,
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
  let maxAgeHours: number | undefined;
  if (options.maxAgeHours !== undefined) {
    const raw = options.maxAgeHours.trim();
    const value = /^-?(?:\d+\.?\d*|\.\d+)$/u.test(raw) ? Number(raw) : NaN;
    if (!Number.isFinite(value) || !(value === -1 || (value >= 0 && value <= 720)))
      invalid('keenableMaxAgeHours', '--max-age-hours');
    maxAgeHours = value;
  }
  const overrides: Record<string, ResolvedField> = {};
  if (options.timeout !== undefined)
    overrides['execution.timeout_seconds'] = {
      field: fieldAt('execution.timeout_seconds'),
      value: options.timeout,
      source: 'cli',
      problems: [],
    };
  const settings = operationConfig(values, env, language, keenableFetch, overrides);
  const content: JsonObject = {
    ...(maxChars !== undefined ? { max_chars: maxChars } : {}),
    ...(prompt !== undefined ? { prompt } : {}),
  };
  return {
    url: `${(settings['providers.keenable.base_url'].value as string).replace(/\/+$/, '')}/v1/fetch`,
    apiKey: settings['providers.keenable.api_key'].value as string,
    secrets: configuredSecrets(values, env),
    urls,
    timeout: settings['execution.timeout_seconds'].value as number,
    retries: settings['execution.retries'].value as number,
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
    if (
      !isObject(entry) ||
      ['code', 'path', 'message'].some((key) => typeof entry[key] !== 'string')
    )
      throw responseError();
    return entry as SearchNotice;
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

type UrlFailure = {
  url: string;
  code: 'CONTENT_UNAVAILABLE' | 'INVALID_RESPONSE';
  message: string;
  details?: JsonObject;
};

export function fetchData(
  body: unknown,
  request: { urls: string[] },
  language: Language,
): Outcome<FetchData> {
  const results: FetchPage[] = [];
  const failures: UrlFailure[] = [];
  const warnings: string[] = [];
  let structural = false;
  if (
    !isObject(body) ||
    !Array.isArray(body.results) ||
    (body.status !== undefined && !['ok', 'partial', 'failed'].includes(String(body.status)))
  )
    structural = true;
  const entries = isObject(body) && Array.isArray(body.results) ? body.results : [];
  if (entries.length !== request.urls.length) structural = true;
  for (const [index, requestedUrl] of request.urls.entries()) {
    const item = entries[index];
    if (!isObject(item) || (item.url !== undefined && typeof item.url !== 'string')) {
      failures.push({
        url: requestedUrl,
        code: 'INVALID_RESPONSE',
        message: text(language, 'keenableInvalidResponse'),
      });
      continue;
    }
    const url = typeof item.url === 'string' && validPageUrl(item.url) ? item.url : requestedUrl;
    if (item.status === 'ok') {
      if (typeof item.content !== 'string') {
        failures.push({
          url: requestedUrl,
          code: 'INVALID_RESPONSE',
          message: text(language, 'keenableInvalidResponse'),
        });
        continue;
      }
      let page: FetchPage;
      try {
        page = { url, text: item.content };
        const title = optionalString(item, 'title');
        if (title) page.title = title;
        const published = optionalString(item, 'published_at');
        if (published) page.published_date = published;
        const author = optionalString(item, 'author');
        if (author) page.author = author;
        if (item.truncated !== undefined) {
          if (typeof item.truncated !== 'boolean') throw responseError();
          if (item.truncated) page.truncated = true;
        }
        if (item.stale !== undefined) {
          if (typeof item.stale !== 'boolean') throw responseError();
          if (item.stale) page.stale = true;
        }
        if (item.total_chars !== undefined) {
          if (
            typeof item.total_chars !== 'number' ||
            !Number.isInteger(item.total_chars) ||
            item.total_chars < 0
          )
            throw responseError();
          page.total_chars = item.total_chars;
        }
        const pageNotices = noticesData(item.warnings);
        if (pageNotices)
          for (const notice of pageNotices)
            warnings.push(`${url} · [${notice.code}] ${notice.message}`);
      } catch {
        failures.push({
          url: requestedUrl,
          code: 'INVALID_RESPONSE',
          message: text(language, 'keenableInvalidResponse'),
        });
        continue;
      }
      if (!item.content.trim()) {
        failures.push({
          url: requestedUrl,
          code: 'CONTENT_UNAVAILABLE',
          message: text(language, 'keenableEmptyContent'),
        });
      } else {
        if (page.truncated) warnings.push(`${url} · ${text(language, 'keenableTruncatedWarning')}`);
        if (page.stale) warnings.push(`${url} · ${text(language, 'keenableStaleWarning')}`);
        results.push(page);
      }
      continue;
    }
    if (
      !['invalid_url', 'no_content', 'failed'].includes(String(item.status)) ||
      !isObject(item.error)
    ) {
      failures.push({
        url: requestedUrl,
        code: 'INVALID_RESPONSE',
        message: text(language, 'keenableInvalidResponse'),
      });
      continue;
    }
    const upstream = item.error;
    const details: JsonObject = {};
    if (upstream.status !== undefined) {
      if (
        typeof upstream.status !== 'number' ||
        !Number.isInteger(upstream.status) ||
        upstream.status < 100 ||
        upstream.status > 599
      ) {
        failures.push({
          url: requestedUrl,
          code: 'INVALID_RESPONSE',
          message: text(language, 'keenableInvalidResponse'),
        });
        continue;
      }
      details.page_status = upstream.status;
    }
    try {
      const code = optionalString(upstream, 'code');
      if (code) details.upstream_code = code;
      const message = optionalString(upstream, 'message');
      if (message) details.upstream_message = message;
      if (typeof upstream.retryable === 'boolean') details.retryable = upstream.retryable;
      if (
        typeof upstream.retry_after_seconds === 'number' &&
        Number.isInteger(upstream.retry_after_seconds) &&
        upstream.retry_after_seconds >= 1
      )
        details.retry_after_seconds = upstream.retry_after_seconds;
    } catch {
      failures.push({
        url: requestedUrl,
        code: 'INVALID_RESPONSE',
        message: text(language, 'keenableInvalidResponse'),
      });
      continue;
    }
    failures.push({
      url: requestedUrl,
      code: 'CONTENT_UNAVAILABLE',
      message: text(language, 'keenableContentUnavailable'),
      ...(Object.keys(details).length ? { details } : {}),
    });
  }
  const data: FetchData | undefined = results.length
    ? { provider: 'keenable', results, ...(warnings.length ? { warnings } : {}) }
    : undefined;
  if (structural) {
    const details: JsonObject = {
      http_status: 200,
      ...(entries.length !== request.urls.length ? { reason: 'result_count_mismatch' } : {}),
      ...(failures.length === 1 ? { causes: [failures[0]] } : failures.length ? { failures } : {}),
    };
    return failure(
      new AppError('INVALID_RESPONSE', 'keenableInvalidResponse', details),
      language,
      data ? success(data) : undefined,
    );
  }
  if (!failures.length && data) return success(data);
  if (request.urls.length === 1) {
    const [{ url, details, ...cause }] = failures;
    return {
      result: {
        status: 'error',
        ...(data ? { data } : {}),
        error: { ...cause, details: { ...details, url } },
      },
      exitCode: 4,
    };
  }
  const errorDetails: JsonObject = {
    failures: failures.map(({ url, ...item }) => ({ url, ...item })),
  };
  if (data && results.length)
    return {
      result: {
        status: 'partial',
        data,
        error: {
          code: 'PARTIAL_FAILURE',
          message: text(language, 'fetchPartial'),
          details: errorDetails,
        },
      },
      exitCode: 6,
    };
  return {
    result: {
      status: 'error',
      error: {
        code: failures.every((item) => item.code === failures[0].code)
          ? (failures[0].code as 'CONTENT_UNAVAILABLE' | 'INVALID_RESPONSE')
          : 'UPSTREAM_ERROR',
        message: text(language, 'fetchAllFailed'),
        details: errorDetails,
      },
    },
    exitCode: 4,
  };
}

export function httpError(
  status: number,
  body?: Record<string, unknown>,
): { code: AppError['code']; key: MessageKey; retry: boolean } {
  const type = typeof body?.type === 'string' ? body.type : undefined;
  const code = typeof body?.code === 'string' ? body.code : undefined;
  if (code === 'private_url_not_allowed')
    return { code: 'INVALID_ARGUMENT', key: 'keenablePrivateUrl', retry: false };
  if (type === 'authentication_error' || (!type && status === 401))
    return { code: 'AUTHENTICATION_ERROR', key: 'keenableAuth', retry: false };
  if (type === 'billing_error' || (!type && status === 402))
    return { code: 'QUOTA_EXCEEDED', key: 'keenableQuota', retry: false };
  if (type === 'target_error')
    return {
      code: 'CONTENT_UNAVAILABLE',
      key: 'keenableContentUnavailable',
      retry: body?.retryable === true,
    };
  if (type === 'permission_error' || (!type && status === 403))
    return { code: 'ACCESS_DENIED', key: 'keenableAccess', retry: false };
  if (type === 'rate_limit_error' || (!type && status === 429))
    return {
      code: 'RATE_LIMITED',
      key: 'keenableRate',
      retry: body?.retryable !== false && code !== 'public_domain_requires_api_key',
    };
  if (type === 'invalid_request_error')
    return { code: 'INVALID_ARGUMENT', key: 'keenableArgument', retry: false };
  if (type === 'api_error')
    return {
      code: 'UPSTREAM_ERROR',
      key: 'keenableUpstream',
      retry: typeof body?.retryable === 'boolean' ? body.retryable : true,
    };
  if ([400, 404, 405, 409, 413, 422].includes(status))
    return { code: 'INVALID_ARGUMENT', key: 'keenableArgument', retry: false };
  if (status === 408 || status === 504)
    return { code: 'TIMEOUT', key: 'requestTimeout', retry: body?.retryable !== false };
  const retry =
    typeof body?.retryable === 'boolean' ? body.retryable : [500, 502, 503, 529].includes(status);
  return { code: 'UPSTREAM_ERROR', key: 'keenableUpstream', retry };
}

async function requestKeenable<T extends JsonObject>(
  request: SearchRequest,
  context: AttemptContext,
  language: Language,
  parse: (body: unknown) => Outcome<T>,
  transport: typeof fetch,
): Promise<AttemptResult<T>> {
  const safe = (value: string) => redactDiagnostics(value, request.secrets) as string;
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
      context.retryAllowed = response.status === 200 || httpError(response.status).retry;
      const id = response.headers.get('x-request-id');
      if (id) context.requestId = safe(id);
      bytes = await response.arrayBuffer();
    } catch (error) {
      if (context.signal.aborted) throw error;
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
    if (record && typeof record.id === 'string' && record.id) context.responseId = safe(record.id);
    if (record && typeof record.request_id === 'string' && record.request_id && !context.requestId)
      context.requestId = safe(record.request_id);
    if (response.status === 200) {
      context.retryAllowed = false;
      if (invalidBody) throw responseError();
      const outcome = parse(body);
      if (outcome.result.error) {
        if (context.requestId)
          outcome.result.error.details = {
            ...outcome.result.error.details,
            request_id: context.requestId,
          };
        outcome.result.error = redactDiagnostics(
          outcome.result.error,
          request.secrets,
        ) as typeof outcome.result.error;
      }
      return { outcome, retry: false };
    }
    if (!record) invalidBody = true;
    const mapped = httpError(response.status, record);
    context.retryAllowed = mapped.retry;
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
      retry: mapped.retry,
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
    (body) => {
      const data = searchData(body);
      if (data.warnings)
        data.warnings = redactDiagnostics(data.warnings, request.secrets) as SearchNotice[];
      if (data.warning) data.warning = safeString(data.warning, request.secrets);
      return success(data);
    },
    transport,
  );
}

function safeString(value: string, secrets: string[]): string {
  return redactDiagnostics(value, secrets) as string;
}

export async function requestFetch(
  request: FetchRequest,
  context: AttemptContext,
  language: Language,
  transport: typeof fetch = fetch,
): Promise<AttemptResult<FetchData>> {
  const result = await requestKeenable(
    request,
    context,
    language,
    (body) => {
      const outcome = fetchData(body, request, language);
      if (outcome.result.data?.warnings)
        outcome.result.data.warnings = redactDiagnostics(
          outcome.result.data.warnings,
          request.secrets,
        ) as string[];
      return outcome;
    },
    transport,
  );
  // Retrying resubmits every URL, so only retry when no page succeeded and every failed page is retryable.
  const error = result.outcome.result.error;
  if (context.httpStatus !== 200 || !error || result.outcome.result.data) return result;
  const failureDetails = Array.isArray(error.details?.failures)
    ? error.details.failures.filter(isObject).map((item) => item.details)
    : error.details
      ? [error.details]
      : [];
  const retry =
    failureDetails.length > 0 &&
    failureDetails.every((details) => isObject(details) && details.retryable === true);
  if (!retry) return result;
  context.retryAllowed = true;
  const waits = failureDetails
    .map((details) => (isObject(details) ? details.retry_after_seconds : undefined))
    .filter((value): value is number => typeof value === 'number');
  return {
    ...result,
    retry: true,
    ...(waits.length ? { retryAfter: String(Math.max(...waits)) } : {}),
  };
}
