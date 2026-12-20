# 批次 16a：GitHub Action 核实（只读审计）

- 审计对象：`animark-org/github-action` @ `cb5267d`（= origin/main，v1.0.1）；分支 `redesign/batch-16a-audit`。
- 对照对象：`animark-web` @ `origin/main d140549`（只用 `git show` / `git grep` 读取，未运行任何命令、未写文件）。
- 日期：2026-12-20。
- 引用格式：本仓库为 `文件:行`；animark-web 为 `web:路径:行`。
- 已定决策（不再讨论）：样式检查默认关闭；新增 `on_service_error: fail | pass`，默认 `fail`；目标版本 v1.1.0。

---

## 1. 公开端点 `/api/mcp` 的限流

### 事实

| 项 | 结论 | 位置 |
|---|---|---|
| 维度 | **仅按 IP**。IP 取 `x-forwarded-for` 第一段，缺省取 `x-real-ip`，都没有则所有人共用键 `"unknown"` | `web:src/app/api/mcp/route.ts:19`；`web:src/server/sales/lead-service.ts:17-22` |
| 额度与窗口 | **每 IP 每 60 秒 60 次**（固定窗口，不是滑动窗口）。另有**单实例总量 600 次/60 秒**兜底（防伪造 XFF） | `web:src/server/mcp/public-limits.ts:6-9`、`:12-37`、`:46` |
| 计数对象 | **每个 POST 都计一次**，包括 `tools/list`、解析失败的 400（测试里 60 个 400 也耗尽额度）。被 429 拒绝的请求不占额度 | `web:src/app/api/mcp/route.ts:19`（限流在读 body 之前）；`web:src/app/api/mcp/__tests__/route.spec.ts:121-127`；`public-limits.ts:23` |
| 多实例 | 进程内计数，**每个实例各算各的**，所以实际可用量可能高于 60，不可依赖 | `public-limits.ts:11` |
| 带 `api_key` 后的额度 | **不变，仍是 60/分钟。** 公开端点匿名，`Authorization` 头被忽略；非法 Bearer 也不影响纯工具 | `web:src/app/api/mcp/route.ts:2`；`web:src/app/api/mcp/__tests__/route.spec.ts:71-74` |
| 429 是否带 `Retry-After` | **带**。值为窗口剩余秒数（向上取整，至少 1），即 1–60 | `public-limits.ts:31-33`；`route.ts:14-16,20` |
| 429 响应体 | JSON-RPC 错误 `{"error":{"code":-32000,"message":"Rate limit exceeded"}}`，`Cache-Control: no-store` | `route.ts:14-16,20` |
| 另一个限流 | `/api/mcp/sync` 每令牌 30 次/分钟，本 action 不调用 | `public-limits.ts:48-50` |

### 与本 action 文案的冲突（需在 v1.1.0 修）

「设置 `api_key` 可获得更高额度」在公开端点上**不成立**：
- `src/mcp-client.ts:228`：429 的错误文案写「Set api_key (ANIMARK_API_KEY) for a higher quota」。
- `action.yml:18`：「private or higher-quota endpoints」。
- `README.md:64`：「only for private or higher-quota endpoints」。
- `README.md:99` 同时写了「The public endpoint is anonymous and ignores it」，与上面自相矛盾。

建议：文案改为「公开端点不看 api_key；要更高额度请使用自己的 animark-runner」。

### 一个 PR 发出多少请求

本 action 串行调用，每个 `tools/call` 是一次 POST，没有额外的 `initialize` / `tools/list`。每个文件：

| 文件状态 | 请求 | 依据 |
|---|---|---|
| modified / renamed，校验通过 | **4**：validate + lint + render(before) + render(after) | `src/linter.ts:46,54`；`src/main.ts:65-70`、`:103-108` |
| added | **3**：validate + lint + render(after) | 同上 |
| modified，校验失败 | **2**：validate + render(before) | `src/main.ts:107`（`check.invalid` 时不渲染 after） |
| deleted | **1**：render(before) | `src/linter.ts:44` 直接返回，不校验 |
| 读取失败（loadError） | 0 | `src/main.ts:104` |

README 的「a modified diagram costs up to four requests」（`README.md:155-156`）与此一致。

### 撞限流的 N（上限估算）

单个 job 内的纯 action 请求量 = 4N（N 个已修改且有效的图）。以每 IP 60 次/窗口计：

