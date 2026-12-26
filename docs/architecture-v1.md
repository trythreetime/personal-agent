# 数字人智能体平台第一版架构基线

第一版交付一个通过网页操作的单数字人执行闭环，同时建立清晰的模块结构。架构需要覆盖完整系统的职责分工，代码只实现本次验收所需能力。扩展通过确定的依赖接口接入，后续能力在本文指定的位置增加。

本基线承接原始《数字人智能体平台 V1.0》设计，并以本次确定的网页验收范围为准。仓库已实现网页闭环和核心适配，运行方式见根目录 README，当前完成情况、近期顺序与验收标准见 [开发现状与后续计划](roadmap.md)。真实供应商验收需要本地凭证，不以演示或本地接口测试替代。

本基线已补充自定义 MCP 只读工具闭环：配置、发现、数字人绑定、授权调用、超时/取消、网页执行记录与 MCP 管理，详细配置见 docs/extensions.md。

## 一 交付目标与范围

### 首个验收场景

用户打开网页，选择配置好的“需求分析师”，上传 UTF-8 编码的 Markdown 或纯文本需求文档，输入分析要求并提交。数字人按需加载需求分析技能，通过受控文件工具读取文档，执行多步分析；网页显示状态、文本和工具调用。结果与记录持久化，刷新页面或重启服务后可查询已保存的内容。

数字人、MCP、技能与模型提供商目录页共用 Web UI 的 DirectoryPage 页面骨架、DirectoryCard 卡片骨架与网格/表格样式，统一页头、摘要、搜索/刷新工具栏和底部说明。默认卡片，通过 ViewModeSwitch 切换表格并按页面分别保存浏览器偏好。两种视图共享筛选结果和业务处理函数；数字人、MCP 与技能复用各自的操作组件，模型提供商在独立模型抽屉管理其下模型。停用或缺少配置的数字人仍可查看详情与历史，数字人卡片或表格中的“进入会话”打开双栏抽屉，左侧是该数字人的会话，右侧是所选会话的消息与输入框，数字人详情通过上层独立弹框展示；数字人页支持通过编辑抽屉新增、编辑、启停及能力绑定；ID 不可修改；数字人和技能支持影响预览、确认删除与冲突刷新，删除保留历史和已提交任务快照，历史数字人通过执行记录或原链接以只读方式打开。

一次发送对应一个 Task 和一个 Run。首次发送创建 Session，追问复用该 Session；会话只能归属一个数字人。同一会话回复期间不能再次提交，其他会话可以排队。服务端同一时间执行一个 Run。

### 范围划分

| 能力 | 第一版交付 | 后续扩展 |
| --- | --- | --- |
| Web | 数字人新增/编辑/启停/删除与绑定、卡片、双栏会话抽屉、文字与文档消息、连续追问、执行展示、历史、取消、MCP / Skill / 模型管理与系统设置 | 更多供应商适配 |
| 数字人 | 首次导入、网页新增/编辑/启停/删除、模型与技能/MCP 绑定、配置校验与任务快照 | 岗位模板 |
| 模型 | 提供商连接与多模型接入、独立参数/启停/协议覆盖、两种协议连接测试、分组选模与任务快照、取消接入与删除提供商 | 新增供应商协议适配 |
| 工具 | 注册、Schema 校验、授权、受控执行、MCP 只读工具 | 写文件、通用 HTTP、其他 Agent |
| 技能 | 发现元数据、网页新增/编辑/删除与绑定、文本资源校验、内容版本与任务快照、按需读取正文和引用文件 | 安装包、历史版本回滚 |
| Runtime | Agent 构建、SDK 执行、流式事件、超时、取消、轮次限制 | 审批恢复、协作、结构化输出策略 |
| Session | 多轮业务消息持久化、按数字人隔离、有限历史回放 | SDK 专有运行状态保存与恢复 |
| 任务记录 | 任务、运行、工具调用、事件、结果持久化 | 自动重试、队列与分布式执行 |
| 权限 | 网页策略管理、数字人绑定、工具白名单、任务文件和技能资源只读、凭证保护 | 人工审批、隔离沙箱 |
| 其他 | 明确未来接入位置 | 知识库、长期记忆、压缩、调度、消息渠道、工作流 |

第一版不以多个供应商同时兼容作为交付前提。模型协议适配边界必须落地，实际支持范围按供应商兼容性验证记录声明。

上传首版只接受 `.md`、`.txt`，单文件上限 2 MiB，每次消息可选一个文件。追问未上传时复用本会话最近的文件；无文件时支持纯文字交流。PDF、Word 和图片解析后续通过文档提取适配器加入。

## 二 技术与部署形态

| 部分 | 技术决策 |
| --- | --- |
| 工程 | TypeScript、pnpm Workspace、模块化单体 |
| Web | Vue 3、Ant Design Vue 4.2.6、Vite、Vue Router；使用原生 EventSource 消费 SSE |
| API | Node.js LTS、Fastify、Zod |
| Agent | OpenAI Agents SDK；平台不实现模型与工具循环 |
| 数据 | SQLite、Drizzle ORM；单服务进程、单运行消费者 |
| 文件 | 本地磁盘；通过平台文件标识访问 |
| 日志 | Pino；业务事件另存 SQLite |
| 验证 | Vitest 验证边界与集成，Playwright 验证网页闭环 |

开发环境由 Vite 将 `/api` 代理至 Fastify。交付环境由 Fastify 同源提供 Web 静态产物、API 和 SSE，避免新增网关与跨域配置。默认仅监听 `127.0.0.1`，服务端拒绝不受信任的 Origin；绑定公网、团队账号与多租户部署属于后续交付，需要增加认证与资源归属校验。

具体依赖版本在初始化工程时选取并写入锁文件，不以“最新版”作为依赖声明。

## 三 总体架构

```mermaid
flowchart TD
    Web[Vue Web 操作入口] --> HTTP[Fastify HTTP 与 SSE 适配]
    HTTP --> App[Core 应用用例]
    App --> Domain[数字人 任务 会话 权限等业务规则]
    App --> Ports[Core 定义的外部依赖接口]
    Ports -.运行接口由适配器实现.-> Runtime[Agent Runtime 适配]
    Runtime --> SDK[OpenAI Agents SDK]
    SDK --> Model[模型服务]
    SDK --> Bridge[工具调用桥接]
    Bridge --> Gate[Core 授权与参数检查]
    Gate --> Tool[Infrastructure 工具实现]
    Ports -.存储与资源接口由适配器实现.-> Infra[Infrastructure]
    Infra --> DB[(SQLite)]
    Infra --> Files[工作目录 技能资源 配置文件]
    Infra --> Logs[脱敏运行日志]
```

图中实线表示请求或执行方向，虚线表示接口实现关系。源码依赖以第五节为准：Core 定义接口，适配器依赖 Core；Core 不导入具体适配器。

### 完整系统的职责分层

| 层 | 责任 | 第一版归属 | 后续能力的归属 |
| --- | --- | --- | --- |
| 交互层 | 用户输入、展示、渠道协议转换 | `apps/web`、`apps/server/http` | CLI、新渠道应用 |
| 应用层 | 创建任务、查询记录、取消运行、组织一次执行 | `core/application` | 数字人管理用例、审批用例 |
| 数字人层 | 身份、能力绑定、启停、配置引用 | `core/domain` 的 Worker 配置 | 更多岗位与生命周期规则 |
| 编排层 | 决定任务何时执行、如何衔接 | `core/application/platform.ts` 内的串行派发 | 工作流、调度和协作，新增独立编排模块 |
| 运行层 | 构建 Agent、模型适配、SDK 调用、事件转换 | `agent-runtime` | MCP OAuth、审批恢复 |
| 能力层 | 模型、技能、工具等能力的注册与解析 | Core 注册规则加对应适配器 | Knowledge 与更多工具来源 |
| 运行支撑层 | 上下文、权限、会话、文件与资源约束 | Core 策略加 Infrastructure 实现 | Memory、压缩、沙箱 |
| 基础设施层 | 数据库、磁盘、配置、日志和密钥解析 | `infrastructure` | 对象存储、向量库、队列 |

