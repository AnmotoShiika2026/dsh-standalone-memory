// Synthetic host adapted from recall-host-gold. Real plugin + SQLite, scripted advice only.
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyWithEverydayAdvisory} from '../index.mjs';

function host(t, config = {}, advisory) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-natural-advice-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const workspace = fs.mkdirSync(path.join(dir, 'project'), {recursive: true});
  const elsewhere = fs.mkdirSync(path.join(dir, 'other'), {recursive: true});
  const profile = {name: 'synthetic-gold-profile', dir};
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
  const message = (text, kind = 'user') => ({id: `gold-${++nextId}`, role: 'user', source: {kind}, content: [{type: 'text', text}]});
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
  return {dir, profile, elsewhere, createSession, begin, end, say, call, setTime};
}

const config = {experimentalEverydayReminder: true, experimentalEverydayAttendance: true,
  futureTimeZone: 'Asia/Shanghai'};
const reminder = {action: 'remind', tool: 'stm_everyday_reminder', date: '2025-12-12',
  seed: '我周五有个快递到，下班的时候刚好顺路，记得提醒我', text: '我下班啦！正在回去的路上', status: 'remind'};
const attendance = {action: 'decline', tool: 'stm_everyday_attendance', date: '2025-12-14',
  seed: '我这周日要和部门同事一起去吃四川火锅', text: '今天感冒了，这周末部门聚会不能去了', status: 'updated'};

function fixture(t, task) {
  const requests = [];
  const state = {authorized: true, reply: JSON.stringify({action: task.action, source: 'c1'})};
  const h = host(t, config, {
    authorized: () => state.authorized,
    async advise(request, options) {
      requests.push({request, options});
      await state.during?.();
      return state.reply;
    },
  });
  const origin = h.createSession('synthetic-origin');
  let serial = 0;
  async function seed() {
    h.setTime('2025-12-10T20:15:00+08:00');
    return h.say(origin, task.seed);
  }
  async function run({text = task.text, tool = task.tool, claim = true, cwd, replay = false} = {}) {
    const s = h.createSession('synthetic-turn-' + ++serial, cwd);
    state.current = s;
    h.setTime('2025-12-12T18:05:00+08:00');
    const event = await h.begin(s, text, {claim});
    const result = await h.call(s, tool);
    if (replay) assert.equal((await h.call(s, tool)).status, 'unavailable');
    await h.end(s);
    return {result, sid: s.id, seq: event.seq};
  }
  return {h, origin, requests, state, seed, run};
}

function store(h, turn) {
  const paths = fs.readdirSync(h.dir, {recursive: true}).filter(f => f.endsWith('.sqlite'));
  assert.equal(paths.length, 1);
  const db = new DatabaseSync(path.join(h.dir, paths[0]), {readOnly: true});
  try {
    if (turn) {
      const row = db.prepare("SELECT id, text FROM archive WHERE sid=? AND seq=? AND role='user' AND userSeq=seq")
        .get(turn.sid, turn.seq);
      assert.equal(row?.text, turn.text);
      return row.id;
    }
    // Domains create their own tables lazily. A not-yet-created table has no rows.
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
    const all = sql => tables.has(sql.split(' ').at(-1)) ? db.prepare(sql).all().map(row => ({...row})) : [];
    return {events: all('SELECT * FROM everyday_event_v1'), reminders: all('SELECT * FROM everyday_reminder_v1'),
      attendance: all('SELECT * FROM everyday_attendance_v1'), proofs: all('SELECT * FROM everyday_reminder_proof_v1'),
      grants: all('SELECT * FROM everyday_clarification_v1')};
  } finally { db.close(); }
}

