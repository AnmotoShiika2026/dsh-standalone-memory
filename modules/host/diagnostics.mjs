// One bounded ledger per apply, shared only with its own feature scopes.
// No reads from the host, filesystem or database on snapshot. Reports never
// grant access: they summarize registration and observed operation evidence.
import {CAPABILITY_STATES} from './capability.mjs';
import format from '../storage/format-guard.cjs';

const instances = new WeakMap();
const areas = new Map([
  ['lifecycle','core'], ['settings','core'], ['events','core'], ['tools','core'],
  ['prompt','core'], ['console','optional'], ['features','optional'],
  ['persistence','scoped'], ['storage','scoped'],
]);
const failed = state => state !== 'unverified' && state !== 'available' && state !== 'empty';

export function beginDiagnostics(ctx) {
  if (!instances.has(ctx)) instances.set(ctx, {live:false, closed:false, rows:new Map()});
}

export function bindDiagnostics(ctx, scope) {
  const instance = instances.get(ctx);
  if (instance && !instances.has(scope)) instances.set(scope, instance);
  return scope;
}

// Failures are sticky within an instance. A successful operation on a second
// workspace must not clear evidence of a protected path elsewhere.
export function observeCapability(ctx, name, state, evidence = 'registration') {
  const instance = instances.get(ctx);
  if (!instance || instance.closed || !areas.has(name) || !CAPABILITY_STATES.includes(state) ||
      (evidence !== 'operation' && evidence !== 'registration')) return;
  const previous = instance.rows.get(name);
  if (previous && failed(previous.state) && !failed(state)) return;
  instance.rows.set(name, {state,evidence});
}

export function activateDiagnostics(ctx) {
  const instance = instances.get(ctx);
  if (instance && !instance.closed) instance.live = true;
}

export function stopDiagnostics(ctx) {
  const instance = instances.get(ctx);
  if (instance) instance.closed = true;
}

export function compatibilitySnapshot(ctx) {
  const instance = instances.get(ctx);
  return instance && snapshot(instance);
}

// No live instance means no runtime mode, not a stopped or healthy host.
export function offlineSnapshot() {
  return {...snapshot(), scope:'offline'};
}

const version = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/u.test(value) ? value : null;

function snapshot(instance) {
  const capabilities = [];
  let mode = !instance ? null : instance.live && !instance.closed ? 'full' : 'stopped';
  for (const [name, impact] of areas) {
    const {state, evidence} = instance?.rows.get(name) ?? {state:'unverified', evidence:'none'};
    let action = state === 'unverified' ? 'verify' : 'none';
    if (failed(state)) {
      action = impact === 'scoped' ? 'keep_closed' : 'check_host';
      if (impact === 'core') mode = 'stopped';
      else if (impact === 'scoped' && mode !== 'stopped') mode = 'protected';
      else if (mode === 'full') mode = 'degraded';
    }
    capabilities.push({name,state,evidence,impact,action});
  }
  // Manifest constants are checked against package.json by the release gate.
  // No reliable DSH runtime version or behavioral attestation is injected.
  return {
    version:1, adapter:'dsh-v1', plugin:'1.1.0', range:'>=0.2.2-0 <0.3.0',
    node:version(process.versions.node), sqlite:version(process.versions.sqlite), dsh:null,
    format:format.FORMAT_GENERATION, behavior:'unverified', mode, capabilities,
  };
}
