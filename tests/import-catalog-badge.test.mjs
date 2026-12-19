import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';

import core from '../core.cjs';
import {createConsole,createLoadedDirectory} from '../modules/console/console-host.mjs';
import {hash} from '../modules/console/profile-directory.mjs';
import {importSelected} from '../modules/imports/import-host.mjs';

test('fresh import catalog badges derive only from visible references in the exact owner workspace and sid', async t=>{
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'import-badge-'))), priorHome=process.env.DSH_HOME;
 process.env.DSH_HOME=root;
 t.after(()=>{if(priorHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=priorHome;fs.rmSync(root,{recursive:true,force:true});});
 const makeDir=p=>{fs.mkdirSync(p,{recursive:true});return fs.realpathSync.native(p);};
 const cwd=makeDir(path.join(root,'first')),other=makeDir(path.join(root,'second')),ownerDir=makeDir(path.join(root,'owner'));
 const dataDir=makeDir(path.join(root,'data','dsh-standalone-memory'));
 const owner='primary', workspaceId=hash([owner,cwd]), ts=Date.now()-1000, privateText='private text not for catalog';
 let profile={name:owner,dir:ownerDir};
 const sessions=new Map(['live','plainArchive'].map(id=>[id,{id,header:{id,cwd},inheritedEventCount:0}]));
 const ctx={sessions:{get:id=>sessions.get(id),list:()=>[...sessions.values()]},get:k=>k==='profileContext'?profile:k==='workspaceRegistry'?{list:()=>[{path:cwd,sessionIds:['file','private','inactivePrivate','inactiveShared','elsewhere','otherProfile','zero','hidden','unlistedMatch']}]}:undefined};
 const store=(workspace,key,fn,opts)=>{const db=new core.Store(path.join(dataDir,hash([key,workspace])+'.sqlite'),workspace,opts);try{return fn(db);}finally{db.close();}};
 const row=(seq=1)=>({seq,userSeq:seq,ts,userTs:ts,role:'user',kind:'visible-user-text',text:privateText});
 const insert=(db,sid,references=[row()])=>db.archiveImportSelected({epoch:db.archiveStatus().epoch,sid,references});
 const read=(x,args={})=>x({op:'workspaceSessions',args:{workspaceId,purpose:'import',...args}});
 const toFlags=res=>{assert.equal(res.ok,true,JSON.stringify(res));assert.doesNotMatch(JSON.stringify(res),new RegExp(privateText));return Object.fromEntries(res.data.items.map(r=>[r.id,r.imported]));};
 const sourceId='file';
 const event={seq:0,type:'user/message',time:ts,surfaceOp:'append',data:{id:'synthetic',source:{kind:'user'},role:'user',content:[{type:'text',text:privateText}]}};
 const make=(sessionIsolation=false)=>createConsole(ctx,{...createLoadedDirectory(ctx),config:{sessionIsolation},parseFile:()=>({header:{id:sourceId,cwd:other},events:[event],inheritedEventCount:0}),fileImport:s=>store(s.header.cwd,owner,db=>importSelected(s,db,()=>0))});
 const rpc=make();
 assert.equal(Object.values(toFlags(await read(rpc))).every(v=>v===false),true);
 assert.deepEqual(fs.readdirSync(dataDir),[]);
 store(cwd,owner,db=>{
  assert.equal(db.archiveTurn({epoch:db.archiveStatus().epoch,sid:'plainArchive',user:row()}),1);
  assert.equal(insert(db,'live').referenceCount,1);
  assert.equal(insert(db,'live').referenceCount,0);
  assert.equal(insert(db,'zero',[]).referenceCount,0);
  assert.equal(insert(db,'unlisted').referenceCount,1);
  assert.equal(insert(db,'hidden').referenceCount,1);
  assert.equal(db.setSessionIsolation(['private','inactiveShared'],true),2);
 });
 store(cwd,owner,db=>assert.equal(insert(db,'private').referenceCount,1),{sessionId:'private'});
 store(cwd,owner,db=>assert.equal(insert(db,'inactivePrivate').referenceCount,1),{sessionId:'inactivePrivate'});
 // A retained shared row must not mark an isolated SID as readable in the catalogue.
 const rawDb=new DatabaseSync(path.join(dataDir,hash([owner,cwd])+'.sqlite'));
 try{rawDb.prepare('INSERT INTO import_reference_v1 VALUES(?,?,1,1,?,?,?)').run(cwd,'inactiveShared','user','visible-user-text',privateText);}finally{rawDb.close();}
 store(other,owner,db=>assert.equal(insert(db,'elsewhere').referenceCount,1));
 store(cwd,'secondary',db=>assert.equal(insert(db,'otherProfile').referenceCount,1));
 const upload=await rpc({op:'importSelectedFile',confirm:true,args:{workspaceId,base64:Buffer.from('synthetic').toString('base64')}});
 assert.equal(upload.data?.referenceCount,1,JSON.stringify(upload));
 // Older, visible references are discovered without introducing or backfilling receipts.
 assert.deepEqual(toFlags(await read(make())),{elsewhere:false,file:true,hidden:true,inactivePrivate:false,inactiveShared:false,live:true,otherProfile:false,plainArchive:false,private:true,unlistedMatch:false,zero:false});
 assert.deepEqual(toFlags(await read(make(true))),{elsewhere:false,file:false,hidden:false,inactivePrivate:true,inactiveShared:false,live:false,otherProfile:false,plainArchive:false,private:true,unlistedMatch:false,zero:false});
 assert.equal((await read(rpc)).data.items.find(r=>r.id==='file').actionable,false);
 // The persisted metadata snapshot must never cache badge or authorization.
 assert.equal((await rpc({op:'workspaces',args:{purpose:'import'}})).ok,true);
 const cached=(await make()({op:'cachedDirectory'})).data.groups.flatMap(g=>g.items);
 assert.ok(cached.length>0);
 assert.ok(cached.every(r=>!Object.hasOwn(r,'imported')));
 for(const request of [{op:'sessions'},{op:'workspaceSessions',args:{workspaceId}},{op:'workspaceSessions',args:{workspaceId,purpose:'isolation'}},{op:'verifySessions',args:{workspaceId,purpose:'import',sessionIds:['live']}}]){
  const res=await rpc(request);assert.equal(res.ok,true,JSON.stringify(res));assert.ok(res.data.items.every(r=>!Object.hasOwn(r,'imported')));
 }
 assert.equal((await read(rpc,{workspaceId:hash([owner,'not a host workspace'])})).error,'session_unavailable');
 store(cwd,owner,db=>{assert.equal(db.purgeArchiveSession('live'),true);assert.equal(db.purgeArchiveSession('private'),true);assert.equal(db.purgeArchiveSession('hidden'),true);});
 assert.deepEqual(toFlags(await read(rpc)),{elsewhere:false,file:true,hidden:false,inactivePrivate:false,inactiveShared:false,live:false,otherProfile:false,plainArchive:false,private:false,unlistedMatch:false,zero:false});
 profile={name:'secondary',dir:ownerDir};
 assert.equal((await read(rpc)).ok,false);
});
