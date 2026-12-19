import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {settingsService,profileContext,profileName,optionalProfileContext,sessionsService,
  loadedSession,isLoadedSession,sessionPersistence,optionalSessionPersistence,
  sessionProjectionCache,workspaceRegistry,requireStartupSettings,registerSystemPrompt,registerHostTool,readSessionPersistence,
  hostActive,hostEffect,hostWarn,readSessionView,injectConsole} from '../modules/host/host-adapter.mjs';
import {verified} from '../modules/archive/archive-host.mjs';
import {nativeDirectory} from '../modules/console/profile-directory.mjs';
import {storeServices} from '../modules/store.mjs';

class Host {
  #services = new Map();
  sessions = new Map();
  get(name) { return this.#services.get(name); }
  set(name,value) { this.#services.set(name,value); }
}

test('host access keeps receivers and resolves replacements without an implicit fallback', () => {
  const ctx = new Host();
  let lookups = 0;
  ctx.set('sessionPersistence', {get identity() { lookups++; return 'old'; }});
  const id = 'synthetic-sid', first = {id}, replacement = {id};
  ctx.sessions.set(id,first);
  const capturedSessions = sessionsService(ctx);
  const capturedPersistence = sessionPersistence(ctx);
  assert.equal(loadedSession(ctx,id),first);
  assert.equal(isLoadedSession(ctx,first),true);
  assert.equal(loadedSession(ctx,'missing'),undefined);
  assert.equal(lookups,0);
  ctx.sessions = new Map([[id,replacement]]);
  ctx.set('sessionPersistence',{identity:'new'});
  assert.equal(capturedSessions.get(id),first);
  assert.equal(loadedSession(ctx,id),replacement);
  assert.equal(isLoadedSession(ctx,first),false);
  assert.equal(capturedPersistence.identity,'old');
  assert.equal(sessionPersistence(ctx).identity,'new');
  assert.equal(optionalSessionPersistence(ctx),sessionPersistence(ctx));
  const fresh = { get(id) { return id === 'copy' ? { ...first, id: 'copy' } : undefined; } };
  assert.equal(isLoadedSession({ sessions: fresh }, { ...first, id: 'copy' }), false);

  const profile = {name:'synthetic-a'}, settings = {}, cache = {}, registry = {};
  ctx.set('profileContext',profile);
  ctx.set('settings',settings);
  ctx.set('sessionProjectionCache',cache);
  ctx.set('workspaceRegistry',registry);
  assert.equal(profileContext(ctx),profile);
  assert.equal(optionalProfileContext(ctx),profile);
  assert.equal(profileName(ctx),'synthetic-a');
  ctx.set('profileContext',{name:'synthetic-b'});
  assert.equal(profileName(ctx),'synthetic-b');
  assert.equal(settingsService(ctx),settings);
  assert.equal(sessionProjectionCache(ctx),cache);
  assert.equal(workspaceRegistry(ctx),registry);
});

test('optional and required service calls retain their original absent-get behavior', () => {
  assert.equal(optionalProfileContext({}),undefined);
  assert.equal(optionalSessionPersistence({}),undefined);
  assert.throws(() => profileContext({}),TypeError);
  assert.throws(() => sessionPersistence({}),TypeError);
  const ctx = new Host();
  assert.equal(profileName(ctx),undefined);
  assert.equal(sessionPersistence(ctx),undefined);
});

test('startup settings are classified before the existing configure call', () => {
  const calls = [];
  const settings = {configure(options) { assert.equal(this,settings); calls.push(options); }};
  const ctx = {get(name) { return name === 'settings' ? settings : undefined; }};
  const startup = requireStartupSettings(ctx);
  startup.configure({auto:false});
  assert.deepEqual(calls, [{auto:false}]);
  assert.throws(() => requireStartupSettings({get(){ return {}; }}), error => error.code === 'host_settings_unsupported');
  assert.throws(() => requireStartupSettings({}), error => error.code === 'host_settings_missing');
  const denied = {get(){ throw new Error('C:\\secret\\profile'); }};
  assert.throws(() => requireStartupSettings(denied), error => error.code === 'host_settings_unavailable' && !String(error.message).includes('secret'));
});

test('prompt registration preserves the section and classifies host failure', () => {
  const seen = [];
  const section = {name:'synthetic', text() { return 'same'; }};
  const prompt = {context(value) { seen.push(value); return 'registered'; }};
  assert.equal(registerSystemPrompt(prompt, section), 'registered');
  assert.equal(seen[0], section);
  assert.throws(() => registerSystemPrompt({}, section), error => error.code === 'host_prompt_missing');
  assert.throws(() => registerSystemPrompt({context() { throw new Error('secret title'); }}, section),
    error => error.code === 'host_prompt_unavailable' && !String(error.message).includes('secret'));
  assert.throws(() => registerSystemPrompt({context() { throw Object.assign(new Error('stop'), {name:'AbortError'}); }}, section),
    error => error.code === 'host_prompt_rejected');
});

test('tool registration preserves the definition and classifies host failure', () => {
  const tool = {name:'synthetic', execute() { return 'same'; }};
  const host = {register(value) { assert.equal(value, tool); return 'registered'; }};
  assert.equal(registerHostTool(host, tool), 'registered');
  assert.throws(() => registerHostTool({}, tool), error => error.code === 'host_tool_missing');
  assert.throws(() => registerHostTool({register() { throw new Error('late registration'); }}, tool), error => error.code === 'host_tool_unavailable' && !String(error).includes('late registration'));
});

test('cold persistence reader rejects a missing service without exposing details', () => {
  assert.throws(() => readSessionPersistence({get(){}}), error => error.code === 'host_persistence_missing' && error.message === 'Host persistence unavailable');
  assert.throws(() => readSessionPersistence({get: key => key === 'sessionPersistence' ? {} : undefined}).identity, error => error.code === 'host_persistence_missing');
  const calls = [], signal = new AbortController().signal;
  const service = {
    identity: 'synthetic',
    stat(id, options) { calls.push(['stat', id, options.signal]); return {revision:'v1',formatStatus:'current'}; },
    open(id, access) { calls.push(['open', id, access]); return {id,access,close(){}}; },
    list(options) { calls.push(['list', options.limit]); return ['row']; },
  };
  const reader = readSessionPersistence({get: key => key === 'sessionPersistence' ? service : undefined});
  assert.equal(reader.identity, 'synthetic');
  assert.equal(reader.stat('id', {signal}).revision, 'v1');
  const handle = reader.open('id', 'read');
  assert.equal(handle.access, 'read');
  handle.close();
  assert.deepEqual(reader.list({limit: 1}), ['row']);
  assert.deepEqual(calls, [['stat', 'id', signal], ['open', 'id', 'read'], ['list', 1]]);
  assert.throws(()=>reader.stat('id',{signal:'signal'}),{code:'host_persistence_unsupported'});
  assert.throws(()=>reader.open('id','write'),{code:'host_persistence_rejected'});
  service.stat=()=> 'snapshot';
  assert.throws(()=>reader.stat('id'),{code:'host_persistence_unsupported'});
});

test('cold persistence reader keeps a service that lacks an unused method', () => {
  const service = { identity: 'partial', stat() { return {revision:'v1',formatStatus:'current'}; } };
  const reader = readSessionPersistence({get: key => key === 'sessionPersistence' ? service : undefined});
  assert.equal(reader.identity, 'partial');
  assert.equal(reader.stat('id').revision, 'v1');
  assert.throws(() => reader.list(), error => error.code === 'host_persistence_missing' && error.message === 'Host persistence unavailable');
});

const cwd = fs.realpathSync.native(process.cwd());
const text = 'A synthetic archive fixture';
const event = {seq:0,time:1,type:'user/message',surfaceOp:'append',data:{
  id:'message',role:'user',source:{kind:'user'},content:[{type:'text',text}],
}};
const row = {sid:'cold',seq:0,ts:1,userSeq:0,role:'user',text,
  digest:createHash('sha256').update(text).digest('hex')};

test('a later human event with uncertain provenance blocks archive verification', async () => {
  const events = [event];
  const local = {id:row.sid, get seq(){return events.length;}, isOwnSeq:n=>!!events[n], eventAt:n=>events[n]};
  assert.equal(await verified({},local,{},row), text);
  for (const changed of [{sourceEventSeqs:[0]}, {surfaceOp:'replace'}]) {
    events[1] = {...event,seq:1,...changed};
    assert.equal(await verified({},local,{},row), null);
  }
});

test('archive verification reads only through the chosen route and rejects changed persistence identity', async () => {
  const ctx = new Host(), header = {id:'cold',cwd}, s = {id:'live',header:{id:'live',cwd}};
  const calls = [];
  assert.equal(await verified(ctx,s,{},row),null);
  for (const change of ['stable', 'identity', 'revision']) {
    let revision = 'v1';
    const persistence = {
      identity:Symbol('synthetic'),
      stat(id) { assert.equal(this,persistence); calls.push(['stat',id]); return {revision,header,formatStatus:'current'}; },
      open(id,mode) {
        assert.equal(this,persistence); calls.push(['open',id,mode]);
        return {id,access:mode,header,inheritedEventCount:0,
          read(offset,n) { calls.push(['read',offset,n]); return {events:[event]}; },
          close() {
            calls.push(['close']);
            if (change === 'identity') ctx.set('sessionPersistence',{identity:Symbol('replacement')});
            if (change === 'revision') revision = 'v2';
          },
        };
      },
    };
    ctx.set('sessionPersistence',persistence);
    assert.equal(await verified(ctx,s,{},row),change === 'stable' ? text : null, change);
    const expected = [['stat','cold'],['open','cold','read'],['read',0,64],['close']];
    // Do not call the old service again once close() has replaced its identity.
    if (change !== 'identity') expected.push(['stat','cold']);
    assert.deepEqual(calls.splice(0),expected,change);
  }
  const ownSession = {...s,seq:1,isOwnSeq:n=>n===0,eventAt:n=>n===0?event:undefined};
  assert.equal(await verified({get(){assert.fail('Own events must not resolve persistence');}},ownSession,{}, {...row,sid:'live'}),text);
});

for (const loaded of [true,false]) for (const mode of ['modern','both','miss','throws','invalid','legacy']) {
  test(`directory title ${loaded?'live':'cold'} ${mode}`,async()=>{
    const ctx=new Host(),id='synthetic-directory',header={id,cwd,createdAt:1};
    const receipt={id,cwd,born:1,title:'历史标题'};
    const calls=[];
    if(loaded)ctx.sessions.set(id,{id,header,inheritedEventCount:0});
    ctx.sessions.list=()=>[...ctx.sessions.values()];
    ctx.set('sessionPersistence',{identity:Symbol(),list:()=>[{header,revision:'r',formatStatus:'current'}],
      open(){calls.push('open');throw Error('unexpected log read');}});
    const modern={getProjectionsFromCache(...args){
      calls.push(['new',this===modern,args]);
      if(mode==='throws')throw Error('synthetic cache failure');
      if(mode==='miss')return undefined;
      return {values:{title:mode==='invalid'?'  ':'新标题'}};
    }};
    const legacy={cachedSnapshot(...args){calls.push(['old',this===legacy,args]);return {values:{title:'过期标题'}};}};
    if(mode!=='legacy')ctx.set('sessionProjections',modern);
    if(mode!=='modern')ctx.set('sessionProjectionCache',legacy);
    const dir=nativeDirectory(ctx,{owner:'synthetic',same:()=>true,get:()=>receipt,all:()=>[receipt]});
    const {items}=await dir.catalog(1);
    const title=mode==='legacy'?'过期标题':['modern','both'].includes(mode)?'新标题':'历史标题';
    assert.deepEqual(items,[{id,cwd,title,loaded}]);
    assert.deepEqual(calls,[[mode==='legacy'?'old':'new',true,[header,['title']]]]);
  });
}

test('view and persistence check exactly the method and identity they use', () => {
  let identities = 0, calls = 0;
  const service = {get identity(){identities++; return 1;}, get stat(){calls++; return function(){return {formatStatus:'current',revision:this === service?'bound':'other'};};}};
  const reader = readSessionPersistence({get:()=>service});
  assert.equal(reader.identity,1);
  assert.equal(reader.stat().revision,'bound');
  assert.equal(calls,1);
  assert.equal(identities,3); // one explicit read and one check on each side of the call
  Object.defineProperty(service,'identity',{value:2});
  assert.throws(()=>reader.stat(),{code:'host_persistence_rejected'});
  const view = readSessionView({eventAt:n=>({seq:n}),isOwnSeq:()=>Promise.resolve(false)});
  assert.equal(view.eventAt(3).seq,3);
  assert.throws(()=>view.isOwnSeq(3), {code:'host_session_view_unsupported'});
  assert.throws(()=>view.surface, {code:'host_session_view_missing'});
  assert.throws(()=>readSessionPersistence({get(){throw Error('secret');}}), {code:'host_persistence_unavailable'});
  assert.throws(()=>requireStartupSettings({get:()=>({get configure(){throw Error('secret');}})}), {code:'host_settings_unavailable'});
});

test('activity reader returns fixed states and does not continue on a thrown host', () => {
  assert.deepEqual(hostActive({}), { active: null, state: 'missing' });
  assert.deepEqual(hostActive({ isActive: 'later' }), { active: null, state: 'unsupported' });
  assert.deepEqual(hostActive({ isActive() { return false; } }), { active: false, state: 'available' });
  assert.deepEqual(hostActive({ isActive() { return undefined; } }), { active: null, state: 'unsupported' });
  const thrown = hostActive({ isActive() { throw new Error('synthetic activity secret'); } });
  assert.equal(thrown.active, null);
  assert.equal(thrown.state, 'rejected');
  assert.equal(JSON.stringify(thrown).includes('secret'), false);
});

test('optional activity absent from a Cordis-shaped context is never read', () => {
  let reads = 0;
  const ctx = new Proxy({}, {get(_target, key) {
    if (key === 'isActive') { reads++; throw new Error('cannot get without inject'); }
  }});
  assert.deepEqual(hostActive(ctx), {active:null, state:'missing'});
  assert.equal(reads, 0);

  const unavailable = new Proxy({}, {has() { throw new Error('synthetic reflection failure'); }});
  assert.deepEqual(hostActive(unavailable), {active:null, state:'unavailable'});
});

test('startup lifecycle effect fails closed and a missing logger does not throw', () => {
  const ctx = { effect(stop) { this.registered = stop; return 'registered'; } };
  assert.equal(hostEffect(ctx, () => 'stop'), 'registered');
  assert.equal(typeof ctx.registered, 'function');
  assert.throws(() => hostEffect({}, () => 'stop'), error => error.code === 'host_lifecycle_missing');
  const timeout = Object.defineProperty({}, 'effect', { get() { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); } });
  assert.throws(() => hostEffect(timeout, () => 'stop'), error => error.code === 'host_lifecycle_timeout');
  assert.equal(hostWarn({}, 'module failed'), 'missing');
  const notes = [];
  assert.equal(hostWarn({ logger: { warn(text) { notes.push(text); } } }, 'module failed'), 'available');
  assert.deepEqual(notes, ['standalone-memory: module failed']);
});
test('session view methods keep their receiver and reject a partial view', () => {
  const calls = [];
  const session = {
    surface: { nodes: [1] },
    eventAt(seq) { calls.push(['event', this, seq]); return { seq }; },
    isOwnSeq(seq) { calls.push(['own', this, seq]); return seq === 1; },
  };
  const view = readSessionView(session);
  assert.deepEqual(view.eventAt(1), { seq: 1 });
  assert.equal(view.isOwnSeq(1), true);
  assert.deepEqual(calls, [['event', session, 1], ['own', session, 1]]);
  assert.throws(() => readSessionView({ surface: {}, eventAt() {}, isOwnSeq: 'no' }),
    error => error.code === 'host_session_view_unsupported');
  assert.throws(() => readSessionView({ get surface() { throw Error('C:\\secret'); }, eventAt() {}, isOwnSeq() {} }).surface,
    error => error.code === 'host_session_view_unavailable' && !String(error.message).includes('secret'));
});

test('lifecycle, prompt and tool accept callable cleanups without reading then', () => {
  const cleanup = () => {};
  Object.defineProperty(cleanup, 'then', {get(){throw Error('must not read cleanup then');}});
  const ctx = {effect(setup){setup(); return cleanup;}};
  assert.equal(hostEffect(ctx, () => () => {}), cleanup);
  assert.equal(registerSystemPrompt({context: () => cleanup}, {}), cleanup);
  assert.equal(registerHostTool({register: () => cleanup}, {}), cleanup);
  assert.throws(() => hostEffect({effect: () => ({then(){}})}, () => {}), {code:'host_lifecycle_unsupported'});
  assert.throws(() => registerSystemPrompt({context: () => ({then(){}})}, {}), {code:'host_prompt_unsupported'});
  assert.throws(() => registerHostTool({register: () => ({then(){}})}, {}), {code:'host_tool_unsupported'});
});

test('startup does not accept an explicit negative registration acknowledgement', () => {
  assert.throws(()=>hostEffect({effect:()=>false},()=>{}), {code:'host_lifecycle_rejected'});
  assert.throws(()=>requireStartupSettings({get:()=>({configure:()=>false})}).configure({}), {code:'host_settings_rejected'});
  assert.throws(()=>registerHostTool({register:()=>false},{}), {code:'host_tool_rejected'});
  assert.throws(()=>registerSystemPrompt({context:()=>false},{}), {code:'host_prompt_rejected'});
});

function registrationHome(t) {
  const root = fs.mkdtempSync('./.synthetic-inject-'), before = process.env.DSH_HOME;
  process.env.DSH_HOME = fs.realpathSync(root);
  t.after(()=>{
    if (before == null) delete process.env.DSH_HOME; else process.env.DSH_HOME = before;
    fs.rmSync(root,{recursive:true,force:true});
  });
}

test('console injection recognizes only a parent-owned RC4 fiber receipt', () => {
  const then = () => { throw Error('fiber receipt must not be awaited'); };
  const ctx = {inject(_deps, callback) { callback(child); return receipt; }};
  const dispose = () => {};
  const fiber = {parent:ctx, ctx:null, dispose};
  const child = {fiber}; fiber.ctx = child;
  const receipt = Object.assign(Object.create(fiber), {then});
  let scope;
  injectConsole(ctx, value => { scope = value; });
  assert.equal(scope, child);
  for (const value of [{then, dispose}, Object.assign(Object.create({...fiber,parent:{}}), {then}), Promise.resolve()]) {
    ctx.inject = () => value;
    assert.throws(() => injectConsole(ctx, () => {}), {code:'host_console_unsupported'});
  }
});

test('injection returning a pending result revokes even a synchronously bound console', async t => {
  const {host} = await import('./companion-probe-host.mjs');
  const {apply} = await import('../index.mjs');
  const {compatibilitySnapshot} = await import('../modules/host/diagnostics.mjs');
  registrationHome(t);
  const peer = {principal:{kind:'owner'}};
  let handler, ctx, released = 0, setup;
  const services = {
    connection:{browserPeer:peer, register(_ctx,_path,fn){handler=fn;return ()=>released++;}},
    webServer:{host:'127.0.0.1',server:{address:()=>({address:'127.0.0.1'})}},
  };
  const scope = {get:key=>services[key]};
  host((c,config)=>{
    ctx=c;
    c.inject = (deps,fn)=>{ assert.deepEqual(deps,['connection','webServer']); setup=fn; fn(scope); return Promise.resolve(); };
    apply(c,config);
  },process.env.DSH_HOME);
  t.after(()=>ctx.cleanup());
  const result = await handler('dispatch',{op:'compatibility'},new AbortController().signal,peer);
  assert.deepEqual(result.value,{ok:false,error:'unavailable'});
  assert.equal(setup(scope),undefined);
  assert.equal(released,1);
  assert.equal(compatibilitySnapshot(ctx).mode,'degraded');
  assert.equal(compatibilitySnapshot(ctx).capabilities.find(c=>c.name==='console').state,'unsupported');
});

test('unload during prompt rendering suppresses a previously eligible hint', async t => {
  const {host} = await import('./companion-probe-host.mjs');
  const {apply} = await import('../index.mjs');
  registrationHome(t);
  const h = host(apply,process.env.DSH_HOME);
  const first = await h.admit('owner','我的晨间饮品一直喜欢红茶。');
  await first.finish('好的。');
  first.s.surface.nodes.length = 0; // A visible preference suppresses the hint.
  const {agent} = await h.admit('owner','我的晨间饮品现在喜欢什么？');
  const hint = h.sections.find(s=>s.name==='standalone-memory:recall-hint');
  assert.ok(hint.text({scope:agent}));
  assert.equal(hint.text({get scope(){h.ctx.cleanup();return agent;}}),'');
});

test('preflight and late lifecycle failures are recorded before diagnostics close', async t=>{
  const {host} = await import('./companion-probe-host.mjs');
  const {apply} = await import('../index.mjs');
  const {compatibilitySnapshot} = await import('../modules/host/diagnostics.mjs');
  registrationHome(t);
  for (const [area,state,mutate] of [
    ['lifecycle','missing', c=>{delete c.effect;}],
    ['lifecycle','rejected', c=>{c.isActive=()=>false;}],
    ['lifecycle','unsupported', c=>{c.effect=()=>{};}],
    ['lifecycle','rejected', c=>{c.effect=setup=>{setup();return false;};}],
    ['settings','rejected', c=>{c.get('settings').configure=()=>false;}],
  ]) host((c,config)=>{
    mutate(c);
    assert.throws(()=>apply(c,config), {code:`host_${area}_${state}`});
    const snapshot = compatibilitySnapshot(c);
    assert.equal(snapshot.mode,'stopped');
    assert.equal(snapshot.capabilities.find(x=>x.name===area).state,state);
  },process.env.DSH_HOME);
});

const deliveryCases = [
  ['stable loaded', false, () => {}, true],
  ['stable cold', true, () => {}, true],
  ['same-id session replacement', false, c => c.ctx.sessions.set(c.s.id, {...c.s, header:{...c.s.header}}), false],
  ['profile name change', false, c => c.ctx.set('profileContext', {...c.profile, name:'synthetic-other-profile'}), false],
  ['profile dir change', false, c => c.ctx.set('profileContext', {...c.profile, dir:c.other}), false],
  ['DSH_HOME changed', false, c => { process.env.DSH_HOME = c.other; }, false],
  ['birth time changed', false, c => { c.s.header.createdAt++; }, false],
  ['activity lost', false, c => { delete c.ctx.isActive; }, false],
  ['original header.cwd change', false, c => { c.s.header.cwd = c.other; }, false],
  ['ctx.isActive false', false, c => { c.active = false; }, false],
  ['cold directory.owns false', true, c => { c.owns = false; }, false],
];

function deliveryFixture(t, cold) {
  const root = fs.realpathSync.native(fs.mkdtempSync('./.synthetic-store-delivery-'));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    fs.rmSync(root, {recursive:true, force:true});
  });
  for (const name of ['work','other','profile']) fs.mkdirSync(`${root}/${name}`);
  const id = 'synthetic-delivery', s = {id, seq:0, inheritedEventCount:0, header:{id, cwd:`${root}/work`, createdAt:1}};
  const ctx = new Host();
  const c = {root, other:`${root}/other`, s, ctx, profile:{name:'synthetic-profile', dir:`${root}/profile`}, active:true, owns:cold};
  ctx.set('profileContext', c.profile);
  ctx.isActive = () => c.active;
  if (!cold) ctx.sessions.set(id, s);
  c.withStore = storeServices(ctx, {}, {directory:{owns:() => c.owns}}).withStore;
  return c;
}

