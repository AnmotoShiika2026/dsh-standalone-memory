import test from 'node:test';
import assert from 'node:assert/strict';
import { observeHostEvent, hostEventShape, sessionEventShape } from '../modules/host/events.mjs';

test('host event observation rejects unknown names without subscribing', () => {
  let called = false;
  const ctx = { on() { called = true; } };
  assert.throws(() => observeHostEvent(ctx, 'session/private', () => {}), error => error.code === 'host_event_unsupported');
  assert.equal(called, false);
  assert.equal(hostEventShape('agent/inbox/claimed', [new Proxy({}, {})]).startsWith('un'), true);
});

test('a malformed session event never reaches the business listener', () => {
  const seen = [];
  let registered;
  const ctx = { on(name, listener) { registered = listener; return () => { registered = null; }; } };
  const observed = observeHostEvent(ctx, 'session/event', (session, event) => seen.push([session, event.type]));
  const session = {id:'session'};
  registered(session, { type: 'future/event', seq: 1 });
  registered(session, { type: 'turn/end', seq: -1, data:{turn:1} });
  registered(session, { type: 'turn/end', seq: 4, data:{turn:1} });
  assert.deepEqual(seen, [[session, 'turn/end']]);
  assert.equal(sessionEventShape({ type: 'user/message', seq: 0, data:{} }), 'available');
  observed.dispose();
  assert.equal(registered, null);
});

test('a failed subscription cannot dispatch later even if the host retained it', async () => {
  let retained;
  const ctx = {on(_name, fn){retained=fn;return Promise.reject(Error('secret'));}};
  const observed = observeHostEvent(ctx, 'agent/pre-step', assert.fail);
  assert.equal(observed.state,'unsupported');
  assert.equal(await retained({},()=>42),42);
  const hostile = {get on(){throw {get name(){throw Error('private');}};}};
  assert.deepEqual(observeHostEvent(hostile,'session/event',assert.fail),{state:'unavailable'});
});

test('malformed claims and missing turn payload invalidate instead of reaching handlers', () => {
  let callback, invalid = 0, continued = 0;
  const ctx = {on(_name, fn){callback = fn;}};
  const subscribe = name => observeHostEvent(ctx,name,assert.fail,()=>invalid++);
  subscribe('session/event');
  callback(null, {type:'turn/start',seq:0,data:{turn:1}});
  callback({}, {type:'turn/start',seq:0});
  callback({}, {type:'turn/end',seq:1,get data(){assert.fail('getter invoked');}});
  subscribe('agent/inbox/claimed');
  callback({});
  callback({agent:{id:'synthetic'},turn:1,get message(){assert.fail('getter invoked');}});
  subscribe('agent/pre-step');
  callback({agent:{id:'synthetic'},turn:1},()=>continued++);
  assert.equal(invalid,6);
  assert.equal(continued,1);
});

test('subscription failures stay classified and content-free', () => {
  assert.deepEqual(observeHostEvent({}, 'session/created', () => {}), { state: 'missing' });
  assert.equal(observeHostEvent({ on() { throw Object.assign(new Error('secret'), { name: 'AbortError' }); } }, 'session/created', () => {}).state, 'rejected');
  assert.equal(observeHostEvent({ on() { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); } }, 'session/created', () => {}).state, 'timeout');
  const failed = observeHostEvent({ on() { throw new Error('C:\\private\\session'); } }, 'agent/pre-step', () => {});
  assert.equal(failed.state, 'unavailable');
  assert.equal(JSON.stringify(failed).includes('private'), false);
});

test('observeHostEvent dispose revokes before payload inspection and cleans up once', () => {
  let retained, cleared = 0, invalid = 0, delivered = 0;
  const ctx = { on(_name, listener) { retained = listener; return () => { cleared++; }; } };
  const observed = observeHostEvent(ctx, 'session/event', () => { delivered++; }, () => { invalid++; });
  const session = { id: 'synthetic' };
  const event = { type: 'turn/end', seq: 1, data: { turn: 1 } };
  assert.equal(observed.state, 'available');
  retained(session, event);
  assert.equal(delivered, 1);
  retained(session, { type: 'turn/end', seq: -1, data: { turn: 1 } });
  assert.equal(invalid, 1);
  observed.dispose();
  retained(session, event);
  retained(session, { type: 'turn/end', seq: -1, data: { turn: 1 } });
  retained(session, new Proxy({}, { get() { throw Error('payload read after dispose'); } }));
  assert.equal(delivered, 1);
  assert.equal(invalid, 1);
  observed.dispose();
  assert.equal(cleared, 1);
});

