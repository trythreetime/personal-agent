# 配置数据库与迁移

数字人、技能、MCP 和绑定的权威存储为数据目录中的 `platform.sqlite`。默认目录为项目 `data`，`AGENT_DATA_DIR` 可指定其他目录。配置与业务记录位于同一数据库，当前配置和任务提交时的完整快照仍分别保存。

## 表结构

| 表 | 主要字段与约束 |
| --- | --- |
| digital_workers | 复用旧表；新增 name、role、description、instructions、modelId、permissionPolicyId、status、builtinToolIds、position、createdAt、updatedAt、managed、deletedAt；模型和策略为外键 |
| model_configs | 保存模型配置 JSON；0006 的 managed 区分当前目录与历史缓存，0008 的 deletedAt 标记已取消接入的模型 |
| model_settings | 独立的模型目录初始化标记及修订号；存在后不重新导入文件种子 |
| model_credentials | 不可变凭证引用、modelId 外键及内部值，模型参数/快照只保存引用，API 不回显原值 |
| model_providers | 0007 新增，提供商 ID 与安全连接配置 JSON；0008 的 deletedAt 标记已删除连接 |
| model_provider_models | modelId 主键、providerId 外键与独立模型配置 JSON；保留原数字人绑定 ID，protocol 缺省表示继承 |
| model_provider_credentials | 不可变引用、providerId 外键与内部密钥值，可在没有子模型时保存；旧 model_credentials 版本继续有效 |
| permission_policies | 保存策略 ID、名称、内置工具及读取开关；0009 的 managed 区分当前策略与历史外键行 |
| permission_settings | 0009 新增。固定 id=1，保存策略目录初始化标记与修订号 |
| skill_catalog | 复用旧表；新增 name、description、document、version、position、时间、managed 与 deletedAt；document 保存原始 SKILL.md，version 为正文和资源内容摘要 |
| skill_resources | skillId + path 联合主键，保存正文和展示顺序 |
| worker_skills | workerId + skillId 联合主键，两个外键，按技能保存绑定顺序 |
| mcp_servers | 名称、transport、connectionConfig、enabled、timeoutMs、configurationRevision、展示顺序与时间；连接参数使用 JSON 列，白名单和绑定独立存表 |
| mcp_allowed_tools | serverId + toolName 联合主键，保存服务级工具白名单和顺序 |
| worker_mcp_servers | workerId + serverId 联合主键，两个外键，保存绑定顺序 |
| mcp_credentials | serverId 唯一外键，保存网页填写的 Bearer 值；内部使用，API 不返回原值 |
| configuration_state | 固定 id=1，保存三个目录的修订号、首次来源、初始化时间和最后一次重置提交 ID；记录存在即表示配置初始化完成 |

旧 digital_workers / skill_catalog 的 data 列保留为历史目录兼容缓存。managed=1 且 deletedAt 为空的记录以新增字段为准，缓存导入和任务创建不更新其 data；配置读取从不依赖该缓存。历史外键引用的数字人行不会删除。Skill 内容加载时复核 ID、名称、描述和版本与原文及资源一致；错误配置不会以旧 JSON 掩盖。

`builtinToolIds` 和可变连接参数适合使用 JSON 列，身份、状态及多对多绑定使用具体字段和关系表。MCP 只持久化连接与授权配置，工具定义仍在运行时发现，Task / Run 保留原有版本快照。工具继续经过 Core 授权入口。

## 保存与并发

Core 使用共享管理队列处理各目录的更新。数据库适配器在一个 IMMEDIATE 事务中检查旧修订，写入身份、技能原文与资料、MCP、凭证和绑定，最后更新配置修订；任意 SQL 失败整体回滚，成功后才发布内存状态。

两个数据库连接写同一配置时，旧修订提交返回 CONFIGURATION_REVISION_CONFLICT，不覆盖先完成的写入。首次初始化竞争也受保护。运行时目录当前保存在服务内存，外部实例写入后需要重启本实例再读取；本次没有增加多实例任务调度。实体 createdAt 保留，updatedAt 在字段变化时更新，不因无变更重启而改变。

## 单项删除与历史

0005_soft_deletion.sql 为 digital_workers 和 skill_catalog 增加可空 deletedAt；0001 至 0004 不修改。删除仍通过 Core 的共享管理队列，校验确认时的目录修订，在同一配置事务标记 deletedAt、managed=0、移除绑定并递增相关修订；失败整体回滚，成功后才发布运行时目录。所有管理更新均保留删除标记，禁止旧 ID 再次写入当前目录。

数字人删除不删除 sessions、tasks、uploads、messages、agent_runs、工具记录及事件；技能删除保留原正文与 skill_resources。已提交的活动及排队任务使用完整快照，不随当前目录删除而改变。新任务拒绝已删除数字人，数据库提交事务再次检查删除标记，防止在途请求留下新任务；原幂等请求可重放已有结果。新任务的技能索引和资源工具无法加载已删除技能。

