---
name: unisearch
description: Use the UniSearch CLI for current web search, academic literature search, source-backed fact checking, page reading, site link discovery, and official, library, API, or public GitHub repository documentation lookup.
---

# UniSearch

## Use the CLI

Use `unisearch` from PATH. Consult the relevant command's `--help` for options as needed.

- If the search defaults or service configuration are unknown, run `unisearch status --json`. `data.search.providers` lists the sources `search` uses when automatic search source selection is off and `--sources` is omitted. `data.search.routing.enabled: true` means automatic search source selection is the default.
- `data.services` reports each service's configuration status. When an entry includes `operations`, read the `state` of the operation you intend to call. `data.search.routing.classifier.state` reports classifier configuration status. These checks do not access the network.
- For configuration tasks, use `unisearch config list --all` to inspect effective settings, including defaults; fields without a value are omitted. Use `unisearch config get KEY` to inspect a field or section.

Common options for retrieval commands:

- `--format json`: Structured output; the default is Markdown.
- `--output PATH`: Redirect Markdown or JSON results to a file.
- `--timeout SECONDS`: Override this call's timeout.
- `--verbose`: Show execution details for diagnosing a request.

## Choose an entry

For library, framework, SDK, or API documentation and code examples, prefer Context7.

- `unisearch search QUERY`: Use the default search mode reported by `status`. `--sources IDS` replaces the entire source list for this call with comma-separated IDs and bypasses automatic search source selection. `--auto` selects suitable sources and their supported search settings; `--no-auto` uses the configured source list. Multiple sources run in parallel.
- `unisearch model search QUERY`: Search through the configured model, returning findings and available references.
- `unisearch <service> search QUERY`: Direct service search, such as `unisearch exa search QUERY`.
- `unisearch sciverse search QUERY`: Find papers by keyword. Use `unisearch sciverse semantic QUERY` to find passages relevant to a research question. For full text, citations, and figures, see the [SciVerse workflow](references/providers.md#academic-literature).
- `unisearch fetch URL`: Read one page using the configured service order.
- `unisearch map URL`: Discover links within a site, then select pages to read.
- `unisearch ctx7 search QUERY`: Automatically select relevant libraries and retrieve documentation for the question.
- `unisearch ctx7 fetch URL`: Read a known public web page, optionally returning only sections relevant to a question.
- `unisearch ctx7 library NAME QUERY`: If the library ID is unknown, find candidates using the library name and the actual documentation question. Select the matching library and version when relevant.
- `unisearch ctx7 docs LIBRARY_ID QUERY`: Retrieve documentation and code examples using the selected candidate's ID and the documentation question. Skip library lookup when an exact matching ID is already known.
- `unisearch zhipu-mcp docs REPO QUERY`: Query repository documentation. Use `owner/repo`; discover directory and file operations through the group help.
- For multiple URLs, prefer a batch operation when the chosen service supports it, such as `unisearch tavily extract URL...`.

Use `search --sources model,exa` to run model search and Exa together. Model-specific options, such as `--model` and `--effort`, require automatic search source selection to be off and `model` to be selected.

Use dedicated service commands for service-specific filters, content, cache, or discovery options.

Read the [provider guide](references/providers.md) when choosing a provider or comparing service capabilities. Choose by task, configured availability, and user preference.

## Form the query

Keep QUERY self-contained and pass it as one quoted argument. Choose its language for the target sources.

- Model search: Describe the research task in natural language, including relevant context, version, date, or region constraints, and any requirements for the findings' language or structure. The model receives no surrounding conversation.
- Direct service search: Use focused search terms or a concise question. Apply supported filters for date, domain, region, or source-language constraints; consult the operation's `--help` for their scope and limits.
- With multiple sources, the same QUERY goes unchanged to every selected service. Keep it concise and focused on retrieval, within each service's query limits. Use separate model and service calls for longer model instructions or different queries and filters.

Model research request:

```bash
unisearch model search 'Check the current Node.js 24 support schedule using official sources. Summarize its status and key dates.' --format json
```

Shared query with multiple sources:

```bash
unisearch search 'Node.js 24 LTS support schedule end-of-life dates' --sources exa,tavily --format json
```

## Read the result

For JSON results, check the exit code and `status`:

- `success` / `0`: Completed; an empty result can be valid.
- `partial` / `6`: Partially completed.
- `error` / other nonzero codes: Failed.

Both `partial` and `error` may contain usable `data`. Preserve accompanying errors and warnings when using it. The shape of `data` depends on the command.

Check for truncated or missing content even when `status` is `success`.

`meta` may contain model or service switching summaries; `--verbose` adds execution details in JSON output.

For `unisearch search` and `unisearch model search`, match `data.sources` entries by `provider` and read each entry's `data`. Model entries provide search text in `data.text` and optional references in `data.citations`. Source-specific failures are in `error.details.failures`.

Results from other sources are not passed to the model.

With `--verbose`, `meta.searched_sources` lists additional pages the model searched that are outside its citation list.

Cite source URLs. Read the page when a claim depends on details beyond a search snippet; `map` returns links, not page content.
