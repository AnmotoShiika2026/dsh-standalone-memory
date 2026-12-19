import test from 'node:test';
import assert from 'node:assert/strict';
import {createEmbeddingRank,validateEmbeddingConfig} from '../modules/vectors/embedding-provider.mjs';
import {rankVerified,registerSemantic} from '../modules/vectors/semantic-host.mjs';
import {createConsole} from '../modules/console/console-host.mjs';
test('both entry points reject unrequested, disabled and withdrawn queries before remote I/O',async()=>{
 const source={kind:'host-user-quote',sessionId:'s',seq:0,block:0,utf16Offset:0,utf16Length:6};
 const msg=(id,text)=>({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]});
 const event=(seq,data)=>({type:'user/message',surfaceOp:'append',seq,data});
 const events=[event(0,msg('m','sample')),event(1,msg('request','请在本项目语义检索：synthetic query'))];
 const s={id:'s',seq:2,header:{id:'s',cwd:process.cwd()},inheritedEventCount:0,isOwnSeq:seq=>seq>=0&&seq<2,eventAt:i=>events[i]};
 let permit=true;const db={isolated:false,sessionSelected:()=>false,semanticPool:()=>['private-id'],read:()=>({state:'active',source,text:'sample',nextOffset:null}),automaticEvidenceRow:()=>[{summary:'sample',state:'active'}],historyAllowed:()=>permit};
 const hooks={},ctx={get:()=>({name:'fixture'}),sessions:{get:()=>s},on:(name,fn)=>hooks[name]=fn,tools:{register:t=>ctx.tool=t}};
 const h=harness(cloud,()=>Response.json({data:[0,1].map(index=>({index,embedding:[1]}))}));
 const config={historyLookup:false},call=createConsole(ctx,{use:(_s,_w,fn)=>fn(db),config,rank:h.rank,select:()=>s});const go=(query,signal)=>call({op:'semantic',sessionId:'s',args:{query}},signal);
 assert.equal((await go(query)).ok,false);config.historyLookup=true;await go('不要联网，synthetic query');await go(query,AbortSignal.abort());permit=false;await go(query);assert.equal(h.calls.length,0);
 permit=true;const out=await go(query);assert.equal(out.data.items[0].text,'sample');assert.deepEqual(JSON.parse(h.calls[0].init.body).input,[query,'sample']);
 registerSemantic(ctx,(_s,fn)=>fn(db),()=> 'fixture',h.rank);const exec=()=>ctx.tool.execute({},{agent:{id:'s'}});
 assert.equal(JSON.parse(await exec()).status,'not_requested');hooks['agent/inbox/claimed']({agent:{id:'s'},message:events[1].data,turn:1});hooks['session/event'](s,events[1]);const result=JSON.parse(await exec());assert.equal(result.candidates[0].excerpt,'sample');assert.equal(JSON.parse(await exec()).status,'not_requested');assert.equal(h.calls.length,2);
});
const local={provider:'local',model:'minishlab/potion-base-2M'};
const cloud={provider:'openai',baseUrl:'https://example.invalid/v1',model:'text-embedding-3-small',cloudConsent:true};
const query='synthetic query', rows=[{id:'private-id',text:'synthetic left'},{id:'second',text:'synthetic right'}];
const opts={limit:2,authorized:()=>true,canSend:()=>true};
const vectors=[[2,0],[0,3],[5,0]];
const response=()=>Response.json({data:[2,0,1].map(index=>({index,embedding:vectors[index]}))});
function harness(config,reply=response){const calls=[];let builtin=0;const rank=createEmbeddingRank(()=>config,()=>{builtin++;return {ok:true,model:'internal'};},{fetch:async(url,init)=>{calls.push({url:String(url),init});return reply(init);},getKey:()=> 'synthetic-token'});return {rank,calls,fallback:()=>builtin};}

