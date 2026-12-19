import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPABILITY_REASONS,
  CAPABILITY_STATES,
  capabilityStatus,
  classifyAwaitedCapability,
  classifyCapability,
} from '../modules/host/capability.mjs';
import { inspectHostSurface } from '../modules/host/capability.mjs';

test('capability states stay closed and content-free', () => {
  assert.deepEqual(CAPABILITY_STATES, [
    'available', 'empty', 'missing', 'unsupported', 'rejected', 'timeout', 'unavailable',
  ]);
  assert.deepEqual(CAPABILITY_REASONS, [
    'none', 'absent', 'not_function', 'threw', 'aborted', 'timed_out', 'denied', 'invalid_result',
  ]);
  assert.throws(() => capabilityStatus('available', 'secret-path'), TypeError);
  const status = classifyCapability(() => ({ title: 'synthetic private title' }));
  assert.deepEqual(status, { state: 'available', reason: 'none' });
  assert.equal(JSON.stringify(status).includes('synthetic'), false);
});

test('capability classification separates absence, invalid shape, throws, and legal emptiness', () => {
  assert.deepEqual(classifyCapability(() => undefined), { state: 'missing', reason: 'absent' });
  assert.deepEqual(classifyCapability(() => null), { state: 'missing', reason: 'absent' });
  assert.deepEqual(classifyCapability(() => Promise.resolve({})), { state: 'unsupported', reason: 'invalid_result' });
  assert.deepEqual(classifyCapability(() => { throw new Error('C:\\private\\database'); }), { state: 'unavailable', reason: 'threw' });
  assert.deepEqual(classifyCapability(() => '', { expect: 'nonempty' }), { state: 'empty', reason: 'none' });
  assert.deepEqual(classifyCapability(() => [], { expect: 'nonempty' }), { state: 'empty', reason: 'none' });
  assert.deepEqual(classifyCapability(() => 'ready', { expect: 'nonempty' }), { state: 'available', reason: 'none' });
  assert.deepEqual(classifyCapability(() => ({}), { expect: 'function' }), { state: 'unsupported', reason: 'not_function' });
});

test('an already aborted signal is rejection and never invokes the accessor', () => {
  const signal = AbortSignal.abort();
  let calls = 0;
  assert.deepEqual(classifyCapability(() => { calls += 1; }, { signal }), { state: 'rejected', reason: 'aborted' });
  assert.equal(calls, 0);
});

test('timeout and abort errors are distinct from generic failures', () => {
  assert.deepEqual(classifyCapability(() => { throw Object.assign(new Error('late'), { name: 'TimeoutError' }); }), { state: 'timeout', reason: 'timed_out' });
  assert.deepEqual(classifyCapability(() => { const error = new Error('stopped'); error.name = 'AbortError'; throw error; }), { state: 'rejected', reason: 'aborted' });
});

test('awaited capabilities report rejection without retaining the rejection value', async () => {
  const rejected = classifyAwaitedCapability(() => Promise.reject(new Error('token=synthetic-secret')));
  assert.deepEqual(await rejected, { state: 'rejected', reason: 'denied' });
  const empty = await classifyAwaitedCapability(() => Promise.resolve(null));
  assert.deepEqual(empty, { state: 'empty', reason: 'none' });
  const ready = await classifyAwaitedCapability(() => Promise.resolve(() => {}), { expect: 'function' });
  assert.deepEqual(ready, { state: 'available', reason: 'none' });
});