“完整”指所有职责都有归属，首版不预建尚无调用者的 Workflow、Memory、Knowledge 等空模块。

## 四 目录结构与代码归属

以下为当前实现结构。较小模块按职责集中在单个文件，出现实际复杂度后再按实体拆分；`data`、`workspaces` 是运行时目录，不提交内容。

```text
personal-agent/
├── apps/  # 客户端与服务入口
│   ├── server/
│   │   ├── src/
│   │   │   ├── bootstrap/
│   │   │   │   └── index.ts
│   │   │   ├── http/
│   │   │   │   └── sse/
│   │   │   │       └── index.ts
│   │   │   ├── app.ts
│   │   │   └── main.ts
│   │   ├── README.md
│   │   └── package.json
│   └── web/
│       ├── src/
│       │   ├── features/
│       │   │   ├── models/
│       │   │   │   └── ModelActions.vue
│       │   │   ├── tasks/
│       │   │   │   └── useRun.ts
│       │   │   └── workers/
│       │   │       ├── ConversationTurn.vue
│       │   │       ├── SessionSidebar.vue
│       │   │       ├── WorkerDetails.vue
│       │   │       └── WorkerDialog.vue
│       │   ├── lib/
│       │   │   ├── api.ts
│       │   │   └── markdown.ts
│       │   ├── pages/
│       │   │   ├── History.vue
│       │   │   ├── Mcp.vue
│       │   │   ├── Models.vue
│       │   │   └── Workers.vue
│       │   ├── ui/
│       │   │   └── theme.ts
│       │   ├── App.vue
│       │   ├── main.ts
│       │   └── style.css
│       ├── README.md
│       ├── index.html
│       ├── package.json
│       ├── tsconfig.json
│       └── vite.config.ts
├── config/  # 平台、模型、权限与 MCP 配置
│   ├── README.md
│   ├── mcp.yaml
│   ├── models.yaml
│   ├── permissions.yaml
│   └── platform.yaml
├── data/  # 运行时数据，不提交
├── docs/  # 架构与扩展说明
│   ├── examples/
│   │   └── team-task-board-requirements.md
│   ├── architecture-v1.md
│   ├── extensions.md
│   └── mcp-verification.md
├── mcp-servers/  # 独立 MCP 示例服务，不依赖平台业务模块
│   └── reference/
│       ├── resources/notes/
│       │   ├── acceptance-guide.md
│       │   └── platform-overview.md
│       ├── src/index.mjs
│       └── package.json
├── packages/  # 共享契约与内部模块
│   ├── agent-runtime/
│   │   ├── src/
│   │   │   ├── factory/
│   │   │   │   └── index.ts
│   │   │   ├── mcp/
│   │   │   │   └── index.ts
│   │   │   ├── models/
│   │   │   │   ├── index.ts
│   │   │   │   └── probe.ts
│   │   │   ├── runner/
│   │   │   │   ├── demo.ts
│   │   │   │   └── index.ts
│   │   │   └── index.ts
│   │   ├── README.md
│   │   └── package.json
│   ├── contracts/
│   │   ├── src/
│   │   │   ├── errors.ts
│   │   │   ├── events.ts
│   │   │   ├── index.ts
│   │   │   ├── mcp.ts
│   │   │   ├── models.ts
│   │   │   ├── runs.ts
│   │   │   ├── sessions.ts
│   │   │   ├── tasks.ts
│   │   │   ├── uploads.ts
│   │   │   └── workers.ts
│   │   ├── README.md
│   │   └── package.json
│   ├── core/
│   │   ├── src/
│   │   │   ├── application/
│   │   │   │   ├── context/
│   │   │   │   │   └── builder.ts
│   │   │   │   ├── mcp/
│   │   │   │   │   └── management.ts
│   │   │   │   ├── tools/
│   │   │   │   │   └── invoker.ts
│   │   │   │   ├── models/management.ts
│   │   │   │   ├── skills/management.ts
│   │   │   │   ├── workers/management.ts
│   │   │   │   ├── settings.ts
│   │   │   │   └── platform.ts
│   │   │   ├── domain/
│   │   │   │   └── index.ts
│   │   │   ├── ports/
│   │   │   │   └── index.ts
│   │   │   └── index.ts
│   │   ├── README.md
│   │   └── package.json
│   └── infrastructure/
│       ├── migrations/
│       │   ├── 0001_initial.sql
│       │   ├── 0002_conversations.sql
│       │   ├── 0003_managed_configuration.sql
│       │   ├── 0004_factory_reset.sql
│       │   ├── 0005_soft_deletion.sql
│       │   ├── 0006_managed_models.sql
│       │   ├── 0007_model_providers.sql
│       │   ├── 0008_model_deletion.sql
│       │   ├── 0009_permission_policies.sql
│       │   └── 0010_session_management.sql
│       ├── src/
│       │   ├── config/
│       │   │   ├── load.ts
│       │   │   ├── skills.ts
│       │   │   ├── management-settings.ts  # 旧 JSON 导入
│       │   │   ├── skill-settings.ts  # 旧配置导入
│       │   │   └── mcp-settings.ts    # 旧配置导入
│       │   ├── credentials/
│       │   │   ├── environment.ts
│       │   │   └── managed-models.ts
│       │   ├── database/
│       │   │   ├── schema/
│       │   │   │   └── index.ts
│       │   │   ├── management-settings.ts  # 配置事务存储
│       │   │   ├── model-settings.ts  # 模型目录与凭证版本事务
│       │   │   └── store.ts
│       │   ├── files/
│       │   │   └── store.ts
│       │   ├── logging/
│       │   │   └── index.ts
│       │   ├── tools/
│       │   │   └── builtin.ts
│       │   └── index.ts
│       ├── README.md
│       └── package.json
├── resources/  # 数字人与技能资源
│   ├── skills/
│   │   └── requirement-analysis/
│   │       ├── references/
│   │       │   └── acceptance.md
│   │       └── SKILL.md
│   ├── workers/
│   │   └── analyst.yaml
│   └── README.md
├── scripts/  # 工程约束检查
│   └── check-boundaries.mjs
├── tests/  # 集成与浏览器验收
│   ├── e2e/
│   │   └── workbench.spec.ts
│   ├── fixtures/
│   │   ├── mcp-server.mjs
│   │   ├── runtime.ts
│   │   └── sample.md
│   ├── integration/
│   │   ├── mcp-management.test.ts
│   │   ├── mcp-sdk.test.ts
│   │   ├── mcp.test.ts
│   │   ├── platform.test.ts
│   │   ├── sdk-compatible.test.ts
│   │   └── sessions.test.ts
│   └── README.md
├── workspaces/  # 运行时工作目录，不提交
├── .env.example
├── .gitignore
├── .prettierignore
├── .prettierrc.json
├── AGENTS.md
├── README.md
├── package.json
├── playwright.config.ts
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.json
└── vitest.config.ts
```

单元测试放在相应源码旁，跨模块测试放在根目录 `tests/`。首版不设泛化 `shared/utils` 包；有明确跨端契约的类型进入 contracts，业务类型进入 Core，具体实现留在所属模块。

## 五 包依赖与模块边界

箭头表示左侧可以导入右侧。

```text
apps/web ────────────────────→ contracts
apps/server ────────────────→ contracts + core + agent-runtime + infrastructure
core ──────────────────────→ contracts
agent-runtime ──────────────→ core + contracts + OpenAI Agents SDK
infrastructure ────────────→ core + contracts + SQLite/Drizzle/磁盘等实现
contracts ─────────────────→ Zod
```