for (const [label, cold, mutate, deliver] of deliveryCases) {
  test(`async withStore ${label}: ${deliver ? 'delivers' : 'rejects'}`, async t => {
    const c = deliveryFixture(t, cold);
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const pending = c.withStore(c.s, true, async () => { enter(); await gate; return 'delivered'; });
    await entered;
    mutate(c);
    release();
    if (deliver) assert.equal(await pending, 'delivered');
    else await assert.rejects(pending);
  });
}

test('storage binds the first observed live identity across operations, not a mutable header', t => {
  const c = deliveryFixture(t, false);
  c.withStore(c.s, true, () => true);
  c.s.header.cwd = c.other;
  assert.throws(() => c.withStore(c.s, true, () => true), {code:'host_storage_rejected'});
});

test('header descriptors, proxies and asynchronous ownership cannot direct a storage route', t => {
  const c = deliveryFixture(t, false), h = c.s.header;
  let probes = 0;
  for (const header of [Object.create(h),new Proxy(h,{get(){probes++;}}),{...h,get cwd(){probes++;return h.cwd;}}]) {
    c.s.header = header;
    assert.throws(() => c.withStore(c.s,true,assert.fail), {code:'host_storage_rejected'});
  }
  assert.equal(probes,0);
  c.s.header = h;
  c.owns = Promise.resolve(true);
  assert.throws(() => c.withStore(c.s,true,assert.fail), {code:'host_storage_rejected'});
});

