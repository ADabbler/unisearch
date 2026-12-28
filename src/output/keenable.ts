import { colon, text } from '../i18n/messages.js';
import { sourceLabel } from '../i18n/providers.js';
import type { Language } from '../i18n/messages.js';
import type { SearchData, FetchData } from '../providers/keenable.js';
import { warnings as renderWarnings } from './firecrawl.js';
import { diagnostic, fenced, inline, rankedResults, renderPages } from './markdown.js';

export function renderSearch(
  data: SearchData,
  language: Language,
  level = 2,
  showProvider = true,
): string {
  const sections = showProvider ? [sourceLabel('keenable', language)] : [];
  for (const item of data.warnings ?? [])
    sections.push(
      diagnostic(
        `${text(language, 'upstreamWarningLabel')}${colon(language)}[${inline(item.code)}] ${item.path ? `${inline(item.path)}: ` : ''}${item.message}`,
      ),
    );
  if (data.warning) sections.push(diagnostic(data.warning));
  sections.push(
    rankedResults(data.results, language, level, (item) => {
      const fields: string[] = [];
      if (item.published_date)
        fields.push(
          `${text(language, 'publishedLabel')}${colon(language)}${inline(item.published_date)}`,
        );
      if (item.snippet) fields.push(fenced(item.snippet));
      return fields;
    }),
  );
  return sections.join('\n\n');
}

export function renderFetch(data: FetchData, language: Language): string {
  return renderPages(
    data.results,
    language,
    sourceLabel('keenable', language),
    (page, single) => {
      const sep = colon(language);
      const metadata = [
        page.published_date
          ? `${text(language, 'publishedLabel')}${sep}${inline(page.published_date)}`
          : '',
        page.author ? `${text(language, 'authorLabel')}${sep}${inline(page.author)}` : '',
      ].filter(Boolean);
      const fields = metadata.length ? [metadata.join(' · ')] : [];
      if (page.truncated)
        fields.push(`${text(language, 'keenableTruncatedLabel')}${sep}${page.total_chars ?? '-'}`);
      fields.push(single ? page.text : fenced(page.text));
      return fields;
    },
    renderWarnings(data.warnings, language),
  );
}
