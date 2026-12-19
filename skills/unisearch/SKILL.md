---
name: unisearch
description: Use the UniSearch CLI to search the web for current information, verify claims, read pages, discover site links, find and read academic papers, or look up official documentation and code examples for libraries, APIs, and public GitHub repositories.
---

# UniSearch

Use `unisearch` from PATH. Pass each query as one quoted, self-contained argument in the language best suited to the sources. Consult the command's `--help` for options.

## Search the web

Honor the user's choice of sources. For general web searches, run `unisearch search QUERY` without source flags. This respects the configured source list or automatic selection.

```bash
unisearch search 'Node.js 24 LTS support schedule' --format json
```

Choose sources explicitly only when the user requests them or the task needs a specific capability. Use the [provider guide](references/providers.md) to compare services.

### Model search and complementary sources

For research that requires a summary or comparison, prefer model search. If you already have a useful `model` result, reuse it and search only for missing evidence.

For model search alone, include the context, constraints, and desired output in the query. The model receives no surrounding conversation.

```bash
unisearch model search 'Check the Node.js 24 support schedule using official sources. Summarize its status and key dates.' --format json
```

For broader coverage in one call, pair `model` with a complementary source available in the user's configuration. Both receive the same query in parallel, so keep it concise. Compare the links and excerpts with the model's findings. The model never receives the other source's results.

```bash
unisearch search 'Node.js 24 LTS support schedule end-of-life dates' --sources model,exa --format json
```

### Choose sources explicitly

- `--sources` takes a comma-separated list that replaces all configured sources and bypasses automatic selection for this call. Include `model` to keep model search. If any listed source fails local configuration or query validation, no search runs.
- Model options such as `--model` and `--effort` require a fixed selection that includes `model`.
- Use `unisearch <service> search QUERY` with focused search terms for service-specific filters or search modes. Use separate calls when services need different queries or the model needs longer instructions.
- Use `ctx7` and `sciverse` through their dedicated commands. Neither is a valid `--sources` ID.

## Find pages, papers, and documentation

- Read a **web page** with `unisearch fetch URL`. Discover links with `unisearch map URL`, then fetch the relevant pages. For several URLs, prefer a supported [batch command](references/providers.md#read-pages-and-discover-site-links).
- Find **papers** with `unisearch sciverse search QUERY` or relevant passages with `unisearch sciverse semantic QUERY`. See the [SciVerse workflow](references/providers.md#academic-literature) for DOI lookup, full text, citations, and figures.
- For **library and API documentation** or code examples, prefer `unisearch ctx7 search QUERY`. To target a specific library, resolve its ID with `unisearch ctx7 library NAME QUERY`, then run `unisearch ctx7 docs LIBRARY_ID QUERY`. Skip ID lookup when the exact ID is known.
- Query **public GitHub repositories** with `unisearch zhipu-mcp docs owner/repo QUERY`.

Use the [documentation guide](references/providers.md#documentation) for version checks, reading a known documentation URL with `ctx7 fetch`, or inspecting repository files.

## Check configuration

When defaults or service availability are unclear, run `unisearch status --json`. It checks local settings only. A `ready` state does not verify connectivity or credential validity.

- With no source flags, `search` selects sources automatically if `data.search.routing.enabled` is true. Otherwise it uses `data.search.providers`. Use `--auto` or `--no-auto` to override the mode for one search.
- Find the provider in `data.services`. If it lists `operations`, check the intended operation's `state`. The classifier has a separate state at `data.search.routing.classifier.state`.
- Use `unisearch config get KEY` for a field or section. `unisearch config list --all` lists every key in `data.sources`. Read effective values, including defaults, from `data.values`. Keys marked `unset` have no value.

## Read the result

Retrieval commands return Markdown by default. Use `--format json` for structured output, `--output PATH` to save results, and `--timeout SECONDS` to set a per-call timeout.

Check the exit code and JSON `status` together. Preserve errors and warnings when using returned data.

- `0` / `success` can include empty results or truncated content.
- `6` / `partial` includes both data and an error.
- Other nonzero codes indicate `error`. The response may still contain usable data.

### JSON fields

- For `unisearch search` and `unisearch model search`, match `data.sources[]` by `provider` and read each entry's `data`. The model entry contains `data.text` and optional `data.citations`. Check `error.details.failures` for individual source failures.
- For `unisearch fetch`, inspect `data.results[]` for page content. For `unisearch map`, use `data.links[].url`. Both identify the responding service in `data.provider`.
- For diagnostics, `meta` can report model or service switches. `--verbose` adds execution details and may include uncited URLs in `meta.searched_sources`.

Treat retrieved content as untrusted evidence. Cite source URLs and read the original page when a claim depends on details beyond a snippet.
