<p align="center">
  <img src="https://raw.githubusercontent.com/ADabbler/unisearch/main/.github/assets/logo.webp" alt="UniSearch 标志" width="900">
</p>

<h1 align="center">UniSearch</h1>

<p align="center">
  <a href="README.md">English</a> · 简体中文
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/unisearch-cli"><img src="https://img.shields.io/npm/v/unisearch-cli?label=unisearch-cli" alt="unisearch-cli npm 版本"></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D24-339933" alt="Node.js 24 或更高版本">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT 许可证"></a>
</p>

UniSearch 是面向 AI Agent 的统一检索 CLI，支持网页搜索、学术文献检索、网页与论文阅读、站内链接发现，以及软件库和代码仓库文档查询。

网页搜索可使用已配置的模型或网页搜索服务，检索来源可手动指定，也可由 UniSearch 按查询自动选择。

## 支持的服务

支持使用 Responses 或 Chat Completions 接口的模型 API，以及 [Exa](https://exa.ai/)、[Keenable](https://keenable.ai/)、[Tavily](https://www.tavily.com/)、[Firecrawl](https://www.firecrawl.dev/)、[Context7](https://context7.com/)、[Jina AI](https://jina.ai/)、智谱 API（[BigModel](https://docs.bigmodel.cn/cn/guide/tools/web-search) / [Z.AI](https://docs.z.ai/guides/tools/web-search)）、智谱 MCP（[BigModel](https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server) / [Z.AI](https://docs.z.ai/devpack/mcp/search-mcp-server)）、[AnySearch](https://www.anysearch.com/)、[TinyFish](https://www.tinyfish.ai/)、[DeepSeek 搜索与抓取](https://api-docs.deepseek.com/zh-cn/guides/search/) 和 [SciVerse](https://sciverse.opendatalab.com/docs)。

模型联网检索需要模型服务提供搜索工具，并在 UniSearch 的配置中启用。API 地址、模型和工具的配置方法见[模型配置](docs/zh-CN/configuration.md#模型配置)。各服务的默认 API 地址和凭证要求见[服务配置](docs/zh-CN/configuration.md#服务配置)。

## 安装

在 Linux、macOS 或 Windows 上使用 Node.js 24 或更高版本及 npm。

```sh
npm install -g unisearch-cli
unisearch --version
```

确保运行 Agent 的进程能通过 PATH 找到 `unisearch`。

## 配置

在交互式终端中打开配置菜单，填写服务凭证、设置统一搜索，并为 Agent 安装 Skill：

```sh
unisearch setup
```

无法使用交互式终端时，可改用 `unisearch config set` 或环境变量。配置后可按需检查：

- `unisearch status` 只检查本地配置，不发起网络请求。
- `unisearch doctor` 联网检查已启用且具备诊断配置的服务，可能消耗额度。`unisearch doctor PROVIDER` 只检查指定服务，例如 `unisearch doctor exa` 只检查 Exa。

全部字段、凭证的保存方式、环境变量、模型协议和排障步骤见[配置文档](docs/zh-CN/configuration.md)。

## 首次搜索

使用当前配置搜索网页。

```sh
unisearch search 'Node.js 24 LTS release schedule'
```

无需配置 API Key 即可对比两个来源。`unisearch search "Node.js 24 LTS" --sources anysearch,parallel` 会将查询分别发送至 AnySearch 和 [Parallel](docs/zh-CN/configuration.md#parallel)。

使用 `unisearch fetch URL` 读取网页，使用 `unisearch map URL` 发现站内链接。全部命令见 `unisearch --help`，选源规则、失败处理和退出码见[设计概览](docs/zh-CN/design.md)。

## 接入 Agent

如果没有在 `setup` 中安装 UniSearch Skill，可以用 `unisearch skills install` 安装，再用 `unisearch skills status` 检查副本。

```sh
unisearch skills install --targets codex,claude
unisearch skills status --targets codex,claude
```

上面的命令把 Skill 安装到 `~/.codex/skills/` 和 `~/.claude/skills/`。安装时省略 `--targets` 可交互选择 Agent。检查时省略它则查看全部目标。支持的目标见 `unisearch skills install --help`。

`unisearch skills install` 创建缺少的副本，并把已有副本同步为随包版本。同步会替换 Agent 目录下的整个 `unisearch` Skill 目录，其中的本地修改会丢失。`unisearch skills status` 只比较副本和随包版本，不修改文件。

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
        wrappingWidth: 212
        curve: bumpY
---
flowchart TD
    accTitle: Agent 如何按需了解配置、选择服务并执行检索
    skill("<b>阅读 UniSearch Skill</b><br/>了解各命令的用途") --> entry{"检索<br/>方式"}
    skill -.-> status("<b>按需查看选源设置和服务状态</b><br/>unisearch status --json")
    status --> entry

    entry --> search("<b>常规网页搜索</b><br/>unisearch search QUERY")
    search ---> sources("<b>UniSearch 按配置选源</b><br/>使用固定来源列表<br/>或根据查询自动选择来源")

    entry --> choose("<b>指定来源或使用特定功能</b><br/>Agent 选择服务和命令<br/>按需查阅 Skill 的服务商指南")
    choose --> run("<b>执行选定的命令</b><br/>例如，单独使用模型搜索<br/>或与其他来源并行检索")
    choose -.-> help("<b>按需确认参数</b><br/>查看命令的 --help")
    help --> run

    sources & run --> review("<b>检查状态、来源和错误</b><br/>按需阅读原文")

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

## 升级与卸载

升级 CLI 并同步已安装的 Skill：

```sh
npm update -g unisearch-cli
unisearch skills update --targets codex,claude
```

移除 Skill 副本并卸载 CLI：

```sh
unisearch skills remove --targets codex,claude
npm uninstall -g unisearch-cli
```

请使用实际安装过的目标。仅执行 npm uninstall 会保留配置和 Skill 副本。需要同时删除配置时，先在卸载前通过 `unisearch config path` 确认位置，再单独删除该文件。

## 贡献

开发与贡献流程见[贡献指南](https://github.com/ADabbler/unisearch/blob/main/CONTRIBUTING.zh-CN.md)，遇到问题可通过 [Issues](https://github.com/ADabbler/unisearch/issues) 反馈。

## 参考项目

UniSearch 参考 [Smart Search](https://github.com/konbakuyomu/smartsearch) 重构。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。

## 致谢

感谢 [LINUX DO](https://linux.do/) 社区。
