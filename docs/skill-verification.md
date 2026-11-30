# Skill 网页管理验收

日期：2026-11-30（Asia/Shanghai）。开始时 main 与 origin/main 同步，HEAD 为 64d6005，工作区干净。本轮实现网页管理 Skill，未 stage、commit、push 或 deploy。

## 交付与架构

- `packages/contracts/src/skills.ts`：正文、文本资源相对路径、绑定与修订输入，列表摘要及详情契约；Web 运行时代码仅依赖 contracts。
- `packages/core/src/application/skills/management.ts`：串行修订校验、重复/不可变 ID、绑定授权、先持久化后生效；`platform.ts` 更新技能与绑定，保留 MCP 配置。任务仍使用完整 ExecutionSnapshot，不引入新执行入口。
- `packages/core/src/ports/index.ts`：SkillCompiler / SkillSettingsStore 端口。Core 不解析 YAML、不读写文件、不引入 SDK。
- `packages/infrastructure/src/config/skills.ts`：YAML 元数据与正文校验、文本和总量限制、资源排序后计算内容版本；启动扫描与网页保存使用同一编译器。
- `packages/infrastructure/src/config/skill-settings.ts`：数据目录 skill-settings.json，0600、临时文件与原子重命名。首次从仓库预设导入；后续重启恢复网页版本，不覆盖 resources/skills。
- `apps/server/src/bootstrap/index.ts` 与 `app.ts`：装配，GET /api/skills、GET /api/skills/:id、POST /api/skills、PUT /api/skills/:id。沿用本机 Host/Origin 限制，仅技能写接口放宽 JSON 大小以容纳最多 8 MiB 文本的转义，其余接口限制保持不变。没有数据库结构变更。
- `apps/web/src/pages/Skills.vue`、`App.vue`、`main.ts`：Ant Design Vue 列表、详情弹框、编辑抽屉，SKILL.md 与多文本引用资源编辑、数字人绑定、版本与错误展示、小屏布局。
- `tests/integration/skill-management.test.ts`、`tests/e2e/workbench.spec.ts`：12 项新增集成测试、1 项新增浏览器场景。
- README、config/README、docs/extensions、docs/architecture-v1 同步网页管理、首次种子和任务快照行为。

支持查看、新增、编辑、绑定与解绑，不提供技能删除、脚本运行、安装包或历史版本回滚。资源仅在配置内作为受校验的键读取，不将网页路径写为任意磁盘文件。绑定要求数字人已有 load_skill、所需 read_skill_resource 和策略授权，不自动扩大工具权限。保存内容无效、并发修订冲突或写入失败均保留原有效版本。

