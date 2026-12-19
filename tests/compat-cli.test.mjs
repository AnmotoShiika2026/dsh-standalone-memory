import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {evaluateRelease} from '../tools/compat/release-check.mjs';

// Candidate-only synthetic probe. A preload traps network APIs and subprocess/worker creation in the CLI process; selected suites must never run.
const root = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../tools/compat/cli.mjs', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const checkSuites = manifest.scripts.check.split(/\s+/).filter(token => token.startsWith('tests/'));
const scratch = mkdtempSync(join(root, '.compat-cli-'));
const trap = join(scratch, 'TRIPPED');
const env = {...process.env, TEMP: scratch, TMP: scratch, DSH_HOME: join(scratch, 'dsh-home'), npm_config_offline: 'true'};
mkdirSync(env.DSH_HOME);
after(() => rmSync(scratch, {recursive: true, force: true}));
const guard = [
  "import {createRequire,syncBuiltinESMExports} from 'node:module';",
  "import {writeFileSync} from 'node:fs';",
  `const trip = n => { writeFileSync(${JSON.stringify(trap)}, n); process.exit(97); };`,
  "globalThis.fetch = () => trip('fetch');",
  'const load = createRequire(process.argv[1]);',
  'for (const [name,keys] of [',
  "  ['child_process',['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']],",
  "  ['worker_threads',['Worker']], ['http',['request','get']], ['https',['request','get']],",
  "  ['net',['connect','createConnection']], ['tls',['connect']],",
  "  ['dns',['lookup','resolve']], ['dgram',['createSocket']],",
  ']) {',
  "  const mod = load('node:' + name);",
  "  for (const key of keys) mod[key] = () => trip(name + '.' + key);",
  '}',
  'syncBuiltinESMExports();',
].join('\n');
const guardUrl = 'data:text/javascript,' + encodeURIComponent(guard);
const runCli = (entry, ...args) => {
  const result = spawnSync(process.execPath, ['--no-warnings', '--import', guardUrl, entry, ...args], {cwd: root, encoding: 'utf8', env, timeout: 30000, windowsHide: true});
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(existsSync(trap), false, `CLI attempted network or subprocess: ${existsSync(trap) ? readFileSync(trap, 'utf8') : ''}`);
  return result;
};
const run = (...args) => runCli(cli,...args);
const parsed = (result, status) => {assert.equal(result.status, status, result.stderr); assert.equal(result.stderr, ''); return JSON.parse(result.stdout);};
const shape = r => {
  assert.ok(Array.isArray(r.tracks)); assert.deepEqual(r.tracks.map(x => x.track).sort(), ['minimum', 'prerelease', 'stable']);
  for (const x of r.tracks) assert.ok((x.version === null || typeof x.version === 'string') && x.behavior === 'unverified');
  assert.equal(r.releaseReady, false);
};
const suites = r => {
  assert.ok(Array.isArray(r.tests) && r.tests.every(f => checkSuites.includes(f)), 'tests must be fixed check suites under tests/');
  assert.equal(new Set(r.tests).size, r.tests.length);
};

test('compat CLI human report names minimum stable prerelease and unverified, exit 0', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stderr, '');
  for (const name of ['minimum', 'stable', 'prerelease']) assert.match(result.stdout, new RegExp(`\\b${name}\\b`));
  assert.match(result.stdout, /unverified|未验证/i);
});

test('compat CLI --json emits only JSON, all check suites by default, unverified tracks', () => {
  const report = parsed(run('--json'), 0);
  shape(report); suites(report);
  assert.deepEqual([...report.tests].sort(), [...checkSuites].sort());
});

test('compat CLI without a receipt refuses RC4 compatibility approval but retains all index tracks', () => {
  const report = parsed(run('--release-check', '--json'), 1);
  shape(report); suites(report);
  assert.deepEqual(report.release, {scope:{dsh:'0.3.0-rc.4',node:'24.22.3',platform:'win32',arch:'x64'},status:'evidence_missing'});
});

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const packBytes = Buffer.from('synthetic artifact identity only');
const checkManifest = {plugin:'1.1.0',range:'>=0.2.2-0 <0.3.0',reviewRequired:false};
const requiredEvidence = {
  schema:1,kind:'isolated-host',plugin:'1.1.0',range:checkManifest.range,commit:'a'.repeat(40),observed:'2026-12-19',
  environment:{dsh:'0.3.0-rc.4',node:'24.22.3',platform:'win32',arch:'x64'},
  checks:{
    install:'pass',activation:'pass',nativeSource:'pass',persistence:'pass',refusal:'pass',withdrawal:'pass',
    isolation:'pass',settings:'pass',reinstall:'pass',integrity:'pass',management:'protected',browserUI:'unverified',liveModel:'unverified',
  },
  artifact:{name:'dsh-standalone-memory-1.1.0.tgz',sha256:digest(packBytes),bytes:packBytes.length},
};
const encode = evidence => Buffer.from(JSON.stringify(evidence)+'\n');
const argsFor = (artifact, receipt, commit) => [
  '--release-check','--json','--artifact',artifact,'--receipt',receipt,'--commit',commit,
];