Core 使用 contracts 中稳定的状态、事件和通用数据 Schema；HTTP 路径、状态码、Fastify request/reply 不进入 Core。前端只能导入 contracts，不能间接打包服务端代码。只有 `agent-runtime` 可以导入 Agents SDK；SDK 的类型与原始事件不能出现在其他包的公共接口中。

| 模块 | 负责 | 不能承担 |
| --- | --- | --- |
| contracts | 请求、响应、事件、错误的 Schema 与类型 | 业务流程、文件读取、密钥、SDK 对象 |
| core | 数字人规则、注册解析、任务生命周期、授权、上下文、外部依赖接口 | 监听 HTTP、SQL、磁盘实现、SDK Loop |
| agent-runtime | 模型协议适配、AgentFactory、SDK Runner、工具桥接、事件归一化 | 创建任务、直接修改业务数据库、自行绕过授权执行工具 |
| infrastructure | Core 接口的具体实现 | 决定任务状态如何变化、决定工具是否被授权 |
| server | 装配具体实例、路由映射、SSE 传输、进程管理 | 在路由内编写 Agent 执行循环和 SQL |
| web | 输入校验、用户操作、事件展示和恢复 | 保存密钥、控制真实权限、依赖 SDK 事件 |

各包只从公开入口导入；禁止跨包引用 `src` 内部路径。初始化工程时配置包导出和静态导入约束，防止以上边界只停留在文档中。

### 核心接口的所有权

| 接口或模块 | 定义位置 | 实现或使用位置 |
| --- | --- | --- |
| `AgentRuntime.execute(plan, tools, emit, signal)` | Core ports | agent-runtime 实现，Core 调用；tools 的回调指向 Core 授权入口 |
| `PlatformStore` | Core ports | infrastructure/database 实现；聚合资源导入、任务、运行、消息、工具记录和事件存储 |
| 创建任务与终态事务 | PlatformStore 的 createTask 与 finish | Infrastructure 内部完成原子写入，Core 不持有 SQL 事务对象 |
| `FileStore` | Core ports | infrastructure/files 实现上传存储、读取与工作目录 |
| 技能管理与快照 | Core application/skills、SkillCompiler / SkillSettingsStore ports | Infrastructure config/skills 解析 YAML 与计算版本、database/management-settings 统一事务持久化；server/bootstrap 装配，Web 仅依赖 contracts |
| 模型管理与连接测试 | Core ModelManagement / ModelSettingsStore / ModelCredentials / ModelConnectionTester | Infrastructure 持久化目录和凭证版本，agent-runtime 使用真实 SDK 测试两种协议，server/bootstrap 装配 |
| `CredentialResolver` | Core ports | infrastructure/credentials 实现，仅 Runtime 模型适配器调用 |
| `Logger` | Core ports | infrastructure/logging 实现 |
| 模型技能工具注册表 | Core domain 的 Registry | 以不同类型实例注册，启动校验重复 ID 与绑定引用 |
| `authorizedTools` 授权执行入口 | Core application/tools | Runtime 的每个工具执行回调都调用它 |
| `ContextBuilder` | Core application | 输出可序列化执行计划，不创建 SDK 对象 |

`ExecutionPlan` 包含 worker/task/run 标识、模型描述与凭证引用、拼接后的指令、技能索引、输入、执行限制和配置快照。已授权 RuntimeTool 通过独立参数传入，凭证解析器通过构造函数注入；回调和凭证解析结果不能序列化进执行快照。

### 能力配置的最小字段

| 配置 | 首版必须定义的字段 |
| --- | --- |
| Worker | id、name、description、role、instructions、modelId、skillIds、toolIds、permissionPolicyId、status |
| Model | id、provider、protocol、baseURL、model、apiKeyRef、maxOutputTokens、enabled |
| Skill | id、name、description、资源根标识、version |
| Tool | id、name、description、输入 Schema、riskLevel、requiresApproval、enabled、执行回调 |
| PermissionPolicy | id、allowedToolIds、任务文件读取规则、技能资源读取规则 |

Worker 的人格与头像是可选字段，workspace 由服务端根据 workerId/taskId 派生，不能由网页指定。尚未实现 Memory 和 Knowledge 时不要求虚构相应资源 ID。MCP 使用 mcpServerIds 绑定服务，并通过 toolIds 绑定白名单工具。Model 的 protocol 首版接受 `responses` 或 `chat_completions`，provider 用于选择适配器；不支持的组合在启动时拒绝。Tool 是进程内注册对象，执行回调不出现在对外 DTO 或持久化配置中。

## 六 实体与数据归属

| 实体 | 含义 | 第一版约束 |
| --- | --- | --- |
| DigitalWorker | 可复用的业务身份与能力配置 | 通过配置导入，配置变更不影响已开始运行 |
| Session | 归属于一个数字人的交互容器 | 首条消息创建，后续 Task 可复用；跨数字人复用被拒绝 |
| Task | 用户的一次消息或工作请求 | 固定 workerId、sessionId、input 与可空 uploadId |
| Run | Task 的一次实际执行尝试 | 每 Task 一个；后续可按 attempt 扩展多个 |
| Upload | 上传文件及归属元数据 | 首次绑定记录 Task；同一会话后续消息可引用，其他会话不能复用 |
| ToolCall | Run 内的一次工具调用 | 记录授权结果、执行状态和脱敏结果摘要 |
| RunEvent | Run 内可展示且有序的事件 | 持久化后才对网页可见 |
| Message | Session 中的业务消息 | 保存用户输入与最终回复；不等于 SDK 完整历史 |

数字人 1:N Session，Session 1:N Task，Task 1:N Run 是关系模型；当前每 Task 一个 Run。Task 的展示状态取唯一 Run 的状态，不在两张表维护两套状态机。会话默认标题、最近更新时间和轮数从其 Task 派生，自定义标题只保存在会话中，未发送的空会话只保存在浏览器草稿状态。

### 首版数据库

| 表 | 数据和关键约束 |
| --- | --- |
| `digital_workers` | worker 配置、能力 ID 数组、状态、配置版本；id 唯一 |
| `model_configs` | provider、protocol、baseURL、模型名、凭证引用；不保存明文密钥 |
| `skill_catalog` | 技能元数据、资源根标识、内容版本；不暴露本地绝对路径 |
| `permission_policies` | 工具白名单与资源规则；配置导入 |
| `uploads` | 服务端生成的 ID、原文件名、格式、大小、内容 hash、存储 key、taskId |
| `sessions` | workerId、创建时间、customTitle、pinned、deletedAt、revision |
| `messages` | sessionId、taskId、role、content |
| `tasks` | workerId、sessionId、input、uploadId、提交幂等键、请求摘要 |
| `agent_runs` | taskId、attempt、status、快照、输出、usage、错误、开始结束时间 |
| `tool_calls` | runId、callId、toolId、授权状态、脱敏参数、摘要、耗时 |
| `run_events` | runId、seq、type、schemaVersion、payload、createdAt |

必要约束：外键启用；`agent_runs(taskId, attempt)` 唯一；`run_events(runId, seq)` 唯一；提交幂等键唯一；Upload 首次绑定后不重新分配所属会话。任务列表按创建时间与插入顺序稳定排序并分页。新增迁移按四位编号顺序执行，已应用迁移的 hash 不得改变；迁移事务完成前执行外键完整性校验。

运行时能力绑定使用 worker 配置中的 ID 数组，启动校验引用完整性。数字人、技能、MCP、模型和权限策略以 SQLite 持久化目录为准，文件配置用于首次导入。任务、文件绑定、消息和运行快照以数据库为准。工具执行函数保存在代码注册表。

运行快照保存所选数字人、模型非敏感配置、权限和绑定技能的正文及资源。技能正文经授权工具调用进入模型上下文。技能内容 hash 作为版本，Run 保存的完整配置是运行依据。目录更新作用于新任务，活动及排队 Run 使用提交时版本。MCP 工具保存配置和 Schema 的 hash 与非敏感修订号，活动和排队任务保留原工具与凭证闭包，重启后拒绝不匹配的旧任务调用。

