// docs/everyday-multiturn-contract.md: synthetic sessions and persistence,
// real registration, archive, callbacks, and SQLite. No model or live profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {apply} from '../index.mjs';
import {adjacentOwnerReply, clarificationReply, choiceDate} from '../modules/everyday/everyday-clarification.mjs';

const zone = 'Asia/Shanghai';
const cases = [
  {
    domain: 'attendance', action: 'decline', dates: ['2025-12-13', '2025-12-14'],
    seeds: ['我这周六要和部门同事一起去吃火锅', '我这周日要和部门同事一起去吃火锅'],
    request: '这周末部门聚会我不去了。', short: '周日那场。', noun: '星期天的部门火锅。',
    paraphrase: '之前我说不去的部门聚餐，是星期天那顿。', otherNoun: '周日的部门聚餐。',
    explicit: '刚才说不参加的部门火锅，指的是周日那场。',
  },
  {
    domain: 'reminder', action: 'cancel', dates: ['2025-12-11', '2025-12-12'],
    seeds: ['周四下班提醒我顺路取快递。', '周五下班提醒我顺路取快递。'],
    request: '不用提醒我取快递。', short: '周五那条。', noun: '周五的取件提醒。',
    paraphrase: '之前我说要撤掉的拿快递提醒，是星期五那条。', otherNoun: '星期五的拿快递提醒。',
    explicit: '刚才说要取消的取件提醒，指的是周五那条。',
  },
];

