import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = realpathSync.native(fileURLToPath(new URL('..',import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const filename = `${pkg.name}-${pkg.version}.tgz`;
const bytes = 'synthetic package';
const item = {filename,size:bytes.length,integrity:'sha512-'+createHash('sha512').update(bytes).digest('base64')};
const listing = JSON.stringify([item]);
const sentinel = mkdtempSync(join(root,'.compat-pack-'));
after(() => {
  assert.equal(dirname(sentinel),root);
  assert.equal(realpathSync.native(sentinel),sentinel);
  rmSync(sentinel,{recursive:true});
});
writeFileSync(join(sentinel,'keep'),'untouched');

// Run in the CLI process before module evaluation. Fail the test out of band:
// throwing an assertion inside spawnSync could be swallowed by the CLI's catch.
async function guard() {
  const {default:cp} = await import('node:child_process');
  const {syncBuiltinESMExports,createRequire} = await import('node:module');
  const {existsSync,writeFileSync,realpathSync} = await import('node:fs');
  const {join,dirname,basename,sep} = await import('node:path');
  const spec = JSON.parse(process.env.PACK_FAULT);
  const root = realpathSync.native(process.cwd());
  const stop = () => process.exit(97);
  const keys = 'HOME USERPROFILE TEMP TMP TMPDIR APPDATA LOCALAPPDATA DSH_HOME npm_config_cache npm_config_userconfig npm_config_globalconfig npm_config_pack_destination'.split(' ');
  const allowed = new Set([...keys,'PATH','SystemRoot','ComSpec','PATHEXT','npm_config_offline','npm_config_update_notifier']);
  let count = 0, tmp;
  process.on('exit',()=>{
    if (count !== spec.calls || (tmp && existsSync(tmp))) process.exitCode = 96;
  });
  cp.spawnSync = (command,args,{env,cwd,timeout}) => {
    if (++count > spec.calls || !(timeout > 0)) stop();
    if (count === 2) {
      if (command !== 'tar' || cwd !== tmp || env.TEMP !== tmp || env.PACK_FAULT) stop();
      return {status:1,signal:null,stdout:'PRIVATE',stderr:'PRIVATE'};
    }
    if (command !== 'npm pack --offline --ignore-scripts --json' || args.length || cwd !== root) stop();
    tmp = env.TEMP;
    if (dirname(tmp) !== root || !/^\.compat-pack-[a-zA-Z0-9_-]{6}$/.test(basename(tmp)) ||
        realpathSync.native(tmp) !== tmp || tmp === spec.sentinel) stop();
    if (Object.keys(env).some(k=>!allowed.has(k)) || env.npm_config_pack_destination !== tmp ||
        env.npm_config_offline !== 'true' || env.npm_config_update_notifier !== 'false' ||
        keys.some(k=>env[k] !== tmp && !env[k]?.startsWith(tmp+sep))) stop();
    writeFileSync(join(tmp,'marker'),'synthetic',{flag:'wx'});
    if (!spec.missing) writeFileSync(join(tmp,spec.filename),spec.bytes,{flag:'wx'});
    const {throws,error,...result} = spec.result;
    if (throws) throw Error('PRIVATE');
    if (error) result.error = Object.assign(Error('PRIVATE'),{code:error});
    return result;
  };
  const load = createRequire(process.argv[1]);
  for (const key of ['exec','execSync','execFile','execFileSync','fork','spawn']) cp[key] = stop;
  for (const name of ['http','https','http2','net','tls','dns','dgram','worker_threads']) {
    const mod = load('node:'+name);
    for (const key of ['request','get','connect','createConnection','lookup','resolve','createSocket','Worker']) {
      if (typeof mod[key] === 'function') mod[key] = stop;
    }
  }
  globalThis.fetch = stop;
  syncBuiltinESMExports();
}
const preload = 'data:text/javascript,'+encodeURIComponent(`await (${guard})();`);
function check(result,{args=['--json'],calls=1,missing=false}={}) {
  const spec = {calls,missing,filename,bytes,sentinel,result:{status:0,signal:null,stdout:listing,stderr:'PRIVATE',...result}};
  const run = spawnSync(process.execPath,['--import',preload,'tools/compat/pack.mjs',...args],{
    cwd:root,encoding:'utf8',timeout:15000,env:{...process.env,HOME:sentinel,TEMP:sentinel,TMP:sentinel,
      DSH_HOME:sentinel,USERPROFILE:sentinel,PACK_FAULT:JSON.stringify(spec)},
  });
  assert.ifError(run.error);
  assert.equal(run.status,calls ? 1 : 2,run.stderr);
  assert.equal(run.stdout,'');
  if (calls) assert.equal(run.stderr.trim(),'离线合成验证失败：'+(calls === 1 ? 'pack' : 'extract'));
  else assert.equal(run.stderr.trim(),'用法：node tools/compat/pack.mjs [--rehearse] [--json]');
  assert.equal(readFileSync(join(sentinel,'keep'),'utf8'),'untouched');
}

test('invalid options fail before spawning and never echo input',()=>{
  for (const args of [['--PRIVATE'],['PRIVATE'],['--json','--json'],['--json=PRIVATE'],['--json','PRIVATE'],
    ['-j'],['--JSON'],['--help'],[''],['--'],['--','--json']]) check({},{args,calls:0});
});
test('spawn errors, timeouts, signals and nonzero status are not successful packs',()=>{
  for (const result of [{status:null,error:'ENOENT'},{throws:true},{status:1},
    {status:null,signal:'SIGTERM',error:'ETIMEDOUT',stdout:'PRIVATE'},{status:null,signal:'SIGKILL',stdout:'PRIVATE'}]) check(result);
});
test('invalid or missing npm evidence cannot reach extraction',()=>{
  for (const stdout of ['', 'PRIVATE','[{"filename":',JSON.stringify(item),'[]',JSON.stringify([item,item])]) check({stdout});
  for (const delta of [{filename:'PRIVATE.tgz'},{filename:'../PRIVATE.tgz'},{size:0},{integrity:'sha512-PRIVATE'},
    {integrity:'sha512-'+createHash('sha512').update('other').digest('base64')}]) check({stdout:JSON.stringify([{...item,...delta}])});
  check({},{missing:true});
});
test('zero status cannot override errors or signals',()=>{
  for (const result of [{error:'ETIMEDOUT'},{signal:'SIGTERM'},{error:'ETIMEDOUT',signal:'SIGKILL'}]) check(result);
});
test('valid listing followed by tar failure cannot pass',()=>check({},{calls:2}));
test('human report also fails closed',()=>check({status:null,error:'ENOENT'},{args:[]}));

test('unreviewed target data stops the rehearsal before packing or emitting any evidence',()=>{
  const guard = [
    "import fs from 'node:fs';",
    "import cp from 'node:child_process';",
    "import {syncBuiltinESMExports} from 'node:module';",
    'const read=fs.readFileSync;',
    'fs.readFileSync=(file,...args)=>{',
    '  const value=read(file,...args);',
    "  if(!String(file).endsWith('versions.json'))return value;",
    '  const data=JSON.parse(value);',
    "  data.versions.push('0.9.1-private');",
    '  return JSON.stringify(data);',
    '};',
    'cp.spawnSync=()=>process.exit(98);',
    'syncBuiltinESMExports();',
  ].join('\n');
  const res=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(guard),
    'tools/compat/pack.mjs','--rehearse','--json'],{cwd:root,encoding:'utf8',timeout:15000});
  assert.ifError(res.error);
  assert.equal(res.status,1);
  assert.equal(res.stdout,'');
  assert.equal(res.stderr.trim(),'离线合成验证失败：prepare');
});
