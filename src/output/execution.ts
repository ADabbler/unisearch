import { colon, parenthetical, text } from '../i18n/messages.js';
import type { Language } from '../i18n/messages.js';
import type { JsonObject } from '../result.js';
import { link } from './markdown.js';

function attemptLines(entry: JsonObject, index: number, language: Language): string[] {
  const sep = colon(language);
  const http = entry.http_status === undefined ? '' : `HTTP ${entry.http_status}`;
  const duration = `${entry.duration_ms} ms`;
  const code = entry.code ? `[${entry.code}]` : '';
  const details = [
    entry.request_id ? `${text(language, 'requestIdLabel')}${sep}${entry.request_id}` : '',
    entry.response_id ? `${text(language, 'responseIdLabel')}${sep}${entry.response_id}` : '',
    entry.billed_tokens === undefined
      ? ''
      : `${text(language, 'billedTokensLabel')}${sep}${entry.billed_tokens}`,
  ];
  const retry: string[] = [];
  if (entry.wait_ms !== undefined) {
    const source =
      entry.wait_source === 'retry_after' ? 'Retry-After' : text(language, 'backoffLabel');
    retry.push(
      `${text(language, 'retryWaitLabel')}${sep}${entry.wait_ms} ms${parenthetical(language, source)}`,
    );
  }
  if (entry.retry_after_invalid) retry.push(text(language, 'invalidRetryAfter'));

  // Unified commands identify each attempt by provider, including classifier and model calls.
  if (entry.provider) {
    let target = String(entry.provider);
    if (entry.model) {
      target += `/${entry.model}`;
      if (entry.effort) target += `(${entry.effort})`;
    }
    const parts = [target, duration, http, code, ...details, ...retry];
    return [parts.filter(Boolean).join(' · ')];
  }
  const model = entry.model ? `${text(language, 'modelLabel')}${sep}${entry.model}` : '';
  const parts = [http, duration, code || text(language, 'successLabel'), model, ...details];
  const summary = parts.filter(Boolean).join(language === 'zh' ? '，' : ', ');
  return [`${text(language, 'attemptLabel')} ${index + 1}${sep}${summary}`, ...retry];
}

export function renderExecution(data: JsonObject, language: Language): string {
  if (!Array.isArray(data.attempts)) return '';
  const sep = colon(language);
  const lines = [`${text(language, 'elapsedLabel')}${sep}${data.elapsed_ms} ms`];
  for (const [index, value] of data.attempts.entries()) {
    const entry = value as JsonObject;
    lines.push(...attemptLines(entry, index, language));
    if (Array.isArray(entry.page_latencies)) {
      for (const value of entry.page_latencies) {
        const page = value as JsonObject;
        lines.push(
          `  ${text(language, 'pageLatencyLabel')}${sep}${page.url} · ${page.latency_ms} ms`,
        );
      }
    }
  }
  if (Array.isArray(data.searched_sources) && data.searched_sources.length) {
    lines.push('', `### ${text(language, 'modelSearchedSourcesLabel')}`, '');
    for (const url of data.searched_sources) lines.push(`- ${link(String(url))}`);
  }
  return lines.join('\n');
}