| 场景 | 阈值 |
|---|---|
| 该 IP 上只有这一个 job | N ≤ 15 恰好 60 次，不触发；**N ≥ 16 触发 429**（added 为主时 N ≥ 21） |
| 同 IP 另有 M 次/分钟的其他请求（共享出口 IP，如多个仓库或多个 PR 同时跑） | **N > (60 − M) / 4**；例如 M = 30 时 N ≥ 8 就会触发，M ≥ 60 时 N ≥ 1 就会触发 |
| 实例总量 600/分钟 | 全站所有用户合计，约 150 个已修改图/分钟 |

注意：
- 这是请求数的**上限**。action 串行调用，每次渲染有延迟（含 PNG），实际速率可能低于 60/分钟，所以真实触发点比表中略高。
- **触发 429 不等于失败。** 客户端读 `Retry-After`（`src/mcp-client.ts:226-228`），每次调用最多 4 次尝试，等待 `max(1s·2^(n-1), Retry-After)`，封顶 65 s（`:78-79,:189-190`）。下一个窗口开始就会成功，只是 job 变慢。
- **真正失败的条件**：一次调用 4 次尝试都撞限流后进入 `degraded`，后续调用只试 1 次（`:128,:177,:185-187`），其余文件全部变为 unchecked；有门禁时 fail closed（`src/linter.ts:91`）。在共享 IP 被持续占满时会发生。这正是 `on_service_error: pass` 要解决的场景。
- 加入 `style` 参数不增加请求数（与 validate 同一次调用，见第 2 条），所以 v1.1.0 的请求量不变。
- 如果 v1.1.0 要先 `tools/list` 做能力探测，每个 job 多 **+1** 次（探测一次、整个 run 缓存）。

---

## 2. MCP 2.1.0 的参数

来源：`web:src/server/mcp/public-server.ts`（公开端点，`new McpServer({ name: "animark", version: "2.1.0" })`，`:42`）。

### `validate_dsl`

- 入参：`{ dsl: string(1..100000), style?: boolean }`，`public-server.ts:37-38,52`。`style` 默认 false，省略时「响应与加参数之前逐字节一致」（`web:src/mcp/tools.ts:89`）。
- 只在 **`valid === true`** 时才跑样式规则；语法错误时不跑（`tools.ts:91`）。
- 样式结果追加在 **`warnings`** 数组里，排在引擎自身的 warnings 之后（`tools.ts:90-93`）。
- 每条样式 warning 的字段（`tools.ts:64-69,75-85`；`web:packages/style-rules/src/types.ts:12-23`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `code` | string | 规则 id：`no-literal-color`、`max-accent-colors`、`min-font-size`、`shape-whitelist`、`single-routing`、`unsupported-semantic`、`max-particle-edges`（`types.ts:6`） |
| `message` | string | 英文（`lang: "en"` 写死，`tools.ts:76`） |
| `line` | number，可选 | 从 1 起；「引擎实测类问题没有行号」（`types.ts:15`） |
| `column` | number，可选 | 同上 |
| `severity` | `"error" \| "warning" \| "info"` | 经公开端点 **实际只会是 `info`**：固定按 `scope: "doc"` 跑，而 doc 范围「只给提示（info，永不使整体失败）」（`tools.ts:72,76`；`types.ts:9`） |
| `fix` | string | 一行修复建议 |
| `docs` | string | 规则说明页 |

- 引擎自身的 warnings 只有 `{ line?, column?, code?, message }`，**没有** `severity` / `fix` / `docs`（`web:src/core/pipeline/irIssues.ts:4-9`）。可据此区分两类。
- 响应里另有可选字符串字段 `warning`（单数）：环境限制导致跳过语法校验时的说明，此时 `valid` 仍为 true（`web:src/mcp/headless.ts:39`）。

**对本 action 的影响（实现 v1.1.0 时必须处理）**：
- `src/mcp-client.ts:30-35,113` 的 `DslIssue` / `issues()` 只保留 `line/column/code/message`，会丢掉 `severity/fix/docs`。
- `src/linter.ts:48` 把 `validate.warnings` **一律映射为 `warning`**。若开启 style 而不按 `severity` 映射，info 级样式提示会变成 warning，在 `fail_on: warning` 下卡住 PR，违背「样式提示永不使整体失败」的服务端语义。必须按 `severity` 映射（info → notice，且不计入 `warning_count`）。
- `src/linter.ts:36` 的 `ruleId` 对样式规则会是 `no-literal-color` 这类 id，与架构规则 `ARCH_*` 命名风格不同，注释里需区分。

