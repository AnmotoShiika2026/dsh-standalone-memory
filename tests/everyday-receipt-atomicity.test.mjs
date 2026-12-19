// docs/everyday-multiturn-contract.md: synthetic sessions and persistence,
// real registration, archive, callbacks, and SQLite. No model or live profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../core.cjs';
import {ClarificationStore} from '../modules/everyday/everyday-clarification-store.cjs';
import {apply} from '../index.mjs';

const zone = 'Asia/Shanghai';
const cases = [
  {
    domain: 'attendance', action: 'decline', dates: ['2025-12-13', '2025-12-14'],
    seeds: ['我这周六要和部门同事一起去吃火锅', '我这周日要和部门同事一起去吃火锅'],
    request: '这周末部门聚会我不去了。', short: '周日那场。', explicit: '刚才说不参加的部门火锅，指的是周日那场。',
    paraphrase: '之前我说不去的部门聚餐，是星期天那顿。', otherNoun: '周日的部门聚餐。',
  },
  {
    domain: 'reminder', action: 'cancel', dates: ['2025-12-11', '2025-12-12'],
    seeds: ['周四下班提醒我顺路取快递。', '周五下班提醒我顺路取快递。'],
    request: '不用提醒我取快递。', short: '周五那条。', explicit: '刚才说要取消的取件提醒，指的是周五那条。',
    paraphrase: '之前我说要撤掉的拿快递提醒，是星期五那条。', otherNoun: '星期五的拿快递提醒。',
  },
];

function host(t, domain) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-atomicity-'));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const cwd = fs.mkdirSync(path.join(dir, 'workspace'), {recursive: true});
  const sessions = new Map(), logs = new Map(), hooks = new Map(), tools = new Map();
  const warnings = [], opens = [];
  t.after(() => assert.deepEqual(warnings, [], 'unexpected callback warning'));
  const profileContext = {name: 'synthetic-atomicity', dir};
  const sessionPersistence = {
    identity: 'synthetic-atomicity-log',
    async stat(id) {
      const s = logs.get(id);
      if (s) return {header: s.header, formatStatus:'current', revision: String(s.seq)};
    },
    async open(id, access) {
      const s = logs.get(id);
      assert.ok(s);
      assert.equal(access, 'read');
      opens.push(id);
      return {id, access, header: s.header, inheritedEventCount: 0,
        read: async (offset, limit) => ({events: s.events.slice(offset, offset + limit)}), close: async () => {}};
    },
  };
  const toolName = 'stm_everyday_' + domain;
  function register(enabled) {
    hooks.clear();
    tools.clear();
    apply({sessions,
      effect(setup) { t.after(setup()); },
      get: name => ({profileContext, sessionPersistence, settings: {configure() {}}})[name],
      on(name, fn) {
        if (!hooks.has(name)) hooks.set(name, []);
        hooks.get(name).push(fn);
      },
      tools: {register: spec => tools.set(spec.name, spec)},
      systemPrompt: {context() {}},
      logger: {warn: warning => warnings.push(warning)},
    }, {legacyImport: false, futureTimeZone: zone,
      experimentalEverydayAttendance: enabled && domain === 'attendance',
      experimentalEverydayReminder: enabled && domain === 'reminder'});
    assert.equal(tools.has(toolName), enabled, 'check actual registration on each reload');
  }
  function activate(id) {
    sessions.clear(); // Only the active session is warm; proofs for peers require persistence.
    const events = [];
    const s = logs.get(id) ?? {id, header: {id, cwd}, agent: {id}, seq: 0, turn: 0, events,
      surface: {nodes: []}, inheritedEventCount: 0, eventAt: n => events[n],
      isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length};
    sessions.set(id, s);
    logs.set(id, s);
  }
  register(true);
  activate('owner-a');
  let time = Date.parse('2025-12-10T14:00:00+08:00');
  async function emit(name, ...args) {
    for (const fn of hooks.get(name) ?? []) await fn(...args);
  }
  async function turn(text, execute = true, signal = new AbortController().signal) {
    const [s] = sessions.values();
    const agent = s.agent, turn = ++s.turn;
    const message = {id: s.id + '-' + turn, role: 'user', source: {kind: 'user'}, content: [{type: 'text', text}]};
    async function append(type, data, extra = {}) {
      const e = {type, data, seq: s.seq++, time: ++time, ...extra};
      s.events.push(e);
      if (e.surfaceOp === 'append') s.surface.nodes.push(e.seq);
      await emit('session/event', s, e);
      return e.seq;
    }
    await emit('agent/inbox/claimed', {agent, turn, message});
    await append('turn/start', {turn});
    await emit('agent/pre-step', {agent, turn, messages: [message]}, async () => ({kind: 'enter', messages: [message]}));
    const seq = await append('user/message', message, {surfaceOp: 'append'});
    const reply = execute ? JSON.parse(await tools.get(toolName).execute({}, {agent, signal})) : null;
    await append('turn/end', {turn, reason: {kind: 'completed'}});
    return {sid: s.id, seq, reply};
  }
  function databasePath() {
    const files = fs.readdirSync(dir, {recursive: true}).filter(name => name.endsWith('.sqlite'));
    assert.equal(files.length, 1);
    return path.join(dir, files[0]);
  }
  function database(readOnly) {
    return new DatabaseSync(databasePath(), {readOnly});
  }
  function replaceDatabase() {
    // No live handles at this boundary. Checkpoint before copying, not afterwards.
    inject('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = databasePath(), copy = file + '.replacement';
    assert.ok(!fs.existsSync(file + '-wal') || fs.statSync(file + '-wal').size === 0);
    const original = fs.statSync(file, {bigint: true});
    const bytes = fs.readFileSync(file);
    fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
    fs.renameSync(copy, file);
    assert.notEqual(fs.statSync(file, {bigint: true}).ino, original.ino, 'different file at identical path');
    assert.ok(fs.readFileSync(file).equals(bytes), 'database bytes must be identical');
  }
  function inject(sql) {
    const db = database(false);
    try { db.exec(sql); } finally { db.close(); }
  }
  function rows(sql, ...args) {
    const db = database(true);
    try { return db.prepare(sql).all(...args).map(row => ({...row})); }
    finally { db.close(); }
  }
  function restart() {
    const [prior] = sessions.values();
    const {id, seq, turn, events, surface} = prior;
    logs.delete(id);
    register(true);
    activate(id);
    const fresh = sessions.get(id);
    fresh.events.push(...structuredClone(events));
    Object.assign(fresh, {seq, turn, surface: structuredClone(surface)});
    assert.notEqual(fresh, prior);
  }
  return {turn, rows, inject, restart, replaceDatabase, reload: () => register(true)};
}

