import {readFileSync} from 'node:fs';
import {buildMatrix,releaseTarget,selectTests} from './matrix.mjs';
import {evaluateRelease,identifyPackage,readReceipt,releaseScope} from './release-check.mjs';

function options(args) {
  const changed = [], seen = new Set(), paths = new Map();
  for (let i=0;i<args.length;i++) {
    const arg = args[i];
    if (arg === '--changed') changed.push(args[++i]);
    else if (['--artifact','--receipt','--commit'].includes(arg) && !paths.has(arg)) {
      const path = args[++i];
      const suffix = arg === '--artifact' ? '.tgz' : '.json';
      const valid = arg === '--commit' ? /^[a-f0-9]{40}$/u.test(path ?? '') :
        path?.endsWith(suffix) && !path.startsWith('-') && !/[\x00-\x1f]/u.test(path);
      if (!valid) throw Error('Invalid release option');
      paths.set(arg,path);
    }
    else if ((arg === '--json' || arg === '--release-check') && !seen.has(arg)) seen.add(arg);
    else throw Error('Invalid option');
  }
  const release = seen.has('--release-check');
  if ((paths.size && (!release || paths.size !== 3)) || (release && changed.length)) throw Error('Invalid options');
  return {changed,json:seen.has('--json'),release,artifact:paths.get('--artifact'),receipt:paths.get('--receipt'),commit:paths.get('--commit')};
}

const label = value => value === null ? '未知' : value ? '是' : '否';
function text(report) {
  return [
    `DSH 离线版本清单 ${report.observed} · 需重审：${label(report.reviewRequired)}`,
    `插件 ${report.plugin} · 声明 ${report.range} · 本次 Node ${report.node} 满足插件要求：${label(report.pluginNode)}`,
    ...report.tracks.map(row =>
      `${row.track}: ${row.version ?? '索引未见'} | 声明允许：${label(row.declared)} | 宿主需要 ${row.requiredNode ?? '未知'} | 本次 Node 满足：${label(row.hostNode)}`),
    '版本索引未验证：隔离安装、激活、能力与行为。',
    ...(report.release ? [`发布兼容门禁（仅 ${report.release.scope.dsh}）：${report.release.status}`] : []),
    '建议专项（未执行）：', ...report.tests,
  ].join('\n');
}

try {
  const flags = options(process.argv.slice(2));
  const read = file => JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
  const manifest = read('../../package.json');
  const data = read('./versions.json');
  const report = buildMatrix(data,manifest,process.versions.node);
  report.tests = selectTests(manifest,flags.changed);
  if (flags.release) {
    const target = releaseTarget(data,releaseScope.dsh,releaseScope.node);
    let receipt, unreadable = false;
    if (flags.receipt && !report.reviewRequired && target?.declared && target.hostNode) {
      try { receipt = readReceipt(flags.receipt); } catch { unreadable = true; }
    }
    report.release = unreadable ? {scope:releaseScope,status:'evidence_unreadable'} : evaluateRelease({
      report, target, receipt, commit:flags.commit, identify:artifact => identifyPackage(flags.artifact,artifact),
    });
    report.releaseReady = report.release.status === 'verified';
  }
  console.log(flags.json ? JSON.stringify(report) : text(report));
  if (report.reviewRequired || (flags.release && !report.releaseReady)) process.exitCode = 1;
} catch {
  console.error('兼容预检失败：请核对清单及参数。');
  process.exitCode = 2;
}