test('awaited classification observes once and stops on abort without calling further work', async () => {
  let calls = 0;
  const ready = await classifyAwaitedCapability(() => {
    calls += 1;
    return Promise.resolve({ token: 'synthetic-secret' });
  });
  assert.equal(calls, 1);
  assert.deepEqual(ready, { state: 'available', reason: 'none' });
  assert.equal(JSON.stringify(ready).includes('synthetic-secret'), false);

  const controller = new AbortController();
  let settled = false;
  const pending = classifyAwaitedCapability(() => new Promise(resolve => {
    setTimeout(() => { settled = true; resolve({ secret: true }); }, 50);
  }), { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await pending, { state: 'rejected', reason: 'aborted' });
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(settled, true);
});

test('hostile errors and rejected synchronous observations do not escape', async () => {
  const hostile = {get name(){throw Error('secret');},get then(){throw Error('secret');}};
  assert.equal(classifyCapability(()=>hostile).state,'unavailable');
  assert.equal(classifyCapability(()=>{throw hostile;}).state,'unavailable');
  assert.equal(classifyCapability(()=>Promise.reject(Error('secret'))).state,'unsupported');
  assert.equal((await classifyAwaitedCapability(()=>Promise.resolve([]),{expect:'nonempty'})).state,'empty');
  const controller = new AbortController();
  const result = classifyAwaitedCapability(()=>new Promise(()=>{}),{signal:controller.signal});
  controller.abort(new DOMException('deadline','TimeoutError'));
  assert.equal((await result).state,'timeout');
});

test('host surface inspection reports each capability and does not invoke service methods', () => {
  let registrations = 0, prompts = 0, gets = 0;
  const ctx = {
    get(name) { gets += 1; return name === 'settings' ? { configure() { throw new Error('must not run'); } } : undefined; },
    sessions: new Map(),
    tools: { register() { registrations += 1; } },
    systemPrompt: { context() { prompts += 1; } },
    on() {},
  };
  const rows = inspectHostSurface(ctx);
  const byName = Object.fromEntries(rows.map(row => [row.name, row.state]));
  assert.equal(byName.settings, 'available');
  assert.equal(byName['tools.register'], 'available');
  assert.equal(byName['systemPrompt.context'], 'available');
  assert.equal(byName.sessionPersistence, 'missing');
  assert.equal(byName.effect, 'missing');
  assert.equal(registrations, 0);
  assert.equal(prompts, 0);
  assert.ok(gets > 0);
  assert.equal(JSON.stringify(rows).includes('must not run'), false);
});

test('host surface inspection does not retain thrown accessor text', () => {
  const ctx = { get() { throw new Error('C:\\secret\\profile'); } };
  const rows = inspectHostSurface(ctx);
  assert.equal(rows.find(row => row.name === 'settings').state, 'unavailable');
  assert.equal(JSON.stringify(rows).includes('secret'), false);
  assert.deepEqual(inspectHostSurface(null), [{ name: 'host', state: 'missing', reason: 'absent' }]);
  let calls = 0;
  assert.deepEqual(inspectHostSurface({ get() { calls += 1; } }, { signal: AbortSignal.abort() }), [
    { name: 'host', state: 'rejected', reason: 'aborted' },
  ]);
  assert.equal(calls, 0);
});

import {readFileSync} from 'node:fs';
import {beginDiagnostics, bindDiagnostics, activateDiagnostics, stopDiagnostics,
  observeCapability, compatibilitySnapshot, offlineSnapshot} from '../modules/host/diagnostics.mjs';
import {readSessionPersistence} from '../modules/host/host-adapter.mjs';
import {createConsole} from '../modules/console/console-host.mjs';

const row = (ctx,name) => compatibilitySnapshot(ctx).capabilities.find(item=>item.name===name);

test('compatibility ledger is scoped, bounded and never claims host verification', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8'));
  const ctx = new Proxy({}, {get:assert.fail}), other = {};
  assert.equal(compatibilitySnapshot(ctx),undefined);
  beginDiagnostics(ctx); beginDiagnostics(other);
  const scope = bindDiagnostics(ctx,{});
  assert.equal(compatibilitySnapshot(scope).mode,'stopped');
  activateDiagnostics(ctx); activateDiagnostics(other);
  const report = compatibilitySnapshot(scope);
  assert.equal(report.plugin,pkg.version);
  assert.equal(report.range,pkg.engines.dsh);
  assert.equal(report.dsh,null);
  assert.equal(report.behavior,'unverified');
  assert.equal(report.capabilities.length,9);
  assert.equal(row(ctx,'storage').state,'unverified');
  report.capabilities[0].state = 'secret';
  observeCapability(scope,'secret','available');
  observeCapability(scope,'tools','secret');
  observeCapability(scope,'events','available','secret');
  observeCapability(scope,'features','unsupported');
  assert.equal(compatibilitySnapshot(ctx).mode,'degraded');
  observeCapability(scope,'storage','unsupported','operation');
  observeCapability(scope,'storage','available','operation');
  assert.equal(compatibilitySnapshot(ctx).mode,'protected');
  assert.equal(row(ctx,'storage').action,'keep_closed');
  const offline = offlineSnapshot();
  assert.equal(offline.mode,null);
  assert.ok(offline.capabilities.every(item=>item.state==='unverified' && item.evidence==='none'));
  offline.capabilities[0].state = 'rejected';
  assert.equal(offlineSnapshot().capabilities[0].state,'unverified');
  assert.equal(compatibilitySnapshot(ctx).mode,'protected');
  assert.equal(compatibilitySnapshot(other).mode,'full');
  stopDiagnostics(scope); activateDiagnostics(ctx);
  assert.equal(compatibilitySnapshot(ctx).mode,'stopped');
  assert.doesNotMatch(JSON.stringify(compatibilitySnapshot(ctx)),/secret/);
});