### `render_diagram`

- 入参：`{ dsl, theme?: "paper"|"paper-dark"|"light"|"dark", colorMode?: "semantic"|"literal", locale?: "en"|"zh-CN" }`，`public-server.ts:70`。
- **`locale` 取值只有 `en`、`zh-CN`**（`web:src/features/export/render-diagram.ts:73`）。`zh` 或任何 `zh-*` 都映射为中文，其余映射为英文（`:75-77`）；但 schema 是 `z.enum`，传 `zh-TW` 会被 schema 校验拒绝。`locale` 只决定画布内置文字语言，缺省 `en`。
- `RENDER_LANGS`（含 zh-TW / zh-HK / ja，`render-diagram.ts:84`）是 runner / CLI 的 `lang` 选项，**不是** MCP 的 `locale`，别混用。
- 本 action 目前只传 `theme`（`src/mcp-client.ts:158`），不传 `locale`。
- 工具描述里的 `colorMode` 本 action 未使用。

### 能否用 `tools/list` 判断后端是否支持

**能，且是唯一可靠的办法。**
- `tools/list` 返回每个工具的 `inputSchema`（由 zod 生成的 JSON Schema）。支持 style 的后端，`validate_dsl.inputSchema.properties.style` 存在且 `type: "boolean"`；支持 locale 的后端，`render_diagram.inputSchema.properties.locale.enum` 含 `zh-CN`。同一个调用在公开端点可用（`web:src/app/api/mcp/__tests__/route.spec.ts:90-94` 即 `tools/list`）。
- **旧 runner 会静默忽略未知参数**：zod 对象默认丢弃未知键。证据：测试对 `render_diagram` 传了 schema 之外的 `outputPath`，调用成功、参数被忽略（`route.spec.ts:64-69`）。所以旧后端收到 `style: true` 会返回正常结果但**没有任何样式 warning**。
- 由此**不能靠「发了 style:true 看有没有结果」判断**：「没有样式问题」与「后端不支持」的响应完全一样。如果不探测就开启，会把「旧 runner 上没检查」误显示为「样式全部通过」。
- `serverInfo.version`（`2.1.0`）要走 `initialize`，这个端点是无状态的、不要求握手，额外多一次请求，且私有 runner 的版本号未必与特性一一对应；`list_diagram_types` 的 `capabilities.schemaVersion` 也只是 1，不含 style（`web:src/mcp/capabilities.ts:15,47`）。因此建议只用 `inputSchema`。
- 建议做法：`style: true`（用户开启样式检查）时，先 `tools/list` 一次并缓存；探测不到 `style` 属性就**不发送该参数**，并输出一条 warning/notice「后端不支持样式检查，已跳过」，不计入门禁。

---

## 3. 注释上限

### 官方文档说了什么

来源：GitHub Docs「REST API endpoints for check runs」（`https://docs.github.com/en/rest/checks/runs`，2026-12-20 抓取）。

> "GitHub Actions are limited to **10 warning annotations and 10 error annotations per step**."
> "The Checks API limits the number of annotations to a maximum of **50 per API request**. To create more than 50 annotations, you have to make multiple requests to the Update a check run endpoint. Each time you update the check run, annotations are appended."

| 渠道 | 每 step | 每 job | 超出后 |
|---|---|---|---|
| 工作流命令 `::error` / `::warning` / `::notice` | **error 10 条 + warning 10 条**（文档明写） | **官方文档没有写 per-job 数字** | 文档没有描述。日志里每条命令仍会打印；超出的条目不再作为注释显示。 |
| `::notice` | 文档只提 warning 与 error 的上限，**notice 的上限官方没写** | 同上 | 同上 |
| Checks API（`POST /check-runs`、`PATCH`） | 无「step」概念，是一个独立的 check run | 无文档化总量上限；**每次请求 ≤ 50 条**，靠多次 PATCH 追加 | 文档只规定每请求上限 50，超出时的具体响应码文档未写；做法上按 50 条分批即可，不会触及 |

「官方没写」的原因与处理：这些数字（notice 上限、每 job 总数）不在 GitHub Docs 里，我不引用论坛说法充数。本批次只读、不能触发工作流，也无法实测。**建议做法对此不敏感**：按 10 error + 10 warning 的文档化上限设计即可（见下）。若 v1.1.0 想声明 notice / 每 job 数字，需要在测试仓库实测后再写。

### 本 action 现状

