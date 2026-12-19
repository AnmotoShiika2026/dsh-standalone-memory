import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkProject } from '../tools/quality.mjs';

const TOOL = fileURLToPath(new URL('../tools/quality.mjs', import.meta.url));
const JS_FILE = /\.(?:cjs|mjs|js)$/;

function writeTree(root, files) {
  for (const [rel, contents] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, contents);
  }
}

// Synthetic package in the OS temp directory. By default every JS file is
// explicitly listed; callers pass files when modelling omitted/directory entries.
function fixture(t, files, options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'dsh-quality-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeTree(root, files);
  const manifest = {
    name: 'quality-fixture',
    version: '1.0.0',
    type: 'module',
    files: options.files ?? Object.keys(files).filter((rel) => JS_FILE.test(rel)),
    ...(options.manifest ?? {}),
  };
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  return root;
}

function findByCode(result, code) {
  return result.findings.filter((finding) => finding.code === code);
}

function runCli(args) {
  const run = spawnSync(process.execPath, [TOOL, ...args], {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 60000,
  });
  assert.equal(run.error, undefined);
  return run;
}

test('clean package with a moved modules root and every relative dependency form', (t) => {
  const files = {
    'index.mjs': [
      "import { entry } from './src/modules/feature/entry.mjs';",
      "export { leaf } from './src/modules/feature/nested/deep/leaf.mjs';",
      "export const load = () => import('./legacy.js');",
      "export const loadWithOptions = () => import('./target.mjs', {});",
      'export const start = entry;',
    ].join('\n') + '\n',
    'legacy.js': [
      "import { helper } from './bridge.cjs';",
      'export const value = helper;',
    ].join('\n') + '\n',
    'bridge.cjs': [
      "const helper = require('./src/modules/feature/helper.cjs');",
      "module.exports = { helper, resolved: require.resolve('./src/modules/feature/helper.cjs') };",
    ].join('\n') + '\n',
    'target.mjs': 'export const target = true;\n',
    'src/modules/feature/entry.mjs': [
      "import { helper } from './helper.cjs';",
      'export const entry = helper;',
    ].join('\n') + '\n',
    'src/modules/feature/helper.cjs': "module.exports = { helper: 'ok' };\n",
    'src/modules/feature/nested/deep/leaf.mjs': "export const leaf = 'deep';\n",
  };
  const root = fixture(t, files);
  const result = checkProject(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
  assert.deepEqual([...result.runtime].sort(), [
    'bridge.cjs',
    'index.mjs',
    'legacy.js',
    'src/modules/feature/entry.mjs',
    'src/modules/feature/helper.cjs',
    'src/modules/feature/nested/deep/leaf.mjs',
    'target.mjs',
  ]);
  assert.equal(result.syntaxChecks.length, 7);
  for (const check of result.syntaxChecks) {
    assert.equal(check.status, 0, check.file);
    assert.equal(check.ok, true, check.file);
  }
  assert.equal(result.dependencies.length, 8);
  const kinds = {};
  for (const dep of result.dependencies) kinds[dep.kind] = (kinds[dep.kind] || 0) + 1;
  assert.deepEqual(kinds, {
    import: 3,
    export: 1,
    'dynamic-import': 2,
    require: 1,
    'require-resolve': 1,
  });
  const labels = result.dependencies.map((dep) => dep.kind + ':' + dep.target);
  assert.ok(labels.includes('export:src/modules/feature/nested/deep/leaf.mjs'));
  assert.ok(labels.includes('dynamic-import:legacy.js'));
  assert.ok(labels.includes('dynamic-import:target.mjs'));
  assert.ok(labels.includes('require-resolve:src/modules/feature/helper.cjs'));
  assert.equal(result.dependencies.find((dep) => dep.specifier === './legacy.js').line, 3);
});

test('vendor directory entry covers dependencies without being scanned as runtime', (t) => {
  const files = {
    'index.mjs': [
      "import { settings } from './modules/console/settings-host.mjs';",
      'export const start = settings;',
    ].join('\n') + '\n',
    'modules/console/settings-host.mjs': [
      "import schema from '../../vendor/schemastery.mjs';",
      'export const settings = schema;',
    ].join('\n') + '\n',
    'vendor/schemastery.mjs': '\uFEFFexport default 1;   \r\nexport const schema = 1;\n',
    'tests/unlisted.test.mjs': 'export const broken = ;   \r\n',
    'tools/unlisted.mjs': '\uFEFFthis is not valid!   \r\n',
    'scratch.mjs': 'const = ;\r\n',
  };
  const runtime = ['index.mjs', 'modules/console/settings-host.mjs'];
  const root = fixture(t, files, { files: [...runtime, 'vendor'] });
  const result = checkProject(root);
  assert.equal(result.ok, true);
  assert.deepEqual(result.findings, []);
  assert.deepEqual([...result.runtime].sort(), [...runtime].sort());
  assert.deepEqual(result.syntaxChecks.map((check) => check.file).sort(), [...runtime].sort());
  assert.deepEqual(result.dependencies.map((dep) => dep.target).sort(), [
    'modules/console/settings-host.mjs',
    'vendor/schemastery.mjs',
  ]);
  for (const check of result.syntaxChecks) {
    assert.equal(check.status, 0, check.file);
    assert.equal(check.ok, true, check.file);
  }

  // Negative control: the same dependency is not closed once vendor is removed
  // from the manifest whitelist. The vendor file itself is still never scanned.
  const missingRoot = fixture(t, files, { files: runtime });
  const missing = checkProject(missingRoot);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.findings.map((finding) => finding.code), ['dependency-unlisted']);
  assert.equal(missing.findings[0].file, 'modules/console/settings-host.mjs');
  assert.equal(missing.findings[0].line, 1);
  assert.match(missing.findings[0].message, /vendor\/schemastery\.mjs/);
  assert.deepEqual([...missing.runtime].sort(), [...runtime].sort());
  assert.equal(missing.syntaxChecks.length, 2);
});

