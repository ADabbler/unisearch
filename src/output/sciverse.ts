import { isObject } from '../config/fields.js';
import { colon, text } from '../i18n/messages.js';
import type { Language, MessageKey } from '../i18n/messages.js';
import { sourceLabel } from '../i18n/providers.js';
import type { Operation } from '../providers/sciverse.js';
import type { JsonObject, JsonValue } from '../result.js';
import { renderExecution } from './execution.js';
import { inline, inlineCode, jsonBlock, link, proseField } from './markdown.js';

function value(input: JsonValue | undefined): string {
  return typeof input === 'string' && input.trim() ? input : '';
}

function labeled(language: Language, label: MessageKey, value: string): string {
  return text(language, label) + colon(language) + value;
}

function identifiers(item: JsonObject, keys: string[], language: Language): string {
  return keys
    .filter((key) => value(item[key]))
    .map((key) => inlineCode(key) + colon(language) + inlineCode(value(item[key])))
    .join(' · ');
}

function list(value: JsonValue | undefined): JsonObject[] {
  return Array.isArray(value) ? (value.filter(isObject) as JsonObject[]) : [];
}

function catalog(data: JsonObject, language: Language): string[] {
  const capabilities = [
    ['filterable', 'sciverseFilterableLabel'],
    ['sortable', 'sciverseSortableLabel'],
    ['searchable', 'sciverseSearchableLabel'],
    ['default_returned', 'sciverseDefaultFieldLabel'],
  ] as const;
  return (data.fields as JsonObject[]).map((entry) => {
    const labels = capabilities
      .filter(([key]) => entry[key] === true)
      .map(([, key]) => text(language, key));
    if (typeof entry.projectable === 'boolean') {
      const label = entry.projectable ? 'sciverseProjectableLabel' : 'sciverseUnprojectableLabel';
      labels.push(text(language, label));
    }
    const fieldType = String(entry.type);
    const values = [
      inlineCode(String(entry.name)),
      labeled(language, 'sciverseFieldTypeLabel', inlineCode(fieldType)),
      ...labels,
    ];
    const result = ['- ' + values.join(' · ')];
    const description = value(entry.description);
    if (description) {
      const detail = fieldType.startsWith('List[')
        ? description.split(fieldType).map(inline).join(inlineCode(fieldType))
        : inline(description);
      result.push('  - ' + labeled(language, 'descriptionLabel', detail));
    }
    if (Array.isArray(entry.operators) && entry.operators.length)
      result.push(
        '  - ' +
          labeled(
            language,
            'sciverseFilterOperatorsLabel',
            entry.operators.map((item) => inlineCode(String(item))).join(', '),
          ),
      );
    if (Array.isArray(entry.sample_values) && entry.sample_values.length)
      result.push(
        '  - ' +
          labeled(
            language,
            'sciverseSamplesLabel',
            entry.sample_values.map((item) => inlineCode(JSON.stringify(item))).join(', '),
          ),
      );
    return result.join('\n');
  });
}

function pagination(
  data: JsonObject,
  language: Language,
  countLabel: MessageKey = 'sciverseMatchesLabel',
): string[] {
  const recall = data.recall as JsonObject | undefined;
  const lowerBound = recall?.total_count_relation === 'gte';
  const count =
    (lowerBound ? text(language, 'sciverseAtLeast') + ' ' : '') + String(data.total_count);
  const page =
    String(data.page) + (!lowerBound && data.total_pages ? '/' + String(data.total_pages) : '');
  return [
    labeled(language, countLabel, count) + ' · ' + labeled(language, 'sciversePageLabel', page),
    ...(recall?.relaxation_applied === true ? [text(language, 'sciverseRelaxed')] : []),
    ...(data.next_cursor
      ? [labeled(language, 'sciverseNextCursorLabel', inlineCode(String(data.next_cursor)))]
      : []),
  ];
}

function paper(item: JsonObject, language: Language): string[] {
  const title = value(item.title) || value(item.doi) || value(item.unique_id);
  const doi = value(item.doi);
  const authors = list(item.author)
    .map((author) => value(author.name))
    .filter(Boolean);
  const venue = value(item.publication_venue_name_unified) || value(item.publication_venue_name);
  const date =
    value(item.publication_published_date) ||
    (typeof item.publication_published_year === 'number'
      ? String(item.publication_published_year)
      : '');
  const oa = [
    value(item.access_oa_url),
    ...list(item.locations).map((location) => value(location.landing_page_url)),
  ].find((url) => /^https?:\/\//i.test(url));
  return [
    title && '## ' + inline(title),
    authors.length ? labeled(language, 'authorLabel', authors.map(inline).join(', ')) : '',
    venue && labeled(language, 'sciverseVenueLabel', inline(venue)),
    date && labeled(language, 'publishedLabel', inline(date)),
    doi &&
      'DOI' +
        colon(language) +
        link('https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/'), doi),
    oa ? labeled(language, 'urlLabel', link(oa)) : '',
    identifiers(item, ['unique_id', 'doc_id'], language),
    value(item.abstract) && proseField(language, 'sciverseAbstractLabel', value(item.abstract)),
  ].filter(Boolean);
}

