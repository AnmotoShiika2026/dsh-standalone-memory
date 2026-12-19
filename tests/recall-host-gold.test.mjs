// Fixed synthetic gold: real plugin registration, capture, and SQLite; only
// the host event stream and persistence service are simulated. No model calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {applyWithEverydayAdvisory} from '../index.mjs';

function host(t, config = {}, advisory) {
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
      return s && {formatStatus:'current', header: s.header, revision: String(s.seq)};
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
  return {workspace, elsewhere, sessions, opens, createSession, begin, end, say, call, hint, setTime, reload};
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

const EVERYDAY='stm_everyday_reminder', requestParcel='我周五有个快递到，下班的时候刚好顺路，记得提醒我', commute='我下班啦！正在回去的路上';
const wed='2025-12-10T20:15:00+08:00', thu='2025-12-11T18:05:00+08:00', fri='2025-12-12T18:05:00+08:00';
const dailyConfig={experimentalEverydayReminder:true,futureTimeZone:'Asia/Shanghai'};
const dailyHint=(h,s)=>h.hint(s,'everyday-reminder');

test('daily reminder: cold source, wrong day, misleading signals, race and replay',async t=>{
  const h=host(t,dailyConfig), w=h.createSession('reminder-wed');
  h.setTime(wed);await h.begin(w,requestParcel);assert.match(dailyHint(h,w),/已记录/u);await h.end(w);
  await h.say(w,requestParcel);h.sessions.delete(w.id);h.reload();
  const early=h.createSession('reminder-thu');h.setTime(thu);await h.begin(early,commute);assert.equal(dailyHint(h,early),'');
  h.setTime(fri);
  for(const [i,text] of ['我还在公司，还没下班。','同事说：我下班啦！正在回去的路上'].entries()){
    const s=h.createSession(`reminder-control-${i}`);await h.begin(s,text);assert.equal(dailyHint(h,s),'');
    assert.equal((await h.call(s,EVERYDAY)).status,'unavailable');
  }
  const other=h.createSession('reminder-foreign',h.elsewhere);await h.begin(other,commute);assert.equal(dailyHint(h,other),'');
  const a=h.createSession('reminder-fri-a'),b=h.createSession('reminder-fri-b');
  await h.begin(a,commute);await h.begin(b,commute);assert.match(dailyHint(h,a),/核对/u);
  const outcomes=await Promise.all([h.call(a,EVERYDAY),h.call(b,EVERYDAY)]);
  assert.deepEqual(outcomes.map(x=>x.status).sort(),['remind','unavailable']);
  assert.equal(outcomes.find(x=>x.status==='remind').arrivalVerified,false);
  await h.end(a);await h.begin(a,commute);assert.equal(dailyHint(h,a),'');
  assert.ok(h.opens.includes(w.id));
});

test('daily reminder: date clarification, cancellation, and privacy withdrawal',async t=>{
  const h=host(t,dailyConfig), w=h.createSession('reminder-wed');
  h.setTime(wed);await h.begin(w,'我过几天有个快递，到时候提醒我一下');assert.match(dailyHint(h,w),/问清楚/u);await h.end(w);
  await h.say(w,requestParcel);
  await h.begin(w,'不用提醒我取快递');assert.equal((await h.call(w,EVERYDAY)).status,'cancelled');await h.end(w);
  await h.say(w,'撤回上一句');
  await h.say(w,requestParcel);
  await h.say(w,'撤回上一句');
  const s=h.createSession('reminder-fri');h.setTime(fri);await h.begin(s,commute);
  // The first cancellation's source was withdrawn; the original request is restored.
  assert.equal((await h.call(s,EVERYDAY)).status,'remind');
});

test('daily reminder: dated cancellation cannot erase a different weekday',async t=>{
  const h=host(t,dailyConfig), w=h.createSession('reminder-dated-cancel');
  h.setTime(wed);await h.say(w,requestParcel);
  await h.begin(w,'不用再提醒我星期四下班顺路拿件。');
  assert.equal((await h.call(w,EVERYDAY)).status,'unavailable');await h.end(w);
  await h.begin(w,'不用再提醒我星期五下班顺路拿件。');
  assert.equal((await h.call(w,EVERYDAY)).status,'cancelled');await h.end(w);
  h.setTime(fri);await h.begin(w,commute);assert.equal((await h.call(w,EVERYDAY)).status,'unavailable');await h.end(w);
});

test('daily reminder: native business withdrawal cancels only its own weekday',async t=>{
  const h=host(t,dailyConfig), w=h.createSession('reminder-business-withdrawal');
  const foreign=h.createSession('reminder-business-foreign',h.elsewhere);
  const command='我撤回星期五下班顺路拿件的提醒，那条不要了。';
  h.setTime(wed);await h.say(w,requestParcel);
  for(const [s,text,opt] of [[foreign,command,{}],[w,command,{claim:false}],[w,command.replace('五','四'),{}],[w,command+'别查以前的记录。',{}]]){
    await h.begin(s,text,opt);assert.equal((await h.call(s,EVERYDAY)).status,'unavailable');await h.end(s);
  }
  await h.begin(w,command);assert.equal((await h.call(w,EVERYDAY)).status,'cancelled');
  assert.equal((await h.call(w,EVERYDAY)).status,'unavailable');await h.end(w);
  h.reload();h.setTime(fri);await h.begin(w,commute);
  assert.equal((await h.call(w,EVERYDAY)).status,'unavailable');await h.end(w);
});

test('daily reminder: mixed history and reminder commands cannot mutate a pending reminder',async t=>{
  const h=host(t,dailyConfig), w=h.createSession('reminder-mixed-command');
  h.setTime(wed);await h.say(w,requestParcel);
  await h.begin(w,'撤回上一句；这句话也不要归档。不用再提醒我星期五下班顺路拿件。');
  assert.equal(dailyHint(h,w),'');
  assert.equal((await h.call(w,EVERYDAY)).status,'unavailable');await h.end(w);
  h.setTime(fri);await h.begin(w,commute);
  assert.equal((await h.call(w,EVERYDAY)).status,'remind');await h.end(w);
});

test('daily reminder: session isolation and archive refusal take precedence',async t=>{
  const h=host(t,{...dailyConfig,sessionIsolation:true}), w=h.createSession('reminder-isolated');
  h.setTime(wed);await h.say(w,requestParcel);
  h.setTime(fri);
  const other=h.createSession('reminder-isolated-peer');await h.begin(other,commute);
  assert.equal(dailyHint(h,other),'');assert.equal((await h.call(other,EVERYDAY)).status,'unavailable');
  await h.begin(w,commute+'，别查以前的记忆');
  assert.equal(dailyHint(h,w),'');assert.equal((await h.call(w,EVERYDAY)).status,'unavailable');
});

const ATTEND='stm_everyday_attendance', attendanceConfig={experimentalEverydayAttendance:true,futureTimeZone:'Asia/Shanghai'};
const mon='2025-12-08T19:30:00+08:00', sun='2025-12-14T10:00:00+08:00';
const hotpot='我这周日要和部门同事一起去吃四川火锅', decline='今天感冒了，这周末部门聚会不能去了', ask='我周日有什么安排来着？';
const attendanceHint=(h,s)=>h.hint(s,'everyday-attendance');

test('attendance: cross-session decline affects only the owner and is reversible',async t=>{
 const h=host(t,attendanceConfig), a=h.createSession('hotpot-mon');
 h.setTime(mon);await h.begin(a,hotpot);assert.match(attendanceHint(h,a),/已记下/u);await h.end(a);h.sessions.delete(a.id);h.reload();
 h.setTime(fri);const b=h.createSession('hotpot-fri');await h.begin(b,decline);
 assert.deepEqual(await h.call(b,ATTEND),{status:'updated',date:'2025-12-14',attendance:'not-attending',message:'记下了，这次部门火锅你不参加。',eventCancelled:false});await h.end(b);
 const c=h.createSession('hotpot-sun');h.setTime(sun);await h.begin(c,ask);
 assert.equal((await h.call(c,ATTEND)).attendance,'not-attending');await h.end(c);
 await h.say(b,'撤回上一句');await h.begin(c,ask);assert.equal((await h.call(c,ATTEND)).attendance,'attending');
 assert.ok(h.opens.includes(a.id));
});

test('attendance: calendar dates use the current weekend, not a guessed nearby date',async t=>{
  const h=host(t,attendanceConfig), a=h.createSession('hotpot-calendar');
  h.setTime(mon);await h.say(a,hotpot);await h.say(a,'我这周六要和部门同事一起去吃火锅');
  h.setTime(fri);
  await h.begin(a,'12月20日的部门火锅，我不去了。');
  assert.equal((await h.call(a,ATTEND)).status,'unavailable');await h.end(a);
  await h.begin(a,'12月13日的部门火锅，我不去了。');
  assert.equal((await h.call(a,ATTEND)).date,'2025-12-13');await h.end(a);
  await h.begin(a,ask);assert.equal((await h.call(a,ATTEND)).attendance,'attending');await h.end(a);
});

test('attendance: ambiguity, illness alone and foreign workspaces never update attendance',async t=>{
 const h=host(t,attendanceConfig), a=h.createSession('gatherings-mon');
 h.setTime(mon);await h.say(a,hotpot);await h.say(a,'我这周六要和部门同事一起去吃火锅');
 h.setTime(fri);const b=h.createSession('gatherings-fri'), foreign=h.createSession('gatherings-other',h.elsewhere);
 await h.begin(b,'最近老是感冒，难受死了');assert.equal(attendanceHint(h,b),'');await h.end(b);
 await h.begin(foreign,decline);assert.equal((await h.call(foreign,ATTEND)).status,'unavailable');
 await h.begin(b,decline);assert.equal((await h.call(b,ATTEND)).status,'clarify');await h.end(b);
 h.setTime(sun);await h.begin(b,ask);assert.equal((await h.call(b,ATTEND)).attendance,'attending');
});

test('native ordering: pre-append daily routing is generic and does not authorize actions',async t=>{
 const h=host(t,{...dailyConfig,...attendanceConfig}), w=h.createSession('routing-source'), g=h.createSession('routing-event-source');
 h.setTime(mon);await h.begin(g,hotpot,{beforeAppend:()=>assert.equal(attendanceHint(h,g),'')});assert.match(attendanceHint(h,g),/已记下/u);await h.end(g);
 h.setTime(wed);await h.begin(w,requestParcel,{beforeAppend:()=>assert.equal(dailyHint(h,w),'')});await h.end(w);
 h.setTime(fri);
 for(const [text,tool,hint,positive] of [[commute,EVERYDAY,dailyHint,'remind'],[decline,ATTEND,attendanceHint,'updated']]){
  const allowed=h.createSession(`routing-${tool}`), foreign=h.createSession(`routing-foreign-${tool}`,h.elsewhere);
  let expectedHint;
  for(const [s,status] of [[foreign,'unavailable'],[allowed,positive]]){
   await h.begin(s,text,{beforeAppend:async()=>{
    const routing=hint(h,s);
    assert.ok(routing.includes(tool));
    if(expectedHint===undefined)expectedHint=routing;
    else assert.equal(routing,expectedHint,'routing must not disclose candidate existence');
    assert.equal((await h.call(s,tool)).status,'unavailable');
   }});
   const after=hint(h,s);
   assert.equal((await h.call(s,tool)).status,status,JSON.stringify({tool,after,opens:h.opens}));
   await h.end(s);
  }
 }
 const refused=h.createSession('routing-refused');
 await h.begin(refused,commute+'，别查以前的记忆',{beforeAppend:()=>assert.equal(dailyHint(h,refused),'')});
 assert.equal((await h.call(refused,EVERYDAY)).status,'unavailable');await h.end(refused);
});

for(const [action,tool,seed,trigger,date,status,when] of [
 ['remind',EVERYDAY,requestParcel,commute,'2025-12-12','remind',wed],
 ['decline',ATTEND,hotpot,decline,'2025-12-14','updated',mon],
]) test(`advisory ${action}: exact confirmation only, withdrawal checked after the await`,async t=>{
 const requests=[];let reply, during, authorized=false;
 const h=host(t,{...dailyConfig,...attendanceConfig},{authorized:()=>authorized,advise:async request=>{
   requests.push(request);if(during)await during();return reply;
 }});
 let next=0;
 async function attempt(text=trigger){
   const s=h.createSession(`advisory-target-${next++}`);
   h.setTime(fri);await h.begin(s,text);
   const result=await h.call(s,tool);await h.end(s);return result;
 }
 const w=h.createSession('advisory-origin');h.setTime(when);await h.say(w,seed);
 assert.equal((await attempt()).status,'unavailable');
 assert.equal(requests.length,0);
 authorized=true;
 for(const invalid of ['{"action":"none","source":null}',JSON.stringify({action,source:'c2'}),JSON.stringify({action,source:'c1',explicit:true})]){
   reply=invalid;assert.equal((await attempt()).status,'unavailable');
 }
 const permitted=JSON.stringify({action,source:'c1'});reply=permitted;
 during=()=>h.say(w,'撤回上一句');
 assert.equal((await attempt()).status,'unavailable');
 assert.equal(requests.length,4);
 during=undefined;
 assert.equal((await attempt()).status,'unavailable');assert.equal(requests.length,4);
 const fresh=h.createSession('advisory-new-origin');h.setTime(when);await h.say(fresh,seed);
 assert.equal((await attempt()).status,status);
 assert.equal((await attempt()).status,'unavailable');
 assert.equal(requests.length,5);
 for(const request of requests)assert.deepEqual(request,{text:trigger,candidates:[{id:'c1',action,date}]});
});

test('daily reminder: the source itself can be withdrawn before cross-session lookup',async t=>{
  const h=host(t,dailyConfig), w=h.createSession('reminder-wed');
  h.setTime(wed);await h.say(w,requestParcel);await h.say(w,'撤回上一句');
  const s=h.createSession('reminder-fri');h.setTime(fri);await h.begin(s,commute);
  assert.equal(dailyHint(h,s),'');assert.equal((await h.call(s,EVERYDAY)).status,'unavailable');
});
