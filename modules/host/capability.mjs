// Fixed, content-free host capability states. This module performs no host,
// storage, network, or history work. Callers decide which operations a state
// permits; a classification never authorizes a read or write by itself.

import {types} from 'node:util';

export const CAPABILITY_STATES = Object.freeze([
  'available',
  'empty',
  'missing',
  'unsupported',
  'rejected',
  'timeout',
  'unavailable',
]);

export const CAPABILITY_REASONS = Object.freeze([
  'none',
  'absent',
  'not_function',
  'threw',
  'aborted',
  'timed_out',
  'denied',
  'invalid_result',
]);

const STATES = new Set(CAPABILITY_STATES);
const REASONS = new Set(CAPABILITY_REASONS);

export function capabilityStatus(state, reason = 'none') {
  if (!STATES.has(state) || !REASONS.has(reason)) {
    throw new TypeError('Invalid capability classification');
  }
  return Object.freeze({ state, reason });
}

function abortedSignal(signal) {
  return signal?.aborted === true;
}

function timeoutError(error) {
  return error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT';
}

function abortError(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORT_ERR';
}

export function failureStatus(error, rejection = false) {
  try {
    if (timeoutError(error)) return capabilityStatus('timeout', 'timed_out');
    if (abortError(error)) return capabilityStatus('rejected', 'aborted');
  } catch { /* Ignore hostile error descriptors. */ }
  return rejection ? capabilityStatus('rejected', 'denied') : capabilityStatus('unavailable', 'threw');
}

// Do not assimilate arbitrary thenables. Drain real rejected promises even when
// the host violated a synchronous contract, without surfacing their content.
export function asyncResult(value) {
  if (types.isPromise(value)) {
    Promise.prototype.then.call(value, undefined, () => {});
    return true;
  }
  return typeof value?.then === 'function';
}

export function classifyCapability(observe, { signal, expect = 'any' } = {}) {
  try {
    if (abortedSignal(signal)) return capabilityStatus('rejected', 'aborted');
    if (typeof observe !== 'function') return capabilityStatus('missing', 'not_function');
    const value = observe();
    const pending = asyncResult(value);
    if (abortedSignal(signal)) return capabilityStatus('rejected', 'aborted');
    if (value == null) return capabilityStatus('missing', 'absent');
    if (pending) return capabilityStatus('unsupported', 'invalid_result');
    if (expect === 'function' && typeof value !== 'function') return capabilityStatus('unsupported', 'not_function');
    if (expect === 'nonempty') {
      if (typeof value !== 'string' && !Array.isArray(value)) return capabilityStatus('unsupported', 'invalid_result');
      if (!value.length) return capabilityStatus('empty');
    }
    return capabilityStatus('available');
  } catch (error) { return failureStatus(error); }
}

export async function classifyAwaitedCapability(observe, {signal, expect} = {}) {
  const aborted = () => {
    const status = failureStatus(signal.reason);
    return status.state === 'timeout' ? status : capabilityStatus('rejected', 'aborted');
  };
  if (signal?.aborted) return aborted();
  if (typeof observe !== 'function') return capabilityStatus('missing', 'not_function');
  let value;
  try { value = observe(); } catch (error) { return failureStatus(error); }
  if (value == null) return signal?.aborted ? aborted() : capabilityStatus('missing', 'absent');
  let onAbort;
  try {
    const result = await new Promise((resolve, reject) => {
      Promise.resolve(value).then(resolve, reject);
      onAbort = () => reject(signal.reason);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, {once:true});
    });
    if (signal?.aborted) return aborted();
    if (result == null) return capabilityStatus('empty');
    return classifyCapability(() => result, {expect});
  } catch (error) {
    return signal?.aborted ? aborted() : failureStatus(error, true);
  } finally { signal?.removeEventListener('abort', onAbort); }
}

const SURFACE = Object.freeze([
  ['get', ctx => ctx.get, 'function'],
  ['on', ctx => ctx.on, 'function'],
  ['sessions', ctx => ctx.sessions, 'any'],
  ['tools.register', ctx => ctx.tools?.register, 'function'],
  ['systemPrompt.context', ctx => ctx.systemPrompt?.context, 'function'],
  ['effect', ctx => ctx.effect, 'function'],
  ['isActive', ctx => ctx.isActive, 'function'],
  ['logger', ctx => ctx.logger, 'any'],
  ['settings', ctx => ctx.get?.('settings'), 'any'],
  ['profileContext', ctx => ctx.get?.('profileContext'), 'any'],
  ['sessionPersistence', ctx => ctx.get?.('sessionPersistence'), 'any'],
  ['sessionProjections', ctx => ctx.get?.('sessionProjections'), 'any'],
  ['sessionProjectionCache', ctx => ctx.get?.('sessionProjectionCache'), 'any'],
  ['workspaceRegistry', ctx => ctx.get?.('workspaceRegistry'), 'any'],
  ['connection', ctx => ctx.get?.('connection'), 'any'],
  ['webServer', ctx => ctx.get?.('webServer'), 'any'],
]);

// Presence only. Service methods are not called, and no history or storage is read.
export function inspectHostSurface(ctx, options = {}) {
  if (options.signal?.aborted === true) {
    return [Object.freeze({ name: 'host', ...capabilityStatus('rejected', 'aborted') })];
  }
  if (ctx === null || (typeof ctx !== 'object' && typeof ctx !== 'function')) {
    return [Object.freeze({ name: 'host', ...capabilityStatus('missing', 'absent') })];
  }
  return SURFACE.map(([name, read, expect]) => Object.freeze({
    name,
    ...classifyCapability(() => read(ctx), { signal: options.signal, expect }),
  }));
}