test('unlisted files under a modules directory are reported and still parsed', (t) => {
  const files = {
    'index.mjs': 'export const ok = 1;\n',
    'modules/keep.mjs': 'export const keep = 1;\n',
    'modules/nested/orphan.cjs': 'module.exports = 1;\n',
    'modules/nested/deep/orphan.js': 'export const deep = 1;\n',
    'vendor/not-scanned.mjs': '\uFEFFexport default ;   \r\n',
  };
  const root = fixture(t, files, { files: ['index.mjs', 'modules/keep.mjs', 'vendor'] });
  const result = checkProject(root);
  assert.equal(result.ok, false);
  const unlisted = findByCode(result, 'module-unlisted');
  assert.deepEqual(unlisted.map((finding) => finding.file), [
    'modules/nested/deep/orphan.js',
    'modules/nested/orphan.cjs',
  ]);
  assert.ok(unlisted.every((finding) => finding.line === 1));
  assert.deepEqual([...result.runtime].sort(), [
    'index.mjs',
    'modules/keep.mjs',
    'modules/nested/deep/orphan.js',
    'modules/nested/orphan.cjs',
  ]);
  assert.equal(result.dependencies.length, 0);
  assert.equal(result.syntaxChecks.length, 4);
  for (const check of result.syntaxChecks) {
    assert.equal(check.status, 0, check.file);
    assert.equal(check.ok, true, check.file);
  }
});