test('observeHostEvent disposes locally when the host returns no disposer', () => {
  let retained, invalid = 0, delivered = 0;
  const ctx = { on(_name, listener) { retained = listener; } };
  const observed = observeHostEvent(ctx, 'session/event', () => { delivered++; }, () => { invalid++; });
  const session = { id: 'synthetic' };
  assert.equal(observed.state, 'available');
  retained(session, { type: 'turn/end', seq: 1, data: { turn: 1 } });
  assert.equal(delivered, 1);
  assert.equal(typeof observed.dispose, 'function');
  observed.dispose();
  observed.dispose();
  retained(session, { type: 'turn/end', seq: 2, data: { turn: 1 } });
  retained(session, { type: 'turn/end', seq: -1, data: { turn: 1 } });
  assert.equal(delivered, 1);
  assert.equal(invalid, 0);
});

test('observeHostEvent failed subscriptions never dispatch retained callbacks', async () => {
  const participant = { agent: { id: 'synthetic' }, turn: 1, messages: [] };
  let retained, invalid = 0, delivered = 0;
  const throwing = { on(_name, listener) { retained = listener; throw Error('secret'); } };
  const thrown = observeHostEvent(throwing, 'session/event', () => { delivered++; }, () => { invalid++; });
  assert.equal(thrown.state, 'unavailable');
  retained({ id: 'synthetic' }, { type: 'turn/end', seq: 1, data: { turn: 1 } });
  retained({ id: 'synthetic' }, { type: 'turn/end', seq: -1, data: { turn: 1 } });
  assert.equal(delivered, 0);
  assert.equal(invalid, 0);
  let preStepRetained;
  const throwingPreStep = { on(_name, listener) { preStepRetained = listener; throw Error('secret'); } };
  const failedPreStep = observeHostEvent(throwingPreStep, 'agent/pre-step', () => { delivered++; }, () => { invalid++; });
  assert.equal(failedPreStep.state, 'unavailable');
  assert.equal(preStepRetained(participant, () => 'next-after-throw'), 'next-after-throw');
  assert.equal(delivered, 0);
  assert.equal(invalid, 0);
  const rejection = Promise.reject(Error('secret'));
  const rejecting = { on(_name, listener) { retained = listener; return rejection; } };
  const rejected = observeHostEvent(rejecting, 'session/event', () => { delivered++; }, () => { invalid++; });
  assert.equal(rejected.state, 'unsupported');
  await rejection.then(() => {}, () => {});
  retained({ id: 'synthetic' }, { type: 'turn/end', seq: 1, data: { turn: 1 } });
  retained({ id: 'synthetic' }, { type: 'turn/end', seq: -1, data: { turn: 1 } });
  assert.equal(delivered, 0);
  assert.equal(invalid, 0);
});

test('observeHostEvent revoked or malformed pre-step still continues next', () => {
  let retained, delivered = 0, invalid = 0, continued = 0;
  const ctx = { on(_name, listener) { retained = listener; return () => {}; } };
  const observed = observeHostEvent(ctx, 'agent/pre-step', () => { delivered++; return 'listener'; }, () => { invalid++; });
  const participant = { agent: { id: 'synthetic' }, turn: 1, messages: [] };
  const next = () => { continued++; return 'next'; };
  assert.equal(observed.state, 'available');
  assert.equal(retained(participant, next), 'listener');
  assert.equal(delivered, 1);
  assert.equal(continued, 0);
  assert.equal(typeof observed.dispose, 'function');
  observed.dispose();
  assert.equal(retained(participant, next), 'next');
  assert.equal(retained({}, next), 'next');
  assert.equal(delivered, 1);
  assert.equal(continued, 2);
  assert.equal(invalid, 0);
  let callback;
  const other = observeHostEvent({ on(_name, listener) { callback = listener; return () => {}; } }, 'agent/pre-step', () => { delivered++; }, () => { invalid++; });
  assert.equal(other.state, 'available');
  assert.equal(callback({}, next), 'next');
  assert.equal(delivered, 1);
  assert.equal(continued, 3);
  assert.equal(invalid, 1);
});

test('observeHostEvent local disposal without a host disposer still continues pre-step next', () => {
  let retained, delivered = 0, invalid = 0, continued = 0;
  const ctx = { on(_name, listener) { retained = listener; } };
  const observed = observeHostEvent(ctx, 'agent/pre-step', () => { delivered++; return 'listener'; }, () => { invalid++; });
  const participant = { agent: { id: 'synthetic' }, turn: 1, messages: [] };
  const next = () => { continued++; return 'next'; };
  assert.equal(observed.state, 'available');
  assert.equal(retained(participant, next), 'listener');
  assert.equal(delivered, 1);
  assert.equal(continued, 0);
  assert.equal(typeof observed.dispose, 'function');
  observed.dispose();
  assert.equal(retained(participant, next), 'next');
  assert.equal(delivered, 1);
  assert.equal(continued, 1);
  assert.equal(invalid, 0);
});

