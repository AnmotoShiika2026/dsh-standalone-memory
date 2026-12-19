# 只读存储盘点（离线维护预览）

盘点不挂载到设置页或模型工具，不访问会话日志、在线 SQLite 或默认 DSH_HOME 路径，也不负责创建备份。只允许持有文件访问权限的维护者对**既有、脱机、自包含、已完成 checkpoint 且使用 DELETE journal 的 SQLite 快照**运行。不要复制在线数据库的主文件充当快照。快照可能含原话明文，应保留原有访问控制，不上传或共享。

```shell
node modules/storage/inventory-local.mjs --checkpointed-snapshot <file> <expected-sha256> --scope-workspace <canonical-initial-workspace>
node modules/storage/inventory-local.mjs --checkpointed-snapshot <file> <expected-sha256> --scope-session <canonical-initial-workspace> <session-id>
node modules/storage/inventory-local.mjs --checkpointed-snapshot <file> <expected-sha256> --scope-global-isolation <canonical-initial-workspace> <session-id>
```

- 核对与该快照来源绑定的 SHA-256、工作区和快照时的隔离配置。校验值用于确认读到预期字节，不证明快照的来源授权、时效或完整备份能力。运行结果不是活库统计。
- `--scope-workspace` 只盘点共享逻辑域，不是物理文件的全部数据；`--scope-session` 只在快照记录了该会话的隔离路由时输出计数；若快照取自全局隔离配置，用第三种显式模式。维护 CLI 不代表宿主模型授权，不暴露给在线设置页或代理。
- 输出仅含分类计数和正文 UTF-8 字节：实时归档（用户/助手）、精选记忆、导入参考。不含索引、摘要、标签、页碎片或宿主日志；不是精确磁盘占用或可回收空间。统计不证明条目与宿主原文仍能核验；无可用 schema 或有未完成共享切换时不当成零条。
- 需要支持 `DatabaseSync.deserialize()` 的 Node；没有该能力时拒绝，不回退为 SQLite 文件连接。快照最大 64 MiB；若含 WAL/SHM/journal、不是常规文件、大小不一致、哈希不符或损坏，拒绝盘点。源文件只以只读句柄访问，SQLite 只打开自己的内存副本，不会 checkpoint、迁移、清理或重写源库。此接口不宣称支持稳定输入之外的活库、文件复制或恢复。

可在上述任一命令末尾附加 `--preview-retention <beforeMs> <budgetBytes>`：`beforeMs` 为 Unix 毫秒，严格早于该值的可见归档计入 `older`；`overBudgetBytes` 是同一逻辑域全部可见归档正文字节超出预算的量，与 `older` 可能重叠。二者不涵盖精选记忆或后导入参考，不代表删除清单、可回收磁盘空间或安全清理承诺。缺少所需归档字段时不报告预览，不能解读为零。不设置默认预算，不删除任何数据。

在 Windows Node 24.21.0 / SQLite 3.53.4 的合成实验中，普通 `readOnly` 甚至在准备首条 `SELECT` 时也会创建 WAL/SHM；用 `immutable=1` 读仍在使用的库则漏掉了仅提交在 WAL 中的记录。因此不采用这两种方式盘点活库，也不把本地结果外推到未测的 Node 22 或 HarmonyOS PC。

## 维护者独立备份（候选源码工具，不随插件加载）

下列操作与上面的**只读盘点**不同：仅供文件所有者在可信本地环境显式执行。先停相关应用和写者，保留原始目录及 WAL；确认有整个物理工作库（包括隔离域）的备份授权，选择已限制访问且有充足空间的独立本地目录。不可使用共享盘、同步盘或不可信目录；不支持符号链接、硬链接、目录联接及并发替换文件。不验证操作系统 ACL，不排除同用户恶意进程。不要提供宿主配置或默认路径。

```shell
node tools/workspace-snapshot-local.mjs --backup <主库规范绝对路径> <已存在的私有目录规范绝对路径>
node tools/workspace-snapshot-local.mjs --verify <副本规范绝对路径> <另存的预期SHA256>
```