test('missing literal dependencies are reported while non-literal and bare imports are ignored', (t) => {
  const files = {
    'index.mjs': [
      "import './missing-static.mjs';",
      "export { x } from './missing-export.mjs';",
      "export const load = () => import('./missing-dynamic.mjs');",
      'export const indirect = (name) => import(name);',
      "export const concatenated = () => import('./missing-' + 'dynamic.mjs');",
      "import 'node:fs';",
      "export const pkg = () => import('some-package');",
      "export const literal = './not-a-dependency.mjs';",
      "// import './line-comment-decoy.mjs';",
      "/* import('./block-comment-decoy.mjs'); */",
      "export const decoys = [\"import './string.mjs'\", /import('.\\/regex-decoy.mjs')/];",
    ].join('\n') + '\n',
    'probe.cjs': [
      "module.exports = require('./missing-require.cjs');",
      "module.exports.resolve = () => require.resolve('./missing-resolve.cjs');",
      "const name = 'x';",
      "module.exports.dynamic = () => require('./missing-' + name);",
      "module.exports.bare = () => require('some-package');",
      "module.exports.dynamicBare = () => import('some-package');",
    ].join('\n') + '\n',
  };
  const root = fixture(t, files);
  const result = checkProject(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.dependencies.map((dep) => dep.kind), [
    'import',
    'export',
    'dynamic-import',
    'require',
    'require-resolve',
  ]);
  const missing = findByCode(result, 'dependency-missing');
  assert.deepEqual(missing.map((finding) => finding.file + ':' + finding.line), [
    'index.mjs:1',
    'index.mjs:2',
    'index.mjs:3',
    'probe.cjs:1',
    'probe.cjs:2',
  ]);
  assert.equal(result.findings.length, 5);
  assert.equal(result.syntaxChecks.length, 2);
  for (const check of result.syntaxChecks) {
    assert.equal(check.status, 0, check.file);
    assert.equal(check.ok, true, check.file);
  }
});

test('forbidden tests/tools, outside-root and unlisted targets fail; tests/tools are not scanned', (t) => {
  const files = {
    'index.mjs': [
      "import './tests/helper.mjs';",
      "export const tool = () => import('./tools/tool.cjs');",
      "export const outside = () => import('../quality-outside-probe.mjs');",
      "export const hidden = () => import('./extras/unlisted.mjs');",
      "export const listed = () => import('./extras/listed.mjs');",
    ].join('\n') + '\n',
    'extras/listed.mjs': 'export const listed = 1;\n',
    'extras/unlisted.mjs': 'export const unlisted = 1;\n',
    'tests/helper.mjs': 'export const broken = ;   \r\n',
    'tools/tool.cjs': '\uFEFFmodule.exports = ;   \r\n',
  };
  const root = fixture(t, files, { files: ['index.mjs', 'extras/listed.mjs'] });
  const result = checkProject(root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.runtime, ['index.mjs', 'extras/listed.mjs']);
  assert.equal(result.syntaxChecks.length, 2);
  for (const check of result.syntaxChecks) {
    assert.ok(!check.file.startsWith('tests/') && !check.file.startsWith('tools/'));
    assert.equal(check.status, 0, check.file);
    assert.equal(check.ok, true, check.file);
  }
  assert.deepEqual(findByCode(result, 'dependency-forbidden').map((finding) => [finding.file, finding.line]), [
    ['index.mjs', 1],
    ['index.mjs', 2],
  ]);
  const outside = findByCode(result, 'dependency-outside');
  assert.deepEqual(outside.map((finding) => finding.line), [3]);
  assert.match(outside[0].message, /quality-outside-probe\.mjs/);
  const unlisted = findByCode(result, 'dependency-unlisted');
  assert.deepEqual(unlisted.map((finding) => [finding.file, finding.line]), [['index.mjs', 4]]);
  assert.match(unlisted[0].message, /extras\/unlisted\.mjs/);
  assert.equal(result.dependencies.find((dep) => dep.specifier === './extras/unlisted.mjs').target, 'extras/unlisted.mjs');
  assert.deepEqual(result.findings.map((finding) => finding.code), [
    'dependency-forbidden',
    'dependency-forbidden',
    'dependency-outside',
    'dependency-unlisted',
  ]);
  assert.equal(result.dependencies.length, 5);
});

