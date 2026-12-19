// Offline synthetic owner turns. The host bus is simulated; registration,
// archiving, tool callbacks and all SQLite mutations belong to the plugin.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {apply} from '../index.mjs';

const zone = 'Asia/Shanghai';
const friday = '2025-12-12';
const saturday = '2025-12-13';
const decline = '周六部门火锅我不去了。';
const commute = '我刚下班，已经走在回家的路上了。';

async function fixture(t, domain, seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-binding-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const cwd = fs.mkdirSync(path.join(dir, 'workspace'), {recursive: true});
  const id = 'synthetic-owner', agent = {id}, events = [];
  const session = {id, agent, header: {id, cwd}, seq: 0, turn: 0, events,
    inheritedEventCount: 0, surface: {nodes: []}, eventAt: n => events[n],
    isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length};
  const hooks = new Map(), tools = new Map(), warnings = [];
  const profileContext = {name: 'synthetic-binding', dir};
  apply({
    effect(setup) { t.after(setup()); },
    sessions: new Map([[id, session]]),
    get: key => ({profileContext, settings: {configure() {}}})[key],
    on(name, fn) {
      if (!hooks.has(name)) hooks.set(name, []);
      hooks.get(name).push(fn);
    },
    tools: {register: spec => tools.set(spec.name, spec)},
    systemPrompt: {context() {}},
    logger: {warn: warning => warnings.push(warning)},
  }, {legacyImport: false, futureTimeZone: zone,
    experimentalEverydayAttendance: domain === 'attendance',
    experimentalEverydayReminder: domain === 'reminder'});
  t.after(() => assert.deepEqual(warnings, [], 'unexpected host warnings'));
  const tool = tools.get('stm_everyday_' + domain);
  assert.ok(tool, domain + ' must be registered');
  let time = Date.parse('2025-12-10T12:00:00+08:00');
  async function emit(name, ...args) {
    for (const fn of hooks.get(name) ?? []) await fn(...args);
  }
  async function append(type, data, extra = {}) {
    const event = {type, data, seq: session.seq++, time: ++time, ...extra};
    events.push(event);
    if (event.surfaceOp === 'append') session.surface.nodes.push(event.seq);
    await emit('session/event', session, event);
    return event;
  }
  async function turn(text, calls = 1) {
    const turn = ++session.turn;
    const message = {id: 'owner-' + turn, role: 'user', source: {kind: 'user'}, content: [{type: 'text', text}]};
    await emit('agent/inbox/claimed', {agent, turn, message});
    await append('turn/start', {turn});
    await emit('agent/pre-step', {agent, turn, messages: [message]}, async () => ({kind: 'enter', messages: [message]}));
    const event = await append('user/message', message, {surfaceOp: 'append'});
    // Probe execution even when routing is silent: suppressing a hint is not a write guard.
    const replies = [];
    for (let i = 0; i < calls; i++) {
      replies.push(JSON.parse(await tool.execute({}, {agent, signal: new AbortController().signal})));
    }
    await append('turn/end', {turn, reason: {kind: 'completed'}});
    return {at: event.time, replies};
  }
  await turn(seed, 0);
  const fridayEvening = () => { time = Date.parse(friday + 'T18:05:00+08:00'); };
  const files = fs.readdirSync(dir, {recursive: true}).filter(file => file.endsWith('.sqlite'));
  assert.equal(files.length, 1);
  function rows(sql) {
    const db = new DatabaseSync(path.join(dir, files[0]), {readOnly: true});
    try { return db.prepare(sql).all().map(row => ({...row})); }
    finally { db.close(); }
  }
  const grants = () => rows('SELECT * FROM everyday_clarification_v1');
  const reminders = () => rows('SELECT * FROM everyday_reminder_v1 ORDER BY date');
  return {turn, rows, fridayEvening, grants, reminders};
}

const parcel = '周五下班提醒我顺路取快递。';
const event = '我这周六要和部门同事一起去吃火锅';

