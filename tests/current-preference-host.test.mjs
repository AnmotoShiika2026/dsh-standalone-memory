// Offline synthetic DSH events; real plugin entry, storage and registered tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {apply} from '../index.mjs';

const A = '我的观星手套一直喜欢绒布。';
const NOT_A = '我的观星手套现在不喜欢绒布了。';
const B = '我的观星手套现在改为喜欢软革。';
const ASK = '我的观星手套现在喜欢哪种？';
const CURRENT = 'stm_recall_current';

function fixture(t, config = {}, start = Date.now()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-current-pref-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const cwd = fs.mkdirSync(path.join(dir, 'project'), {recursive: true});
  const events = [], id = 'synthetic-pref';
  const s = {id, header: {id, cwd}, agent: {id}, turn: 0, seq: 0, events,
    inheritedEventCount: 0, surface: {nodes: []}, eventAt: n => events[n],
    isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length};
  const services = {profileContext: {name: 'synthetic', dir}, settings: {configure() {}},
    sessionPersistence: {identity: 'synthetic-pref-log',
      async stat(key) {
        assert.equal(key, id);
        return {header: s.header, formatStatus:'current', revision: String(s.seq)};
      },
      async open(key, access) {
        assert.equal(key, id);
        assert.equal(access, 'read');
        return {id, access, header: s.header, inheritedEventCount: 0,
          read: async (offset, limit) => ({events: events.slice(offset, offset + limit)}),
          close: async () => {}};
      }}};
  const hooks = new Map(), tools = new Map(), warnings = [];
  function reload() {
    hooks.clear();
    tools.clear();
    apply({sessions: new Map([[id, s]]), get: key => services[key],
      effect(setup) { t.after(setup()); },
      on(name, fn) {
        if (!hooks.has(name)) hooks.set(name, []);
        hooks.get(name).push(fn);
      },
      tools: {register: spec => tools.set(spec.name, spec)},
      systemPrompt: {context() {}}, logger: {warn: message => warnings.push(message)},
    }, {legacyImport: false, ...config});
  }
  reload();
  t.after(() => assert.deepEqual(warnings, []));
  let clock = start;
  async function emit(name, ...args) {
    for (const fn of hooks.get(name) ?? []) await fn(...args);
  }
  async function append(type, data, extra) {
    const event = {type, data, seq: s.seq++, time: ++clock, ...extra};
    events.push(event);
    if (event.surfaceOp === 'append') s.surface.nodes.push(event.seq);
    await emit('session/event', s, event);
    return event;
  }
  async function say(text, {claim = true, during} = {}) {
    // Earlier native events still exist, but aren't already in the visible prompt.
    s.surface.nodes.length = 0;
    const turn = ++s.turn, agent = s.agent;
    const message = {id: 'pref-' + turn, role: 'user', source: {kind: 'user'}, content: [{type: 'text', text}]};
    if (claim) await emit('agent/inbox/claimed', {agent, turn, message});
    await append('turn/start', {turn});
    const messages = [message];
    await emit('agent/pre-step', {agent, turn, messages}, async () => ({kind: 'enter', messages}));
    const event = await append('user/message', message, {surfaceOp: 'append'});
    const result = during ? await during() : event;
    await append('turn/end', {turn, reason: {kind: 'completed'}});
    return result;
  }
  async function call(name = CURRENT, agent = s.agent) {
    assert.ok(tools.has(name), name);
    return JSON.parse(await tools.get(name).execute({}, {agent, signal: new AbortController().signal}));
  }
  const ask = (text = ASK) => say(text, {during: () => call()});
  return {dir, s, say, ask, call, reload, append};
}

function source(s, e) {
  return {kind: 'host-user-quote', sessionId: s.id, seq: e.seq, block: 0,
    utf16Offset: 0, utf16Length: e.data.content[0].text.length};
}

function current(rows, s, e, value) {
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, 'preference');
  assert.equal(rows[0].currentValue, value);
  assert.equal(rows[0].summary, e.data.content[0].text);
  assert.deepEqual(rows[0].source, source(s, e));
}

test('a derived human event invalidates a previously admitted recall frame', async t => {
  const h = fixture(t);
  const original = await h.say(A);
  current(await h.ask(), h.s, original, '绒布');
  const result = await h.say(ASK, {during: async () => {
    await h.append('user/message', {id:'ambiguous',role:'user',source:{kind:'user'},content:[]},
      {surfaceOp:'append',sourceEventSeqs:[original.seq]});
    return h.call();
  }});
  assert.deepEqual(result, []);
});

