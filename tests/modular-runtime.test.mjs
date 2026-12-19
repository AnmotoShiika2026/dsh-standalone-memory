import test from 'node:test';
import assert from 'node:assert/strict';
import {compileModules} from '../modules/runtime.mjs';
import {memoryModules} from '../modules/catalog.mjs';

test('add a dependent feature, substitute its service and roll back without editing the feature', () => {
  const log = [];
  const provider = label => ({id: 'clock', start: () => () => label});
  const feature = {id: 'timeline', requires: {clock: 1}, start(deps) {
    assert.ok(Object.isFrozen(deps));
    assert.equal(Object.getPrototypeOf(deps), null);
    assert.deepEqual(Object.keys(deps), ['clock']);
    log.push(deps.clock());
  }};
  const prior = compileModules([feature, provider('v1')]);
  prior();
  compileModules([feature, provider('v2')])();
  prior();
  assert.deepEqual(log, ['v1','v2','v1']);
});

test('replacement store must satisfy the built-in service contract before its consumers start', () => {
  const store = memoryModules({}, {}, {}).find(m => m.id === 'store');
  let started = false;
  const run = start => compileModules([
    {...store, start},
    {id:'consoleScope',start:()=>({directory:{owns(){},validManual(){},referencePage(){}}})},
    {id:'consumer',requires:{store:2},start() { started = true; }},
  ])();
  for (const missing of ['withStore', 'openStore', 'context']) {
    const provider = {withStore(){}, openStore(){}, context(){}};
    delete provider[missing];
    assert.throws(() => run(() => provider), /store/);
    assert.equal(started, false);
  }
  run(() => ({withStore(){}, openStore(){}, context(){}}));
  assert.equal(started, true);
});

test('compile validates every edge before starting even the first module', () => {
  let calls = 0;
  const start = () => { calls++; };
  const first = {id: 'first', start};
  for (const invalid of [
    [first], [{id:'bad-name',start}], [{id:'bad',version:0,start}], [{id:'bad'}],
    [{id:'bad',requires:{missing:1},start}], [{id:'bad',requires:{first:2},start}],
    [{id:'loop',requires:{loop:1},start}],
    [{id:'a',requires:{b:1},start},{id:'b',requires:{a:1},start}],
    [{id:'a',requires:{b:1},start},{id:'b',optional:true,start}],
  ]) assert.throws(() => compileModules([first, ...invalid])());
  assert.equal(calls, 0);
});

test('one instance per activation even when two consumers use the same dependency', () => {
  const log = [];
  const block = id => ({id, requires:{shared:1}, start:({shared})=>{log.push(shared);}});
  const run = compileModules([block('left'), block('right'), {id:'shared',start:()=>({})}]);
  run(); run();
  assert.equal(log[0],log[1]); assert.equal(log[2],log[3]); assert.notEqual(log[0],log[2]);
});

test('optional faults leave no dependent active and required faults stop startup', () => {
  const log = [];
  const fault = {id:'fault', optional:true, start(){throw Error('private text');}};
  const after = {id:'after',start(){log.push('after');}};
  const child = {id:'child',requires:{fault:1},optional:true,start:()=>assert.fail()};
  compileModules([fault,child,after])((...args)=>log.push(args));
  assert.deepEqual(log,[['fault','failed'],['child','unavailable'],'after']);
  assert.throws(()=>compileModules([{...fault,optional:false},after])(),/private text/);
  assert.equal(log.length,3);
});

test('built-in catalogue omits disabled modules and accepts a new feature with no store access', () => {
  const modules = memoryModules({}, {historyLookup:false}, {});
  assert.ok(!modules.some(x=>['semantic','history','context','everyday'].includes(x.id)));
  let registered = false;
  const sample = {id:'demo', requires:{current:1}, start(deps){
    assert.equal(deps.store, undefined);
    assert.equal(deps.current(), 'active');
    registered = true;
  }};
  const current = modules.find(x=>x.id==='current');
  const store = {id:'store',version:2,start:()=>({context(){},openStore(){},withStore(){}})};
  compileModules([sample,{...current,start:()=>()=> 'active'},store])();
  assert.equal(registered,true);
});

