// Synthetic host events only. The injected writer never touches a real vault.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {registerPrivateMemory} from '../modules/privacy/private-host.mjs';
import {apply} from '../index.mjs';
import {hash} from '../modules/console/profile-directory.mjs';
import {DatabaseSync} from 'node:sqlite';

const secret = '  synthetic contact: invalid@example.invalid\nexact trailing space 🐋  ';
const yes = '确认加密保存', no = '不保存私密信息';
const msg = (id,text,kind='user') => ({id,role:'user',source:{kind},content:[{type:'text',text}]});
function fixture(t, result=async()=>({saved:true})) {
  const profileDir=fs.mkdtempSync(path.join(os.tmpdir(),'stm-private-host-'));
  t.after(()=>fs.rmSync(profileDir,{recursive:true,force:true}));
  const cwd=fs.realpathSync.native(profileDir), profile={dir:profileDir,name:'synthetic-profile'};
  const handlers=new Map(), prompts=[], tools=new Map(), writes=[];
  const ctx={get:key=>key==='profileContext'?profile:key==='settings'?{configure(){}}:undefined,sessions:new Map(),
    effect(setup) { t.after(setup()); },
    on(name,fn){const list=handlers.get(name)??[];list.push(fn);handlers.set(name,list);},
    systemPrompt:{context:x=>prompts.push(x)},tools:{register:x=>tools.set(x.name,x)}};
  if(result===null){
    const oldHome=process.env.DSH_HOME;
    process.env.DSH_HOME=cwd;
    t.after(()=>{if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;});
    apply(ctx,{autoCapture:false,autoRecall:false,legacyImport:false,historyLookup:false});
  }
  else registerPrivateMemory(ctx,request=>{writes.push(request);return result(request);},'win32');
  function session(id='synthetic-session') {
    const es=[], s={id,header:{id,cwd},inheritedEventCount:0,isOwnSeq:i=>es[i]!==undefined,eventAt:i=>es[i],events:es};
    const agent={id};ctx.sessions.set(id,s);return {s,agent};
  }
  const fire=async(name,...args)=>{for(const fn of handlers.get(name)??[])await fn(...args);};
  let serial=0;
  const claim=(h,m,turn)=>fire('agent/inbox/claimed',{agent:h.agent,message:m,turn});
  const admit=(h,m,turn,entered=[m])=>fire('agent/pre-step',{agent:h.agent,turn,messages:[m]},async()=>({kind:'enter',messages:entered}));
  async function append(h,m,patch={}) {
    const e={seq:h.s.events.length,time:Date.now(),type:'user/message',surfaceOp:'append',data:m,...patch};
    h.s.events.push(e);await fire('session/event',h.s,e);return e;
  }
  async function start(h,text,turn){const m=msg(`synthetic-${++serial}`,text);await claim(h,m,turn);await admit(h,m,turn);await append(h,m);return m;}
  const end=(h,turn,kind='completed')=>{const e={seq:h.s.events.length,time:Date.now(),type:'turn/end',data:{turn,reason:{kind}}};h.s.events.push(e);return fire('session/event',h.s,e);};
  const prompt=h=>prompts.find(p=>p.name==='standalone-memory:private-consent').text({scope:h.agent});
  const status=async(h,args={},exec={})=>JSON.parse(await tools.get('stm_private_status').execute(args,{agent:h.agent,...exec})).status;
  return {ctx,profile,cwd,writes,session,claim,admit,append,start,end,prompt,status,prompts,tools,fire};
}

async function offer(f,h){await f.start(h,secret,1);assert.match(f.prompt(h),/确认加密保存/);assert.equal(await f.status(h),'not_requested');await f.end(h,1);}

test('non-Windows does not advertise private vault consent',()=>{
  const unexpected=()=>assert.fail('unsupported platform must not register hooks or tools');
  registerPrivateMemory({on:unexpected,systemPrompt:{context:unexpected},tools:{register:unexpected}},unexpected,'linux');
});

test('static offer, exact next native confirmation, one write and bounded receipt',async t=>{
  const f=fixture(t),h=f.session();
  assert.equal(f.prompt(h),'');
  await f.start(h,secret,1);
  const p=f.prompt(h);assert.match(p,/确认加密保存/);assert.match(p,/不保存私密信息/);assert.ok(!p.includes(secret));assert.ok(!p.includes('invalid@example.invalid'));
  assert.equal(f.prompts[0].interpolate,false);assert.equal(f.writes.length,0);
  assert.equal(await f.status(h),'not_requested');await f.end(h,1);assert.equal(f.prompt(h),'');
  await f.start(h,yes,2);
  assert.match(f.prompt(h),/stm_private_status/);assert.ok(!f.prompt(h).includes('invalid@example.invalid'));
  assert.equal(await f.status(h),'saved');assert.equal(await f.status(h),'saved');
  assert.equal(await f.status(h,{text:secret}),'not_requested');
  assert.deepEqual(f.writes,[{profileDir:f.cwd,workspaceId:f.cwd,sessionId:h.s.id,text:secret}]);
  await f.end(h,2);assert.equal(await f.status(h),'not_requested');
  await f.start(h,yes,3);assert.equal(await f.status(h),'no_pending');assert.equal(f.writes.length,1);
  await f.end(h,3);await f.start(h,'another@example.invalid',4);assert.equal(f.prompt(h),p);
});

