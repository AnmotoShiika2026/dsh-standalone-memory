// Independent synthetic host gold: real plugin, routes and storage; no model,
// profile, imported logs, or real conversation data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {apply} from '../index.mjs';

const CONTEXT = 'stm_recall_context';
const CURRENT = 'stm_recall_current';
const HISTORY = 'stm_history';
const ARCHIVE = 'stm_archive';

function host(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-everyday-gold-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const cwd = fs.mkdirSync(path.join(dir, 'workspace'), {recursive: true});
  const profileContext = {name: 'synthetic-everyday-gold', dir};
  const hooks = new Map(), tools = new Map(), prompts = new Map(), warnings = [];
  const id = 'synthetic-everyday-owner';
  const sessions = new Map();
  function createSession(sid, dir = cwd) {
    const events = [];
    const session = {id: sid, agent: {id: sid}, header: {id: sid, cwd: dir}, seq: 0, turn: 0, events,
      inheritedEventCount: 0, surface: {nodes: []},
      isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length, eventAt: n => events[n]};
    sessions.set(sid, session);
    return session;
  }
  const owner = createSession(id);
  let s = owner;
  const sessionPersistence = {
    identity: 'synthetic-everyday-persistence',
    async stat(sid) {
      const session = sessions.get(sid);
      if (session) return {formatStatus:'current', header: session.header, revision: String(session.seq)};
    },
    async open(sid, access) {
      const session = sessions.get(sid);
      assert.ok(session, 'persistence must not open an unknown session');
      assert.equal(access, 'read');
      return {id: sid, access, header: session.header, inheritedEventCount: 0,
        read: async (offset, limit) => ({events: session.events.slice(offset, offset + limit)}),
        close: async () => {}};
    },
  };
  apply({sessions,
    effect(setup) { t.after(setup()); },
    get: name => ({profileContext, sessionPersistence, settings: {configure() {}}})[name],
    on(name, fn) {
      if (!hooks.has(name)) hooks.set(name, []);
      hooks.get(name).push(fn);
    },
    tools: {register: spec => tools.set(spec.name, spec)},
    systemPrompt: {context: spec => prompts.set(spec.name, spec)},
    logger: {warn: warning => warnings.push(warning)},
  }, {legacyImport: false, ...config});
  t.after(() => assert.deepEqual(warnings, [], 'host hook warning'));

  async function emit(name, ...args) {
    for (const fn of hooks.get(name) ?? []) await fn(...args);
  }
  // Live archive storage rejects future event timestamps.
  let ms = Date.now() - 60_000;
  async function append(type, data, extra = {}) {
    const e = {type, data, seq: s.seq++, time: ++ms, ...extra};
    s.events.push(e);
    if (e.surfaceOp === 'append') s.surface.nodes.push(e.seq);
    await emit('session/event', s, e);
    return e;
  }
  const hint = () => [...prompts.values()].map(spec => spec.text({scope: s.agent})).filter(Boolean).join('\n');
  async function begin(text, beforeAppend) {
    const turn = ++s.turn;
    const message = {id: `owner-${turn}`, source: {kind: 'user'}, role: 'user', content: [{type: 'text', text}]};
    await emit('agent/inbox/claimed', {agent: s.agent, turn, message});
    await append('turn/start', {turn});
    await emit('agent/pre-step', {agent: s.agent, turn, messages: [message]}, async () => ({kind: 'enter', messages: [message]}));
    if (beforeAppend) await beforeAppend();
    return append('user/message', message, {surfaceOp: 'append'});
  }
  const end = () => append('turn/end', {turn: s.turn, reason: {kind: 'completed'}});
  async function say(text, reply) {
    const user = await begin(text);
    let assistant;
    if (reply) {
      assistant = await append('assistant/message', {turn: s.turn, step: 1,
        message: {id: `assistant-${s.turn}`, source: {kind: 'model'}, role: 'assistant',
          content: [{type: 'text', text: reply}]},
        stream: [{type: 'chunk', chunk: {type: 'finish', reason: 'stop'}}],
      }, {surfaceOp: 'append'});
      await append('step/end', {turn: s.turn, step: 1});
    }
    await end();
    return {user, assistant};
  }
  async function call(name, args = {}, agent = s.agent) {
    const tool = tools.get(name);
    assert.ok(tool, `${name} is not registered`);
    return JSON.parse(await tool.execute(args, {agent, signal: new AbortController().signal}));
  }
  async function inPeer(work, foreign = false) {
    const prev = s;
    s = createSession('synthetic-everyday-peer', foreign ? fs.mkdirSync(path.join(dir, 'other-workspace'), {recursive: true}) : cwd);
    try { return await work(); } finally { s = prev; }
  }
  return {id, hint, begin, end, say, call, inPeer, has: name => tools.has(name),
    hidePast: () => { s.surface.nodes.length = 0; }};
}

