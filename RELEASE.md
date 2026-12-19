# 发布维护

本库是后续可发布版本的唯一 Git 基线。只纳入已验证的插件源码、必需资源、第三方许可、公开文档和经过审查的合成测试；不得合并内部开发库的任何分支或历史。

每次改动先以合成数据重现，修改后回归并验证最终包，使用中性提交身份。提交前检查暂存清单、文本、制品内容及提交元数据；不得纳入本机路径、账户、真实聊天、配置、数据库、访问凭证、截图或原始运行日志。新增文件先审查，再逐项加入 .gitignore 的例外清单。仅将通过验收的快照提交并以 vX.Y.Z 标记；不得将临时工作区整体复制入库。未经单独授权不向远端发布。

发布前按[签名与来源核验](docs/release-proof.md)固定版本、提交和公钥指纹；同时复核[安全与隐私威胁模型](docs/security-privacy.md)。没有真实签名不得标为已签名。

## 复核 DSH 兼容性

以下清单用于公开发布评审。内部候选不打正式标签，不签署，不推送到公开仓库。

1. 当前候选的发布兼容核验范围仅为 Windows x64 / DSH `0.3.0-rc.4` / Node `24.22.3`。按[新版本接入步骤](docs/host-compatibility.md#接入新的-dsh-版本)保留最低、稳定及预发布的索引观察。其他目标不是本阶段的放行条件，也不宣称已支持；不改 `engines.dsh`，不用版本豁免。
2. 在隔离源码目录执行 `npm run check` 和 `node tools/compat/pack.mjs --rehearse --json`。合成结果只作回归证据。另获实装授权后，在上述环境对最终包实测安装、激活、精确原话来源、跨进程持久化、拒存、撤回、跨域隔离、设置、卸载重装及库完整性。保留管理通道安全关闭；浏览器页面和真实模型未核验，不算通过。
3. 独立评审核对最终公开源码提交、重建的同一包、真实隔离实装与正负控后，按下节固定脱敏回执，运行 `node tools/compat/cli.mjs --release-check --commit <候选提交> --artifact "候选包.tgz" --receipt "脱敏回执.json" --json`（提交从待推源码独立读取完整 SHA，不取自回执；包使用原始文件名）。只有退出 `0` 、`release.status` 为 `verified` 且 `release.commit` 等于待推提交，才通过本阶段兼容门禁。包字节有变化时重验，不修改旧回执。
4. 出现错误归属、越权、拒存后写入、撤回复活、泄露、未授权外发、误删、损坏、静默放宽安全检查或虚假通过时，否决该候选。按[升级失败处理](docs/host-compatibility.md#升级失败时)保留现场。不得用旧附件或其他平台的通过记录抵消失败。
5. 交接时写明候选提交、包摘要、证据日期、适用范围、失败与未测项、回退限制和后续验证。`releaseReady:true` 仅表示限定范围的兼容证据匹配，不代表脱敏复核、签名、远端分支确认或发布授权已完成。

### 兼容回执 v1

脱敏回执是一个 UTF-8 无 BOM JSON 对象，不包含原始日志、聊天、路径或账号。只使用以下字段：

| 字段 | 约束 |
| --- | --- |
| `schema`, `kind` | `1`, `isolated-host` |
| `plugin`, `range`, `commit`, `observed` | 与候选清单同版本和声明范围；最终公开候选的完整 Git SHA；实测日期 `YYYY-MM-DD` |
| `artifact` | `name` 为包原名，`bytes` 为实际字节数，`sha256` 为包的 SHA-256 小写十六进制 |
| `environment` | `dsh: "0.3.0-rc.4"`, `node: "24.22.3"`, `platform: "win32"`, `arch: "x64"` |
| `checks` | `install`, `activation`, `nativeSource`, `persistence`, `refusal`, `withdrawal`, `isolation`, `settings`, `reinstall`, `integrity` 均为 `pass`；`management` 为 `protected`；`browserUI`、`liveModel` 为 `unverified` |

复核人独立对照实测现场与制品来源，在可信**验证工具检出**的 `tools/compat/release-check.mjs` 中固定 `approvedReceiptSha256`（回执原始字节的 SHA-256）。未固定时拒绝，不从待验证文件、参数或环境变量接受预期摘要。验证工具检出与已冻结的候选源码分开，不为写入摘要改动已验候选。工具仅核对回执、可信摘要和包字节，不能自行证明实装确实执行过。 门禁只核对回执的实测环境；版本矩阵里「本次 Node」仍指运行检查工具的进程，两者不必相同。
