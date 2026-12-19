// Offline M6: reuse the synthetic bus conventions from recall-host-gold.
// No model. Only dispatch a tool when an actual plugin prompt requests it.
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyWithEverydayAdvisory} from '../index.mjs';

function host(t, config = {}, advisory) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-host-cross-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const workspace = fs.mkdirSync(path.join(dir, 'project'), {recursive: true});
  const elsewhere = fs.mkdirSync(path.join(dir, 'other'), {recursive: true});
  const profile = {name: 'synthetic-cross-profile', dir};
  const hooks = new Map(), tools = new Map(), prompts = new Map(), opens = [];
  const sessions = new Map(), logs = new Map(), warnings = [];
  let time = Date.now(), nextId = 0;
  const persistence = {
    identity: 'synthetic-persistence',
    async stat(id) {
      const s = logs.get(id);
      return s && {header: s.header, formatStatus:'current', revision: String(s.seq)};
    },
    async open(id, access) {
      opens.push(id);
      assert.equal(access, 'read');
      const s = logs.get(id);
      assert.ok(s, 'the host must not open an unknown ID');
      return {id, access, header: s.header, inheritedEventCount: 0,
        read: async (offset, limit) => ({events: s.events.slice(offset, offset + limit)}),
        close: async () => {}};
    },
  };
  const settings = {configure() {}};
  function reload(){hooks.clear();tools.clear();prompts.clear();applyWithEverydayAdvisory({
    effect(setup) { t.after(setup()); },
    sessions,
    get: key => ({settings, profileContext: profile, sessionPersistence: persistence})[key],
    on(name, handler) {
      if (!hooks.has(name)) hooks.set(name, []);
      hooks.get(name).push(handler);
    },
    tools: {register: spec => tools.set(spec.name, spec)},
    systemPrompt: {context: spec => prompts.set(spec.name, spec)},
    logger: {warn: warning => warnings.push(warning)},
  }, {legacyImport: false, ...config}, advisory);}
  reload();
  t.after(() => assert.deepEqual(warnings, [], 'no host hook should fail silently'));

  async function emit(name, ...args) {
    for (const fn of hooks.get(name) ?? []) await fn(...args);
  }
  async function append(s, type, data, extra = {}) {
    const event = {type, data, seq: s.seq++, time: ++time, ...extra};
    s.events.push(event);
    if (event.surfaceOp === 'append') s.surface.nodes.push(event.seq);
    await emit('session/event', s, event);
    return event;
  }
  function createSession(id, cwd = workspace) {
    const events = [];
    const s = {id, header: {id, cwd}, agent: {id}, turn: 0, seq: 0, events,
      surface: {nodes: []}, inheritedEventCount: 0,
      isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length,
      eventAt: n => events[n]};
    sessions.set(id, s);
    logs.set(id, s);
    return s;
  }
  const message = (text, kind = 'user') => ({id: `cross-${++nextId}`, role: 'user', source: {kind}, content: [{type: 'text', text}]});
  const hint = (s, name = 'recall-hint') => prompts.get('standalone-memory:'+name)?.text({scope: s.agent});
  const setTime=iso=>{time=Date.parse(iso);};
  async function begin(s, text, {claim = true, kind = 'user', beforeAppend} = {}) {
    const m = message(text, kind), turn = ++s.turn;
    const admission = {agent: s.agent, turn, messages: [m]};
    if (claim) await emit('agent/inbox/claimed', {agent: s.agent, turn, message: m});
    await append(s, 'turn/start', {turn});
    await emit('agent/pre-step', admission, async () => ({kind: 'enter', messages: [m]}));
    if (beforeAppend) await beforeAppend();
    return append(s, 'user/message', m, {surfaceOp: 'append'});
  }
  const end = s => append(s, 'turn/end', {turn: s.turn, reason: {kind: 'completed'}});
  async function say(s, text, options) {
    const event = await begin(s, text, options);
    await end(s);
    return event;
  }
  async function call(s, name, {args = {}, agent = s.agent} = {}) {
    const tool = tools.get(name);
    assert.ok(tool, `${name} registered`);
    return JSON.parse(await tool.execute(args, {agent, signal: new AbortController().signal}));
  }
  return {dir, warnings, prompts, workspace, elsewhere, sessions, opens, createSession, begin, end, say, call, hint, setTime, reload};
}

