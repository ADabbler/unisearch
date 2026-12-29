# CLI 输出与文案规范

[English](../en/cli-style.md) · [贡献指南](../../CONTRIBUTING.zh-CN.md)

服务模块解析上游响应，[输出模块](../../src/output/)将同一份[命令结果](../../src/result.ts)渲染为 JSON 或 Markdown。统一入口和服务商命令共用渲染函数。

文案和排版参考项目中的同类命令，包括其他服务商的对应命令。相同行为复用已有的消息和渲染函数。含义相同的选项使用相同的名称，帮助、错误提示和结果标签中的术语保持一致。

在[双语消息](../../src/i18n/messages.ts)中同步维护中英文界面文案。翻译时保留选项名、配置路径、服务 ID 和错误码。上游标题、正文和消息保留原语言。

## JSON 结构

| 字段     | 约定                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------- |
| `status` | 表示整次命令的结果。搜索无命中也可以是 `success`。                                                        |
| `data`   | 保存业务结果。`partial` 必须带数据，`error` 也可保留已取得的数据。                                        |
| `error`  | `partial` 和 `error` 必须提供。用稳定的 `code` 供程序判断，`message` 说明问题，`details` 补充结构化信息。 |
| `meta`   | 记录服务或模型切换等执行信息。`--verbose` 在此补充耗时和尝试记录。省略空的 `meta`。                       |

- 项目定义的多词字段用 `snake_case`，有单位的数值在字段名中标明单位，如 `elapsed_ms`。透传的上游对象保留原键名。
- 保持字段类型和集合层级稳定。区分字段缺失与有意义的 `[]`、`null`、`false`、`0`。
- `search` 和 `model search` 在 `data.sources[]` 中按来源返回 `provider` 和 `data`，即使只有一个来源也保留数组。
- 部分失败时保留可用结果。在 `error.details.failures[]` 中，用服务 ID 标识失败来源，用 URL 标识批量读取失败的页面。

## Markdown 排版

| 场景       | 排版与[公共函数](../../src/output/markdown.ts)                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 网页搜索   | `rankedResults` 保持结果顺序。只有链接时用有序列表。任一条目有附加信息时，所有条目都用编号标题。                                  |
| 多来源搜索 | 多个来源返回数据时，用二级标题按来源分组，组内结果标题用三级。纯链接列表保留列表格式。每个来源只标注一次。                        |
| 网页读取   | `renderPages` 将单页的来源和链接放在同一行。多页共用一行来源，每页用编号标题。                                                    |
| 短字段     | 来源与页面链接、日期与作者等并列信息用间隔号分隔，两侧各留一个空格，如 `来源：Keenable · Guide`。                                 |
| 摘要与正文 | 用 `proseField` 展示摘要。摘要与正文相同时只展示一次。`pageBody` 保留单页正文的原排版，在搜索结果或多页输出中用代码围栏隔开正文。 |

用 `link` 生成链接，`inlineCode` 标记标识符，`fenced` 或 `jsonBlock` 包裹代码和结构化内容。省略空的可选章节，无需逐项提示可选字段缺失。保留无命中、正文缺失或截断等影响判断的提示。

下面这条 `keenable search` 结果只有收录时间 `acquired_at`。JSON 保留该字段，Markdown 不把它当作发布日期展示。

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
来源：Keenable

## 1. [Guide](https://example.org/guide)

**摘要**：Use the CLI.
```

## 命令帮助与参数

- 在[命令定义](../../src/cli/program.ts)中，`summary()` 用于父命令的操作列表，如“搜索网页”。`description()` 说明具体行为，如“搜索网页，返回链接和摘要”。两者相同时只写后者。
- 常用选项在前，相关选项相邻。用 `addContentOptions` 注册输出、超时和诊断选项。
- 先说明参数用途，按需给出适用服务、取值范围、单位、默认值和互斥条件。区分配置值和内置默认值。
- 帮助字符串写成单行，由 [TerminalHelp](../../src/cli/help.ts) 换行。用 `UNISEARCH_LANG` 切换中英文，检查[宽屏和窄屏布局](../../tests/cli.test.ts)。

## 错误与提示

- 短标签、状态和单句错误省略句末句号。用 `colon` 和 `parenthetical` 处理两种语言的标点。
- 说明失败原因和可行的修正方法。用 [AppError](../../src/errors.ts) 的 `details` 标明具体选项、字段或 URL，避免在消息中重复。
- 用 `warnings` 在受影响的来源或页面旁展示上游提示。多行诊断用 `diagnostic` 逐行引用。输出前对诊断信息脱敏。
- 区分接口状态 `http_status` 和目标网页状态 `page_status`。请求 ID 和重试等待等信息交给[执行详情渲染函数](../../src/output/execution.ts)处理。

## 输出通道

检索命令默认输出 Markdown，可用 `--format json` 切换。`status` 和 `doctor` 使用 `--json`，`config list` 和 `config get` 固定输出 JSON。无法确定有效格式时，错误以普通文本写入 stderr。

| 直接输出                | stdout                                   | stderr                              |
| ----------------------- | ---------------------------------------- | ----------------------------------- |
| JSON                    | 一个完整对象，错误和执行详情也放在其中   | 不重复报告错误                      |
| Markdown 成功或部分完成 | 可用结果，部分完成时附失败摘要           | 指定 `--verbose` 时显示执行详情     |
| Markdown 失败           | 有数据时保留内容和错误说明，无数据时留空 | 错误，指定 `--verbose` 时附执行详情 |

由[公共输出层](../../src/output/index.ts)处理 `--output`。

- 保存 JSON 或 Markdown 后，stdout 留空。部分完成或失败的结果保存后，stderr 报告错误和路径。JSON 执行详情随文件保存，Markdown 执行详情仍写入 stderr。
- 取消时按上表直接输出取消结果。若文件已替换，错误详情还包含 `output_saved: true` 和 `path`。
- 二进制下载只将资源写入文件，命令结果单独输出。

退出码和文件替换规则见[结果与输出](design.md#结果与输出)。修改输出通道时，用[公共输出测试](../../tests/output.test.ts)核对退出码、stdout、stderr 和文件内容。