test('Cordis-shaped callable subscription handle is called, not awaited', () => {
  let retained, delivered = 0, cleaned = 0, thenReads = 0;
  const handle = () => { cleaned++; };
  Object.defineProperty(handle, 'then', {get(){thenReads++; return () => {};}});
  const result = observeHostEvent({on(_name, fn){retained = fn; return handle;}}, 'session/created', () => delivered++);
  assert.equal(result.state, 'available');
  retained({});
  result.dispose();
  result.dispose();
  retained({});
  assert.deepEqual([delivered, cleaned, thenReads], [1, 1, 0]);
});

test('explicit refusal after retaining an event callback never dispatches it', () => {
  let retained, calls=0;
  const result = observeHostEvent({on(_name,fn){retained=fn;return false;}}, 'session/created', ()=>calls++);
  retained({});
  assert.equal(result.state,'rejected');
  assert.equal(calls,0);
});

test('observeHostEvent requires strictly increasing seq per session object and subscription', () => {
  const listeners = [], seen = [], invalidated = [];
  const ctx = { on(_name, listener) { listeners.push(listener); return () => {}; } };
  const first = observeHostEvent(ctx, 'session/event', (session, event) => seen.push([1, session, event.seq]), () => invalidated.push(1));
  const second = observeHostEvent(ctx, 'session/event', (session, event) => seen.push([2, session, event.seq]), () => invalidated.push(2));
  assert.equal(first.state, 'available');
  assert.equal(second.state, 'available');
  // Distinct objects stay independent even when they share an id.
  const a = { id: 'session' }, b = { id: 'session' };
  const emit = (sub, session, seq) => listeners[sub](session, { type: 'turn/end', seq, data: { turn: 1 } });
  emit(0, a, 0);
  emit(0, a, 2);
  emit(0, b, 0);
  emit(0, b, 1);
  emit(0, a, 2);
  emit(0, a, 1);
  emit(1, a, 0);
  assert.deepEqual(seen, [[1, a, 0], [1, a, 2], [1, b, 0], [1, b, 1], [2, a, 0]]);
  assert.deepEqual(invalidated, [1, 1]);
});

test('observeHostEvent rejects synchronous reentry of the same session event', () => {
  let retained, invalid = 0;
  const seen = [];
  const ctx = { on(_name, listener) { retained = listener; } };
  const observed = observeHostEvent(ctx, 'session/event', (session, event) => {
    seen.push(event.seq);
    if (seen.length === 1) retained(session, event);
  }, () => invalid++);
  assert.equal(observed.state, 'available');
  const session = { id: 'synthetic' };
  const event = { type: 'turn/end', seq: 4, data: { turn: 1 } };
  retained(session, event);
  assert.deepEqual(seen, [4]);
  assert.equal(invalid, 1);
});

test('observeHostEvent rejects accessor optionals on user/message without invoking them', () => {
  let retained, delivered = 0, invalid = 0, touched = 0;
  const ctx = { on(_name, listener) { retained = listener; return () => {}; } };
  const session = { id: 'synthetic' };
  const data = { id: 'message', role: 'user', content: [] };
  for (const key of ['surfaceOp', 'sourceEventSeqs', 'time']) {
    const observed = observeHostEvent(ctx, 'session/event', () => delivered++, () => invalid++);
    assert.equal(observed.state, 'available');
    const event = { type: 'user/message', seq: 0, data };
    Object.defineProperty(event, key, { enumerable: true, get() {
      touched++;
      return key === 'surfaceOp' ? 'append' : key === 'time' ? 1 : [0];
    } });
    retained(session, event);
  }
  observeHostEvent(ctx, 'session/event', () => delivered++, () => invalid++);
  retained(session, { type: 'user/message', seq: 0, data });
  assert.equal(touched, 0);
  assert.equal(delivered, 1);
  assert.equal(invalid, 3);
});

test('unsafe claim and pre-step message fields invalidate without evaluating them',()=>{
  let probes=0, invalid=0, delivered=0, next=0;
  const callbacks={};
  const ctx={on(name,fn){callbacks[name]=fn;}};
  const names=['agent/inbox/claimed','agent/pre-step'];
  for(const name of names) observeHostEvent(ctx,name,()=>delivered++,()=>invalid++);
  const input={agent:{id:'synthetic'},turn:1};
  const getter=()=>{probes++;};
  for(const message of [Object.defineProperty({},'id',{get:getter}),{source:Object.defineProperty({},'kind',{get:getter})}]) {
    callbacks[names[0]]({...input,message});
    callbacks[names[1]]({...input,messages:[message]},()=>next++);
  }
  callbacks[names[1]]({...input,messages:Object.defineProperty([],0,{get:getter})},()=>next++);
  assert.deepEqual({probes,invalid,delivered,next},{probes:0,invalid:5,delivered:0,next:3});
});
