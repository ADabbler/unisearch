import { isObject } from '../config/fields.js';
import { operationConfig } from '../config/status.js';
import { AppError, failure } from '../errors.js';
import type { AttemptContext, AttemptResult } from '../execution.js';
import { text } from '../i18n/messages.js';
import type { Language } from '../i18n/messages.js';
import { success } from '../result.js';
import { validPageUrl } from './firecrawl-response.js';
import { callTool, McpError } from './mcp-http.js';
import { configuredSecrets, redactDiagnostics, redactSecrets } from './transport.js';

export const requestLimit = 30;
export interface Request {
  url: string;
  arguments: { objective: string; search_queries: string[] };
  secrets: string[];
  timeout: number;
  retries: number;
}
type Hit = { url: string; title?: string; excerpts?: string[]; publish_date?: string };
export type SearchData = { provider: 'parallel'; results: Hit[] };

export function prepare(
  query: string,
  timeout: number,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
): Request {
  const settings = operationConfig(values, env, language, {
    provider: 'parallel',
    operation: 'search',
    required: ['execution.retries'],
  });
  const goal = query.trim();
  if (/(?:^|\s)-?site:|“[^”]+”|"[^"]+"/iu.test(goal))
    throw new AppError('INVALID_ARGUMENT', 'parallelFilters', {
      provider: 'parallel',
      option: 'QUERY',
    });
  // Keep the whole intent, including words outside the short keyword query.
  const keywords = Array.from(goal.split(/\s+/u).slice(0, 6).join(' ')).slice(0, 200).join('');
  const objective = goal === keywords ? text(language, 'parallelObjective') + goal : goal;
  return {
    url: 'https://mcp.parallel.ai/mcp?tools=web_search',
    arguments: { objective, search_queries: [keywords] },
    secrets: configuredSecrets(values, env),
    timeout,
    retries: settings['execution.retries'].value as number,
  };
}

function invalid(field: string) {
  return new AppError('INVALID_RESPONSE', 'parallelResponse', { provider: 'parallel', field });
}

function results(value: unknown): Hit[] {
  if (!isObject(value) || !Array.isArray(value.results)) throw invalid('results');
  return value.results.map((hit, index) => {
    const path = 'results[' + index + ']';
    if (!isObject(hit) || !validPageUrl(hit.url)) throw invalid(path + '.url');
    const item: Hit = { url: hit.url };
    for (const key of ['title', 'publish_date'] as const) {
      if (hit[key] == null) continue;
      if (typeof hit[key] !== 'string') throw invalid(path + '.' + key);
      item[key] = hit[key];
    }
    if (hit.excerpts !== undefined) {
      if (!Array.isArray(hit.excerpts) || !hit.excerpts.every((item) => typeof item === 'string'))
        throw invalid(path + '.excerpts');
      item.excerpts = hit.excerpts;
    }
    return item;
  });
}

function toolResults(result: unknown, secrets: string[]): Hit[] {
  if (!isObject(result) || (result.isError !== undefined && typeof result.isError !== 'boolean'))
    throw invalid('result');
  if (result.isError) {
    const block = Array.isArray(result.content) ? result.content[0] : undefined;
    const message = block?.type === 'text' ? block.text : undefined;
    throw new AppError('UPSTREAM_ERROR', 'parallelUpstream', {
      provider: 'parallel',
      ...(typeof message === 'string'
        ? { upstream_message: redactDiagnostics(message, secrets) }
        : {}),
    });
  }
  if (result.structuredContent !== undefined) return results(result.structuredContent);
  const blocks = result.content;
  if (
    !Array.isArray(blocks) ||
    blocks.length !== 1 ||
    blocks[0]?.type !== 'text' ||
    typeof blocks[0].text !== 'string'
  )
    throw invalid('content');
  let data: unknown;
  try {
    data = JSON.parse(blocks[0].text);
  } catch {
    throw invalid('content.text');
  }
  return results(data);
}

export async function request(
  input: Request,
  context: AttemptContext,
  language: Language,
  transport: typeof fetch = fetch,
): Promise<AttemptResult<SearchData>> {
  try {
    const { result, secrets } = await callTool(
      {
        provider: 'parallel',
        url: input.url,
        tool: 'web_search',
        arguments: input.arguments,
        secrets: input.secrets,
      },
      context,
      transport,
    );
    const hits = toolResults(result, secrets);
    return {
      outcome: success({ provider: 'parallel', results: redactSecrets(hits, secrets) }),
      retry: false,
    };
  } catch (error) {
    context.signal.throwIfAborted();
    const retry = error instanceof McpError && error.retry;
    context.retryAllowed = retry;
    return { outcome: failure<SearchData>(error, language), retry };
  }
}
