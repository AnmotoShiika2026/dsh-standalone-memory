// One abort budget covers opening, all pages and close. Releasing the caller
// does not stop an uncooperative provider: observe late rejections and close
// any handle that arrives too late for the caller's finally block.
import {addAbortListener} from 'node:events';
import {types} from 'node:util';
import {eventEnvelope, serializedItems} from './native-user.mjs';
import {failureStatus} from './capability.mjs';

function discard(handle) {
  try {
    const result = handle?.close?.();
    if (types.isPromise(result)) Promise.prototype.then.call(result, undefined, () => {});
  } catch { /* Already refused. Do not replace the original classification. */ }
}

// Only the small delivery slot and the late-open disposer survive cancellation
// if the provider keeps the original Promise reachable indefinitely.
function subscribe(promise, slot, late) {
  Promise.prototype.then.call(promise, value => {
    if (slot.deliver) slot.deliver(true, value);
    else late?.(value);
  }, error => slot.deliver?.(false, error));
}

function pending(promise, signal, receive, failed, abort, late) {
  return new Promise((resolve, reject) => {
    let subscription;
    const slot = {deliver(ok, value) {
      slot.deliver = null;
      subscription?.[Symbol.dispose]();
      if (!ok) return reject(signal.aborted ? abort() : failed(failureStatus(value, true).state));
      try { resolve(receive(value)); } catch (error) { reject(error); }
    }};
    function cancel() { slot.deliver?.(false); }
    try { subscribe(promise, slot, late); }
    catch { return reject(failed('unsupported')); }
    if (signal.aborted) cancel();
    else subscription = addAbortListener(signal, cancel);
  });
}

export function persistenceReader({service, current, lifetime, part, record, failed}) {
  let pinned;
  function identity() {
    const value = part(() => service.identity);
    if (!value || (pinned !== undefined && value !== pinned)) throw failed('rejected');
    pinned = value;
    return value;
  }
  function active() {
    const id = identity();
    const now = part(current);
    if (now !== service && part(() => now.identity) !== id) throw failed('rejected');
  }

  function invoke(receiver, name, args, signal, decode) {
    const closing = name === 'close', late = name === 'open' ? discard : null;
    const abort = () => failed(failureStatus(signal.reason).state === 'timeout' ? 'timeout' : 'rejected');
    function check() {
      if (!closing && !signal.aborted) active();
      if (signal.aborted) throw abort();
    }
    function receive(value) {
      try {
        check();
        if (types.isProxy(value) || (value && ['object','function'].includes(typeof value) && 'then' in value)) throw failed('unsupported');
        return decode(value);
      } catch (error) {
        late?.(value);
        throw error;
      }
    }
    if (signal.aborted && !closing) throw abort();
    const method = part(() => receiver[name], 'function');
    if (!closing) check();
    let result;
    try { result = Reflect.apply(method, receiver, args); }
    catch (error) { throw signal.aborted ? abort() : failed(failureStatus(error).state); }
    if (types.isPromise(result)) return pending(result, signal, receive, failed, abort, late);
    return receive(result);
  }

  // Never treat a future, missing, inherited or accessor-based format as
  // evidence. Only expose the fields needed for cold authorization.
  function snapshot(value) {
    const field = key => Object.getOwnPropertyDescriptor(value, key);
    const formatStatus = field('formatStatus')?.value;
    if (formatStatus !== 'current') throw failed('unsupported');
    return Object.freeze({formatStatus, revision:field('revision')?.value, header:field('header')?.value});
  }

  function view(handle, signal, originalSignal) {
    let closed = false;
    const field = key => part(() => handle[key]);
    return Object.freeze({
      get id() { return field('id'); },
      get access() { return field('access'); },
      get header() { return field('header'); },
      get inheritedEventCount() { return field('inheritedEventCount'); },
      read(offset, count, options) {
        if (closed) throw failed('rejected');
        const pageSignal = options?.signal === originalSignal ? signal : combine(options?.signal, signal);
        return invoke(handle, 'read', [offset,count,{signal:pageSignal}], pageSignal, page => {
          const events = page && Object.getOwnPropertyDescriptor(page,'events')?.value;
          if (types.isProxy(events) || !Array.isArray(events) || events.length > count) throw failed('unsupported');
          const items = serializedItems(events, events.length);
          if (!items || !items.every(eventEnvelope)) throw failed('unsupported');
          return {events:items};
        });
      },
      close() {
        if (closed) return;
        closed = true;
        return invoke(handle, 'close', [], signal, () => undefined);
      },
    });
  }

  function combine(signal, parent) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw failed('unsupported');
    if (!signal) return parent;
    return parent && signal !== parent ? AbortSignal.any([signal, parent]) : signal;
  }
  function call(name, args, options) {
    const signal = combine(options?.signal ?? AbortSignal.timeout(5000), lifetime);
    return invoke(service, name, [...args, {...options,signal}], signal, value => {
      if (name === 'list') {
        if (!Array.isArray(value)) throw failed('unsupported');
        record(value.length ? 'available' : 'empty');
      } else if (name === 'stat' && value == null) record('empty');
      else {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw failed('unsupported');
        const result = name === 'open' ? view(value,signal,options?.signal) : snapshot(value);
        record('available');
        return result;
      }
      return value;
    });
  }
  return Object.freeze({
    get identity() { return identity(); },
    stat: (id,options) => call('stat',[id],options),
    list: options => call('list',[],options),
    open(id, access, options) {
      if (access !== 'read') throw failed('rejected');
      return call('open',[id,access],options);
    },
  });
}