`src/linter.ts:78-83` 对每条诊断无上限地 `annotate`，`src/actions-io.ts` 逐条输出命令。一个有 30 个问题的图，只有前 10 个 error 与前 10 个 warning 会成为注释，**其余只在日志与评论里**，用户在 Files changed 看不到，也没有提示。`src/main.ts:64-74` 是同一个 step 里循环所有文件，所以上限是**全 PR 合计**，不是每个文件。

### Checks API 对比

| | 工作流命令（现状） | Checks API |
|---|---|---|
| 权限 | 无需额外权限 | 需要 `checks: write`（端点要求「Checks」仓库权限 write，GITHUB_TOKEN 属于 GitHub App 安装令牌，满足） |
| 数量 | 每 step error 10 + warning 10 | 每请求 50，可分批追加 |
| fork PR | 可用（注释命令不需要令牌） | `pull_request` 下 fork 的令牌只读，**拿不到 `checks: write`**，创建失败；要用 `pull_request_target` |
| 对用户的影响 | 零配置 | 用户必须在 `permissions:` 里加一行 `checks: write`，所有现有 v1 用户升级后不加就会失败；还会新增一个独立的 check 名，与必需检查 `Architecture lint gate` 并存，容易让人把必需检查配到错误的名字上 |
| 失败面 | 没有 | 多一类 403/422 要处理，也受 REST 限流 |

### 建议做法

1. **v1.1.0 继续用工作流命令，不引入 Checks API，不新增 `checks: write` 要求。** 理由：只多 10–20 条上限，而 `checks: write` 会破坏 fork PR 和现有 v1 workflow 的零改动升级。
2. **主动限量并且要说出来**：按严重度排序（error → warning → info），最多输出 10 条 error + 10 条 warning 注释，notice 同样限 10 条（保守取与前两者相同的数）。超出部分不再发命令，而是：
   - 在最后输出一条汇总注释：`::warning::AniMark: N more finding(s) not shown as annotations (GitHub shows at most 10 errors and 10 warnings per step); see the PR comment or job summary.`（这条本身占一个 warning 名额，所以 warning 实际只发 9 条再加汇总。）
   - PR 评论与 job summary 继续列全部诊断（`src/comment.ts` 已如此）。
3. 样式提示（info）在上限里排最后，避免挤掉 error / warning。
4. 若以后确有需求，可做成**可选**输入（例如 `annotations: workflow | checks`，默认 workflow），文档注明 `checks: write` 与 fork 限制。不在本批目标内。

---

## 4. 文档站与 README 对照

文档站页面：`web:src/features/docs/data/pages/github-action.ts`（路由 `integrations/github-action`，最近改动 2026-12-19）。其他引用只是卡片与链接：`web:src/features/docs/data/home.ts:30`、`web:src/features/docs/data/pages/install.ts:40-47`、`web:src/features/docs/data/pages/signature-features.ts:349-351`、`web:src/config/product-capabilities.ts:20`、`web:docs/integrations.json:60-70`，内容与 action 行为无冲突。另有 `web:docs/enterprise/vpc-runner-byok-deployment-guide.md:398,411-412` 的 GitHub Action 示例（与 README 的 runner 示例一致，未发现冲突）。

### 不一致与缺失清单