test('BOM, mixed or lone-CR newlines and trailing whitespace are reported strictly', (t) => {
  const files = {
    'bom.mjs': '\uFEFFexport const bom = 1;\n',
    'mixed.mjs': 'export const a = 1;\r\nexport const b = 2;\n',
    'lone-cr.cjs': 'module.exports = 1;\rmodule.exports = 2;\n',
    'spaces.mjs': 'export const a = 1;   \nexport const b = 2;\t\n\n',
    'clean-no-final.mjs': 'export const clean = true;',
  };
  const root = fixture(t, files);
  const result = checkProject(root);
  assert.equal(result.ok, false);
  assert.deepEqual(findByCode(result, 'bom').map((finding) => [finding.file, finding.line]), [['bom.mjs', 1]]);
  const eol = findByCode(result, 'eol');
  assert.deepEqual(eol.map((finding) => [finding.file, finding.line]), [
    ['lone-cr.cjs', 1],
    ['mixed.mjs', 1],
  ]);
  const eolMessage = Object.fromEntries(eol.map((finding) => [finding.file, finding.message]));
  assert.match(eolMessage['mixed.mjs'], /CRLF 1 处/);
  assert.match(eolMessage['mixed.mjs'], /LF 1 处/);
  assert.match(eolMessage['lone-cr.cjs'], /孤立 CR 1 处/);
  assert.match(eolMessage['lone-cr.cjs'], /LF 1 处/);
  assert.deepEqual(findByCode(result, 'trailing-whitespace').map((finding) => [finding.file, finding.line]), [
    ['spaces.mjs', 1],
    ['spaces.mjs', 2],
  ]);
  assert.equal(result.findings.length, 5);
  assert.equal(result.syntaxChecks.length, 5);
  for (const check of result.syntaxChecks) {
    assert.equal(check.status, 0, check.file);
    assert.equal(check.ok, true, check.file);
  }
});

test('syntax failures are recorded per file and node --check never executes plugin code', (t) => {
  const files = {
    'good.mjs': 'export const ok = 1;\n',
    'bad.mjs': 'export const ok = 1;\nexport const = ;\n',
    'bad.cjs': 'module.exports = ;\n',
    'ping.mjs': [
      "import { writeFileSync } from 'node:fs';",
      "writeFileSync(new URL('./EXECUTED', import.meta.url), 'plugin code ran');",
      'export const ping = true;',
    ].join('\n') + '\n',
  };
  const root = fixture(t, files);
  const marker = path.join(root, 'EXECUTED');
  assert.equal(existsSync(marker), false);
  const result = checkProject(root);
  assert.equal(existsSync(marker), false);
  assert.equal(result.ok, false);
  const syntax = findByCode(result, 'syntax');
  assert.deepEqual(syntax.map((finding) => [finding.file, finding.line]), [
    ['bad.cjs', 1],
    ['bad.mjs', 2],
  ]);
  assert.match(syntax[0].message, /SyntaxError/);
  assert.match(syntax[1].message, /SyntaxError/);
  assert.equal(result.runtime.length, 4);
  assert.equal(result.syntaxChecks.length, 4);
  assert.equal(result.dependencies.length, 0);
  const checks = Object.fromEntries(result.syntaxChecks.map((check) => [check.file, check]));
  assert.equal(checks['good.mjs'].status, 0);
  assert.equal(checks['good.mjs'].ok, true);
  assert.equal(checks['ping.mjs'].status, 0);
  assert.equal(checks['ping.mjs'].ok, true);
  assert.notEqual(checks['bad.cjs'].status, 0);
  assert.equal(checks['bad.cjs'].ok, false);
  assert.notEqual(checks['bad.mjs'].status, 0);
  assert.equal(checks['bad.mjs'].ok, false);
  for (const check of result.syntaxChecks) assert.equal(check.ok, check.status === 0);
});

test('an invalid manifest and missing listed files fail closed', (t) => {
  const invalidRoot = fixture(t, { 'index.mjs': 'export const ok = 1;\n' }, { manifest: { files: 'index.mjs' } });
  const invalid = checkProject(invalidRoot);
  assert.equal(invalid.ok, false);
  assert.deepEqual(invalid.findings.map((finding) => finding.code), ['manifest-invalid']);
  assert.deepEqual(invalid.runtime, []);
  assert.deepEqual(invalid.dependencies, []);
  assert.deepEqual(invalid.syntaxChecks, []);

  const missingRoot = fixture(t, { 'index.mjs': 'export const ok = 1;\n' }, { files: ['index.mjs', 'ghost.mjs'] });
  const missing = checkProject(missingRoot);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.findings.map((finding) => [finding.code, finding.file]), [['file-missing', 'ghost.mjs']]);
  assert.deepEqual(missing.runtime, ['index.mjs']);
  assert.equal(missing.syntaxChecks.length, 1);
  assert.equal(missing.syntaxChecks[0].status, 0);
});

