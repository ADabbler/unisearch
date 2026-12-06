import { AppError, failure } from '../errors.js';
import { colon, text } from '../i18n/messages.js';
import type { Language, MessageKey } from '../i18n/messages.js';
import type { JsonObject, JsonValue, Outcome, PublicError, Result } from '../result.js';
import { contentSources } from './exa.js';
import type { ContentSource } from '../providers/exa.js';
import { blockField, diagnostic, fenced, inlineCode, jsonBlock } from './markdown.js';
import { renderBlocks } from './zhipu-mcp.js';
import { wrapText } from './text.js';

export type Format = 'json' | 'markdown' | 'text';
export type RenderData<T extends JsonValue> = (
  data: T,
  language: Language,
  meta?: JsonObject,
) => string;
export interface ExecutionDetails {
  data: JsonObject;
  markdown: (data: JsonObject, language: Language) => string;
  heading?: boolean;
}

export interface RenderOptions<T extends JsonValue> {
  language: Language;
  format: Format;
  verbose?: boolean;
  textErrorPlacement?: 'before-data' | 'after-data-with-gap';
  renderData?: RenderData<T>;
  renderText?: (result: Result<T>, language: Language) => string;
  execution?: ExecutionDetails;
}

export function line(value: string): string {
  return value.endsWith('\n') ? value : `${value}\n`;
}

function errorLines(
  error: PublicError,
  language: Language,
  codes = true,
  includeMessage = true,
): string[] {
  const lines: string[] = [];
  if (includeMessage) lines.push(`${codes ? `[${error.code}] ` : ''}${error.message}`);
  const details = error.details;
  const range =
    typeof details?.minimum === 'number' && typeof details.maximum === 'number'
      ? `${details.minimum}–${details.maximum}`
      : undefined;
  const labels: Record<string, MessageKey> = {
    path: 'pathLabel',
    lock_path: 'configLockPathLabel',
    field: error.code === 'INVALID_RESPONSE' ? 'responseFieldLabel' : 'fieldLabel',
    option: 'optionLabel',
    maximum: range === undefined ? 'maximumLengthLabel' : 'allowedRangeLabel',
    allowed: 'allowedValuesLabel',
    operation: 'operationLabel',
    system_code: 'systemCodeLabel',
    source: 'sourceLabel',
    environment: 'environmentLabel',
    provider: 'errorProviderLabel',
    url: 'urlLabel',
    model: 'modelLabel',
    http_status: 'httpStatusLabel',
    page_status: 'pageStatusLabel',
    upstream_code: 'upstreamCodeLabel',
    upstream_type: 'upstreamTypeLabel',
    upstream_param: 'upstreamParamLabel',
    upstream_message: 'upstreamMessageLabel',
    request_id: 'requestIdLabel',
    response_id: 'responseIdLabel',
    retry_after_seconds: 'retrySecondsLabel',
    reason: 'reasonLabel',
    index: 'resultIndexLabel',
    upstream_index: 'upstreamIndexLabel',
    redirect_library_id: 'ctx7RedirectLibraryLabel',
    content_source: 'exaContentSourceLabel',
    limit: 'rateLimitLabel',
    unit: 'rateUnitLabel',
    usage: 'usageLabel',
    remaining_credits: 'remainingCreditsLabel',
    plan_usage: 'planUsageLabel',
    plan_limit: 'planLimitLabel',
    paygo_usage: 'paygoUsageLabel',
    paygo_limit: 'paygoLimitLabel',
    tool: 'toolLabel',
    window_seconds: 'rateWindowLabel',
  };
  for (const [key, label] of Object.entries(labels)) {
    const value = key === 'maximum' && range !== undefined ? range : details?.[key];
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    lines.push(
      `${text(language, label)}${colon(language)}${codes ? value : String(value).replace(/\r\n|\r|\n/g, '\n  ')}`,
    );
  }
  if (typeof details?.help === 'string')
    lines.push(`${text(language, 'seeHelp')}${colon(language)}${details.help}`);
  if (Array.isArray(details?.content_sources)) {
    const sources = details.content_sources as ContentSource[];
    lines.push(
      ...(codes
        ? contentSources(sources, language)
        : sources.map(
            (item) =>
              `${text(language, 'exaContentSourceLabel')}${colon(language)}${item.url} · ${item.source}`,
          )),
    );
  }
  for (const [key, label] of [
    ['unmatched_selectors', 'tinyfishUnmatchedSelectorsLabel'],
    ['candidate_selectors', 'tinyfishCandidateSelectorsLabel'],
  ] as const) {
    const values = details?.[key];
    if (Array.isArray(values) && values.length)
      lines.push(
        `${text(language, label)}${colon(language)}${values.map((value) => (codes ? inlineCode(String(value)) : String(value))).join(language === 'zh' ? '、' : ', ')}`,
      );
  }
  for (const cause of details?.causes ?? []) {
    lines.push(
      ...errorLines(cause, language, codes).map((entry) => `${codes ? '- ' : '  '}${entry}`),
    );
  }
  // Several services form their own block, separated from the heading and the shared
  // URL above them. A single failure stays attached to the heading.
  const failures = details?.failures ?? [];
  if (lines.length && failures.length > 1) lines.push('');
  for (const failure of failures) {
    const target = 'provider' in failure ? failure.provider : failure.url;
    const [first, ...rest] = errorLines(failure, language, codes);
    lines.push(`${codes ? '- ' : ''}${target}${colon(language)}${first}`);
    for (const entry of rest) lines.push(`${codes ? '  - ' : '  '}${entry}`);
  }
  return lines;
}