test('compatibility ledger reflects cold operations, not presence or raw host errors', async () => {
  const service = {identity:'synthetic-secret', list:()=>[],
    stat:async()=>{throw Object.assign(Error('synthetic-secret'),{name:'TimeoutError'});}};
  const ctx = {get:()=>service};
  beginDiagnostics(ctx); activateDiagnostics(ctx);
  const reader = readSessionPersistence(ctx);
  void reader.identity;
  assert.equal(row(ctx,'persistence').state,'unverified');
  assert.deepEqual(reader.list(),[]);
  assert.equal(row(ctx,'persistence').state,'empty');
  await assert.rejects(reader.stat('id'));
  assert.equal(row(ctx,'persistence').state,'timeout');
  assert.equal(compatibilitySnapshot(ctx).mode,'protected');
  assert.doesNotMatch(JSON.stringify(compatibilitySnapshot(ctx)),/secret/);
  assert.throws(()=>reader.open('id','read'),{code:'host_persistence_missing'});
  assert.equal(row(ctx,'persistence').state,'missing');
});

test('owner compatibility operation is explicit and does not read selected data', async () => {
  const ctx = {};
  const call = createConsole(ctx,{use:assert.fail,select:assert.fail});
  ctx.get = assert.fail; // Observe the operation, not catalog construction.
  const request = {op:'compatibility'};
  assert.deepEqual(await call(request),{ok:false,error:'unavailable'});
  beginDiagnostics(ctx); activateDiagnostics(ctx);
  assert.deepEqual(await call(request),{ok:true,data:compatibilitySnapshot(ctx)});
  for (const extra of [{args:{}},{confirm:false},{sessionId:null}]) {
    assert.deepEqual(await call({...request,...extra}),{ok:false,error:'invalid_request'});
  }
  assert.deepEqual(await call(request,AbortSignal.abort()),{ok:false,error:'unavailable'});
});

import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {host} from './companion-probe-host.mjs';
import {apply} from '../index.mjs';

function syntheticHome(t) {
  const prior = process.env.DSH_HOME, root = mkdtempSync(join(tmpdir(),'memory-ledger-'));
  t.after(()=>{
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    rmSync(root,{recursive:true,force:true});
  });
  process.env.DSH_HOME = root;
  return root;
}

test('compatibility ledger sees missing optional injection and cannot be revived after disposal', t => {
  const root = syntheticHome(t);
  let ctx;
  host((c,config)=>{ctx=c;apply(c,config);},root);
  assert.equal(row(ctx,'console').state,'missing');
  assert.equal(compatibilitySnapshot(ctx).mode,'degraded');
  ctx.cleanup();
  assert.equal(compatibilitySnapshot(ctx).mode,'stopped');
  observeCapability(ctx,'console','available');
  assert.equal(row(ctx,'console').state,'missing');
});

const secret = 'synthetic-registration-secret';
const surfaces = [
  ['systemPrompt','context','prompt','prompt'],
  ['tools','register','tool','tools'],
];