- 需 Node 同时具备 `node:sqlite.backup` 和 `DatabaseSync.deserialize`。只接收通过[结构准入](schema-gate.md)的当前工作主库，逻辑大小及输出不超过 64 MiB。不是 profile 全备；不含其他库、宿主日志、外部授权、密钥和全局隔离配置。没有联网、安装、自动运行或默认数据库。
- 先只读预检。仅限已停写且没有旁文件的源，使用 `immutable=1` 作负向筛查，避免为被拒绝的库新建 WAL/SHM；该视图忽略 WAL，绝不作为复制数据或准入依据。若有 WAL/SHM 则用普通 SQLite 读取。通过后在源上保留 `BEGIN IMMEDIATE` 写锁，用第二连接在读事务中重验并调用 SQLite backup。含提交到 WAL 的页，不复制活动主文件。**源需要写权限**，不改业务记录、结构或日志模式，但 SQLite 可能创建或清理 WAL/SHM、执行 checkpoint；不承诺源文件字节不变。忙或遗留回滚日志时先停查，不删任何日志。
- 仅在新随机目录内创建 `incomplete`，只对副本切换 DELETE，刷文件、计算摘要、重读相同字节在内存核对必需组及已出现的按需组、`integrity_check(1)` 和 `foreign_key_check`，再改名为 `workspace.sqlite`。`snapshot` 返回目录名和 SHA-256；将其与来源、时点和权限记录分别妥善保管。快照可能包含已删除页、明文原话及多个隔离域，不得上传或混入工程。
- 失败退出非零；`cleanup-required`、异常退出或断电时，按敏感数据保护残留目录，由所有者核对处置。没有成功回执或独立摘要时，即使已改名也不要采用。先排除占用及空间问题，再用新的空闲位置重做；不复用中断产物。未保证断电持久性。
- `verified` 只证明本次读取的字节匹配所给摘要、独立文件形态和上述结构检查，不证明摘要可信、业务行语义、FTS 内容同步、证据归属、授权或时效。撤回前的旧副本也能通过。所有结果均 `recall:false`；**不提供覆盖、回滚上线或恢复召回命令**。不要把副本移进运行目录。必须另核此后所有撤回、拒存、遗忘、隔离切换、原话身份和最新授权；缺少独立连续证据时保持隔离。

### 多库恢复边界

即使主库与策略库分别通过格式检查、摘要都匹配，也可能取自不同时间。较新的策略库不会补回旧主库缺失的撤回；较新的主库也不能证明旧策略仍获授权。目录收据、宿主设置和原生会话日志均不在此快照中。不要按文件修改时间或相同版本号拼接副本。

需要评估恢复时，先保留每份本地制品的来源、校验值、所属 profile、工作区和受控捕获时点。再对照同一时点的宿主设置、策略水位、域路由、原话来源和此后连续的撤回、拒存、遗忘与授权记录。时点、归属或任一保护证据无法对应，保持全部相关副本离线，不挂载到可召回实例。此清单用于拒绝不充分的证据，不是自动验收或恢复流程。

## 仅演练：第零代 → 试验第一代 → 事务回退

```shell
node tools/workspace-snapshot-local.mjs --rehearse <副本规范绝对路径> <另存的预期SHA256>
```

沿用上述备份授权和路径要求，并需 Node 支持 `isTransaction`、`deserialize()`、`serialize()`。只读入独立快照，校验摘要后在私有内存中演练；不得指向运行库。演练不写出任何试验库，也没有提交开关。

- 仅接受六组结构定义完全匹配、无额外业务对象的第零代；唯一例外是隔离切换后定义精确匹配且为空的 `deferred_share_v1`。存在待共享记录或其他按需组时，即使一般验证通过，演练也拒绝。未经识别的索引、触发器和表在一般验证时即拒绝。已知更早布局、来源不明、缺对象、未知版本均不尝试修补。
- 在同一 `BEGIN IMMEDIATE` 中核对基线和物理完整性，新增 `workspace_revision_v1` 六条分组记录并写试验 `user_version=1`，回读定义、版本、各行和完整性。随即 `ROLLBACK`，重新分类并对序列化后的全部字节核对原 SHA-256。只有一致才报告 `rolled-back`，否则停止。
- 这只是事务内撤销，不是已提交库的降级，也不是从历史副本恢复。旧快照即使缺少后来发生的撤回也可演练成功。失败时保留原件与访问限制，核对来源和版本，不要重置标志或替换现库。所有结果仍为 `recall:false`。
