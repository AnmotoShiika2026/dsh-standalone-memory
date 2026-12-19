# 原话记忆 · DeepSeek Harness

**[下载 1.1.0 安装包](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases/download/v1.1.0/dsh-standalone-memory-1.1.0.tgz)**　·　[SHA256SUMS](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases/download/v1.1.0/SHA256SUMS)　·　[发布说明](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases/tag/v1.1.0)　·　[五分钟上手](docs/QUICKSTART.md)　·　[模块开发指南](docs/modular-architecture.md)

在同一个 DSH 配置（profile）和工作目录里，按原词、日期或主题找回对话。你可以核对是谁说的、原句是什么，也可以单独保存项目约定，改口后再查来源。

> [!IMPORTANT]
> 新工作区默认会在本机**明文归档**符合条件的用户文本和已完成的助手可见答复。请先用虚构内容试用。要停止记录，请看[归档与删除](#归档与删除)。卸载插件不会清除已保存的数据。

## 先试一句话

安装并重启后，在同一工作目录中分三次发送下面的消息。

| 步骤 | 发送给助手 | 核对什么 |
|---|---|---|
| 1 · 查状态 | `查询本工作区对话归档状态` | 确认回执中的工作区和 `enabled`。如果你之前主动关闭了归档，可以保持关闭，跳过后续示例。 |
| 2 · 留一句原话 | `我的雾灯盒放在杉木柜第二层。` | 等这一轮对话结束，再重启并打开原会话。 |
| 3 · 问一个细节 | `我的雾灯盒放在哪儿？` | 查看 `stm_recall_context` 的工具结果，核对原句、用户角色和来源事件。 |

这条示例在 Windows 的独立 headless 配置中通过了跨进程测试。模型可能直接从上下文回答。只有工具回执能确认本轮调用了插件。物品后来有没有移动，还需要更新的证据。

## 安装与升级

下载发布页中单独列出的 `.tgz` 和 `SHA256SUMS`，不要使用 GitHub 自动生成的 `Source code` 压缩包安装。升级前请先查看[旧资料和回退说明](UPGRADE-CONSENT.md)。

### Windows PowerShell

把 `$pkg` 改成实际下载路径，把 `$profileName` 改成目标配置名。以下命令先校验 1.1.0 安装包，再离线安装并列出版本。校验值也列在发布页的 `SHA256SUMS`；校验和不是数字签名。

```powershell
$pkg = Join-Path $HOME 'Downloads\dsh-standalone-memory-1.1.0.tgz'
$profileName = 'desktop'
$expected = '507DE02DDDBF10D87A4F80933F10D9E807765B568CCE751A5BEC8E172D1609CF'
if ((Get-FileHash -LiteralPath $pkg -Algorithm SHA256 -ErrorAction Stop).Hash -ne $expected) { throw '安装包校验失败' }
dsh --version
if ($LASTEXITCODE -ne 0) { throw '请先检查 DSH 命令' }
dsh plugin --profile $profileName add --offline --ignore-scripts "$pkg"
if ($LASTEXITCODE -ne 0) { throw '安装失败，请检查报错' }
dsh plugin --profile $profileName list dsh-standalone-memory --depth 0
```

看到 `dsh-standalone-memory@1.1.0` 后，退出并重新打开对应的 DSH 实例。单独发送 `查询本工作区对话归档状态` 验证插件已激活。包出现在列表里不代表已激活。

<details>
<summary>让 AI 协助安装、使用安装脚本或处理离线缓存不足</summary>

> 请用我提供的本地发行包和发布方公布的 SHA-256，把原话记忆安装到 DSH 的 desktop profile。先说明归档默认行为，核对安装包哈希，安装后验证版本；先确认安装过程是否允许向 registry 查询，不要导入旧聊天或自动重启。

仓库提供 [Windows 安装脚本](install-local.ps1)。传入 `-ProfileName`、`-PackagePath` 和 `-Sha256`，如需全程离线请加 `-Offline`。脚本不会自动重启 DSH。

遇到 `ERR_PNPM_NO_OFFLINE_META` 时，当前配置的依赖校验可能缺少缓存。仅在允许访问已配置的 registry 时，才将命令中的 `--offline` 换成 `--prefer-offline`。遇到 `ERR_PNPM_TRUST_DOWNGRADE` 请先核对来源，保留供应链检查。

</details>

## 怎么查到想要的原话

| 想查什么 | 可以这样问 | 范围 |
|---|---|---|
| 以前提到的词 | `请贴出本工作区里我提到琥珀灯的原话。` | 查有许可的用户原句。 |
| 某一天的对话 | `回查本工作区 2026-12-16 的助手聊天记录` | 换成写入时宿主的本地日期。把“助手”换成“用户”可查另一方。 |
| 项目约定 | `请记住：这个项目的插画交付用 PNG。` | 保存后再问 `查一下这个项目的插画交付约定，给我看保存的原话。` |
| 只记得大意 | `请在本项目语义检索：插画导出格式` | 搜索精选记忆中的相关引文。 |

自然追问没有触发工具，或结果为空，都不能证明你没说过。尝试补充工作区、说话人、日期或原词。角色扮演时尤其要核对台词归属。旧偏好已经更改时，先查更正记录，再决定沿用哪一项。

[日常细节回忆](docs/everyday-memory.md) · [按主题浏览](docs/TOPIC-BROWSE.md) · [分角色回查示例](docs/QUICKSTART.md)

## 设置与资料管理

1.1.0 在 RC4 上会对无法核验的所有者身份关闭管理通道。下表说明各页用途，并不表示对应页面已在本版本实测。面板不可用时，按[离线排查步骤](docs/host-compatibility.md#无面板时)核对独立解包副本。

打开 **设置 → 原话记忆**。主页显示面板版本。修改常规设置后，点击「保存更改」，确认「已保存并读回」，再重启对应的 DSH 实例。若读回失败，请先重新读取。

| 页面 | 用途 |
|---|---|
| 常规设置 | 分别控制归档、自动精选、自动召回和历史回查。 |
| 语义模型选择 | 使用内置离线词向量，或选择本机模型、Ollama、云端向量服务。 |
| 导入旧对话 | 按工作区选中会话，点击「核验所选」，再确认导入。默认不会补录安装前的聊天。 |
| 会话记忆隔离 | 选择工作区或会话，核对保存回执，控制哪些记忆能在同一工作区共享。 |
| 查询及其他 | 浏览精选记忆、修改摘要和关键词、查看历史记录及归档状态。 |

<details>
<summary>导入、隔离和归档健康计数有什么区别？</summary>

浏览或勾选不会导入正文。目录缓存只用于浏览，不保留聊天正文、勾选和操作资格。同名工作区请核对完整路径。明确确认后补入的内容标为「后导入」，不会自动成为偏好、获得查询权限或重新执行历史指令。遇到「无新增」请查看[导入结果与兼容边界](docs/import-compatibility.md)。

开启单会话隔离时，可核实属于该会话的旧共享记录也会转入私域。取消时，这些记录会转回同一工作区的共享范围。身份冲突时以保存回执为准。已有全局隔离不会因升级而解除。

健康计数只反映本次宿主运行期间观察到的事件，重启或重新加载后可能归零。请分别核对保存的配置、工作区开关和实际工具回执。

</details>

<details>
<summary>语义检索怎样选模型？哪些内容会发送到云端？</summary>

不配置向量模型时，插件使用随包的小型词向量，完全离线。要改用自选模型，打开「语义模型选择」，选择本机直接运行、本机 Ollama 或云端服务。设置影响**语义检索**，不会把按日期回查改成相似度搜索，也不会自动导入或上传整个聊天档案。

- **本地直接运行**：中文聊天优先选中文模型。在面板里选中模型，点一次下载并启用。插件校验模型文件后会自动保存配置，不必再点保存；已安装的模型可直接启用，下载失败不会切换模型。之后可断网检索，不需要 Ollama、Python 或另起服务。旧英文模型继续可选；升级不会替换你保存的选择。
- **本机 Ollama**：已有 Ollama 服务时，可选用本机安装的向量模型。中文或中英混合聊天可以从 `bge-m3` 开始。检索连接 `127.0.0.1:11434`；不支持远端服务、云代理模型或普通对话模型。查询不会自动下载权重，下载须另行确认。
- **云端**：填写兼容 OpenAI Embeddings 的 HTTPS 服务地址和模型名，按面板提示提供凭据，并确认同意向该服务发送本次查询及权限范围内用于排序的候选文本。只用自己信任的服务；服务商可能保留请求或按量收费。不开启就不发送。

已下载的直接运行模型可以断网检索。插件的可选模型请求不读取系统代理环境变量。选定的模型不可用时，修复配置或主动切回内置词向量，插件不会静默更换模型。

| 中文检索模型 | 选择依据 |
|---|---|
| [BPEmb 中文](https://bpemb.h-its.org/zh/) | 中文维基百科子词向量。轻量版（1 万子词、50 维，约 2.0 MB）和扩词版（5 万子词、100 维，约 19.6 MB）均可在普通 CPU 上查日常话题。对否定、先后关系、角色归属不能只看相似度。上游数据署名 Heinzerling & Strube，[CC BY 4.0](https://doi.org/10.11588/DATA/V9CXPR)。 |
| [Qwen3-Embedding 0.6B](https://ollama.com/library/qwen3-embedding:0.6b) | 约 639 MB；想从较小的 Ollama 向量模型开始，可先试这一款。 |
| [BGE-M3](https://ollama.com/library/bge-m3) | 约 1.2 GB；适合中文及中英混合检索，插件使用其稠密向量。 |
| [Qwen3-Embedding 4B](https://ollama.com/library/qwen3-embedding:4b) | 约 2.5 GB；资源较充足、希望比较复杂改写时可选。没有在本机测出它优于小模型；请用自己的问法比较。 |

表中容量是下载量，不是运行内存要求。仅选择预设不会下载、保存或改变当前模型。

</details>

## 归档与删除

普通归档不保存推理、工具调用或未完成的输出。即使检索在本机完成，交给对话模型的原文仍受 DSH 和模型服务的数据政策约束。

- **暂停当前工作区归档**。单独发送 `关闭本工作区对话归档`，再查询状态并确认 `enabled:false`。关闭期间不会补录。需要恢复时发送 `开启本工作区对话归档`。
- **分别关闭功能**。插件配置中的 `conversationArchive: false`、`autoCapture: false`、`autoRecall: false`、`historyLookup: false` 分别控制归档、自动精选、自动召回和历史回查。停用历史回查也会影响依赖它的入口。
- **删除指定记忆**。将 `删除记忆 <ID>` 中的占位符换成保存回执里的真实 ID，单独发送。也可用 `把包含「蓝色剧本」的那条记忆删除` 指明独特片段。只有返回 `deleted:true` 才算成功。目标不唯一时请先核对原文。
- **私密记录**。Windows 上，命中识别规则的内容需逐条确认加密保存。未命中的私人信息仍可能进入普通明文归档。请勿发送真实凭证。详见[私密库、DPAPI 与清理](docs/private-memory.md)。

关闭归档会保留已有资料。删除插件记录不会清除 DSH 自身的会话日志、系统备份或 SQLite 残留。

## 模块与维护入口

插件由 Node.js 运行，使用 JavaScript 直接接入 DSH 的工具、会话事件和设置接口。安装使用无需 Java 或 Python。仓库里的 Python 脚本用于部分测试和验收。

| 要调整的功能 | 从这里开始 |
|---|---|
| 模块注册、依赖、启动和清理 | [内置清单](modules/catalog.mjs) · [装配与生命周期](modules/runtime.mjs) |
| 自动精选与召回排序 | [精选](modules/capture.cjs) · [召回](modules/recall.cjs) · [公共准入](modules/admission.cjs) |
| 保存与核验 | [手动保存](modules/manual.mjs) · [原话来源](modules/quotes.mjs) · [存储服务](modules/store.mjs) |

新增常规功能时，声明接口版本和依赖，登记模块，补充打包清单与测试。可选功能各自处理注册失败，卸载后旧回调停止受理新请求。模块通过完整插件包升级，当前不支持热插拔。提醒与出席试验默认关闭。

**[阅读模块开发指南，运行替换和回退示例](docs/modular-architecture.md)**

## 已发布的 1.1.0：实测范围

Windows x64、DSH `0.3.0-rc.4`、Node `24.22.3`。隔离实装使用合成对话，核验安装与激活、原话来源、跨进程持久化、拒存、撤回、工作区与配置隔离、设置持久化和卸载重装。

离线源码检查 461 项通过。管理通道保持安全关闭；浏览器界面、真实模型、其他宿主版本和平台未验证。详见[发布说明](https://github.com/AnmotoShiika2026/dsh-standalone-memory/releases/tag/v1.1.0)和[宿主兼容边界](docs/host-compatibility.md)。
