# 只读存储盘点（离线维护预览）

盘点不挂载到设置页或模型工具，不访问会话日志、在线 SQLite 或默认 DSH_HOME 路径，也不负责创建备份。只允许持有文件访问权限的维护者对**既有、脱机、自包含、已完成 checkpoint 且使用 DELETE journal 的 SQLite 快照**运行。不要复制在线数据库的主文件充当快照。快照可能含原话明文，应保留原有访问控制，不上传或共享。

```shell
node inventory-local.mjs --checkpointed-snapshot <file> <expected-sha256> --scope-workspace <canonical-initial-workspace>
node inventory-local.mjs --checkpointed-snapshot <file> <expected-sha256> --scope-session <canonical-initial-workspace> <session-id>
node inventory-local.mjs --checkpointed-snapshot <file> <expected-sha256> --scope-global-isolation <canonical-initial-workspace> <session-id>
```

- 核对与该快照来源绑定的 SHA-256、工作区和快照时的隔离配置。校验值用于确认读到预期字节，不证明快照的来源授权、时效或完整备份能力。运行结果不是活库统计。
- `--scope-workspace` 只盘点共享逻辑域，不是物理文件的全部数据；`--scope-session` 只在快照记录了该会话的隔离路由时输出计数；若快照取自全局隔离配置，用第三种显式模式。维护 CLI 不代表宿主模型授权，不暴露给在线设置页或代理。
- 输出仅含分类计数和正文 UTF-8 字节：实时归档（用户/助手）、精选记忆、导入参考。不含索引、摘要、标签、页碎片或宿主日志；不是精确磁盘占用或可回收空间。统计不证明条目与宿主原文仍能核验；无可用 schema 或有未完成共享切换时不当成零条。
- 需要支持 `DatabaseSync.deserialize()` 的 Node；没有该能力时拒绝，不回退为 SQLite 文件连接。快照最大 64 MiB；若含 WAL/SHM/journal、不是常规文件、大小不一致、哈希不符或损坏，拒绝盘点。源文件只以只读句柄访问，SQLite 只打开自己的内存副本，不会 checkpoint、迁移、清理或重写源库。此接口不宣称支持稳定输入之外的活库、文件复制或恢复。

可在上述任一命令末尾附加 `--preview-retention <beforeMs> <budgetBytes>`：`beforeMs` 为 Unix 毫秒，严格早于该值的可见归档计入 `older`；`overBudgetBytes` 是同一逻辑域全部可见归档正文字节超出预算的量，与 `older` 可能重叠。二者不涵盖精选记忆或后导入参考，不代表删除清单、可回收磁盘空间或安全清理承诺。缺少所需归档字段时不报告预览，不能解读为零。不设置默认预算，不删除任何数据。

在 Windows Node 24.21.0 / SQLite 3.53.4 的合成实验中，普通 `readOnly` 甚至在准备首条 `SELECT` 时也会创建 WAL/SHM；用 `immutable=1` 读仍在使用的库则漏掉了仅提交在 WAL 中的记录。因此不采用这两种方式盘点活库，也不把本地结果外推到未测的 Node 22 或 HarmonyOS PC。
