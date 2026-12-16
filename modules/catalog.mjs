import { createHash } from 'node:crypto';
import { registerAutomatic } from '../auto-host.mjs';
import { registerContextRecall } from '../context-recall.mjs';
import { registerPrivateMemory } from '../private-host.mjs';
import { registerArchive } from '../archive-host.mjs';
import { registerEverydayReminder } from '../everyday-host.mjs';
import { registerEverydayAttendance } from '../everyday-attendance-host.mjs';
import { registerSemantic } from '../semantic-host.mjs';
import {profileImportPolicy} from '../import-policy.mjs';
import {reserveHistory} from '../history.mjs';
import {profileName} from '../host-adapter.mjs';
import {registerImport, isImportCommand} from '../import-host.mjs';
import {createLoadedDirectory} from '../console-host.mjs';
import {compileModules} from './runtime.mjs';
import {profileServices} from './profile.mjs';
import {storeServices} from './store.mjs';
import {consoleModule} from './console.mjs';
import {registerManual} from './manual.mjs';
import {historyModule} from './history.mjs';

// The catalogue is static. Neither persisted configuration nor tool input can add code.
export function memoryModules(ctx, config, {advisory, lookupTrial, pagedProjection}) {
  const isolated = config.sessionIsolation === true;
  const archive = config.conversationArchive !== false;
  const lookup = config.historyLookup !== false;
  const everyday = archive && lookup && config.autoCapture !== false && config.autoRecall !== false;
  const trialEnabled = lookupTrial === true && everyday;
  return [
    {id: 'profile', start: () => profileServices(ctx, config)},
    // Complete fallible policy initialization before registering any host listeners.
    {id: 'getImportSince', start: () => profileImportPolicy(profileName(ctx), archive, config)},
    {id: 'consoleScope', start: () => createLoadedDirectory(ctx)},
    {id: 'store', requires: {consoleScope: 1},
      accepts: value => ['context', 'openStore', 'withStore'].every(key => typeof value?.[key] === 'function'),
      start: ({consoleScope}) => storeServices(ctx, config, consoleScope, pagedProjection)},
    {id: 'current', requires: {store: 1}, start: ({store}) =>
      registerAutomatic(ctx, config, store.withStore, isImportCommand, false, trialEnabled ? reserveHistory : undefined)},
    {id: 'console', requires: {profile: 1, store: 1, consoleScope: 1, getImportSince: 1},
      start: services => consoleModule({ctx, config, ...services})},
    {id: 'private', start: () => registerPrivateMemory(ctx)},
    {id: 'migration', requires: {store: 1, getImportSince: 1}, start: ({store, getImportSince}) =>
      registerImport(ctx, store.withStore, {enabled: config.legacyImport === true && archive, getImportSince})},
    {id: 'archive', requires: {store: 1}, start: ({store}) =>
      registerArchive(ctx, store.withStore, {lookup, enabled: archive, isolated, isManagement: isImportCommand})},
    ...(everyday ? everydayModules(ctx, config, isolated, advisory) : []),
    ...(lookup ? [
      featureModule(ctx, 'semantic', {store: 1, profile: 1}, (scope, {store, profile}) =>
        registerSemantic(scope, (s, fn) => store.withStore(s, false, fn), () => profileName(ctx), profile.models().rank, isolated)),
      {id: 'history', requires: {store: 1, profile: 1, current: 1}, start: services =>
        historyModule({ctx, config, trialEnabled, ...services})},
    ] : []),
    {id: 'manual', requires: {store: 1}, start: ({store}) => registerManual({ctx, ...store})},
  ];
}

// Host registrations can outlive a failed start. Gate dispatch and delivery,
// while preserving the host receiver and resolving live services on demand.
function scopedHost(ctx, active, closed) {
  return {
    isActive: active,
    get sessions() { return ctx.sessions; },
    get logger() { return ctx.logger; },
    get: key => ctx.get(key),
    inject: (deps, setup) => ctx.inject?.(deps, scope => closed() ? undefined : setup(scope)),
    on(name, fn) {
      if (name === 'agent/pre-step') {
        return ctx.on(name, (payload, next) => active() ? fn(payload, next) : next());
      }
      return ctx.on(name, (...args) => active() ? fn(...args) : undefined);
    },
    systemPrompt: typeof ctx.systemPrompt?.context === 'function' ? {context(section) {
      return ctx.systemPrompt.context({...section, text: (...args) =>
        active() ? section.text(...args) : ''});
    }} : undefined,
    tools: {register(tool) {
      return ctx.tools.register({...tool, async execute(...args) {
        if (!active()) throw Error('Memory feature unavailable');
        const result = await tool.execute(...args);
        if (!active()) throw Error('Memory feature unavailable');
        return result;
      }});
    }},
  };
}

function featureModule(ctx, id, requires, register) {
  return {id, requires, optional: true, start(deps, onDispose) {
    let active = false, closed = false;
    onDispose(() => { active = false; closed = true; });
    const scoped = scopedHost(ctx, () => active && ctx.isActive?.() !== false, () => closed);
    const result = register(scoped, deps);
    if (typeof result?.then !== 'function') active = true;
    return result;
  }};
}

function everydayModules(ctx, config, isolated, advisory) {
  const features = [
    featureModule(ctx, 'context', {store: 1}, (scope, {store}) => registerContextRecall(scope, store.withStore, isolated)),
  ];
  const reminder = config.experimentalEverydayReminder === true;
  const attendance = config.experimentalEverydayAttendance === true;
  if (!reminder && !attendance) return features;
  features.push({id: 'everyday', optional: true, requires: {profile: 1, getImportSince: 1}, start: ({profile, getImportSince}) => {
    const {owner, ownerDir, ownerProfile} = profile;
    return {generation:domain=>{
      if(!ownerProfile())return null;
      const g=getImportSince.generation(domain);
      return g&&createHash('sha256').update(JSON.stringify([owner,ownerDir,g])).digest('hex');
    },timeZone:config.futureTimeZone,isManagement:isImportCommand,globalIsolation:config.sessionIsolation===true,
      advisory:advisory&&{advise:advisory.advise,authorized:()=>ownerProfile()&&advisory.authorized()===true}};
  }});
  const feature = (id, register) => featureModule(ctx, id, {store: 1, everyday: 1},
    (scope, {store, everyday}) => register(scope, store.withStore, everyday));
  if (reminder) features.push(feature('reminder', registerEverydayReminder));
  if (attendance) features.push(feature('attendance', registerEverydayAttendance));
  return features;
}

export function startMemory(ctx, config, trials) {
  let state = 'starting';
  const scope = scopedHost(ctx, () => state === 'active', () => state === 'closed');
  const activate = compileModules(memoryModules(scope, config, trials));
  let dispose;
  function stop() {
    if (state === 'closed') return;
    state = 'closed';
    dispose?.();
  }
  try {
    dispose = activate((id, code) => ctx.logger?.warn?.('standalone-memory: ' + id + ' ' + code));
    ctx.effect?.(() => stop);
    if (state === 'starting') state = 'active';
  } catch (error) {
    stop();
    throw error;
  }
}
