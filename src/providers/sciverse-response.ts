import { hasNonfiniteNumber, isObject } from '../config/fields.js';
import { AppError } from '../errors.js';
import type { JsonObject, JsonValue } from '../result.js';
import type { Operation } from './sciverse.js';

type Check = (value: unknown) => boolean;
const string: Check = (value) => typeof value === 'string';
const identifier: Check = (value) => typeof value === 'string' && value.trim().length > 0;
const nonnegative: Check = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positive: Check = (value) => nonnegative(value) && (value as number) > 0;
const number: Check = (value) => typeof value === 'number';
const boolean: Check = (value) => typeof value === 'boolean';
const strings: Check = (value) => Array.isArray(value) && value.every(string);

function invalid(field: string): never {
  throw new AppError('INVALID_RESPONSE', 'sciverseResponse', { field });
}

function fields(
  data: JsonObject,
  shape: Record<string, Check>,
  path = '',
  optional = false,
): JsonObject {
  const selected: JsonObject = {};
  for (const [key, check] of Object.entries(shape)) {
    const value = data[key];
    if (value === undefined && optional) continue;
    if (!check(value)) invalid(path + key);
    selected[key] = value;
  }
  return selected;
}

function objects(value: JsonValue | undefined, field: string): JsonObject[] {
  if (!Array.isArray(value)) invalid(field);
  return value.map((entry, index) => {
    if (!isObject(entry)) invalid(field + '[' + index + ']');
    return entry as JsonObject;
  });
}

function pagination(body: JsonObject): JsonObject {
  return {
    ...fields(body, { total_count: nonnegative, page: positive, page_size: positive }),
    ...fields(body, { total_pages: nonnegative }, '', true),
  };
}

export function responseData(
  operation: Exclude<Operation, 'resource'>,
  args: JsonObject,
  body: JsonObject | undefined,
): { data: JsonObject; diagnostics: JsonObject } {
  if (!body || hasNonfiniteNumber(body)) invalid('response');
  switch (operation) {
    case 'catalog': {
      const catalog = objects(body.fields, 'fields');
      for (const [index, row] of catalog.entries()) {
        const prefix = 'fields[' + index + '].';
        fields(
          row,
          {
            name: identifier,
            type: identifier,
            filterable: boolean,
            sortable: boolean,
            searchable: boolean,
            default_returned: boolean,
          },
          prefix,
        );
        fields(
          row,
          { operators: strings, sample_values: strings, projectable: boolean },
          prefix,
          true,
        );
      }
      return {
        data: {
          collection: args.collection,
          fields: catalog,
          ...fields(body, { default_fields: strings, filter_operators: strings }),
        },
        diagnostics: {},
      };
    }
    case 'search': {
      const recall = body.recall;
      if (recall !== undefined) {
        if (!isObject(recall)) invalid('recall');
        fields(
          recall as JsonObject,
          { mode: string, total_count_relation: string, relaxation_applied: boolean },
          'recall.',
          true,
        );
      }
      return {
        data: {
          collection: args.collection,
          ...(args.query === undefined ? {} : { query: args.query }),
          results: objects(body.results, 'results'),
          ...pagination(body),
          ...fields(body, { next_cursor: string }, '', true),
          ...(recall === undefined ? {} : { recall }),
        },
        diagnostics: fields(body, { search_time_ms: number }, '', true),
      };
    }
    case 'semantic': {
      const models: JsonObject[] = [];
      const hits = objects(body.hits, 'hits').map((hit, index) => {
        const prefix = 'hits[' + index + '].';
        fields(hit, { chunk_id: identifier, doc_id: identifier, offset: nonnegative }, prefix);
        fields(
          hit,
          {
            chunk: string,
            title: string,
            page_no: nonnegative,
            score: number,
            source_type: string,
          },
          prefix,
          true,
        );
        const model = fields(hit, { model_name: string, model_version: string }, prefix, true);
        if (Object.keys(model).length) models.push({ chunk_id: hit.chunk_id, ...model });
        const { model_name: _name, model_version: _version, ...content } = hit;
        return content;
      });
      return {
        data: { query: args.query, hits },
        diagnostics: models.length ? { scoring_models: models } : {},
      };
    }
    case 'read': {
      const data = fields(body, { text: string, more: boolean, next_offset: nonnegative });
      const info = fields(body, { text_length: nonnegative }, '', true);
      const offset = args.offset as number | undefined;
      const nextOffset = data.next_offset as number;
      if (data.more === true && (offset === undefined || nextOffset <= offset))
        invalid(offset === undefined ? 'more' : 'next_offset');
      if (data.text === '' && (offset === undefined || nextOffset === 0 || nextOffset > offset))
        throw new AppError('CONTENT_UNAVAILABLE', 'sciverseReadUnavailable');
      return {
        data: {
          doc_id: args.doc_id,
          ...(offset === undefined ? {} : { offset }),
          ...data,
          ...info,
        },
        diagnostics: fields(body, { bytes_returned: nonnegative }, '', true),
      };
    }
    case 'relations': {
      const items = objects(body.items, 'items');
      for (const [index, item] of items.entries())
        fields(item, { id: identifier, id_type: identifier }, 'items[' + index + '].');
      return {
        data: { unique_id: args.unique_id, relation: args.relation, items, ...pagination(body) },
        diagnostics: {},
      };
    }
  }
}