function host(t, domain) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-grant-'));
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
  const profileContext = {name: 'synthetic-grant', dir};
  let onRead;
  const sessionPersistence = {
    identity: 'synthetic-grant-log',
    async stat(id) {
      const s = logs.get(id);
      if (s) return {header: s.header, formatStatus:'current', revision: s.seq + ':' + (s.edits ?? 0)};
    },
    async open(id, access) {
      const s = logs.get(id);
      assert.ok(s);
      assert.equal(access, 'read');
      opens.push(id);
      return {id, access, header: s.header, inheritedEventCount: 0,
        read: async (offset, limit) => {
          if (onRead) await onRead(s, offset);
          return {events: s.events.slice(offset, offset + limit)};
        }, close: async () => {}};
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
  async function turn(text, execute = true) {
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
    const reply = execute ? JSON.parse(await tools.get(toolName).execute({}, {agent, signal: new AbortController().signal})) : null;
    await append('turn/end', {turn, reason: {kind: 'completed'}});
    return {sid: s.id, seq, reply, at: s.eventAt(seq).time};
  }
  function rows(sql, ...args) {
    const files = fs.readdirSync(dir, {recursive: true}).filter(name => name.endsWith('.sqlite'));
    assert.equal(files.length, 1);
    const db = new DatabaseSync(path.join(dir, files[0]), {readOnly: true});
    try { return db.prepare(sql).all(...args).map(row => ({...row})); }
    finally { db.close(); }
  }
  // Change one fact while the tool awaits a different cold session. The
  // first native source has already been read; its archive row stays intact.
  function duringVerification(change) {
    let first, fired = false, error;
    onRead = async (s, offset) => {
      if (!first) first = {s, offset};
      if (first.s === s || fired) return;
      await Promise.resolve();
      try {
        const [active] = sessions.values();
        const current = active.events.at(-1);
        assert.equal(current.type, 'user/message');
        const prior = first.s.eventAt(first.offset);
        assert.equal(prior.type, 'user/message');
        change({current, prior, earlier: first.s, profileContext, register});
        fired = true;
      } catch (e) { error = e; throw e; }
    };
    return () => {
      if (error) throw error;
      assert.ok(fired, 'fault must run inside the awaited second cold read');
    };
  }
  return {turn, activate, register, rows, opens, warnings, duringVerification, nextUserAt: at => { time = at - 2; }};
}

async function pending(t, c, split = false) {
  const h = host(t, c.domain);
  const {rows, turn} = h;
  const attendance = c.domain === 'attendance';
  const grants = () => rows('SELECT * FROM everyday_clarification_v1');
  const state = () => attendance ? {
    targets: rows('SELECT * FROM everyday_event_v1 ORDER BY date'),
    changes: rows('SELECT event, status, source, request_source FROM everyday_attendance_v1'),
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
  const initial = state();
  assert.deepEqual(initial.targets.map(x => x.source), ids);
  assert.deepEqual(initial.targets.map(x => x.date), c.dates);
  assert.deepEqual(initial.changes, []);
  if (!attendance) for (const x of initial.targets) {
    assert.equal(x.claimed, 0);
    assert.equal(x.cancelled_by, null);
  }
  if (split) h.activate('owner-request');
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
  const choices = JSON.parse(grant.choices);
  assert.deepEqual(choices.map(({state, ...choice}) => choice), c.dates.map((date, i) => ({date, proofs: [ids[i]]})));
  for (const choice of choices) assert.match(choice.state, /^v1:[0-9a-f]{64}$/u);
  assert.deepEqual(state(), initial, 'clarifying is not committing');

  async function blocked(text, keep = false) {
    const {reply} = await turn(text);
    assert.deepEqual({status: reply.status, ...state()}, {status: 'unavailable', ...initial});
    if (keep) assert.deepEqual(grants(), saved, 'non-answer must not consume the grant');
  }
  async function refused() {
    const {sid, seq} = await turn('这句话不要保存。', false);
    assert.equal(rows('SELECT 1 FROM history_denied WHERE sid=? AND seq=?', sid, seq).length, 1);
    assert.deepEqual(rows('SELECT id FROM archive WHERE sid=? AND seq=?', sid, seq), []);
    assert.deepEqual(state(), initial);
  }
  async function commit(text) {
    const result = await turn(text);
    const {reply} = result;
    assert.equal(reply.status, attendance ? 'updated' : 'cancelled');
    assert.equal(reply.date, c.dates[1]);
    const effect = source(result);
    const expected = structuredClone(initial);
    if (attendance) {
      assert.equal(reply.attendance, 'not-attending');
      assert.equal(reply.eventCancelled, false);
      expected.changes.push({event: ids[1], status: 'not-attending', source: effect, request_source: prior});
    } else {
      expected.targets[1].cancelled_by = effect;
      expected.changes.push({effect, prior, kind: 'cancel'});
    }
    assert.deepEqual(state(), expected);
    assert.deepEqual(grants(), []);
    assert.equal((await turn(c.short)).reply.status, 'unavailable');
    assert.deepEqual(state(), expected, 'replay must not apply to the remaining target');
    assert.deepEqual(grants(), []);
  }
  const deadline = attendance ? request.at + 72 * 3_600_000 : Date.parse('2025-12-13T00:00:00+08:00');
  return {...h, commit, blocked, refused, deadline, expires: grant.expires};
}

test('adjacency requires visible native endpoints and uninterrupted owner history', () => {
  const prior = {sid: 'owner', seq: 0};
  const events = ['user/message', 'turn/end', 'turn/start', 'user/message'].map((type, seq) => ({type, seq}));
  const s = {id: prior.sid, surface: {nodes: [0, 3]}, isOwnSeq: n => n >= 0 && n < events.length, eventAt: n => events[n]};
  assert.equal(adjacentOwnerReply(s, prior, 3), true);
  assert.equal(adjacentOwnerReply({...s, id: 'other'}, prior, 3), false);
  assert.equal(adjacentOwnerReply({...s, surface: {nodes: [3]}}, prior, 3), false);
  assert.equal(adjacentOwnerReply({...s, isOwnSeq: n => n !== 1}, prior, 3), false);
  events[1] = {seq: 1, type: 'user/message', data: {source: {kind: 'user'}}};
  assert.equal(adjacentOwnerReply(s, prior, 3), false, 'a hidden intervening turn is still an interruption');
  events[1] = {seq: 2, type: 'turn/end'};
  assert.equal(adjacentOwnerReply(s, prior, 3), false, 'gaps or reordered history are not adjacency');
});

for (const c of cases) {
  test(c.domain + ': only an unambiguous reference to the original action overrides adjacency', () => {
    const parse = text => clarificationReply(c.domain, text);
    const choices = c.dates.map(date => ({date}));
    for (const text of [c.short, c.noun, c.otherNoun, c.explicit, c.paraphrase]) {
      const reply = parse(text);
      assert.equal(reply?.explicit, [c.explicit, c.paraphrase].includes(text), text);
      assert.equal(choiceDate(choices, reply), c.dates[1], text);
    }
    for (const text of ['她说：' + c.explicit, '如果' + c.paraphrase, '“' + c.explicit + '”',
      c.explicit + '开玩笑的。', c.explicit.replace('。', '吗？'), '刚才说的' + c.noun,
      c.explicit + c.short, c.explicit.replace('刚才说', '刚才别人说'),
      c.domain === 'attendance' ? '刚才说要参加的部门聚餐，是周日那场。' : '之前说要保留的取件提醒，是周五那条。']) {
      assert.equal(parse(text), null, text);
    }
  });
  const check = (name, run) => test(c.domain + ': ' + name, async t => run(await pending(t, c)));
  for (const [name, change] of [
    ['unchanged sources commit once', null],
    ['previously verified native source changes', ({earlier, prior}) => {
      prior.data.content[0].text = '这是一条不同的合成消息。';
      earlier.edits = (earlier.edits ?? 0) + 1;
    }],
    ['current append time changes', ({current}) => { current.time += 1; }],
    ['current append time zone changes', ({current}) => { current.data.source.clientTimeZone = 'UTC'; }],
    ['profile name changes', ({profileContext}) => { profileContext.name = 'other-synthetic'; }],
    ['same-name profile directory changes in place', ({profileContext}) => {
      profileContext.dir = fs.mkdirSync(path.join(profileContext.dir, 'other-profile'), {recursive: true});
    }],
    ['feature disabled', ({register}) => register(false)],
    ['feature disabled then re-enabled', ({register}) => { register(false); register(true); }],
  ]) {
    test(c.domain + ': in-flight ' + name, async t => {
      const h = await pending(t, c, true);
      h.activate('owner-b');
      const assertRan = h.duringVerification(change ?? (() => {}));
      try {
        if (change) await h.blocked(c.explicit);
        else await h.commit(c.explicit);
        if (name === 'profile name changes' || name === 'same-name profile directory changes in place') {
          // A changed storage binding also blocks follow-up maintenance and archive writes.
          assert.deepEqual(h.warnings.splice(0), [
            'standalone-memory: automatic maintenance unavailable; continuing without memory',
            'standalone-memory: archive unavailable; no content returned',
          ]);
        }
      } finally { assertRan(); }
    });
  }
  check('adjacent selection links both proofs and consumes once', h => h.commit(c.short));
  check('adjacent domain noun still selects a date', h => h.commit(c.noun));
  check('one millisecond before cutoff: stored deadline and cross-day selection', async h => {
    assert.equal(h.expires, h.deadline);
    h.nextUserAt(h.deadline - 1);
    await h.commit(c.short);
  });
  check('exact cutoff: stored deadline, no commit', async h => {
    assert.equal(h.expires, h.deadline);
    h.nextUserAt(h.deadline);
    await h.blocked(c.short);
  });
  check('after interruption a domain noun cannot bypass adjacency', async h => {
    await h.blocked('一会儿去散步。', true);
    await h.blocked(c.noun, true);
    await h.commit(c.explicit);
  });
  check('V04 ordinary registration preserves adjacent selection', async h => {
    h.register(true);
    await h.commit(c.short);
  });
  check('V04 disable and enable without intervening turns invalidates old selection', async h => {
    h.register(false);
    h.register(true);
    await h.blocked(c.short);
  });
  check('V03 interjection keeps grant but breaks adjacency', async h => {
    await h.blocked('窗外的云很漂亮。', true);
    await h.blocked(c.short, true);
  });
  check('V03 explicit reference after interjection still consumes the original request', async h => {
    await h.blocked('窗外的云很漂亮。', true);
    await h.commit(c.explicit);
  });
  check('V03 domain and date alone in another session are insufficient', async h => {
    h.activate('owner-b');
    await h.blocked(c.noun, true);
  });
  check('V03 explicit reference in another session verifies cold sources', async h => {
    h.activate('owner-b');
    await h.commit(c.explicit);
    assert.ok(h.opens.includes('owner-a'));
  });
  check('V03 another domain noun is not a grant; an explicit paraphrase can still select', async h => {
    h.activate('owner-b');
    await h.blocked(c.otherNoun, true);
    await h.commit(c.paraphrase);
  });
  check('V03 paraphrased selection after interjection links both proofs', async h => {
    await h.blocked('明天会下雨吗？', true);
    await h.commit(c.paraphrase);
  });
  for (const form of ['noun', 'explicit', 'paraphrase']) {
    check('V03 refusal in another session bars old selection: ' + form, async h => {
      h.activate('owner-b');
      await h.refused();
      await h.blocked(c[form]);
    });
  }
  check('V03 refusal in another session also bars the original adjacent short answer', async h => {
    h.activate('owner-b');
    await h.refused();
    h.activate('owner-a');
    await h.blocked(c.short);
  });
}