test('CLI exit codes: pass 0, findings 1, fatal usage error 2', (t) => {
  const cleanRoot = fixture(t, { 'index.mjs': 'export const ok = 1;\n' });
  const pass = runCli(['--root', cleanRoot]);
  assert.equal(pass.status, 0);
  assert.equal(pass.stderr, '');
  assert.match(pass.stdout, /质量检查通过：运行文件 1 个/);
  assert.match(pass.stdout, /node --check 通过 1\/1，相对依赖 0 个，问题 0 个/);

  const dirtyRoot = fixture(t, { 'index.mjs': 'export const ok = 1;   \n' });
  const fail = runCli(['--root', dirtyRoot]);
  assert.equal(fail.status, 1);
  assert.equal(fail.stderr, '');
  assert.match(fail.stdout, /^index\.mjs:1: \[trailing-whitespace\] /m);
  assert.match(fail.stdout, /质量检查失败：运行文件 1 个/);

  const missingRoot = runCli(['--root', path.join(dirtyRoot, 'does-not-exist')]);
  assert.equal(missingRoot.status, 2);
  assert.match(missingRoot.stderr, /^quality: /);
  assert.match(missingRoot.stderr, /用法：node tools\/quality\.mjs/);

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /用法：node tools\/quality\.mjs/);
});

test('reject literal dependency cycles across ESM and CommonJS', (t) => {
  const root = fixture(t, {
    'index.mjs': "import './modules/helper.cjs';\n",
    'modules/helper.cjs': "module.exports = () => import('../index.mjs');\n",
  });
  const result = checkProject(root);
  assert.equal(result.ok, false);
  assert.equal(findByCode(result, 'dependency-cycle').length, 1);
});

test('direct host package imports in business modules yield host-import findings', (t) => {
  const bad = [
    "// import '@deepseek-ai/dsh';",
    "/* export * from '@cordisjs/core'; require.resolve('cordis'); */",
    "import a from '@deepseek-ai/dsh';",
    "import '@deepseek-ai/dsh-tools/sub';",
    "export { b } from 'cordis';",
    "export * from '@cordisjs/core/sub';",
    "const c = () => import('@deepseek-ai/dsh-utils');",
    "const d = () => import(`\\u0040deepseek-ai/dsh/sub`);",
    "export { a, c, d };",
  ];
  const cjs = [
    '// require("@cordisjs/core");',
    'const a = require("cordis/sub");',
    'const b = require.resolve("@deepseek-ai/dsh-tools");',
    'const c = require(`@cordisjs/\\x63ore`);',
    'module.exports = { a, b, c };',
  ];
  const safe = [
    "import a from '@deepseek-ai/dshx';",
    "import b from '@deepseek-ai/dsh2/sub';",
    "import c from 'cordis-extra';",
    "import d from '@cordisjsx/core';",
    "import e from 'my-cordis/sub';",
    "import f from 'node:fs';",
    "// import '@deepseek-ai/dsh';",
    "/* export * from '@cordisjs/core'; require('cordis/sub'); */",
    "export const decoys = [\"import('@deepseek-ai/dsh')\", /require\\('cordis'\\)/];",
    "export { a, b, c, d, e, f };",
  ];
  const root = fixture(t, {
    'modules/feature/bad.mjs': bad.join('\n') + '\n',
    'modules/feature/bad.cjs': cjs.join('\n') + '\n',
    'modules/feature/safe.mjs': safe.join('\n') + '\n',
    'modules/host/adapter.mjs': "import { Context } from 'cordis';\nexport const adapter = Context;\n",
  });
  const result = checkProject(root);
  assert.equal(result.ok, false);
  const host = findByCode(result, 'host-import');
  const cjsLines = [2, 3, 4].map((line) => ['modules/feature/bad.cjs', line]);
  const mjsLines = [3, 4, 5, 6, 7, 8].map((line) => ['modules/feature/bad.mjs', line]);
  assert.deepEqual(host.map((finding) => [finding.file, finding.line]), [...cjsLines, ...mjsLines]);
  assert.deepEqual(result.findings.map((finding) => finding.code), Array(9).fill('host-import'));
  assert.ok(host.some((finding) => finding.message.includes('@deepseek-ai/dsh')));
  assert.deepEqual(result.dependencies, []);
});