## 七 启动装配与运行生命周期

### 启动顺序

1. 解析服务端环境变量与平台配置，检查路径、限制和凭证引用格式。
2. 打开 SQLite 并执行迁移，初始化上传暂存和任务工作目录。
3. 扫描数字人、模型、权限与技能配置，注册内置工具，校验所有引用；重复 ID 或无效引用使启动失败。
4. 将有效资源版本导入数据库，为只读查询准备安全 DTO。
5. 构造 Infrastructure 实例、Runtime 和 Core 用例，由 server 注入依赖。
6. 将上次进程遗留的 `running` Run 标记为 `failed / PROCESS_INTERRUPTED`，保存终态事件；遗留 `queued` Run 保持排队。
7. 启动串行 Run 派发器和 HTTP 服务，对外报告就绪。

缺少模型凭证时允许启动网页，但数字人 DTO 标记 ready=false 并显示配置提示，创建任务返回 MODEL_NOT_CONFIGURED。配置格式或引用错误仍使启动失败。实际连通性和工具兼容性由模型验证用例检查。

### 网页执行流程

```mermaid
sequenceDiagram
    participant W as Web
    participant H as HTTP
    participant C as Core
    participant D as SQLite 与文件适配
    participant R as Runtime
    participant S as Agents SDK
    W->>H: 上传文档
    H->>C: 暂存上传
    C->>D: 校验格式并保存
    H-->>W: uploadId
    W->>H: 创建任务与幂等键
    H->>C: createTask
    C->>D: 事务保存 Session Task Run 和文件绑定
    H-->>W: 202 与 taskId runId
    W->>H: 订阅 Run SSE
    C->>D: 派发器领取 queued Run
    C->>C: 固定配置 构建计划和授权工具
    C->>R: execute
    R->>S: 构建 Agent 并执行
    S->>R: 工具回调
    R->>C: AuthorizedToolInvoker
    C->>D: 授权后读取技能或任务文件
    D-->>S: 经桥接返回工具结果
    S-->>R: 输出和运行事件
    R-->>C: 归一化 RuntimeEvent
    C->>D: 追加持久化平台事件
    H-->>W: 按序发送已保存事件
    R-->>C: 完成结果
    C->>D: 事务保存结果 最终消息和终态事件
    H-->>W: run.completed
```

Runtime 的事件回调使用异步确认；Core 完成事件写入后才返回。Core 在调用 Runtime 前写入 `run.started`；工具开始、完成和拒绝由授权执行入口产生。SDK 工具事件只用于关联与去重，不能另产生一份同义 ToolCall。文本与用量由 Runtime 转换，终态由 Core 统一生成。

派发器是应用层的进程内执行组件，每次以条件更新领取一个 queued Run。数据库是待执行任务的依据，内存只持有活动 Run 的 AbortController 和唤醒信号。创建任务提交成功后即使进程退出，启动派发器也能发现尚未开始的 queued Run。

### 状态机

```text
queued  → running → succeeded
   │          ├──→ failed
   │          └──→ cancelled
   └─────────────→ cancelled
```

终态不可回到运行态。超时归为 `failed / RUN_TIMEOUT`，轮次上限归为 `failed / MAX_TURNS_EXCEEDED`，服务中断归为 `failed / PROCESS_INTERRUPTED`。活动运行取消时先中止并等待 Runtime 释放，再完成终态；排队取消直接持久化。完成和取消竞争时采用状态条件更新，首次成功写入的终态有效。

首版不自动重试失败 Run，不恢复已经执行中的模型或工具步骤；用户重新提交会创建新 Task。关闭服务时停止接单与派发，中止活动 Run，尽量保存中断记录再关闭数据库。异常退出后按启动恢复规则收敛状态。

取消通过信号传入 SDK 和工具；它不能撤销已经完成的外部副作用。首版只启用只读工具。

## 八 HTTP 接口与网页边界

| 接口 | 语义 |
| --- | --- |
| `GET /api/model-providers` / `GET /api/model-providers/:id` | 提供商安全摘要、模型数量及子模型配置，不回显凭证 |
| `POST /api/model-providers` / `PUT /api/model-providers/:id` | 按修订保存共享连接、默认协议及凭证，重新编译全部子模型 |
| `POST /api/model-providers/discover` | 使用提供商连接或草稿获取模型 ID，不写入业务数据 |
| `POST /api/model-providers/:id/models/import` | 原子接入所选模型，同一提供商已接入的模型跳过，不修改其参数 |
| `POST /api/model-providers/:id/models` / `PUT /api/model-providers/:id/models/:modelId` | 手动添加或编辑子模型，校验模型归属和独立参数 |
| `POST /api/model-providers/:id/models/:modelId/probe` | 以当前有效连接及参数测试指定模型 |
| `GET /api/model-providers/:id/deletion` / `GET /api/model-providers/:id/models/:modelId/deletion` | 预览当前模型数、关联数字人、已提交任务数量和目录/数字人修订 |
| `DELETE /api/model-providers/:id` / `DELETE /api/model-providers/:id/models/:modelId` | 按预览修订删除无子模型的提供商或取消接入无绑定模型，分别返回更新后的提供商列表或详情 |
| `GET /api/models` / `GET /api/models/:id` | 安全模型配置、是否已保存凭证、就绪与绑定计数，不回显密钥或内部凭证引用 |
| `POST /api/models` / `PUT /api/models/:id` | 按模型修订新增/编辑/启停，保存后立即更新新任务目录 |
| `POST /api/models/discover` | 根据草稿接口与凭证获取供应商模型 ID；复用已保存凭证，不保存配置、不创建业务记录 |
| `POST /api/models/probe` | 测试草稿连接，只返回耗时，不保存草稿或创建业务记录 |
| `GET /api/health` | 就绪与非敏感版本信息 |
| `GET /api/system/backups` / `GET /api/system/backups/:id/preview` | 完整备份的安全摘要、有效性和恢复范围预览 |
| `POST /api/system/restore-backup` | 校验确认/内容摘要/修订/计数，先备份当前状态，再整体恢复配置、历史和文件 |
| `GET /api/system/reset-preview` | 当前配置/数据计数、修订、预设数量及是否可重置 |
| `POST /api/system/factory-reset` | 精确确认文字、原修订和数据计数；备份后恢复内置配置并清空业务数据 |
| `GET /api/workers` | 全局配置修订及所有数字人的安全摘要，包括状态与是否可发送消息 |
| `GET /api/worker-options` | 安全模型摘要、工具权限策略、技能和 MCP 选项；不含凭证与连接参数 |
| `GET /api/permission-policies` / `GET /api/permission-policies/:id` | 策略目录、能力说明所需字段、关联数字人、策略与数字人修订 |
| `POST /api/permission-policies` / `PUT /api/permission-policies/:id` | 按策略修订新增或更新自定义策略，复制以新 ID 新增 |
| `DELETE /api/permission-policies/:id` | 按策略与数字人修订删除未绑定的自定义策略，历史快照保留 |
| `GET /api/workers/:id/config` | 数字人编辑配置、实际绑定与配置修订 |
| `POST /api/workers` / `PUT /api/workers/:id` | 按 expectedRevision 新增/编辑/启停数字人及技能/MCP 绑定；冲突返回 409 |
| `GET /api/workers/:workerId` | 安全详情；已删除数字人返回 archived=true 的只读摘要，不含密钥或服务器路径 |
| `GET /api/workers/:id/deletion` / `GET /api/skills/:id/deletion` | 删除影响预览：名称、ID、目录修订与相关绑定、历史计数 |
| `DELETE /api/workers/:id` / `DELETE /api/skills/:id` | 按 expectedRevision 逻辑删除并解绑；历史、附件和已提交任务快照保留；旧修订返回 409 |
| `GET /api/mcp` | MCP 配置、绑定、验证状态与工具摘要，凭证只返回是否已保存 |
| `POST /api/mcp/probe` | 测试草稿连接并发现工具，不保存配置 |
| `POST /api/mcp` | 新增 MCP 服务、工具白名单与数字人绑定，携带 expectedRevision |
| `PUT /api/mcp/:id` | 编辑、启停或更新绑定；并发版本冲突返回 409 |
| `DELETE /api/mcp/:id` | 按 expectedRevision 删除服务并解除新任务绑定 |
| `POST /api/uploads` | multipart 单文件上传，返回 uploadId 和安全元数据 |
| `POST /api/tasks` | `{ workerId, input, uploadId?, sessionId? }`，请求头带 `Idempotency-Key` |
| `GET /api/sessions` | 按必填 workerId 查询未删除会话，q 搜索标题，先置顶再按最近活跃排序，支持 limit 与 offset |
| `GET /api/sessions/:sessionId` | 查询归属、标题、置顶、删除标记、修订、轮数与最新状态 |
| `PATCH /api/sessions/:sessionId` | workerId、expectedRevision，至少提交 title 或 pinned 之一 |
| `DELETE /api/sessions/:sessionId` | workerId、expectedRevision，逻辑删除，无活动或排队任务时可执行 |
| `GET /api/task-workers` | 返回历史任务涉及的数字人 ID 和最后一次提交时的名称，含已删除数字人 |
| `GET /api/tasks` | 分页查询，支持 workerId、sessionId、q、status、from、to，或按 sessionId 与 focusTaskId 定位，返回 items、total、offset |
| `POST /api/tasks/:taskId/retry` | 只重试 failed 任务，请求头带 Idempotency-Key，服务端从原任务取得输入、会话及附件 |
| `GET /api/tasks/:taskId` | 输入、文件元数据、Run 摘要、最终结果 |
| `GET /api/runs/:runId` | 状态、用量、工具记录和错误 |
| `GET /api/runs/:runId/events` | SSE，支持 `after` 游标与 `Last-Event-ID` |
| `POST /api/runs/:runId/cancel` | 幂等取消；对终态返回当前状态 |