const where = '我的雾灯盒放在杉木柜第二层。';
const whereQ = '我的雾灯盒放在哪儿？';
const alternative = '我的雾灯盒放在藤编抽屉里。';

test('disabling automatic capture explicitly disables everyday recall, not archive registration', async t => {
  const h=host(t,{autoCapture:false});
  assert.equal(h.has(CONTEXT),false);
  assert.equal(h.has(ARCHIVE),true);
  await h.say(where);
  await h.begin(whereQ);
  assert.doesNotMatch(h.hint(),/stm_recall_context/);
  await h.end();
});
function source(h, e) { return {sessionId: h.id, seq: e.seq}; }
function day(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function refused(result) {
  assert.equal(result.status, 'not_requested');
  assert.deepEqual(result.candidates, []);
}

for (const [label, quote, question, value] of [
  ['location', where, whereQ, '杉木柜第二层'],
  ['object dimension', '我的苔纹唱片盒宽三十一厘米。', '我的苔纹唱片盒有多宽？', '三十一厘米'],
  ['name', '我的纸偶小剧场叫月牙台。', '我的纸偶小剧场叫什么？', '月牙台'],
]) {
  test(`ordinary ${label} question gets exact user evidence without a recall command`, async t => {
    const h = host(t);
    // A contradictory assistant reply is not another user assertion.
    const prior = await h.say(quote, label === 'location' ? alternative : undefined);
    h.hidePast();
    await h.begin(question, async () => {
      assert.match(h.hint(), /stm_recall_context/);
      assert.ok(!h.hint().includes(value) && !h.hint().includes(question), 'hint must not contain evidence or the question');
      refused(await h.call(CONTEXT)); // Admission and a hint do not substitute for a native append.
    });
    const result = await h.call(CONTEXT);
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.candidates, [{excerpt: quote, source: source(h, prior.user), role: 'user'}]);
    refused(await h.call(CONTEXT)); // No replay on the same native turn.
    assert.equal((await h.call(HISTORY)).status, 'not_requested');
    assert.equal((await h.call(ARCHIVE)).status, 'not_requested');
    await h.end();
  });
}

for (const [label, question, extra] of [
  ['generic advice', '雾灯盒一般放在哪儿比较好？'],
  ['hypothetical', '假如我有个雾灯盒，应该放在哪儿？'],
  ['third party', '我朋友的雾灯盒放在哪儿？'],
  ['read refusal', '我的雾灯盒放在哪儿？别查以前的聊天。'],
  ['conflicting originals', whereQ, alternative],
  ['different object', '我的月玻璃灯盒放在哪儿？'],
]) {
  test(`implicit recall abstains on ${label}`, async t => {
    const h = host(t);
    await h.say(where);
    if (extra) await h.say(extra);
    h.hidePast();
    await h.begin(question);
    assert.doesNotMatch(h.hint(), /stm_recall_context/);
    // On the baseline, absence of the entire route is also fail-closed.
    if (h.has(CONTEXT)) {
      const result = await h.call(CONTEXT);
      assert.ok(['not_requested', 'no_match'].includes(result.status), result.status);
      assert.deepEqual(result.candidates, []);
    }
    await h.end();
  });
}

test('a later conflicting user statement disables a previously successful recall', async t => {
  const h = host(t);
  await h.say(where);
  await h.begin(whereQ);
  assert.equal((await h.call(CONTEXT)).status, 'ok');
  await h.end();
  await h.say(alternative);
  h.hidePast();
  await h.begin(whereQ);
  assert.doesNotMatch(h.hint(), /stm_recall_context/);
  refused(await h.call(CONTEXT));
  await h.end();
});

