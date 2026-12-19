// Synthetic host telemetry tests: invented fixtures only, no real conversations
// or storage files. Assertions read the bounded counter shape, never content.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import core from '../core.cjs';
import {healthFor} from '../modules/console/health.mjs';
import {registerArchive} from '../modules/archive/archive-host.mjs';
import {registerAutomatic} from '../auto-host.mjs';

const cwd = fs.realpathSync.native(process.cwd());
const message = (id, text) => ({id, role: 'user', source: {kind: 'user'}, content: [{type: 'text', text}]});

function host() {
  const handlers = new Map();
  const ctx = {
    get: key => (key === 'profileContext' ? {name: 'synthetic-profile'} : undefined),
    sessions: new Map(),
    on(name, fn) {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
      return () => {};
    },
    logger: {warn() {}},
    tools: {register() {}},
    prompt: [],
    systemPrompt: {context(spec) { ctx.prompt.push(spec); }},
  };
  return {ctx, fire: async (name, ...args) => { for (const fn of handlers.get(name) ?? []) await fn(...args); }};
}
function session(id) {
  const events = [];
  return {
    id, events, seq: 0, header: {id, cwd}, inheritedEventCount: 0,
    surface: {nodes: []},
    isOwnSeq: n => events[n] !== undefined,
    eventAt: n => events[n],
    push(event) { events[event.seq] = event; this.seq = events.length; return event; },
  };
}
const claim = (fire, s, msg, turn) => fire('agent/inbox/claimed', {agent: {id: s.id}, message: msg, turn});
const append = (s, seq, data, time = 10 + seq) =>
  s.push({seq, time, type: 'user/message', surfaceOp: 'append', data});

test('archive: one bounded ok for a genuine claim, silence for a text mismatch', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-archive');
  ctx.sessions.set(s.id, s);
  const db = {archiveStatus: () => ({enabled: true, since: 0, epoch: 7}), archiveTurn: () => 1};
  registerArchive(ctx, (_s, _write, fn) => fn(db), {lookup: false});

  const msg = message('synthetic-m1', '帮我看看这周的线材');
  await claim(fire, s, msg, 1);
  await fire('session/event', s, append(s, 0, msg));
  const ok = healthFor(ctx).snapshot(s);
  assert.equal(ok.areas.archive.ok, 1);

  await fire('session/event', s, append(s, 1, message('synthetic-m1', '完全不同的一句话')));
  const after = healthFor(ctx).snapshot(s);
  assert.deepEqual(after.areas.archive, ok.areas.archive);
  assert.deepEqual(after.codes.archive, ok.codes.archive);
});

test('archive: disabled, policy and storage failure stay distinguishable and content-free', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-branches');
  ctx.sessions.set(s.id, s);
  let mode = 'disabled';
  const db = {
    archiveStatus: () => {
      if (mode === 'throw') throw Object.assign(Error('synthetic-leak'), {code: 'SQLITE_BUSY'});
      return mode === 'disabled' ? {enabled: false} : {enabled: true, since: 0, epoch: 1};
    },
    archiveVeto: () => 1,
    archiveTurn: () => 1,
  };
  registerArchive(ctx, (_s, _write, fn) => fn(db), {lookup: false});

  await claim(fire, s, message('synthetic-d', '今天天气不错'), 1);
  await fire('session/event', s, append(s, 0, message('synthetic-d', '今天天气不错')));
  assert.equal(healthFor(ctx).snapshot(s).areas.archive.disabled, 1);

  mode = 'ok';
  await claim(fire, s, message('synthetic-p', '不要把这条记录归档'), 2);
  await fire('session/event', s, append(s, 1, message('synthetic-p', '不要把这条记录归档')));
  assert.equal(healthFor(ctx).snapshot(s).areas.archive.policy, 1);

  mode = 'throw';
  await claim(fire, s, message('synthetic-e', '这句话会撞上存储错误'), 3);
  await fire('session/event', s, append(s, 2, message('synthetic-e', '这句话会撞上存储错误')));
  const snapshot = healthFor(ctx).snapshot(s);
  assert.equal(snapshot.areas.archive.error, 1);
  assert.equal(snapshot.codes.archive.storage_busy, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /synthetic|leak|SQLITE_BUSY|今天天气/);
});

