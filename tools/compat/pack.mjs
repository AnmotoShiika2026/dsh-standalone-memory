// Maintainer-only: run our own local pack. No archive, profile or command inputs.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildMatrix} from './matrix.mjs';

const root = realpathSync.native(fileURLToPath(new URL('../..',import.meta.url)));
const phases = {
  seed:['settings','save','verified-read','unload'],
  reopen:['reopen','recall','profile-isolation','workspace-isolation','refusal','withdrawal'],
};
const json = file => JSON.parse(readFileSync(file,'utf8'));
let stage = 'prepare';

function executor(tmp) {
  const env = {HOME:tmp,USERPROFILE:tmp,TEMP:tmp,TMP:tmp,TMPDIR:tmp,
    DSH_HOME:join(tmp,'synthetic'),APPDATA:tmp,LOCALAPPDATA:tmp,
    npm_config_offline:'true',npm_config_update_notifier:'false',npm_config_pack_destination:tmp,
    npm_config_cache:join(tmp,'cache'),npm_config_userconfig:join(tmp,'empty.npmrc'),
    npm_config_globalconfig:join(tmp,'empty-global.npmrc')};
  for (const key of ['PATH','SystemRoot','ComSpec','PATHEXT']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  function execute(command,args,options = {}) {
    const result = spawnSync(command,args,{env,cwd:tmp,encoding:'utf8',timeout:20000,windowsHide:true,...options});
    assert.ifError(result.error);
    assert.equal(result.signal,null);
    assert.equal(result.status,0);
    return result.stdout;
  }
  return execute;
}

function run(tmp,rehearse) {
  const manifest = json(join(root,'package.json'));
  const {name,version} = manifest;
  assert.equal(name,'dsh-standalone-memory');
  assert.match(version,/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
  const matrix = rehearse && buildMatrix(json(join(root,'tools/compat/versions.json')),manifest,process.versions.node);
  if (matrix) assert.equal(matrix.reviewRequired,false);
  const execute = executor(tmp);
  stage = 'pack';
  // Only a fixed literal reaches the shell (Windows npm shim).
  const listing = JSON.parse(execute('npm pack --offline --ignore-scripts --json',[],{cwd:root,shell:true}));
  assert.ok(Array.isArray(listing) && listing.length === 1);
  const [item] = listing;
  const archive = `${name}-${version}.tgz`;
  assert.equal(item.filename,archive);
  const bytes = readFileSync(join(tmp,archive));
  assert.ok(bytes.length && bytes.length === item.size);
  assert.equal(item.integrity,'sha512-'+createHash('sha512').update(bytes).digest('base64'));
  const artifact = {name,version,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length};
  const platform = {node:process.versions.node,platform:process.platform,arch:process.arch};
  if (!matrix) return {schema:1,evidence:'packed-synthetic',releaseReady:false,artifact,
    ...platform,dsh:null,installed:null,active:null,passed:exercise(tmp,execute,bytes,manifest)};

  // Tracks describe the target plan, never the host running these drills.
  // Allocate all three lanes even if a target version is absent or blocked.
  const drills = matrix.tracks.map(({track}) => {
    stage = 'isolate';
    const home = join(tmp,track);
    mkdirSync(home);
    assert.equal(realpathSync.native(home),home);
    const passed = exercise(home,executor(home),bytes,manifest,randomUUID());
    return {track,passed};
  });
  return {...matrix,...platform,evidence:'isolated-rehearsal',artifact,drills};
}

function exercise(tmp,execute,bytes,manifest,runId) {
  stage = 'extract';
  function extract(cwd) {
    execute('tar',['-xzf','-'],{cwd,input:bytes});
    const pkg = json(join(cwd,'package','package.json'));
    assert.equal(pkg.name,manifest.name);
    assert.equal(pkg.version,manifest.version);
    assert.deepEqual(pkg.engines,manifest.engines);
    assert.equal(pkg.exports['.'],'./index.mjs');
    assert.equal(pkg.main,pkg.exports['.']);
  }
  if (!runId) extract(tmp);
  for (const file of ['tools/compat/packed-probe.mjs','tests/companion-probe-host.mjs','tests/compat-privacy-fixture.mjs']) {
    copyFileSync(join(root,file),join(tmp,basename(file)));
  }
  for (const dir of ['workspace','other','privacy','synthetic']) mkdirSync(join(tmp,dir));
  const passed = [];
  for (const [phase,checks] of Object.entries(phases)) {
    if (runId) {
      stage = 'extract';
      const cwd = join(tmp,phase);
      mkdirSync(cwd);
      assert.equal(realpathSync.native(cwd),cwd);
      extract(cwd);
    }
    stage = phase;
    const args = ['--no-warnings','packed-probe.mjs'];
    if (runId) args.push(runId);
    const output = execute(process.execPath,[...args,phase]);
    assert.deepEqual(JSON.parse(output),{phase,passed:checks,...(runId && {runId})});
    passed.push(...checks);
  }
  if (runId) passed.push('fresh-extraction');
  return passed;
}

function probe(rehearse) {
  const tmp = mkdtempSync(join(root,'.compat-pack-'));
  try { return run(tmp,rehearse); }
  finally {
    const previous = stage;
    stage = 'cleanup';
    assert.equal(dirname(tmp),root);
    assert.equal(realpathSync.native(tmp),tmp);
    rmSync(tmp,{recursive:true,maxRetries:5,retryDelay:100});
    stage = previous;
  }
}

function describe(report) {
  const lines = [`${report.artifact.name} ${report.artifact.version} · SHA-256 ${report.artifact.sha256}`,
    `Node ${report.node} · ${report.platform}/${report.arch}`];
  if (report.drills) {
    const label = value => value === null ? '未知' : value ? '是' : '否';
    lines.push(`目标清单 ${report.observed} · 未核验任何真实宿主`);
    for (const {track,version,declared,hostNode} of report.tracks) {
      lines.push(`${track}: ${version ?? '索引未见'} · 声明允许：${label(declared)} · 本次 Node 满足宿主要求：${label(hostNode)}`);
    }
    lines.push(`独立合成环境 ${report.drills.length} 个，每个均通过：${report.drills[0].passed.join(', ')}`);
  } else lines.push('合成通过：'+report.passed.join(', '));
  return [...lines,'未安装或运行 DSH，不能作为发布依据。'].join('\n');
}

const args = process.argv.slice(2);
if (new Set(args).size !== args.length || args.some(arg=>!['--rehearse','--json'].includes(arg))) {
  console.error('用法：node tools/compat/pack.mjs [--rehearse] [--json]');
  process.exitCode = 2;
} else {
  try {
    const report = probe(args.includes('--rehearse'));
    console.log(args.includes('--json') ? JSON.stringify(report) : describe(report));
  } catch {
    console.error('离线合成验证失败：'+stage);
    process.exitCode = 1;
  }
}
