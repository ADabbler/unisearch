<p align="center">
  <img src="https://raw.githubusercontent.com/ADabbler/unisearch/main/.github/assets/logo.webp" alt="UniSearch logo" width="900">
</p>

<h1 align="center">UniSearch</h1>

<p align="center">
  English · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/unisearch-cli"><img src="https://img.shields.io/npm/v/unisearch-cli?label=unisearch-cli" alt="unisearch-cli npm version"></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D24-339933" alt="Node.js 24 or later">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License"></a>
</p>

UniSearch is a unified retrieval CLI for AI agents. It supports web search, academic literature search, reading web pages and papers, discovering site links, and looking up documentation for libraries and code repositories.

Web searches can use a configured model or web search services. Search sources can be specified manually or selected by UniSearch based on the query.

## Supported services

UniSearch supports model APIs using Responses or Chat Completions, along with [Exa](https://exa.ai/), [Keenable](https://keenable.ai/), [Tavily](https://www.tavily.com/), [Firecrawl](https://www.firecrawl.dev/), [Context7](https://context7.com/), [Jina AI](https://jina.ai/), Zhipu API ([BigModel](https://docs.bigmodel.cn/cn/guide/tools/web-search) / [Z.AI](https://docs.z.ai/guides/tools/web-search)), Zhipu MCP ([BigModel](https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server) / [Z.AI](https://docs.z.ai/devpack/mcp/search-mcp-server)), [AnySearch](https://www.anysearch.com/), [TinyFish](https://www.tinyfish.ai/), [DeepSeek Search & Fetch](https://api-docs.deepseek.com/guides/search/) and [SciVerse](https://sciverse.opendatalab.com/docs).

For a model to search the web, the model service must provide a search tool and the tool must be enabled in the UniSearch configuration. See [model settings](docs/en/configuration.md#model-settings) for how to configure the API address, model, and tools. See [service settings](docs/en/configuration.md#service-settings) for default API addresses and credential requirements.

## Install

Use Node.js 24 or later and npm on Linux, macOS, or Windows.

```sh
npm install -g unisearch-cli
unisearch --version
```

Ensure `unisearch` is available on the PATH of the process running your agent.

## Configure

Open the configuration menu in an interactive terminal to enter service credentials, set up unified search, and install the Skill for your agents:

```sh
unisearch setup
```

If an interactive terminal is unavailable, use `unisearch config set` or environment variables instead. After configuring, check the configuration as needed:

- `unisearch status` checks local configuration only and sends no network requests.
- `unisearch doctor` runs online checks for enabled services with usable diagnostic settings and may consume quota. `unisearch doctor PROVIDER` checks only the specified service; for example, `unisearch doctor exa` checks Exa.

See [Configuration](docs/en/configuration.md) for all fields, how credentials are stored, environment variables, model protocols, and troubleshooting.

## First search

Search the web with your current configuration.

```sh
unisearch search 'Node.js 24 LTS release schedule'
```

To compare two sources without setting up API keys, run `unisearch search "Node.js 24 LTS" --sources anysearch,parallel`. This sends your query to both AnySearch and [Parallel](docs/en/configuration.md#parallel).

Use `unisearch fetch URL` to read a page and `unisearch map URL` to discover links within a site. `unisearch --help` lists all commands, and the [design overview](docs/en/design.md) explains source selection, failure handling, and exit codes.

## Connect an agent

If you did not add the UniSearch Skill during `setup`, use `unisearch skills install` to add it and `unisearch skills status` to check the installed copies.

```sh
unisearch skills install --targets codex,claude
unisearch skills status --targets codex,claude
```

The example installs the Skill under `~/.codex/skills/` and `~/.claude/skills/`. Omit `--targets` during installation to select agents interactively. Omit it in `unisearch skills status` to check all targets. `unisearch skills install --help` lists the supported targets.

`unisearch skills install` creates missing copies and synchronizes existing ones with the bundled version. Synchronizing replaces the entire `unisearch` Skill directory under the agent's directory, so local edits in it are lost. `unisearch skills status` only compares the installed copies with the bundled version and does not modify files.

```mermaid
---
config:
    layout: dagre
    themeVariables:
        fontSize: 14px
    flowchart:
        nodeSpacing: 28
        rankSpacing: 24
        padding: 8
        diagramPadding: 4
        minNodeWidth: 0
        wrappingWidth: 264
        curve: bumpY
---
flowchart TD
    accTitle: How agents check settings, choose providers, and run UniSearch commands
    skill("<b>Read the UniSearch Skill</b><br/>Learn when to use each command") --> entry{"Search<br/>method"}
    skill -.-> status("<b>Check settings and services if needed</b><br/>unisearch status --json")
    status --> entry

    entry --> search("<b>General web search</b><br/>unisearch search QUERY")
    search ---> sources("<b>UniSearch follows your settings</b><br/>It uses a fixed list or selects sources<br/>based on the query")

    entry --> choose("<b>Specific sources or features</b><br/>Choose sources and a command<br/>Consult the provider guide as needed")
    choose --> run("<b>Run the selected command</b><br/>For example, run model search alone<br/>or in parallel with other sources")
    choose -.-> help("<b>Check options if needed</b><br/>Run the command with --help")
    help --> run

    sources & run --> review("<b>Check status, sources, and errors</b><br/>Read the original pages as needed")

    linkStyle default stroke:#788CA3,stroke-width:1.5px;
    classDef shared fill:#EAF1FA,stroke:#8DA5C1,color:#17324C;
    classDef neutral fill:#F5F8FC,stroke:#A1B3C8,color:#243D56;
    classDef agent fill:#E8F3FC,stroke:#80ACD3,color:#1A4264;
    classDef configured fill:#E5F4EF,stroke:#7DB4A5,color:#1B5646;
    class skill,entry,review shared;
    class status,help neutral;
    class choose,run agent;
    class search,sources configured;
```

## Upgrade and uninstall

Upgrade the CLI and synchronize installed Skill copies:

```sh
npm update -g unisearch-cli
unisearch skills update --targets codex,claude
```

To remove the Skill copies and uninstall the CLI:

```sh
unisearch skills remove --targets codex,claude
npm uninstall -g unisearch-cli
```

Use the targets you actually installed. Running npm uninstall alone preserves both configuration and Skill copies. To delete configuration as well, locate it with `unisearch config path` before uninstalling and remove that file separately.

## Contributing

See the [contributing guide](https://github.com/ADabbler/unisearch/blob/main/CONTRIBUTING.md) for development and contribution instructions. Report problems through [Issues](https://github.com/ADabbler/unisearch/issues).

## Reference project

UniSearch was rebuilt with reference to [Smart Search](https://github.com/konbakuyomu/smartsearch).

## License

This project is licensed under the [MIT License](LICENSE).

## Acknowledgements

Thanks to the [LINUX DO](https://linux.do/) community.
