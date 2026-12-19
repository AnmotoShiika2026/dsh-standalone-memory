import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));

// Observe real pack bytes independently of the emitted report. The production
// command has no hook to accept supplied reports, archives or executable paths.
function launch(stale = false) {
  const observe = [
    'let first;',
    "import cp from 'node:child_process';",
    "import {syncBuiltinESMExports} from 'node:module';",
    "import {createHash} from 'node:crypto';",
    "import {readFileSync} from 'node:fs';",
    "import {join} from 'node:path';",
    'const run = cp.spawnSync;',
    'cp.spawnSync = (cmd,args,opts) => {',
    "  if (opts.env.DSH_HOME !== join(opts.env.HOME,'synthetic') || opts.env.npm_config_registry ||",
    "      opts.env.NODE_OPTIONS || opts.env.COMPAT_TEST_PARENT || opts.env.npm_config_offline !== 'true') process.exit(94);",
    '  const result = run(cmd,args,opts);',
    "  if (cmd === 'tar' && !result.status) {",
    `    const bytes = readFileSync(join(opts.cwd,${JSON.stringify(manifest.name+'-'+manifest.version+'.tgz')}));`,
    "    if (!bytes.equals(opts.input)) process.exit(95);",
    "    process.stderr.write(createHash('sha256').update(bytes).digest('hex'));",
    '  }',
    ...(stale ? [
      "if (args.at(-1) === 'seed') first = result;",
      "if (args.at(-1) === 'reopen') {",
      "  process.stderr.write('reopened');",
      "  return {...first,stderr:'NEVER-PUBLISH'};",
      '}',
    ] : []),
    '  return result;',
    '};',
    'syncBuiltinESMExports();',
  ].join('\n');
  return spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(observe),'tools/compat/pack.mjs','--json'],{
    cwd:root,encoding:'utf8',timeout:90000,
    env:{...process.env,COMPAT_TEST_PARENT:'do-not-forward',DSH_HOME:'not-an-absolute-home',npm_config_registry:'https://invalid.example/'},
  });
}

test('actual npm bytes, synthetic sessions, two processes and no DSH verification', () => {
  const result = launch();
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr + result.stdout);
  assert.match(result.stderr,/^[0-9a-f]{64}$/);
  const report = JSON.parse(result.stdout);
  assert.equal(report.artifact.sha256,result.stderr);
  assert.ok(Number.isSafeInteger(report.artifact.bytes) && report.artifact.bytes > 0);
  assert.deepEqual(report,{schema:1,evidence:'packed-synthetic',releaseReady:false,
    artifact:{name:manifest.name,version:manifest.version,sha256:report.artifact.sha256,bytes:report.artifact.bytes},
    node:process.versions.node,platform:process.platform,arch:process.arch,
    dsh:null,installed:null,active:null,
    passed:['settings','save','verified-read','unload','reopen','recall','profile-isolation','workspace-isolation','refusal','withdrawal'],
  });
});

test('reopen must produce its own complete receipt, not a stale seed success', () => {
  const result = launch(true);
  assert.ifError(result.error);
  assert.equal(result.status,1);
  assert.equal(result.stdout,'');
  assert.match(result.stderr,/^[0-9a-f]{64}reopened离线合成验证失败：reopen\s*$/);
});