test('CommonJS and ESM consumers see the same policy functions', async () => {
  const api = await import('../auto-policy.cjs');
  const names = ["stopPlacement","singlePlacement","shadowCapture","ongoingArchiveRefusal","selfOnlyActivity","curatedChoice","previousWithdrawal","historyDirective","selectCapture","episodeDecision","episodeDecisionFor","captureTurn","selectRecall","recallAutomatic","recallRoutes","baselineOrder","scoreRecall","finishRecall"];
  assert.deepEqual(Object.keys(api.default).sort(), [...names].sort());
  for (const name of names) {
    assert.equal(typeof api[name], 'function', name);
    assert.equal(api[name], api.default[name]);
  }
});

test('optional startup cleans its own effects before a neighbour runs', () => {
  const log = [];
  const fail = {id:'fail', optional:true, start(_, onDispose){
    onDispose(()=>log.push('first')); onDispose(()=>log.push('second')); throw Error('partial');
  }};
  compileModules([fail,{id:'after', start(){log.push('after');}}])();
  assert.deepEqual(log, ['second','first','after']);
});

test('required failure rolls back earlier resources, and unload is idempotent', () => {
  const log = [];
  const resource = {id:'resource', start(_, onDispose){onDispose(()=>log.push('gone'));}};
  assert.throws(()=>compileModules([resource,{id:'bad',start(){throw Error('stop');}}])(), /stop/);
  assert.deepEqual(log,['gone']);
  const dispose = compileModules([resource])();
  dispose(); dispose();
  assert.deepEqual(log,['gone','gone']);
});

test('cleanup failures are reported without skipping other callbacks or leaking messages', () => {
  const log = [];
  const dispose = compileModules([{id:'service', start(_, onDispose){
    onDispose(()=>log.push('done')); onDispose(()=>{throw Error('private');});
  }}])((...args)=>{log.push(args);throw Error();});
  dispose(); dispose();
  assert.deepEqual(log, [['service','cleanupFailed'],'done']);
});

test('a rejected async result never becomes a valid service', async () => {
  const log = [];
  compileModules([{id:'fault', optional:true, start:()=>Promise.reject(Error('private'))},
    {id:'child',optional:true,requires:{fault:1},start:()=>log.push('wrong')}])((...args)=>log.push(args));
  await Promise.resolve();
  assert.deepEqual(log,[['fault','failed'],['child','unavailable'],['fault','asyncFailure']]);
});

test('a replacement cannot remove the contract required by its consumer', () => {
  const current = memoryModules({}, {}, {}).find(m => m.id === 'current');
  const calls = [];
  const consumer = {...current, start() { calls.push('started'); }};
  for (const service of [undefined, {}, {context(){}, openStore(){}, withStore: true}]) {
    const replacement = {id:'store',version:2, start:()=>service, accepts:()=>true};
    assert.throws(() => compileModules([consumer, replacement])(), /store/);
  }
  assert.deepEqual(calls, []);
  compileModules([consumer, {id:'store',version:2, start:()=>({context(){}, openStore(){}, withStore(){}})}])();
  assert.deepEqual(calls, ['started']);
});

test('malformed dependency declarations cannot silently compile as empty', () => {
  for (const requires of [false, 0, '', [], new Map(), Object.create({missing:1}),
    {[Symbol('hidden')]:1}, Object.defineProperty({}, 'missing', {value:1})]) {
    assert.throws(() => compileModules([{id:'bad', requires, start(){}}]), /dependency/);
  }
});

test('rejected disposal and diagnostics do not escape or interrupt cleanup', async () => {
  const seen = [];
  const dispose = compileModules([{id:'service', start(_, onDispose) {
    onDispose(() => seen.push('released'));
    onDispose(async () => { throw Error('private'); });
  }}])(async (...args) => { seen.push(args); throw Error('private report'); });
  dispose(); dispose();
  await new Promise(setImmediate);
  assert.deepEqual(seen, ['released', ['service','cleanupFailed']]);
});

