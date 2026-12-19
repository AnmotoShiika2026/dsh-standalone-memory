import { createHash } from 'node:crypto';
import { registerAutomatic } from '../auto-host.mjs';
import { registerContextRecall } from './recall/context-recall.mjs';
import { registerPrivateMemory } from './privacy/private-host.mjs';
import { registerArchive } from './archive/archive-host.mjs';
import { registerEverydayReminder } from './everyday/everyday-host.mjs';
import { registerEverydayAttendance } from './everyday/everyday-attendance-host.mjs';
import { registerSemantic } from './vectors/semantic-host.mjs';
import {profileImportPolicy} from './imports/import-policy.mjs';
import {reserveHistory} from './recall/history.mjs';
import {bindProfile, scopedServices, hostActive, prepareLifecycle, hostWarn, profileName, prepareRegistrations, injectConsole, recordRegistrationFailure} from './host/host-adapter.mjs';
import {observeHostEvent} from './host/events.mjs';
import {beginDiagnostics, bindDiagnostics, observeCapability, activateDiagnostics, stopDiagnostics} from './host/diagnostics.mjs';
import {registerImport, isImportCommand} from './imports/import-host.mjs';
import {createLoadedDirectory} from './console/console-host.mjs';
import {compileModules} from './runtime.mjs';
import {profileServices} from './profile.mjs';
import {storeServices} from './store.mjs';
import {consoleModule} from './console.mjs';
import {registerConsoleTransport} from './console/console-transport.mjs';
import {registerManual} from './manual.mjs';
import {historyModule} from './history.mjs';

const startedHosts = new WeakSet();

const methods = (...keys) => value => keys.every(key => typeof value?.[key] === 'function');
const contract = (accepts, version = 1) => Object.freeze({version, accepts});
const storeAPI = contract(methods('context', 'openStore', 'withStore'), 2);
const profileAPI = contract(methods('ownerProfile', 'models'));
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const ownerAPI = contract(value => profileAPI.accepts(value) && nonempty(value.owner) && nonempty(value.ownerDir));
const policyAPI = contract(value => typeof value === 'function' && typeof value.generation === 'function');
const ownershipAPI = contract(value => typeof value?.directory?.owns === 'function');
const directoryMethods = methods(
  'owns', 'groups', 'managementGroups', 'isolationGroups', 'fileTargets', 'workspaceTitle',
  'issueManual', 'resolveManual', 'validManual', 'recheckManual', 'resolve', 'valid',
  'recheck', 'flags', 'imported', 'referencePage',
);
const consoleMethods = methods('select', 'catalog');
const directoryAPI = contract(value => consoleMethods(value) && directoryMethods(value.directory));
const everydayMethods = methods('generation', 'isManagement');

// The catalogue is static. Neither persisted configuration nor tool input can add code.
export function memoryModules(ctx, config, {advisory, lookupTrial, pagedProjection}, bindConsole) {
  const isolated = config.sessionIsolation === true;
  const archive = config.conversationArchive !== false;
  const lookup = config.historyLookup !== false;
  const everyday = archive && lookup && config.autoCapture !== false && config.autoRecall !== false;
  const trialEnabled = lookupTrial === true && everyday;
  const currentAPI = config.autoRecall === false ? contract(value => value === undefined) : contract(value => typeof value === 'function');
  return [
    {id: 'profile', start: () => profileServices(ctx, config)},
    // Complete fallible policy initialization before registering any host listeners.
    {id: 'getImportSince', start: () => profileImportPolicy(profileName(ctx), archive, config,
      () => observeCapability(ctx, 'storage', 'unavailable', 'operation'))},
    {id: 'consoleScope', start: () => createLoadedDirectory(ctx)},
    {id: 'store', version: storeAPI.version, requires: {consoleScope: ownershipAPI},
      accepts: storeAPI.accepts,
      start: ({consoleScope}) => storeServices(ctx, config, consoleScope, pagedProjection)},
    {id: 'current', requires: {store: storeAPI}, start: ({store}) =>
      registerAutomatic(ctx, config, store.withStore, isImportCommand, false, trialEnabled ? reserveHistory : undefined)},
    {id: 'console', requires: {profile: profileAPI, store: storeAPI, consoleScope: directoryAPI, getImportSince: policyAPI},
      start: (services, onDispose) => consoleModule({ctx, config, bindConsole, ...services}, onDispose)},
    {id: 'private', start: () => registerPrivateMemory(ctx)},
    {id: 'migration', requires: {store: storeAPI, getImportSince: policyAPI}, start: ({store, getImportSince}) =>
      registerImport(ctx, store.withStore, {enabled: config.legacyImport === true && archive, getImportSince})},
    {id: 'archive', requires: {store: storeAPI}, start: ({store}) =>
      registerArchive(ctx, store.withStore, {lookup, enabled: archive, isolated, isManagement: isImportCommand})},
    ...(everyday ? everydayModules(ctx, config, isolated, advisory) : []),
    ...(lookup ? [
      featureModule(ctx, 'semantic', {store: storeAPI, profile: profileAPI}, (scope, {store, profile}) =>
        registerSemantic(scope, (s, fn) => store.withStore(s, false, fn), () => profileName(ctx), profile.models().rank, isolated)),
      {id: 'history', requires: {store: storeAPI, profile: profileAPI, current: currentAPI}, start: services =>
        historyModule({ctx, config, trialEnabled, ...services})},
    ] : []),
    featureModule(ctx, 'manual', {store: storeAPI}, (scope, {store}) => registerManual({ctx:scope, withStore:store.withStore})),
  ];
}

