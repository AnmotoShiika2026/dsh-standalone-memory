# 原话记忆模块开发指南

修改召回排序时，先看 [召回策略](../modules/recall.cjs) 的 `scoreRecall`。如果候选来源、权限和输入输出都不变，通常只需调整这个模块与对应测试。要让一个新功能收到宿主消息，则要在 [模块清单](../modules/catalog.mjs) 中登记，并验证停用和卸载。

## 按职责找入口

| 要改的行为 | 主要位置 | 验证重点 |
|---|---|---|
| 宿主事件、工具与提示 | [入口](../index.mjs)、[事件装配](../auto-host.mjs)、[写入监听](../modules/capture/auto-capture-host.mjs)、[召回监听](../modules/recall/auto-recall-host.mjs) | 消息来自当前原生会话，提示和工具只能消费当前轮 |
| 精选与召回 | [公共准入](../modules/admission.cjs)、[精选](../modules/capture.cjs)、[召回](../modules/recall.cjs) | 写入和读出分开验证，保留 [兼容导出](../auto-policy.cjs) |
| 手动保存与历史 | [手动工具](../modules/manual.mjs)、[原话核验](../modules/quotes.mjs)、[历史](../modules/history.mjs) | 原话身份、拒绝、撤回及跨域隔离 |
| 配置、模型、存储与管理 | [配置](../modules/console/settings-host.mjs)、[模型](../modules/profile.mjs)、[存储](../modules/store.mjs)、[控制台](../modules/console.mjs) | 每次操作核对归属，管理请求限所有者，及时关闭资源 |

## 增加一个内置模块

1. 在 `modules/` 下实现模块，在 `memoryModules` 中静态导入并按配置选取。禁止从消息或配置读取待执行的脚本路径。
2. 用唯一的 `id`、正整数 `version` 和 `requires` 声明接口。`start(deps, onDispose)` 同步返回服务，只接收声明过的依赖。每次激活都会新建一组服务，同一组内共享实例。
3. 需要检查服务形状时提供同步 `accepts` 函数，只有返回 `true` 才通过。存储服务检查 `context`、`openStore` 和 `withStore` 三个方法。权限、撤回和事务语义仍须用测试验证。
4. 将新运行文件逐项加入 [打包清单](../package.json) 和 [Git 白名单](../.gitignore)，测试文件只加入白名单。普通配置不能动态安装或替换代码。

## 试一次替换和回退

在源码根目录执行 `node --input-type=module` 并把下段代码作为标准输入。示例用同一个消费者依次装配两个时钟实现，再切回第一个。每次调用两次清理函数，断言每次只释放一次。

```js
import assert from 'node:assert/strict';
import {compileModules} from './modules/runtime.mjs';

const clock = value => ({id: 'clock', version: 1, start: () => () => value});
const seen = [];
const feature = {
  id: 'timeline', requires: {clock: 1},
  start({clock}, onDispose) {
    seen.push(clock());
    onDispose(() => seen.push('closed'));
  }
};
const original = compileModules([feature, clock('A')]);
const replacement = compileModules([feature, clock('B')]);
for (const activate of [original, replacement, original]) {
  const stop = activate();
  stop();
  stop();
}
assert.deepEqual(seen, ['A', 'closed', 'B', 'closed', 'A', 'closed']);
```

接口版本必须与消费者声明相同。不兼容的改动要同步更新依赖声明。已安装的插件通过完整包升级，当前不支持运行时热替换。还原旧包前请核实配置和数据格式兼容性。

## 故障与生命周期

[装配器](../modules/runtime.mjs) 在启动前检查标识、接口版本、缺失依赖和循环。必需模块不能依赖可选模块。启动时可选模块失败，会逆序释放它登记的资源，依赖它的可选模块将跳过。必需模块失败则终止装配并清理先前登记的资源。

情境召回、语义检索、提醒、出席各自隔离注册失败。情境和两项日常功能仍共用归档、历史、自动写入和召回的前置开关。提醒和出席还要单独开启试验。

在 `start` 内用 `onDispose` 注册同步清理。宿主负责移除监听与工具，插件在启动中断或卸载时阻止旧回调继续受理请求。异步操作恢复后应在读取和交付前复核当前状态及权限。已提交的写入不会自动撤销。静态导入失败、未登记的副作用和第三方代码需要另行处理。

## 提交前验证

在隔离目录用合成数据运行下列命令，并补跑所改业务的正反例。检查包内包含全部运行依赖，排除测试夹具、配置、数据库和日志。

```sh
node --no-warnings --test --test-concurrency=1 tests/modular-runtime.test.mjs tests/modular-host-contract.test.mjs tests/packed-json.test.mjs tests/packed-runtime-closure.test.mjs
npm pack --offline --ignore-scripts --dry-run
```

最后按[发布检查](../RELEASE.md)在独立 DSH profile 核验同一份包，分别记录实际宿主版本、跨进程回读、安全降级和未测范围。