| # | 项 | README（本仓库） | 文档站 | 判定 |
|---|---|---|---|---|
| 1 | 输出（outputs） | 5 个输出完整列表 `README.md:105-113` | **整页没有 Outputs 表**，但示例里使用了 `steps.animark.outputs.preview_dir`（`web github-action.ts:29`） | **缺失** |
| 2 | 限流说明 | 「公开端点按 IP 限流；遵守 Retry-After；一个改动图最多 4 次请求」`README.md:58,155-156`；门禁 fail closed 含限流 `:123-124` | **完全没有**限流段落 | **缺失** |
| 3 | fork PR | 独立章节：`pull_request` 下只读，报告进 job summary；评论要用 `pull_request_target`，且不要在同一 job checkout PR 代码 `README.md:145-149` | 只有一句「fork 令牌只读，报告写入任务摘要」（`web github-action.ts:83-84`），**没有 `pull_request_target` 方案与安全提醒** | **缺失**（半对） |
| 4 | 示例：upload-artifact 版本 | `actions/upload-artifact@v7` `README.md:44` | `actions/upload-artifact@v4`（`web github-action.ts:28`） | **不一致**（站点落后） |
| 5 | 示例：job 设置 | 含 `concurrency`（cancel-in-progress）与 `timeout-minutes: 15` `README.md:24-32` | 两者都没有（`web github-action.ts:4-32`） | **不一致** |
| 6 | 示例：`api_key` | 带注释的 `# api_key: ${{ secrets.ANIMARK_API_KEY }}` `README.md:41` | 无 | 次要差异 |
| 7 | `api_key` 描述 | 表格：「The public endpoint is anonymous and ignores it」`README.md:99`；但 `:64`、`action.yml:18` 说「higher-quota endpoints」 | 「the public endpoint ignores it」`web github-action.ts:75` | 站点与服务端一致；**README 与 action.yml 自相矛盾**（见第 1 条），以站点为准修 README |
| 8 | `files` 描述 | 注明支持 `*` `**` `?` `{a,b}` `README.md:100` | 只写「globs；前缀 ! 排除」`web:70` | 站点缺语法细节 |
| 9 | `comment_mode` 描述 | `changes_only` 的含义：无变化不新建评论，已有评论仍刷新 `README.md:102` | 只列三个取值 `web:72` | 站点缺语义 |
| 10 | 私有 runner 示例 | `runs-on: self-hosted`、`https://animark-runner.corp.example.com/api/mcp`、`NODE_EXTRA_CA_CERTS` `README.md:67-83` | `api_url: http://localhost:8787/api/mcp`，无 `runs-on`、无 CA 说明（`web github-action.ts:34-38`） | 站点示例走 localhost + http，与 README 的 https 示例不同；两者都合法（localhost 允许 http，`src/mcp-client.ts:88-89`），但读者看站点容易以为内网域名也可用 http |
| 11 | 私有 runner 的预览链接行为 | runner 不给预览链接，除非设置 `ANIMARK_STUDIO_URL`；评论显示 “too large for a preview link” `README.md:87-89` | 无 | **缺失** |
| 12 | 数据留存提示 | PR 评论、job summary、上传的 artifact 都由 GitHub 保存 `README.md:90-91` | 只有「文本发送到 api_url，预览链接带源码」`web:96` | 站点缺 |
| 13 | 评论内容说明 | 「What the comment can show」：GitHub 会剔除内联 SVG 和 data: 图，所以用 Studio 链接；58,000 字符上限 `README.md:135-143` | 无 | **缺失** |
| 14 | 门禁细节 | `fail_on` 三值对照表；超过 3,000 个文件也 fail closed `README.md:115-125` | 一句话「fail closed」`web:83` | 站点缺 3,000 文件和表 |
| 15 | merge queue | 需 `merge_group:` 触发，非 PR 事件直接通过 `README.md:129-130` | 无 | **缺失** |
| 16 | 容量限制 | 单个图 ≤ 100,000 字符 `README.md:154` | 无 | **缺失** |
| 17 | 输入表 | 7 个输入名称、默认值一致 | 7 个输入名称、默认值一致（`web:70-76`） | 一致 |
| 18 | `@v1` 引用 | `@v1` | `@v1`（`web:19`；测试强制所有引用为 v1，`web:src/features/docs/__tests__/DocsExamples.spec.ts:119`） | 一致 |
| 19 | 版本漂移 | 独立仓库 v1.0.1 | web 单体里的 `packages/github-action/package.json` 仍为 **1.0.0**（`web:packages/github-action/package.json`），同步脚本 `web:packages/github-action/scripts/sync-public-repo.sh` 仍把它当源 | 单体副本已落后独立仓库，需决定谁是源头，避免下次同步覆盖 v1.0.1 的修复 |

v1.1.0 发布时站点需要新增：`style`（样式检查，默认关闭）与 `on_service_error`（`fail | pass`，默认 `fail`）两个输入，以及 Outputs 表和限流段落。

---

## 5. Marketplace

### 是否已上架：**未上架**

证据（均为只读公开访问）：
- `https://github.com/marketplace/actions/animark-architecture-diff-lint`（按当前 `name` 推得的 slug）→ HTTP **404**；`.../animark-architecture-diff-and-lint` → 404。
- 仓库公开主页没有任何 `marketplace/actions` 链接（匿名抓取计数 0），也没有「Use this GitHub action with your project」入口。
- `gh api repos/animark-org/github-action`：`visibility: public`、未归档；`gh api .../releases` 只有 `v1.0.1`，`gh api .../tags` 为 `v1.0.1`、`v1.0.0`、`v1`。
- 发布路径本身也不会上架：`.github/workflows/release.yml:43-44` 用 `gh release create` 建 release，而上架需要在网页「Draft a release」里勾选「Publish this Action to the GitHub Marketplace」，命令行与 API 无此选项（GitHub Docs「Publishing actions in GitHub Marketplace」）。
- 局限：匿名无法访问 Marketplace 搜索的服务端结果（页面由脚本渲染，抓取不到结果列表）。因此「未上架」的结论来自 slug 404 + 仓库页无入口 + 发布流程未涉及这一步，三者同时成立。

