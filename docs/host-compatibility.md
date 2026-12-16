# 宿主兼容性、安装与制品证明

## 如何核对正式发布包

正式发布附件的 SHA-256 和该制品的验收范围以 [GitHub Release](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases) 为准。以下 Stage 1 是历史证据，不是对新版或重新打包制品的验收。

## 历史验证范围：Stage 1

**目前只确认 Stage 1 的这一份压缩包在 Windows 隔离 DSH 宿主中的加载及选定 Web UI 流程。** 包名 `dsh-standalone-memory-0.20.0.tgz`，大小 16,153,494 字节，SHA-256 `5f57db9feb3ba594b2a31cd265c20ac0ca02cdd870f50b72b98637ecf5ec52a7`。文件名和版本号相同但摘要不同的包，包括加入本页后重新打包的候选，不自动继承这些结果。

- **2026-12-08（UTC+08:00）Windows x64 / DSH Desktop CLI `0.2.2-rc.5` / Edge `158.0.4370.61`。** 同机对验收所用的 Desktop 可执行文件另作只读能力探测：Electron `44.7.0`，内置 Node `24.21.0`，`node:sqlite` 能打开内存库、SQLite `3.53.4` 能创建 FTS5 虚表。这是宿主能力探测，不是安装结果。
- 验收命令形态：`python accept_020.py --tar <同一份归档的路径> --sha256 <上述摘要>`。脚本核对归档摘要及包清单，直接将包文件解包到隔离 profile 的 `node_modules`，写入其 bundle 配置；用独立 `DSH_HOME` 启动回环宿主（`--profile webfixture --host 127.0.0.1 --port 0 --no-open`）。**没有经过 DSH 包管理安装命令，也没有验证 GUI 安装器、registry 信任检查或日用 profile。**
- `artifact.json` 记录包摘要与 fixture 摘要；`result.json` 记录通过。在 UI 确认 `v0.20.0`、语义模型能力说明；`health.json` 确认冷会话显示「尚无观察记录」，注入损坏的合成库后只报告可核实内容（不把工作区归档误报为开启，不显示库路径）。普通合成旧会话经明确选择、核验、确认后新增两条后导入记录；`ordinary-popup.json` 确认日志为 `text/plain`、无 `opener`，并明确标为非原话。没有测试云端请求、权重下载或模型质量。
- **未验证**该包的真实 DSH CLI 安装、升级、卸载、图形安装，以及其他 Windows 构建/架构、其他 DSH 版本、macOS、Linux、HarmonyOS PC / DSHM。早期 HarmonyOS PC 报告是 [0.19.3 起点的传输观察](<roadmap-0.20.md>)（Node `22.23.5`、内置 `fetch` 在缺 WASM 时失败，而 SQLite/FTS5 和 `node:https` 可用），不是此包的安装或 UI 证据。旧版本 Windows 安装记录也不移用到 `0.20.0`。

## 版本门槛与能力不是一回事

