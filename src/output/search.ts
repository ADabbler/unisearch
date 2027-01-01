import { providerName, sourceLabel } from '../i18n/providers.js';
import type { Language } from '../i18n/messages.js';
import { colon, text } from '../i18n/messages.js';
import type { CombinedData } from '../search.js';
import { renderSearch } from './exa.js';
import { blockField, fenced, inline, link, rankedResults, highlightField } from './markdown.js';
import { renderTavilySearch } from './tavily.js';
import { renderSearch as renderFirecrawlSearch } from './firecrawl.js';
import { renderJina } from './jina.js';
import { renderZhipu } from './zhipu.js';
import { renderMcp } from './zhipu-mcp.js';
import { renderSearch as renderAnySearch } from './anysearch.js';
import { renderSearch as renderTinyfish } from './tinyfish.js';
import { renderSearch as renderDeepseek } from './deepseek.js';
import { renderSearch as renderKeenableSearch } from './keenable.js';

function renderSource(
  source: CombinedData['sources'][number],
  language: Language,
  grouped: boolean,
): string {
  const { provider, data } = source;
  const level = grouped ? 3 : 2;
  switch (provider) {
    case 'model': {
      const sections = [
        `${text(language, 'modelLabel')}${colon(language)}${inline(data.model)}`,
        grouped ? fenced(data.text) : data.text,
      ];
      if (data.citations?.length) {
        const citations = data.citations.map((item) => `- ${link(item.url, item.title)}`);
        sections.push(blockField(language, 'modelSourcesLabel', citations.join('\n')));
      }
      return sections.join('\n\n');
    }
    case 'zhipu':
      return renderZhipu({ provider, ...data }, language, level, !grouped);
    case 'tinyfish':
      return renderTinyfish({ provider, ...data }, language, level, !grouped);
    case 'zhipu-mcp':
      return renderMcp({ provider, ...data }, language, 'search', !grouped);
    case 'parallel': {
      const entries = rankedResults(data.results, language, level, (item) => {
        const fields: string[] = [];
        if (item.publish_date)
          fields.push(
            text(language, 'publishedLabel') + colon(language) + inline(item.publish_date),
          );
        if (item.excerpts?.length) fields.push(highlightField(language, item.excerpts));
        return fields;
      });
      return grouped ? entries : sourceLabel(provider, language) + '\n\n' + entries;
    }
    case 'anysearch':
      return renderAnySearch({ provider, ...data }, language, level, !grouped);
    case 'exa':
      return renderSearch({ provider, ...data }, language, level, !grouped);
    case 'keenable':
      return renderKeenableSearch({ provider, ...data }, language, level, !grouped);
    case 'tavily':
      return renderTavilySearch({ provider, ...data }, language, level, !grouped);
    case 'jina':
      return renderJina({ provider, ...data }, language, level, !grouped);
    case 'deepseek':
      return renderDeepseek({ provider, ...data }, language, level, !grouped);
    case 'firecrawl':
      return renderFirecrawlSearch({ provider, ...data }, language, level, !grouped);
  }
}

export function renderCombinedSearch(data: CombinedData, language: Language): string {
  const grouped = data.sources.length > 1;
  return data.sources
    .map((source) => {
      const body = renderSource(source, language, grouped);
      if (!grouped) return body;
      const title =
        source.provider === 'model'
          ? text(language, 'modelAnswerLabel')
          : providerName(source.provider, language);
      return `## ${title}\n\n${body}`;
    })
    .join('\n\n');
}
