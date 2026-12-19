import { eventEnvelope, messageEnvelope, serializedItems } from './native-user.mjs';
import { types } from 'node:util';
import { asyncResult, failureStatus } from './capability.mjs';

// Names observed by the current modules. This is not a claim that every future
// host version emits exactly these names or payloads.
export const HOST_EVENTS = Object.freeze([
  'session/created',
  'session/event',
  'agent/inbox/claimed',
  'agent/pre-step',
]);

export const SESSION_EVENT_TYPES = Object.freeze([
  'session/title',
  'turn/start',
  'turn/end',
  'step/start',
  'step/end',
  'tool/call',
  'user/message',
  'assistant/message',
  'tool/result',
]);

const plain = value => !!value && typeof value === 'object' && !types.isProxy(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

const field = (record, key) => Object.getOwnPropertyDescriptor(record, key)?.value;
const object = value => value !== null && typeof value === 'object' && !types.isProxy(value) && !Array.isArray(value);
const validTurn = turn => Number.isSafeInteger(turn) && turn >= 0;

export function hostEventShape(name, args) {
  if (!HOST_EVENTS.includes(name) || types.isProxy(args) || !Array.isArray(args)) return 'unsupported';
  const first = field(args, '0');
  if (name === 'session/created' || name === 'session/event') {
    return args.length === (name === 'session/created' ? 1 : 2) && object(first) ? 'available' : 'unsupported';
  }
  if (!plain(first) || !object(field(first,'agent')) || !validTurn(field(first,'turn'))) return 'unsupported';
  if (name === 'agent/pre-step') {
    const messages = field(first,'messages');
    return args.length === 2 && typeof field(args,'1') === 'function' && !types.isProxy(messages) && Array.isArray(messages) &&
      serializedItems(messages, messages.length)?.every(messageEnvelope)
      ? 'available' : 'unsupported';
  }
  return args.length === 1 && messageEnvelope(field(first,'message')) ? 'available' : 'unsupported';
}

export function sessionEventShape(event) {
  if (!eventEnvelope(event)) return 'unsupported';
  const type = field(event,'type'), seq = field(event,'seq');
  if (!SESSION_EVENT_TYPES.includes(type) || !Number.isSafeInteger(seq) || seq < 0) return 'unsupported';
  const data = field(event,'data');
  if (type === 'turn/start' || type === 'turn/end') {
    if (!plain(data) || !validTurn(field(data,'turn'))) return 'unsupported';
  } else if (type === 'user/message' || type === 'assistant/message') {
    if (!plain(data)) return 'unsupported';
  }
  return 'available';
}

export function observeHostEvent(ctx, name, listener, invalidate = () => {}, active = () => true) {
  if (!HOST_EVENTS.includes(name) || typeof listener !== 'function') {
    const error = new Error('Unsupported host event');
    error.code = 'host_event_unsupported';
    throw error;
  }
  try {
    const subscribe = ctx?.on;
    if (subscribe == null) return { state: 'missing' };
    if (typeof subscribe !== 'function') return { state: 'unsupported' };
    let subscribed = false;
    const positions = name === 'session/event' ? new WeakMap() : null;
    const observed = (...args) => {
      // Activity checks can synchronously dispose this very subscription.
      if (!subscribed || !active() || !subscribed) {
        if (name === 'agent/pre-step' && typeof args[1] === 'function') return args[1]();
        return;
      }
      if (hostEventShape(name, args) !== 'available') {
        invalidate();
        if (name === 'agent/pre-step' && typeof args[1] === 'function') return args[1]();
        return;
      }
      if (name === 'session/event' && sessionEventShape(args[1]) !== 'available') {
        // Unknown host bookkeeping has no authority. Malformed coordinates or
        // ambiguous envelopes must also revoke any earlier, still-live frame.
        const event = args[1];
        const type = plain(event) && Object.getOwnPropertyDescriptor(event, 'type')?.value;
        if (typeof type !== 'string' || SESSION_EVENT_TYPES.includes(type)) invalidate();
        return;
      }
      if (positions) {
        // Bookkeeping can leave gaps. Record before calling back: a synchronous
        // re-entry cannot consume the same event twice. Never key by a bare id.
        const [session, event] = args;
        if (event.seq <= (positions.get(session) ?? -1)) {
          invalidate();
          return;
        }
        positions.set(session, event.seq);
      }
      return listener(...args);
    };
    const dispose = Reflect.apply(subscribe, ctx, [name, observed]);
    if (dispose === false) return { state:'rejected' };
    // Cordis installs synchronously and returns a callable disposer with a then method.
    if (typeof dispose !== 'function' && asyncResult(dispose)) return { state:'unsupported' };
    subscribed = true;
    return { state: 'available', dispose() {
      if (!subscribed) return;
      subscribed = false;
      if (typeof dispose === 'function') return dispose();
    }};
  } catch (error) {
    return { state: failureStatus(error).state };
  }
}
