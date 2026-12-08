// Fixed synthetic gold: real plugin registration, capture, and SQLite; only
// the host event stream and persistence service are simulated. No model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {apply} from '../index.mjs';

function host(t, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-host-gold-'));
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
      return s && {header: s.header, revision: String(s.seq)};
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
  apply({
    sessions,
    get: key => ({settings, profileContext: profile, sessionPersistence: persistence})[key],
    on(name, handler) {
      if (!hooks.has(name)) hooks.set(name, []);
      hooks.get(name).push(handler);
    },
    tools: {register: spec => tools.set(spec.name, spec)},
    systemPrompt: {context: spec => prompts.set(spec.name, spec)},
    logger: {warn: warning => warnings.push(warning)},
  }, {legacyImport: false, ...config});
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
  const hint = s => prompts.get('standalone-memory:recall-hint').text({scope: s.agent});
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
  return {workspace, elsewhere, sessions, opens, createSession, begin, end, say, call, hint};
}

const CURRENT = 'stm_recall_current', HISTORY = 'stm_history';
const currentQuery = '我的观星手套现在喜欢哪种？';
const historyQuery = literal => `只看本次会话，查找含有“${literal}”的原话。`;
const workspaceQuery = literal => `请在本项目查找含有“${literal}”的原话。`;
const original = '我的观星手套一直喜欢绒布。';
const revision = '我的观星手套现在改为喜欢软革。';
const raw = event => event.data.content[0].text;
const source = (s, e, offset = 0, length = raw(e).length) => ({
  kind: 'host-user-quote', sessionId: s.id, seq: e.seq,
  block: 0, utf16Offset: offset, utf16Length: length,
});
function assertCurrent(rows, s, e, value) {
  assert.equal(rows.length, 1);
  const {id, ...row} = rows[0];
  assert.ok(typeof id === 'string' && id.length);
  assert.deepEqual(row, {type: 'preference', summary: raw(e), currentValue: value, source: source(s, e)});
}

test('superseded original remains exact history, never the current value; current frame is same-turn and single-use', async t => {
  const h = host(t), s = h.createSession('gold-owner');
  const prior = await h.say(s, original);
  // Model-visible context can omit earlier turns; owned native events remain.
  // If the exact summary is still visible the plugin intentionally suppresses recall.
  s.surface.nodes.length = 0;
  await h.begin(s, currentQuery);
  assertCurrent(await h.call(s, CURRENT), s, prior, '绒布');
  await h.end(s);
  const later = await h.say(s, revision);
  s.surface.nodes.length = 0;
  await h.begin(s, currentQuery, {beforeAppend: async () => {
    assert.match(h.hint(s), /stm_recall_current/);
    assert.doesNotMatch(h.hint(s), /绒布|软革|观星手套/);
    assert.deepEqual(await h.call(s, CURRENT), [], 'claim/admission alone is not the native append');
  }});
  assert.deepEqual(await h.call(s, CURRENT, {agent: {id: s.id}}), [], 'different agent object does not own this frame');
  assert.deepEqual(await h.call(s, CURRENT, {args: {query: '软革'}}), [], 'caller cannot select query/scope');
  assertCurrent(await h.call(s, CURRENT), s, later, '软革');
  assert.deepEqual(await h.call(s, CURRENT), [], 'consumed frame cannot be replayed');
  assert.equal((await h.call(s, HISTORY)).status, 'not_requested');
  await h.end(s);

  await h.begin(s, historyQuery('绒布'));
  const result = await h.call(s, HISTORY);
  assert.equal(result.status, 'found');
  assert.equal(result.scope, 'current_session_own');
  assert.equal(result.truncated, false);
  assert.deepEqual(result.results, [{text: original, source: source(s, prior), state: 'superseded'}]);
  await h.end(s);
  assert.equal((await h.call(s, HISTORY)).status, 'not_requested');
});