test('required registrations capture each getter once and preserve receivers', t => {
  const calls = new Map(), reads = [];
  const h = host((ctx,config)=>{
    for (const [name,key] of surfaces) {
      const service = ctx[name], method = service[key];
      calls.set(name,[]);
      Object.defineProperty(ctx,name,{get(){assert.equal(this,ctx);reads.push(name);return service;}});
      Object.defineProperty(service,key,{get(){
        assert.equal(this,service);reads.push(key);
        return function(value) {
          assert.equal(this,service);calls.get(name).push(value);
          return method.call(this,value);
        };
      }});
    }
    apply(ctx,config);
  },syntheticHome(t));
  t.after(()=>h.ctx.cleanup());
  assert.deepEqual(reads.sort(),surfaces.flatMap(s=>s.slice(0,2)).sort());
  assert.ok(calls.get('tools').some(t=>t.name==='stm_save'));
  assert.ok(calls.get('systemPrompt').some(s=>s.name==='standalone-memory:recall-hint'));
  assert.ok(h.sections.every(s=>s.interpolate===false && typeof s.text==='function'));
  for (const [,,,area] of surfaces) assert.equal(row(h.ctx,area).state,'available');
});

const faults = [
  ['unavailable',()=>{throw Error(secret);}],
  ['timeout',()=>{throw Object.assign(Error(secret),{code:'ETIMEDOUT'});}],
  ['rejected',()=>{throw Object.assign(Error(secret),{name:'AbortError'});}],
  ['unsupported',()=>Promise.resolve()],
  ['missing',()=>undefined],
];

// After failed startup the owner transport is closed. Only the internal ledger remains.
function failedApply(t, prepare, prefix, area, state) {
  const warnings = [];
  return host((ctx,config)=>{
    ctx.logger.warn = text=>warnings.push(String(text));
    prepare(ctx);
    assert.throws(()=>apply(ctx,config), error=>{
      assert.equal(error.code,`host_${prefix}_${state}`);
      assert.equal(String(error.stack).includes(secret),false);
      return true;
    });
    const snapshot = compatibilitySnapshot(ctx);
    assert.equal(snapshot.mode,'stopped');
    assert.deepEqual(row(ctx,area),{name:area,state,evidence:'registration',impact:'core',action:'check_host'});
    assert.equal(JSON.stringify([warnings,snapshot]).includes(secret),false);
  },syntheticHome(t));
}

for (const [name,key,prefix,area] of surfaces) {
  for (const prop of [name,key]) for (const [state,get] of faults) {
    test(`required getter ${prop}: ${state}`, t=>{
      const h = failedApply(t,ctx=>Object.defineProperty(prop===name ? ctx : ctx[name],prop,{get}),prefix,area,state);
      assert.equal(h.tools.size,0);
      assert.equal(h.sections.length,0);
    });
  }
}

const partial = [
  ...faults.slice(0,4),
  ['unsupported',()=>Promise.reject(Error(secret))],
  ['rejected',()=>false],
];
const unreadable = new Proxy({}, {get(){throw Error('read after deactivation');}});
for (const [name,key,prefix,area] of surfaces) {
  const target = name==='tools' ? 'stm_read' : 'standalone-memory:recall-hint';
  for (const [i,[state,fail]] of partial.entries()) test(`retained ${name} after ${state} (${i})`,async t=>{
    const hooks = [];
    const h = failedApply(t,ctx=>{
      const on = ctx.on.bind(ctx), register = ctx[name][key].bind(ctx[name]);
      ctx.on = (event,fn)=>{hooks.push([event,fn]);return on(event,fn);};
      ctx[name][key] = value=>{
        const result = register(value);
        return value.name===target ? fail() : result;
      };
    },prefix,area,state);
    assert.ok(hooks.length && h.sections.length);
    if (name==='tools') assert.ok(h.tools.has('stm_save') && h.tools.has(target));
    else assert.ok(h.sections.some(s=>s.name===target));
    for (const section of h.sections) assert.equal(section.text(unreadable),'');
    for (const [event,fn] of hooks) {
      if (event==='agent/pre-step') assert.equal(await fn(unreadable,()=>42),42);
      else await fn(unreadable,unreadable);
    }
    for (const tool of h.tools.values()) await assert.rejects(tool.execute({},unreadable),/unavailable/);
  });
}

