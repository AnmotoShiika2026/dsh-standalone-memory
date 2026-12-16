import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import isolation from '../session-isolation.cjs';
import core from '../core.cjs';
import {registerConsoleTransport} from '../console-transport.mjs';
import {isLoadedSession} from '../host-adapter.mjs';
import {importSelected} from '../import-host.mjs';
import {createConsole} from '../console-host.mjs';
import {sourceFor, verifySource, describeClaim} from './quotes.mjs';

export function consoleModule({ctx, config, store, profile, consoleScope, getImportSince}) {
  const {withStore, context, openStore} = store;
  const {ownerProfile, models} = profile;
  const previewClear=s=>{
    const cold=consoleScope.directory.owns(s);
    if(!s||!ownerProfile()||!cold&&!isLoadedSession(ctx,s))throw Error('A current host session is required.');
    const c=context(ctx,{agent:{id:s.id}},cold?s:undefined),file=path.join(c.dir,c.token+'.sqlite');
    try{fs.statSync(file);}catch(e){if(e.code==='ENOENT')return undefined;throw e;}
    return core.Store.previewClearFile(file,c.project,s.id,s.seq-1,config.sessionIsolation===true);
  };
  // Narrow write-only adapter: a migration snapshot cannot use withStore or be selected for another operation.
  const manualImport=(s,run)=>{if(config.conversationArchive===false||!consoleScope.directory.validManual(s))return {status:'disabled'};
    const c=context(ctx,{agent:{id:s.id}},s);fs.mkdirSync(c.dir,{recursive:true,mode:0o700});const db=openStore(c);
    try{return run(db);}finally{db.close();}};
  const fileImport=s=>{if(config.conversationArchive===false||!s.fileSource||!ownerProfile())return {status:'disabled'};
    // File logs can read only the workspace domain. Never fall back to it for an isolated SID.
    if(config.sessionIsolation===true)return {status:'isolated_file_import'};
    const c=context(ctx,{agent:{id:s.id}},s),file=path.join(c.dir,c.token+'.sqlite');
    if(c.project!==s.header.cwd)return {status:'unavailable'};
    if(fs.existsSync(file)){const read=new DatabaseSync(file,{readOnly:true});try{
      if(read.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='isolated_session_v1'").get()&&isolation.selected(read,c.project,s.id))return {status:'isolated_file_import'};
    }finally{read.close();}}
    fs.mkdirSync(c.dir,{recursive:true,mode:0o700});const db=openStore(c);try{return importSelected(s,db,getImportSince);}finally{db.close();}};
  const fileReferencePage=(cwd,page)=>{if(!ownerProfile())throw Error('Profile changed');const id='file-reference-management',c=context(ctx,{agent:{id}},{id,header:{id,cwd}}),file=path.join(c.dir,c.token+'.sqlite');if(!fs.existsSync(file))return {items:[],page,nextPage:null};const db=new core.Store(file,c.project,{globalIsolation:config.sessionIsolation===true});try{return db.fileReferencePage({page});}finally{db.close();}};
  // Only the owner directory dispatcher supplies a canonical workspace + unique IDs.
  const isolate=(cwd,ids,enabled)=>{if(!ownerProfile())throw Error('Profile changed');
    const id=ids[0],c=context(ctx,{agent:{id}},{id,header:{id,cwd}});fs.mkdirSync(c.dir,{recursive:true,mode:0o700});
    const db=new core.Store(path.join(c.dir,c.token+'.sqlite'),c.project,{globalIsolation:config.sessionIsolation===true});try{return db.setSessionIsolation(ids,enabled,{global:config.sessionIsolation===true});}finally{db.close();}};
  const referencePage=(cwd,id,page)=>consoleScope.directory.referencePage(cwd,id,page,config.sessionIsolation===true);
  // No tool registration or headless fallback: management is reachable only via the optional owner UI transport.
  ctx.inject?.(['connection','webServer'], sc => {
    const {directModel, ollama, rank} = models();
    const dispatch = createConsole(ctx, {
      ...consoleScope, use: withStore, previewClear, isolate, manualImport, fileImport, fileReferencePage,
      referencePage, sourceFor, verifySource, describeClaim, rank, config, directModel, ollama, getSince: getImportSince,
    });
    return registerConsoleTransport(sc, async (...args) => {
      if (ctx.isActive?.() === false) throw Error('Console unavailable');
      const result = await dispatch(...args);
      if (ctx.isActive?.() === false) throw Error('Console unavailable');
      return result;
    });
  });
}
