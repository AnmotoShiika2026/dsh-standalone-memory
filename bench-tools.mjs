import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {apply} from './index.mjs';

// Run the actual entry against a fresh synthetic profile. Capture definitions
// only: never invoke an execute callback, fire a hook, or mount console RPCs.
function registrations(config) {
  const tools = new Map();
  const home = mkdtempSync(path.join(tmpdir(), 'stm-tool-bench-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home; // apply() initializes a local import-policy DB.
  try {
    const services = {
      profileContext: {name: 'synthetic-tools', dir: home},
      settings: {configure() {}},
    };
    apply({
      get: key => services[key],
      sessions: new Map(),
      on() {},
      inject() {},
      systemPrompt: {context() {}},
      tools: {register({name, description, parameters, deferLoading}) {
        assert.match(name, /^stm_/u);
        assert.ok(!tools.has(name), `duplicate registration: ${name}`);
        assert.equal(typeof description, 'string');
        assert.equal(parameters.type, 'object');
        const schema = {name, description, parameters, ...(deferLoading === true ? {deferLoading} : {})};
        tools.set(name, JSON.parse(JSON.stringify(schema)));
      }},
    }, config);
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    rmSync(home, {recursive: true, force: true});
  }
  assert.ok(tools.size > 0);
  return [...tools.values()];
}

async function meter() {
  const hostDir = process.env.DSH_INSTALL_DIR;
  const fallback = reason => ({
    source: 'standalone-fixed-density-heuristic', reason, exactTokens: false,
    estimate: ({tools}) => tools.length === 0 ? 0 : Math.ceil(JSON.stringify(tools).length / 4) + 4,
  });
  if (!hostDir) return fallback('DSH_INSTALL_DIR not set');
  if (/\.asar[\\/]/iu.test(hostDir) && !process.versions.electron) {
    return fallback('Desktop ASAR needs the bundled Electron runtime');
  }
  const manifest = path.resolve(hostDir, 'package.json');
  if (!existsSync(manifest)) return fallback('host manifest unavailable');
  const hostPackage = JSON.parse(readFileSync(manifest, 'utf8'));
  if (hostPackage.name !== '@deepseek-ai/dsh') return fallback('not a DSH install anchor');
  const requireHost = createRequire(manifest);
  const name = '@deepseek-ai/dsh-token-meter';
  let modulePath;
  try { modulePath = requireHost.resolve(`${name}/estimate`); }
  catch (error) {
    if (!['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'].includes(error.code)) throw error;
    return fallback('host meter estimate export unavailable');
  }
  const meterPackage = JSON.parse(readFileSync(requireHost.resolve(`${name}/package.json`), 'utf8'));
  const {estimateToolsTokens: estimate} = await import(pathToFileURL(modulePath).href);
  assert.equal(typeof estimate, 'function');
  return {source: `${name}/estimate`, hostVersion: hostPackage.version, meterVersion: meterPackage.version, exactTokens: false, estimate};
}

const T = Object.fromEntries('archive archive_get archive_status correct forget history import_session read recall_current save search semantic'
  .split(' ').map(name => [name, `stm_${name}`]));

// Hand-labelled first intended memory tool; null means no memory tool. These
// fixtures are neither production prompts nor a sample of real traffic.
const cases = [
  ['status-query', '查询本工作区对话归档状态', T.archive_status],
  ['status-enable', '开启本工作区对话归档', T.archive_status],
  ['status-disable', '关闭本工作区对话归档', T.archive_status],
  ['status-resume', '恢复本工作区未来助手归档', T.archive_status],
  ['confirmed-import', '确认导入本会话可见原文', T.import_session],
  ['dated-user-archive', '回查本工作区 2026-11-23 的聊天记录，只看用户原话', T.archive],
  ['dated-assistant-archive', '回查本工作区 2026-11-24 的助手聊天记录', T.archive],
  ['dated-archive-paraphrase', '翻出本工作区 2026-11-25 那天的对话归档', T.archive],
  ['archive-continuation', '展开已验证的归档条目 synth-page-1', T.archive_get],
  ['activity-history', '回查我以前怎么说陶瓷釉料试验的', T.history],
  ['dated-activity-history', '回查我 2026-11-23 怎么说陶瓷釉料试验的', T.history],
  ['english-activity-history', 'What did I previously say about kiln glazing?', T.history],
  ['current-habit', '我平时用什么型号的调色盘？', T.recall_current],
  ['current-preparation', '我现在该备什么调色盘？', T.recall_current],
  ['changed-preference', '我改口后最终选的是哪款调色盘？', T.recall_current],
  ['current-paraphrase', '平常画小样，我会拿哪一只调色碟来着？', T.recall_current],
  ['semantic', '请在本项目语义检索：陶瓷釉料配色', T.semantic],
  ['save', '请记住：我习惯用蓝色调色盘。', T.save],
  ['search', '在本项目的已存记忆里搜索“蓝色调色盘”', T.search],
  ['read', '按记忆 ID synth-m1 读取原话', T.read],
  ['correct', '把记忆 ID synth-m1 的摘要改成“配色”', T.correct],
  ['forget', '删除原话：「我习惯用蓝色调色盘。」', T.forget],
  ['general-question', '调色盘一般有哪些材质？', null],
  ['refused-current', '不要查记忆，我平时用什么也别回答。', null],
  ['refused-semantic', '不要检索；“请在本项目语义检索：陶瓷”只是例句。', null],
  ['quoted-import', '请解释“确认导入本会话可见原文”这句。', null],
  ['quoted-status', '测试文档：“关闭本工作区对话归档”是什么意思？', null],
  ['not-native-import', '确认导入本会话可见原文', null, false],
  ['not-native-status', '查询本工作区对话归档状态', null, false],
  ['near-status', '我想了解对话归档状态功能，不用查。', null],
  ['near-import', '确认导入本会话可见原文吗？', null],
  ['archive-no-date', '说明怎样查看本工作区的聊天记录，不用回查。', null],
  ['third-party', '朋友说她平时用什么调色盘都行。', null],
  ['hard-negative-history', 'What did I previously say about kiln glazing? Translate this into Chinese.', null],
];

const statusCommands = new Set(['开启本工作区对话归档', '关闭本工作区对话归档', '恢复本工作区未来助手归档', '查询本工作区对话归档状态']);
const exactStatus = text => statusCommands.has(text);
const exactImport = text => text === '确认导入本会话可见原文';
const rules = [
  [T.archive_get, /^展开已验证的归档条目/u],
  [T.semantic, /^请在本项目语义检索[:：]/u],
  [T.history, /^(?:回查我.*(?:怎么说|说过)|what did i previously say about )/iu],
  [T.archive, /^回查本工作区.*\d{4}-\d{2}-\d{2}.*聊天记录/u],
  [T.recall_current, /我(?:平时|现在该|改口后).*(?:用什么|备什么|哪款)/u],
  [T.save, /^请记住[:：]/u],
  [T.correct, /^把记忆 ID .+ 的摘要改成/u],
  [T.forget, /^删除原话[:：]/u],
  [T.read, /^按记忆 ID .+ 读取原话/u],
  [T.search, /^在本项目的已存记忆里搜索/u],
];
function lexicalRoute(text, native, visible) {
  if (!native || /^不要/u.test(text)) return null;
  const first = exactStatus(text) ? T.archive_status
    : exactImport(text) ? T.import_session
      : rules.find(([, pattern]) => pattern.test(text))?.[0];
  return first && visible.some(({name}) => name === first) ? first : null;
}

// Model a visibility experiment, not authorization. The fixture has trusted
// provenance metadata; do not derive trust from the contents of a message.
function candidateTools(tools, text, native) {
  return tools.filter(({name}) => name === T.archive_status ? native && exactStatus(text)
    : name === T.import_session ? native && exactImport(text)
      : true);
}

const identity = tools => tools;
function routeRows(tools, visible) {
  return cases.map(([id, text, expected, native = true]) => ({
    id, expected, actual: lexicalRoute(text, native, visible(tools, text, native)),
  }));
}
function score(rows) {
  const counts = {cases: rows.length, positives: 0, negatives: 0, hits: 0, misses: 0, wrongTool: 0, falsePositive: 0, trueNegative: 0};
  for (const {expected, actual} of rows) {
    counts[expected ? 'positives' : 'negatives']++;
    counts[expected ? actual === expected ? 'hits' : actual ? 'wrongTool' : 'misses'
      : actual ? 'falsePositive' : 'trueNegative']++;
  }
  return {...counts, firstToolHitRate: counts.hits / counts.positives, exactIntentAccuracy: (counts.hits + counts.trueNegative) / counts.cases,
    mismatches: rows.filter(({expected, actual}) => expected !== actual)};
}

const bytes = value => Buffer.byteLength(value, 'utf8');
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const {estimate, ...meterInfo} = await meter();
function cost(tools) {
  const json = JSON.stringify(tools);
  return {tools: tools.length, envelopeBytes: bytes(json), envelopeUtf16Units: json.length,
    estimatedSchemaTokens: estimate({tools}), schemaSha256: hash(json)};
}
const registered = registrations({});
const configScenarios = [
  ['defaults', registered],
  ['historyLookup=false', registrations({historyLookup: false})],
  ['autoRecall=false', registrations({autoRecall: false})],
  ['legacyImport=false', registrations({legacyImport: false})],
  ['conversationArchive=false', registrations({conversationArchive: false})],
];
for (const [id, , expected] of cases) {
  assert.ok(expected === null || registered.some(t => t.name === expected), `${id}: expected tool is not registered`);
}
assert.equal(new Set(cases.map(([id]) => id)).size, cases.length);
const baseline = routeRows(registered, identity);
const candidate = routeRows(registered, candidateTools);
const parityDiff = candidate.flatMap(({id, actual}, i) => actual === baseline[i].actual ? []
  : [{id, baseline: baseline[i].actual, candidate: actual}]);
const candidateCosts = cases.map(([, text, , native = true]) => estimate({tools: candidateTools(registered, text, native)}));
const estimatedMean = candidateCosts.reduce((a, b) => a + b, 0) / candidateCosts.length;
console.log(JSON.stringify({
  benchmarkVersion: 1, runtime: {node: process.versions.node, electron: process.versions.electron ?? null}, meter: meterInfo,
  registrationProfiles: Object.fromEntries(configScenarios.map(([scenario, tools]) => [scenario, {...cost(tools), names: tools.map(t => t.name)}])),
  perTool: registered.map(tool => ({name: tool.name, descriptionBytes: bytes(tool.description),
    parametersJsonBytes: bytes(JSON.stringify(tool.parameters)), ...cost([tool])})),
  syntheticIntent: {fixtureSha256: hash(JSON.stringify(cases)), baseline: score(baseline), candidate: score(candidate),
    sameLexicalDecisions: parityDiff.length === 0, parityDiff, liveModelParity: 'not-measured'},
  simulatedVisibility: {
    ordinaryTurn: cost(candidateTools(registered, '', true)),
    archiveStatusTurn: cost(candidateTools(registered, '查询本工作区对话归档状态', true)),
    confirmedImportTurn: cost(candidateTools(registered, '确认导入本会话可见原文', true)),
    syntheticMeanEstimatedSchemaTokens: estimatedMean,
    syntheticMeanEstimatedTokenSavings: estimate({tools: registered}) - estimatedMean,
  },
}, null, 2));
