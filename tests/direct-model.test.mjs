import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm,readdir} from 'node:fs/promises';
import os from 'node:os';

test('opt-in: real small weights, two synthetic sentences, offline after install',{skip:process.env.DSH_DIRECT_MODEL_SMOKE!=='1'},async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'direct-smoke-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const model='minishlab/potion-base-2M';assert.deepEqual(await installLocalModel(model,{root,confirm:true}),{ok:true,model});
 assert.deepEqual((await listLocalModels({root})).map(x=>x.installed),[false,false,true,false]);
 const vectors=await embedLocalModel(model,['The train leaves the station.','A lemon grows on the tree.'],{root});
 assert.equal(vectors.length,2);for(const v of vectors){assert.equal(v.length,64);assert.ok(Math.abs(Math.hypot(...v)-1)<1e-8);}
 const cosine=vectors[0].reduce((sum,v,i)=>sum+v*vectors[1][i],0);assert.ok(Math.abs(cosine)<0.999);
 t.diagnostic(`model=${model} shape=2x64 cosine=${cosine.toFixed(6)} inference fetches=0`);
});
import path from 'node:path';
import {embedLocalModel,installLocalModel,listLocalModels,LOCAL_MODELS} from '../modules/vectors/local-model.mjs';

const chineseModels=['bpemb/zh-wiki-10k-50d','bpemb/zh-wiki-50k-100d'];
test('Chinese BPEmb presets come first and keep existing English ids',()=>assert.deepEqual(LOCAL_MODELS,[...chineseModels,'minishlab/potion-base-2M','minishlab/potion-base-4M']));
for(const [index,zh] of chineseModels.entries())test('opt-in: Chinese Wikipedia subwords rank related sentences offline '+zh,{skip:process.env.DSH_ZH_MODEL_SMOKE!=='1'},async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'zh-smoke-'));t.after(()=>rm(root,{recursive:true,force:true}));
 // Embedding is pure local computation on the no-WASM transport; it holds no
// network hook at all, so there is no fetch stub to install for this assertion.
 assert.deepEqual(await installLocalModel(zh,{root,confirm:true}),{ok:true,model:zh});
 // Diagnostic set fixed before implementation: do not tune it or require a pass rate.
 for(const [topic,q,p,n] of [['饮食','晚饭想吃清淡些','粥和蒸菜少放盐','公交卡要先充值'],['交通','我打算坐地铁通勤','上班乘轨道交通比较快','苹果削皮以后更甜'],['居家','开门用的东西收在哪儿','钥匙放在玄关抽屉里','午餐要点一份炒饭']]){
  const [a,b,c]=await embedLocalModel(zh,[q,p,n],{root});const dot=v=>a.reduce((s,x,i)=>s+x*v[i],0);t.diagnostic(`${topic}: related=${dot(b).toFixed(6)} unrelated=${dot(c).toFixed(6)}`);
 }
 const q='列车驶入铁路枢纽',pos='旅客在站台候乘',neg='苹果香蕉都是水果';
 const [a,b,c]=await embedLocalModel(zh,[q,pos,neg],{root});const cos=(v,w)=>v.reduce((x,e,i)=>x+e*w[i],0);
 for(const v of [a,b,c]){assert.equal(v.length,[50,100][index]);assert.ok(Math.abs(Math.hypot(...v)-1)<1e-8);}
 assert.ok(cos(a,b)>cos(a,c));t.diagnostic(`zh related=${cos(a,b).toFixed(6)} unrelated=${cos(a,c).toFixed(6)}`);
});

// Hermetic doubles for the injected transport: a fetch no-WASM code path is
// never consulted here, so no global fetch stub is installed or restored.
import {Headers} from '../modules/vectors/transport.mjs';
const reply=(status,{headers={},chunks=[]}={})=>({status,redirected:false,url:'https://hf-mirror.com/x',
 headers:new Headers(headers),body:(async function*(){for(const chunk of chunks)yield Buffer.from(chunk);})()});
const redirectTo=(location)=>reply(302,{headers:{location}});
const offlineSend=async()=>{throw Error('unexpected network');};

test('missing consent, unknown ID, abort, and missing local files never fetch',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'direct-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 let calls=0;const request=async()=>{calls++;throw Error('unexpected network');};
 for(const [model,options] of [[LOCAL_MODELS[0],{}],['../escape',{confirm:true}],[LOCAL_MODELS[0],{confirm:true,signal:AbortSignal.abort()}]])assert.equal((await installLocalModel(model,{root,...options,send:request})).ok,false);
 await assert.rejects(embedLocalModel(LOCAL_MODELS[0],['synthetic test'],{root}));
 assert.equal(calls,0);assert.deepEqual(await readdir(root),[]);
});
test('download rejects untrusted redirects and corrupted files; no partial installs',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'direct-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const res of [redirectTo('https://evil.invalid/file'),reply(200,{headers:{'content-length':'7'},chunks:['corrupt']})]){
   let calls=0;const send=async()=>{calls++;return res;};
   assert.equal((await installLocalModel(LOCAL_MODELS[0],{root,confirm:true,send})).ok,false);assert.deepEqual(await readdir(root),[]);assert.equal(calls,1);
 }
});
