// DSH service access only. Callers own authorization, scope, revisions and
// fallback policy. Resolve live services on demand unless a caller explicitly
// captures one; never substitute a disk scan or restore a session here.
import {types} from 'node:util';
import {observeCapability} from './diagnostics.mjs';
import { asyncResult, classifyCapability, failureStatus } from './capability.mjs';
import {persistenceReader} from './persistence.mjs';
import {dataHome} from './data-home.cjs';

export const settingsService = ctx => ctx.get('settings');
export const profileContext = ctx => ctx.get('profileContext');
export const profileName = ctx => profileContext(ctx)?.name;
export const optionalProfileContext = ctx => ctx.get?.('profileContext');

export const sessionsService = ctx => ctx.sessions;
export const loadedSession = (ctx, id) => sessionsService(ctx).get(id);
export const isLoadedSession = (ctx, session) => sessionsService(ctx).get(session.id) === session;

export const sessionPersistence = ctx => ctx.get('sessionPersistence');
export const optionalSessionPersistence = ctx => ctx.get?.('sessionPersistence');

// Feature contexts may resolve only these live services. Startup settings and
// browser admission are deliberately separate from the feature interface.
const liveServices = new Set(['sessionPersistence','sessionProjections','sessionProjectionCache','workspaceRegistry']);
export function scopedServices(ctx, profile) {
  return key => {
    if (key === 'profileContext') return profile ? profile() : profileContext(ctx);
    if (!liveServices.has(key)) throw failure('service','rejected');
    return ctx.get(key);
  };
}

export function consoleServices(ctx) {
  const get = ctx?.get;
  if (typeof get !== 'function') return {};
  return {
    connection: Reflect.apply(get, ctx, ['connection']),
    web: Reflect.apply(get, ctx, ['webServer']),
  };
}

const labels = {service:'service', storage:'storage', console:'console', lifecycle:'lifecycle', persistence:'persistence', prompt:'prompt', tool:'tool', settings:'settings', session_view:'session view'};
const failures = new WeakMap();
function failure(area, state) {
  const error = Object.assign(new Error(`Host ${labels[area]} unavailable`), {code:`host_${area}_${state}`});
  failures.set(error, {name:area === 'tool' ? 'tools' : area, state});
  return error;
}

// Only internally classified errors can change a capability row. Never
// inspect a thrown host value or trust a matching code on a foreign object.
export function recordRegistrationFailure(ctx, error) {
  const row = failures.get(error);
  if (row) observeCapability(ctx, row.name, row.state);
  return row?.state;
}

// Capture exactly the property that passed the capability check. Never read a
// getter a second time to make the call, especially for persistence identity.
function required(area, read, expect = 'any') {
  let value;
  const {state} = classifyCapability(() => (value = read()), {expect});
  if (state !== 'available') throw failure(area, state);
  return value;
}

function synchronous(area, receiver, method, args, allowDisposer = false) {
  let result;
  try {
    result = Reflect.apply(method, receiver, args);
    if (allowDisposer && typeof result === 'function') return result;
    // A view result is data. Never read a hostile `then` before inspecting it.
    if (area === 'session_view' && !types.isPromise(result)) {
      if (!types.isProxy(result) && !(result && ['object','function'].includes(typeof result) && 'then' in result)) return result;
    } else if (!asyncResult(result)) return result;
  } catch (error) { throw failure(area, failureStatus(error).state); }
  throw failure(area, 'unsupported');
}

export function hostActive(ctx) {
  let check;
  // Cordis can throw on reads of absent, undeclared context properties.
  const {state} = classifyCapability(() => (check = ctx && Reflect.has(ctx, 'isActive')
    ? ctx.isActive : undefined), {expect:'function'});
  if (state !== 'available') return {active:null, state};
  try {
    const active = synchronous('lifecycle', ctx, check, []);
    return typeof active === 'boolean' ? {active, state:'available'} : {active:null, state:'unsupported'};
  } catch (error) {
    return {active:null, state:error.code === 'host_lifecycle_timeout' ? 'timeout' : 'rejected'};
  }
}