test('archive: missing status is not evidence of a disabled archive', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-missing');
  ctx.sessions.set(s.id, s);
  const db = {archiveStatus: () => undefined, archiveTurn: () => 1};
  registerArchive(ctx, (_s, _write, fn) => fn(db), {lookup: false});
  await claim(fire, s, message('synthetic-u', '普通的一句话'), 1);
  await fire('session/event', s, append(s, 0, message('synthetic-u', '普通的一句话')));
  const snapshot = healthFor(ctx).snapshot(s);
  assert.equal(snapshot.areas.archive.disabled, 0);
  assert.equal(snapshot.areas.archive.error, 0);
});

test('archive: partial means a failed assistant finalize after a user write', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-partial');
  ctx.sessions.set(s.id, s);
  const db = {
    archiveStatus: () => ({enabled: true, since: 0, epoch: 3}),
    archiveTurn: args => {
      if ('assistant' in args) throw Object.assign(Error('synthetic'), {code: 'SQLITE_IOERR'});
      return 1;
    },
  };
  registerArchive(ctx, (_s, _write, fn) => fn(db), {lookup: false});

  await claim(fire, s, message('synthetic-u1', '记一下我常用的那根线'), 1);
  await fire('session/event', s, append(s, 1, message('synthetic-u1', '记一下我常用的那根线')));
  s.push({
    seq: 2, time: 20, type: 'assistant/message', surfaceOp: 'append',
    data: {turn: 1, step: 0, stream: [{type: 'chunk', chunk: {type: 'finish', reason: 'stop'}}], message: {role: 'assistant', id: 'synthetic-a1', source: {kind: 'model'}, content: [{type: 'text', text: '好的。'}]}},
  });
  s.push({seq: 3, time: 21, type: 'step/end', data: {turn: 1, step: 0}});
  await fire('session/event', s, s.push({seq: 4, time: 22, type: 'turn/end', data: {turn: 1, reason: {kind: 'completed'}}}));

  const snapshot = healthFor(ctx).snapshot(s);
  assert.equal(snapshot.areas.archive.ok, 1);
  assert.equal(snapshot.areas.archive.partial, 1);
  assert.equal(snapshot.areas.archive.error, 0);
  assert.equal(snapshot.codes.archive.storage_unavailable, 1);
  assert.equal(snapshot.archiveWrites.assistant.unverified, 1);
  assert.equal(snapshot.archiveWrites.assistant.written, 0);
});

test('archive write receipts distinguish replay, conflicting final, and a closed epoch', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stm-write-'));
  const db=new core.Store(path.join(dir,'test.sqlite'),dir);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const ts=Date.now()-1000, epoch=db.archiveStatus().epoch;
  const turn={epoch,sid:'synthetic-receipt',user:{seq:1,ts,text:'A synthetic user quotation.'},assistant:{seq:2,ts,text:'A synthetic assistant quotation.'}};
  const detailed=t=>db.archiveTurn(t,{detail:true});
  assert.deepEqual(detailed(turn),{count:2,user:'written',assistant:'written'});
  assert.deepEqual(detailed(turn),{count:0,user:'duplicate',assistant:'duplicate'});
  assert.deepEqual(detailed({...turn,assistant:{...turn.assistant,text:'Conflicting quotation.'}}),{count:0,user:'duplicate',assistant:'unverified'});
  assert.equal(db.withdrawPreceding(turn.sid,3,'撤回上一条',{seq:1,raw:turn.user.text}),true);
  assert.deepEqual(detailed(turn),{count:0,user:'policy',assistant:'policy'});
  db.setArchiveEnabled(false);
  assert.deepEqual(detailed({...turn,sid:'synthetic-other'}),{count:0,user:'policy',assistant:'policy'});
});