export function errorText(
  error: PublicError,
  language: Language,
  { includeMessage = true }: { includeMessage?: boolean } = {},
): string {
  return errorLines(error, language, false, includeMessage).join('\n');
}

function errorContent(error: PublicError, language: Language, target?: string): string[] {
  const sections: string[] = [];
  const details = error.details;
  const prefix = target ? `${target} · ` : '';
  if (details?.upstream_data !== undefined)
    sections.push(
      prefix + blockField(language, 'upstreamDataLabel', jsonBlock(details.upstream_data)),
    );
  if (Array.isArray(details?.upstream_content) && details.upstream_content.length)
    sections.push(
      prefix +
        blockField(
          language,
          'upstreamContentLabel',
          renderBlocks(details.upstream_content as JsonObject[], language),
        ),
    );
  if (details?.upstream_metadata !== undefined)
    sections.push(
      prefix + blockField(language, 'zhipuMcpAttributes', jsonBlock(details.upstream_metadata)),
    );
  for (const cause of details?.causes ?? [])
    sections.push(...errorContent(cause, language, target));
  for (const failure of details?.failures ?? [])
    sections.push(
      ...errorContent(failure, language, 'provider' in failure ? failure.provider : failure.url),
    );
  return sections;
}

function markdown<T extends JsonValue>(outcome: Outcome<T>, options: RenderOptions<T>): string {
  const { result } = outcome;
  const { language } = options;
  const sections: string[] = [];
  for (const [fallbacks, label] of [
    [result.meta?.service_fallbacks, 'serviceFallbackLabel'],
    [result.meta?.model_fallbacks, 'modelFallbackLabel'],
  ] as const) {
    if (!Array.isArray(fallbacks)) continue;
    for (const value of fallbacks) {
      const item = value as JsonObject;
      sections.push(
        `> ${text(language, label)}${colon(language)}${item.from} → ${item.to}${language === 'zh' ? '；' : '; '}[${item.code}] ${String(item.message).replace(/[\r\n]+/g, ' ')}`,
      );
    }
  }
  if (result.error) {
    const label = text(language, result.status === 'partial' ? 'partial' : 'error');
    sections.push(
      diagnostic(`${label}${colon(language)}${errorLines(result.error, language).join('\n')}`),
    );
    sections.push(...errorContent(result.error, language));
  }
  if (result.data !== undefined) {
    if (!options.renderData) throw new Error('A data renderer is required.');
    sections.push(options.renderData(result.data, language, result.meta));
  }
  return line(sections.join('\n\n'));
}