// Each scope owns its subscriptions. Revocation must precede any call back
// into the host, including a disposer that throws or re-enters dispatch.
function eventScope(ctx) {
  const subscriptions = [];
  const failed = () => hostWarn(ctx, 'event cleanupFailed');
  return {
    retain: release => subscriptions.push(release),
    close() {
      while (subscriptions.length) {
        const release = subscriptions.pop();
        try { Promise.resolve(release()).catch(failed); }
        catch { failed(); }
      }
    },
  };
}

// Host registrations can outlive a failed start. Gate dispatch and delivery,
// while preserving the host receiver and resolving live services on demand.
function scopedHost(ctx, active, events, invalidate, lifetime) {
  // Nested scopes delegate to our own facade, never to the raw host.
  const registration = invalidate ? prepareRegistrations(ctx) : {
    context: ctx.systemPrompt.context, register: ctx.tools.register,
  };
  const profile = invalidate && bindProfile(ctx);
  return bindDiagnostics(ctx, {
    isActive: active,
    persistenceLifetime: lifetime ?? ctx.persistenceLifetime,
    get sessions() { return ctx.sessions; },
    get logger() { return ctx.logger; },
    get: scopedServices(ctx, profile),
    on(name, fn, featureActive, retain = events.retain) {
      // A nested feature delegates to the root subscription. Check its own
      // lifetime before inspecting payloads: rolled-back callbacks are inert.
      if (!invalidate) return ctx.on(name, fn, active, events.retain);
      const observed = observeHostEvent(ctx, name, fn, invalidate, featureActive ?? active);
      if (observed.state !== 'available') {
        if (!featureActive) observeCapability(ctx, 'events', observed.state);
        const error = new Error('Host event unavailable');
        error.code = 'host_event_' + observed.state;
        throw error;
      }
      retain(observed.dispose);
      observeCapability(ctx, 'events', 'available');
      return observed.dispose;
    },
    systemPrompt: {context(section) {
      const result = registration.context({...section, text: (...args) => {
        if (!active()) return '';
        const text = section.text(...args);
        return active() ? text : '';
      }});
      observeCapability(ctx, 'prompt', 'available');
      return result;
    }},
    tools: {register(tool) {
      const result = registration.register({...tool, async execute(...args) {
        if (!active()) throw Error('Memory feature unavailable');
        try { return await tool.execute(...args); }
        finally { if (!active()) throw Error('Memory feature unavailable'); }
      }});
      observeCapability(ctx, 'tools', 'available');
      return result;
    }},
  });
}

function featureModule(ctx, id, requires, register) {
  return {id, requires, optional: id !== 'manual', start(deps, onDispose) {
    let active = false;
    const events = eventScope(ctx);
    onDispose(() => { active = false; events.close(); });
    const scoped = scopedHost(ctx, () => active && ctx.isActive?.() !== false, events);
    const result = register(scoped, deps);
    if (typeof result?.then !== 'function') active = true;
    return result;
  }};
}

