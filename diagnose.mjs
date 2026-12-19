// Standalone package preflight, never imported by the host. No profile, RPC,
// history, database, or user-supplied path is needed.
import {readFileSync} from 'node:fs';

async function inspectPackage() {
  const {offlineSnapshot} = await import('./modules/host/diagnostics.mjs');
  const report = offlineSnapshot();
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  if (pkg.name !== 'dsh-standalone-memory' || pkg.version !== report.plugin ||
      pkg.engines?.dsh !== report.range || pkg.engines?.node !== '>=22.13.0') {
    throw Error('manifest_mismatch');
  }
  const [major, minor] = report.node?.split('.').map(Number) ?? [];
  const nodeSupported = major > 22 || (major === 22 && minor >= 13);
  let sqliteApi = false;
  try {
    const sqlite = await import('node:sqlite');
    sqliteApi = typeof sqlite.DatabaseSync === 'function';
  } catch { /* A disabled or missing built-in is a failed preflight. */ }
  return {...report, nodeSupported, sqliteApi};
}

function describe(r) {
  return [
    `原话记忆 ${r.plugin} · 离线诊断（仅此包和本次 Node 进程）`,
    `适配器 ${r.adapter} · 诊断内部契约：v${r.version} · 支持的格式代数 ${r.format}（未检查实际库）`,
    `Node ${r.node ?? '未知'}（${r.nodeSupported ? '满足声明' : '请使用满足声明的 Node'}） · SQLite ${r.sqlite ?? '未知'}（${r.sqliteApi ? '接口可加载' : '请检查内置 SQLite 支持'}）`,
    `DSH 声明 ${r.range}；实际版本、运行模式、宿主行为及以下能力均未核验：`,
    r.capabilities.map(row => row.name).join('、'),
    '先核对加载器的版本与启用状态，再由本机所有者查看宿主兼容检查。',
    '身份、授权、隔离或格式不确定时保持相关读写关闭；不换库、不降级数据库。',
  ].join('\n');
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--json')) {
  console.error('用法：node diagnose.mjs [--json]');
  process.exitCode = 2;
} else {
  try {
    const report = await inspectPackage();
    console.log(args.length ? JSON.stringify(report) : describe(report));
    if (!report.nodeSupported || !report.sqliteApi) process.exitCode = 1;
  } catch {
    console.error('离线诊断失败：请核对包的完整性和版本声明。');
    process.exitCode = 1;
  }
}