创建任务必须验证数字人启用、模型与能力可用。指定 sessionId 时，事务内验证其 workerId 归属、未删除和无活动运行；指定 uploadId 时验证未绑定或属于同一会话，未指定时查找本会话最近文件。事务写入首条消息所需的 Session、用户 Message、Task、queued Run 和首条事件。上传内容保存在 `data/uploads/{storageKey}`，数据库映射决定授权，不依赖跨目录移动成功；模型看不到磁盘路径。

会话修改经过 Core 归属、修订和只读校验。数据库在 IMMEDIATE 事务内复核写入条件，删除时再次检查忙碌状态。编辑和新增追问都会提升会话修订，陈旧确认返回 409。删除保留任务、附件及事件，原链接可只读查询。重置清空会话，备份恢复同步恢复标题、置顶和删除标记。

手动重试由 Core 复用任务提交流程，创建新的 Task 和 Run。原任务 ID 进入幂等请求摘要，使用原输入和原附件，跳过自动继承文件，按当前配置重新授权并加载当前会话上下文。原任务及其快照保持不变。

相同幂等键和相同请求返回原 taskId/runId；请求内容变化返回 `409 IDEMPOTENCY_CONFLICT`。网页提交时生成幂等键，网络重试沿用该键，用户主动创建下一次任务时生成新键。

统一错误结构为 `{ code, message, requestId, details? }`。配置与输入问题映射为 400，资源不存在为 404，状态或绑定冲突为 409，上传超限为 413，执行期错误保存在 Run；数据库或 HTTP 内部异常返回脱敏 500。contracts 维护精确 Schema。

网页包含数字人目录、全局执行记录、MCP 管理、Skill 管理和系统设置页。会话抽屉由数字人卡片打开，左侧列表始终按 workerId 查询，右侧按 sessionId 分页展示 Task 对应的用户消息与助手回复。网址保存 worker 与 session 选择，旧任务详情链接转换为对应会话并保留 task。focusTaskId 必须属于该会话，服务端用创建时间和 rowid 计算偏移量，返回包含目标的一页，网页可双向加载或返回最新。执行记录按输入、最终回复和文件名做字面子串搜索。网页将本地起止日期转为 UTC 时间，from 包含当天零点，to 排除结束日次日零点。最新运行从游标 0 补读事件，终态使用最终结果并关闭 EventSource；较早回复从持久化记录加载。

网页展示执行状态、可见文本、工具名称与结果摘要，不展示模型内部推理链。会话接口不接受任意系统指令、文件绝对路径、工具 ID 列表或密钥来覆盖服务端配置。MCP 管理使用独立配置接口，凭证只写不回显。

## 九 事件协议与持久化

每条持久化事件具有 `schemaVersion: 1`、`runId`、Run 内单调递增的 `seq`、`type`、`createdAt` 和类型对应的 `payload`。contracts 使用判别联合校验不同 payload，禁止向前端直接转发原始 SDK 对象。

| 事件 | 生产者 | 内容 |
| --- | --- | --- |
| `run.queued` | 创建任务用例 | 排队状态 |
| `run.started` | Core 执行用例 | 开始时间与安全配置摘要 |
| `output.delta` | Runtime 适配后交给 Core | 文本增量 |
| `tool.started` | Core 工具执行入口 | callId、toolId、安全参数摘要 |
| `tool.completed` | Core 工具执行入口 | callId、耗时、结果摘要 |
| `tool.failed` | Core 工具执行入口 | callId、安全错误码 |
| `tool.denied` | Core 工具执行入口 | callId、拒绝原因 |
| `usage.updated` | Runtime 适配后交给 Core | 累计输入、输出 token，未提供值为 null |
| `run.completed` | Core 执行用例 | 最终结果引用与终态用量 |
| `run.failed` | Core 执行用例 | 安全错误码和用户可读信息 |
| `run.cancelled` | Core 取消或执行用例 | 取消时间 |

SDK 文本增量在新增量到达时按 100 毫秒窗口或 4 KiB 阈值合并后写入，不逐 token 写数据库；工具调用前和正常结束前刷新文本缓存，异常时仅保留已经写入的片段。用量按供应商实际返回值累计，不估算缺失值，不将每次累计值重复相加。供应商未提供用量的字段保存为 null。

SSE 使用 `id: seq`、`event: type`、`data: JSON`。服务端每 250 毫秒按游标分批查询已提交事件，每 15 秒发送不持久化的心跳注释。由数据库补读同时覆盖历史与新事件，首版无需额外 EventBus、Redis 或订阅竞态处理。慢客户端限制每批数据量并在断连后释放轮询资源。

首次订阅使用 `after`，自动重连优先使用 `Last-Event-ID`。客户端按 runId 和 seq 去重；无效或超过当前末尾的游标返回 400。终态事件发送完毕后关闭连接。事件和运行结果保留至用户显式清理，首版不提供自动清理入口。

关闭网页或 SSE 断连不取消任务。进程内事件尚未持久化即崩溃时，允许末尾文本片段缺失；该 Run 必须呈现中断失败，不得显示成功。最终输出、最终 Message、Run 终态和终态事件在同一事务提交。

## 十 工具技能与权限

### 工具执行唯一入口

```text
模型请求工具
  → Runtime 工具桥接
  → Core 校验 Run 活动状态和输入 Schema
  → 校验数字人绑定与权限策略
  → 校验任务或技能资源归属
  → 调用 Infrastructure 实现
  → 保存脱敏调用记录与事件
  → 结果经 Runtime 返回模型
```

工具可调用的条件为：已注册且启用、数字人已绑定、策略允许、当前 Run 的资源规则允许。任一条件不满足即拒绝，deny 优先。构建 Agent 时过滤工具，执行回调前再校验；仅隐藏工具描述不足以作为授权措施。