function everydayModules(ctx, config, isolated, advisory) {
  const features = [
    featureModule(ctx, 'context', {store: storeAPI}, (scope, {store}) => registerContextRecall(scope, store.withStore, isolated)),
  ];
  const reminder = config.experimentalEverydayReminder === true;
  const attendance = config.experimentalEverydayAttendance === true;
  if (!reminder && !attendance) return features;
  const timeZone = config.futureTimeZone;
  const everydayAPI = contract(value => everydayMethods(value) && value.globalIsolation === isolated &&
    Object.hasOwn(value, 'timeZone') && value.timeZone === timeZone);
  features.push({id: 'everyday', optional: true, requires: {profile: ownerAPI, getImportSince: policyAPI}, start: ({profile, getImportSince}) => {
    const {owner, ownerDir, ownerProfile} = profile;
    return {generation:domain=>{
      if(!ownerProfile())return null;
      const g=getImportSince.generation(domain);
      return g&&createHash('sha256').update(JSON.stringify([owner,ownerDir,g])).digest('hex');
    },timeZone,isManagement:isImportCommand,globalIsolation:isolated,
      advisory:advisory&&{advise:advisory.advise,authorized:()=>ownerProfile()&&advisory.authorized()===true}};
  }});
  const feature = (id, register) => featureModule(ctx, id, {store: storeAPI, everyday: everydayAPI},
    (scope, {store, everyday}) => register(scope, store.withStore, everyday));
  if (reminder) features.push(feature('reminder', registerEverydayReminder));
  if (attendance) features.push(feature('attendance', registerEverydayAttendance));
  return features;
}

export function startMemory(ctx, readConfig, trials) {
  const hostObject = ctx !== null && (typeof ctx === 'object' || typeof ctx === 'function');
  if (hostObject && startedHosts.has(ctx)) {
    const error = new Error('Host memory unavailable');
    error.code = 'host_memory_rejected';
    throw error;
  }
  if (hostObject) startedHosts.add(ctx);
  if (hostObject) beginDiagnostics(ctx);
  const events = eventScope(ctx);
  const lifetime = new AbortController();
  let state = 'starting';
  function active() {
    if (state !== 'active') return false;
    const status = hostActive(ctx);
    if (state !== 'active') return false;
    if (status.state === 'missing' && !observedActivity) return true;
    if (status.active === true) { observedActivity = true; return true; }
    observeCapability(ctx, 'lifecycle', status.active === false ? 'rejected' : status.state, 'operation');
    stop();
    hostWarn(ctx, 'lifecycle inactive');
    return false;
  }
  let dispose, observedActivity;
  function stop() {
    if (state === 'closed') return;
    state = 'closed';
    lifetime.abort();
    stopDiagnostics(ctx);
    try { dispose?.(); }
    finally { events.close(); }
  }
  try {
    const lifecycle = prepareLifecycle(ctx);
    observedActivity = lifecycle.observed;
    const config = readConfig();
    observeCapability(ctx, 'settings', 'available');
    const scope = scopedHost(ctx, active, events, () => {
      if (state !== 'active') return;
      observeCapability(ctx, 'events', 'unsupported', 'operation');
      stop();
      hostWarn(ctx, 'event unsupported');
    }, lifetime.signal);
    // Do not expose injection or the raw connection scope to feature modules.
    const bindConsole = setup => injectConsole(ctx, sc => state === 'closed' ? undefined :
      setup(dispatch => registerConsoleTransport(sc, dispatch)));
    const activate = compileModules(memoryModules(scope, config, trials, bindConsole));
    dispose = activate((id, code) => {
      observeCapability(ctx, 'features', 'unavailable');
      hostWarn(ctx, id + ' ' + code);
    });
    observeCapability(ctx, 'features', 'available');
    lifecycle.attach(stop);
    if (state === 'starting') {
      state = 'active';
      observeCapability(ctx, 'lifecycle', 'available');
      activateDiagnostics(ctx);
    }
  } catch (error) {
    recordRegistrationFailure(ctx, error);
    stop();
    throw error;
  }
}
