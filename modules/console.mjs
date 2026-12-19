import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import isolation from './storage/session-isolation.cjs';
import {assertWorkspaceFormat} from './storage/workspace-format.cjs';
import core from '../core.cjs';
import {observeCapability} from './host/diagnostics.mjs';
import {hostWarn, recordRegistrationFailure} from './host/host-adapter.mjs';
import {importSelected} from './imports/import-host.mjs';
import {createConsole} from './console/console-host.mjs';
import {sourceFor, verifySource, describeClaim} from './quotes.mjs';

export function consoleModule({ctx, config, bindConsole, store, profile, consoleScope, getImportSince}, onDispose) {
  const {withStore, context, openStore} = store;
  const {ownerProfile, models} = profile;
  const previewClear=s=>{
    if(!s||!ownerProfile())throw Error('A current host session is required.');
    const c=context(s,'selected'),file=path.join(c.dir,c.token+'.sqlite');
    try{fs.statSync(file);}catch(e){if(e.code==='ENOENT')return undefined;throw e;}
    return core.Store.previewClearFile(file,c.project,s.id,s.seq-1,config.sessionIsolation===true);
  };
  // Narrow write-only adapter: a migration snapshot cannot use withStore or be selected for another operation.
  const manualImport=(s,run)=>{if(config.conversationArchive===false||!consoleScope.directory.validManual(s))return {status:'disabled'};
    const c=context(s,'management');fs.mkdirSync(c.dir,{recursive:true,mode:0o700});const db=openStore(c);
    try{return run(db);}finally{db.close();}};
  const fileImport=s=>{if(config.conversationArchive===false||!s.fileSource||!ownerProfile())return {status:'disabled'};
    // File logs can read only the workspace domain. Never fall back to it for an isolated SID.
    if(config.sessionIsolation===true)return {status:'isolated_file_import'};
    const c=context(s,'management'),file=path.join(c.dir,c.token+'.sqlite');
    if(c.project!==s.header.cwd)return {status:'unavailable'};
    if(fs.existsSync(file)){const read=new DatabaseSync(file,{readOnly:true});try{
      read.exec('BEGIN');assertWorkspaceFormat(read);
      if(read.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='isolated_session_v1'").get()&&isolation.selected(read,c.project,s.id))return {status:'isolated_file_import'};
    }finally{read.close();}}
    fs.mkdirSync(c.dir,{recursive:true,mode:0o700});const db=openStore(c);try{return importSelected(s,db,getImportSince);}finally{db.close();}};
  const fileReferencePage=(cwd,page)=>{if(!ownerProfile())throw Error('Profile changed');const id='file-reference-management',c=context({id,header:{id,cwd}},'management'),file=path.join(c.dir,c.token+'.sqlite');if(!fs.existsSync(file))return {items:[],page,nextPage:null};const db=new core.Store(file,c.project,{globalIsolation:config.sessionIsolation===true});try{return db.fileReferencePage({page});}finally{db.close();}};
  // Only the owner directory dispatcher supplies a canonical workspace + unique IDs.
  const isolate=(cwd,ids,enabled)=>{if(!ownerProfile())throw Error('Profile changed');
    const id=ids[0],c=context({id,header:{id,cwd}},'management');fs.mkdirSync(c.dir,{recursive:true,mode:0o700});
    const db=new core.Store(path.join(c.dir,c.token+'.sqlite'),c.project,{globalIsolation:config.sessionIsolation===true});try{return db.setSessionIsolation(ids,enabled,{global:config.sessionIsolation===true});}finally{db.close();}};
  const referencePage=(cwd,id,page)=>consoleScope.directory.referencePage(cwd,id,page,config.sessionIsolation===true);
  // No tool registration or headless fallback: management is reachable only via the optional owner UI transport.
  const unavailable = () => {
    observeCapability(ctx, 'console', 'unavailable');
    hostWarn(ctx, 'console unavailable');
  };
  let current, closed = false;
  function retire() {
    const previous = current;
    current = undefined;
    previous?.();
  }
  function close() { closed = true; retire(); }
  onDispose(close);
  function setup(register) {
    if (closed) return;
    retire();
    if (closed || current) return;
    try {
      const release = bind(register);
      const dispose = () => {
        if (current === dispose) current = undefined;
        try { Promise.resolve(release()).catch(unavailable); }
        catch { unavailable(); }
      };
      if (closed || current) return dispose();
      current = dispose;
      observeCapability(ctx, 'console', 'available');
      return dispose;
    } catch { unavailable(); }
  }
  function bind(register) {
    const {directModel, ollama, rank} = models();
    const dispatch = createConsole(ctx, {
      ...consoleScope, use: withStore, previewClear, isolate, manualImport, fileImport, fileReferencePage,
      referencePage, sourceFor, verifySource, describeClaim, rank, config, directModel, ollama, getSince: getImportSince,
    });
    return register(async (...args) => {
      if (ctx.isActive?.() === false) throw Error('Console unavailable');
      const result = await dispatch(...args);
      if (ctx.isActive?.() === false) throw Error('Console unavailable');
      return result;
    });
  }
  try { bindConsole(setup); }
  catch (error) {
    close();
    const state = recordRegistrationFailure(ctx, error);
    if (!state) unavailable();
    else if (state !== 'missing') hostWarn(ctx, 'console unavailable');
  }
}