export function prepareHostEffect(ctx) {
  const effect = required('lifecycle', () => ctx?.effect, 'function');
  return setup => acknowledge('lifecycle', ctx, effect, [setup], true);
}

export function hostEffect(ctx, setup) {
  return prepareHostEffect(ctx)(setup);
}

// Hosts without isActive rely on synchronous effect installation. An
// observed activity service, once lost, can never fall back to that path.
export function prepareLifecycle(ctx) {
  const effect = prepareHostEffect(ctx);
  const initial = hostActive(ctx);
  const observed = initial.state !== 'missing';
  if (observed && initial.active !== true) {
    throw failure('lifecycle', initial.active === false ? 'rejected' : initial.state);
  }
  return {observed, attach(stop) {
    let attached = false;
    effect(() => { attached = true; return stop; });
    if (!attached) throw failure('lifecycle', 'unsupported');
  }};
}

export function hostWarn(ctx, code) {
  try {
    const logger = required('lifecycle', () => ctx?.logger);
    const warn = required('lifecycle', () => logger.warn, 'function');
    synchronous('lifecycle', logger, warn, ['standalone-memory: ' + code]);
    return 'available';
  } catch (error) { return error.code.slice('host_lifecycle_'.length); }
}

// Check individual methods on use. The host adapter guards delivery; callers
// still own authorization, workspace, revision, event and removal checks.
export function readSessionPersistence(ctx) {
  const record = state => observeCapability(ctx, 'persistence', state, 'operation');
  function requirePart(read, expect) {
    try { return required('persistence', read, expect); }
    catch (error) {
      record(error.code.slice('host_persistence_'.length));
      throw error;
    }
  }
  const current = () => optionalSessionPersistence(ctx);
  return persistenceReader({
    service:requirePart(current), current, lifetime:ctx.persistenceLifetime, part:requirePart, record,
    failed(state) { record(state); return failure('persistence', state); },
  });
}
export const sessionProjectionCache = ctx => ctx.get('sessionProjectionCache');
// Cache only: a miss on the current API must not revive an older snapshot.
export function cachedSessionTitle(ctx,header){
  const projections=ctx.get('sessionProjections');
  const read=projections?.getProjectionsFromCache;
  if(typeof read==='function')return read.call(projections,header,['title'])?.values?.title;
  return sessionProjectionCache(ctx)?.cachedSnapshot(header,['title'])?.values?.title;
}
export const workspaceRegistry = ctx => ctx.get('workspaceRegistry');

// Bind configure once. Only this operation is exposed to the config reader.
export function requireStartupSettings(ctx) {
  const settings = required('settings', () => ctx?.get?.('settings'));
  const configure = required('settings', () => settings.configure ?? false, 'function');
  return Object.freeze({configure: options => acknowledge('settings', settings, configure, [options])});
}

function acknowledge(area, receiver, method, args, allowDisposer = false) {
  const result = synchronous(area, receiver, method, args, allowDisposer);
  if (result === false) throw failure(area, 'rejected');
  return result;
}

function registrar(area, service, key) {
  const method = required(area, () => service?.[key], 'function');
  return definition => acknowledge(area, service, method, [definition], true);
}

// Bind the two required registration surfaces once per synchronous startup.
// Never cache a live permission, session or request in these closures.
export function prepareRegistrations(ctx) {
  const prompt = required('prompt', () => ctx.systemPrompt);
  const context = registrar('prompt', prompt, 'context');
  const tools = required('tool', () => ctx.tools);
  return {context, register:registrar('tool', tools, 'register')};
}

export function registerSystemPrompt(prompt, section) {
  return registrar('prompt', prompt, 'context')(section);
}

export function registerHostTool(tools, tool) {
  return registrar('tool', tools, 'register')(tool);
}