// Create is an append effect, not a tool effect. Keep another live reminder
// so an ignored utterance cannot pass by silently dropping the whole table.
for (const [kind, text] of [
  ['object', '周五下班提醒我交报表。取快递的事不用管。'],
  ['object', '星期五收工提醒我交材料，拿包裹的事我自己处理。'],
  ['object', '取快递的事不用管。周五下班提醒我交申请。'],
  ['condition', '周五如果下雨，下班提醒我取快递。'],
  ['condition', '星期五要是没加班，收工提醒我拿包裹。'],
  ['condition', '如果周五下班时没下雨，提醒我顺路取快递。'],
]) {
  test('no parcel request borrowed from another ' + kind + ': ' + text, async t => {
    const h = await fixture(t, 'reminder', '周四下班提醒我顺路取快递。');
    const initial = h.reminders();
    assert.deepEqual(initial.map(r => r.date), ['2025-12-11']);
    const probe = await h.turn(text);
    assert.deepEqual({status: probe.replies[0].status, rows: h.reminders(), grants: h.grants()},
      {status: 'unavailable', rows: initial, grants: []});
    const real = await h.turn(parcel, 0);
    const [existing, added] = h.reminders();
    assert.deepEqual(existing, initial[0]);
    assert.deepEqual(h.rows(
      'SELECT r.date, r.zone, r.claimed, r.cancelled_by, a.text, a.ts FROM everyday_reminder_v1 r ' +
      "LEFT JOIN archive a ON a.id = r.source WHERE r.date <> '2025-12-11'"),
      [{date: friday, zone, claimed: 0, cancelled_by: null, text: parcel, ts: real.at}]);
    h.fridayEvening();
    const [claim, retry] = (await h.turn(commute, 2)).replies;
    assert.deepEqual([claim.status, claim.arrivalVerified, retry.status], ['remind', false, 'unavailable']);
    assert.deepEqual(h.reminders(), [existing, {...added, claimed: 1}]);
  });
}

for (const [probe, confirmed] of [
  ['周六部门火锅，我不去，但其实我会去。', decline],
  ['星期六部门聚餐我不参加了，不过我最终决定参加。', decline],
  ['周六部门火锅我不去了。更正一下，我会到场。', decline],
  ['周六部门火锅我不去了，开玩笑的。', decline],
  [null, '不是开玩笑，周六部门火锅我确定不去。'],
  [null, '不开玩笑，星期六部门聚餐我确定不参加了。'],
  [null, decline],
]) {
  test('bind attendance to the final commitment: ' + (probe ?? confirmed), async t => {
    const h = await fixture(t, 'attendance', event);
    h.fridayEvening();
    const events = () => h.rows('SELECT * FROM everyday_event_v1');
    const changes = () => h.rows('SELECT a.event, a.status, a.request_source, b.ts, b.text ' +
      'FROM everyday_attendance_v1 a LEFT JOIN archive b ON b.id = a.source');
    const initial = events();
    assert.deepEqual(initial.map(e => [e.date, e.zone]), [[saturday, zone]]);
    assert.deepEqual(changes(), []);
    if (probe) {
      const result = await h.turn(probe);
      assert.deepEqual({status: result.replies[0].status, events: events(), changes: changes(), grants: h.grants()},
        {status: 'unavailable', events: initial, changes: [], grants: []});
    }
    const {at, replies: [real, retry]} = await h.turn(confirmed, 2);
    const expected = [{event: initial[0].source, status: 'not-attending', request_source: null, ts: at, text: confirmed}];
    assert.deepEqual({receipt: [real.status, real.date, real.attendance, real.eventCancelled], changes: changes()},
      {receipt: ['updated', saturday, 'not-attending', false], changes: expected});
    assert.equal(retry.status, 'unavailable');
    assert.equal((await h.turn(confirmed)).replies[0].status, 'unavailable');
    assert.deepEqual(changes(), expected);
    assert.deepEqual(events(), initial);
  });
}

for (const [probe, confirmed] of [
  ['我刚下班，正在往家走，不过我又折返公司了。', commute],
  ['我刚收工，正在回家的路上，后来又掉头回办公室了。', commute],
  ['我刚下班，正在往家走。更正一下，我又返回单位了。', commute],
  ['我刚下班，正在往家走，开玩笑的。', commute],
  [null, '不开玩笑，我刚下班，正在往家走。'],
  [null, '不是开玩笑，我刚收工，正在回家的路上。'],
  [null, commute],
]) {
  test('bind reminder to the current trip: ' + (probe ?? confirmed), async t => {
    const h = await fixture(t, 'reminder', parcel);
    h.fridayEvening();
    const pending = h.reminders();
    assert.deepEqual(pending.map(r => [r.date, r.zone, r.claimed, r.cancelled_by]), [[friday, zone, 0, null]]);
    if (probe) {
      const result = await h.turn(probe);
      assert.deepEqual({status: result.replies[0].status, rows: h.reminders(), grants: h.grants()},
        {status: 'unavailable', rows: pending, grants: []});
    }
    const [real, retry] = (await h.turn(confirmed, 2)).replies;
    const claimed = [{...pending[0], claimed: 1}];
    assert.deepEqual({receipt: [real.status, real.arrivalVerified], rows: h.reminders()},
      {receipt: ['remind', false], rows: claimed});
    assert.equal(retry.status, 'unavailable');
    assert.equal((await h.turn(confirmed)).replies[0].status, 'unavailable');
    assert.deepEqual(h.reminders(), claimed);
  });
}