test('typed dependencies require synchronous acceptance and roll back the affected scope', async () => {
  const events = [];
  const provider = {id:'clock', start(_, dispose) { dispose(() => events.push('closed')); return 1; }};
  const clock = {version:1, accepts:async () => { throw Error('private'); }};
  const consumer = {id:'timer', requires:{clock}, start() { events.push('started'); }};
  const report = (...args) => events.push(args);
  assert.throws(() => compileModules([provider, consumer])(report), /service: clock/);
  await new Promise(setImmediate);
  assert.deepEqual(events, ['closed', ['clock','asyncFailure']]);
  events.length = 0;
  const dispose = compileModules([provider, {...consumer, optional:true},
    {id:'other', start(){ events.push('other'); }}])(report);
  await new Promise(setImmediate);
  assert.deepEqual(events, [['timer','failed'], 'other', ['clock','asyncFailure']]);
  dispose();
  assert.equal(events.at(-1), 'closed');
});

const enabled = {experimentalEverydayReminder:true, sessionIsolation:true};
const dependency = (id, key, config=enabled) => memoryModules({}, config, {}).find(m => m.id === id).requires[key].accepts;

test('console validates its full directory while the store only requires ownership', () => {
  const accepts = dependency('console', 'consoleScope');
  const directory = {owns(){}, groups(){}, managementGroups(){}, isolationGroups(){}, fileTargets(){},
    workspaceTitle(){}, issueManual(){}, resolveManual(){}, validManual(){}, recheckManual(){},
    resolve(){}, valid(){}, recheck(){}, flags(){}, imported(){}, referencePage(){}};
  const scope = {directory, select(){}, catalog(){}};
  assert.equal(accepts(scope), true);
  for (const key of ['select','catalog']) assert.equal(accepts({...scope,[key]:undefined}), false, key);
  for (const key of Object.keys(directory)) {
    assert.equal(accepts({...scope,directory:{...directory,[key]:undefined}}), false, key);
  }
  assert.equal(dependency('store','consoleScope')({directory:{owns(){}}}), true);
});

test('everyday generation requires a named owner and directory', () => {
  const accepts = dependency('everyday', 'profile');
  const profile = {models(){}, ownerProfile(){}, owner:'demo', ownerDir:import.meta.dirname};
  assert.equal(accepts(profile), true);
  for (const key of ['owner','ownerDir']) for (const value of [undefined, ' ', null, false]) {
    assert.equal(accepts({...profile,[key]:value}), false, key);
  }
});

test('everyday replacements preserve configured isolation and optional time zone', () => {
  const accepts = dependency('reminder','everyday');
  const service = {generation(){}, isManagement(){}, globalIsolation:true, timeZone:undefined};
  assert.equal(accepts(service), true);
  const {timeZone, ...missing} = service;
  assert.equal(accepts(missing), false);
  for (const globalIsolation of [undefined, false, 'true']) {
    assert.equal(accepts({...service,globalIsolation}), false);
  }
  const zoned = dependency('reminder','everyday',{...enabled,futureTimeZone:'Asia/Shanghai'});
  assert.equal(zoned(service), false);
  assert.equal(zoned({...service,timeZone:'Asia/Shanghai'}), true);
});

test('storage routing v2 refuses mixed providers and consumers before startup', () => {
  const modules = memoryModules({}, {}, {});
  const store = modules.find(m => m.id === 'store');
  const readers = modules.filter(m => Object.hasOwn(m.requires ?? {}, 'store'));
  assert.ok(readers.some(m => m.id === 'manual') && readers.some(m => m.id === 'history'));
  for (const reader of readers) assert.equal(reader.requires.store.version, 2, reader.id);
  assert.equal(store.version, 2);
  const incompatible = /Incompatible memory dependency: .* -> store/;
  assert.throws(() => compileModules(modules.map(m => m === store ? {...m,version:1} : m)), incompatible);
  assert.throws(() => compileModules([...modules, {id:'legacy', requires:{store:1},start(){}}]), incompatible);
});
