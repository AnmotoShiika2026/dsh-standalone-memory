// DSH rc.5: reuse the host's authenticated browser admission and lifecycle.
import {types} from 'node:util';
import {asyncResult} from '../host/capability.mjs';
import {consoleServices} from '../host/host-adapter.mjs';
const localIP = address => address === '127.0.0.1' || address === '::1';
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype,null].includes(Object.getPrototypeOf(v));
const keys = new Set(['op','sessionId','confirm','args']);
const refused = code => ({ok:true,value:{ok:false,error:code}});

// Copy only JSON data properties. Never call a request getter, proxy trap or
// toJSON, and do not keep caller-owned objects across an asynchronous check.
function snapshot(value, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (depth > 8 || typeof value !== 'object' || types.isProxy(value) || seen.has(value)) throw TypeError();
  seen.add(value);
  const array = Array.isArray(value);
  if (array ? Object.getPrototypeOf(value) !== Array.prototype : !plain(value)) throw TypeError();
  const copy = array ? [] : Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || (array && key !== String(copy.length))) throw TypeError();
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc.enumerable || !Object.hasOwn(desc, 'value')) throw TypeError();
    copy[key] = snapshot(desc.value, depth + 1, seen);
  }
  if (array && copy.length !== value.length) throw TypeError();
  return copy;
}

function requestData(input) {
  try {
    const req = snapshot(input);
    if (!plain(req) || typeof req.op !== 'string' || req.op.length > 32 ||
        Object.keys(req).some(k => !keys.has(k)) || (Object.hasOwn(req, 'args') && !plain(req.args))) return;
    const limit = req.op === 'importSelectedFile' ? 4 * Math.ceil(8*1024*1024/3) + 1024 : 128*1024;
    if (Buffer.byteLength(JSON.stringify(req)) <= limit) return req;
  } catch { /* Non-data inputs are invalid requests. */ }
}

// A handler ignoring cancellation must not keep delivery pending. This cannot
// undo a write that already committed; operations still own mutation checks.
async function deliver(dispatch, request, signal) {
  let cancel;
  try {
    const cancelled = new Promise(resolve => {
      cancel = () => resolve(undefined);
      signal.addEventListener('abort', cancel, {once:true});
    });
    if (!signal.aborted) return await Promise.race([cancelled, dispatch(request, signal)]);
  } finally { signal.removeEventListener('abort', cancel); }
}

export function registerConsoleTransport(ctx, dispatch) {
  const failure = state => Object.assign(Error('Host console unavailable'), {code:'host_console_' + state});
  let connection, web, register;
  try {
    if (typeof dispatch === 'function') ({connection, web} = consoleServices(ctx));
    register = connection?.register;
  } catch { throw failure('unavailable'); }
  if (!connection || !web) throw failure('missing');
  if (typeof register !== 'function') throw failure('unsupported');
  let registered = false;
  const lifetime = new AbortController();
  const handler = async (method, input, signal, peer) => {
    if (!registered || !peer || !signal) return refused('unavailable');
    try {
      const peerSignal = peer.signal;
      const combined = AbortSignal.any([signal, lifetime.signal, ...(peerSignal == null ? [] : [peerSignal])]);
      const admitted = () => {
        if (!registered || combined.aborted) return false;
        const live = consoleServices(ctx);
        return live.connection === connection && live.web === web &&
          localIP(web.host) && localIP(web.server?.address()?.address) &&
          peer === connection.browserPeer && peer.principal?.kind === 'owner' &&
          peer.signal === peerSignal && !combined.aborted && registered;
      };
      if (!admitted()) return refused('unavailable');
      const request = method === 'dispatch' && requestData(input);
      if (!request) return refused('invalid_request');
      // Business schemas, authorization and confirmation stay in createConsole.
      const value = await deliver(dispatch, request, combined);
      return admitted() ? {ok:true, value} : refused('unavailable');
    } catch { return refused('unavailable'); }
  };
  let dispose, pending;
  try {
    dispose = Reflect.apply(register, connection, [ctx, '/standalone-memory-console', handler]);
    pending = typeof dispose !== 'function' && asyncResult(dispose);
  } catch { throw failure('unavailable'); }
  if (dispose === false) throw failure('rejected');
  if (pending) throw failure('unsupported');
  registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    lifetime.abort();
    if (typeof dispose === 'function') return dispose();
  };
}
