# 配置迁移到 SQLite 的验收记录

日期：2026-11-30（Asia/Shanghai）。本轮开始时已有数字人管理的约 30 个暂存文件，无未暂存差异。仅在工作树中继续开发；暂存区二进制差异 SHA-1 为 `8ab6b9e2e3c77840179909c92263e1fc96fd858e`，结束时保持一致。

## 实现范围

- 新增 `0003_managed_configuration.sql`，保留 0001/0002 原文。复用数字人与技能目录表，增加托管字段；新增技能资源、数字人技能绑定、MCP 服务/白名单/绑定/凭证及单行配置修订表。外键、联合主键和状态约束在数据库内执行。
- 新增 `SqliteManagementSettingsStore`，与 SqlitePlatformStore 共用连接和迁移机制。读事务获取一致配置，IMMEDIATE 写事务统一提交全部实体、绑定、修订和初始化标记；失败整体回滚。旧修订写入和初始化竞争返回 409。
- Core ManagementSettings 的持久化端口携带原修订号，Core 不导入数据库或磁盘实现。Bootstrap 优先读取已初始化的数据库，尚未初始化时才使用旧 JSON 导入器或 YAML 种子，完整验证后提交。三个管理接口和 Web 契约保持不变。
- JSON 存储类改为只读 Legacy loaders，不再保留配置写入路径。旧文件保留；数据库初始化后不读取 JSON，损坏不回退，空配置不重新导入。
- 旧 data 列只作目录兼容缓存，不参与托管配置读取；任务创建和 catalog 导入不覆盖托管行的缓存或配置字段。任务、会话、上传、消息、事件、工具调用和历史快照不改结构或内容。模型与权限策略继续由服务端配置维护。
- 数据库及其 WAL/SHM 文件设为 0600；MCP 网页凭证保存在单独内部表，保持 API 不回显。未增加加密、写工具、审批或多实例执行调度。

字段、首次来源优先级和备份方式见 [配置数据库与迁移](configuration-storage.md)。README、架构、扩展、config/resources 说明同步到数据库方案；此前 worker-verification 中的 JSON 实现记录作为历史保留。

## 检查结果

| 检查 | 最终结果 |
| --- | --- |
| `pnpm format` | 通过 |
| `pnpm typecheck` | 通过 |
| 聚焦数据库迁移 + Worker/Skill/MCP + Session 测试 | 5 文件、40 项通过，22.82 秒 |
| `pnpm test` | 依赖边界通过；10 文件、109 项通过，25.74 秒 |
| `pnpm test:e2e` | 16 项通过，58.1 秒；包含 pnpm build 的类型检查和 Vite 生产构建 |
| 全源码 Prettier 检查与 `git diff --check` | 通过 |

新增 8 项数据库回归覆盖分表往返、修订/资源/顺序/版本/凭证、统一 JSON 优先级、旧分文件导入、原文件保留、首次事务失败后的完整回滚和重试、外键拒绝未知绑定、两个连接的过期提交和初始化竞争、空配置重启、损坏数据库不回退、YAML 首次导入、缓存不覆盖管理配置及历史快照不变。既有三个管理模块的文件断言改为数据库状态断言，写盘故障改为事务中段 SQL 故障注入并验证持久化回滚；网页用例未修改。

中途发现：首轮聚焦 32 项中有 1 项失败，原因是测试在失败提交后正常创建任务，会刷新旧目录 data 缓存；已限制缓存更新只作用于非托管行，随后聚焦 40 项和全量 109 项均通过。初次类型检查还暴露了测试对已移除 JSON writer 类的引用，已改用只读导入器与 SQLite 断言。MANAGEMENT_SETTINGS_SAVE_FAILED、超时和中断日志为相应异常路径的预期输出。

自动测试使用临时目录或独立 3101 端口 / data/e2e，演示或确定性 Runtime 与本地 MCP；未调用真实模型或 GitHub API，不将测试结果视为新的真实供应商验收。

## 本机现有数据迁移

迁移前确认日常开发环境没有 running / queued 任务，暂停 API 热重载并优雅关闭 API，保留 Web 进程。使用 SQLite 在线 backup，并复制原 JSON 到权限受限的忽略目录：

`data/backups/config-sqlite-2026-11-30T08-35-35-008Z/`

备份目录 0700，数据库、JSON 与校验证据 0600。测试通过后恢复原 API 热重载，触发配置装配重新加载，`GET /api/health` 返回 ready / live；没有创建本机真实任务或调用模型。

本机配置来源为 management-settings.json，迁入 2 个数字人、2 项技能、2 份技能资料、2 个 MCP 服务、6 项工具白名单、2 个技能绑定和 2 个 MCP 绑定。通过实际存储适配器读取的 ManagementState 与规范化的原 JSON 深度相等，三个旧 JSON 文件字节内容保持不变。0001/0002/0003 均已应用，foreign_key_check 结果为空。

迁移前后按 rowid 排序逐表计算 SHA-256，以下记录的数量与完整行内容均保持不变：

| 表 | 条数 |
| --- | --- |
| sessions | 11 |
| tasks / agent_runs | 各 32 |
| messages | 64 |
| uploads | 5 |
| tool_calls | 28 |
| run_events | 1153 |

本机证据保存在备份目录的 history-evidence.json 和 migration-verification.json，仅含计数、哈希与布尔比较，不输出凭证。运行数据、备份与凭证不随代码提交。本轮未 stage、commit、push 或 deploy。