const current = 'stm_recall_current', parcel = 'stm_everyday_reminder', event = 'stm_everyday_attendance';
const pref = '我的露营水杯一直喜欢搪瓷。';
const changed = '我的露营水杯现在改为喜欢钛合金。';
const question = '我的露营水杯现在偏好哪种？';
const home = '我刚收工，正走在回家的路上。';
const sunday = '2025-12-14', friday = '2025-12-12';

function journey(t) {
  const h = host(t, {futureTimeZone: 'Asia/Shanghai', experimentalEverydayReminder: true,
    experimentalEverydayAttendance: true});
  const tables = {events: 'event', attendance: 'attendance', reminders: 'reminder',
    proofs: 'reminder_proof', grants: 'clarification'};
  function state() {
    const files = fs.readdirSync(h.dir, {recursive:true}).filter(f => f.endsWith('.sqlite'));
    assert.ok(files.length <= 1);
    const db = files.length && new DatabaseSync(path.join(h.dir, files[0]), {readOnly:true});
    try {
      const result = {};
      for (const [key, suffix] of Object.entries(tables)) {
        const table = 'everyday_' + suffix + '_v1';
        const found = db && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
        result[key] = found ? db.prepare('SELECT * FROM ' + table + ' ORDER BY 1,2').all().map(r => ({...r})) : [];
      }
      return result;
    } finally { if (db) db.close(); }
  }
  let s = h.createSession('synthetic-start');
  h.setTime('2025-12-10T12:00:00+08:00');
  function cold() {
    h.sessions.delete(s.id);
    s = h.createSession('synthetic-next');
    h.setTime(friday + 'T18:10:00+08:00');
  }
  function hints() {
    const sections = [...h.prompts.values()].map(p => p.text({scope:s.agent})).filter(Boolean);
    const routes = [...new Set(sections.flatMap(text => text.match(/stm_(?:everyday|recall)_[a-z_]+/gu) ?? []))];
    return {sections, routes};
  }
  async function step(text) {
    const before = state();
    let pre;
    const append = await h.begin(s, text, {beforeAppend: () => { pre = hints(); }});
    const post = hints();
    const atAppend = state();
    // Never fill a missing route from the expected answer. Conflicting routes
    // are an observation, not permission to try several actions.
    const reply = post.routes.length === 1 ? await h.call(s, post.routes[0]) : undefined;
    await h.end(s);
    assert.deepEqual(hints().routes, [], 'turn-end route leak');
    return {text, sid:s.id, seq:append.seq, before, atAppend, pre, post, reply, after:state()};
  }
  function mutateArchive(fn) {
    const files = fs.readdirSync(h.dir, {recursive:true}).filter(f => f.endsWith('.sqlite'));
    assert.equal(files.length, 1);
    const db = new DatabaseSync(path.join(h.dir, files[0]));
    try { fn(db); } finally { db.close(); }
  }
  return {warnings:h.warnings, step, cold, state, mutateArchive};
}