## 自动化检查

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run tests/integration/skill-management.test.ts` | 初版 11 项通过；之后增加大文本 HTTP 与资源单独更新用例，由最终全量覆盖 |
| `pnpm exec vitest run tests/integration/skill-management.test.ts tests/integration/mcp-management.test.ts tests/integration/platform.test.ts` | 初版 3 文件、31 项通过 |
| `pnpm test:e2e --grep 'Skill 管理'` | 修正测试变量后 1 项通过，13.4 秒 |
| `pnpm format` | 通过；既有无关源码均显示 unchanged，之后补充用例再次单独格式化 |
| `pnpm typecheck` | 最终通过，包含后端、测试与 Vue；最终生产构建再次执行该检查 |
| `pnpm test` | 依赖边界通过，8 文件、94 项全部通过，23.92 秒，含新增 12 项 |
| `pnpm test:e2e` | 9 项全部通过，40.1 秒；独立端口 3101、data/e2e、演示模型，无真实模型与 GitHub API 调用 |
| `pnpm build` | 通过，包含类型检查与 Vite 生产构建 |
| Prettier 源码格式检查 / `git diff --check` | 通过 |

覆盖：元数据缺失/非法 YAML/非法 ID/空正文、资源类型与路径穿越、资源数量与多字节大小限制、总量与空字节、资源排序版本稳定性、只改资源也改变版本、大于普通 API 64 KiB 的合法文本、列表不返回正文、详情回填、即时新增编辑与绑定、重启恢复、取消绑定后的授权拒绝、重复 ID/改名/未知数字人、并发保存冲突、磁盘失败回滚、跨站写请求拒绝、活动与排队任务在编辑/解绑后保留旧正文与资源，以及 Skill 与 MCP 相互更新不丢失绑定。

中途失败：新增浏览器测试最初将技能字符串命名为 document，遮蔽浏览器全局 document，导致 TS2339，e2e 构建退出 2，尚未执行网页测试。改为 skillDocument 后聚焦与完整验收均通过。集成日志中的 SKILL_SETTINGS_SAVE_FAILED、MCP_SETTINGS_SAVE_FAILED、超时和中断是相应异常路径测试的预期日志，不代表最终失败。

## 真实 DeepSeek 与 GitHub 验收

复用已运行的真实开发环境（mode=live，DeepSeek / deepseek-flash），未修改或输出凭证。通过网页新建 repository-review（仓库分析），绑定需求分析师，正文要求读取 references/output.md 并按模板调用已授权 GitHub 只读工具。原 requirement-analysis 技能与现有 MCP 绑定保留。

会话：`28926bb4-b5fe-4386-b753-3aff86895d02`。

第一轮：

- Task `3174e912-69f4-439a-8dd0-c69addac2766`，Run `679aa9b4-b98b-4da6-a2e0-e245de605c9a`，succeeded，09:49:07–09:49:17。
- 实际 completed 工具：load_skill、read_skill_resource、mcp_github__read_readme、mcp_github__list_issues。公开仓库仅 trythreetime/personal-agent；默认分支 README、open Issue 第 1 页、limit 5。本页 Issue 无条目，回答保留查询范围，没有编造条目，没有 read_file 调用。
- 回复包含资源中的“技能版本标记：仓库分析 V1”，按模板给出事实、带推断标记的建议及三条验收标准，包含 README / Issues 来源链接。技能内容版本前缀 d8eedec69b56。
- 供应商用量：input 9253 / output 1232 tokens。

随后仅在网页编辑 references/output.md，将版本标记及格式改为 V2，SKILL.md 不变。保存后技能内容版本变为 `dedd68b535f7e93256fa0cb554e65a0e7264f02450704bfb83f928d17049ed19`，没有通过重启应用来生效。

第二轮：

- Task `92e700fd-65ab-4088-98bb-8ae2a40533b4`，Run `3bbeda63-8709-41d7-b69f-7db1434f6f3f`，succeeded，09:50:45–09:50:52。
- 实际 completed 工具：load_skill、read_skill_resource、mcp_github__read_readme；新回复以“技能版本标记：仓库分析 V2”开头，保持来源链接与事实/推断区分，未读取本地文件。
- 供应商用量：input 8415 / output 952 tokens。
- 浏览器刷新后保留两轮，第一轮仍是 V1，第二轮为 V2；第二轮展开执行过程可见三条工具已完成。活动/排队任务的旧快照则由上面的确定性集成测试验证，未以两轮已完成输出代替该项测试。

真实结果引用的是 GitHub 当时的远程 README，仍含旧测试数量与“技能通过文件配置”的描述；这是远程已提交内容，不代表本机新实现的状态。本次不因模型给出的“人工审批”建议自动扩大开发范围。

本机数据与会话已保留，可从 [Skill 管理](http://127.0.0.1:5173/skills) 或 [真实验收会话](http://127.0.0.1:5173/?worker=requirements-analyst&session=28926bb4-b5fe-4386-b753-3aff86895d02) 查看。验收不涉及私有仓库凭证、GitHub 搜索或写操作。真实数据仅在忽略的本机 data 目录，不随代码提交。