test('refusal consumes pending without saving; exact confirmation without pending is not success',async t=>{
  const f=fixture(t),h=f.session();await offer(f,h);
  await f.start(h,no,2);assert.equal(await f.status(h),'declined');await f.end(h,2);
  await f.start(h,yes,3);assert.equal(await f.status(h),'no_pending');assert.deepEqual(f.writes,[]);
});

for(const [label,result] of [['false result',async()=>({saved:false})],['rejection',async()=>{throw Error('synthetic unavailable');}]]){
  test(`failed vault write (${label}) is unavailable and not retried`,async t=>{
    const f=fixture(t,result),h=f.session();await offer(f,h);await f.start(h,yes,2);
    assert.equal(await f.status(h),'unavailable');assert.equal(await f.status(h),'unavailable');assert.equal(f.writes.length,1);
    await f.end(h,2);await f.start(h,yes,3);assert.equal(await f.status(h),'no_pending');assert.equal(f.writes.length,1);
  });
}

for(const variant of ['suffix','leading whitespace','scheduled','unclaimed','not admitted','changed on enter','changed on append','derived event','multiple claims']){
  test(`non-native or inexact approval: ${variant}`,async t=>{
    const f=fixture(t),h=f.session();await offer(f,h);
    const m=msg('approval',variant==='suffix'?yes+'。':variant==='leading whitespace'?' '+yes:yes,variant==='scheduled'?'scheduled':'user');
    if(variant!=='unclaimed')await f.claim(h,m,2);
    if(variant==='multiple claims')await f.claim(h,m,2);
    if(variant!=='not admitted')await f.admit(h,m,2,variant==='changed on enter'?[msg(m.id,yes+'!')]:[m]);
    await f.append(h,variant==='changed on append'?msg(m.id,yes+'!'):m,variant==='derived event'?{sourceEventSeqs:[0]}:{});
    assert.equal(await f.status(h),'not_requested');assert.deepEqual(f.writes,[]);
  });
}

test('intervening native turn, aborted offer, expiration, or changed session cannot reuse pending',async t=>{
  for(const variant of ['intervening','aborted','unrendered','expired','different','replaced']){
    const f=fixture(t),h=f.session();let target=h;
    await f.start(h,secret,1);if(variant!=='unrendered')assert.match(f.prompt(h),/确认加密保存/);await f.end(h,1,variant==='aborted'?'aborted':'completed');
    if(variant==='intervening'){await f.start(h,'synthetic ordinary text',2);await f.end(h,2);}
    if(variant==='different')target=f.session('another-session');
    if(variant==='replaced')target=f.session(h.s.id);
    const clock=Date.now;
    try{if(variant==='expired')Date.now=()=>clock()+301_000;await f.start(target,yes,3);}
    finally{Date.now=clock;}
    assert.equal(await f.status(target),'no_pending',variant);assert.deepEqual(f.writes,[],variant);
  }
});

test('full plugin ordinary archive excludes private disclosure and assistant echo',async t=>{
  const f=fixture(t,null),h=f.session();
  const finished=async(turn,text)=>{
    const emit=async(type,data,surfaceOp)=>{const e={seq:h.s.events.length,time:Date.now(),type,data,...(surfaceOp?{surfaceOp}:{})};h.s.events.push(e);await f.fire('session/event',h.s,e);};
    await emit('assistant/message',{turn,step:0,stream:[{type:'chunk',chunk:{type:'finish',reason:'stop'}}],message:{role:'assistant',id:`assistant-${turn}`,source:{kind:'model'},content:[{type:'text',text}]}},'append');
    await emit('step/end',{turn,step:0});await f.end(h,turn);
  };
  // Initialize archive before messages so the synthetic timestamps follow its epoch.
  const file=path.join(f.cwd,'data','dsh-standalone-memory',hash([f.profile.name,f.cwd])+'.sqlite');
  await f.start(h,'synthetic start',1);await finished(1,'synthetic start reply');
  await new Promise(resolve=>setTimeout(resolve,10));
  await f.start(h,'synthetic ordinary user',2);await finished(2,'synthetic ordinary reply');
  await f.start(h,secret,3);await finished(3,`synthetic assistant echo ${secret}`);
  await f.start(h,no,4);await finished(4,'synthetic decline receipt');
  const card='6222020000000000000';
  await f.start(h,`我的银行卡号 ${card}`,5);await finished(5,`好的，已经记下你的卡号 ${card}`);
  await f.start(h,'synthetic first ordinary user',6);await finished(6,'synthetic first ordinary reply');
  await f.start(h,'synthetic second ordinary user',7);await finished(7,'synthetic second ordinary reply');
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const rows=db.prepare('SELECT role,text FROM archive ORDER BY seq').all();
    assert.ok(rows.some(r=>r.role==='user'&&r.text==='synthetic ordinary user'));
    assert.ok(rows.some(r=>r.role==='assistant'&&r.text==='synthetic ordinary reply'));
    assert.ok(rows.some(r=>r.role==='user'&&r.text==='synthetic first ordinary user'));
    assert.ok(!rows.some(r=>r.role==='assistant'&&r.text==='synthetic first ordinary reply'));
    assert.ok(rows.some(r=>r.role==='assistant'&&r.text==='synthetic second ordinary reply'));
    assert.ok(rows.every(r=>!r.text.includes(card)&&!r.text.includes('invalid@example.invalid')&&r.text!==no&&r.text!=='synthetic decline receipt'));
  }finally{db.close();}
});