test('MEM01: a later denial is not permission to answer with the previous preference', async t => {
  const h = fixture(t);
  const original = await h.say(A);
  current(await h.ask(), h.s, original, '绒布');
  await h.say(NOT_A);
  assert.deepEqual(await h.ask(), []);
});

function databasePath(h) {
  const files = fs.readdirSync(h.dir, {recursive: true}).filter(f => f.endsWith('.sqlite'));
  assert.equal(files.length, 1, 'one synthetic workspace DB');
  return path.join(h.dir, files[0]);
}

function inspect(h, read) {
  const db = new DatabaseSync(databasePath(h), {readOnly: true});
  try { return read(db); } finally { db.close(); }
}

function archive(h) {
  return inspect(h, db => db.prepare('SELECT text FROM archive ORDER BY seq').all().map(r => r.text));
}

function history(h, literal) {
  return h.say('只看本次会话，查找含有“' + literal + '”的原话。', {during: () => h.call('stm_history')});
}

test('denial survives plugin re-registration without destroying the original history', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  await h.say(NOT_A);
  h.reload();
  assert.deepEqual(archive(h), [A, NOT_A]);
  const result = await history(h, '一直喜欢绒布');
  assert.equal(result.status, 'found');
  assert.deepEqual(result.results.map(({text, source}) => ({text, source})), [{text: A, source: source(h.s, first)}]);
  assert.deepEqual(await h.ask(), []);
});

test('A to B directly replaces the value without replacing historical evidence', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  const next = await h.say(B);
  current(await h.ask(), h.s, next, '软革');
  const old = await history(h, '绒布');
  assert.equal(old.status, 'found');
  assert.deepEqual(old.results, [{text: A, source: source(h.s, first), state: 'superseded'}]);
});

test('an unclaimed native assertion alone is not evidence for an authorized query', async t => {
  const h = fixture(t);
  await h.say(A, {claim: false});
  h.reload();
  assert.deepEqual(await h.ask(), []);
  const permitted = await h.say(B);
  current(await h.ask(), h.s, permitted, '软革');
});

test('explicit replacement after denial returns only B with its own quotation', async t => {
  const h = fixture(t);
  await h.say(A);
  await h.say(NOT_A);
  const next = await h.say(B);
  h.reload();
  current(await h.ask(), h.s, next, '软革');
});

test('two incompatible assertions are not a replacement; an unknown topic also abstains', async t => {
  const h = fixture(t);
  await h.say(A);
  await h.say('我的观星手套一直喜欢软革。');
  assert.deepEqual(await h.ask(), []);
  assert.deepEqual(await h.ask('我的徒步背包现在喜欢哪款？'), []);
});

test('no claim, wrong agent or replay cannot use the owner frame', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  await h.say(NOT_A, {claim: false});
  assert.deepEqual(await h.say(ASK, {claim: false, during: () => h.call()}), []);
  await h.say(ASK, {during: async () => {
    assert.deepEqual(await h.call(CURRENT, {id: h.s.id}), []);
    current(await h.call(), h.s, first, '绒布');
    assert.deepEqual(await h.call(), []);
  }});
});

test('refused statements neither persist nor change a permitted preference', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  for (const text of [NOT_A, B]) await h.say('这句话不要归档，也不要记住。' + text);
  h.reload();
  assert.deepEqual(archive(h), [A]);
  assert.deepEqual(inspect(h, db => db.prepare('SELECT summary FROM mem').all().map(r => r.summary)), [A]);
  current(await h.ask(), h.s, first, '绒布');
  assert.deepEqual((await history(h, '软革')).results, []);
});

test('withdrawing A removes its recall and history even with native events still present', async t => {
  const h = fixture(t);
  await h.say(A);
  assert.deepEqual(archive(h), [A]);
  await h.say('撤回上一句');
  h.reload();
  assert.deepEqual(archive(h), []);
  assert.deepEqual(await h.ask(), []);
  assert.deepEqual((await history(h, '绒布')).results, []);
});

test('withdrawing the denial leaves the original intact', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  await h.say(NOT_A);
  assert.deepEqual(archive(h), [A, NOT_A]);
  await h.say('撤回上一句');
  h.reload();
  assert.deepEqual(archive(h), [A]);
  current(await h.ask(), h.s, first, '绒布');
});

test('another speaker, a conditional exception and a past dislike do not override self now', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  for (const text of ['我朋友的观星手套现在不喜欢绒布了。', '如果下雨，我的观星手套就不喜欢绒布。',
    '我的观星手套以前不喜欢绒布。', '我的滑雪手套现在不喜欢绒布了。']) {
    await h.say(text);
    current(await h.ask(), h.s, first, '绒布');
  }
  assert.deepEqual(await h.ask('我朋友的观星手套现在喜欢哪种？'), []);
});