读取当前配置时过滤删除标记，空目录不会重新导入。历史数字人详情仅返回安全的身份与模型摘要，带 archived=true、ready=false，网页从执行记录或原链接打开只读会话。已删除 ID 保留，旧版仅在历史中存在的数字人 ID 也不可重用，避免历史错归；未提供单项撤销或物理清除功能。全量恢复出厂设置会清空历史与删除标记后重新导入内置配置。验证见 [单项删除验收](deletion-verification.md)。

## 首次导入

新增 `0003_managed_configuration.sql`，不修改已应用的 0001 / 0002。结构迁移使用原迁移机制，事务内执行并检查外键。

配置初始化按以下顺序进行：

1. configuration_state 已存在：读取数据库，不读取任何 JSON。
2. 尚未初始化且有 management-settings.json：导入其中的数字人、技能、MCP、绑定、修订和凭证。
3. 没有统一 JSON：分别读取旧 skill-settings.json 和 mcp-settings.json；缺少的部分使用仓库预设，数字人来自 resources/workers。
4. 没有旧配置：使用 resources/workers、resources/skills 与 config/mcp.yaml 的预设。

原文件只读取、保留，不再被运行时写入。来源文件存在但损坏时显式报错，未成功导入不会写初始化标记；修正后可重试。空的已初始化配置不会被误判为新部署。

模型目录由 0006_managed_models.sql 新增的独立初始化标记管理，首次使用 config/models.yaml（含模型名和地址环境覆盖）导入，随后从 model_configs 中的托管记录读取。演示模型保持内部配置。模型凭证支持环境引用与网页平台保存。

0007_model_providers.sql 新增提供商、模型关系及提供商凭证表。启动时为未建立关系的旧模型按完全相同的地址、接口类型及凭证引用分组，保留模型 ID、启停、协议差异与历史凭证。0008_model_deletion.sql 新增逻辑删除标记。取消接入会将模型的 managed 设为 0 并写入 deletedAt，继续保留 model_configs、model_provider_models 和不可变凭证版本。提供商删除后保留原行和历史模型归属。

提供商及模型写入复用共享管理队列，独立 IMMEDIATE 事务校验模型及当前数字人修订，原子保存共享连接、子模型参数、编译缓存及凭证版本，并提升模型和数字人修订。提供商默认协议只影响继承的子模型，停用只改变有效可用性；子模型保存的启停选择保持原样。提供商密钥轮换产生不可变引用，旧 model_credentials 与新 model_provider_credentials 的版本均供已提交任务使用；任务快照仍保存完整 ModelConfig，清除当前凭证不改历史。平台密钥为本机受限明文，不宣称加密。

模型环境独立于业务备份恢复。当前提供商及子模型目录、删除标记、目录修订与凭证版本都保留；在线恢复只从源备份补入本机缺少的模型缓存行，供历史外键使用。恢复的数字人如仍引用已取消接入的模型，可保留绑定和历史，重新选模后才可发起新任务。物理数据库备份包含平台模型凭证，需要按私有文件保管。

0009_permission_policies.sql 迁移后首次启动从 config/permissions.yaml 导入当前策略，保留原策略 ID 与数字人引用。随后启动直接读取 SQLite。策略写入同一事务复核策略与数字人修订，提交后同时递增两者。删除把自定义策略移出当前目录，原行保留用于历史外键。重置和在线恢复保留本机的策略内容、目录修订与删除状态。

## 数据保护与备份

数据库和 WAL/SHM 文件使用 0600 权限；mcp_credentials 仍是受限本机明文存储，不等同于加密。API、事件、任务快照和日志不返回凭证原值。

升级前使用 SQLite 在线 backup 或停止服务后完整备份数据库，避免在 WAL 模式下只复制主文件而遗漏已提交数据。保留原 JSON，上传和工作目录继续沿用现有数据目录。恢复时停止服务，使用一致的数据库备份并同时保留上传文件；配置导入成功后，单独恢复 JSON 不会覆盖数据库。数据库迁移和数据备份均不应提交到 Git。

## 恢复出厂设置

系统设置分别提供“备份后重置”和“直接重置（不备份）”，共用配置事务并通过 0004 新增的 lastResetId 与文件恢复日志协调。备份模式复制数据库并归档文件，直接模式不复制数据库，文件先在 reset-pending 暂存，提交后清除；提交前失败或中断可回滚，提交后中断在启动时继续清理。旧 JSON 随模式归入备份或清除，已有备份保留，初始化标记保留，恢复后不会再导入旧配置。详情见 [操作与验收](factory-reset.md)。

## 从备份恢复

系统设置支持选择已完成的完整平台备份。源数据库只在私有副本中迁移与校验；先保存当前状态的保护备份，再在同一数据库连接上使用 IMMEDIATE 事务整体替换配置和业务表，保留当前迁移表与服务端模型/权限定义，递增三个配置修订。文件安装摘要与 lastResetId 协调失败回滚和中断恢复；原备份、已有备份和环境配置保留。详情见 [从备份恢复](backup-restore.md)。
