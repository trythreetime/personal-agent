# 数字人网页管理验收

日期：2026-11-30（Asia/Shanghai）。起点为 main 的 96a89a6，工作区干净。本轮实现网页新增、编辑、启停数字人和模型/技能/MCP 绑定，不包含删除、模型供应商管理或新的 MCP 工具。

## 实现与边界

- `packages/contracts/src/workers.ts`：新增写入校验、编辑配置、修订列表及安全选项 DTO。模型选项仅含 ID、名称、状态和模式，不返回 API Key、凭证引用、Base URL 或供应商 SDK 类型。原安全摘要与会话接口兼容。
- `packages/core/src/application/workers/management.ts`：校验唯一且不可变的 ID、必填字段、模型/策略/技能/MCP 引用及技能读取权限；只从已有策略选取内置工具，MCP 沿用服务级工具白名单，Worker API 不接受任意工具定义或凭证。
- `packages/core/src/application/settings.ts` 与新增 ManagementStateStore / ManagementQueue 端口：三个管理入口共用串行写队列；数字人身份、技能反向绑定和 MCP 反向绑定在同一次提交中保存。技能或 MCP 更新递增数字人编辑修订，数字人绑定更新递增相应目录修订；旧表单返回 409，不覆盖其他页面更新。
- `packages/infrastructure/src/config/management-settings.ts`：统一 workers/skills/mcp 三个分区，以 0600 临时文件及原子重命名保存 management-settings.json，持久化成功后才同步发布内存配置。失败时身份与两类绑定整体保持原样。只在新文件不存在时导入旧 skill-settings.json / mcp-settings.json，保留原文件；新文件损坏显式报错，不回退到旧文件。
- `apps/server/src/bootstrap/index.ts` 装配具体存储与队列；新增 GET /api/worker-options、GET /api/workers/:id/config、POST /api/workers、PUT /api/workers/:id，沿用本机 Host/Origin 限制。模型和权限策略仍在服务端配置，网页只能选择已有项。
- `apps/web/src/features/workers/WorkerEditor.vue` 使用 Ant Design Vue 抽屉；数字人卡片与表格均有编辑入口，保留紧凑文字会话入口。编辑按钮不会触发会话；加载失败可重试，保存冲突保留草稿。ID 编辑时禁用，启停在表单中设置，390px 小屏可滚动操作。
- `AgentPlatform` 继续在任务提交时保存完整配置快照；修改和停用不改变活动/排队任务，历史身份及会话仍保留。演示模式仅覆盖实际执行模型，不改写持久化的供应商选择。SQLite 没有结构变化；新数字人的首次 Task 在同一事务中补齐 workers 外键缓存，不改旧迁移或旧记录。

## 自动验证

| 检查 | 结果 |
| --- | --- |
| `pnpm format` | 通过；后续测试调整的文件也已单独格式化 |
| `pnpm typecheck` | 通过，服务端/测试 TypeScript 与 Vue 检查成功 |
| 聚焦 Worker / Skill / MCP 管理测试 | 3 文件、27 项通过，22.31 秒 |
| `pnpm test` | 依赖边界通过；9 文件、101 项通过，26.44 秒 |
| `pnpm test:e2e` | 16 项通过，54.2 秒；包含 pnpm build 的类型检查及生产构建 |
| 最终抽屉截图/边界聚焦复测 | 2 项通过，14.7 秒；桌面和 390px 视口内完整定位，无横向溢出 |
| 全源码 Prettier 检查 | 通过 |
| `git diff --check` | 通过 |

新增 7 项集成测试覆盖：新增和编辑即时生效、授权工具真实调用、启停与历史保留、重启恢复、唯一/不可变 ID、非法与未知引用、凭证不泄漏、跨目录修订冲突、绑定双向一致、写盘失败整体不变、活动/排队任务快照、旧文件/凭证迁入与损坏失败关闭、技能权限不可扩大、演示模型不覆盖持久化配置。原 MCP/Skill 测试仅将持久化断言和磁盘故障注入改为统一配置文件，继续验证原管理闭环。

新增 2 项网页测试覆盖：从网页创建数字人并选取技能、本地资料服务和 GitHub 只读服务；GitHub 通过实际 Stdio 发现并获得 read_readme 工具，MCP 服务/Skill 列表同步反向绑定；使用演示模型经 Core 授权真实调用本地 MCP 查询“青禾”；刷新恢复、卡片编辑不误开会话、停用仍可查看历史、小屏恢复启用、表格编辑和旧修订冲突保留草稿。对照桌面和 390px 抽屉截图，最终截图采用视口截图，避免整页截图扩展画布影响 fixed 抽屉定位。

旧网页用例调整：多数字人展示场景使用固定的两个摘要作为隔离数据，不再假设数据库只有一个数字人；技能管理场景通过 ID 搜索定位，不依赖新增项位于第一页。`data/e2e` 保留，不清空现有会话或配置。

## 验收限制与中途修正

测试使用独立 3101 端口、data/e2e 或临时目录以及确定性演示/测试 Runtime，不调用真实模型或 GitHub API。GitHub 本轮只验证服务发现与数字人授权绑定，实际资料读取使用本地 reference MCP；此前真实 DeepSeek / GitHub 验收记录仍保留，不视为本轮重新执行。

首次新增网页用例因 FormItem 标签使用了 for 而非 html-for，两项等待字段超时；修正后聚焦 2 项通过（13.8 秒）。第一次全量网页回归因上述固定人数及技能第一页假设失败 2 项，其余 14 项通过；修正定位后最终 16 项全部通过。期间一次运行因继续调整测试定位主动中断，不计为通过。集成日志中的 MANAGEMENT_SETTINGS_SAVE_FAILED、超时和中断对应异常路径测试，不代表最终失败。

本轮未 stage、commit、push 或 deploy。默认不创建真实数字人、不更改用户 MCP 配置或使用本机供应商凭证；功能可在日常 Web 环境中通过“新增数字人”与编辑入口使用。

后续已将配置存储迁至 SQLite；以上 JSON 阶段的记录保留，当前表结构与迁移结果见 [配置数据库](configuration-storage.md) 和 [迁移验收](configuration-database-verification.md)。