test('storage rechecks activity after session lookup reenters disposal', t => {
  const c = deliveryFixture(t, false);
  let gets = 0, opened = false;
  c.ctx.sessions = {get(){ if (++gets === 2) c.active = false; return c.s; }};
  assert.throws(() => c.withStore(c.s,true,()=>{opened=true;}), {code:'host_storage_rejected'});
  assert.equal(opened,false);
});
async function watched(promise, ms = 800) {
  let timer; const guard = new Promise(resolve => { timer = setTimeout(() => resolve({watchdog:true}), ms); });
  try { return await Promise.race([Promise.resolve(promise).then(value => ({value}), error => ({error})), guard]); }
  finally { clearTimeout(timer); }
}
function deferred() { let resolve; return {promise: new Promise(done => { resolve = done; }), resolve}; }
const idle = () => new Promise(resolve => setImmediate(resolve));

for (const scenario of ['late-open', 'read-ignores-abort', 'hanging-close']) {
  test(`cold archive handle ${scenario}: prompt refusal and one close`, async () => {
    const ctx = new Host(), header = {id:'cold', cwd}, s = {id:'live', header:{id:'live', cwd}};
    const ctrl = new AbortController(), calls = [], closer = deferred(), reached = deferred();
    const openGate = deferred(), readGate = deferred(), closeGate = deferred(); let closeCount = 0;
    const handle = {id:'cold', access:'read', header, inheritedEventCount:0,
      read(offset) {
        calls.push(['read', offset]);
        if (scenario === 'read-ignores-abort') { reached.resolve(); return readGate.promise; }
        return {events: offset === 0 ? [event] : []};
      },
      close() {
        calls.push(['close']); closeCount++; closer.resolve();
        if (scenario === 'hanging-close') { reached.resolve(); return closeGate.promise; }
      },
    };
    ctx.set('sessionPersistence', {
      identity: Symbol('synthetic-handle'), stat(id) { calls.push(['stat', id]); return {revision:'v1', header, formatStatus:'current'}; },
      open(id, mode) {
        calls.push(['open', id, mode]);
        if (scenario === 'late-open') { reached.resolve(); return openGate.promise; }
        return Promise.resolve(handle);
      },
    });
    const pending = verified(ctx, s, {}, row, ctrl.signal);
    assert.equal((await watched(reached.promise)).watchdog,undefined); ctrl.abort();
    const first = await watched(pending);
    try {
      if (scenario === 'late-open') openGate.resolve(handle);
      if (scenario === 'read-ignores-abort') readGate.resolve({events:[event]});
      const closed = await watched(closer.promise);
      if (scenario !== 'hanging-close') await watched(pending);
      await idle(); await idle();
      assert.equal(first.watchdog, undefined, `${scenario}: abort must settle verified promptly`);
      assert.ok(first.error || first.value == null, `${scenario}: cancelled verification must not deliver text`);
      assert.equal(closed.watchdog, undefined, `${scenario}: close was called`);
      assert.equal(closeCount, 1, `${scenario}: close exactly once`);
    } finally { openGate.resolve(handle); readGate.resolve({events:[event]}); closeGate.resolve(); }
  });
}