第一版所有需审批或标记为 high 风险的工具直接返回 `APPROVAL_NOT_SUPPORTED`，不提供自动批准、不生成虚假的审批记录。新增高风险工具前再实现审批状态和沙箱。

### 首版工具

| 工具 | 输入 | 权限与行为 |
| --- | --- | --- |
| `load_skill` | skillId | 仅返回当前数字人已绑定技能的正文 |
| `read_skill_resource` | skillId、技能内相对路径 | 仅允许该技能根内的 references/assets 文本；限制格式和大小 |
| `read_file` | fileId、offset、limit | 仅允许当前 Task 引用且属于同一数字人与会话的文件；分段 limit 不超过 32,000 |
| `mcp_<服务ID>__<工具名>` | 发现得到并经过校验的对象 Schema | 服务白名单 + worker.mcpServerIds/toolIds + policy.allowedToolIds；首版只读文本结果，不超过 128,000 UTF-8 字节 |

首版 fileId 等于 uploadId；对模型只作为文件标识使用。read_file 的 offset 默认 0、limit 默认 32,000，返回 content、offset、nextOffset、totalChars 和 truncated。所有资源读取工具使用相同的有界分段原则；参数均由各工具 Schema 校验。

工具不接受操作系统绝对路径。技能资源相对路径必须规范化并进行 realpath 范围校验，拒绝穿越和符号链接逃逸。文件读取校验当前 Run、Task 与文件首次绑定 Task 的数字人和会话归属，不能猜测 uploadId 跨会话读取。无附件时不向 Agent 注册 read_file。配置、密钥、数据库和其他会话资源均不可读。

### 技能渐进加载

启动扫描仅建立技能 ID、名称、description 与版本索引。ContextBuilder 注入当前数字人已绑定的索引，不一次性注入全部正文。模型通过 `load_skill` 获取正文，再按需用 `read_skill_resource` 获取引用内容；资源路径不隐式授予普通文件访问权限。

Skill 管理使用独立 `/api/skills` 列表、新增以及 `/api/skills/:id` 详情、更新接口，沿用本机 Host/Origin 限制。Core SkillManagement 串行校验全局修订、唯一 ID 与绑定授权，经 SkillCompiler 编译后先原子持久化，再更新平台注册表。初次从 resources/skills 导入，后续从 platform.sqlite 的 skill_catalog、skill_resources 与 worker_skills 表恢复。保存立即影响新任务，Task 创建时仍将完整技能及资源写入 ExecutionSnapshot，活动和排队任务不读取可变的配置源。更新技能与 MCP 各自保留另一方绑定。配置存储使用新增 0003 迁移；网页相对资源路径仅作为受校验的配置键，不用于写入任意文件。

需求分析师的职责指令明确要求该场景先加载需求分析技能、再通过 `read_file` 读取上传文档。真实闭环验收需观察到这两次工具调用，不能通过预先将全文注入提示词跳过工具机制。技能脚本首版不执行。

### 指令和凭证边界

平台规则与数字人职责放入受信任指令，用户输入按用户消息处理，上传文件与引用资料作为不可信工具内容返回。技能内容也不能扩大工具权限；防越权最终由程序校验保障。

API Key 仅由服务端凭证适配器读取后交给模型客户端。日志和审计记录只保存白名单字段、脱敏摘要和错误码，不记录 HTTP Authorization、完整 SDK 请求或环境变量。上传原文与完整分析结果属于业务数据，按任务存储，不复制到运维日志。首版关闭 SDK 对外追踪导出，保留本地事件与调用记录。

## 十一 上下文与会话边界

ContextBuilder 的组织顺序固定为平台规则、数字人身份与职责、工具及资源约束、已绑定技能索引、用户输入与当前 Task 文件元数据。文件内容在工具调用后进入 SDK 上下文。执行限制和权限对象作为不可由模型修改的运行上下文传给工具回调。

Session 保存多轮用户输入与最终回复。Core 从同一会话已完成的 Task 中读取最近最多 20 条完整用户与助手消息，按整轮保留且总量不超过 32,000 字符；Runtime 转换为 SDK 输入并添加当前消息。失败、取消或仍在执行的消息不作为完成的历史轮次回放。该机制支持文字追问，不恢复上次 Run 的工具调度或 SDK 专有运行状态；这些状态恢复仍属后续扩展。

首版验收使用有限的任务输入、单文件与单技能；框架支持绑定多个技能。默认输入最多 10,000 字符、内置文本工具单次返回最多 32,000 字符、10 轮、180 秒，模型输出上限由模型配置设置。部署配置可在受校验范围内调整。超长文件返回显式截断标识与已读范围，允许 `read_file` 通过受限 offset/limit 分段读取，不能静默视为全文。上下文超过模型限制时模型适配器报告调用失败，摘要压缩后续加入。

### MCP 连接与执行

Infrastructure 从 config/mcp.yaml 读取首次启动的服务种子，后续通过 SqliteManagementSettingsStore 事务保存到数据目录的 platform.sqlite 的 MCP 配置、白名单、绑定及内部凭证表，数据库及其 WAL/SHM 文件权限为 0600；Core 的 McpManagement 管理连接、白名单、数字人绑定、并发修订与配置快照；Runtime 的 McpToolRegistry 使用 SDK 连接 Stdio / Streamable HTTP。bootstrap 发现所有已启用服务，并将绑定数字人的白名单工具与内置工具一起装配到注册表及权限策略。未直接将原生 mcpServers 暴露给 Agent，所有回调仍经过 authorizedTools。

发现阶段校验工具存在、只读声明与参数约束，不支持的 Schema 拒绝启用保存。每次调用重新连接并核对定义，完成、错误、超时与取消后关闭；平台关闭会中止握手和调用。不自动重试工具执行。远程 isError、非文本与过大结果转为脱敏失败事件。MCP 返回内容只作为工具数据，不具备授予权限的作用。

默认 reference 是独立的官方 SDK 示例服务，只读取两份公开资料。远程服务支持环境变量引用的 Bearer 凭证；Stdio 只传递基础系统变量与显式 envRefs。网页管理支持新增、探测、编辑、启停、删除和数字人绑定，保存后对新任务立即生效。直接填写的 HTTP Bearer 凭证只写不回显，以明文保存在本机权限受限数据库的内部凭证表中。连接或发现失败时，保存不覆盖有效配置；启动时异常服务被标记为不可用，可在网页修正。首版不包含 OAuth、写工具、Resources/Prompts 和连接池。

### 数字人管理与配置一致性

Core WorkerManagement 负责身份、职责、模型/策略引用、技能和 MCP 绑定的校验；Web WorkerEditor 使用 Ant Design Vue 抽屉，卡片与表格共享保存入口。新增数字人只能选择已注册模型和权限策略，内置工具取自策略白名单；绑定技能仍校验读取工具和资源权限，MCP 采用已有服务级工具白名单，不允许通过 Worker API 注入任意工具、策略或供应商凭证。

数字人身份与两个反向绑定索引必须同时提交，因此 ManagementSettings 为 Worker/Skill/MCP 三个管理用例提供共享串行队列及 ManagementStateStore 端口。Infrastructure SqliteManagementSettingsStore 在同一 SQLite 连接上使用 IMMEDIATE 事务保存实体、资源、白名单、绑定和修订号，成功后才同步发布内存注册表。写入失败整体回滚；提交时在事务内比较原修订号，拒绝其他连接的过期写入。各目录仍保留原修订冲突规则和管理 API。配置列表从内存注册表提供，首版仍按单服务实例运行，不将事务保护视为多实例执行调度支持。

0003_managed_configuration.sql 为 digital_workers 和 skill_catalog 增加托管配置字段，新增 skill_resources、worker_skills、mcp_servers、mcp_allowed_tools、worker_mcp_servers、mcp_credentials 和 configuration_state。旧 data 列保留作兼容缓存，托管配置从独立列与关系表读取。模型和权限策略目录以各自的初始化标记管理，为数字人外键提供目标行。

