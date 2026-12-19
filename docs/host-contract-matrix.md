# 宿主依赖矩阵（K0 工作基线，非兼容声明）

2026-12-18 · 基线起点 `a380019`。以符号定位，行号可能随迭代变化。版本声明、服务存在、行为测试、实装激活和模型效果是不同证据。RC4 候选实装补充见文末。

## 公开声明

| 依赖与位置 | 用途 / 失效影响 | 降级、收口与证据 |
|---|---|---|
| `index.mjs:7-13`、`package.json:134-137` | 装载阻断：sessions、tools、systemPrompt、settings；Node >=22.13.0、DSH >=0.2.2-0 <0.3.0 | 不能用运行时探测绕过加载器。正式 0.3.0 不满足；预发布须结合加载器选项实测。未扩大声明。 |
| `package.json:157-163`、`client.js:644-689` | 独立浏览器桥接：设置和 RPC 派发时只接受布尔真回环，交付时还要求同一连接对象。新包装对象会拒交付。 | `tests/vector-panel.test.mjs`、`tests/health-console.test.mjs` 只覆盖组件与合成请求，不证明真实客户端协议。 |

## 有行为证据，仍须逐宿主复验

| 接口、位置及关键度 | 当前边界与降级 | 合成证据 / 缺口 |
|---|---|---|
| 生命周期 `modules/catalog.mjs:81-155,184-247`、`modules/host/host-adapter.mjs:79-123`（阻断） | 同一上下文先占位，配置前检查 effect 和活动态；必须同步挂载清理。未提供 isActive 的旧接口依赖 effect；曾可用后消失或检查期间卸载均阻断。 | `tests/modular-host-contract.test.mjs`：重复启动、回滚、卸载重入、失效模块隔离。真实宿主启动时活动态和卸载顺序待验。 |
| 事件 `modules/host/events.mjs:6-117`（阻断） | 活动态先于载荷检查；领取和预步骤检查消息关键字段，拒绝带访问器的消息列表。根和特性分别持有订阅，注销前先本地撤权。未知类型不派发，已识别类型按订阅、会话对象分别跟踪最高序号，先登记再派发，允许跳号；非法、重复或倒序会关闭当前插件实例（非宿主）。 | `tests/host-events.test.mjs`、模块契约测试：外形、回放、重入、半注册、清理失败和保留回调；未证明无注销函数时宿主会释放引用，未覆盖全部序列、时间及嵌套字段。 |
| 来源 `modules/host/native-user.mjs:5-89`、`modules/archive/archive-host.mjs:43-59`、`modules/recall/auto-recall-host.mjs:51-59`（授权阻断） | 原话正向证明须原生 append。事件、消息和来源关键字段须为普通自有数据，消息 ID 为有效 UTF-16 且不超过 512 码元。作为来源时，出现的序号与时间须为非负安全整数。非原生人类消息不能被过滤出撤销路径；来源不明拒绝旧证明或消费帧。 | `tests/host-adapter.test.mjs`、`tests/current-preference-host.test.mjs` 正负对照。其余业务事件、角色与时间判断未全部收口。 |
| 会话 `modules/host/host-adapter.mjs:15-20,194-206`（授权阻断） | 已加载对象引用相同才承认；视图方法保留接收者，所有权须布尔值。仅获取事件不要求 surface。`modules/quotes.mjs:8-25,47-84` 保存前固定候选和日志上界，复核后续撤回、同一位置的原文、ID、时间和所有权。 | 已接引用、手动保存、撤回；历史、自动采集等仍有直接调用。新对象反例见适配器测试。 |
| 存储路由 `modules/host/host-adapter.mjs:208-260`、`modules/catalog.mjs:98-109`、`modules/store.mjs:12-106`（授权阻断） | 策略写入前绑定服务的 name、可用 dir/home 及 DSH_HOME 原值与有效根目录（含系统回退）；只接受自有数据字段。首次有效工作区、会话 id、可用创建时间和冷授权方式按对象固定。打开前与结果交付时复核；异步交付另比规范路径及会话隔离。 | `tests/format-guard.test.mjs`、`tests/host-adapter.test.mjs`、`tests/modular-host-contract.test.mjs`：换对象、非布尔授权、重入、跨操作及等待期改变。首次取值前的替换、可观察间隔内的复原和底层写回滚无保证。 |
| 冷读 `modules/host/host-adapter.mjs:127-141`、`modules/host/persistence.mjs:15-149`（阻断冷路径） | 按使用检查 list/stat/open、read/close。固定服务身份并在取结果时复核。非空 stat 必须明确 current。仅允许只读打开，句柄限定字段与方法。页数组须稠密，无代理、访问器和自定义迭代器；浅复制元素引用，不宣称深度不可变。超时、卸载或取消后拒交付，不另扫日志。 | `tests/host-adapter.test.mjs`、`tests/host-capability.test.mjs`、`tests/modular-host-contract.test.mjs`：模拟忽略中止、迟到句柄、替换、未知格式。归档、历史、撤回、语义和目录仍须复核权限、来源、修订号和每页事件。 |
| 配置、提示、工具 `modules/host/host-adapter.mjs:153-190`、`modules/console/settings-host.mjs:8-15` | configure 保持 auto:false；启动时各绑定一次提示和工具方法，保持接收者。同步注册抛错、返回 false 或异步回执均不放行。提示渲染和工具调用前后核活动态。 | `tests/host-adapter.test.mjs`、`tests/host-capability.test.mjs` 和模块契约测试。配置值及各工具结果语义仍由各模块负责。 |
| 控制台 `modules/console.mjs:43-92`、`modules/console/console-transport.mjs:9-99`（可选） | 装配器只向控制台传固定注册函数，不下发原始连接上下文。注入缺失只记诊断；拒绝、半注册或异步注入撤销已绑定的处理器。单绑定，注入替换、回滚或卸载撤销旧处理器；校验数据属性快照，派发及交付核连接、服务、owner、回环与中止状态。 | `tests/vector-panel.test.mjs`、模块契约测试：合成替换、注销、挂起后中止。无法回滚已提交写入或保证底层任务停止。真实绑定、断连与客户端待验。 |

