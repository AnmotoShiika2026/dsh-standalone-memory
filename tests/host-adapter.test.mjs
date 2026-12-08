import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {settingsService,profileContext,profileName,optionalProfileContext,sessionsService,
  loadedSession,isLoadedSession,sessionPersistence,optionalSessionPersistence,
  sessionProjectionCache,workspaceRegistry} from '../host-adapter.mjs';
import {verified} from '../archive-host.mjs';

class Host {
  #services = new Map();
  sessions = new Map();
  get(name) { return this.#services.get(name); }
  set(name,value) { this.#services.set(name,value); }
}

test('host access keeps receivers and resolves replacements without an implicit fallback', () => {
  const ctx = new Host();
  let lookups = 0;
  ctx.set('sessionPersistence', {get identity() { lookups++; return 'old'; }});
  const id = 'synthetic-sid', first = {id}, replacement = {id};
  ctx.sessions.set(id,first);
  const capturedSessions = sessionsService(ctx);
  const capturedPersistence = sessionPersistence(ctx);
  assert.equal(loadedSession(ctx,id),first);
  assert.equal(isLoadedSession(ctx,first),true);
  assert.equal(loadedSession(ctx,'missing'),undefined);
  assert.equal(lookups,0);
  ctx.sessions = new Map([[id,replacement]]);
  ctx.set('sessionPersistence',{identity:'new'});
  assert.equal(capturedSessions.get(id),first);
  assert.equal(loadedSession(ctx,id),replacement);
  assert.equal(isLoadedSession(ctx,first),false);
  assert.equal(capturedPersistence.identity,'old');
  assert.equal(sessionPersistence(ctx).identity,'new');
  assert.equal(optionalSessionPersistence(ctx),sessionPersistence(ctx));

  const profile = {name:'synthetic-a'}, settings = {}, cache = {}, registry = {};
  ctx.set('profileContext',profile);
  ctx.set('settings',settings);
  ctx.set('sessionProjectionCache',cache);
  ctx.set('workspaceRegistry',registry);
  assert.equal(profileContext(ctx),profile);
  assert.equal(optionalProfileContext(ctx),profile);
  assert.equal(profileName(ctx),'synthetic-a');
  ctx.set('profileContext',{name:'synthetic-b'});
  assert.equal(profileName(ctx),'synthetic-b');
  assert.equal(settingsService(ctx),settings);
  assert.equal(sessionProjectionCache(ctx),cache);
  assert.equal(workspaceRegistry(ctx),registry);
});

test('optional and required service calls retain their original absent-get behavior', () => {
  assert.equal(optionalProfileContext({}),undefined);
  assert.equal(optionalSessionPersistence({}),undefined);
  assert.throws(() => profileContext({}),TypeError);
  assert.throws(() => sessionPersistence({}),TypeError);
  const ctx = new Host();
  assert.equal(profileName(ctx),undefined);
  assert.equal(sessionPersistence(ctx),undefined);
});

const cwd = fs.realpathSync.native(process.cwd());
const text = 'A synthetic archive fixture';
const event = {seq:0,time:1,type:'user/message',surfaceOp:'append',data:{
  id:'message',role:'user',source:{kind:'user'},content:[{type:'text',text}],
}};
const row = {sid:'cold',seq:0,ts:1,userSeq:0,role:'user',text,
  digest:createHash('sha256').update(text).digest('hex')};

test('archive verification reads only through the chosen route and rejects changed persistence identity', async () => {
  const ctx = new Host(), header = {id:'cold',cwd}, s = {id:'live',header:{id:'live',cwd}};
  const calls = [];
  assert.equal(await verified(ctx,s,{},row),null);
  for (const changes of [false,true]) {
    const persistence = {
      identity:Symbol('synthetic'),
      stat(id) { assert.equal(this,persistence); calls.push(['stat',id]); return {revision:'v1',header}; },
      open(id,mode) {
        assert.equal(this,persistence); calls.push(['open',id,mode]);
        return {id,access:mode,header,inheritedEventCount:0,
          read(offset,n) { calls.push(['read',offset,n]); return {events:[event]}; },
          close() {
            calls.push(['close']);
            if (changes) ctx.set('sessionPersistence',{identity:Symbol('replacement')});
          },
        };
      },
    };
    ctx.set('sessionPersistence',persistence);
    assert.equal(await verified(ctx,s,{},row),changes ? null : text);
    assert.deepEqual(calls.splice(0),[['stat','cold'],['open','cold','read'],['read',0,64],['close'],['stat','cold']]);
  }
  const ownSession = {...s,seq:1,isOwnSeq:n=>n===0,eventAt:n=>n===0?event:undefined};
  assert.equal(await verified({get(){assert.fail('Own events must not resolve persistence');}},ownSession,{}, {...row,sid:'live'}),text);
});