test('slot conflicts and unrelated topics abstain; retrospective alternatives are independently attributed', async t => {
  const h = host(t), s = h.createSession('gold-conflict');
  const first = await h.say(s, original);
  const second = await h.say(s, '我的观星手套一直喜欢软革。');
  for (const q of [currentQuery, '我的山地水壶现在喜欢哪款？']) {
    await h.begin(s, q);
    assert.equal(h.hint(s), '');
    assert.deepEqual(await h.call(s, CURRENT), []);
    await h.end(s);
  }
  await h.begin(s, historyQuery('观星手套'));
  const alternatives = await h.call(s, HISTORY);
  assert.equal(alternatives.status, 'ambiguous');
  assert.equal(alternatives.scope, 'current_session_own');
  assert.deepEqual(alternatives.results, [second, first].map(e => ({text: raw(e), source: source(s, e)})));
  await h.end(s);
  await h.begin(s, historyQuery('山地水壶'));
  const absent = await h.call(s, HISTORY);
  assert.equal(absent.status, 'not_found_in_range');
  assert.equal(absent.truncated, false);
  assert.deepEqual(absent.results, []);
});

test('a saturated exact-topic window abstains instead of trusting its latest active row', async t => {
  const h = host(t), s = h.createSession('gold-saturated');
  await h.say(s, original);
  // One continuous change chain: no competing active assertions. The target
  // changes at the posting budget (19 vs. 20 rows), not at a conflict.
  const values = ['青布', '紫布', '绸缎', '麻布', '蓝缎', '绿缎', '白缎', '灰缎', '紫缎', '棉纱', '丝绒', '灯芯绒', '牛皮', '软木', '羊毛', '苎麻', '棉绒', '墨绒', '藏青绒'];
  let last;
  for (const value of values.slice(0, 18)) last = await h.say(s, `我的观星手套现在改为喜欢${value}。`);
  s.surface.nodes.length = 0;
  await h.begin(s, currentQuery);
  assertCurrent(await h.call(s, CURRENT), s, last, '墨绒');
  await h.end(s);
  const lastChange = await h.say(s, `我的观星手套现在改为喜欢${values.at(-1)}。`);
  s.surface.nodes.length = 0;
  await h.begin(s, currentQuery);
  assert.equal(h.hint(s), '');
  assert.deepEqual(await h.call(s, CURRENT), []);
  await h.end(s);
  await h.begin(s, historyQuery('藏青绒'));
  const out = await h.call(s, HISTORY);
  assert.equal(out.status, 'found');
  assert.deepEqual(out.results, [{text: raw(lastChange), source: source(s, lastChange)}]);
});

test('history scope and ownership: cold permitted peer only; no other workspace, nonnative or unclaimed text', async t => {
  const h = host(t), owner = h.createSession('gold-reader'), peer = h.createSession('gold-peer');
  const foreign = h.createSession('gold-foreign', h.elsewhere);
  await h.say(foreign, '我是把渡鸦徽章收进金匣的。');
  const body = '🧭渡鸦徽章在天蓝匣。';
  const peerEvent = await h.say(peer, body);
  await h.say(peer, '这条渡鸦徽章是无许可文本。', {claim: false});
  await h.say(peer, '这是定时发送的渡鸦徽章。', {kind: 'scheduler'});
  h.sessions.delete(peer.id); // Read via permit-bearing persistence, not the loaded-session map.

  await h.begin(owner, historyQuery('渡鸦徽章'));
  const local = await h.call(owner, HISTORY);
  assert.equal(local.status, 'not_found_in_range');
  assert.equal(local.scope, 'current_session_own');
  assert.deepEqual(local.results, []);
  assert.deepEqual(h.opens, []);
  await h.end(owner);

  await h.begin(owner, workspaceQuery('渡鸦徽章'));
  const wide = await h.call(owner, HISTORY);
  assert.equal(wide.status, 'found');
  assert.equal(wide.scope, 'permitted_workspace');
  assert.equal(wide.coverage, 'permitted_only');
  assert.equal(wide.truncated, false);
  assert.deepEqual(wide.results, [{text: body, source: {...source(peer, peerEvent), time: peerEvent.time}}]);
  assert.deepEqual(new Set(h.opens), new Set([peer.id]));
});

test('history reports its scan budget, not a complete no-match', async t => {
  const h = host(t), s = h.createSession('gold-history-budget');
  await h.say(s, '峡谷星表在松木屉。');
  // 171 completed turns contribute 513 events before the admitted question.
  for (let i = 0; i < 171; i++) await h.say(s, `这是一条合成填充消息 ${i}。`, {claim: false});
  await h.begin(s, historyQuery('峡谷星表'));
  const result = await h.call(s, HISTORY);
  assert.equal(result.status, 'partial_search');
  assert.equal(result.scope, 'current_session_own');
  assert.equal(result.scannedEvents, 512);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.results, []);
});
