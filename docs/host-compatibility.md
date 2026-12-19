# 宿主兼容性、安装与制品证明

## 如何核对正式发布包

正式发布附件的 SHA-256 和该制品的验收范围以 [GitHub Release](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases) 为准。以下 Stage 1 是历史证据，不是对新版或重新打包制品的验收。

## 1.0.0 验证环境

Windows 上的源码回归使用 Node 24.21.0。另用 Node 24.22.3 和 DSH 0.3.0-rc.3 在独立 headless profile 安装 [发布附件](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases/tag/v1.0.0)，SHA-256 `D65C7413F13C9B7C40DB4BE4864DEE6A94D34F49D6B3BE1C8125FFF2F143A148`。脚本模型配合合成消息验证写入、跨进程召回、回读、卸载和重装。此记录限同一制品和环境，未覆盖桌面 UI、自然对话质量或后续候选。

该版本宿主的 `dsh-app-boot` 用 `semver.satisfies` 并设置 `includePrerelease: true`。因此 `>=0.2.2-0 <0.3.0` 包含 `0.3.0-rc.3`，排除正式版 `0.3.0`。独立运行 semver 时要使用相同选项。

当前偏好投影在默认路径超过 512 条历史许可时会放弃判断，可能没有提示或只返回空列表。空列表不能证明用户没有说过相关内容。分页全量参照仅供内部试验。

## 历史验证范围：Stage 1

**目前只确认 Stage 1 的这一份压缩包在 Windows 隔离 DSH 宿主中的加载及选定 Web UI 流程。** 包名 `dsh-standalone-memory-0.20.0.tgz`，大小 16,153,494 字节，SHA-256 `5f57db9feb3ba594b2a31cd265c20ac0ca02cdd870f50b72b98637ecf5ec52a7`。文件名和版本号相同但摘要不同的包，包括加入本页后重新打包的候选，不自动继承这些结果。

- **2026-12-08（UTC+08:00）Windows x64 / DSH Desktop CLI `0.2.2-rc.5` / Edge `158.0.4370.61`。** 同机对验收所用的 Desktop 可执行文件另作只读能力探测：Electron `44.7.0`，内置 Node `24.21.0`，`node:sqlite` 能打开内存库、SQLite `3.53.4` 能创建 FTS5 虚表。这是宿主能力探测，不是安装结果。
- 验收命令形态：`python accept_020.py --tar <同一份归档的路径> --sha256 <上述摘要>`。脚本核对归档摘要及包清单，直接将包文件解包到隔离 profile 的 `node_modules`，写入其 bundle 配置；用独立 `DSH_HOME` 启动回环宿主（`--profile webfixture --host 127.0.0.1 --port 0 --no-open`）。**没有经过 DSH 包管理安装命令，也没有验证 GUI 安装器、registry 信任检查或日用 profile。**
- `artifact.json` 记录包摘要与 fixture 摘要；`result.json` 记录通过。在 UI 确认 `v0.20.0`、语义模型能力说明；`health.json` 确认冷会话显示「尚无观察记录」，注入损坏的合成库后只报告可核实内容（不把工作区归档误报为开启，不显示库路径）。普通合成旧会话经明确选择、核验、确认后新增两条后导入记录；`ordinary-popup.json` 确认日志为 `text/plain`、无 `opener`，并明确标为非原话。没有测试云端请求、权重下载或模型质量。
- **未验证**该包的真实 DSH CLI 安装、升级、卸载、图形安装，以及其他 Windows 构建/架构、其他 DSH 版本、macOS、Linux、HarmonyOS PC / DSHM。早期 HarmonyOS PC 报告是 [0.19.3 起点的传输观察](<roadmap-0.20.md>)（Node `22.23.5`、内置 `fetch` 在缺 WASM 时失败，而 SQLite/FTS5 和 `node:https` 可用），不是此包的安装或 UI 证据。旧版本 Windows 安装记录也不移用到 `0.20.0`。

## 版本门槛与能力不是一回事