test('cold archive handle stable control delivers and closes once', async () => {
  const ctx = new Host(), header = {id:'cold', cwd}, s = {id:'live', header:{id:'live', cwd}}, calls = [];
  ctx.set('sessionPersistence', {
    identity: Symbol('synthetic-stable'), stat(id) { calls.push(['stat', id]); return {revision:'v1', header, formatStatus:'current'}; },
    open(id, mode) {
      calls.push(['open', id, mode]);
      return {id, access:mode, header, inheritedEventCount:0,
        read(offset) { calls.push(['read', offset]); return {events: offset === 0 ? [event] : []}; },
        close() { calls.push(['close']); }};
    },
  });
  const result = await watched(verified(ctx, s, {}, row, new AbortController().signal));
  assert.equal(result.value, text);
  assert.equal(calls.filter(entry => entry[0] === 'close').length, 1);
});

test('cold archive requires an explicit current format before opening and on recheck',async()=>{
  const header={id:'cold',cwd}, s={id:'live',header:{id:'live',cwd}};
  for(const invalid of [{}, {formatStatus:'future'}, Object.create({formatStatus:'current'}),
    {get formatStatus(){throw Error('synthetic metadata');}}]) for(const step of [1,2]) {
    let calls=0, opens=0, closed=0;
    const service={identity:Symbol(),stat(){return Object.assign(++calls===step?invalid:{formatStatus:'current'},{revision:'r',header});},
      open(id,access){opens++;return {id,access,header,inheritedEventCount:0,read:()=>({events:[event]}),close(){closed++;}};}};
    await assert.rejects(verified({get:()=>service},s,{},row),{code:'host_persistence_unsupported'});
    assert.equal(opens,step-1); assert.equal(closed,opens);
  }
});

