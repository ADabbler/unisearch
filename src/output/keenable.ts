import { colon, text } from '../i18n/messages.js';
import { sourceLabel } from '../i18n/providers.js';
import type { Language } from '../i18n/messages.js';
import type { SearchData } from '../providers/keenable.js';
import { warnings } from './firecrawl.js';
import { inline, proseField, rankedResults } from './markdown.js';

export function renderSearch(
  data: SearchData,
  language: Language,
  level = 2,
  showProvider = true,
): string {
  const sep = colon(language);
  const notices = (data.warnings ?? []).map(
    ({ code, path, message }) => `[${inline(code)}] ${path ? inline(path) + sep : ''}${message}`,
  );
  if (data.warning) notices.push(data.warning);
  return [
    ...(showProvider ? [sourceLabel('keenable', language)] : []),
    ...warnings(notices, language),
    rankedResults(data.results, language, level, (item) => {
      const fields: string[] = [];
      if (item.published_date)
        fields.push(`${text(language, 'publishedLabel')}${sep}${inline(item.published_date)}`);
      if (item.snippet) fields.push(proseField(language, 'summaryLabel', item.snippet));
      return fields;
    }),
  ].join('\n\n');
}
