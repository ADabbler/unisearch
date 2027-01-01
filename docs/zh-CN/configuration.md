# 配置

[English](../en/configuration.md) · [README](../../README.zh-CN.md)

## 目录

- [配置与查询](#配置与查询)
- [文件位置与优先级](#文件位置与优先级)
- [凭证管理](#凭证管理)
- [公共设置](#公共设置)
  - [界面语言](#界面语言)
  - [执行设置](#执行设置)
  - [统一 search](#统一-search)
    - [自动选择搜索来源](#自动选择搜索来源)
  - [统一 fetch 与 map](#统一-fetch-与-map)
  - [服务开关](#服务开关)
- [模型配置](#模型配置)
  - [模型选择](#模型选择)
  - [工具配置](#工具配置)
- [服务配置](#服务配置)
  - [Exa](#exa)
  - [Keenable](#keenable)
  - [Tavily](#tavily)
  - [Firecrawl](#firecrawl)
  - [Context7](#context7)
  - [Jina](#jina)
  - [智谱 API](#智谱-api)
  - [智谱 MCP](#智谱-mcp)
  - [AnySearch](#anysearch)
  - [Parallel](#parallel)
  - [TinyFish](#tinyfish)
  - [DeepSeek](#deepseek)
  - [SciVerse](#sciverse)
- [配置示例](#配置示例)
- [检查与排障](#检查与排障)

## 配置与查询

通过 `unisearch setup` 可交互式配置服务连接与凭证、统一搜索和界面语言，并为所选 Agent 安装 UniSearch Skill。保存前可预览配置改动和 Skill 安装路径。`setup` 需要交互式终端。

设置可通过 `unisearch config` 查询和修改，也可直接在[配置文件](#文件位置)中编辑。

`KEY` 填写下方配置表中的字段名。点号 `.` 分隔配置文件中的嵌套层级，例如 `providers.exa.search.limit` 对应 JSON 中的 `providers` → `exa` → `search` → `limit`。

| 命令                             | 作用                                       |
| -------------------------------- | ------------------------------------------ |
| `unisearch config path`          | 显示配置文件路径。                         |
| `unisearch config list`          | 列出已设置的配置项及来源。                 |
| `unisearch config list --all`    | 列出所有字段及其来源，包括没有值的字段。   |
| `unisearch config get KEY`       | 查看一个配置项或一组配置，含默认值和来源。 |
| `unisearch config set KEY VALUE` | 设置并保存一个配置项。                     |
| `unisearch config unset KEY`     | 删除已保存的配置项或整组配置。             |

也可以在 `unisearch config list --all` 返回的 `data.sources` 中查找所有可用的 `KEY`。来源为 `default` 表示使用内置默认值。标为 `unset` 的字段未设置且没有默认值，不会出现在 `data.values` 中。

例如，设置、查询并删除 Exa 的搜索结果数量上限：

```sh
unisearch config set providers.exa.search.limit 10
unisearch config get providers.exa.search.limit
unisearch config unset providers.exa.search.limit
```

查询或删除 Exa 的整组配置时，将上述 `get` 或 `unset` 命令中的字段名替换为 `providers.exa`。

`VALUE` 的类型与取值见下方配置表。数组使用 JSON 格式并用引号包住，例如 `'["exa","jina"]'`；设置数组会替换原有列表。

配置表中，“无”表示没有默认值，“—”表示不支持环境变量覆盖。

## 文件位置与优先级

### 文件位置

UniSearch 读取一个用户配置文件：

| 系统    | 默认配置路径                                                                                                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Linux   | `XDG_CONFIG_HOME` 为绝对路径时使用 `$XDG_CONFIG_HOME/unisearch/config.json`，否则使用 `~/.config/unisearch/config.json`。    |
| macOS   | `~/Library/Application Support/unisearch/config.json`                                                                        |
| Windows | `%LOCALAPPDATA%\unisearch\config.json`；未设置 `LOCALAPPDATA` 时，使用用户主目录下的 `AppData\Local\unisearch\config.json`。 |

`UNISEARCH_CONFIG_PATH` 可以指定其他文件，相对路径从命令的工作目录解析。文件须为 UTF-8 编码的 JSON 对象，不接受注释或尾随逗号。UniSearch 不自动加载项目配置或 `.env` 文件。

默认文件不存在时，使用环境变量和内置默认值。自定义路径尚无文件时，先用 `unisearch setup` 或 `unisearch config set` 初始化。

### 生效优先级

支持覆盖的选项按以下优先级生效：

1. 本次命令显式传入的选项。
2. 对应字段的环境变量。
3. 配置文件中的值。
4. 内置默认值。

配置修改在下次 CLI 调用时生效。`config unset` 只删除文件中的保存值；环境变量仍会覆盖文件值和默认值，需要在启动 CLI 的环境中单独修改或移除。

## 凭证管理

用 `setup` 的隐藏输入或 `config set` 保存 API Key，也可设置表格中对应的环境变量。保存的 API Key 以明文存放在配置文件中；`config list` 和 `config get` 会将其显示为 `[REDACTED]`。使用环境变量提供凭证时，无需写入配置文件。

直接在命令行传入 API Key 可能将其留在 shell 历史和进程参数中。

## 公共设置

### 界面语言

| 字段       | 类型与取值         | 默认值 | 环境变量         |
| ---------- | ------------------ | ------ | ---------------- |
| `language` | `en`、`zh`、`auto` | `auto` | `UNISEARCH_LANG` |

`auto` 按 `LC_ALL`、`LC_MESSAGES`、`LANG` 判断，都未设置时使用系统区域设置：中文区域使用中文，其他使用英文。服务返回的内容保留原文。

### 执行设置

| 字段                        | 类型与取值                                                 | 默认值 | 环境变量                    |
| --------------------------- | ---------------------------------------------------------- | ------ | --------------------------- |
| `execution.timeout_seconds` | 正整数，单位为秒                                           | `300`  | `UNISEARCH_TIMEOUT_SECONDS` |
| `execution.retries`         | 非负整数，每个请求的额外重试次数；`0` 关闭重试             | `2`    | `UNISEARCH_RETRIES`         |
| `execution.fallback`        | `true`、`false`，控制备用模型和统一 fetch/map 的跨服务切换 | `true` | `UNISEARCH_FALLBACK`        |

单次调用可用 `--timeout SECONDS` 覆盖时限。`--no-fallback` 关闭模型或服务切换，不影响重试。模型流式请求采用[单独的超时规则](design.md#超时重试和取消)。

### 统一 search

| 字段               | 类型与取值                                                                                                                                              | 默认值      | 环境变量 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------- |
| `search.providers` | 非空来源 ID 数组；支持 `model`、`exa`、`keenable`、`tavily`、`firecrawl`、`jina`、`zhipu`、`zhipu-mcp`、`anysearch`、`tinyfish`、`deepseek`、`parallel` | `["model"]` | —        |

关闭自动选择时，`unisearch search` 使用此列表。`--sources IDS` 指定本次调用的完整来源列表，优先于配置列表和自动选择；多个 ID 用逗号分隔。

列表中的 ID 不能重复，且须为受支持、已启用并配置完整的服务，否则命令在发出请求前报错。默认列表仅含 `model`，未配置模型时需用 `--sources` 指定其他来源。

配置好 Exa 和 Tavily 后，可以将它们保存为固定来源。已默认启用自动选择时，`--no-auto` 让本次搜索使用这份列表。

```sh
unisearch config set search.providers '["exa","tavily"]'
unisearch search "搜索问题" --no-auto
```

来源不含 `model` 时无需模型配置。未使用自动选择且来源包含 `model` 时，可使用 `--model`、`--effort` 等模型搜索专属参数。比如已配置模型和 Exa，且模型支持 `low`，就可以为本次调用指定思考等级。

```sh
unisearch search "搜索问题" --sources model,exa --effort low
```

完整参数见 `unisearch search --help`。

#### 自动选择搜索来源

| 字段                                 | 类型与取值                     | 默认值                       | 环境变量                        |
| ------------------------------------ | ------------------------------ | ---------------------------- | ------------------------------- |
| `search.routing.enabled`             | `true` 或 `false`              | `false`                      | `UNISEARCH_ROUTING_ENABLED`     |
| `search.routing.max_sources`         | 正整数；每次最多选择的来源数量 | `3`                          | `UNISEARCH_ROUTING_MAX_SOURCES` |
| `search.routing.classifier.protocol` | `typesafe`                     | `typesafe`                   | `UNISEARCH_CLASSIFIER_PROTOCOL` |
| `search.routing.classifier.base_url` | HTTP(S) API 根地址             | `https://api.typesafe.ai/v1` | `UNISEARCH_CLASSIFIER_BASE_URL` |
| `search.routing.classifier.api_key`  | 分类服务凭证                   | 无                           | `UNISEARCH_CLASSIFIER_API_KEY`  |
| `search.routing.classifier.model`    | 分类模型 ID                    | 无                           | `UNISEARCH_CLASSIFIER_MODEL_ID` |

`search.routing.enabled` 为 `true` 时，默认启用自动选择。`--auto` 和 `--no-auto` 分别启用和禁用自动选择，仅对本次搜索生效。

在 `setup` 中将自动选择设为默认模式前，需先配置分类器。只有一个适用来源且无需选参时，命令不会调用分类器，会直接搜索。

```sh
unisearch config set search.routing.classifier.api_key 'example-classifier-key'
unisearch config set search.routing.classifier.model your-classifier-model-id
unisearch config set search.routing.enabled true
```

实际选中的来源数量可以少于 `search.routing.max_sources`。在自动选择下，`providers.exa.search.search_type`、`providers.tavily.search.search_depth` 和 `providers.zhipu.search.engine` 的保存值只作为偏好，本次搜索可能改用其他取值，费用也可能不同。结果数量等其他设置照常生效。选源与选参的规则见[设计概览](design.md#自动选源和选参)。

### 统一 fetch 与 map

| 字段              | 类型与取值                           | 默认值                                                                                                               | 环境变量 |
| ----------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | -------- |
| `fetch.providers` | 有序服务 ID 数组，取值见“默认值”一栏 | `firecrawl` → `keenable` → `exa` → `tinyfish` → `tavily` → `jina` → `zhipu` → `zhipu-mcp` → `anysearch` → `deepseek` | —        |
| `map.providers`   | 有序服务 ID 数组，取值见“默认值”一栏 | `tavily` → `firecrawl`                                                                                               | —        |

列表顺序即尝试顺序。列表中的 ID 不能重复，空列表 `[]` 会导致对应命令报错；服务专用命令不受列表影响。

统一命令复用各服务的配置。`map --limit` 可覆盖本次的数量设置，各服务对数量的定义见下方配置表。

### 服务开关

| 字段                     | 类型与取值                | 默认值 | 环境变量 |
| ------------------------ | ------------------------- | ------ | -------- |
| `providers.<id>.enabled` | `true` 启用，`false` 禁用 | `true` | —        |

`<id>` 为 `model`、`exa`、`keenable`、`tavily`、`firecrawl`、`ctx7`、`jina`、`zhipu`、`zhipu-mcp`、`anysearch`、`tinyfish`、`deepseek`、`sciverse` 或 `parallel`。

例如，禁用 Exa：

```sh
unisearch config set providers.exa.enabled false
```

## 模型配置

这些配置用于 `unisearch model search`，以及选中 `model` 的统一 `unisearch search`。

| 字段                              | 类型与取值                                  | 默认值      | 环境变量                   |
| --------------------------------- | ------------------------------------------- | ----------- | -------------------------- |
| `providers.model.api_key`         | API Key，必需                               | 无          | `UNISEARCH_MODEL_API_KEY`  |
| `providers.model.base_url`        | API 根地址，必需                            | 无          | `UNISEARCH_MODEL_BASE_URL` |
| `providers.model.protocol`        | `responses`、`chat-completions`             | `responses` | `UNISEARCH_MODEL_PROTOCOL` |
| `providers.model.model.id`        | 模型 ID 字符串；未使用 `--model` 时必需     | 无          | `UNISEARCH_MODEL_ID`       |
| `providers.model.model.effort`    | 思考等级字符串，可选                        | 无          | `UNISEARCH_MODEL_EFFORT`   |
| `providers.model.fallback_models` | 有序模型对象数组，格式见下文                | `[]`        | —                          |
| `providers.model.tools`           | 工具类型字符串或对象的数组，格式见下文      | `[]`        | —                          |
| `providers.model.stream`          | `true` 启用流式请求，`false` 使用非流式请求 | `false`     | `UNISEARCH_MODEL_STREAM`   |

`base_url` 填写 API 根地址，例如 `https://api.x.ai/v1`，不包含 `/responses` 或 `/chat/completions` 等接口后缀。`protocol` 选择该 API 支持的协议。

`model.effort` 的可选值由模型 API 决定；未设置或填 `default` 时，使用该模型的默认思考等级。

`--stream` 和 `--no-stream` 只对本次调用生效，两种模式都在收到完整回答后输出；流式请求的超时规则见[设计概览](design.md#超时重试和取消)。

### 模型选择

`fallback_models` 的每项格式为 `{ "id": "...", "effort": "...", "protocol": "...", "tools": [...] }`，除 `id` 外均可省略。备用条目共用主模型的 `base_url` 和 `api_key`。未设置 `protocol` 和 `tools` 时沿用主模型的值；未设置 `effort` 时不发送思考等级，由模型使用自身默认值。

主模型与备用模型之间，同一 ID、思考等级组合只能出现一次。省略思考等级与 `default` 视为相同值。

```sh
unisearch config set providers.model.fallback_models '[{"id":"backup-model","effort":"low"},{"id":"chat-model","protocol":"chat-completions","tools":[]}]'
```

`--model ID` 只尝试该模型并关闭回退。ID 与主模型相同时使用主模型的设置；否则使用 `fallback_models` 中第一个同 ID 条目的 `protocol` 和 `tools`，其 `effort` 在没有 `--effort` 时生效。ID 在主模型和 `fallback_models` 中都不存在时，只使用主模型的 `protocol` 和 `tools`。

`--effort LEVEL` 与 `--model` 一起使用时替换所选模型的思考等级；未使用 `--model` 时只替换主模型的思考等级，后续备用模型仍使用各自的思考等级。

### 工具配置

`tools` 的每项可以是工具类型字符串，或包含 `type` 字符串的对象。

字符串 `"web_search"` 等价于 `{"type":"web_search"}`，两者不能重复配置。配置 xAI 搜索工具：

```sh
unisearch config set providers.model.tools '["web_search","x_search"]'
```

对象形式可以携带工具参数。例如，对支持 `filters.allowed_domains` 的模型 API，限定搜索域名：

```sh
unisearch config set providers.model.tools '[{"type":"web_search","filters":{"allowed_domains":["example.org"]}}]'
```

`[]` 表示不使用工具。联网搜索需要模型 API 支持并启用对应工具；UniSearch 仅支持由模型服务执行的工具。

setup 的 xAI 快捷项会自动填写地址、Responses 协议及 `web_search`、`x_search`。其他 API 应按其支持情况配置工具。

## 服务配置

### Exa

| 字段                               | 类型与取值                                            | 默认值               | 环境变量                 |
| ---------------------------------- | ----------------------------------------------------- | -------------------- | ------------------------ |
| `providers.exa.api_key`            | API Key，搜索和 fetch 必需                            | 无                   | `UNISEARCH_EXA_API_KEY`  |
| `providers.exa.base_url`           | 连接地址                                              | `https://api.exa.ai` | `UNISEARCH_EXA_BASE_URL` |
| `providers.exa.search.limit`       | 整数 `1–100`，搜索结果数量上限                        | `5`                  | —                        |
| `providers.exa.search.search_type` | 搜索模式，可选 `auto`、`lite`、`deep`、`deep-lite` 等 | `auto`               | —                        |

### Keenable

| 字段                              | 类型与取值                    | 默认值                    | 环境变量                      |
| --------------------------------- | ----------------------------- | ------------------------- | ----------------------------- |
| `providers.keenable.api_key`      | API Key，搜索和 fetch 必需    | 无                        | `UNISEARCH_KEENABLE_API_KEY`  |
| `providers.keenable.base_url`     | 连接地址                      | `https://api.keenable.ai` | `UNISEARCH_KEENABLE_BASE_URL` |
| `providers.keenable.search.limit` | 整数 `1–50`，搜索结果数量上限 | `5`                       | —                             |
| `providers.keenable.search.mode`  | 搜索模式：`pro` 或 `realtime` | `pro`                     | —                             |

### Tavily

| 字段                                     | 类型与取值                                             | 默认值                   | 环境变量                    |
| ---------------------------------------- | ------------------------------------------------------ | ------------------------ | --------------------------- |
| `providers.tavily.api_key`               | API Key，搜索、extract 和 map 必需                     | 无                       | `UNISEARCH_TAVILY_API_KEY`  |
| `providers.tavily.base_url`              | 连接地址                                               | `https://api.tavily.com` | `UNISEARCH_TAVILY_BASE_URL` |
| `providers.tavily.search.limit`          | 整数 `1–20`，搜索结果数量上限                          | `5`                      | —                           |
| `providers.tavily.search.search_depth`   | 搜索深度：`basic`、`advanced`、`fast`、`ultra-fast`    | `basic`                  | —                           |
| `providers.tavily.extract.extract_depth` | 提取深度：`basic`、`advanced`；统一 fetch 也使用此设置 | `basic`                  | —                           |
| `providers.tavily.map.limit`             | 正整数，map 处理的链接数量上限；实际返回数量可能更少   | `50`                     | —                           |

### Firecrawl

| 字段                               | 类型与取值                                  | 默认值                         | 环境变量                       |
| ---------------------------------- | ------------------------------------------- | ------------------------------ | ------------------------------ |
| `providers.firecrawl.api_key`      | API Key，搜索、scrape 和 map 必需           | 无                             | `UNISEARCH_FIRECRAWL_API_KEY`  |
| `providers.firecrawl.base_url`     | 连接地址                                    | `https://api.firecrawl.dev/v2` | `UNISEARCH_FIRECRAWL_BASE_URL` |
| `providers.firecrawl.search.limit` | 整数 `1–100`，搜索结果数量上限              | `5`                            | —                              |
| `providers.firecrawl.map.limit`    | 整数 `1–100000`，map 返回链接数量上限       | `50`                           | —                              |
| `providers.firecrawl.map.sitemap`  | 站点地图使用方式：`include`、`skip`、`only` | `include`                      | —                              |

统一 fetch 使用 Firecrawl 的 scrape 操作。

### Context7

| 字段                      | 类型与取值                      | 默认值                     | 环境变量                  |
| ------------------------- | ------------------------------- | -------------------------- | ------------------------- |
| `providers.ctx7.api_key`  | API Key，可选；未提供时匿名请求 | 无                         | `UNISEARCH_CTX7_API_KEY`  |
| `providers.ctx7.base_url` | 连接地址                        | `https://context7.com/api` | `UNISEARCH_CTX7_BASE_URL` |

### Jina

| 字段                          | 类型与取值                    | 默认值              | 环境变量                    |
| ----------------------------- | ----------------------------- | ------------------- | --------------------------- |
| `providers.jina.api_key`      | API Key，fetch 可选，搜索必需 | 无                  | `UNISEARCH_JINA_API_KEY`    |
| `providers.jina.reader_url`   | Reader 连接地址，用于 fetch   | `https://r.jina.ai` | `UNISEARCH_JINA_READER_URL` |
| `providers.jina.search_url`   | Search 连接地址               | `https://s.jina.ai` | `UNISEARCH_JINA_SEARCH_URL` |
| `providers.jina.search.limit` | 整数 `1–20`，搜索结果数量上限 | `5`                 | —                           |

### 智谱 API

| 字段                            | 类型与取值                          | 默认值                                       | 环境变量                   |
| ------------------------------- | ----------------------------------- | -------------------------------------------- | -------------------------- |
| `providers.zhipu.api_key`       | API Key，搜索和 fetch 必需          | 无                                           | `UNISEARCH_ZHIPU_API_KEY`  |
| `providers.zhipu.platform`      | `bigmodel`、`zai`                   | `bigmodel`                                   | `UNISEARCH_ZHIPU_PLATFORM` |
| `providers.zhipu.base_url`      | 连接地址                            | 按平台，见下文                               | `UNISEARCH_ZHIPU_BASE_URL` |
| `providers.zhipu.search.engine` | 按平台选择搜索引擎，见下文          | BigModel：`search_std`；Z.AI：`search-prime` | —                          |
| `providers.zhipu.search.limit`  | 整数 `1–50`；搜狗和夸克的限制见下文 | `10`；夸克无默认值                           | —                          |

- `base_url`：BigModel 为 `https://open.bigmodel.cn/api/paas/v4`，Z.AI 为 `https://api.z.ai/api/paas/v4`。
- `search.engine`：BigModel 可选 `search_std`、`search_pro`、`search_pro_sogou` 和 `search_pro_quark`；Z.AI 仅有 `search-prime`。
- `search.limit`：搜狗仅支持 `10`、`20`、`30`、`40`、`50`。使用夸克，或使用搜狗且同时按域名和时间过滤时，不能指定该字段或 `--limit`；已保存时运行 `unisearch config unset providers.zhipu.search.limit` 删除。

切换平台或引擎时，按配置文件和上表默认值检查 `search.engine` 和 `search.limit` 的兼容性。若有冲突，先改为兼容值，或用 `config unset` 清除冲突字段，再切换。自定义 `base_url` 应与所选平台匹配。

### 智谱 MCP

| 字段                           | 类型与取值                                     | 默认值         | 环境变量                       |
| ------------------------------ | ---------------------------------------------- | -------------- | ------------------------------ |
| `providers.zhipu-mcp.api_key`  | API Key，必需；使用所选 Coding Plan 服务的凭证 | 无             | `UNISEARCH_ZHIPU_MCP_API_KEY`  |
| `providers.zhipu-mcp.platform` | `bigmodel`、`zai`                              | `bigmodel`     | `UNISEARCH_ZHIPU_MCP_PLATFORM` |
| `providers.zhipu-mcp.base_url` | MCP 根地址                                     | 按平台，见下文 | `UNISEARCH_ZHIPU_MCP_BASE_URL` |

默认连接地址：BigModel 为 `https://open.bigmodel.cn/api/mcp`，Z.AI 为 `https://api.z.ai/api/mcp`。

### AnySearch

| 字段                               | 类型与取值                                  | 默认值                      | 环境变量                       |
| ---------------------------------- | ------------------------------------------- | --------------------------- | ------------------------------ |
| `providers.anysearch.api_key`      | API Key，可选；未提供时联网操作使用匿名访问 | 无                          | `UNISEARCH_ANYSEARCH_API_KEY`  |
| `providers.anysearch.base_url`     | 连接地址                                    | `https://api.anysearch.com` | `UNISEARCH_ANYSEARCH_BASE_URL` |
| `providers.anysearch.search.limit` | 整数 `1–10`，通用搜索结果数量上限           | `5`                         | —                              |

### Parallel

仅当 `--sources` 或生效的固定列表 `search.providers` 包含 `parallel` 时，UniSearch 才会将查询及从中提取的关键词发送至 [Parallel MCP](https://docs.parallel.ai/integrations/mcp/quickstart) 的 `web_search` 工具。匿名搜索免费，限流比登录后更严格。请求不携带 API Key 或聊天记录。`User-Agent` 为 `unisearch/<版本>`，供 Parallel 汇总统计客户端使用量，不含用户或安装标识。

`--auto` 和 `doctor` 不会调用 Parallel。请使用普通查询，限定站点和精确短语会在发送前报错。设置 `providers.parallel.enabled` 为 `false` 可阻止调用。

仅本次使用 Parallel，或保存与 AnySearch 一起使用的固定列表：

```sh
unisearch search "Node.js 发布计划" --sources parallel
unisearch config set search.providers '["anysearch","parallel"]'
unisearch search "Node.js 发布计划" --no-auto
```

保存会替换原列表。要恢复原列表，请重新设置原值。要恢复内置的 `["model"]`，运行 `unisearch config unset search.providers`。

### TinyFish

| 字段                            | 类型与取值                 | 默认值                           | 环境变量                        |
| ------------------------------- | -------------------------- | -------------------------------- | ------------------------------- |
| `providers.tinyfish.api_key`    | API Key，搜索和 fetch 必需 | 无                               | `UNISEARCH_TINYFISH_API_KEY`    |
| `providers.tinyfish.search_url` | Search 连接地址            | `https://api.search.tinyfish.ai` | `UNISEARCH_TINYFISH_SEARCH_URL` |
| `providers.tinyfish.fetch_url`  | Fetch 连接地址             | `https://api.fetch.tinyfish.ai`  | `UNISEARCH_TINYFISH_FETCH_URL`  |

### DeepSeek

| 字段                              | 类型与取值                    | 默认值                     | 环境变量                      |
| --------------------------------- | ----------------------------- | -------------------------- | ----------------------------- |
| `providers.deepseek.api_key`      | API Key，搜索和 fetch 必需    | 无                         | `UNISEARCH_DEEPSEEK_API_KEY`  |
| `providers.deepseek.base_url`     | 连接地址                      | `https://api.deepseek.com` | `UNISEARCH_DEEPSEEK_BASE_URL` |
| `providers.deepseek.search.limit` | 整数 `1–50`，搜索结果数量上限 | `10`                       | —                             |

### SciVerse

| 字段                          | 类型与取值    | 默认值                       | 环境变量                      |
| ----------------------------- | ------------- | ---------------------------- | ----------------------------- |
| `providers.sciverse.api_key`  | API Key，必需 | 无                           | `UNISEARCH_SCIVERSE_API_KEY`  |
| `providers.sciverse.base_url` | 连接地址      | `https://api.sciverse.space` | `UNISEARCH_SCIVERSE_BASE_URL` |

## 配置示例

让统一 search 使用 Exa，统一 fetch 依次尝试 Exa 和 Jina：

```json
{
  "providers": {
    "exa": { "api_key": "example-exa-key", "search": { "limit": 10 } }
  },
  "search": { "providers": ["exa"] },
  "fetch": { "providers": ["exa", "jina"] }
}
```

将示例 API Key 替换为自己的凭证，或删除 `api_key` 字段并设置 `UNISEARCH_EXA_API_KEY` 环境变量。

配置模型连接及 xAI 搜索工具：

```json
{
  "providers": {
    "model": {
      "base_url": "https://api.x.ai/v1",
      "api_key": "example-model-key",
      "model": { "id": "your-model-id" },
      "tools": ["web_search", "x_search"]
    }
  }
}
```

将示例 API Key 和模型 ID 替换为自己的配置。使用其他模型 API 时，按其要求修改地址、协议和工具。两个示例可以独立使用；同时配置时，将各服务合并到同一个 `providers` 对象中。

## 检查与排障

先检查本地配置：

```sh
unisearch config path
unisearch config get providers.model
unisearch status
```

`status` 显示统一搜索的默认来源、是否默认启用自动选择，以及分类器和各服务的本地配置状态：

| 状态       | 含义                     |
| ---------- | ------------------------ |
| `ready`    | 必要设置齐全且格式有效。 |
| `missing`  | 缺少必要设置。           |
| `disabled` | 服务已禁用。             |
| `invalid`  | 配置无效。               |

同一家服务的各项操作可能有不同状态，以你要调用的操作为准。出现 `missing` 或 `invalid` 时，按提示补齐或修正配置。`ready` 只表示本地配置有效，凭证和连接可通过 `doctor` 检查。

需要联网检查时，选择已配置的服务：

```sh
unisearch doctor exa
```

不指定服务时，`doctor` 检查所有已启用且配置可用的服务，包括匿名服务，可能消耗额度。`doctor` 不检查分类器。诊断不重试或切换服务。`passed` 表示该项诊断成功，不保证该服务的所有操作均可用。

### 保存值没有生效

执行 `unisearch config get KEY` 查看生效值和来源，再按[优先级](#生效优先级)检查覆盖关系。若来源是环境变量，在 shell 或 Agent 的启动环境中修改或移除该变量。

### 配置文件无法读取或解析

通过 `unisearch config path` 定位文件，检查读取权限和 JSON 格式。文件要求及缺失文件的处理见[文件位置](#文件位置)。已有文件的 JSON 格式错误须直接编辑修正，未知字段可用 `unisearch config unset KEY` 删除。

### 配置保存冲突或写锁超时

如果 `setup` 提示配置冲突，请在预览页处理冲突字段，再选择「保存并应用」。如果等待写锁超时，请在其他写入结束后重试。若没有 UniSearch 进程在写入这份配置，可以删除错误中列出的锁文件后重试。

### 服务被禁用或缺少设置

执行 `unisearch status` 和 `unisearch config get providers.SERVICE`，将 `SERVICE` 替换为实际服务 ID。根据结果[启用服务](#服务开关)并补齐必要字段；凭证要求见对应的[服务配置](#服务配置)。

### 认证、协议、模型或分类器报错

检查 API Key 对应的平台与访问权限，以及地址、协议和模型 ID 是否正确。模型的根地址、工具和思考等级要求见[模型配置](#模型配置)。自动选择报分类错误时，检查分类器的地址、API Key 和模型 ID。

### 超时或重复请求

在失败命令后添加 `--verbose` 查看执行记录，先检查网络连接和服务限制，再考虑增加超时。部分服务的单次请求时限可能更短。重试和切换见[执行设置](#执行设置)，流式超时见[设计概览](design.md#超时重试和取消)。
