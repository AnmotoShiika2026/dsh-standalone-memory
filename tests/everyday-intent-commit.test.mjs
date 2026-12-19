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
const restore = '周六部门火锅，我还是会参加。';
const commute = '我刚下班，已经走在回家的路上了。';

async function fixture(t, domain, seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-intent-'));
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
  const profileContext = {name: 'synthetic-intent', dir};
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
  time = Date.parse(friday + 'T18:05:00+08:00');
  const files = fs.readdirSync(dir, {recursive: true}).filter(file => file.endsWith('.sqlite'));
  assert.equal(files.length, 1);
  function rows(sql) {
    const db = new DatabaseSync(path.join(dir, files[0]), {readOnly: true});
    try { return db.prepare(sql).all().map(row => ({...row})); }
    finally { db.close(); }
  }
  return {turn, rows};
}

test('V06 query renders the selected day, absence is not a failed lookup', async t => {
  const h = await gathering(t);
  const query = '我周六还去部门火锅吗？';
  const before = (await h.turn(query)).replies[0];
  assert.equal(before.date, saturday);
  assert.ok(before.message.includes(before.date));
  assert.equal(before.attendance, 'attending');
  assert.equal(before.eventCancelled, false);
  await h.turn(decline);
  const after = (await h.turn(query)).replies[0];
  assert.equal(after.date, saturday);
  assert.ok(after.message.includes(after.date));
  assert.equal(after.attendance, 'not-attending');
  assert.equal(after.eventCancelled, false);
  const [empty, stale] = (await h.turn('我周日有什么安排？', 2)).replies;
  assert.equal(empty.status, 'not-found');
  assert.equal(stale.status, 'unavailable');
  assert.equal(h.changes().length, 1);
});

for (const text of ['别再提醒我取快递', '不要再提醒我下班取快递。']) {
  test('V07 deny remains private and reports no cancellation: ' + text, async t => {
    const h = await fixture(t, 'reminder', '周五下班提醒我顺路取快递。');
    const state = () => h.rows('SELECT * FROM everyday_reminder_v1');
    const pending = state();
    const result = (await h.turn(text)).replies[0];
    assert.deepEqual(state(), pending);
    assert.ok(!h.rows('SELECT text FROM archive').some(r => r.text === text));
    assert.equal(result.status, 'restate');
    assert.match(result.message, /未取消/u);
    const cancelled = (await h.turn('不用提醒我取快递')).replies[0];
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.date, friday);
    assert.equal((await h.turn('不用提醒我取快递')).replies[0].status, 'not-found');
  });
}

async function gathering(t) {
  const {turn, rows} = await fixture(t, 'attendance', '我这周六要和部门同事一起去吃火锅');
  const events = rows('SELECT * FROM everyday_event_v1');
  assert.equal(events.length, 1);
  assert.equal(events[0].date, saturday);
  assert.equal(events[0].zone, zone);
  function changes() {
    assert.deepEqual(rows('SELECT * FROM everyday_event_v1'), events, 'owner changes must not alter the event');
    return rows(`SELECT a.event, a.status, a.request_source, b.ts AS at FROM everyday_attendance_v1 a
      LEFT JOIN archive b ON b.id = a.source ORDER BY b.ts, a.source`);
  }
  assert.deepEqual(changes(), []);
  const change = (at, status) => ({event: events[0].source, status, request_source: null, at});
  return {turn, changes, change};
}

function updated(attendance) {
  return {status: 'updated', date: saturday, attendance, eventCancelled: false};
}
const receipt = ({status, date, attendance, eventCancelled}) => ({status, date, attendance, eventCancelled});

for (const text of [
  '周六部门火锅我不去了，开玩笑的。',
  '周六部门火锅我不去了。逗你玩的，我照常到。',
  '周六部门聚餐我不参加了——才怪！',
  '周六部门火锅我不去了，刚才说反了，我会到场。',
  '“周六部门火锅我不去了。”这是小林的原话。',
  '同事说：我周六部门聚餐不参加了。',
]) {
  test('V01 no decline: ' + text, async t => {
    const h = await gathering(t);
    const probe = await h.turn(text);
    const before = h.changes();
    const real = await h.turn(decline);
    assert.deepEqual({probe: probe.replies[0].status, before, real: receipt(real.replies[0]), after: h.changes()},
      {probe: 'unavailable', before: [], real: updated('not-attending'), after: [h.change(real.at, 'not-attending')]});
  });
}

for (const text of ['如果周六部门火锅，我还是会参加。', '假如周六部门聚餐，我仍然会出席。']) {
  test('V01 no conditional restoration: ' + text, async t => {
    const h = await gathering(t);
    const real = await h.turn(decline);
    assert.deepEqual(receipt(real.replies[0]), updated('not-attending'));
    const before = [h.change(real.at, 'not-attending')];
    assert.deepEqual(h.changes(), before);
    const probe = await h.turn(text);
    assert.deepEqual({status: probe.replies[0].status, changes: h.changes()}, {status: 'unavailable', changes: before});
  });
}

test('V01 explicit decline and restoration each commit once across retries and repeated turns', async t => {
  const h = await gathering(t);
  const expected = [];
  for (const [text, status] of [[decline, 'not-attending'], [restore, 'attending']]) {
    const {at, replies} = await h.turn(text, 2);
    assert.deepEqual(receipt(replies[0]), updated(status));
    assert.equal(replies[1].status, 'unavailable');
    expected.push(h.change(at, status));
    assert.deepEqual(h.changes(), expected);
    assert.equal((await h.turn(text)).replies[0].status, 'unavailable');
    assert.deepEqual(h.changes(), expected);
  }
});

for (const text of [
  null, // Independent positive control, without any preceding negative turn.
  '刚下班，我正往家走才怪。',
  '我刚下班，正在回家的路上，先去趟医院。',
  '我刚下班，现在坐车回去排练。',
  '我刚下班，正在回家的路上。刚才那是反话。',
  '我刚收工，正在回家路上？想得美，我还在工位。',
  '刚下班，我正在往家走。骗你的，我还在公司。',
  '我刚下班，现在正坐车回去上课。',
  '我刚下班，正往家走，不对，我正往车站走，今晚不回家。',
  '「我刚下班，已经走在回家的路上了。」这是室友发来的消息。',
  '同事说：“我刚下班，正在坐地铁回家。”',
]) {
  test('V02 one claim on real commute: ' + (text ?? 'positive and replay'), async t => {
    const h = await fixture(t, 'reminder', '周五下班提醒我顺路取快递。');
    const state = () => h.rows('SELECT * FROM everyday_reminder_v1');
    const pending = state();
    assert.equal(pending.length, 1);
    assert.deepEqual(pending, [{...pending[0], date: friday, zone, cancelled_by: null, claimed: 0}]);
    const claimed = [{...pending[0], claimed: 1}];
    // Collect the whole sequence before asserting: an early claim loses the later reminder.
    const probe = text ? (await h.turn(text)).replies[0].status : null;
    const before = state();
    const [real, retry] = (await h.turn(commute, 2)).replies;
    const after = state();
    assert.equal(real.date, friday);
    const repeat = (await h.turn(commute)).replies[0];
    assert.deepEqual({probe, before, real: real.status, arrivalVerified: real.arrivalVerified, retry: retry.status,
      after, repeat: repeat.status, final: state()},
    {probe: text ? 'unavailable' : null, before: pending, real: 'remind', arrivalVerified: false, retry: 'unavailable',
      after: claimed, repeat: 'unavailable', final: claimed});
  });
}