// Faults are confined to this fixture's disposable DB or in-memory native log.
function changeOne(h, sql, ...params) {
  const db = new DatabaseSync(databasePath(h));
  try { assert.equal(db.prepare(sql).run(...params).changes, 1); } finally { db.close(); }
}

test('legacy: an archived denial missing its permit cannot silently revive A', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  const denial = await h.say(NOT_A);
  changeOne(h, 'DELETE FROM history_permit_v2 WHERE sid=? AND seq=?', h.s.id, denial.seq);
  h.reload();
  const permits = () => inspect(h, db => db.prepare(
    'SELECT seq FROM history_permit_v2 WHERE sid=? AND seq<=? ORDER BY seq'
  ).all(h.s.id, denial.seq).map(r => r.seq));
  assert.deepEqual(archive(h), [A, NOT_A]);
  assert.deepEqual(permits(), [first.seq]);
  const rows = await h.ask();
  assert.deepEqual(permits(), [first.seq], 'recall must not grant the missing permit');
  assert.deepEqual(rows, []);
});

test('legacy: altered denial text with the original digest is not a clean history', async t => {
  const h = fixture(t);
  await h.say(A);
  const denial = await h.say(NOT_A);
  const changed = NOT_A.replace('绒布', '软革');
  changeOne(h, 'UPDATE archive SET text=? WHERE sid=? AND seq=? AND text=?', changed, h.s.id, denial.seq, NOT_A);
  h.reload();
  assert.deepEqual(archive(h), [A, changed]);
  assert.equal(h.s.eventAt(denial.seq).data.content[0].text, NOT_A);
  assert.deepEqual(await h.ask(), []);
});

test('hot native contradiction cannot fall back to an otherwise valid affirmative archive', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  current(await h.ask(), h.s, first, '绒布');
  const block = h.s.eventAt(first.seq).data.content[0];
  block.text = NOT_A;
  assert.deepEqual(archive(h), [A, ASK]);
  assert.deepEqual(await h.ask(), []);
  block.text = A;
  current(await h.ask(), h.s, first, '绒布');
});

test('withdraw B after A to B: restore only A with the original source', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  await h.say(B);
  assert.deepEqual(archive(h), [A, B]);
  await h.say('撤回上一句');
  h.reload();
  assert.deepEqual(archive(h), [A]);
  current(await h.ask(), h.s, first, '绒布');
  assert.deepEqual((await history(h, '软革')).results, []);
});

test('repeat A: identical confirmations still have one traceable current value', async t => {
  const h = fixture(t);
  const first = await h.say(A);
  const repeated = await h.say(A);
  h.reload();
  assert.deepEqual(archive(h), [A, A]);
  const rows = await h.ask();
  // With no intervening denial either exact source is valid under deduplication.
  current(rows, h.s, rows[0]?.source?.seq === first.seq ? first : repeated, '绒布');
});

test('reconfirm A after denial: only the new affirmative source proves the value', async t => {
  const h = fixture(t);
  await h.say(A);
  await h.say(NOT_A);
  assert.deepEqual(await h.ask(), []);
  const confirmed = await h.say(A);
  h.reload();
  assert.deepEqual(archive(h), [A, NOT_A, ASK, A]);
  current(await h.ask(), h.s, confirmed, '绒布');
});

test('with action capture enabled, preference turns never duplicate or mutate actions', async t => {
  const h = fixture(t, {experimentalEverydayReminder: true, experimentalEverydayAttendance: true,
    futureTimeZone: 'Asia/Shanghai'}, Date.parse('2026-12-09T20:15:00+08:00'));
  await h.say('我周五有个快递到，下班的时候刚好顺路，记得提醒我');
  await h.say('我这周日要和部门同事一起去吃四川火锅');
  const snapshot = () => inspect(h, db => Object.fromEntries(['everyday_event_v1', 'everyday_attendance_v1',
    'everyday_reminder_v1', 'everyday_reminder_proof_v1', 'everyday_clarification_v1'].map(name =>
    [name, db.prepare('SELECT * FROM ' + name).all()])));
  const before = snapshot();
  assert.equal(before.everyday_event_v1.length, 1);
  assert.equal(before.everyday_reminder_v1.length, 1);
  for (const text of [A, NOT_A, B]) {
    await h.say(text);
    assert.deepEqual(snapshot(), before);
    await h.ask();
    assert.deepEqual(snapshot(), before);
  }
});