test('cold reader rejects service drift during open, drops an aborted page and drains close failures',async()=>{
  let closes=0, reads=0;
  const handle={close(){closes++;return Promise.reject(Error("synthetic"));},read(){reads++;return {events:[]};}};
  const service={identity:Symbol(),open(){return Promise.resolve(handle);}};
  const ctx={get:()=>service}, reader=readSessionPersistence(ctx);
  const first=reader.open('id','read');
  service.identity=Symbol();
  await assert.rejects(first,{code:'host_persistence_rejected'});
  assert.equal(closes,1);
  const next=await readSessionPersistence(ctx).open('id','read');
  assert.throws(()=>next.read(0,1,{signal:AbortSignal.abort()}),{code:'host_persistence_rejected'});
  await assert.rejects(next.close(),{code:'host_persistence_rejected',message:'Host persistence unavailable'});
  await next.close();
  assert.equal(closes,2);assert.equal(reads,0);
});

test('cold page has a fixed size budget and releases abort listeners on every path',async()=>{
  const {getEventListeners}=await import('node:events');
  const signal=new AbortController().signal, options={signal};
  let page={events:[]}, calls=0;
  const handle={async read(){calls++;return page;},async close(){}};
  const service={identity:Symbol(),open:async()=>handle};
  const reader=await readSessionPersistence({get:()=>service}).open('id','read',options);
  for(let i=0;i<20;i++) await reader.read(i,1,options);
  for(page of [{events:[1,2]},Object.create({events:[]}),{get events(){throw Error('synthetic');}}]) {
    await assert.rejects(reader.read(0,1,options),{code:'host_persistence_unsupported'});
  }
  await reader.close();
  assert.equal(getEventListeners(signal,'abort').length,0);
  assert.throws(()=>reader.read(0,1,options),{code:'host_persistence_rejected'});
  assert.equal(calls,23);
});