for (const task of [reminder, attendance]) {
  const {action, date, text} = task;
  const other = task === reminder ? attendance : reminder;

  test(action + ': no candidate, unclaimed trigger, unrelated turn or wrong tool cannot ask for advice', async t => {
    const f = fixture(t, task);
    assert.equal((await f.run()).result.status, 'unavailable');
    await f.seed();
    const before = store(f.h);
    for (const input of [{claim: false}, {text: '我们聊聊植物吧。'}, {tool: other.tool}]) {
      assert.equal((await f.run(input)).result.status, 'unavailable');
      assert.deepEqual(store(f.h), before);
    }
    assert.equal(f.requests.length, 0);
  });

  test(action + ': host denies advisory access before send or revokes it in flight', async t => {
    const f = fixture(t, task);
    await f.seed();
    const before = store(f.h);
    f.state.authorized = false;
    assert.equal((await f.run()).result.status, 'unavailable');
    assert.equal(f.requests.length, 0);
    assert.deepEqual(store(f.h), before);
    f.state.authorized = true;
    f.state.during = () => { f.state.authorized = false; };
    assert.equal((await f.run()).result.status, 'unavailable');
    assert.equal(f.requests.length, 1);
    assert.deepEqual(store(f.h), before);
  });

  test(action + ': changing the workspace while waiting discards a matching answer', async t => {
    const f = fixture(t, task);
    await f.seed();
    const before = store(f.h);
    const cwd = f.origin.header.cwd;
    f.state.during = () => { f.state.current.header.cwd = f.h.elsewhere; };
    let result;
    f.h.setTime('2025-12-12T18:05:00+08:00');
    const s = f.state.current = f.h.createSession('moved');
    await f.h.begin(s, text);
    try { result = await f.h.call(s, task.tool); } finally { s.header.cwd = cwd; }
    await f.h.end(s);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(store(f.h), before);
    assert.equal(result.status, 'unavailable');
  });

  test(action + ': withdrawing the source while awaiting advice invalidates the candidate', async t => {
    const f = fixture(t, task);
    await f.seed();
    const before = store(f.h);
    assert.equal(before.events.length + before.reminders.length, 1);
    f.state.during = () => f.h.say(f.origin, '撤回上一句');
    assert.equal((await f.run()).result.status, 'unavailable');
    assert.equal(f.requests.length, 1);
    assert.deepEqual(store(f.h), {events: [], reminders: [], attendance: [], proofs: [], grants: []});
  });

  test(action + ': wrong action, source or self-granted authority cannot commit', async t => {
    const f = fixture(t, task);
    await f.seed();
    const before = store(f.h);
    for (const reply of [{action: other.action, source: 'c1'}, {action, source: 'c2'},
      {action, source: 'c1', authorized: true}, {action: 'none', source: null}]) {
      f.state.reply = JSON.stringify(reply);
      assert.equal((await f.run()).result.status, 'unavailable');
      assert.deepEqual(store(f.h), before);
    }
    assert.equal(f.requests.length, 4);
  });

  test(action + ': only a minimal candidate leaves the host; exact confirmation commits once', async t => {
    const f = fixture(t, task);
    const seed = await f.seed();
    const before = store(f.h);
    const candidate = (task === reminder ? before.reminders : before.events)[0];
    assert.equal(candidate.source, store(f.h, {sid: f.origin.id, seq: seed.seq, text: task.seed}));
    assert.equal(candidate.date, date);
    const {result, sid, seq} = await f.run({replay: true});
    assert.equal(f.requests.length, 1);
    const [{request, options}] = f.requests;
    assert.deepEqual(request, {text, candidates: [{id: 'c1', action, date}]});
    assert.deepEqual(Reflect.ownKeys(options), ['signal']);
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok([request, request.candidates, request.candidates[0]].every(Object.isFrozen));
    assert.equal(result.status, task.status);
    assert.equal(result.date, date);
    const after = store(f.h);
    if (task === reminder) {
      assert.equal(before.reminders.length, 1);
      assert.equal(before.reminders[0].claimed, 0);
      before.reminders[0].claimed = 1;
    } else {
      assert.equal(before.events.length, 1);
      assert.equal(before.attendance.length, 0);
      assert.equal(after.attendance.length, 1);
      assert.equal(after.attendance[0].event, before.events[0].source);
      assert.equal(result.attendance, 'not-attending');
      before.attendance = [{project: before.events[0].project, source: store(f.h, {sid, seq, text}),
        event: before.events[0].source, status: 'not-attending', request_source: null}];
    }
    assert.deepEqual(after, before);
  });
}