## 内部或隐式依赖

- `modules/host/host-adapter.mjs:10-40,142-150`：profileContext、sessionPersistence、workspaceRegistry 未进入入口必需 inject。作用域只透传绑定的 profileContext 和实时的 sessionPersistence、sessionProjections、sessionProjectionCache、workspaceRegistry；其他键在请求宿主之前拒绝。标题仅在新缓存方法不存在时使用旧接口，现代接口未命中不复活旧结果。
- `modules/store.mjs:12-106`、`modules/host/data-home.cjs:6`、`modules/storage/session-isolation.cjs:11-41`：目录、规范路径、profile 与会话域为隔离依据。POSIX mode 不代替 Windows ACL；主库链接、换库及跨平台行为仍须验证。
- `modules/imports/import-policy.mjs:35-94` 的启动策略同步会打开、创建或更新策略库；这不是能力探测。`modules/host/capability.mjs` 的存在性检查不调用业务方法，不代表操作已验证。

## 纯插件契约与存储

- `modules/runtime.mjs:33-108`：依赖编译、同步启动和逆序回滚；`tests/modular-runtime.test.mjs`。
- `modules/host/diagnostics.mjs:8-79`、`modules/console/console-host.mjs:25-29`：本机 owner 读取注册和使用记录，不触发数据检查。四态汇总不是授权、全库检查或真实 DSH 认证。`tests/host-capability.test.mjs`、`tests/modular-host-contract.test.mjs`、`tests/format-guard.test.mjs`、`tests/health-console.test.mjs` 覆盖聚合、拒绝、隔离、未来格式与显示。`diagnose.mjs:1-48` 是单独启动的离线包检查，复用固定诊断字段而不接收实例或用户路径。`tests/offline-diagnostics.test.mjs`、`tests/packed-runtime-closure.test.mjs` 覆盖参数、脱敏与包内声明漂移。
- `modules/storage/format-guard.cjs:15-40` 只检查 SQLite user_version 第 0 代；负值、不可读及更高代不得按当前结构使用。第 0 代不是 schema 完整性或授权证明。`core.cjs:59-110,509-512`、`modules/storage/history-view.cjs:50-57`、`modules/console/profile-directory.mjs:22-92` 及策略库已设检查。`modules/storage/profile-format.cjs:10-53` 在各自事务内核对两类侧库的表及索引；策略另验代次和行集合。收据读写或策略访问异常在所属实例标记存储不可用，保持保护或停止态。目录收据另核 profile 名称和目录，绑定失败时停止相关读写，不把该异常传播给会话事件。`tests/format-guard.test.mjs`、`tests/catalog-format.test.mjs` 含同版替换、并发连接变代、历史、预览和写入反例。
- `modules/storage/workspace-format.cjs:101-149` 对主库另验六个必需组和已出现的四种按需组，拒绝未知表、索引和触发器。显式隔离记录存在时要求延迟共享表。仅完整第零代或全新空库可进入写引导；旧布局和损坏无法区分时拒绝。`tools/workspace-snapshot.mjs`、`tools/workspace-revision.mjs` 限离线一致性备份、验证和内存增量回退演练，均无恢复召回授权。见[结构门控](schema-gate.md)、[备份边界](storage-inventory.md)。合成错配测试已覆盖新旧主库与策略库交叉配对，单库验证不启用召回。真实多库一致性、更早历史布局、长期成本和完整恢复依据仍未证实。
- `package.json:146-148` 纳入离线兼容预检、`tools/compat/pack.mjs` 本地包的双进程合成行为及三轨目录演练（不实装）、宿主、控制台及格式专项；Git 例外只列明所需文件。工作树通过不代表从提交重建通过；提交前须核暂存清单，[三轨版本矩阵](host-compatibility.md)只核对静态清单，新版本按[接入与回退步骤](host-compatibility.md#接入新的-dsh-版本)复核。离线包诊断不提供实例访问。

## RC4 隔离实装补充

- Windows x64、独立 Node 24.22.3、DSH `0.3.0-rc.4`。宿主活动检查区分缺失与访问失败；事件、提示、工具、生命周期及路由注册可返回带 `then` 的同步清理函数。控制台注入另须辨明父上下文管理的子 Fiber，不能把任意异步回执当作有效注册。
- 按具体制品分别验证了无界面激活、原话回读、拒存、撤回、跨域隔离、卸载重装，以及本机 Web 设置的读取、版本校验、重启回读和还原。管理诊断仍保持关闭：RC4 登录身份不同于宿主内部身份，通用 RPC 回调不提供可独立核对的 TCP 来源。未验证浏览器页面和其他版本或平台；重包不继承实装结论。
