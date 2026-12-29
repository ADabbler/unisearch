# CLI output and wording

[简体中文](../zh-CN/cli-style.md) · [Contributing](../../CONTRIBUTING.md)

Provider modules parse upstream responses. [Output modules](../../src/output/) render JSON and Markdown from the same [command result](../../src/result.ts). Share renderers between unified and dedicated commands.

Use comparable commands in this project, including those for other providers, as a reference for wording and layout. Reuse messages and renderers for the same behavior. Use the same names for equivalent options and consistent terms across help, errors, and result labels.

Maintain interface text in [both languages](../../src/i18n/messages.ts). Preserve option names, configuration paths, provider IDs, and error codes in translations. Keep upstream titles, content, and messages in their original language.

## JSON structure

| Field    | Contract                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `status` | Describes the whole command. A search with no hits can be a `success`.                                                          |
| `data`   | Holds operation results. Required for `partial`. An `error` may retain data already obtained.                                   |
| `error`  | Required for `partial` and `error`. Use a stable `code` for callers, a readable `message`, and structured context in `details`. |
| `meta`   | Records service or model switches. With `--verbose`, it also holds timing and attempt details. Omit empty `meta`.               |

- Use `snake_case` for multiword fields defined by UniSearch. Include units in field names such as `elapsed_ms`. Preserve original keys in raw upstream objects.
- Keep types and collection nesting stable. Distinguish an absent field from a meaningful `[]`, `null`, `false`, or `0`.
- Both `search` and `model search` return each source's `provider` and `data` in `data.sources[]`, even for one source.
- Retain usable results on partial failure. In `error.details.failures[]`, identify failed sources by provider ID and failed pages by URL.

## Markdown layout

| Context          | Layout and [shared helpers](../../src/output/markdown.ts)                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web search       | `rankedResults` preserves result order. Use an ordered list for links alone. If any entry has more information to display, give every entry a numbered heading.             |
| Multiple sources | When several sources return data, use level-two headings for sources and level-three headings for results. Keep link-only lists intact. Identify each source once.          |
| Page reading     | `renderPages` puts the source and link on one line for a single page. For multiple pages, show the source once and give each page a numbered heading.                       |
| Short fields     | Separate a source and link or adjacent fields such as date and author with a middle dot surrounded by spaces, as in `Source: Keenable · Guide`.                             |
| Summary and body | Use `proseField` for summaries. Show identical summaries and bodies once. `pageBody` preserves standalone page formatting and fences text within search results or batches. |

Use `link` for links, `inlineCode` for identifiers, and `fenced` or `jsonBlock` for code and structured content. Omit empty optional sections and redundant notices about missing optional fields. Indicate when a search has no hits or requested text is missing or truncated.

This `keenable search` result has only an indexing time. JSON preserves it in `acquired_at`. Markdown omits it to avoid implying a publication date.

```json
{
  "status": "success",
  "data": {
    "provider": "keenable",
    "results": [
      {
        "url": "https://example.org/guide",
        "title": "Guide",
        "acquired_at": "2026-12-01T10:00:00Z",
        "snippet": "Use the CLI."
      }
    ]
  }
}
```

```markdown
Source: Keenable

## 1. [Guide](https://example.org/guide)

**Summary**: Use the CLI.
```

## Command help and arguments

- In [command definitions](../../src/cli/program.ts), use `summary()` for the parent's command list, as in “Search the web”. Use `description()` for behavior, as in “Search the web for links and snippets”. If both would say the same thing, set only the description.
- Put frequent options first and related options together. Use `addContentOptions` for output, timeouts, and diagnostics.
- Explain the option's purpose, then give applicable services, accepted values, units, defaults, and conflicts as needed. Distinguish configured values from built-in defaults.
- Keep help strings on one line. Let [TerminalHelp](../../src/cli/help.ts) wrap them. Use `UNISEARCH_LANG` to check [wide and narrow layouts](../../tests/cli.test.ts) in both languages.

## Errors and notices

- Omit final periods on short labels, statuses, and single-sentence errors. Use `colon` and `parenthetical` for localized punctuation.
- State what failed and how to fix it when possible. Identify the option, field, or URL in [AppError](../../src/errors.ts) details without repeating it in the message.
- Use `warnings` to display upstream notices near the affected source or page. Use `diagnostic` to quote each line of a multiline message. Redact secrets before rendering diagnostics.
- Distinguish the API's `http_status` from the target page's `page_status`. Use the [execution renderer](../../src/output/execution.ts) for request IDs, retry waits, and other attempt details.

## Output channels

Retrieval commands default to Markdown and accept `--format json`. Use `--json` for `status` and `doctor`. Both `config list` and `config get` always return JSON. If the CLI cannot determine a valid format, report the error as plain text on stderr.

| Direct output                      | stdout                                                                   | stderr                                         |
| ---------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------- |
| JSON                               | One complete object, including any error and requested execution details | No duplicate error                             |
| Markdown success or partial result | Usable data and a failure summary for partial results                    | Execution details with `--verbose`             |
| Markdown error                     | Retained data with the error summary, otherwise empty                    | Error, plus execution details with `--verbose` |

Let the [shared output layer](../../src/output/index.ts) handle `--output`.

- Saving JSON or Markdown leaves stdout empty. For saved partial or failed results, stderr reports the error and path. JSON execution details stay in the file. Markdown execution details go to stderr.
- On cancellation, report the result directly as shown in the table above. If the file has already been replaced, the error details also include `output_saved: true` and `path`.
- Binary downloads write only the resource to the file and report the command result separately.

See [results and output](design.md#results-and-output) for exit codes and file replacement rules. When changing output channels, use the [shared output tests](../../tests/output.test.ts) to check exit codes, stdout, stderr, and file contents.
