# Provider guide

## Web search sources

These IDs work with `unisearch search QUERY --sources IDS`. The provider-specific flags below belong to dedicated commands. Check `unisearch <service> search --help` for options.

| ID | When to use it |
|---|---|
| `model` | Research a question, compare findings, and summarize the evidence with available references. Some models also support searching X posts and threads. |
| `exa` | Find ranked links and excerpts by meaning. Categories include companies, scholarly publications, news, personal sites, financial reports, and people. |
| `keenable` | Find ranked web pages with citable snippets and publication dates on Keenable's own index. Supports `pro` or `realtime` modes, site and excluded-domain filters, and publish/index date filters. |
| `tavily` | Find general, news, or finance sources with snippets or summaries. Supports date and domain filters, language preference, and cache freshness controls. |
| `firecrawl` | Find passages or summaries from the web, research sites, PDFs, developer resources, or US government publications. The default search country is US. |
| `jina` | Find web pages, news, or images with links and descriptions. |
| `zhipu` | Retrieve linked titles and summaries using the configured platform's search engine. |
| `zhipu-mcp` | Retrieve web links and summaries through GLM Coding Plan. |
| `anysearch` | Combine and rerank sources by query intent, or search a specific domain using tags. |
| `tinyfish` | Find web pages, news, or papers by location and language. Use `--search-type research_paper` for publication-year filters and metadata such as authors, venue, and citation counts. |
| `deepseek` | Get multilingual summaries with authority and rerank scores. Supports `site:`, `lang:`, `after:`, and `before:`. The query including filters and the optional `--question` each allow up to 10,000 Unicode code points. |

### Search modes

- Exa's `--search-type auto` balances quality and speed within Exa. `lite` uses indexed content without live page fetching. `deep-lite` and `deep` offer lightweight and more extensive research.
- Keenable's `--mode pro` favors deeper retrieval and ranking quality; `realtime` favors the fastest response. Pass `--objective` with brief natural-language context to help ranking, and narrow results with `--site`, `--exclude-domains`, `--published-after`/`--published-before` (date, timestamp, or relative offset like `7d`), or `--snippet-max-length`.
- Tavily's `basic` balances relevance and latency. `fast` favors speed and `ultra-fast` returns one summary per URL. These modes cost one credit per search. `advanced` prioritizes relevance and costs two.
- Firecrawl's `research` finds research pages. For structured paper records, use SciVerse or TinyFish. Combine `research` with `pdf` when useful. Use `developer` or `gov` alone, without page text or filters.

### AnySearch vertical search

For general search, skip domain discovery. For a specialized search, reuse known tags and parameters or look them up as needed.

1. `unisearch anysearch domains` lists the bundled domains offline.
2. `unisearch anysearch domains DOMAIN` retrieves full tags and parameter definitions online. Check required and conditional fields.
3. Pass the full tag to `unisearch anysearch search QUERY --tag TAG`. Supply any parameters as a JSON object with `--params`.

### Zhipu platforms and engines

Read `platform` from the relevant `zhipu` or `zhipu-mcp` entry in `data.services` returned by `unisearch status --json`. Only `unisearch zhipu search` accepts `--engine`.

- On `bigmodel`, `search_std` serves everyday queries at a lower published price than the pro engines. `search_pro` combines engines. `search_pro_sogou` includes Tencent News, Penguin accounts, and Zhihu. `search_pro_quark` uses Quark's web search.
- On `zai`, use `search-prime`.

Engine choice affects supported result counts and filters. Consult `unisearch zhipu search --help` before combining them.

## Academic literature

Use `unisearch sciverse search QUERY` for keywords or `unisearch sciverse search --doi DOI` for an exact DOI. Add `--format json` to read `data.results[]`. Cite the DOI or source URL.

- To filter, sort, or select fields, inspect `unisearch sciverse catalog --collection COLLECTION` for the same collection.
- Keep the search conditions and limit unchanged across pages. With ranking boosts enabled, use `--page`. Otherwise, when `data.next_cursor` is available, pass it to `--cursor` and omit `--page`.
- To find passages, run `unisearch sciverse semantic QUERY`. To narrow the search to a paper, use its `doc_id` in `--filters '{"doc_id":"DOC_ID"}'`. Read each hit's `chunk` when available.
- To read the paper, use `unisearch sciverse read DOC_ID`. Take `doc_id` from the paper record or a semantic hit in `data.hits[]`. Pass the hit's `offset` to `--offset` to start at the passage. Read `data.text` and continue with `data.next_offset` while `data.more` is true.
- To trace citations, use the paper record's `unique_id` with `unisearch sciverse relations UNIQUE_ID`. Choose `--relation citations` for papers citing this work, `references` for works it cites, or `related-works` for similar papers. In `data.items[]`, reuse `id` as a `UNIQUE_ID` when `id_type` is `sciverse`. For `doi`, look it up with `sciverse search --doi`.
- To download a figure, take its relative path from `data.text` and run `unisearch sciverse resource 'FIGURE_PATH' --output 'PATH'`. The file contains the image. The command prints a download summary.

## Read pages and discover site links

Unified `fetch` and `map` use the configured service order. To use a specific service or read multiple URLs, choose a dedicated command.

| Task | Command |
|---|---|
| Batch page text and optional excerpts | `unisearch exa fetch URL...` |
| Batch markdown pages or prompt extraction | `unisearch keenable fetch URL...` (1–20 URLs; `--max-chars`, `--prompt`, `--max-age-hours` for cache freshness or `-1` index-only) |
| Batch extraction | `unisearch tavily extract URL...` or `unisearch tinyfish fetch URL...` |
| Markdown from dynamic pages | `unisearch firecrawl scrape URL` |
| Web pages or remote PDFs | `unisearch jina fetch URL` |
| Single-page extraction | `unisearch anysearch extract URL` |
| Single-page reading | `unisearch <service> fetch URL` with `zhipu`, `zhipu-mcp`, or `deepseek` |
| Site links | `unisearch tavily map URL` or `unisearch firecrawl map URL` |

## Documentation

For Context7, keep the actual documentation question in each lookup.

- `ctx7 search` accepts library and version preferences via `--library` and `--library-version`.
- For `ctx7 docs`, take the matching `id` from `ctx7 library`'s `data.results[]`, including the leading slash. To target a version listed separately in `versions`, append it to the base ID, as in `/owner/repo/v2`.
- Check the returned library and `data.version` before making version-specific claims. If `data.version.libraries` is present, check each relevant library. An unverified version can return snippets alongside an error.
- For a known public page, use `unisearch ctx7 fetch URL --query QUERY` to get relevant passages in `data.highlights[]`. For continuous text, omit `--query` and pass `data.next_offset` to `--offset` when available. The two options cannot be combined.

For a public GitHub repository, use `owner/repo` without a leading slash. List files with `unisearch zhipu-mcp tree owner/repo` or inspect a subdirectory with `--path PATH`. Read a file with `unisearch zhipu-mcp read-file owner/repo PATH`.