### `action.yml` 是否满足上架要求

GitHub 要求（Docs，2026-12-20）：公开仓库；**根目录单一** `action.yml`；`name` 唯一；不能与已上架 action 同名；不能与 GitHub 用户/组织同名（除非是其所有者）；不能与 Marketplace 分类同名；账号需接受 Marketplace Developer Agreement。

| 要求 | 现状 | 结论 |
|---|---|---|
| 公开仓库 | `visibility: public` | 满足 |
| 根目录单一 action.yml | `action.yml`，无子目录 action | 满足 |
| name 非空 | `name: 'Animark Architecture Diff & Lint'`（`action.yml:1`） | 满足 |
| 与用户/组织同名 | 名称含多个词，不等于 `animark-org` 或 `animark` | 满足 |
| 与 Marketplace 分类同名 | 不是分类名 | 满足 |
| 与已上架 action 同名 | 推导 slug 的页面 404，无同名上架项；最终唯一性由发布表单在提交时校验 | 目前满足；表单校验才是权威，这一步只能在登录后的发布页完成（匿名无法查询已有名称） |
| `description` | 有（`action.yml:2`） | 满足 |
| `branding.icon` | `git-pull-request`，在文档列出的 Feather v4.28.0 图标中（Docs 元数据语法页） | 满足 |
| `branding.color` | `orange`，在允许值 white/black/yellow/blue/green/orange/red/purple/gray-dark 内 | 满足 |
| 没有被排除的图标 | 未使用 coffee/key/tool 等被省略的图标 | 满足 |
| Developer Agreement | 需要组织所有者在发布页接受；无法匿名核实 | 待发布时由组织所有者操作 |

结论：**`action.yml` 在元数据层面满足上架要求**。slug 将为 `animark-architecture-diff-lint`。
上架是发布动作（改变对外可见性），不在本批范围，且应由组织所有者在 v1.1.0 的网页发布页勾选。可选的一个小改动：名字里的 `&` 会在 slug 中被丢弃，如不喜欢可改为 `Animark Architecture Diff and Lint`；改名会改变 Marketplace slug，所以应在首次上架前决定。

---

## 6. 自己工作流用到的第三方 action

文件：`.github/workflows/ci.yml`、`.github/workflows/release.yml`。查询方式：`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`（三者均为轻量 tag，直接指向 commit，所以对象 sha 就是提交 sha），并用 `releases/latest` 取最新发布。

| uses | 所在位置 | 当前使用的 tag | 该 tag 指向的提交 SHA | 该仓库最新 release |
|---|---|---|---|---|
| `actions/checkout@v7` | `ci.yml:16`；`release.yml:20` | `v7`（浮动大版本） | `3d3c42e5aac5ba805825da76410c181273ba90b1` | `v7.0.1` |
| `actions/setup-node@v7` | `ci.yml:17`；`release.yml:23` | `v7` | `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce` | `v7.2.0` |
| `actions/upload-artifact@v7` | **本仓库两个 workflow 没有使用**；只出现在 `README.md:44` 的用户示例里 | `v7` | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` | `v7.0.2` |

说明：
- 本仓库自己的 workflow 实际只用到 `checkout` 与 `setup-node` 两个第三方 action；`upload-artifact` 列出是因为 README 示例引用，且文档站示例用的是 `@v4`（见第 4 条第 4 项）。
- 三个 tag 都是浮动大版本 tag，SHA 会随它们发布补丁而移动；上面的 SHA 是 2026-12-20 的值。
- 现状全部用浮动 tag，未固定到 SHA。`release.yml` 持有 `contents: write`（`release.yml:8-9`），这里的 `checkout` 与 `setup-node` 是供应链风险面最大的两处。建议在 v1.1.0 把它们固定为上表 SHA 并在行尾注释 tag（`@<sha> # v7.0.1`），并用 Dependabot（`github-actions` 生态）更新。固定 SHA 的修改不在本批范围。
- 使用的是本仓库自己的 action 作为 `animark-org/github-action@v1`（README 示例），不属于第三方。