首次配置初始化优先读取 management-settings.json，其次兼容旧 skill-settings.json / mcp-settings.json，再使用 YAML 预设；迁入过程与初始化标记同一事务提交，旧文件只读取并保留。configuration_state 存在后只读数据库，空配置不重新导入预设，损坏不回退。MCP 网页凭证存入独立内部表，保持只写不回显；数据库及其 WAL/SHM 文件设为 0600，不宣称加密。演示运行时覆盖实际执行模型，不覆盖持久化模型选择。停用阻止新任务，已提交任务继续沿用快照，保留历史。详细字段、迁移和备份方式见 [配置数据库与迁移](configuration-storage.md)。

### 单项删除

数字人和技能删除共用 DeletionDialog 确认弹框，展示目标、绑定及历史影响，并携带预览目录修订；并发变更返回 409，刷新范围后才可重新确认。卡片和表格复用 WorkerActions / SkillActions 操作入口。

Core WorkerManagement / SkillManagement 经共享队列提交配置事务，0005 为两个目录增加 deletedAt。逻辑删除保留 ID 与历史外键，数字人删除同时解除技能和 MCP 绑定，技能删除移除当前技能绑定；成功后更新运行时注册表。历史数字人只返回 archived=true 的安全摘要，禁止新建会话或任务；数据库任务写入再次检查删除标记，已有幂等请求仍可重放。活动及排队任务继续使用原快照，新任务不再获得已删除能力。技能正文及参考资料仍在数据库保留；重启不恢复预设。全量恢复出厂设置清空历史后可恢复内置配置。详见 [单项删除验收](deletion-verification.md)。

### 模型管理

Models 页面使用共用 DirectoryPage / DirectoryCard 展示提供商卡片或表格。ProviderEditor 配置一次接口地址、适配类型、默认协议与凭证；ProviderModels 抽屉获取可搜索的供应商列表，勾选批量接入，或手动添加。每个子模型独立保存显示名称、模型 ID、输出上限、思考模式、启停和可选协议覆盖，数字人绑定具体模型的内部 ID。同一供应商可以有多组账号连接。停用提供商只影响有效可用性，不覆盖子模型保存的启停选择。

数字人模型选项通过 Core ModelManagement.workerModels 查询回调装配到 WorkerManagement，返回提供商身份、原始模型名、别名和安全不可用原因；不返回地址或凭证引用。WorkerEditor 使用分组 Select 支持按提供商/模型/别名搜索，选择值仍为既有模型内部 ID，提供商、模型停用及缺失凭证分别标注。当前数字人展示补充具体模型名，查询不更改配置和历史快照。

Core ModelManagement 经共享管理队列校验身份、归属、修订及重复模型，以 ModelSettingsStore 事务保存提供商、子模型、不可变凭证版本和编译后的 ModelConfig，同时提升模型及数字人修订。compileProviderModels 将连接和模型参数合成为原运行时契约，继承默认协议或使用模型覆盖；Runtime 与任务快照不依赖提供商实体。发布发生在数据库提交之后。0007_model_providers.sql 新增 model_providers、model_provider_models 与 model_provider_credentials；0006 及既有迁移保持不变。model_configs 为当前编译缓存及历史外键，model_credentials 保留旧版本。

启动时 SqliteModelSettingsStore 为未建立关系的旧模型回填提供商：仅当地址、适配类型和凭证引用完全相同时合并，以首个模型 ID 作为提供商 ID；保留所有模型 ID、模型启停、差异协议、凭证引用与历史记录。无子模型的提供商也可独立保存凭证。新凭证进入 model_provider_credentials，旧版本不删除；ManagedModelCredentials 服务端统一解析两类版本。环境变量值仍由当前进程解析。历史备份恢复及出厂重置保留当前提供商、模型和凭证，旧源备份在私有副本上迁移。

模型发现经 ModelCatalogReader 端口，由 Infrastructure HTTP GET 访问 Base URL 下的 /models；只返回去重排序的 ID，禁止重定向，限制 20 秒、1MiB 和 5000 项，不写入配置、凭证或任务。网页关闭选择窗口时取消请求，拒绝迟到结果；列表不保证模型适合当前协议，用户可在接入后测试。OpenAIModelTester 位于 agent-runtime，经真实 SDK 对单个模型发送无工具短请求，返回脱敏耗时或错误，不创建 Task/Run；服务关闭取消发现与测试。内部演示模型不进入管理目录。

子模型编辑打开时固定保存修订，后台刷新不会抬高旧表单提交版本；抽屉忽略过期读取，写入与配置刷新使旧测试结果失效。已保存模型测试直接使用其编译配置，避免将组合显示名称重新套入草稿字段长度限制。模型显示函数供当前数字人、归档详情和新执行事件复用；不改写已存事件或任务快照。

/api/model-providers 是网页写入入口。原 /api/models 读接口继续提供编译后的安全模型目录，旧写接口保留兼容并同步提供商关系；对多模型共享连接，旧单模型写接口拒绝更新，要求从提供商及其子模型入口修改，避免把有效参数误写为原始配置。详情及分轮验收见 [模型管理验收](model-verification.md)。

模型抽屉和提供商卡片、表格共用 DeletionDialog。Core 按预览的目录及数字人修订复核模型归属和绑定，停用的数字人和子模型也计入对应阻塞。0008 在 model_configs 与 model_providers 增加 deletedAt，保留历史关系及两个凭证表中的版本。修改和标记同事务落库后再发布，已归档 ID 不复用。引用归档模型的重置预设或恢复数字人保留原绑定，并提示重新选模；归档模型从选项和新任务目录移除。

### 权限策略管理

“权限策略”使用目录卡片和表格，支持查看、新增、复制、编辑与删除自定义策略。内置 `analyst-readonly` 以只读方式展示，可复制为自定义 ID。数字人编辑器显示策略名称和能力说明。写入只接受三个已注册的内置读取工具，文件与技能资料开关须和工具白名单一致。MCP 权限继续取决于服务白名单、数字人绑定和 Core 授权。

PermissionManagement 在共享管理队列内检查策略和数字人修订、已分配工具及技能要求，SQLite 提交后发布配置。新增工具由用户保存数字人配置后获得，活动及排队任务继续使用原策略快照。0009 新增策略初始化标记和目录修订，逻辑删除保留历史外键与已使用的 ID。本机策略在重置与在线恢复中保留，恢复数字人引用缺失、退役或不兼容策略时拒绝恢复。详见 [权限策略验收](permission-verification.md)。

### 恢复出厂设置

Web 的系统设置页面展示完整范围，提供“备份后重置”和“直接重置（不备份）”两个按钮，并要求精确输入“恢复出厂设置”。Contracts 定义确认、预览和结果；Core FactoryReset 在共享管理队列内复核修订和数据计数，进入维护状态，拒绝新任务/上传，并阻止存在活动/排队任务或在途输入时重置。先编译并准备内置技能、MCP 连接和候选注册表，不修改当前运行时；文件准备成功后（备份模式另生成数据库副本），SQLite IMMEDIATE 事务再次检查计数与运行状态，再统一清除全部业务数据、恢复内置配置并提升全部修订。发布候选注册表后关闭旧 MCP 连接，清除旧工具版本闭包。预设使用服务启动时加载的 YAML/Skill 来源，服务端环境配置不修改。

