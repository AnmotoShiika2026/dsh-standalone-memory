import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildMatrix} from '../tools/compat/matrix.mjs';

const root = realpathSync.native(fileURLToPath(new URL('..',import.meta.url)));
const json = file => JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
const manifest = json('../package.json');
const matrix = buildMatrix(json('../tools/compat/versions.json'),manifest,process.versions.node);
const seed = ['settings','save','verified-read','unload'];
const reopen = ['reopen','recall','profile-isolation','workspace-isolation','refusal','withdrawal'];

// Inspect real child calls in memory. A failed observation must not be caught as
// an expected CLI error. Only emit a digest, size and count to the test parent.
async function observe(mode,seed,reopen) {
  const {default:cp} = await import('node:child_process');
  const {syncBuiltinESMExports} = await import('node:module');
  const {existsSync,readFileSync,realpathSync,writeFileSync} = await import('node:fs');
  const {basename,dirname,join} = await import('node:path');
  const {createHash} = await import('node:crypto');
  const {isDeepStrictEqual:equal} = await import('node:util');
  const run = cp.spawnSync, root = realpathSync.native(process.cwd());
  const tracks = ['minimum','stable','prerelease'];
  const ids = new Set();
  let tmp,bytes,first,runId,calls=0;
  const check = ok => { if (!ok) process.exit(97); };
  process.on('exit',()=>{
    if (tmp && existsSync(tmp)) process.exitCode=96;
    const sha256 = bytes && createHash('sha256').update(bytes).digest('hex');
    process.stderr.write('\n'+JSON.stringify({calls,sha256,bytes:bytes?.length}));
  });
  cp.spawnSync = (cmd,args,opts) => {
    const i = calls++, {env,cwd} = opts;
    check(mode!=='invalid' && i<=12 && env.npm_config_offline==='true');
    check(!env.COMPAT_TEST_PARENT && !env.npm_config_registry && !env.NODE_OPTIONS);
    if (i===0) {
      check(cmd==='npm pack --offline --ignore-scripts --json' && !args.length && cwd===root);
      tmp = env.HOME;
      check(dirname(tmp)===root && /^\.compat-pack-[A-Za-z0-9_-]{6}$/.test(basename(tmp)));
      check(env.npm_config_pack_destination===tmp);
      const out = run(cmd,args,opts);
      check(out.status===0);
      const [{filename}] = JSON.parse(out.stdout);
      check(basename(filename)===filename);
      bytes = readFileSync(join(tmp,filename));
      return out;
    }
    const home = join(tmp,tracks[Math.floor((i-1)/4)]);
    for (const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA','npm_config_pack_destination']) check(env[key]===home);
    check(env.DSH_HOME===join(home,'synthetic') && env.npm_config_cache===join(home,'cache'));
    const phase = (i-1)%4<2 ? 'seed' : 'reopen';
    if (i%2) {
      check(cmd==='tar' && equal(args,['-xzf','-']) && cwd===join(home,phase) && bytes.equals(opts.input));
      if (mode==='reextract' && i===3) return {status:1,signal:null,stdout:'PRIVATE',stderr:cwd};
      if (mode==='incomplete' && i===3) args=[...args,'package/package.json'];
      const out = run(cmd,args,opts);
      check(out.status===0);
      return out;
    }
    if (phase==='seed') {
      runId=args[2];
      check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(runId) && !ids.has(runId));
      ids.add(runId);
    }
    if (mode==='history' && i===8) {
      const path=join(home,'history.json');
      const history=JSON.parse(readFileSync(path,'utf8'));
      history.runId=JSON.parse(first.stdout).runId;
      writeFileSync(path,JSON.stringify(history));
    }
    check(cmd===process.execPath && cwd===home && equal(args,['--no-warnings','packed-probe.mjs',runId,phase]));
    const out = run(cmd,args,opts);
    if ((mode==='incomplete' && i===4) || (mode==='history' && i===8)) { check(out.status===1); return out; }
    check(out.status===0 && equal(JSON.parse(out.stdout),{phase,runId,passed:phase==='seed'?seed:reopen}));
    if (i===2) first=out;
    return mode==='stale' && i===6 ? {...first,stderr:'PRIVATE'} : out;
  };
  syncBuiltinESMExports();
}

function launch(mode,args=['--rehearse','--json']) {
  const script = `await (${observe})(...${JSON.stringify([mode,seed,reopen])});`;
  const res = spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(script),'tools/compat/pack.mjs',...args],{
    cwd:root,encoding:'utf8',timeout:120000,env:{...process.env,COMPAT_TEST_PARENT:'PRIVATE',
      DSH_HOME:'not-absolute',npm_config_registry:'https://invalid.example/'},
  });
  assert.ifError(res.error);
  const split = res.stderr.lastIndexOf('\n');
  assert.ok(split>=0);
  return {...res,stderr:res.stderr.slice(0,split).trim(),log:JSON.parse(res.stderr.slice(split+1))};
}

test('one pack drives three independent lanes with a fresh extraction for every phase',()=>{
  const {status,stdout,stderr,log:{calls,...digest}}=launch('success');
  assert.equal(status,0);
  assert.equal(stderr,'');
  assert.equal(calls,13);
  assert.deepEqual(JSON.parse(stdout),{...matrix,evidence:'isolated-rehearsal',platform:process.platform,arch:process.arch,
    artifact:{name:manifest.name,version:manifest.version,...digest},
    drills:matrix.tracks.map(({track})=>({track,passed:[...seed,...reopen,'fresh-extraction']}))});
  assert.equal(matrix.releaseReady,false);
  assert.deepEqual(matrix.tracks.map(t=>t.track),['minimum','stable','prerelease']);
  for (const t of matrix.tracks) {
    assert.deepEqual([t.installed,t.active,t.artifact,t.capabilities,t.behavior],[null,null,null,'unverified','unverified']);
  }
});

for (const [mode,calls,stage] of [
  ['stale',7,'seed'],      // first track's successful receipt replaces the second track's own
  ['history',9,'reopen'], // another lane's ID on otherwise valid history
  ['reextract',4,'extract'], // failed second extraction with private output
  ['incomplete',5,'reopen'], // only the manifest extracted; never fall back to seed/source
]) {
  test(`rehearsal rejects ${mode} without partial output`,()=>{
    const res=launch(mode,['--json','--rehearse']);
    assert.equal(res.status,1);
    assert.equal(res.log.calls,calls);
    assert.equal(res.stdout,'');
    assert.equal(res.stderr,'离线合成验证失败：'+stage);
  });
}

test('invalid rehearsal options fail before spawning and never echo input',()=>{
  for (const args of [['--rehearse','--rehearse'],['--json','--json'],['--rehearse','--rehearse','--json'],
    ['--rehearse','--PRIVATE'],['--PRIVATE','--rehearse'],['--json','--PRIVATE'],['--rehearse','--json=PRIVATE'],
    ['--rehearse','--json','PRIVATE'],['--rehearse',''],['--rehearse','--help'],['--rehearse','--JSON'],['--rehearse','--']]) {
    const res=launch('invalid',args);
    assert.equal(res.status,2);
    assert.deepEqual(res.log,{calls:0});
    assert.equal(res.stdout,'');
    assert.equal(res.stderr,'用法：node tools/compat/pack.mjs [--rehearse] [--json]');
  }
});
