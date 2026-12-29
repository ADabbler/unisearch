import { colon, text } from '../i18n/messages.js';
import { sourceLabel } from '../i18n/providers.js';
import type { Language } from '../i18n/messages.js';
import type { SearchData, SearchResult, FetchData, ContentSource } from '../providers/exa.js';
import {
  blockField,
  highlightField,
  inline,
  jsonBlock,
  link,
  pageBody,
  rankedResults,
  renderPages,
  warnings,
} from './markdown.js';

function distinctHighlights(item: SearchResult): string[] | undefined {
  return item.highlights?.filter((highlight) => highlight !== item.text);
}

function resultFields(item: SearchResult, language: Language): string[] {
  const separator = colon(language);
  const sections: string[] = [];
  const metadata = [
    item.published_date
      ? `${text(language, 'publishedLabel')}${separator}${inline(item.published_date)}`
      : '',
    item.author ? `${text(language, 'authorLabel')}${separator}${inline(item.author)}` : '',
  ].filter(Boolean);
  if (metadata.length) sections.push(metadata.join(' · '));
  if (item.missing_content) sections.push(text(language, 'missingPageText'));
  return sections;
}

export function renderSearch(
  data: SearchData,
  language: Language,
  level = 2,
  showProvider = true,
): string {
  const sections = showProvider ? [sourceLabel('exa', language)] : [];
  sections.push(...warnings(data.warnings, language));
  sections.push(...warnings(data.notices, language, 'exaUpstreamNoticeLabel'));
  if (data.output) sections.push(blockField(language, 'exaSynthesis', jsonBlock(data.output)));
  sections.push(
    rankedResults(data.results, language, level, (item) => {
      const fields = resultFields(item, language);
      const highlights = distinctHighlights(item);
      if (highlights?.length) fields.push(highlightField(language, highlights));
      if (item.text) fields.push(pageBody(language, item.text, highlights));
      return fields;
    }),
  );
  return sections.join('\n\n');
}

export function contentSources(sources: ContentSource[] | undefined, language: Language): string[] {
  return (sources ?? []).map(
    (item) =>
      `${text(language, 'exaContentSourceLabel')}${colon(language)}${link(item.url)} · ${item.source}`,
  );
}

export function renderFetch(data: FetchData, language: Language): string {
  return renderPages(
    data.results,
    language,
    sourceLabel('exa', language),
    (page, single) => {
      const fields = resultFields(page, language);
      const highlights = distinctHighlights(page);
      if (page.text) fields.push(pageBody(language, page.text, highlights, single));
      if (highlights?.length) fields.push(highlightField(language, highlights));
      return fields;
    },
    contentSources(data.content_sources, language),
  );
}