for (const fault of ['missing table', 'digest mismatch', 'delete archive']) {
  test('cold archive exclusion: ' + fault, async t => {
    const h = journey(t), prior = await seed(h);
    h.cold();
    h.mutateArchive(db => {
      const count = () => db.prepare('SELECT count(*) n FROM archive_non_source_v1').get().n;
      assert.ok(count() > 0);
      assert.equal(db.prepare('SELECT count(*) n FROM archive_non_source_v1 x LEFT JOIN archive a ON a.id=x.id AND a.digest=x.digest WHERE a.id IS NULL').get().n, 0);
      if (fault === 'missing table') db.exec('DROP TRIGGER archive_non_source_clean; DROP TABLE archive_non_source_v1');
      if (fault === 'digest mismatch') db.prepare('UPDATE archive_non_source_v1 SET digest=?').run('0'.repeat(64));
      if (fault === 'delete archive') {
        db.exec('DELETE FROM archive WHERE id IN (SELECT id FROM archive_non_source_v1)');
        assert.equal(count(), 0);
      }
    });
    const turn = await h.step(question);
    if (fault === 'delete archive') return evidence(turn, prior, '搪瓷');
    if (fault === 'missing table') {
      // The broken database must stay blocked, not be silently reinitialized.
      assert.deepEqual(h.warnings.splice(0).sort(), [
        'standalone-memory: automatic recall unavailable; continuing without memory',
        'standalone-memory: automatic capture unavailable; continuing without memory',
        'standalone-memory: archive unavailable; no content returned',
        'standalone-memory: automatic maintenance unavailable; continuing without memory',
      ].sort());
      h.mutateArchive(db=>assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='archive_non_source_v1'").get(),undefined));
    }
    unchanged(turn);
    assert.deepEqual(turn.post.routes, []);
    assert.equal(turn.reply, undefined);
  });
}

async function seed(h) {
  const prior = await h.step(pref);
  const reminder = await h.step('星期五下班后提醒我拿包裹。');
  const plan = await h.step('我这周日要和部门同事一起去吃火锅。');
  assert.equal(reminder.after.reminders.length, 1);
  assert.equal(reminder.after.reminders[0].date, friday);
  assert.equal(reminder.after.reminders[0].claimed, 0);
  assert.equal(plan.after.events.length, 1);
  assert.equal(plan.after.events[0].date, sunday);
  assert.deepEqual(plan.after.reminders, reminder.after.reminders);
  assert.deepEqual(plan.after.attendance, []);
  assert.deepEqual(plan.after.grants, []);
  return prior;
}

function unchanged(turn) {
  assert.deepEqual(turn.atAppend, turn.before, 'no action on append');
  assert.deepEqual(turn.after, turn.before, 'no changes to either business domain');
}
function evidence(turn, source, value) {
  unchanged(turn);
  assert.deepEqual(turn.post.routes, [current], 'current preference route');
  assert.equal(turn.reply.length, 1, 'one relevant quote only');
  const [hit] = turn.reply;
  assert.equal(hit.type, 'preference');
  assert.equal(hit.summary, source.text);
  assert.deepEqual(hit.source, {kind:'host-user-quote', sessionId:source.sid, seq:source.seq,
    block:0, utf16Offset:0, utf16Length:source.text.length});
  assert.equal(hit.currentValue, value);
}

for (const text of ['我的露营水杯现在喜欢什么？', question, '我现在更喜欢什么样的露营水杯？', '露营水杯我现在更喜欢哪一种？']) {
  test('cold paraphrase with two unrelated plans: ' + text, async t => {
    const h = journey(t), prior = await seed(h);
    h.cold();
    evidence(await h.step(text), prior, '搪瓷');
  });
}

test('preference alone, same paraphrase without either action seed', async t => {
  const h = journey(t);
  const prior = await h.step(pref);
  h.cold();
  evidence(await h.step(question), prior, '搪瓷');
});

test('preference alone, hidden original, same workspace control', async t => {
  const h = journey(t);
  const prior = await h.step(pref);
  h.cold();
  evidence(await h.step('我的露营水杯现在喜欢什么？'), prior, '搪瓷');
});

test('parcel and attendance actions remain independent of a preference miss', async t => {
  const h = journey(t);
  await seed(h);
  h.cold();
  unchanged(await h.step('我的野餐垫现在偏好哪种？'));
  const claim = await h.step(home);
  assert.deepEqual(claim.post.routes, [parcel]);
  assert.equal(claim.reply.status, 'remind');
  assert.equal(claim.reply.date, friday);
  assert.deepEqual(claim.after, {...claim.before, reminders:[{...claim.before.reminders[0], claimed:1}]});
  const update = await h.step('周日部门火锅我不去了。');
  assert.deepEqual(update.post.routes, [event]);
  assert.equal(update.reply.status, 'updated');
  assert.equal(update.reply.date, sunday);
  assert.equal(update.reply.eventCancelled, false);
  assert.equal(update.after.attendance.length, 1);
  const [edit] = update.after.attendance;
  assert.equal(edit.status, 'not-attending');
  assert.equal(edit.event, claim.after.events[0].source);
  assert.deepEqual(update.after, {...claim.after, attendance:[edit]});
  unchanged(await h.step(home));
});

test('updated preference between parcel and attendance actions', async t => {
  const h = journey(t);
  await seed(h);
  const latest = await h.step(changed);
  unchanged(latest);
  h.cold();
  evidence(await h.step(question), latest, '钛合金');
  const claim = await h.step(home);
  assert.deepEqual(claim.pre.routes, [parcel]);
  assert.deepEqual(claim.post.routes, [parcel]);
  assert.deepEqual(claim.before, claim.atAppend);
  assert.equal(claim.reply.status, 'remind');
  assert.equal(claim.reply.date, friday);
  assert.equal(claim.reply.arrivalVerified, false);
  assert.deepEqual(claim.after, {...claim.before, reminders:[{...claim.before.reminders[0], claimed:1}]});
  const query = await h.step('我周日有什么安排来着？');
  unchanged(query);
  assert.deepEqual(query.post.routes, [event]);
  assert.equal(query.reply.attendance, 'attending');
  assert.equal(query.reply.eventCancelled, false);
  assert.equal(query.reply.date, sunday);
  unchanged(await h.step(home));
});

test('attendance clarification survives a preference question, not a bare nonadjacent reply', async t => {
  const h = journey(t), prior = await seed(h);
  await h.step('我这周六要和部门同事一起去吃火锅。');
  h.cold();
  const ask = await h.step('这周末部门聚会我不去了。');
  assert.deepEqual(ask.post.routes, [event]);
  assert.deepEqual(ask.reply, {status:'clarify', choices:['2025-12-13', sunday]});
  assert.equal(ask.after.grants.length, 1);
  assert.deepEqual(ask.after, {...ask.before, grants:ask.after.grants});
  evidence(await h.step(question), prior, '搪瓷');
  unchanged(await h.step('星期天那场。'));
  const update = await h.step('之前我说不去的部门聚餐，是星期天那顿。');
  assert.deepEqual(update.post.routes, [event]);
  assert.equal(update.reply.status, 'updated');
  assert.equal(update.reply.date, sunday);
  assert.equal(update.reply.eventCancelled, false);
  assert.equal(update.after.attendance.length, 1);
  const [edit] = update.after.attendance;
  assert.equal(edit.status, 'not-attending');
  assert.equal(edit.event, ask.before.events.find(e => e.date === sunday).source);
  assert.equal(edit.request_source, ask.after.grants[0].source);
  assert.deepEqual(update.after, {...ask.before, attendance:[edit]});
});

for (const [name, text] of [
  ['unrelated property', '我的露营水壶现在偏好哪种？'],
  ['third-party commute', '同事刚下班，正在坐车回家。'],
  ['quoted decline', '同事说：“我周日部门聚餐不参加了。”'],
  ['refused preference lookup', '别查以前的记忆，我的露营水杯现在喜欢什么？'],
  ['refused commute', '我刚下班，正在回家路上，别查以前的记忆。'],
  ['refused event query', '别查以前的记忆，我周日有什么安排？'],
]) {
  test('no cross-domain recall or action: ' + name, async t => {
    const h = journey(t);
    await seed(h);
    h.cold();
    const turn = await h.step(text);
    unchanged(turn);
    assert.deepEqual(turn.pre.routes, []);
    assert.deepEqual(turn.post.routes, []);
    assert.equal(turn.reply, undefined);
  });
}

test('denial does not revive superseded evidence in a mixed workspace', async t => {
  const h = journey(t);
  await seed(h);
  await h.step('我的露营水杯现在真的不喜欢搪瓷了。');
  h.cold();
  const turn = await h.step(question);
  unchanged(turn);
  assert.deepEqual(turn.post.routes, []);
  assert.equal(turn.reply, undefined);
});

test('empty workspace: generic commute hint cannot imply a claim', async t => {
  const h = journey(t);
  h.cold();
  const turn = await h.step(home);
  unchanged(turn);
  assert.deepEqual(turn.pre.routes, [parcel]);
  assert.deepEqual(turn.post.routes, []);
  assert.equal(turn.reply, undefined);
});