Infrastructure LocalFactoryResetBackup 在备份模式使用 SQLite 在线 backup，将上传、任务目录和旧 JSON 归档到受限备份目录；直接模式不复制数据库，使用 reset-pending 暂存原文件，数据库提交后清除暂存。两者均创建空的活动目录，不跟随根目录符号链接，也不覆盖外部新文件。reset-journal.json 与 0004 新增的 configuration_state.lastResetId 协调跨数据库/文件的中断恢复：未提交时启动还原原文件，已提交时完成备份整理。失败回滚不能完成或提交后整理失败时保持维护状态，要求重启完成恢复。直接模式清理期间保留日志直到暂存数据全部移除，启动会续接未完成清理，旧日志默认按备份模式兼容读取。已有备份和 .env 保留，旧迁移不修改。系统设置属于本机用户操作，沿用 Host/Origin 限制，不作为 Agent 工具开放。详细流程与验收见 [恢复出厂设置](factory-reset.md)。

### 从备份恢复

Web BackupRecovery 在系统设置展示备份列表、恢复范围和精确确认。Core BackupRestore 复用管理队列与维护保护，经 BackupRecoveryStore 打开已校验副本，准备技能/MCP 与候选注册表，先生成当前状态的保护备份再安装文件、事务恢复配置及业务表，提交后发布运行时。Infrastructure LocalBackupRecovery 校验并迁移私有副本；SqlitePlatformStore 保留当前迁移版本与服务端模型/策略定义，恢复历史快照和删除标记，提升修订防止旧表单覆盖。原备份保留；安装文件摘要和 lastResetId 协调提交前回滚、提交后续接整理和外部文件冲突保护。启动先恢复日志，再清理暂存。详见 [从备份恢复](backup-restore.md)。

## 十二 后续扩展接入位置

扩展优先级见 [开发计划](roadmap.md#近期顺序)。

| 扩展 | 接入边界 | 实现时增加的模块 |
| --- | --- | --- |
| 新模型供应商 | Core ModelConfig 与 Runtime 模型适配 | `agent-runtime/models` 下供应商实现与兼容测试 |
| MCP 扩展 | 已实现 Core 授权与 Runtime Stdio/Streamable HTTP 桥接 | 后续增加 OAuth、常驻连接池与资源能力 |
| 长期记忆 | ContextBuilder 的可选信息输入 | Core memory 规则和检索接口、Infrastructure 存储适配 |
| 知识库 | 受控检索工具与资料归属 | Core knowledge、文档提取和检索适配 |
| 人工审批 | Core 工具授权与 Run 状态 | 审批实体、waiting 状态、审批接口、Runtime 状态保存恢复 |
| Shell 与沙箱 | 工具执行接口和资源策略 | Infrastructure 沙箱适配，完成隔离后启用 |
| 工作流与协作 | Task 创建与 Run 执行用例 | 独立编排包；不能放入 SDK 事件转换器 |
| 定时任务 | 创建 Task 的应用接口 | 调度适配器，仍通过同一用例与权限 |
| 队列与分布式执行 | Run 派发器和领取约定 | 队列消费者、租约与心跳，替换单进程假设 |
| CLI 与消息渠道 | Core 应用用例与 contracts | 新应用或渠道适配器 |
| 远程文件存储 | UploadStore 和 WorkspaceStore | 对象存储实现，工具仍使用 fileId |
| 团队与多租户 | HTTP 身份与 Core 资源归属 | 用户、组织和访问策略，扩展幂等键作用域 |

以上扩展不提前创建空实现，也不要求本版 API 假装已经支持。新增状态或事件需要更新 contracts、数据库迁移和消费者处理。

## 十三 实施顺序与验收

| 步骤 | 可检查的产物 | 完成条件 |
| --- | --- | --- |
| 1 工程骨架 | Workspace、各包导出、类型检查、开发脚本、环境示例 | 包依赖方向受约束；Web 与 server 可启动 |
| 2 业务与存储 | contracts、实体、端口、迁移、配置导入 | 数字人查询、文件上传、任务创建与记录查询可用 |
| 3 执行适配 | 注册表、权限入口、技能和文件工具、Runtime | 用确定性测试模型跑通工具、事件与终态 |
| 4 网页闭环 | 提交、SSE、历史、详情、取消 | 浏览器可完成整个用例并刷新恢复展示 |
| 5 真实模型验收 | 模型配置、凭证引用、需求分析技能、样例文件 | 使用真实模型完成技能加载、读取文档和生成结果 |

### 验收清单

截至 2026-12-26，类型检查、生产构建、16 个文件的 201 项集成测试与 38 项浏览器测试通过。详见[会话与执行记录验收](session-verification.md)、 [权限策略验收](permission-verification.md) 与 [模型管理验收](model-verification.md)。

- [x] 网页选择通过配置导入的数字人，展示其身份与能力。
- [x] 上传 Markdown 或纯文本文档并提交要求，返回唯一任务标识。
- [x] 真实模型调用 `load_skill` 和 `read_file` 后输出需求摘要、任务拆分与验收标准。
- [x] 网页实时展示文本、工具调用、状态和可获得的 token 用量。
- [x] 刷新页面、SSE 重连后补读事件，文本不重复、已保存内容不丢失。
- [x] 同一幂等键网络重试只产生一个 Task 和一个 Run。
- [x] 任务终态、结果、消息和终态事件原子保存。
- [x] 重启后能查询历史，活动运行显示中断失败，尚未执行的任务继续排队。
- [x] 未绑定工具、跨任务文件访问和技能路径穿越被拒绝，并保留脱敏记录。
- [x] 排队任务和活动任务可以取消，超时与轮次超限有明确错误。
- [x] 服务端保存的 API Key 不通过配置读取接口回显，不进入提示词、事件或日志，资源路径不出现在对外 DTO。
- [x] Web 与 Core 不导入 SDK，Core 不导入 Fastify、Drizzle 或磁盘实现。
- [x] 数字人卡片打开双栏会话抽屉，同一会话可连续追问并刷新恢复。
- [x] 会话可改名、置顶、搜索与逻辑删除，执行记录支持组合筛选、跨页定位与失败重试。
- [x] 会话按数字人隔离，附件仅在同一会话复用，旧数据库升级保留原记录。
- [x] Stdio 与 Streamable HTTP MCP 发现、绑定、授权、凭证、异常、超时、取消与清理经过真实协议验证。
- [x] 真实 DeepSeek 加载 Skill 并调用 MCP 示例服务，并注明资料来源与版本；网页可追问并刷新恢复。

- [x] 数字人、Skill、MCP 与模型提供商配置持久化到 SQLite，旧 JSON / 模型目录升级保留引用和历史。
- [x] 提供商统一配置地址和凭证，批量接入或手动添加模型，模型独立配置且数字人按提供商分组选择。
- [x] 提供商协议继承/覆盖、启停、密钥轮换、活动/排队任务和重启后的快照一致性经过回归。
- [x] 数字人/技能删除、备份与直接重置、完整备份恢复及模型环境保留经过集成和网页验证。
- [x] 长名称连接测试、旧表单覆盖、迟到刷新、测试状态失效和执行/归档模型显示已补齐回归。
- [x] 模型取消接入和提供商删除经过绑定冲突、任务快照、事务回滚、重启与旧备份恢复验证。
- [x] 网页可管理受控权限策略，数字人绑定、已提交任务快照和本机策略恢复经过验证。

测试使用确定性模型验证事件重放、幂等、授权、取消和持久化，不以真实模型输出逐字断言。真实供应商至少完成一次人工或受控端到端验收并记录模型、协议、工具调用结果与限制，不能以模拟测试替代。

## 十四 SDK 适配依据

SDK 负责 Agent 执行循环；运行参数提供流式模式、轮次限制和取消信号，平台通过适配器接入这些能力。[Running Agents](https://openai.github.io/openai-agents-js/guides/running-agents/)

SDK 流包含模型、运行项及 Agent 更新等事件，Runtime 将需要展示的部分转换为本文定义的平台事件。[Streaming](https://openai.github.io/openai-agents-js/guides/streaming/)

模型协议与供应商差异留在 Runtime 模型适配器；不同模型的工具调用兼容性须独立验证。[Models](https://openai.github.io/openai-agents-js/guides/models/)