test('feature service lookup is bounded, live and never forwards arbitrary keys', async () => {
  const {scopedServices} = await import('../modules/host/host-adapter.mjs');
  const calls = [];
  const ctx = {get(key) { assert.equal(this, ctx); calls.push(key); return calls.length; }};
  const get = scopedServices(ctx, () => ({name:'synthetic'}));
  assert.equal(get('profileContext').name, 'synthetic');
  for (const key of ['settings','connection','webServer','constructor', Symbol(), {toString(){throw Error();}}]) {
    assert.throws(() => get(key), {code:'host_service_rejected'});
  }
  assert.deepEqual(calls, []);
  for (const key of ['sessionPersistence','workspaceRegistry','sessionProjections','sessionProjectionCache']) {
    const previous = get(key);
    assert.equal(get(key), previous + 1);
  }
});

test('profile binding pins the effective default home even without DSH_HOME', async t => {
  const {bindProfile} = await import('../modules/host/host-adapter.mjs');
  const {default:os} = await import('node:os');
  const prior = process.env.DSH_HOME;
  const host = new Host();
  host.set('profileContext', {name:'synthetic'});
  let home = process.cwd();
  t.mock.method(os, 'homedir', () => home);
  delete process.env.DSH_HOME;
  try {
    const read = bindProfile(host);
    assert.equal(read().name,'synthetic');
    home += '/new';
    assert.throws(read, {code:'host_storage_rejected'});
  } finally { if (prior !== undefined) process.env.DSH_HOME = prior; }
});