export function render(
  operation: Operation,
  data: JsonObject,
  language: Language,
  projection = false,
): string {
  const sections = [sourceLabel('sciverse', language)];
  const addEntries = (entries: JsonObject[], render: (entry: JsonObject) => string[]) => {
    if (!entries.length) sections.push(text(language, 'noResults'));
    for (const entry of entries) {
      const fields = render(entry);
      sections.push(...(fields.length ? fields : [jsonBlock(entry)]));
    }
  };
  switch (operation) {
    case 'catalog': {
      const rows = catalog(data, language);
      sections.push(
        labeled(language, 'sciverseCollectionLabel', inlineCode(String(data.collection))),
      );
      if (rows.length)
        sections.push(
          '## ' + text(language, 'sciverseCatalogFieldsLabel'),
          text(language, 'sciverseCatalogUsage'),
          rows.join('\n'),
        );
      else sections.push(text(language, 'noResults'));
      break;
    }
    case 'search':
      sections[0] +=
        ' · ' + labeled(language, 'sciverseCollectionLabel', inlineCode(String(data.collection)));
      sections.push(...pagination(data, language));
      addEntries(data.results as JsonObject[], (item) => {
        if (projection) return [jsonBlock(item)];
        if (data.collection === 'papers') return paper(item, language);
        return [
          value(item.display_name) && '## ' + inline(value(item.display_name)),
          identifiers(item, ['id'], language),
        ].filter(Boolean);
      });
      break;
    case 'semantic':
      addEntries(data.hits as JsonObject[], (item) =>
        [
          value(item.title) && '## ' + inline(value(item.title)),
          [
            identifiers(item, ['chunk_id', 'doc_id'], language),
            inlineCode('offset') + colon(language) + String(item.offset),
            item.page_no === undefined
              ? ''
              : labeled(language, 'sciverseSourcePageLabel', String(item.page_no)),
          ]
            .filter(Boolean)
            .join(' · '),
          value(item.chunk) && proseField(language, 'textLabel', value(item.chunk)),
        ].filter(Boolean),
      );
      break;
    case 'read':
      if (data.more)
        sections.push(labeled(language, 'sciverseNextOffsetLabel', String(data.next_offset)));
      sections.push(data.text === '' ? text(language, 'sciverseEnd') : String(data.text));
      break;
    case 'relations': {
      let direction: MessageKey = 'sciverseRelatedWorksLabel';
      if (data.relation === 'CITATIONS') direction = 'sciverseCitationsLabel';
      else if (data.relation === 'REFERENCES') direction = 'sciverseReferencesLabel';
      sections.push(
        text(language, direction),
        ...pagination(data, language, 'sciverseRelationsTotalLabel'),
      );
      addEntries(data.items as JsonObject[], (item) =>
        [
          value(item.title) && '## ' + inline(value(item.title)),
          identifiers(item, ['id', 'id_type'], language),
        ].filter(Boolean),
      );
      break;
    }
    case 'resource':
      sections.push(
        labeled(language, 'saved', inlineCode(String(data.path))),
        'MIME' +
          colon(language) +
          inlineCode(String(data.mime_type)) +
          ' · ' +
          labeled(language, 'sciverseResourceBytesLabel', String(data.bytes)),
      );
      break;
  }
  return sections.join('\n\n');
}

export function renderSciverseExecution(record: JsonObject, language: Language): string {
  const sections = [renderExecution(record, language)];
  if (record.search_time_ms !== undefined)
    sections.push(labeled(language, 'sciverseSearchTimeLabel', `${record.search_time_ms} ms`));
  if (record.bytes_returned !== undefined)
    sections.push(labeled(language, 'sciverseContentBytesLabel', String(record.bytes_returned)));
  const scoringModels = (record.scoring_models as JsonObject[] | undefined) ?? [];
  const models = new Set(
    scoringModels
      .map((model) => identifiers(model, ['model_name', 'model_version'], language))
      .filter(Boolean),
  );
  for (const model of models) sections.push(labeled(language, 'sciverseScoringModelLabel', model));
  return sections.filter(Boolean).join('\n');
}