test('direct local inference has no HTTP, env key or fallback',async()=>{
 let invoked=0;const forbidden=()=>assert.fail('unexpected operation');
 const rank=createEmbeddingRank(()=>local,forbidden,{fetch:forbidden,getKey:forbidden,localEmbed:(model,input,{signal})=>{assert.equal(model,local.model);assert.deepEqual(input,[query,...rows.map(x=>x.text)]);assert.ok(signal instanceof AbortSignal);invoked++;return vectors;}});
 const r=await rank(query,rows,{...opts,canSend:()=>false});assert.equal(r.ok,true);assert.equal(invoked,1);assert.deepEqual(r.candidates,[{id:'second',score:1}]);
});
test('cloud sends a single authorized text batch only; maps out-of-order embeddings by index',async()=>{
 const h=harness(cloud);const r=await h.rank(query,rows,opts);assert.equal(r.ok,true);assert.deepEqual(r.candidates,[{id:'second',score:1}]);assert.equal(h.calls.length,1);
 const {url,init}=h.calls[0];assert.equal(url,cloud.baseUrl+'/embeddings');assert.equal(init.redirect,'error');assert.ok(init.signal instanceof AbortSignal);assert.deepEqual(JSON.parse(init.body),{input:[query,...rows.map(r=>r.text)],model:cloud.model});assert.equal(new Headers(init.headers).get('authorization'),'Bearer synthetic-token');
});
test('host checks current scope and permits, including after a mid-call withdrawal',async()=>{
 let permitted=true,isolated=false;const source={kind:'host-user-quote',sessionId:'s',seq:1},row={id:'x',source,text:'fixture',raw:'fixture'};
 const db={isolated:false,sessionSelected:()=>isolated,semanticPool:()=>['x'],automaticEvidenceRow:()=>[{summary:'fixture',state:'active'}],read:()=>({...row,state:'active',nextOffset:null}),historyAllowed:()=>permitted};
 const h=harness(cloud,()=>{permitted=false;return Response.json({data:[0,1].map(index=>({index,embedding:[1,1]}))});});const go=()=>rankVerified(h.rank,query,[row],{db,s:{id:'s'},live:()=>true,signal:AbortSignal.timeout(5000)});
 isolated=true;assert.equal((await go()).ok,false);isolated=false;permitted=false;assert.equal((await go()).ok,false);assert.equal(h.calls.length,0);permitted=true;assert.equal((await go()).ok,false);assert.equal(h.calls.length,1);
});
test('experimental hybrid rank is pinned local and rechecks permits after ranking',async()=>{
 let permitted=true,checks=0;
 const source={kind:'host-user-quote',sessionId:'s',seq:1};
 const row={id:'older',source,text:'telescope calibration',raw:'telescope calibration'};
 const db={isolated:false,sessionSelected:()=>false,semanticPool:()=>[],semanticHybridPool:q=>{assert.equal(q,'telescope calibration');return [row.id];},automaticEvidenceRow:()=>[{summary:row.text,state:'active'}],read:()=>({...row,state:'active',nextOffset:null}),historyAllowed:()=>{checks++;return permitted;}};
 const forbidden=()=>assert.fail('expanded candidate reached the configured ranker');
 const run=()=>rankVerified(forbidden,row.text,[row],{db,s:{id:'s'},live:()=>true,experimentalLocalHybrid:true});
 const verified=await run();
 assert.equal(verified.ok,true);
 assert.equal(verified.candidates[0]?.id,row.id);
 assert.equal(checks,2);
 const pending=run();permitted=false;
 assert.deepEqual(await pending,{ok:false,code:'no_verified_candidates'});
});

test('no permission, no rows, no consent, invalid/over-budget input: never fetch or fall back',async()=>{
 for(const [cfg,q,input,options] of [[cloud,query,rows,{}],[cloud,query,rows,{...opts,authorized:()=>false}],[cloud,query,rows,{...opts,canSend:()=>false}],[cloud,query,[],opts],[{...cloud,cloudConsent:false},query,rows,opts],[{...local,baseUrl:'http://example.invalid'},query,rows,opts],[cloud,'不要联网 '+query,rows,opts],[cloud,query,Array.from({length:65},(_,id)=>({id,text:'x'})),opts]]){
 const h=harness(cfg);assert.equal((await h.rank(q,input,options)).ok,false);assert.equal(h.calls.length,0);assert.equal(h.fallback(),0);}
});
test('only absent or explicitly none uses existing ranker',async()=>{for(const cfg of [undefined,{provider:'none'}]){const h=harness(cfg);assert.equal((await h.rank(query,rows,opts)).model,'internal');assert.equal(h.fallback(),1);}for(const cfg of [null,{},'bad',{...local,model:'../malicious'},{...cloud,baseUrl:'http://example.invalid'},{...cloud,baseUrl:'https://user:pw@example.invalid'},{...cloud,baseUrl:'https://example.invalid/v1?key=x'},{...cloud,key:'secret'}])assert.throws(()=>validateEmbeddingConfig(cfg));});
test('bad responses are bounded and never expose diagnostics or downgrade',async()=>{for(const reply of [()=>new Response('synthetic-secret',{status:307}),()=>Response.json({data:[[0,0],[1,1],[2,2]].map((embedding,index)=>({embedding,index}))}),()=>Response.json({data:[[1],[1,2],[1]].map((embedding,index)=>({embedding,index}))}),()=>new Response('x',{headers:{'content-length':'99999999'}}),()=>Response.json({data:[0,0,2].map(index=>({index,embedding:[1,2]}))})]){const h=harness(cloud,reply);const r=await h.rank(query,rows,opts);assert.equal(r.ok,false);assert.ok(!JSON.stringify(r).includes('synthetic-secret'));assert.equal(h.fallback(),0);}});