- [包清单](<../package.json#L134-L137>)声明 Node `>=22.13.0`、DSH `>=0.2.2-0 <0.3.0`（允许 `0.2.2` 的候选版进入该段），不是对区间内每个发行版或任意预发行版的承诺。用实际运行 DSH 插件的 Node 检查，不用 shell 的 `node --version` 替代 Desktop 内置 Node。不要为安装绕过版本限制或来源检查。
- 按功能探测：核心归档/搜索需 `node:sqlite` 的 `DatabaseSync` 和可用的 FTS5，以及插件数据目录的实际文件权限；宿主需能识别 bundle patch、启动插件入口、提供插件所用的 profile、会话、持久化、设置和工具接口。Web 设置页还需匹配的运行时、连接、设置客户端注入及服务端控制台通道。单独导入模块、看到版本清单、能打开设置页，不代表所有层面皆通过。
- [可选模型传输](<../modules/vectors/transport.mjs#L1-L12>)走 `node:http` / `node:https`，不靠内置 `fetch` 或 WASM。此更改不保证不同宿主的 TLS、文件、模型推理或 Web UI 可用。内置检索可本地运行；已下载直接运行模型、回环 Ollama 及经同意使用的云端能力分别测，不以一个模式的结果替代另一个。本插件模型请求不读取系统代理环境变量。
- `dsh.capabilities` 是用途声明，不是权限沙箱，也不是零联网承诺。`--ignore-scripts` 抑制安装生命周期脚本；它不会阻止宿主随后加载插件代码。新工作区的归档默认可能在本机写入明文；见 [README](<../README.md>)、[快速使用](<QUICKSTART.md>) 和 [升级与维护](<../UPGRADE-CONSENT.md>)。

当前开发候选的[依赖与降级边界](<host-contract-matrix.md>)仅为源码及合成验证，不替代上述制品记录。

## 接入新的 DSH 版本

在维护源码目录按以下顺序复核。插件代码、制品字节或宿主版本变化后，重新验证受影响的组合。

1. **固定目标。** 按下节核对公开索引、发行说明、目标的 Node 要求和加载器的版本匹配规则。记录观察日期、平台、宿主版本、插件提交与制品摘要。缺失的稳定版保留为空，不用 RC 顶替。声明不匹配时停止装载，单独评审范围，不做豁免。
2. **定位差异。** 从[宿主依赖矩阵](host-contract-matrix.md)找到调用方、失败影响和测试。区分公开契约、特定版本的行为观察和插件内部约定。先用合成事件或服务复现差异，保留旧输入作正控。不要从真实对话提取夹具。
3. **调整适配器。** 优先在 `modules/host/` 处理差异。浏览器连接由 `client.js` 桥接。按实测能力选择实现，不按版本复制业务模块。若新行为无法无损映射，先更新内部契约及所有调用方，再切换实现。不得向业务模块透传宿主上下文、连接或数据库。
4. **验证拒绝路径。** 用相同样本和预算复跑下表。先按 `--changed` 查建议，再运行相应专项和 `npm run check`。查明每次失败、取消和跳过的原因。复测受影响的启动、热路径、开库、资源占用、提示前缀、缓存和诊断成本。未测项不声称性能不变。
5. **按包复验。** 按本页的合成演练步骤检查解包后的代码。另获授权后，才在限定目标的独立环境验证真实加载器和行为。按文末矩阵留证。只把相同制品摘要、平台和宿主版本的实测结果写入对应轨道。

| 变化位置 | 先检查的反例 | 失败时的处理 |
|---|---|---|
| 生命周期、事件、工具和提示 | 半注册、重复或乱序事件、卸载期间回调、取消后异步返回 | 撤销失效实例的入口。旧回调不得再交付数据。 |
| 消息、历史、授权和域 | 同 ID 换正文或来源、派生会话、读取期间换域、撤回、服务超时 | 保护受影响的路径。不得把不可用当作空历史，不得改用旧帧或扩大查询范围。 |
| 设置、面板和可选服务 | 保存后读回不一致、回环或所有者失效、服务替换 | 拒绝交付或报告结果不确定。可选功能失效时只保留独立验证的路径。 |
| SQLite、存储和索引 | 陌生格式、同名异构、残缺、并发写锁、迁移中断、旧快照缺少后续撤回 | 停止相关读写，区分代码回退和数据恢复。 |

### 升级失败时

先停止故障路径和旧写者。保留原目录、主库、侧库和日志，不删除 WAL 或 SHM。按本页兼容诊断区分加载器拒绝、能力缺失和存储保护。不要把原始日志或副本发给模型。

- **仅回退代码。** 先核对原制品来源和目标宿主范围。在独立合成环境验证旧代码能识别现有格式和权限语义。没有写入兼容证据时，不要让旧程序连接现库。较早的二进制可能没有版本门控。
- **涉及数据。** 按[结构准入规则](schema-gate.md)分别核对主库与侧库。获得备份授权后才能按[独立备份与演练](storage-inventory.md)操作。`verified` 不覆盖整个 profile。`rolled-back` 仅表示内存事务已撤销。两者都不能恢复召回。
- **恢复前。** 逐域重证原话身份、拒存、撤回、遗忘、隔离切换及最新授权。缺少连续证据时保持隔离，禁止覆盖现库或重建可召回索引。记录失败阶段和仍关闭的功能。

## 开发候选：三轨离线预检

2026-12-18 读取 [npm 发布标签](https://registry.npmjs.org/-/package/@deepseek-ai%2fdsh/dist-tags) 与 [jsDelivr 版本索引](https://data.jsdelivr.com/v1/package/npm/@deepseek-ai/dsh)，另核对两个选中版本的 npm 元数据。索引有 55 条，`latest`、`next` 均指向 RC，不等于稳定版。索引可能滞后；以下是当日观察，不是实时承诺。

| 目标轨 | 已发布候选 | 插件声明允许 | 该宿主要求的 Node | 本次命令行 Node 24.21.0 |
|---|---|---|---|---|
| 最低 | [0.2.2-alpha.2](https://registry.npmjs.org/@deepseek-ai%2fdsh/0.2.2-alpha.2) | 是 | `>=24.9.0` | 满足版本要求 |
| 最新稳定 | 索引未见 | 未知 | 未知 | 不判定 |
| 最新预发布 | [0.3.0-rc.4](https://registry.npmjs.org/@deepseek-ai%2fdsh/0.3.0-rc.4) | 是 | `^24.22.3 || >=26.13.1` | **不满足** |

最低轨指索引中按当前范围（含预发布）可进入的最低版本，不是最低实测支持版。稳定轨和预发布轨分别取索引最高版本，先选版本再判断声明，不用较低版本遮盖越界。上表比较历史离线预检所用 Node 与各 CLI 包的要求；不推断 Desktop 的内置环境。

本阶段发布兼容核验限 Windows x64 / Node `24.22.3` / DSH `0.3.0-rc.4`，覆盖隔离的无界面会话和本机 Web 设置接口。最低轨、稳定轨、其他版本、平台和生产负载不在本阶段放行范围，保留未测状态。拒存、撤回、跨域读回和卸载重装的结果绑定当时的实测制品；重包须按摘要重验。设置读写不证明管理通道或浏览器页面通过；管理诊断遇到未核验的所有者身份时保持关闭。

仅在维护源码目录执行；发行包不含维护工具。

```shell
npm run compat
node tools/compat/cli.mjs --json
node tools/compat/cli.mjs --changed modules/host/events.mjs --changed modules/storage/format-guard.cjs
node tools/compat/cli.mjs --release-check --json
```

- 不联网、不读配置或对话、不启动宿主、不安装或执行建议测试。普通预检退出 `0` 只表示报告生成且索引已复核；`--release-check` 则只接受同一最终包的独立审核 RC4 回执，一起提供 `--commit`（从待推源码独立读取的完整提交 SHA）、`--artifact` 和 `--receipt`。退出 `1` 表示索引待复核或发布证据未通过，`2` 表示参数或清单无效。PowerShell 包装脚本须透传 `$LASTEXITCODE`。兼容门禁通过不等于制品签名或发布授权。
- `--changed` 只接受单个使用 `/` 的仓库相对路径，可重复。路径必须同时列入包清单和已复核的选测映射，才能按组取并集。影响数据根、工作区路由或存储格式的映射同时推荐宿主与存储两组测试。无参数，或任一路径未登记（包括刚加入清单但未复核的模块），则推荐整个 `check` 集合。建议不能替代 `npm run check` 或受影响的其他回归。
- 手工复核时从上述来源更新 `tools/compat/versions.json`，保留日期、来源、完整版本集、标签及对应 Node 要求。不得执行返回的内容。核对版本和升级说明，先跑预检查看变化；只有复核版本选择、支持范围、Node 解释与负控后才更新 `tools/compat/matrix.mjs` 的 `reviewed` 和基线测试。指纹为版本列表按默认字符串排序后、其余字段保持原序、`JSON.stringify` 的 UTF-8 SHA-256，不是真实性签名。
- 解析器只支持现有声明及明确列出的 Node 范围；构建后缀、新范围或标签结构需人工适配。真实安装、宿主执行、下载及云端工作流仍须单独授权；按制品摘要、精确宿主和平台隔离记录，未测或版本不存在保持未知。

## 开发候选：按包字节验证合成行为

在受信的候选源码目录运行 `npm run compat:pack`；机器输出用 `node tools/compat/pack.mjs --json`。与上面的只读版本预检不同，此命令会实际运行本地插件代码。需本机 Node、npm 和 tar，不接收归档、宿主路径、配置、命令或目标版本参数。

1. 在源码目录下新建独占临时目录，隔离 HOME、DSH_HOME、缓存、临时文件和合成工作区；`npm pack --offline --ignore-scripts --json` 后校验包名、版本、大小、npm 返回的完整性摘要及解包入口。仅打包当前目录，不下载或安装。
2. 第一个 Node 进程在解包入口使用合成宿主，检查设置注册、保存、精确来源回读和卸载后的旧工具。第二个进程重开同一个合成库，使用夹具保留的原生事件而不重新发出旧写入，验证原文和偏好召回。相同来源和 ID 在另一 profile 或工作区不能取得该记忆。另在独立工作区检查拒存和撤回。
3. 仅两阶段回执均符合预期且清理完成后返回 0。失败返回 1 和固定阶段，参数错误返回 2。不转发子进程输出。异常终止可能留下 `.compat-pack-*` 临时目录，须人工核实归属，勿批量清理。

`packed-synthetic` 绑定临时压缩包 SHA-256、字节数、插件版本及测试 Node/平台。包和夹具在正常退出前清理；同名或同版本重打包须重核摘要。此检查信任本地源码、工具链及文件系统，不是沙箱、制品签名或来源证明。`dsh`、`installed`、`active` 均为 `null`，`releaseReady` 始终为 `false`；不填充任何宿主轨道，也不覆盖真实加载器、宿主重装、桌面 UI 或模型表现。

### 离线演练三轨目录和重新解包

在同一候选目录运行 `node tools/compat/pack.mjs --rehearse`，或加 `--json`。只需要上述本地工具链；不接受可执行路径、宿主、目录、压缩包或外部回执。清单指纹待重审时在打包前拒绝。与 `--release-check` 用途不同，成功仅表示这台机器上的**合成演练**通过。

- 一次打包，按 `minimum`、`stable`、`prerelease` 三个固定槽位顺序演练。每个槽位使用独立的家目录、临时目录、配置、缓存、DSH_HOME、工作区和合成历史。即使某轨的目标没有发布、声明不允许或本机 Node 不合适，仍能测试隔离工具；不会寻找或运行该目标。
- 每槽位两次从同一份已核摘要的内存字节解包到不同新目录，分别核对入口、版本和 engines。在不同进程中先保存并卸载，再从第二份入口重开同一槽位的数据，不能回退到第一份代码或工作树。历史和两次回执都核对本次随机标识，阶段、检查项和顺序必须吻合。此标识只防误用旧回执，不能证明来源可信。
- `isolated-rehearsal` 报告的 `artifact` 只绑定 `drills` 的合成结果；`tracks` 描述目标，内层 `artifact`、`installed`、`active` 均为 `null`，`behavior`、`capabilities` 仍未验证，不能用 `drills` 填充。重解包不是安装、卸载重装或数据迁移。失败无部分成功报告，退出码同上。
- 真实实装须另获授权，按限定范围重核当前版本、独立环境及制品摘要。不要把自动演练目录当作真实 profile，或在当前宿主上切换版本。

## 兼容诊断（开发候选）

在插件设置首页手动发起宿主兼容检查。只有本机所有者控制台可读；没有模型工具、后台定时探测或自动上报。只报告本实例已发生的注册和操作，不选会话、不枚举目录、不打开库、不访问历史。检查入口本身仍需宿主活动及浏览器所有者校验。

- **完整**仅表示当前已观察的运行链没有报告故障；未用过的能力保持未验证。**降级**表示已观察到可选模块或控制台故障；独立能力仍按各自规则工作。
- **保护**表示冷读服务或工作区存储操作曾失败，不能将不可用解释为查无。**停止**表示核心未就绪或已撤权，此时可能连面板本身都无法访问。保护优先于降级，停止优先于保护。模式只是故障记录，不授予权限或绕过业务复核。
- 同一实例跨工作区只汇总固定分类，其他路径成功不能抹掉失败。持久化仅记录服务/方法获取失败和实际调用结果，不证明句柄内容可信；存储覆盖 profile 绑定、`storeServices` 路由拒绝与开库，不能代表全部数据库或每条业务分支。看到身份拒绝须先核对启动 profile、数据根和会话是否已被替换，不得换库重试或复制数据绕过。合法空结果不是故障。
- 冷读故障先查服务身份是否稳定、非空 `stat` 是否以自有数据字段报告 `formatStatus: "current"`。缺字段也不按旧格式猜测；列表只供目录筛选，不证明正文可读。核对宿主变更后，用合成会话复跑适配器、能力及模块宿主契约测试，再做独立宿主验证。不要延长预算或改写原日志来消除告警。
- 插件版本、DSH 允许范围和支持的存储代数来自构建约束，不代表当前数据库代数、实际 DSH 版本或宿主行为验证通过。Node、SQLite 版本只取插件运行进程可提供的值。

### 无面板时

先查看加载器给出的版本拒绝、固定宿主错误码和清理告警。若有已核来源的本地候选包，在**独立解包根目录**运行 `node --no-warnings diagnose.mjs`，自动化可加 `--json`。不接受 profile、路径或会话参数。无需启动 DSH、安装依赖或连接网络；不要在未核来源的包里运行脚本。

- 退出 0 只说明随包清单与诊断声明相符、本次命令的 Node 满足插件下限且内置 SQLite 的 `DatabaseSync` 接口可加载。没有打开库，也不证明实际读写、签名、包完整性或 DSH 兼容。退出 1 表示预检失败，先核对本地包和 Node 构建；退出 2 表示参数错误。若启动器在执行脚本前就失败，不会有这份报告。
- 诊断内部契约 v1 与适配器 `dsh-v1` 分开标识。离线结果固定 `scope: offline`、`mode: null`、`dsh: null`，九类宿主能力和实际行为均未核验。不能用本次 Node 的版本代替宿主进程版本，也不能从命令行读取所有者面板的实例状态。
- 若面板可用，按报告中的故障建议排查核心注册、可选功能、冷读或存储。身份、授权、隔离或格式不明时保持对应路径关闭；不降级数据库、不复制真实历史排障。维护者另可在隔离源码目录运行 `npm run check`；这不是实例检查。

## 会话日志格式兼容（当前源码）

- 如果出现 `event unsupported`，当前插件实例已停止，不能用旧工具或提示继续。先在合成会话里按订阅和会话对象核对已知事件的序号是否严格递增；跳号允许，重复、回退或重入同一事件均阻断。新实例不会继承这个计数。不要把真实消息写入诊断或直接重放生产日志。
- 检查消息、来源和原生事件关键字段是否为独立数据属性，列表是否为普通稠密数组。不要用 getter 记录数据读取；合成追踪器分开记录 `eventAt`、`data` 描述符检查和文本提取。手动保存须对照同一位置换 ID、时间、正文或来源以及后续撤回的反例。不能靠放宽来源判定恢复可用性。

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

候选已提供[维护者离线签名与来源声明](release-proof.md)流程，外部信任根须独立固定。相关的[安全与隐私威胁模型](security-privacy.md)说明了保护边界。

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
