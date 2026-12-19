// Copied beside our own unpacked tarball, never run against the checkout entry.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const base = realpathSync.native(process.cwd());
const phase = process.argv.at(-1);
assert.ok(phase === 'seed' || phase === 'reopen');
const drill = process.argv.length === 4;
const runId = drill ? process.argv[2] : undefined;
assert.ok(drill || process.argv.length === 3);
if (drill) {
  assert.match(runId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.ok(['minimum','stable','prerelease'].includes(basename(base)));
  assert.equal(process.env.HOME,base);
}
assert.match(basename(drill ? dirname(base) : base),/^\.compat-pack-[A-Za-z0-9_-]{6}$/);
assert.equal(dirname(fileURLToPath(import.meta.url)),base);
assert.equal(process.env.DSH_HOME,join(base,'synthetic'));
const {host} = await import('./companion-probe-host.mjs');
const entry = drill ? `./${phase}/package/index.mjs` : './package/index.mjs';
const {apply,name} = await import(entry);
assert.equal(name,'dsh-standalone-memory');
const workspace = join(base,'workspace');
const note = '我在花市买的风铃是浅绿色的。';
const preference = '我的观星手套一直喜欢绒布。';
const ask = '我的观星手套现在喜欢哪种？';
const signal = new AbortController().signal;
const call = async (h,agent,key,args = {}) => JSON.parse(await h.tools.get('stm_'+key).execute(args,{agent,signal}));

function boot(cwd,profile = 'probe') {
  const configured = [], cleanup = [];
  const h = host((ctx,config) => {
    const get = ctx.get;
    ctx.get = key => key === 'profileContext' ? {name:profile,dir:cwd} : get(key);
    ctx.get('settings').configure = value => configured.push(value);
    ctx.effect = setup => cleanup.push(setup());
    apply(ctx,config);
  },cwd);
  assert.deepEqual(configured,[{auto:false}]);
  assert.ok(cleanup.length);
  h.dispose = async () => {
    assert.equal(h.warnings,0);
    for (const fn of cleanup.reverse()) await fn();
    await assert.rejects(call(h,{id:'writer'},'read',{id:'old'}),/unavailable/);
    assert.equal(h.warnings,0);
  };
  return h;
}

function verify(row,id,seq) {
  assert.equal(row.id,id);
  assert.equal(row.sourceStatus,'verified');
  assert.equal(row.text,note);
  assert.deepEqual(row.source,{kind:'host-user-quote',sessionId:'writer',seq,block:0,utf16Offset:0,utf16Length:note.length});
}

async function seed() {
  const h = boot(workspace);
  const a = await h.admit('writer',note);
  const {id} = await call(h,a.agent,'save',{text:note});
  assert.ok(id);
  verify(await call(h,a.agent,'read',{id}),id,a.user);
  await a.finish('好的。');
  const b = await h.admit('writer',preference);
  await b.finish('收到。');
  // Only synthetic host history and identifiers cross this boundary. Never replay admission.
  writeFileSync('history.json',JSON.stringify({runId,id,seq:a.user,prefSeq:b.user,events:b.s.events}),{flag:'wx'});
  await h.dispose();
  return ['settings','save','verified-read','unload'];
}

async function reopen() {
  const history = JSON.parse(readFileSync('history.json','utf8'));
  assert.equal(history.runId,runId);
  const {id,seq,prefSeq,events} = history;
  for (const [cwd,profile,owner] of [[workspace,'probe',true],[workspace,'other',false],[join(base,'other'),'probe',false]]) {
    const h = boot(cwd,profile);
    // Even with identical session IDs and source text, another domain must not see the DB row.
    h.ctx.sessions.set('writer',{id:'writer',header:{id:'writer',cwd},events,seq:events.length,
      inheritedEventCount:0,eventAt:i=>events[i],isOwnSeq:i=>!!events[i],
      surface:{nodes:events.filter(e=>e.surfaceOp==='append').map(e=>e.seq)}});
    const q = await h.admit('reader',ask);
    const row = await call(h,q.agent,'read',{id});
    const hits = await call(h,q.agent,'recall_current');
    if (owner) {
      verify(row,id,seq);
      assert.equal(hits.length,1);
      assert.equal(hits[0].currentValue,'绒布');
      assert.equal(hits[0].summary,preference);
      assert.equal(hits[0].source.sessionId,'writer');
      assert.equal(hits[0].source.seq,prefSeq);
    } else {
      assert.equal(row,null);
      assert.deepEqual(hits,[]);
    }
    await q.finish('收到。');
    await h.dispose();
  }
  const {checkPrivacy} = await import('./compat-privacy-fixture.mjs');
  const h = boot(join(base,'privacy'));
  await checkPrivacy(h);
  await h.dispose();
  return ['reopen','recall','profile-isolation','workspace-isolation','refusal','withdrawal'];
}

const passed = await (phase === 'seed' ? seed() : reopen());
process.stdout.write(JSON.stringify({phase,passed,runId}));