// Cold persistence signals: synthetic host, real AbortSignal, bounded watchdog.
{
  const identity = Symbol('synthetic-cold-persistence');
  const within = (promise, ms = 350) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('watchdog')), ms); })]).finally(() => clearTimeout(timer));
  };
  const ledger = host => { const ctx = {get: key => key === 'sessionPersistence' ? host : undefined}; beginDiagnostics(ctx); activateDiagnostics(ctx); return ctx; };
  const state = ctx => row(ctx, 'persistence').state;
  const outcome = async run => { try { const value = run(); if (value instanceof Promise) await within(value); return 'no_error'; } catch (error) { return error?.code ?? error?.message; } };
  const args = (method, options) => method === 'stat' ? ['cold', options] : [options];
  const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return {promise, resolve, reject}; };
  const cancel = () => { const controller = new AbortController(); return {signal: controller.signal, abort: () => controller.abort()}; };
  const modes = [['cancel', 'host_persistence_rejected', 'rejected', cancel], ['timeout', 'host_persistence_timeout', 'timeout', () => ({signal: AbortSignal.timeout(30)})]];
  for (const method of ['stat', 'list']) {
    test(`cold persistence ${method} pre-abort never calls the host`, async () => {
      let calls = 0;
      const ctx = ledger({identity, [method]() { calls += 1; return []; }}), reader = readSessionPersistence(ctx);
      assert.equal(await outcome(() => reader[method](...args(method, {signal: AbortSignal.abort()}))), 'host_persistence_rejected');
      assert.equal(calls, 0);
      assert.equal(state(ctx), 'rejected');
    });
    test(`cold persistence ${method} real signal keeps normal results`, async () => {
      const ctx = ledger({identity, [method]: async () => method === 'list' ? [] : {revision: 'r', header: {}, formatStatus:'current'}});
      const reader = readSessionPersistence(ctx), result = await within(reader[method](...args(method, {signal: new AbortController().signal})));
      assert.deepEqual(result, method === 'list' ? [] : {revision: 'r', header: {}, formatStatus:'current'});
    });
    for (const [kind, code, expected, make] of modes) {
      test(`cold persistence ${method} ${kind} promptly rejects a never-returning service`, async () => {
        const ctx = ledger({identity, [method]() { return new Promise(() => {}); }}), reader = readSessionPersistence(ctx), control = make();
        const result = await outcome(() => { const value = reader[method](...args(method, {signal: control.signal})); control.abort?.(); return value; });
        assert.equal(result, code);
        assert.equal(state(ctx), expected);
        assert.equal(compatibilitySnapshot(ctx).mode, 'protected');
      });
      for (const late of ['resolve', 'reject']) test(`cold persistence ${method} ${kind} late ${late} does not overwrite diagnostics`, async () => {
        const d = deferred(), ctx = ledger({identity, [method]() { return d.promise; }}), reader = readSessionPersistence(ctx), control = make();
        assert.equal(await outcome(() => { const value = reader[method](...args(method, {signal: control.signal})); control.abort?.(); return value; }), code);
        assert.equal(state(ctx), expected);
        if (late === 'resolve') d.resolve(method === 'list' ? [{header: {}}] : {revision: 'r', header: {}});
        else d.reject(Object.assign(Error('synthetic-late-secret'), {name: kind === 'cancel' ? 'TimeoutError' : 'AbortError'}));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(state(ctx), expected);
        assert.doesNotMatch(JSON.stringify(compatibilitySnapshot(ctx)), /synthetic-late-secret/);
      });
    }
    test(`cold persistence ${method} arbitrary thenable is not assimilated`, async () => {
      let thenCalls = 0;
      const thenable = {then() { thenCalls += 1; }}, ctx = ledger({identity, [method]() { return thenable; }});
      let error;
      try { const value = readSessionPersistence(ctx)[method](...args(method, {signal: new AbortController().signal})); if (value instanceof Promise) await within(value); }
      catch (caught) { error = caught; }
      assert.equal(thenCalls, 0);
      assert.equal(error?.code, 'host_persistence_unsupported');
      assert.equal(state(ctx), 'unsupported');
    });
  }
}
