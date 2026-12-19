import fs from 'node:fs';
import {types} from 'node:util';
import path from 'node:path';
import {dataHome} from './host/data-home.cjs';
import { createHash } from 'node:crypto';
import core from '../core.cjs';
import {observeCapability} from './host/diagnostics.mjs';
import {hostActive, loadedSession, storageIdentity, storageProfile} from './host/host-adapter.mjs';
import {asyncResult} from './host/capability.mjs';
export const name = 'dsh-standalone-memory';

export function storeServices(ctx, config, consoleScope, pagedProjection) {
  const home = dataHome();
  const owner = storageProfile(ctx);
  const globalIsolation = config.sessionIsolation === true;
  const identities = new WeakMap();
  let observedActivity = false;
  function refuse() {
    observeCapability(ctx, 'storage', 'rejected', 'operation');
    throw Object.assign(Error('Storage scope unavailable'), {code:'host_storage_rejected'});
  }
  // Management is reserved for verified imports and explicit workspace actions.
  // Loaded sessions and directory grants cannot substitute for one another.
  function context(session, mode = 'loaded') {
    let id, cwd, born, project, cold;
    const selected = mode === 'selected', management = mode === 'management';
    function authorized() {
      const owns = selected && consoleScope.directory.owns(session);
      if (asyncResult(owns) || typeof owns !== 'boolean') return false;
      if (cold === undefined) cold = owns;
      if (owns !== cold) return false;
      if (management || cold) return true;
      const loaded = loadedSession(ctx, id);
      return !asyncResult(loaded) && loaded === session;
    }
    function check(delivery = false) {
      try {
        if (!authorized()) return false;
        const profile = storageProfile(ctx), now = storageIdentity(session);
        // A service lookup can synchronously dispose its own host.
        const activity = hostActive(ctx);
        if (activity.active === true) observedActivity = true;
        else if (observedActivity || activity.state !== 'missing') return false;
        return now.id === id && now.cwd === cwd && now.born === born && profile.name === owner.name &&
          profile.dir === owner.dir && profile.home === owner.home && dataHome() === home &&
          (config.sessionIsolation === true) === globalIsolation && (!delivery || fs.realpathSync.native(cwd) === project);
      } catch { return false; }
    }
    try {
      if (!selected && !management && mode !== 'loaded') throw Error();
      ({id, cwd, born} = storageIdentity(session));
      if (!path.isAbsolute(cwd) || !path.isAbsolute(home) || !authorized()) throw Error();
      project = fs.realpathSync.native(cwd);
    } catch { return refuse(); }
    if (!check()) return refuse();
    const prior = identities.get(session);
    if (prior && (prior.id !== id || prior.cwd !== cwd || prior.born !== born || prior.project !== project || prior.cold !== cold)) return refuse();
    if (!prior) identities.set(session, {id, cwd, born, project, cold});
    const token = createHash('sha256').update(JSON.stringify([owner.name,project])).digest('hex');
    return {id, project, dir:path.join(home,'data',name), token, check};
  }
  function openStore(c) {
    let db;
    try {
      db = new core.Store(path.join(c.dir,c.token+'.sqlite'), c.project, {
        sessionId:globalIsolation ? c.id : null, actorId:c.id, globalIsolation, pagedProjection:pagedProjection === true,
      });
    } catch (error) {
      const unsupported = error?.code === 'storage_format_future';
      observeCapability(ctx, 'storage', unsupported ? 'unsupported' : 'unavailable', 'operation');
      throw error;
    }
    observeCapability(ctx, 'storage', 'available', 'operation');
    return db;
  }
  function withStore(s, write, fn) {
    const c = context(s, 'selected');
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
      if (!types.isPromise(result)) {
        if (asyncResult(result) || !c.check()) return refuse();
        return result;
      }
      const value = Promise.prototype.then.call(result, data => {
        if (!c.check(true)) return refuse();
        if (!globalIsolation && db.isolated !== db.sessionSelected(c.id)) {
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