const {nativeUserAppend,nativeUserText} = await import('../modules/host/native-user.mjs');
const {sourceFor} = await import('../modules/quotes.mjs');
const sourceQuote = 'The synthetic lantern is on the shelf.';
const sourceMessage = {id:'synthetic-message',role:'user',source:{kind:'user',rpcId:'synthetic-rpc',clientTimeZone:'Asia/Shanghai'},content:[{type:'text',text:sourceQuote}]};
const sourceEvent = {seq:0,time:1,type:'user/message',surfaceOp:'append',data:sourceMessage};
const sourceSession = events => ({id:'synthetic-source-session',seq:events.length,
  isOwnSeq:i=>Number.isInteger(i)&&i>=0&&i<events.length,eventAt:i=>events[i]});

test('native source accepts plain user append data and resolves its own quotation', () => {
  assert.equal(nativeUserAppend(sourceEvent),true);
  assert.equal(nativeUserAppend({type:'user/message',surfaceOp:'append',data:sourceMessage}),true);
  assert.equal(nativeUserAppend({...sourceEvent,sourceEventSeqs:undefined}),true);
  assert.equal(nativeUserAppend({...sourceEvent,sourceEventSeqs:[0]}),false);
  assert.equal(nativeUserText(sourceMessage),sourceQuote);
  assert.deepEqual(sourceFor(sourceSession([sourceEvent]),sourceQuote),{text:sourceQuote,source:{
    kind:'host-user-quote',sessionId:'synthetic-source-session',seq:0,block:0,utf16Offset:0,utf16Length:sourceQuote.length}});
});

