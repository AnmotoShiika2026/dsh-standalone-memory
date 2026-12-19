import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {hash,nativeDirectory,profileReceipts} from '../modules/console/profile-directory.mjs';
import {createConsole} from '../modules/console/console-host.mjs';

// Entirely synthetic metadata. No real profile or session persistence is opened.
function fixture(){
 const cwd=fs.realpathSync.native(process.cwd()), owner='test', workspaceId=hash([owner,cwd]);
 const live=new Map(), permits=new Map(), snaps=[], counts={lists:0,registries:0};
 const header=id=>({id,cwd,createdAt:1234});
 const snap=id=>({header:header(id),revision:'r1',formatStatus:'current'});
 for(const id of ['ours','cold','foreign-live','restored','wrong-birth','duplicate','derived'])snaps.push(snap(id));
 snaps.push(snap('duplicate')); snaps.at(-2).header.parentSession='root';
 for(const id of ['ours','wrong-birth','restored','duplicate','derived'])permits.set(id,{id,cwd,born:id==='wrong-birth'?5678:1234});
 for(const id of ['foreign-live','restored'])live.set(id,{id,header:header(id),inheritedEventCount:0,seq:3});
 const sessions={get:id=>live.get(id),list:()=>live.values()},p={identity:'global',async list(){counts.lists++;return snaps;},async open(){throw Error('must not read chats');}};
 const services={sessionPersistence:p,profileContext:{name:owner},workspaceRegistry:{async list(){counts.registries++;return [{path:cwd,sessionIds:['registry-only']}];}}};
 const ctx={sessions,get:k=>services[k]},receipts={owner,same:()=>services.profileContext.name===owner,get:id=>permits.get(id),all:()=>[...permits.values()],flags:(_cwd,ids)=>ids.map(id=>id==='restored')};
 const d=nativeDirectory(ctx,receipts),rpc=createConsole(ctx,{...d,config:{}});
 return {rpc,d,counts,permits,workspaceId,cwd,services,live};
}
test('one owner batch checks fresh evidence, no restore or log reads',async()=>{
 const {rpc,counts,workspaceId,permits,cwd}=fixture();const sessionIds=['ours','cold','foreign-live','restored','wrong-birth','duplicate','derived','registry-only','missing'];
 const request={op:'verifySessions',args:{workspaceId,sessionIds,purpose:'import'}};
 const result=await rpc(request);assert.equal(result.ok,true,JSON.stringify(result));
 assert.deepEqual(result.data.items.map(i=>[i.id,i.actionable]),sessionIds.map(id=>[id,['ours','restored'].includes(id)]));
 assert.deepEqual(result.data.items.filter(i=>i.actionable).map(i=>i.sessionIsolated),[false,true]);assert.equal(result.data.verified,2);assert.equal(result.data.unverified,7);assert.deepEqual(counts,{lists:1,registries:1});
 permits.set('cold',{id:'cold',cwd,born:1234});assert.equal((await rpc(request)).data.verified,3);
});
test('global load alone cannot upgrade a provisional selection; existing sidebar workflow is unaffected',async()=>{
 const {d,rpc,workspaceId,live}=fixture();const args={workspaceId,sessionIds:['cold']};
 assert.equal((await rpc({op:'verifySessions',args})).data.items[0].reason,'profile_unverified');
 live.set('cold',{id:'cold',header:{...live.get('restored').header,id:'cold'},inheritedEventCount:0,seq:1});
 assert.equal((await rpc({op:'verifySessions',args})).data.items[0].reason,'profile_unverified');
 assert.equal(await d.select('cold','status'),live.get('cold'));
 for(const purpose of ['import','isolation'])assert.equal((await rpc({op:'workspaceSessions',args:{workspaceId,purpose}})).data.items.find(i=>i.id==='cold').actionable,true);
});
test('only observed profile births persist to receipts, not a restored object or equivalent cwd/name',t=>{
 const prior=process.env.DSH_HOME,home=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-test-receipts-'));process.env.DSH_HOME=home;
 t.after(()=>{if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;fs.rmSync(home,{recursive:true,force:true});});
 const {live,cwd}=fixture(),events=new Map(),ctx={on:(k,f)=>events.set(k,f),get:()=>({name:'one'}),sessions:{get:id=>live.get(id)}};
 const receipts=profileReceipts(ctx);
 for(const [id,seq] of [['fresh',0],['restore',3]]){const s={id,header:{id,cwd,createdAt:1234},inheritedEventCount:0,seq,isOwnSeq:()=>true};live.set(id,s);events.get('session/created')(s);events.get('session/event')(s,{seq:0,type:'test/metadata'});}
 assert.equal(receipts.get('fresh').cwd,cwd);assert.equal(receipts.get('restore'),undefined);
 assert.equal(profileReceipts({...ctx,get:()=>({name:'two'})}).get('fresh'),undefined);
});
test('malformed verification batches rejected before touching directory',async()=>{
 const {rpc,workspaceId,counts}=fixture(); for(const args of [{workspaceId,sessionIds:[]},{workspaceId,sessionIds:['a','a']},{workspaceId,sessionIds:Array.from({length:21},(_,i)=>String(i))},{workspaceId,sessionIds:['a'],name:'test'},{workspaceId,sessionIds:['a'],purpose:'grant'}])assert.equal((await rpc({op:'verifySessions',args})).error,'invalid_request');
 assert.equal(counts.lists,0);
});