async function pending(t, c, {restored = false} = {}) {
  const h = host(t, c.domain);
  const {rows, turn} = h;
  const attendance = c.domain === 'attendance';
  const grants = () => rows('SELECT * FROM everyday_clarification_v1');
  const state = () => attendance ? {
    targets: rows('SELECT * FROM everyday_event_v1 ORDER BY date'),
    changes: rows('SELECT event, status, source, request_source FROM everyday_attendance_v1 ORDER BY source'),
  } : {
    targets: rows('SELECT * FROM everyday_reminder_v1 ORDER BY date'),
    changes: rows('SELECT effect, prior, kind FROM everyday_reminder_proof_v1'),
  };
  function source({sid, seq}) {
    const original = rows("SELECT id FROM archive WHERE sid=? AND seq=? AND role='user'", sid, seq);
    assert.equal(original.length, 1);
    return original[0].id;
  }
  const ids = [];
  for (const text of c.seeds) ids.push(source(await turn(text, false)));
  if (restored) {
    for (const text of ['周六部门火锅我不去了。', '周六部门火锅，我还是会参加。']) {
      const {reply} = await turn(text);
      assert.equal(reply.status, 'updated');
      assert.equal(reply.date, c.dates[0]);
    }
  }
  const initial = state();
  assert.deepEqual(initial.targets.map(x => x.source), ids);
  assert.deepEqual(initial.targets.map(x => x.date), c.dates);
  if (restored) {
    assert.deepEqual(initial.changes.map(x => x.status).sort(), ['attending', 'not-attending']);
    assert.ok(initial.changes.every(x => x.event === ids[0]));
  } else assert.deepEqual(initial.changes, []);
  if (!attendance) for (const x of initial.targets) {
    assert.equal(x.claimed, 0);
    assert.equal(x.cancelled_by, null);
  }
  const request = await turn(c.request);
  assert.deepEqual(request.reply, {status: 'clarify', choices: c.dates});
  const prior = source(request);
  const saved = grants();
  assert.equal(saved.length, 1);
  const [grant] = saved;
  assert.equal(grant.source, prior);
  assert.equal(grant.domain, c.domain);
  assert.equal(grant.action, c.action);
  assert.equal(grant.zone, zone);
  const legacyChoices = c.dates.map((date, i) => ({date, proofs: [ids[i]]}));
  assert.deepEqual(state(), initial, 'clarifying is not committing');
  function committed(result) {
    const effect = source(result);
    const expected = attendance ? {
      targets: initial.targets,
      changes: [{event: ids[1], status: 'not-attending', source: effect, request_source: prior}],
    } : {
      targets: [initial.targets[0], {...initial.targets[1], cancelled_by: effect}],
      changes: [{effect, prior, kind: 'cancel'}],
    };
    assert.deepEqual(state(), expected, 'selected target, effect and request proof must commit together');
    assert.deepEqual(grants(), [], 'consume exactly the request that was answered');
    const {status, date, eventCancelled, attendance: owner} = result.reply;
    assert.deepEqual([status, date, eventCancelled, owner], attendance
      ? ['updated', c.dates[1], false, 'not-attending']
      : ['cancelled', c.dates[1], undefined, undefined]);
  }
  return {...h, grants, state, initial, saved, committed, legacyChoices};
}

