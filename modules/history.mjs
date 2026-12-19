import path from 'node:path';
import core from '../core.cjs';
import {isLoadedSession, profileName, readSessionPersistence} from './host/host-adapter.mjs';
import {registerHistory} from './recall/history.mjs';

export function historyModule({ctx, config, profile, store, trialEnabled, current}) {
  const {context} = store;
  const {ownerProfile} = profile;
  // Internal synthetic trial only. Never open a writable Store for an automatic history hint.
  const localHistory=trialEnabled
    ? (s,read)=>{
      if(!ownerProfile()||!isLoadedSession(ctx,s))throw Error('Inactive history scope');
      const c=context(s),file=path.join(c.dir,c.token+'.sqlite');
      const id=c.id;
      const result=core.Store.readHistoryFile(file,c.project,id,config.sessionIsolation===true,
        (db,identity,exact,historyStopped)=>read(Object.freeze({...db,historyStopped}),JSON.stringify([id,c.project,file,identity,db.isolated]),exact));
      if(!ownerProfile()||!c.check(true)) throw Error('History scope changed');
      return result;
    } : undefined;
  function pinHistory(s){
    if(!ownerProfile()||!isLoadedSession(ctx,s))throw Error('Inactive history scope');
    const c=context(s),id=c.id,global=config.sessionIsolation===true;
    const open=core.Store.pinHistoryFile(path.join(c.dir,c.token+'.sqlite'),c.project,id,global);
    const sameDomain=()=>ownerProfile()&&c.check(true);
    return {open,sameDomain};
  }
  registerHistory(ctx,pinHistory,()=>{try{return readSessionPersistence(ctx);}catch{return undefined;}},()=>profileName(ctx),current,config.sessionIsolation===true,localHistory);
}