function executionSection(value: string, language: Language): string {
  return `\n---\n\n## ${text(language, 'executionDetails')}\n\n${value}`;
}

function json(value: unknown): string {
  return line(
    JSON.stringify(
      value,
      (_key, item: unknown) => {
        if (typeof item === 'number' && !Number.isFinite(item))
          throw new TypeError('Non-finite JSON number.');
        return item;
      },
      2,
    ),
  );
}

export interface Rendered<T extends JsonValue> {
  outcome: Outcome<T>;
  content: string;
  details: string;
  execution: string;
}

function readable<T extends JsonValue>(
  outcome: Outcome<T>,
  options: RenderOptions<T>,
): Rendered<T> {
  const { result } = outcome;
  const details: string[] = [];
  const hasData = result.data !== undefined;
  let content = '';
  const renderText = options.format === 'text' ? options.renderText : undefined;
  if (renderText) {
    const renderedText = renderText(result, options.language);
    if (result.error) details.push(renderedText);
    else content = line(renderedText);
  } else if (options.format === 'text') {
    if (hasData) {
      if (!options.renderData) throw new Error('A data renderer is required.');
      content = line(options.renderData(result.data!, options.language, result.meta));
    }
  } else if (hasData || !result.error) content = markdown(outcome, options);
  if (
    !renderText &&
    result.error &&
    (options.format === 'text' || !hasData || result.status === 'error')
  ) {
    const label = text(options.language, result.status === 'partial' ? 'partial' : 'error');
    const renderedError = wrapText(
      `${label}${colon(options.language)}${errorText(result.error, options.language)}`,
      process.stderr.columns ?? 80,
    );
    const placement = options.format === 'text' && hasData ? options.textErrorPlacement : undefined;
    if (placement === 'before-data') content = `${renderedError}\n\n${content}`;
    else {
      details.push(placement === 'after-data-with-gap' ? `\n${renderedError}` : renderedError);
      if (options.format === 'markdown' && !hasData)
        details.push(errorContent(result.error, options.language).join('\n\n'));
    }
  }
  const execution =
    options.verbose && options.execution
      ? options.execution.markdown(options.execution.data, options.language)
      : '';
  const executionDetails =
    execution && options.format === 'markdown' && options.execution?.heading !== false
      ? executionSection(execution, options.language)
      : execution;
  details.push(executionDetails);
  return {
    outcome,
    content,
    details: details.some(Boolean) ? line(details.filter(Boolean).join('\n\n')) : '',
    execution: executionDetails ? line(executionDetails) : '',
  };
}

function resultJson(result: Result): string {
  return json({ status: result.status, error: result.error, data: result.data, meta: result.meta });
}

export function render<T extends JsonValue>(
  outcome: Outcome<T>,
  options: RenderOptions<T>,
): Rendered<T> {
  try {
    if (options.format === 'json') {
      const result =
        options.verbose && options.execution
          ? { ...outcome.result, meta: { ...outcome.result.meta, ...options.execution.data } }
          : { ...outcome.result };
      if (result.meta && Object.keys(result.meta).length === 0) delete result.meta;
      return { outcome, content: resultJson(result), details: '', execution: '' };
    }
    return readable(outcome, options);
  } catch {
    const failed = failure(new AppError('RENDER_ERROR', 'render'), options.language, outcome);
    delete failed.result.meta;
    let retained = '';
    if (failed.result.data !== undefined) {
      try {
        retained = json(failed.result.data);
      } catch {
        delete failed.result.data;
        if (failed.result.error)
          failed.result.error.message += `${options.language === 'zh' ? '；' : '; '}${text(options.language, 'unavailableData')}`;
      }
    }
    if (options.format === 'json')
      return { outcome: failed, content: resultJson(failed.result), details: '', execution: '' };
    return readable(failed, {
      ...options,
      verbose: false,
      renderText: undefined,
      renderData: () =>
        options.format === 'text'
          ? `${text(options.language, 'retainedData')}:\n${retained}`
          : blockField(options.language, 'retainedData', fenced(retained, 'json')),
    });
  }
}