const at = (result, code) => result.findings.filter((f) => f.code === code).map((f) => f.file + ':' + f.line);
const CTX = [
  "ctx.get('a');", "ctx.inject(['a'], () => {});", 'ctx.effect(() => () => {});', "ctx?.get('a');",
  "ctx.get?.('a');", "ctx?.inject(['a'], () => {});", "ctx.inject?.(['a'], () => {});", 'ctx?.effect(() => () => {});',
  'ctx.effect?.(() => () => {});', 'ctx["get"]();', "ctx['inject'](['a'], () => {});", 'ctx[`effect`](() => () => {});',
  "ctx?.['get']('a');", "ctx['inject']?.(['a'], () => {});", 'const g = ctx?.get;', "const e = ctx['effect'];",
].join('\n') + '\n';
const ENV = ['process.env.DSH_HOME;', "process.env['DSH_HOME'];", 'process.env["DSH_HOME"];', 'process.env[`DSH_HOME`];'].join('\n') + '\n';
const DECOY = [
  "const s = 'ctx.get ctx.inject ctx.effect process.env.DSH_HOME process.env[\"DSH_HOME\"]';", "const t = `ctx?.get process.env['DSH_HOME']`;",
  'const r = /ctx\\.(?:get|inject|effect)|process\\.env\\.DSH_HOME|DSH_HOME/g;', "// ctx.get('a') process.env.DSH_HOME",
  "/* ctx?.effect(() => {}); process.env['DSH_HOME'] */", "context.get('x'); myctx.inject([]); ctx.getter; ctx.injected; ctx.effected;",
  "process.env.NODE_ENV; process.env['HOME']; process.env.DSH_HOME_COPY;",
].join('\n') + '\n';
test('host-context and host-home findings fire for business-module service and DSH_HOME access', (t) => {
  const result = checkProject(fixture(t, {
    'modules/business/ctx.mjs': CTX,
    'modules/business/env.mjs': ENV,
    'modules/hostile/near-miss.mjs': "ctx.effect(() => () => {});\n",
  }));
  assert.deepEqual(at(result, 'host-context'), [
    ...Array.from({ length: 16 }, (_, i) => 'modules/business/ctx.mjs:' + (i + 1)),
    'modules/hostile/near-miss.mjs:1',
  ]);
  assert.deepEqual(at(result, 'host-home'), [...Array.from({ length: 4 }, (_, i) => 'modules/business/env.mjs:' + (i + 1))]);
  assert.ok(result.findings.every((f) => ['host-context', 'host-home'].includes(f.code)));
  assert.equal(result.ok, false);
});
test('modules/host is exempt while strings, regexes, comments and lookalikes do not trigger findings', (t) => {
  const result = checkProject(fixture(t, {
    'modules/host/bridge.mjs': CTX + ENV,
    'modules/host/nested/bridge.mjs': "ctx?.['get']?.('a');\nprocess.env['DSH_HOME'];\n",
    'modules/business/decoy.mjs': DECOY,
  }));
  assert.deepEqual(result.findings, []); assert.equal(result.ok, true);
  assert.ok(result.runtime.includes('modules/host/bridge.mjs') && result.runtime.includes('modules/business/decoy.mjs'));
});

test('only the browser bridge can resolve slots and connection, never other raw services',t=>{
  const result = checkProject(fixture(t, {
    'client.js': ["ctx.get('slots');", "ctx.get('connection');", "ctx.get('settings');", "ctx.get('slots'+name);", 'ctx.inject();', 'ctx.get(name);'].join('\n')+'\n',
    'modules/client.js': "ctx.get('slots');\n",
    'index.mjs': "ctx.get('connection');\n",
  }));
  assert.deepEqual(at(result,'host-context'),['client.js:3','client.js:4','client.js:5','client.js:6','index.mjs:1','modules/client.js:1']);
});