test('CLI binds an approved receipt to the exact package and independently selected commit', () => {
  const project = join(scratch,'review');
  const tools = join(project,'tools','compat');
  mkdirSync(tools,{recursive:true});
  writeFileSync(join(project,'package.json'),JSON.stringify({...manifest,version:'1.1.0'}));
  for (const name of ['cli.mjs','matrix.mjs','versions.json']) {
    writeFileSync(join(tools,name),readFileSync(join(root,'tools','compat',name)));
  }
  const mod = 'release-check.mjs';
  const source = readFileSync(join(root,'tools','compat',mod),'utf8');
  const bytes = encode(requiredEvidence);
  const unpinned = 'const approvedReceiptSha256 = null;';
  assert.ok(source.includes(unpinned));
  writeFileSync(join(tools,mod),source.replace(unpinned,
    `const approvedReceiptSha256 = ${JSON.stringify(digest(bytes))};`));
  const check = (...args) => runCli(join(tools,'cli.mjs'),...args);
  const receipt = join(project,'reviewed.json');
  const artifact = join(project,requiredEvidence.artifact.name);
  writeFileSync(receipt,bytes);
  writeFileSync(artifact,packBytes);
  const args = argsFor(artifact,receipt,requiredEvidence.commit);
  const good = parsed(check(...args),0);
  assert.equal(good.release.status,'verified');
  assert.equal(good.releaseReady,true);
  assert.equal(good.release.commit,requiredEvidence.commit);
  assert.equal(good.release.management,'protected');
  assert.equal(parsed(check(...argsFor(artifact,receipt,'b'.repeat(40))),1).release.status,'commit_mismatch');
  const replaced = Buffer.from(packBytes); replaced[0] ^= 1;
  writeFileSync(artifact,replaced);
  assert.equal(parsed(check(...args),1).release.status,'artifact_mismatch');
  writeFileSync(receipt,Buffer.concat([bytes,Buffer.from(' ')]));
  assert.equal(parsed(check(...args),1).release.status,'evidence_not_reviewed');
  writeFileSync(receipt,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),bytes]));
  assert.equal(parsed(check(...args),1).release.status,'invalid_evidence');
});

test('old, synthetic, broad or unsafe evidence rejects before reading package bytes', () => {
  const bad = [
    {...requiredEvidence,plugin:'1.0.0'},
    {...requiredEvidence,kind:'packed-synthetic'},
    {...requiredEvidence,environment:{...requiredEvidence.environment,dsh:'0.3.0-rc.3'}},
    {...requiredEvidence,checks:{...requiredEvidence.checks,management:'pass'}},
    {...requiredEvidence,checks:{...requiredEvidence.checks,withdrawal:'unverified'}},
    {...requiredEvidence,observed:'2026-02-30'},
    {...requiredEvidence,log:'not-in-public-receipt'},
  ];
  const params = {report:checkManifest,target:{declared:true,hostNode:true},commit:requiredEvidence.commit,identify:assert.fail};
  for (const evidence of bad) assert.equal(evaluateRelease({...params,receipt:encode(evidence)}).status,'invalid_evidence');
  assert.equal(evaluateRelease({...params,target:{declared:true,hostNode:false}}).status,'target_unavailable');
  assert.equal(evaluateRelease({...params,report:{...checkManifest,reviewRequired:true}}).status,'index_review_required');
});

test('CLI does not let unapproved receipts or argument-supplied digests pass', () => {
  const receipt = join(scratch,'unreviewed.json');
  const evidence = {...requiredEvidence,plugin:manifest.version,artifact:{...requiredEvidence.artifact,name:`dsh-standalone-memory-${manifest.version}.tgz`}};
  writeFileSync(receipt,encode(evidence));
  const artifact = join(scratch,evidence.artifact.name);
  const args = argsFor(artifact,receipt,evidence.commit);
  const report = parsed(run(...args),1);
  assert.equal(report.release.status,'evidence_not_reviewed');
  assert.equal(report.releaseReady,false);
  assert.doesNotMatch(JSON.stringify(report), /unreviewed[.]json/);
  assert.equal(run(...args.slice(0,-2)).status,2);
  assert.equal(run(...args.slice(2)).status,2);
  assert.equal(run('--release-check','--approve',digest(encode(evidence))).status,2);
});

test('compat CLI --changed is repeatable, narrows to mapped suites, and keeps required mappings', () => {
  const events = parsed(run('--changed', 'modules/host/events.mjs', '--json'), 0);
  suites(events); assert.ok(events.tests.includes('tests/host-events.test.mjs'));
  const guardChange = parsed(run('--json', '--changed', 'modules/storage/format-guard.cjs'), 0);
  suites(guardChange); assert.ok(guardChange.tests.includes('tests/format-guard.test.mjs'));
  const both = parsed(run('--changed', 'modules/host/events.mjs', '--json', '--changed', 'modules/storage/format-guard.cjs'), 0);
  suites(both); assert.ok(both.tests.includes('tests/host-events.test.mjs') && both.tests.includes('tests/format-guard.test.mjs'));
  for (const file of [...events.tests, ...guardChange.tests]) assert.ok(both.tests.includes(file));
  assert.ok(both.tests.length < checkSuites.length);
});

test('compat CLI rejects unknown, duplicate, missing, and unsafe arguments with exit 2 without echo', () => {
  const secret = `Zz-no-echo-${process.pid}-9f3a`;
  const cases = [
    ['unknown option', [`--unknown-${secret}`], secret], ['stray positional', [secret], secret],
    ['duplicate --json', ['--json', '--json'], null], ['missing --changed value', ['--json', '--changed'], null],
    ['--changed followed by flag', ['--changed', '--json'], null], ['empty relative path', ['--changed', ''], null],
    ['parent traversal', ['--changed', `../${secret}/x`], secret], ['nested traversal', ['--changed', `tests/../../${secret}/x`], secret],
    ['backslash traversal', ['--changed', `..\\${secret}\\x`], secret], ['absolute posix path', ['--changed', `/${secret}/x`], secret],
    ['absolute windows path', ['--changed', `C:/${secret}/x`], secret],
  ];
  for (const [label, args, echoed] of cases) {
    const result = run(...args);
    assert.equal(result.status, 2, label + ': ' + result.stderr);
    if (echoed) assert.ok(!(result.stdout + result.stderr).includes(echoed), label + ' echoed input');
  }
});
