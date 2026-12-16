import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import core from '../core.cjs';
import {loadedSession, profileName, isLoadedSession} from '../host-adapter.mjs';
export const name = 'dsh-standalone-memory';

function context(ctx,exec,verifiedConsoleSession){
  const session=verifiedConsoleSession??(exec?.agent?.id && loadedSession(ctx,exec.agent.id));
  if(!session||typeof session.id!=='string'||!session.id.trim()||session.id.length>512||session.id!==exec.agent.id||session.header?.id!==session.id||!path.isAbsolute(session.header?.cwd??'')) throw Error('A session with an absolute initial workspace is required.');
  // Deliberately pin to the creation workspace (never process.cwd or tool arguments).
  const project=fs.realpathSync.native(session.header.cwd);
  // A shared DSH_HOME can host multiple profiles. Legacy unscoped DBs are intentionally not adopted.
  const home=process.env.DSH_HOME||path.join(os.homedir(),'.dsh');
  if(!path.isAbsolute(home)) throw Error('DSH_HOME must be absolute.');
  const profile=profileName(ctx);
  if(typeof profile!=='string'||!profile.trim())throw Error('A host profile identity is required.');
  const token=createHash('sha256').update(JSON.stringify([profile,project])).digest('hex');
  return {session,project,dir:path.join(home,'data',name),token};
}

export function storeServices(ctx, config, consoleScope, pagedProjection) {
  const openStore=c=>new core.Store(path.join(c.dir,c.token+'.sqlite'),c.project,{sessionId:config.sessionIsolation===true?c.session.id:null,actorId:c.session.id,globalIsolation:config.sessionIsolation===true,pagedProjection:pagedProjection===true});
  function withStore(s, write, fn) {
    const cold = consoleScope.directory.owns(s);
    if (!s || (!cold && !isLoadedSession(ctx, s))) throw Error('A current host session is required.');
    const c = context(ctx, {agent: {id: s.id}}, cold ? s : undefined);
    if (!write) {
      try { fs.statSync(path.join(c.dir, c.token + '.sqlite')); }
      catch (e) { if (e?.code === 'ENOENT') return undefined; throw e; }
    } else {
      fs.mkdirSync(c.dir, {recursive: true, mode: 0o700});
    }
    const db = openStore(c);
    let pending = false;
    try {
      const result = fn(db);
      if (!(result instanceof Promise)) return result;
      const value = result.then(data => {
        if (config.sessionIsolation !== true && db.isolated !== db.sessionSelected(s.id)) {
          throw Error('Session isolation changed.');
        }
        return data;
      }).finally(() => db.close());
      pending = true;
      return value;
    } finally {
      if (!pending) db.close();
    }
  }
  return {context, openStore, withStore};
}