test('recall: repeated pre-steps keep running the baseline lookup and count once', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-recall');
  ctx.sessions.set(s.id, s);
  const lookups = [];
  // Storage acquisition itself fails: the host must classify, not guess.
  registerAutomatic(ctx, {autoRecall: true}, () => { lookups.push(1); throw Object.assign(Error('synthetic-db'), {code: 'SQLITE_BUSY'}); });

  const msg = message('synthetic-q1', '我要准备什么工具？');
  await claim(fire, s, msg, 1);
  const pre = {agent: {id: s.id}, turn: 1, messages: [msg]};
  const next = async () => ({kind: 'enter', messages: [msg]});
  await fire('agent/pre-step', pre, next);
  const first = healthFor(ctx).snapshot(s);
  assert.equal(first.areas.recall.error, 1);
  assert.equal(first.codes.recall.storage_busy, 1);

  await fire('agent/pre-step', pre, next);
  const second = healthFor(ctx).snapshot(s);
  assert.equal(lookups.length, 2, 'baseline lookup must still run on a repeated pre-step');
  assert.equal(second.areas.recall.error, 1, 'a repeated admission is not counted twice');
  assert.doesNotMatch(JSON.stringify(second), /synthetic|SQLITE_BUSY|准备什么/);
});

test('recall: no_attempt is bounded and a disabled setting is never an operational error', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-long');
  ctx.sessions.set(s.id, s);
  const db = {recallAutomatic: () => []};
  registerAutomatic(ctx, {autoRecall: true}, (_s, _write, fn) => fn(db));

  const long = message('synthetic-l1', '甲'.repeat(300));
  await claim(fire, s, long, 1);
  const next = async () => ({kind: 'enter', messages: [long]});
  await fire('agent/pre-step', {agent: s, turn: 1, messages: [long]}, next);
  await fire('agent/pre-step', {agent: s, turn: 1, messages: [long]}, next);
  const snapshot = healthFor(ctx).snapshot(s);
  assert.equal(snapshot.areas.recall.no_attempt, 1);
  assert.equal(snapshot.areas.recall.error, 0);

  const idle = healthFor(ctx).snapshot(session('synthetic-untouched'));
  assert.ok(Object.values(idle.areas.recall).every(n => n === 0));
  assert.ok(Object.values(idle.areas.archive).every(n => n === 0));
});
test('recall: repeated pre-steps still rebuild the hint frame from a successful lookup', async () => {
  const {ctx, fire} = host();
  const s = session('synthetic-hint');
  ctx.sessions.set(s.id, s);
  const lookups = [];
  const rows = [{id: 'synthetic-r1', type: 'habit', summary: '我做缝纫时习惯用涤纶线。'}];
  // The bounded lookup already resolved rows for this synthetic query.
  registerAutomatic(ctx, {autoRecall: true}, () => { lookups.push(1); return rows; });

  const msg = message('synthetic-h', '做缝纫要准备什么工具？');
  await claim(fire, s, msg, 1);
  // The host may revisit pre-step before the append lands; rendering must not vanish.
  const pre = {agent: s, turn: 1, messages: [msg]};
  const next = async () => ({kind: 'enter', messages: [msg]});
  await fire('agent/pre-step', pre, next);
  const spec = ctx.prompt[0];
  assert.ok(spec.text({scope: s}).length > 0, 'first pre-step renders the recall hint');
  await fire('agent/pre-step', pre, next);
  assert.ok(spec.text({scope: s}).length > 0, 'a repeated pre-step re-creates the frame');
  assert.equal(lookups.length, 2, 'the baseline lookup is not skipped');
  assert.equal(healthFor(ctx).snapshot(s).areas.recall.ok, 1, 'hint telemetry counted once, not per pre-step');
});