for (const c of cases) {
  const method = c.domain === 'attendance' ? 'everydayAttendance' : 'everydayReminder';
  const success = c.domain === 'attendance' ? 'updated' : 'cancelled';

  async function blocked(h, before) {
    const {reply} = await h.turn(c.short);
    assert.deepEqual({status: reply.status, ...h.state()}, {status: 'unavailable', ...before});
  }

  test(c.domain + ': persistence / regular restart preserves and consumes grant once', async t => {
    const h = await pending(t, c);
    h.restart();
    assert.deepEqual(h.grants(), h.saved);
    h.committed(await h.turn(c.short));
    await blocked(h, h.state());
  });

  test(c.domain + ': persistence / byte-identical replacement at same path is a new database', async t => {
    const h = await pending(t, c);
    h.replaceDatabase();
    h.restart();
    assert.deepEqual(h.state(), h.initial);
    await blocked(h, h.initial);
  });

  test(c.domain + ': persistence / unselected candidate prestate changed', async t => {
    const attendance = c.domain === 'attendance';
    const h = await pending(t, c, {restored: attendance});
    // Keep all archive IDs, dates and the selected (second) candidate identical.
    if (attendance) h.inject("UPDATE everyday_attendance_v1 SET status='not-attending' WHERE status='attending'");
    else h.inject("UPDATE everyday_reminder_v1 SET claimed=1 WHERE date='2025-12-11'");
    const before = h.state();
    const expected = structuredClone(h.initial);
    if (attendance) expected.changes.find(x => x.status === 'attending').status = 'not-attending';
    else expected.targets[0].claimed = 1;
    assert.deepEqual(before, expected);
    assert.deepEqual(h.grants(), h.saved);
    await blocked(h, before);
  });

  test(c.domain + ': persistence / legacy choices missing only prestate', async t => {
    const h = await pending(t, c);
    // Keep current generation, database, request, window and proofs. No schema downgrade.
    const choices = JSON.stringify(h.legacyChoices);
    h.inject("UPDATE everyday_clarification_v1 SET choices='" + choices.replaceAll("'", "''") + "'");
    assert.deepEqual(h.grants(), [{...h.saved[0], choices}]);
    assert.deepEqual(h.state(), h.initial);
    await blocked(h, h.initial);
  });
  test(c.domain + ': direct change survives abort after SQLite commit with its receipt', async t => {
    const h = host(t, c.domain);
    const attendance = c.domain === 'attendance';
    await h.turn(c.seeds[0], false);
    const effects = () => h.rows(attendance
      ? "SELECT source FROM everyday_attendance_v1 WHERE status='not-attending' AND request_source IS NULL"
      : 'SELECT cancelled_by AS source FROM everyday_reminder_v1 WHERE cancelled_by IS NOT NULL AND claimed=0');
    assert.deepEqual(effects(), []);
    const original = Store.prototype[method];
    const abort = new AbortController();
    t.mock.method(Store.prototype, method, function (...args) {
      const value = original.apply(this, args);
      if (effects().length === 1) abort.abort();
      return value;
    });
    const text = attendance ? '周六部门火锅我不去了。' : '不用提醒我取快递。';
    const {sid, seq, reply} = await h.turn(text, true, abort.signal);
    assert.ok(abort.signal.aborted, 'direct commit not observed');
    const source = h.rows('SELECT id AS source FROM archive WHERE sid=? AND seq=? AND text=?', sid, seq, text);
    assert.equal(source.length, 1);
    assert.deepEqual(effects(), source);
    assert.deepEqual([reply.status, reply.date], [success, c.dates[0]]);
    if (attendance) assert.deepEqual([reply.attendance, reply.eventCancelled], ['not-attending', false]);
  });

  test(c.domain + ': abort after durable selection cannot hide a completed write', async t => {
    const h = await pending(t, c);
    const abort = new AbortController();
    const original = Store.prototype[method];
    // Observe the actual transaction from a second connection. No timers, no
    // simulated receipts: interrupt only once the write is externally visible.
    t.mock.method(Store.prototype, method, function (...args) {
      const value = original.apply(this, args);
      if (!abort.signal.aborted && h.state().changes.length === 1 && !h.grants().length) abort.abort();
      return value;
    });
    const result = await h.turn(c.short, true, abort.signal);
    assert.equal(abort.signal.aborted, true, 'post-commit boundary not reached');
    h.committed(result);
  });

  test(c.domain + ': pre-aborted selection leaves request and targets intact', async t => {
    const h = await pending(t, c);
    const result = await h.turn(c.short, true, AbortSignal.abort());
    assert.equal(result.reply.status, 'unavailable');
    assert.deepEqual(h.state(), h.initial);
    assert.deepEqual(h.grants(), h.saved);
  });

  test(c.domain + ': failed grant consumption rolls back effect and proof', async t => {
    const h = await pending(t, c);
    const drop = ClarificationStore.prototype.drop;
    const fail = t.mock.method(ClarificationStore.prototype, 'drop', function (source) {
      this.db.exec(`CREATE TEMP TRIGGER synthetic_drop_failure BEFORE DELETE ON main.everyday_clarification_v1
        BEGIN SELECT RAISE(ABORT, 'synthetic grant consumption failure'); END;`);
      return drop.call(this,source);
    });
    const original = Store.prototype[method];
    let fault = false;
    t.mock.method(Store.prototype, method, function (...args) {
      try { return original.apply(this, args); }
      catch (error) {
        if (error.message.includes('synthetic grant consumption failure')) fault = true;
        throw error;
      }
    });
    const failed = await h.turn(c.short);
    assert.ok(fault, 'the failed DELETE must actually have been attempted');
    assert.equal(failed.reply.status, 'unavailable');
    assert.deepEqual(h.state(), h.initial);
    assert.deepEqual(h.grants(), h.saved);
    fail.mock.restore();
    // An explicit, named selection after a failed adjacent reply must still
    // carry the original request if the product permits that retry.
    const retried = await h.turn(c.explicit);
    assert.equal(retried.reply.status, success);
    h.committed(retried);
  });

  test(c.domain + ': legacy grant with archive IDs only does not authorize a new turn', async t => {
    const h = await pending(t, c);
    // Isolate a legacy grant from the separate missing-schema rejection.
    h.inject(`UPDATE everyday_clarification_v1 SET
      epoch=CASE WHEN json_valid(epoch) THEN json_extract(epoch, '$[0]') ELSE epoch END,
      choices='${JSON.stringify(h.legacyChoices).replaceAll("'", "''")}'`);
    assert.deepEqual(JSON.parse(h.grants()[0].choices),h.legacyChoices);
    h.reload();
    const result = await h.turn(c.short);
    assert.deepEqual({status: result.reply.status, ...h.state()}, {status: 'unavailable', ...h.initial});
  });
}
