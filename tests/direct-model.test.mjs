import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm,readdir} from 'node:fs/promises';
import os from 'node:os';

test('opt-in: real small weights, two synthetic sentences, offline after install',{skip:process.env.DSH_DIRECT_MODEL_SMOKE!=='1'},async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'direct-smoke-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const model=LOCAL_MODELS[0];assert.deepEqual(await installLocalModel(model,{root,confirm:true}),{ok:true,model});
 const net=t.mock.method(globalThis,'fetch',()=>{throw Error('offline');});
 assert.deepEqual((await listLocalModels({root})).map(x=>x.installed),[true,false]);
 const vectors=await embedLocalModel(model,['The train leaves the station.','A lemon grows on the tree.'],{root});
 assert.equal(vectors.length,2);for(const v of vectors){assert.equal(v.length,64);assert.ok(Math.abs(Math.hypot(...v)-1)<1e-8);}
 const cosine=vectors[0].reduce((sum,v,i)=>sum+v*vectors[1][i],0);assert.ok(Math.abs(cosine)<0.999);assert.equal(net.mock.callCount(),0);
 t.diagnostic(`model=${model} shape=2x64 cosine=${cosine.toFixed(6)} inference fetches=0`);
});
import path from 'node:path';
import {embedLocalModel,installLocalModel,listLocalModels,LOCAL_MODELS} from '../local-model.mjs';

test('missing consent, unknown ID, abort, and missing local files never fetch',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'direct-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const request=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network');});
 for(const [model,options] of [[LOCAL_MODELS[0],{}],['../escape',{confirm:true}],[LOCAL_MODELS[0],{confirm:true,signal:AbortSignal.abort()}]])assert.equal((await installLocalModel(model,{root,...options})).ok,false);
 await assert.rejects(embedLocalModel(LOCAL_MODELS[0],['synthetic test'],{root}));
 assert.equal(request.mock.callCount(),0);assert.deepEqual(await readdir(root),[]);
});
test('download rejects untrusted redirects and corrupted files; no partial installs',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'direct-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const res of [new Response(null,{status:302,headers:{Location:'https://evil.invalid/file'}}),new Response('corrupt')]){
   const fn=t.mock.method(globalThis,'fetch',async()=>res.clone());assert.equal((await installLocalModel(LOCAL_MODELS[0],{root,confirm:true})).ok,false);assert.deepEqual(await readdir(root),[]);assert.equal(fn.mock.callCount(),1);fn.mock.restore();
 }
});