- [包清单](<../package.json#L118-L121>)声明 Node `>=22.13.0`、DSH `>=0.2.2-0 <0.3.0`（允许 `0.2.2` 的候选版进入该段），不是对区间内每个发行版或任意预发行版的承诺。用实际运行 DSH 插件的 Node 检查，不用 shell 的 `node --version` 替代 Desktop 内置 Node。不要为安装绕过版本限制或来源检查。
- 按功能探测：核心归档/搜索需 `node:sqlite` 的 `DatabaseSync` 和可用的 FTS5，以及插件数据目录的实际文件权限；宿主需能识别 bundle patch、启动插件入口、提供插件所用的 profile、会话、持久化、设置和工具接口。Web 设置页还需匹配的运行时、连接、设置客户端注入及服务端控制台通道。单独导入模块、看到版本清单、能打开设置页，不代表所有层面皆通过。
- [可选模型传输](<../transport.mjs#L1-L12>)走 `node:http` / `node:https`，不靠内置 `fetch` 或 WASM。此更改不保证不同宿主的 TLS、文件、模型推理或 Web UI 可用。内置检索可本地运行；已下载直接运行模型、回环 Ollama 及经同意使用的云端能力分别测，不以一个模式的结果替代另一个。本插件模型请求不读取系统代理环境变量。
- `dsh.capabilities` 是用途声明，不是权限沙箱，也不是零联网承诺。`--ignore-scripts` 抑制安装生命周期脚本；它不会阻止宿主随后加载插件代码。新工作区的归档默认可能在本机写入明文；见 [README](<../README.md>)、[快速使用](<QUICKSTART.md>) 和 [升级与维护](<../UPGRADE-CONSENT.md>)。

## 会话日志格式兼容（当前源码）

- 普通助手归档兼容完成原因 `"stop"` 和 DSH `0.2.2-rc.5` 的 `{ "kind": "stop" }`。仍须是原生模型回复、终止事件为正常结束，并与紧接的步骤结束及已完成的轮次匹配；工具调用、中断和不符合归档隐私规则的内容仍不收录。
- 按日回查复核较早的原话时，已知的原生「图片引用 + 一段文字」不会一概阻断结果：只检查附文是否触发撤回、拒存或其他隐私保护，不打开图片，不把附文或附件纳入归档，也不把它们当成检索授权。形态不明或附文未通过检查时仍不返回受影响的记录。
- 此项修复不自动补录旧会话或改写现有归档。源码仓库中的助手回复测试与混合消息测试覆盖了这两种格式，不代表本页上述旧制品包含此修复。

## 本地 npm 包如何安装到 DSH

这是一份 npm 格式的 tarball，不是 standalone MCP server，也不是 GitHub 自动生成的源码压缩包。[包清单](<../package.json>)无已声明的依赖、可选依赖或安装生命周期脚本，运行所需的随包资源由包内容提供。包本身可以相同，但每个平台的宿主、包管理器、文件权限和目录行为要实测。不要用 `npm install ./foo.tgz` 或 `npm install -g` 替代 DSH：前者装进普通 npm 项目，后者装到 npm 全局前缀，均不能证明 DSH profile 已注册或成功启动。可用 [npm 的包规格说明](https://docs.npmjs.com/cli/v11/using-npm/package-spec) 区分本地文件、URL 和 `name@version`（registry 查询）三者。

遵守 [仓库安装说明](<../README.md#L7-L33>)：先确认目标 profile 和是否允许 registry 访问，先说明默认本地明文归档；用发布方经独立可信渠道提供的 SHA-256 比对实际 `.tgz`，不匹配即停。自动生成的源码归档不是此安装制品。不要改归档选项、导入旧会话或重启运行中的宿主，除非所有者明确同意。

- **Windows PowerShell**：按 [README](<../README.md#L19-L33>) 使用 [安装脚本](<../install-local.ps1>)，显式传 `-ProfileName`、`-PackagePath`、`-Sha256`。必须离线时加 `-Offline`；不加时为缓存优先，须先获 registry 查询许可。脚本核验大小写无关的 SHA-256，调用 PATH 中的 DSH，列出包，**仍需把列出的版本与发行版本作比较**。脚本不重启宿主。这是现有安装路线，不是该摘要的安装结果。
- **Linux / macOS（命令语义，未执行）**：确认有对应宿主的 `dsh` 命令。GNU `sha256sum -- "$pkg"` 或 macOS `shasum -a 256 -- "$pkg"` 的第一列须与可信摘要完全一致，再执行下例。`pkg` 应为绝对路径，`profile` 应为已明确同意的目标；始终引用变量避免空格拆分。如果找不到 DSH，停止，不自动安装其他程序。

  ```sh
  # 已核对摘要，已设置 pkg 和 profile；仅演示必须离线的模式。
  dsh plugin --profile "$profile" add --offline --ignore-scripts "$pkg" &&
    dsh plugin --profile "$profile" list dsh-standalone-memory --depth 0
  ```

  只有明确允许 registry 访问时，才把 `--offline` 换成 `--prefer-offline`。在本机 Windows `0.2.2-rc.5`，`dsh plugin --profile desktop add --help` 转发为 pnpm `11.28.5` 的帮助，列出本地 tarball、`--offline`、`--prefer-offline` 和 `--ignore-scripts`；其他宿主先读当地 `--help`，不能假定都转发同样的参数。
- 两种模式都从本地文件装**本插件**。`--offline` 要求包管理所需内容可从本地/缓存取得；`--prefer-offline` 不重新检查已缓存数据的时效，但可为整份 profile 的依赖解析或校验向已配置的 registry 查询。`ERR_PNPM_NO_OFFLINE_META` 不能当作本插件依赖其他报错包的证据；不得静默改走在线。遇 `ERR_PNPM_TRUST_DOWNGRADE` 应停止核对来源，不关校验。离线安装模式不等同于运行期网络隔离；测试严格无外连时需要独立的网络限制或观测。
- 分开记录「包确切版本已安装」与「宿主加载/功能验证」；仅在获准重启后看 Settings → 原话记忆。不要用真实会话试装。

## 供应链：本地记录、签名与 registry 是三件事

| 路径 | 能说明什么 | 不能说明什么 / 前提 |
| --- | --- | --- |
| SHA-256 + 本地验收记录 | 比较实际 tarball 字节是否与记录一致，关联本次测试；推荐当前保留这种证据。 | 归档和摘要若来自同一被替换的渠道，就不能认证发布方。未签名的 JSON、Git commit SHA、`npm pack` 输出的 `integrity` 都不是外部证明。摘要应由可信渠道独立取得，也不要把源码标签的摘要误当包摘要。 |
| 独立签名或制品 attestation（不需 npm 发布） | 可对 tarball 或包含其摘要及版本的发布清单做维护者签名；或在 CI 生成 [GitHub artifact attestation](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)，把准确的 `.tgz` 字节与签名者/构建工作流关联。 | 维护者签名须独立固定可信公钥/指纹并维护轮换；它不自动证明构建流程。GitHub 方案有仓库可见性/计划限制，工作流需 `contents: read`、`id-token: write`、`attestations: write` 等适用权限；例如通过 `gh attestation verify "$pkg" --repo <owner/repo>` 验证，另按策略固定预期工作流、ref / commit，核对实际字节，而非只检查「有签名」。离线验证需预先取证明包和 [可信根](https://docs.github.com/en/enterprise-cloud@latest/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline)。 |
| npm registry provenance | 在支持的 registry 发布流程里，Sigstore provenance 关联发布包与源仓库/CI 构建，registry publish attestation 记录授权发布。 | 本地 `npm pack`、本地安装或把包附到 GitHub Release 均不会生成 npm 发布证明。npmjs.com 的 [provenance](https://docs.npmjs.com/generating-provenance-statements/) 要求匹配的公开 `repository`、公开包、受支持云 CI runner、OIDC（GitHub Actions 的 `id-token: write` 等）及支持版本的 npm（显式 `--provenance` 路径的文档下限为 npm CLI `9.5.0`）。若采用 [trusted publishing](https://docs.npmjs.com/trusted-publishers/)，先在 registry 配置授权发布者与准确的仓库/工作流（或相应 CI 项目），使用 npm CLI `>=11.5.1` 和 Node `>=22.14.0`；符合条件的 GitHub Actions / GitLab CI 发布自动生成 provenance，不要假定其他 CI、私有仓库或自托管 runner 也会生成。发布后验证实际 registry 版本及签名/证明，例如按 npm 文档在隔离消费项目用 `npm audit signatures`；它不是本地 `.tgz` 的离线验证器。 |

选择外部签名时，先把准确的包作为签名或证明对象；构建、验证、交付应传递同一份 `.tgz`。如果 CI 或 registry 重新打包，重算摘要、重做适用验收，不能沿用旧结果。签名不证明代码安全、可复现或兼容。本文没有安装、签名、发布或声称存在 registry 证明。

## 建议的本地证据和 smoke 矩阵

用版本化 JSON（UTF-8 无 BOM）与脱敏日志记录每次运行，放在包和源码树之外的本地 evidence 目录。建议字段：

| 字段 | 内容 |
| --- | --- |
| `schemaVersion`, `runId`, `startedAt`, `endedAt` | 唯一运行标识、带时区的 ISO 8601 时间。 |
| `artifact` | `name`、`version`、`file`（basename）、`sizeBytes`、`sha256`；可选 `integrity`、安全可公开的内容清单摘要。 |
| `source`, `build` | `repository`、`commit`、dirty 标记及源码快照摘要或 `null` / 未知原因；构建命令、工具版本、构建证据摘要。不要用当前 HEAD 冒充 dirty 包的完整来源。 |
| `environment` | `os`/build、`arch`、`shell`、DSH 发行渠道及精确版本、桌面 Electron/内置 Node（与打包 Node 分开）、SQLite/FTS5 探测值、Web 浏览器、实际 package manager 版本。 |
| `isolation`, `cases[]` | profile 类型、阶段、缓存状态、registry 许可/网络限制、合成 fixture 摘要；每例记录命令（参数脱敏）、预期、观察、退出码、`pass` / `fail` / `not-run` / `blocked`、证据相对路径及摘要。未测项不写成 `pass`。 |
| `attestation` | 无证明时为 `null`。若有：类型、subject digest、已核实签名者/工作流身份、预期身份策略、验证工具/版本及结果；不把本地记录标为签名。 |

不要收集或发布真实聊天、认证 token、绝对私人路径、原始凭据或日用 profile 状态。检查截图和日志的脱敏；可通过证据摘要和独立可信存放关联原始记录。建议按下列矩阵为每个目标环境（Windows Desktop、macOS、Linux、HarmonyOS PC / DSHM；不同 DSH 版本与架构分行记录）针对同一摘要逐项验收：

| 阶段 | 成功判据 | Stage 1 当前证据 |
| --- | --- | --- |
| 静态制品 | 核对摘要、文件清单、包版本和 BOM；检查 locale/入口/资产、链接或跨平台路径冲突、依赖及生命周期脚本。改变任何包字节后重跑。 | 验收脚本检查摘要、基本清单/入口与路径；不等同所有静态项。 |
| CLI 安装/识别 | 独立家目录及 profile 中安装同一包并列出精确版本；分别测全新 profile / 空缓存、自带基线依赖的 warm cache、离线缺缓存的可诊断失败、获准 cache-first。拒绝不匹配摘要/不兼容宿主，保留 trust 策略。 | 未运行。 |
| 宿主启动/UI | 用实际宿主探测 SQLite/FTS5，验证 bundle、Web 设置和服务端回执。记录 staging 与经正式安装后的激活为不同子项。 | 只通过上述 Windows staged 流程和同机能力探测。 |
| 合成功能 | 冷状态读数、损坏库安全回执、合成会话的显式导入及回读，另测跨工作区隔离、归档关停保留及模型传输各路（可选）；验证工具回执，不把模型表述当证据。 | 通过冷状态、损坏库、普通合成导入及日志；其余不据此宣布通过。 |
| 更新、卸载与机器差异 | 用独立 profile 和可丢弃 fixture 验证选项/数据不被重置、卸载后不再加载；空格/非 ASCII 路径、不同系统/架构、不同客户端及 GUI 安装方式分别留证。 | 未运行。 |
