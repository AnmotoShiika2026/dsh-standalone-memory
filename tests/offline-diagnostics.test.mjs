import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// Synthetic cwd and profile decoys must not influence either output format.
const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'diagnose.mjs');
const names = ['lifecycle','settings','events','tools','prompt','console','features','persistence','storage'];
const impacts = {lifecycle:'core',settings:'core',events:'core',tools:'core',prompt:'core',console:'optional',features:'optional',persistence:'scoped',storage:'scoped'};
const fixedCaps = names.map(name => ({name, state:'unverified', evidence:'none', impact:impacts[name], action:'verify'}));
const seed = process.pid + '-' + Math.random().toString(36).slice(2);
const secret = 'ZzPath-' + seed;
const envSecret = 'ZzEnv-' + seed;
const scratch = mkdtempSync(join(tmpdir(), 'offline-diagnostics-' + secret + '-'));
const cwd = join(scratch, 'cwd-' + secret);
const dshHome = join(scratch, 'dsh-home-' + secret);
const home = join(scratch, 'user-' + secret);
for (const dir of [cwd, join(dshHome,'profiles','desktop'), join(home,'.dsh','profiles','desktop')]) mkdirSync(dir, {recursive:true});
writeFileSync(join(cwd,'package.json'), JSON.stringify({name:'decoy', version:'9.9.9', token:secret}));
writeFileSync(join(dshHome,'profiles','desktop','config.json'), JSON.stringify({token:envSecret}));
writeFileSync(join(home,'.dsh','profiles','desktop','private.txt'), 'synthetic private ' + envSecret);
after(() => rmSync(scratch, {recursive:true, force:true}));

const slash = s => s.toLowerCase().split(String.fromCharCode(92)).join('/').replace(/\/+/g, '/');
// Probe common fs entry points and DatabaseSync construction in the child.
// This is a regression tripwire, not a general filesystem sandbox.
function guard() {
  const {syncBuiltinESMExports} = process.getBuiltinModule('node:module');
  const {resolve,sep} = process.getBuiltinModule('node:path');
  const {fileURLToPath} = process.getBuiltinModule('node:url');
  const scratch = resolve(process.env.TEMP).toLowerCase();
  for (const key of ['node:fs','node:fs/promises']) {
    const fs = process.getBuiltinModule(key);
    for (const method of ['readFile','open','readdir','stat','lstat','exists','access','opendir','createReadStream','realpath']) {
      for (const name of [method,method+'Sync']) {
        const original = fs[name];
        if (typeof original !== 'function') continue;
        fs[name] = function(path, ...args) {
          if (path instanceof URL) path = fileURLToPath(path);
          if (typeof path === 'string' && resolve(path).toLowerCase().startsWith(scratch+sep)) process.exit(97);
          return original.call(this,path,...args);
        };
      }
    }
  }
  const sqlite = process.getBuiltinModule('node:sqlite');
  sqlite.DatabaseSync = new Proxy(sqlite.DatabaseSync, {construct() { process.exit(98); }});
  syncBuiltinESMExports();
}
const guardUrl = 'data:text/javascript,' + encodeURIComponent(`(${guard})();`);
const env = {
  SystemRoot: process.env.SystemRoot, TEMP: scratch, TMP: scratch,
  DSH_HOME: dshHome, DSH_PROFILE: 'desktop', HOME: home, USERPROFILE: home,
  DSH_TOKEN: envSecret, DSH_API_KEY: envSecret,
};
function child(...args) {
  const result = spawnSync(process.execPath, ['--no-warnings', '--import', guardUrl, ...args], {
    cwd, encoding:'utf8', env, timeout:10000, windowsHide:true,
  });
  assert.ifError(result.error);
  return result;
}
const run = (...args) => child(cli,...args);

test('guards detect synthetic profile reads and even in-memory opens', () => {
  assert.equal(child('-e', "require('node:fs').readFileSync(process.env.DSH_HOME + '/profiles/desktop/config.json')").status, 97);
  assert.equal(child('-e', "new (require('node:sqlite').DatabaseSync)(':memory:')").status, 98);
});

const clean = (result, label) => {
  const text = result.stdout + result.stderr;
  const flat = slash(text);
  for (const value of [secret, envSecret, scratch, root, root.replace(/[\\/]+$/u, '')]) {
    assert.ok(!flat.includes(slash(value)), label + ' leaked a path, env secret or synthetic token');
  }
};

test('diagnose --json emits one line with the fixed offline unverified report', () => {
  const r = run('--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  clean(r, '--json');
  assert.notEqual(r.stdout.charCodeAt(0), 0xFEFF, 'no BOM');
  assert.equal(r.stdout.trimEnd().split(/\r?\n/).length, 1, 'JSON output must be one line');
  const report = JSON.parse(r.stdout.trim());
  assert.deepEqual(report, {
    version:1, scope:'offline', plugin:'1.1.0', range:'>=0.2.2-0 <0.3.0', adapter:'dsh-v1', format:0,
    node:process.versions.node, sqlite:process.versions.sqlite ?? null, nodeSupported:true, sqliteApi:true,
    dsh:null, behavior:'unverified', mode:null, capabilities:fixedCaps,
  });
});

test('diagnose default human report is Chinese and names every capability as unverified', () => {
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  clean(r, 'default');
  assert.match(r.stdout, /[一-龥]/u);
  assert.throws(() => JSON.parse(r.stdout), 'human report must not be JSON');
  for (const value of ['1.1.0', '>=0.2.2-0 <0.3.0', 'dsh-v1', '未核验', process.versions.node]) {
    assert.ok(r.stdout.includes(value), 'human report should include ' + value);
  }
  if (process.versions.sqlite) assert.ok(r.stdout.includes(process.versions.sqlite), 'human report should include sqlite');
  for (const name of names) assert.ok(r.stdout.includes(name), 'human report should name ' + name);
});

test('diagnose rejects unknown and duplicate arguments with exit 2 without echo', () => {
  const cases = [
    ['unknown flag', ['--unknown-' + secret]],
    ['stray positional', [secret]],
    ['duplicate --json', ['--json', '--json']],
    ['argument after --json', ['--json', secret]],
    ['unknown --json=1', ['--json=1']],
    ['stray before --json', [secret, '--json']],
  ];
  for (const [label, args] of cases) {
    const r = run(...args);
    assert.equal(r.status, 2, label + ': ' + r.stderr);
    assert.equal(r.stdout, '', label + ' must not print a report');
    assert.ok(r.stderr.length > 0 && r.stderr.length < 200, label + ' should print a short usage error');
    clean(r, label);
    for (const arg of args) if (arg !== '--json') assert.ok(!(r.stdout + r.stderr).includes(arg), label + ' echoed an argument');
  }
});
