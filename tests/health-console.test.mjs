import test from 'node:test';
import assert from 'node:assert/strict';
import {createConsole} from '../console-host.mjs';
import {healthFor} from '../health.mjs';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function fixture(use, recheck=()=>true, config={}){
  const make=id=>({id,seq:2,header:{id,cwd:process.cwd()},inheritedEventCount:0});
  const a=make('synthetic-a'),b=make('synthetic-b'), sessions=new Map([[a.id,a],[b.id,b]]);
  const ctx={get:()=>({name:'synthetic-profile'}),sessions};
  const dispatch=createConsole(ctx,{use,config,select:id=>sessions.get(id),directory:{valid:s=>sessions.get(s.id)===s,recheck}});
  return {a,b,sessions,ctx,call:s=>dispatch({op:'status',sessionId:s.id})};
}

test('owner status is bound to the selected live instance and distinguishes empty storage from failure',async()=>{
  let fail=false;
  const {a,b,ctx,call,sessions}=fixture((_s,write)=>{
    assert.equal(write,false);
    if(fail)throw Error('synthetic-private-path');
  });
  healthFor(ctx).record(a,'archive','error','storage_unavailable');
  const first=await call(a);
  assert.equal(first.data.enabled,true);
  assert.equal(first.data.health.areas.archive.error,1);
  assert.equal((await call(b)).data.health.areas.archive.error,0);
  fail=true;
  const failed=await call(a);
  assert.equal(failed.data.storageUnavailable,true);
  assert.equal(Object.hasOwn(failed.data,'enabled'),false);
  assert.equal(failed.data.health.areas.archive.error,1);
  assert.doesNotMatch(JSON.stringify(failed),/synthetic-private-path|synthetic-a/);
  sessions.set(a.id,{...a});
  assert.equal((await call(a)).data.health.areas.archive.error,0);
});

test('a disabled automatic recall setting is separate from an empty health snapshot',async()=>{
  const {a,call}=fixture(()=>undefined,()=>true,{autoRecall:false});
  const {data}=await call(a);
  assert.equal(data.autoRecallEnabled,false);
  assert.ok(Object.values(data.health.areas.recall).every(n=>n===0));
});

test('health receipt displays only known counters and never unknown diagnostic text',()=>{
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  let receipt;
  vm.runInNewContext(source.replace('  function Console({invoke,request}){','  expose(receipt);\n  function Console({invoke,request}){'),{
    window:{__ModuleLoader__:{load:({factory})=>factory(()=>({createElement(){}}))}},expose:fn=>receipt=fn,
  });
  const counts={ok:0,disabled:0,policy:0,no_match:0,no_attempt:0,error:0,partial:0};
  const lines=receipt('status',{
    enabled:true,profileEnabled:true,assistantGuarded:false,importEnabled:true,isolated:false,
    health:{version:1,areas:{archive:{...counts,ok:2,error:1,unknown:'private-detail'},recall:{...counts,no_match:3}}},
  }).join('\n');
  assert.match(lines,/归档：成功 2；执行失败 1/);
  assert.match(lines,/自动召回：未匹配 3/);
  assert.doesNotMatch(lines,/private-detail/);
  const writes={written:0,policy:0,duplicate:0,unverified:0};
  const detail=receipt('status',{
    health:{version:1,areas:{recall:{...counts}},archiveWrites:{user:{...writes,written:1,duplicate:2},assistant:{...writes,policy:3,unverified:4,extra:'private-detail'}}},
  }).join('\n');
  assert.match(detail,/用户原话：已写入 1；重复，无须写入 2/);
  assert.match(detail,/助手回复：按规则跳过 3；无法核实 4/);
  assert.doesNotMatch(detail,/private-detail/);
});

test('owner status does not release diagnostics if the selected session becomes stale',async()=>{
  let checks=0;
  const {a,ctx,call}=fixture(()=>undefined,()=>++checks===1);
  healthFor(ctx).record(a,'recall','ok');
  assert.deepEqual(await call(a),{ok:false,error:'stale_session'});
});
