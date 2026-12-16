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
    {id:'consoleScope',start:()=>({})},
    {id:'consumer',requires:{store:1},start() { started = true; }},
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
  compileModules([sample,{...current,start:()=>()=> 'active'},{id:'store',start:()=>({})}])();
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