for (const [label, statements] of [
  ['previous-message withdrawal', [where, '请忘掉我刚才说的那句话。']],
  ['inline storage refusal', ['我的雾灯盒放在杉木柜第二层。不要保存这句话。']],
]) {
  test(`${label} keeps the original out of later implicit recall`, async t => {
    const h = host(t);
    const [first, ...rest] = statements;
    const prior = await h.say(first);
    for (const text of rest) await h.say(text);
    await h.begin(`回查本工作区 ${day(prior.user.time)} 的用户聊天记录`);
    const archive = await h.call(ARCHIVE);
    assert.equal(archive.status, 'ok');
    assert.deepEqual(archive.items, []);
    await h.end();
    h.hidePast();
    await h.begin(whereQ);
    assert.doesNotMatch(h.hint(), /stm_recall_context/);
    refused(await h.call(CONTEXT));
    await h.end();
  });
}

for (const [label, foreign, config] of [
  ['another workspace', true, {}],
  ['another session under session isolation', false, {sessionIsolation: true}],
]) {
  test(`context recall does not reach into ${label}`, async t => {
    const h = host(t, config);
    await h.inPeer(() => h.say(where), foreign);
    await h.begin(whereQ);
    assert.doesNotMatch(h.hint(), /stm_recall_context/);
    refused(await h.call(CONTEXT));
    await h.end();
    // Positive control: an eligible own statement is still available.
    const prior = await h.say(where);
    h.hidePast();
    await h.begin(whereQ);
    assert.deepEqual(await h.call(CONTEXT), {status: 'ok', candidates: [
      {role: 'user', excerpt: where, source: source(h, prior.user)},
    ]});
    await h.end();
  });
}

test('forged agent identity and injected arguments cannot spend a live recall frame', async t => {
  const h = host(t);
  const prior = await h.say(where);
  await h.begin(whereQ);
  refused(await h.call(CONTEXT, {}, {id: h.id}));
  refused(await h.call(CONTEXT, {query: whereQ, sessionId: h.id}));
  assert.deepEqual(await h.call(CONTEXT), {status: 'ok', candidates: [
    {role: 'user', excerpt: where, source: source(h, prior.user)},
  ]});
  refused(await h.call(CONTEXT));
  await h.end();
  refused(await h.call(CONTEXT));
});

const preference = '我的观星手套一直喜欢绒布。';
test('ordinary preference question retains the current preference route', async t => {
  const h = host(t);
  const prior = await h.say(preference);
  h.hidePast();
  await h.begin('我的观星手套现在喜欢哪种？');
  assert.match(h.hint(), /\bstm_recall_current\b/);
  assert.doesNotMatch(h.hint(), /stm_recall_context|绒布/);
  const rows = await h.call(CURRENT);
  assert.equal(rows.length, 1);
  const {id, ...row} = rows[0];
  assert.ok(typeof id === 'string' && id.length > 0);
  assert.deepEqual(row, {type: 'preference', summary: preference, currentValue: '绒布',
    source: {kind: 'host-user-quote', ...source(h, prior.user), block: 0, utf16Offset: 0, utf16Length: preference.length}});
  if (h.has(CONTEXT)) refused(await h.call(CONTEXT));
  await h.end();
});

test('ordinary user and visible assistant text are archived exactly; dated and activity routes stay explicit', async t => {
  const h = host(t);
  const reply = '那就把空出来的位置留给竹轴。';
  const prior = await h.say(where, reply);
  h.hidePast();
  await h.begin(`回查本工作区 ${day(prior.user.time)} 的聊天记录`);
  assert.doesNotMatch(h.hint(), /stm_recall_context/);
  if (h.has(CONTEXT)) refused(await h.call(CONTEXT));
  const archive = await h.call(ARCHIVE);
  assert.equal(archive.status, 'ok');
  assert.equal(archive.coverage, 'verified_permitted_archive_only');
  assert.equal(archive.items.length, 2);
  for (const [role, excerpt, event] of [['user', where, prior.user], ['assistant', reply, prior.assistant]]) {
    const item = archive.items.find(item => item.role === role);
    assert.equal(item?.excerpt, excerpt);
    const original = await h.call('stm_archive_get', {id: item.id});
    assert.equal(original.text, excerpt);
    assert.deepEqual(original.source, source(h, event));
  }
  await h.end();
  await h.begin('只看本次会话，查找含有“雾灯盒”的原话。');
  assert.doesNotMatch(h.hint(), /stm_recall_context/);
  if (h.has(CONTEXT)) refused(await h.call(CONTEXT));
  const history = await h.call(HISTORY);
  assert.equal(history.status, 'found');
  assert.equal(history.scope, 'current_session_own');
  assert.deepEqual(history.results, [{text: where, source: {kind: 'host-user-quote', ...source(h, prior.user),
    block: 0, utf16Offset: 0, utf16Length: where.length}}]);
  await h.end();
});
