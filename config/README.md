# 平台配置

第一版在此建立 platform.yaml、models.yaml、permissions.yaml 与 mcp.yaml。数字人预设放在 resources/workers，技能放在 resources/skills。

此目录的配置保存凭证引用，例如 `env:OPENAI_API_KEY`，不保存明文密钥。模型与权限策略配置在下次启动生效；数字人预设首次导入后通过网页管理；技能预设首次导入后使用网页管理的持久化版本，活动及排队 Run 使用固定快照。

platform.yaml 设置执行轮次、超时与上传限制，models.yaml 包含 DeepSeek 和 OpenAI 预设，permissions.yaml 定义分析师只读策略。缺少模型凭证时允许启动工作台，相关数字人标记为未就绪并禁止提交任务。

`resources/skills` 与 worker.skillIds 是技能和绑定的首次导入种子。之后网页“Skill 管理”新增、编辑正文与引用资源及绑定，通过事务保存在数据目录的 `platform.sqlite` 中，对新任务立即生效。修改仓库技能或 YAML 不覆盖已保存配置；新增技能也应通过网页完成。该文件为运行时数据，不提交仓库。技能只能使用数字人已绑定且权限策略允许的读取工具，绑定不会自动授权。

`.env.example` 中的模型名和 Base URL 可覆盖相应预设；自定义模型直接添加配置并修改数字人的 modelId。首版兼容协议工具不启用供应商 strict 扩展。

`mcp.yaml` 是首次启动时的服务种子，worker 的 mcpServerIds 用于导入初始绑定。后续以数据目录中的 `platform.sqlite` 为准，修改 YAML 不会覆盖网页保存的配置。网页“MCP 管理”支持连接测试、工具白名单、数字人绑定、启停和删除；绑定同步到 Core 的数字人工具与权限策略，新任务立即生效，已有任务沿用快照。启用服务会经过发现与校验；启动时连接失败的服务标记为异常，不影响其他服务，可在网页修正后重新保存。

网页输入的 HTTP Bearer 凭证以明文保存在本机 `platform.sqlite` 的内部 mcp_credentials 表中，文件权限为 0600，API 不回显密钥；也可只保存服务端环境变量引用。该文件属于运行时私有数据，不提交仓库。Stdio 凭证仍通过 envRefs 引用。配置示例见 docs/extensions.md。

网页“新增数字人”及卡片/表格的编辑入口支持身份、职责、已有模型、已有工具策略、技能与 MCP 绑定和启停；ID 创建后不变，不开放删除。所有管理页共用串行写队列与 SQLite 配置事务，旧表单遇到相关修订变化返回冲突，不覆盖其他页面的更新。首次数据库初始化优先读取 management-settings.json，再兼容旧 skill-settings.json / mcp-settings.json；没有旧配置时使用 YAML 预设，保留所有原文件。初始化标记存在后数据库为权威来源，空配置不重新导入，损坏不静默回退。演示模式只覆盖任务实际使用的模型，不改写已保存的供应商模型选择。