function ownedInjectionFiber(receipt, ctx) {
  if (!receipt || typeof receipt !== 'object' || types.isPromise(receipt) || types.isProxy(receipt)) return false;
  const fiber = Object.getPrototypeOf(receipt);
  if (!fiber || types.isProxy(fiber) || Object.getOwnPropertyDescriptor(fiber, 'parent')?.value !== ctx ||
      typeof Object.getOwnPropertyDescriptor(fiber, 'dispose')?.value !== 'function') return false;
  return Object.getOwnPropertyDescriptor(fiber, 'ctx')?.value?.fiber === fiber;
}

export function injectConsole(ctx, setup) {
  const inject = required('console', () => ctx.inject, 'function');
  let receipt, accepted;
  try {
    receipt = Reflect.apply(inject, ctx, [['connection','webServer'], setup]);
    // Cordis returns a child Fiber; activation still comes only from its scoped callback.
    accepted = typeof receipt === 'function' || ownedInjectionFiber(receipt, ctx) || !asyncResult(receipt);
  } catch (error) { throw failure('console', failureStatus(error).state); }
  if (receipt === false) throw failure('console', 'rejected');
  if (!accepted) throw failure('console', 'unsupported');
  return receipt;
}

// A reference-only session has owned events but no rendered surface. Only
// consumers of the visible surface require that extra capability.
export function readSessionView(session) {
  const eventAt = required('session_view', () => session?.eventAt, 'function');
  const owns = required('session_view', () => session?.isOwnSeq, 'function');
  return Object.freeze({
    get surface() { return required('session_view', () => session.surface); },
    eventAt(seq) { return synchronous('session_view', session, eventAt, [seq]); },
    isOwnSeq(seq) {
      const own = synchronous('session_view', session, owns, [seq]);
      if (typeof own !== 'boolean') throw failure('session_view', 'unsupported');
      return own;
    },
  });
}

// Only serialized header fields participate in storage identity. Session
// instances themselves can have host-provided id/header getters.
function dataField(record, key, optional = false) {
  if (!record || typeof record !== 'object' || types.isProxy(record)) throw failure('storage','unsupported');
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor && Object.hasOwn(descriptor, 'value')) return descriptor.value;
  if (optional && !(key in record)) return undefined;
  throw failure('storage','unsupported');
}

export function storageProfile(ctx) {
  const profile = profileContext(ctx);
  if (types.isProxy(profile) || asyncResult(profile)) throw failure('storage','unsupported');
  const name = dataField(profile, 'name'), dir = dataField(profile, 'dir', true);
  const home = dataField(profile, 'home', true);
  const valid = value => typeof value === 'string' && value.trim() && value.isWellFormed();
  if (!valid(name) || (dir !== undefined && !valid(dir)) || (home !== undefined && !valid(home))) {
    throw failure('storage','unsupported');
  }
  return {name, dir, home};
}

export function storageIdentity(session) {
  if (!session || types.isProxy(session) || asyncResult(session)) throw failure('storage','unsupported');
  const {id, header} = session;
  if (typeof id !== 'string' || !id.trim() || id.length > 512 || !id.isWellFormed() || dataField(header,'id') !== id) {
    throw failure('storage','unsupported');
  }
  const cwd = dataField(header,'cwd'), born = dataField(header,'createdAt',true);
  if (typeof cwd !== 'string' || !cwd.isWellFormed() || (born !== undefined && !Number.isSafeInteger(born))) {
    throw failure('storage','unsupported');
  }
  return {id, cwd, born};
}

// One binding from before the policy writer through disposal. A replacement
// service may present the same values but cannot retarget this installation.
export function bindProfile(ctx) {
  const home = process.env.DSH_HOME, effectiveHome = dataHome();
  let owner;
  function current() {
    try {
      const profile = storageProfile(ctx);
      if (process.env.DSH_HOME === home && dataHome() === effectiveHome &&
          (!owner || (profile.name === owner.name &&
          profile.dir === owner.dir && profile.home === owner.home))) return Object.freeze(profile);
    } catch { /* Never pass through service errors or identifiers. */ }
    observeCapability(ctx, 'storage', 'rejected', owner ? 'operation' : 'registration');
    throw failure('storage','rejected');
  }
  owner = current();
  return current;
}