test('source provenance rejects inherited, hidden, accessor and proxy forms without touching them', () => {
  let probes = 0;
  const benign = {kind:'user'};
  const inherited = Object.assign(Object.create({source:benign}),{id:sourceMessage.id,role:'user',content:sourceMessage.content});
  const hidden = {...sourceMessage};
  Object.defineProperty(hidden,'source',{value:benign,enumerable:false});
  const getter = {...sourceMessage};
  Object.defineProperty(getter,'source',{enumerable:true,get(){probes++;return benign;}});
  const trapped = new Proxy(sourceMessage,{get(t,k){probes++;return t[k];},ownKeys(t){probes++;return Reflect.ownKeys(t);},getOwnPropertyDescriptor(t,k){probes++;return Object.getOwnPropertyDescriptor(t,k);}});
  const revokedMessage = Proxy.revocable(sourceMessage,{});
  revokedMessage.revoke();
  const sourceProxy = {...sourceMessage,source:new Proxy(benign,{get(t,k){probes++;return t[k];}})};
  const revokedSource = Proxy.revocable(benign,{});
  revokedSource.revoke();
  const revokedSourceMessage = {...sourceMessage,source:revokedSource.proxy};
  const sourceInherited = {...sourceMessage,source:Object.create({kind:'user'})};
  const sourceHidden = {...sourceMessage,source:Object.defineProperty({},'kind',{value:'user',enumerable:false})};
  const sourceGetter = {...sourceMessage,source:Object.defineProperty({},'kind',{enumerable:true,get(){probes++;return 'user';}})};
  for (const [label,bad] of [['inherited',inherited],['hidden',hidden],['getter',getter],['proxy',trapped],
    ['revoked',revokedMessage.proxy],['source proxy',sourceProxy],['revoked source',revokedSourceMessage],
    ['source inherited',sourceInherited],['source hidden',sourceHidden],['source getter',sourceGetter]]) {
    assert.equal(nativeUserText(bad),null,label);
    assert.throws(()=>sourceFor(sourceSession([{...sourceEvent,data:bad}]),sourceQuote),/No matching plain user message/,label);
  }
  assert.equal(probes,0);
});

for (const key of ['type','data','surfaceOp','sourceEventSeqs','seq','time']) test(`event envelope accessor ${key} grants no source`, () => {
  let probes = 0;
  const ev = {...sourceEvent};
  Object.defineProperty(ev,key,{enumerable:true,get(){probes++;return key==='sourceEventSeqs'?undefined:sourceEvent[key];}});
  assert.equal(nativeUserAppend(ev),false,key);
  assert.throws(()=>sourceFor(sourceSession([ev]),sourceQuote),/No matching plain user message/,key);
  assert.equal(probes,0,key);
});

for (const id of ['   ','\t','synthetic\u0000id','synthetic\u001fid','synthetic\u007fid','\ud800','synthetic\udc00id']) test(`native message id ${JSON.stringify(id)} is rejected`, () => {
  const bad = {...sourceMessage,id};
  assert.equal(nativeUserText(bad),null,JSON.stringify(id));
  assert.throws(()=>sourceFor(sourceSession([{...sourceEvent,data:bad}]),sourceQuote),/No matching plain user message/,JSON.stringify(id));
});

test('an ambiguous later event cannot hide a veto from archive verification',async()=>{
  let probes=0;
  for(const data of [{...event.data,source:undefined},{...event.data,get source(){probes++;return {kind:"runtime-context"};}}]) {
    const events=[event,{...event,seq:1,data}];
    const local={id:row.sid,seq:2,isOwnSeq:n=>!!events[n],eventAt:n=>events[n]};
    assert.equal(await verified({},local,{},row),null);
  }
  assert.equal(probes,0);
});

test('session views do not probe then on a proxy or accessor event',()=>{
  let probes=0;
  for(const e of [new Proxy(event,{get(){probes++;}}),{...event,get then(){probes++;}}]) {
    const view=readSessionView(sourceSession([e]));
    assert.throws(()=>view.eventAt(0),{code:'host_session_view_unsupported'});
  }
  assert.equal(probes,0);
});

test('cold pages reject unsafe event arrays before iteration',async()=>{
  let probes=0, events;
  const handle={read:async()=>({events}),close(){}};
  const service={identity:Symbol(),open:async()=>handle};
  const view=await readSessionPersistence({get:()=>service}).open('id','read');
  try {
    for(events of [Array(1),[new Proxy(event,{})],Object.defineProperty([],0,{get(){probes++;return event;}}),
      Object.assign([event],{[Symbol.iterator](){probes++;return [][Symbol.iterator]();}})]) {
      await assert.rejects(view.read(0,1),{code:'host_persistence_unsupported'});
    }
    assert.equal(probes,0);
  } finally {await view.close();}
});

test('an invalid optional coordinate cannot become a source',()=>{
  for(const change of [{seq:-1},{seq:0.1},{time:-1},{time:Infinity},{time:{}},{time:"1"}]) {
    assert.equal(nativeUserAppend({...sourceEvent,...change}),false);
  }
  const revoked=Proxy.revocable([],{});revoked.revoke();
  assert.equal(nativeUserText({...sourceMessage,content:revoked.proxy}),null);
});
