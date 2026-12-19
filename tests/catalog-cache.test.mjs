import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createConsole} from '../modules/console/console-host.mjs';
import {catalogCache} from '../modules/console/catalog-cache.mjs';
const id='a'.repeat(64);
test('corruption, expiry, capacity and linked paths return no cache',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'catalog-bounds-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const ctx={get:()=>({name:'owner',dir})},cache=catalogCache(ctx),group={workspaceId:id,cwd:dir,sessions:[{id:'s',title:'label',actionable:true,body:'PRIVATE'}]},groups=new Map([[id,group]]);
 cache.record(groups);const [name]=await fs.readdir(dir),file=path.join(dir,name),raw=await fs.readFile(file,'utf8');assert.doesNotMatch(raw,/PRIVATE|actionable|selected/i);
 const d=JSON.parse(raw);d.at-=7*86400000;await fs.writeFile(file,JSON.stringify(d));assert.deepEqual(cache.read(),[]);
 await fs.writeFile(file,'{');assert.deepEqual(cache.read(),[]);catalogCache(ctx).record(groups);assert.equal(cache.read().length,1);
 await fs.writeFile(file,Buffer.alloc(2*1024*1024+1));assert.deepEqual(cache.read(),[]);
 await fs.writeFile(file,raw);const outside=path.join(dir,'other');await fs.link(file,outside);assert.deepEqual(cache.read(),[]);catalogCache(ctx).record(new Map());assert.equal(await fs.readFile(outside,'utf8'),raw);
});
test('owner catalog snapshot survives a new host dispatcher without permissions, text or selection',async(t)=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'catalog-cache-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));let profile={dir,name:'primary'};
 const groups=new Map([[id,{workspaceId:id,cwd:dir,displayName:'Workspace',sessions:[{id:'s',title:'Title',body:'PRIVATE BODY',actionable:true,sessionIsolated:true}]}]]);
 const make=()=>createConsole({get:()=>profile},{directory:{managementGroups:async()=>groups},config:{}});
 const rpc=make();assert.equal((await rpc({op:'workspaces',args:{purpose:'import'}})).ok,true);
 const expected={groups:[{workspaceId:id,cwd:dir,displayName:'Workspace',items:[{id:'s',title:'Title'}]}]};
 assert.deepEqual(await make()({op:'cachedDirectory'}),{ok:true,data:expected});
 assert.equal((await rpc({op:'cachedDirectory',args:{groups:[]}})).ok,false);
 profile={dir,name:'other'};assert.deepEqual((await make()({op:'cachedDirectory'})).data,{groups:[]});assert.deepEqual((await rpc({op:'cachedDirectory'})).data,{groups:[]});
});
