import path from 'node:path';
import core from '../core.cjs';
import {isLoadedSession, profileName, sessionPersistence} from '../host-adapter.mjs';
import {registerHistory} from '../history.mjs';

export function historyModule({ctx, config, profile, store, trialEnabled, current}) {
  const {context} = store;
  const {ownerProfile} = profile;
  // Internal synthetic trial only. Never open a writable Store for an automatic history hint.
  const localHistory=trialEnabled
    ? (s,read)=>{
      if(!ownerProfile()||!isLoadedSession(ctx,s))throw Error('Inactive history scope');
      const c=context(ctx,{agent:{id:s.id}}),file=path.join(c.dir,c.token+'.sqlite');
      const id=s.id;
      const result=core.Store.readHistoryFile(file,c.project,id,config.sessionIsolation===true,
        (db,identity,exact,historyStopped)=>read(Object.freeze({...db,historyStopped}),JSON.stringify([id,c.project,file,identity,db.isolated]),exact));
      const after=context(ctx,{agent:{id}});
      if(!ownerProfile()||after.session!==s||s.id!==id||after.project!==c.project||after.dir!==c.dir||after.token!==c.token)
        throw Error('History scope changed');
      return result;
    } : undefined;
  function pinHistory(s){
    if(!ownerProfile()||!isLoadedSession(ctx,s))throw Error('Inactive history scope');
    const id=s.id,c=context(ctx,{agent:{id}}),global=config.sessionIsolation===true;
    const open=core.Store.pinHistoryFile(path.join(c.dir,c.token+'.sqlite'),c.project,id,global);
    const sameDomain=()=>{
      if(!ownerProfile()||s.id!==id||!isLoadedSession(ctx,s)||(config.sessionIsolation===true)!==global)return false;
      const after=context(ctx,{agent:{id}});
      return after.session===s&&after.project===c.project&&after.dir===c.dir&&after.token===c.token;
    };
    return {open,sameDomain};
  }
  registerHistory(ctx,pinHistory,()=>sessionPersistence(ctx),()=>profileName(ctx),current,config.sessionIsolation===true,localHistory);
}
