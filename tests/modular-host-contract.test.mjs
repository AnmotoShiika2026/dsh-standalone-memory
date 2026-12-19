// Public-entry contract tests for the legacy modular host entry.
// Only the synthetic companion host and public exports of index.mjs are used:
// no internal module imports, SQLite probes, source snapshots or real host data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {host} from './companion-probe-host.mjs';

const RECALL = 'stm_recall_current';
const PRIVATE = 'stm_private_status';
const IMPORT = 'stm_import_session';
const ARCHIVE_STATUS = 'stm_archive_status';
const ARCHIVE = 'stm_archive';
const ARCHIVE_GET = 'stm_archive_get';
const CONTEXT = 'stm_recall_context';
const SEMANTIC = 'stm_semantic';
const HISTORY = 'stm_history';
const SAVE = 'stm_save';
const SEARCH = 'stm_search';
const READ = 'stm_read';
const CORRECT = 'stm_correct';
const FORGET = 'stm_forget';

// Only Windows registers the private vault. Ordinary archive filtering remains active.
const WIN32_PRIVATE = process.platform === 'win32';

const DEFAULT_TOOLS = [
  RECALL, ...(WIN32_PRIVATE ? [PRIVATE] : []), IMPORT, ARCHIVE_STATUS, ARCHIVE, ARCHIVE_GET, CONTEXT,
  SEMANTIC, HISTORY, SAVE, SEARCH, READ, CORRECT, FORGET,
];
const WITHOUT = (...names) => DEFAULT_TOOLS.filter(name => !names.includes(name));
const WITH_EVERYDAY = (...names) => {
  const at = DEFAULT_TOOLS.indexOf(CONTEXT) + 1;
  return [...DEFAULT_TOOLS.slice(0, at), ...names, ...DEFAULT_TOOLS.slice(at)];
};

const RECALL_HINT = {name: 'standalone-memory:recall-hint', order: 950};
const PRIVATE_CONSENT = {name: 'standalone-memory:private-consent', order: 949};
const CONTEXT_HINT = {name: 'standalone-memory:context-hint', order: 951};
const REMINDER_HINT = {name: 'standalone-memory:everyday-reminder', order: 952};
const ATTENDANCE_HINT = {name: 'standalone-memory:everyday-attendance', order: 953};
const LOCAL_HISTORY_HINT = {name: 'standalone-memory:local-history-hint', order: 952};
const DEFAULT_SECTIONS = [RECALL_HINT, ...(WIN32_PRIVATE ? [PRIVATE_CONSENT] : []), CONTEXT_HINT];
const SECTIONS_WITHOUT = (...names) => DEFAULT_SECTIONS.filter(s => !names.includes(s.name));

function workspace(t) {
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), 'modular-host-contract-')));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = cwd;
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    rmSync(cwd, {recursive: true, force: true, maxRetries: 8, retryDelay: 100});
  });
  return cwd;
}

// Wrap the synthetic host's registration points and live hook dispatch. The
// wrappers only observe: every original callback is still awaited unchanged.
function instrument(ctx, cwd, rec, profileName) {
  let hookSequence = 0;
  const originalOn = ctx.on.bind(ctx);
  ctx.on = (key, fn) => {
    const id = hookSequence++;
    rec.hooks.push({id, key});
    if (key === 'agent/pre-step') {
      return originalOn(key, async (payload, next) => {
        rec.trace?.push('enter:agent/pre-step:' + id);
        try { return await fn(payload, next); }
        finally { rec.trace?.push('exit:agent/pre-step:' + id); }
      });
    }
    if (key === 'session/event') {
      return originalOn(key, async (...args) => {
        rec.trace?.push('session/event:' + id + ':' + args[1]?.type);
        return await fn(...args);
      });
    }
    if (key === 'agent/inbox/claimed') {
      return originalOn(key, async (...args) => {
        rec.trace?.push('agent/inbox/claimed:' + id);
        return await fn(...args);
      });
    }
    return originalOn(key, async (...args) => {
      rec.trace?.push(key + ':' + id);
      return await fn(...args);
    });
  };

  const originalRegister = ctx.tools.register.bind(ctx.tools);
  ctx.tools.register = tool => {
    rec.toolNames.push(tool.name);
    return originalRegister(tool);
  };

  const originalContext = ctx.systemPrompt.context.bind(ctx.systemPrompt);
  ctx.systemPrompt.context = section => {
    rec.sections.push({name: section.name, order: section.order});
    return originalContext(section);
  };

  const originalGet = ctx.get;
  ctx.get = key => {
    if (key === 'profileContext' && profileName) return {name: profileName, dir: cwd};
    const value = originalGet(key);
    if (key === 'settings') {
      return {
        ...value,
        configure(options) {
          rec.settingsCalls.push(options);
          return value.configure?.(options);
        },
      };
    }
    return value;
  };
  ctx.inject = deps => { rec.injects.push([...deps]); };
}

async function createHost(t, cwd, {mode = 'apply', options = {}, profile, trace = false} = {}) {
  const rec = {
    hooks: [], toolNames: [], sections: [], settingsCalls: [], injects: [],
    trace: trace ? [] : null,
  };
  // Resolve the public entry after DSH_HOME points at this test's scratch root.
  const {apply, applyWithEverydayAdvisory} = await import('../index.mjs');
  const h = host((ctx, passedConfig) => {
    instrument(ctx, cwd, rec, profile);
    if (mode === 'default') return apply(ctx, {});
    if (mode === 'trial') return applyWithEverydayAdvisory(ctx, passedConfig, undefined, true);
    if (mode === 'paged') return applyWithEverydayAdvisory(ctx, passedConfig, undefined, false, true);
    return apply(ctx, passedConfig);
  }, cwd, options);
  return {h, rec};
}

// Two-way check of the real platform gate: win32 exposes the private vault
// surface, and non-Windows hosts must not register any of it.
function assertPrivateSurface(h, rec) {
  const label = process.platform + ' private surface';
  assert.equal(rec.toolNames.includes(PRIVATE), WIN32_PRIVATE, label + ': status tool registration');
  assert.equal(h.tools.has(PRIVATE), WIN32_PRIVATE, label + ': host-visible status tool');
  assert.equal(rec.sections.some(section => section.name === PRIVATE_CONSENT.name), WIN32_PRIVATE, label + ': consent section registration');
  assert.equal(h.sections.some(section => section.name === PRIVATE_CONSENT.name), WIN32_PRIVATE, label + ': host-visible consent section');
}

const CASES = [
  {
    label: 'apply(ctx, {}) defaults',
    mode: 'default',
    expectedTools: DEFAULT_TOOLS,
    expectedSections: DEFAULT_SECTIONS,
  },
  {
    label: 'all five non-isolation switches explicitly true',
    options: {conversationArchive: true, autoCapture: true, autoRecall: true, historyLookup: true, legacyImport: true},
    expectedTools: DEFAULT_TOOLS,
    expectedSections: DEFAULT_SECTIONS,
  },
  {
    label: 'conversationArchive:false closes archive capture and dependent recall',
    options: {conversationArchive: false},
    expectedTools: WITHOUT(IMPORT, CONTEXT),
    expectedSections: SECTIONS_WITHOUT(CONTEXT_HINT.name),
  },
  {
    label: 'autoCapture:false closes automatic capture and current recall',
    options: {autoCapture: false},
    expectedTools: WITHOUT(CONTEXT),
    expectedSections: SECTIONS_WITHOUT(CONTEXT_HINT.name),
  },
  {
    label: 'autoRecall:false closes current-preference and context recall',
    options: {autoRecall: false},
    expectedTools: WITHOUT(RECALL, CONTEXT),
    expectedSections: SECTIONS_WITHOUT(RECALL_HINT.name, CONTEXT_HINT.name),
  },
  {
    label: 'historyLookup:false closes history, semantic, context and archive lookup',
    options: {historyLookup: false},
    expectedTools: WITHOUT(CONTEXT, SEMANTIC, HISTORY, ARCHIVE, ARCHIVE_GET),
    expectedSections: SECTIONS_WITHOUT(CONTEXT_HINT.name),
  },
  {
    label: 'legacyImport:false closes only session import',
    options: {legacyImport: false},
    expectedTools: WITHOUT(IMPORT),
    expectedSections: DEFAULT_SECTIONS,
  },
  {
    label: 'experimentalEverydayReminder:true is explicit opt-in',
    options: {experimentalEverydayReminder: true},
    expectedTools: WITH_EVERYDAY('stm_everyday_reminder'),
    expectedSections: [...DEFAULT_SECTIONS, REMINDER_HINT],
  },
  {
    label: 'experimentalEverydayAttendance:true is explicit opt-in',
    options: {experimentalEverydayAttendance: true},
    expectedTools: WITH_EVERYDAY('stm_everyday_attendance'),
    expectedSections: [...DEFAULT_SECTIONS, ATTENDANCE_HINT],
  },
  {
    label: 'both everyday experiments opt in in declaration order',
    options: {experimentalEverydayReminder: true, experimentalEverydayAttendance: true},
    expectedTools: WITH_EVERYDAY('stm_everyday_reminder', 'stm_everyday_attendance'),
    expectedSections: [...DEFAULT_SECTIONS, REMINDER_HINT, ATTENDANCE_HINT],
  },
  {
    label: 'experimental flags stay closed when archive capture is closed',
    options: {conversationArchive: false, experimentalEverydayReminder: true, experimentalEverydayAttendance: true},
    expectedTools: WITHOUT(IMPORT, CONTEXT),
    expectedSections: SECTIONS_WITHOUT(CONTEXT_HINT.name),
  },
  {
    label: 'sessionIsolation:true changes storage, not the tool surface',
    options: {sessionIsolation: true},
    expectedTools: DEFAULT_TOOLS,
    expectedSections: DEFAULT_SECTIONS,
  },
  {
    label: 'all five switches off retains manual tools and platform-specific storage',
    options: {conversationArchive: false, autoCapture: false, autoRecall: false, historyLookup: false, legacyImport: false},
    expectedTools: [...(WIN32_PRIVATE ? [PRIVATE] : []), ARCHIVE_STATUS, SAVE, SEARCH, READ, CORRECT, FORGET],
    expectedSections: WIN32_PRIVATE ? [PRIVATE_CONSENT] : [],
  },
];

for (const entry of CASES) test('tool and section registration: ' + entry.label, async t => {
  const cwd = workspace(t);
  const {h, rec} = await createHost(t, cwd, {mode: entry.mode, options: entry.options});
  const sectionShape = list => list.map(section => ({name: section.name, order: section.order}));
  assert.deepEqual(rec.toolNames, entry.expectedTools, 'tool registration order');
  assert.deepEqual([...h.tools.keys()], entry.expectedTools, 'host-visible tools');
  assert.deepEqual(rec.sections, entry.expectedSections, 'section registration order');
  assert.deepEqual(sectionShape(h.sections), entry.expectedSections, 'host-visible sections');
  assertPrivateSurface(h, rec);
  assert.equal(h.warnings, 0);
});

test('settings and console injection are wired once without enabling automatic settings', async t => {
  const cwd = workspace(t);
  const {h, rec} = await createHost(t, cwd, {mode: 'default'});
  assert.deepEqual(rec.settingsCalls, [{auto: false}]);
  assert.deepEqual(rec.injects, [['connection', 'webServer']]);
  assert.equal(h.warnings, 0);
});

test('all declared hooks fire in contract order for a complete synthetic turn', async t => {
  const cwd = workspace(t);
  const {h, rec} = await createHost(t, cwd, {mode: 'default', trace: true});
  const countByKey = {};
  for (const {key} of rec.hooks) countByKey[key] = (countByKey[key] ?? 0) + 1;
  // private-host.mjs adds one handler at each of these keys on win32 only.
  assert.deepEqual(countByKey, {
    'session/created': 1,
    'session/event': WIN32_PRIVATE ? 11 : 10,
    'agent/inbox/claimed': WIN32_PRIVATE ? 10 : 9,
    'agent/pre-step': WIN32_PRIVATE ? 3 : 2,
  }, 'win32 includes one private-consent hook per claimed, pre-step and session/event; non-Windows includes none');
  const sessionEventIds = rec.hooks.filter(hook => hook.key === 'session/event').map(hook => hook.id);
  const claimedIds = rec.hooks.filter(hook => hook.key === 'agent/inbox/claimed').map(hook => hook.id);
  const preStepIds = rec.hooks.filter(hook => hook.key === 'agent/pre-step').map(hook => hook.id);
  const sessionBlock = type => sessionEventIds.map(id => 'session/event:' + id + ':' + type);
  const claimedBlock = () => claimedIds.map(id => 'agent/inbox/claimed:' + id);
  const preStepBlock = () => [
    ...preStepIds.map(id => 'enter:agent/pre-step:' + id),
    ...[...preStepIds].reverse().map(id => 'exit:agent/pre-step:' + id),
  ];

  const turn = await h.admit('contract-turn', '普通的一句话。');
  const expectedAdmitted = [
    ...sessionBlock('turn/start'),
    ...claimedBlock(),
    ...preStepBlock(),
    ...sessionBlock('user/message'),
    ...sessionBlock('step/start'),
  ];
  assert.deepEqual(rec.trace, expectedAdmitted, 'admission order: event handling, claim, nested pre-step, then user admission');
  assert.deepEqual(turn.prompts, []);
  await turn.finish('好的。');
  assert.deepEqual(rec.trace, [
    ...expectedAdmitted,
    ...sessionBlock('assistant/message'),
    ...sessionBlock('step/end'),
    ...sessionBlock('turn/end'),
  ]);
  assert.equal(h.warnings, 0);
});

test('equivalent admitted questions keep the recall hint stable, but refusal omits it', async t => {
  const {h} = await createHost(t, workspace(t), {mode: 'default', options: {legacyImport: false}});
  const fact = '我的观星手套一直喜欢绒布。';
  const ask = '我的观星手套现在喜欢哪种？';
  let session;
  async function promptFor(text) {
    if (session) session.surface.nodes.length = 0;
    const turn = await h.admit('synthetic-prefix', text);
    session = turn.s;
    await turn.finish('知道了。');
    return turn.prompts;
  }
  assert.deepEqual(await promptFor(fact), []);
  const first = await promptFor(ask);
  assert.equal(first.length, 1);
  assert.match(first[0], /stm_recall_current/);
  assert.ok(!first[0].includes(fact));
  assert.deepEqual(await promptFor(ask), first);
  assert.deepEqual(await promptFor('别查我的旧记录。' + ask), []);
  assert.equal(h.warnings, 0);
});

test('default apply does not opt into everyday experiments or internal synthetic trials', async t => {
  const cwd = workspace(t);
  const plain = await createHost(t, cwd, {mode: 'default', trace: true, profile: 'probe-default'});
  assert.equal(plain.h.tools.has('stm_everyday_reminder'), false);
  assert.equal(plain.h.tools.has('stm_everyday_attendance'), false);
  assert.deepEqual(plain.rec.sections, DEFAULT_SECTIONS);
  assert.equal(plain.rec.hooks.filter(hook => hook.key === 'agent/pre-step').length, WIN32_PRIVATE ? 3 : 2);
  assertPrivateSurface(plain.h, plain.rec);
  await (await plain.h.admit('probe-session', '普通的一句话。')).finish('好的。');
  assert.equal(plain.h.warnings, 0);

  // Unknown config keys must not impersonate the explicit synthetic seam.
  const accidental = await createHost(t, cwd, {
    mode: 'apply', options: {lookupTrial: true, pagedProjection: true}, profile: 'probe-accidental',
  });
  assert.deepEqual(accidental.rec.toolNames, DEFAULT_TOOLS);
  assert.deepEqual(accidental.rec.sections, DEFAULT_SECTIONS);
  assert.equal(accidental.rec.hooks.filter(hook => hook.key === 'agent/pre-step').length, WIN32_PRIVATE ? 3 : 2);
  assertPrivateSurface(accidental.h, accidental.rec);
  await (await accidental.h.admit('probe-session', '普通的一句话。')).finish('好的。');
  assert.equal(accidental.h.warnings, 0);
});

test('the local-history trial seam is opt-in only through applyWithEverydayAdvisory', async t => {
  const cwd = workspace(t);
  const {h, rec} = await createHost(t, cwd, {mode: 'trial', profile: 'probe-trial'});
  assert.deepEqual(rec.toolNames, DEFAULT_TOOLS);
  assert.deepEqual(rec.sections, [...DEFAULT_SECTIONS, LOCAL_HISTORY_HINT]);
  assert.equal(rec.hooks.filter(hook => hook.key === 'agent/pre-step').length, WIN32_PRIVATE ? 4 : 3);
  assertPrivateSurface(h, rec);
  assert.equal(h.warnings, 0);
});


for (const unload of [false, true]) test('local history after pre-step, unload=' + unload, async t => {
  const cwd = workspace(t);
  const {applyWithEverydayAdvisory} = await import('../index.mjs');
  const {default: core} = await import('../core.cjs');
  const cleanups = [];
  let reads = 0;
  t.mock.method(core.Store, 'readHistoryFile', () => { reads++; throw Error('probe'); });
  const h = host((ctx, config) => {
    ctx.effect = setup => cleanups.push(setup());
    applyWithEverydayAdvisory(ctx, config, undefined, true);
    ctx.on('agent/pre-step', async (_, next) => {
      const decision = await next();
      if (unload) for (const stop of cleanups) stop();
      return decision;
    });
  }, cwd);
  await h.admit('pending-history', '帮我翻一下前面的聊天，我说花市买的风铃是什么颜色？');
  assert.equal(reads, unload ? 0 : 1);
});

test('512-entry preference projection stays off by default and opens only via the paged seam', {timeout: 240000}, async t => {
  const cwd = workspace(t);
  const sid = 'paged-owner';
  const fact = '我的晨间饮品一直喜欢红茶。';
  const question = '我的晨间饮品现在喜欢什么？';
  const fillers = 512;
  async function scenario(mode, profile) {
    const {h} = await createHost(t, cwd, {mode, options: {legacyImport: false}, profile});
    const first = await h.admit(sid, fact);
    await first.finish('好的。');
    first.s.surface.nodes.length = 0;
    for (let i = 0; i < fillers; i++) {
      const turn = await h.admit(sid, '普通闲聊，第' + i + '条。');
      await turn.finish('好的。');
      turn.s.surface.nodes.length = 0;
    }
    const asked = await h.admit(sid, question);
    const rows = JSON.parse(await h.tools.get(RECALL).execute({}, {
      agent: asked.agent, signal: new AbortController().signal,
    }));
    await asked.finish('红茶。');
    assert.equal(h.warnings, 0);
    return {rows, prompts: asked.prompts};
  }
  const off = await scenario('apply', 'probe-paging-off');
  assert.deepEqual(off.rows, [], 'unpaged default fails closed beyond 512 permits');
  assert.deepEqual(off.prompts, [], 'no current-preference hint when projection is unknown');
  const on = await scenario('paged', 'probe-paging-on');
  assert.equal(on.rows.length, 1);
  assert.equal(on.rows[0].summary, fact);
  assert.equal(on.rows[0].currentValue, '红茶');
  assert.equal(on.prompts.length, 1, 'paged projection emits the registered current-preference hint');
});

test('public entry routes permitted quotes through the default semantic pool only', async t => {
  const cwd = workspace(t);
  const {default: core} = await import('../core.cjs');
  const pool = t.mock.method(core.Store.prototype, 'semanticPool');
  const hybrid = t.mock.method(core.Store.prototype, 'semanticHybridPool');
  const {h} = await createHost(t, cwd, {options:{experimentalLocalHybrid:true}, profile:'probe-semantic'});
  const text = '我的晨间饮品一直喜欢红茶。';
  const fact = await h.admit('owner', text);
  await fact.finish('好的。');
  const query = await h.admit('owner', '请在本项目语义检索：晨间饮品');
  const call = async () => JSON.parse(await h.tools.get(SEMANTIC).execute({}, {agent:query.agent}));
  const answer = await call();
  assert.equal(answer.status, 'candidates');
  assert.equal(answer.claimStatus, 'candidates_only');
  assert.equal(answer.candidates.length, 1);
  const [hit] = answer.candidates;
  assert.equal(hit.excerpt, text);
  assert.equal(hit.source.sessionId, 'owner');
  assert.equal(hit.source.seq, fact.user);
  assert.ok(pool.mock.callCount() > 0);
  assert.ok(pool.mock.calls.every(c => c.arguments[0] === 64));
  assert.equal(hybrid.mock.callCount(), 0);
  assert.equal((await call()).status, 'not_requested');
});

test('repeated apply instances keep tool registrations, traces and stored memory isolated', async t => {
  const cwd = workspace(t);
  const first = await createHost(t, cwd, {mode: 'default', trace: true, profile: 'probe-instance-a'});
  const second = await createHost(t, cwd, {mode: 'default', trace: true, profile: 'probe-instance-b'});
  assert.notEqual(first.h.tools.get(SAVE), second.h.tools.get(SAVE), 'each apply registers its own tool object');
  assert.deepEqual(first.rec.toolNames, DEFAULT_TOOLS);
  assert.deepEqual(second.rec.toolNames, DEFAULT_TOOLS);
  assertPrivateSurface(first.h, first.rec);
  assertPrivateSurface(second.h, second.rec);
  assert.notEqual(first.h.sections[0], second.h.sections[0], 'each apply registers its own sections');
  const signal = new AbortController().signal;
  const message = '我在花市买的风铃是浅绿色的。';

  const a = await first.h.admit('same-session', message);
  const saved = JSON.parse(await first.h.tools.get(SAVE).execute({text: message}, {agent: a.agent, signal}));
  assert.ok(saved?.id, 'first instance saves its own memory');
  // Reads are gated to an active human envelope; call while this turn is current.
  const readFirst = JSON.parse(await first.h.tools.get(READ).execute({id: saved.id}, {agent: a.agent, signal}));
  assert.equal(readFirst.id, saved.id);
  assert.equal(readFirst.sourceStatus, 'verified');
  await a.finish('好的。');
  assert.ok(first.rec.trace.length > 0);
  assert.deepEqual(second.rec.trace, [], 'second instance observes none of the first instance events');

  const b = await second.h.admit('same-session', '普通的一句话。');
  const readSecond = JSON.parse(await second.h.tools.get(READ).execute({id: saved.id}, {agent: b.agent, signal}));
  assert.equal(readSecond, null, 'second instance store does not contain the first instance memory');
  await b.finish('好的。');
  assert.ok(second.rec.trace.length > 0);
  assert.equal(first.h.warnings, 0);
  assert.equal(second.h.warnings, 0);
});

for (const autoRecall of [true, false]) test('sessionIsolation keeps workspace history lookups inside the current session, autoRecall=' + autoRecall, async t => {
  const cwd = workspace(t);
  const peerText = '我在夜市买的杯垫是红色的。';
  const question = '请在本工作区查找含有“红色”的原话。';
  async function lookup(isolated, profile) {
    const {h} = await createHost(t, cwd, {mode: 'apply', options: {sessionIsolation: isolated, autoRecall}, profile});
    assert.equal(h.tools.has(RECALL), autoRecall);
    const peer = await h.admit('owner-session', peerText);
    await peer.finish('我建议选绿色的杯垫。');
    const asker = await h.admit('asker-session', question);
    const result = JSON.parse(await h.tools.get(HISTORY).execute({}, {
      agent: asker.agent, signal: new AbortController().signal,
    }));
    await asker.finish('好的。');
    assert.equal(h.warnings, 0);
    return result;
  }
  const shared = await lookup(false, 'probe-shared-history');
  assert.ok(shared.results.some(row => row.text === peerText), 'default workspace lookup reaches the peer session');

  const isolated = await lookup(true, 'probe-isolated-history');
  assert.equal(isolated.workspaceSearched, false);
  assert.deepEqual(isolated.results, [], 'isolated session does not see peer workspace history');
});

test('manual save rejects a native withdrawal without a receipt', async t => {
  const cwd = workspace(t);
  const {h} = await createHost(t, cwd);
  const text = '海边拍的照片放在橙色信封里。';
  const a = await h.admit('withdrawal', text);
  await a.finish('收到。');
  // A replayed native event has no live claim, and therefore no withdrawal receipt.
  const {events} = a.s;
  events.push({seq:events.length, time:Date.now(), type:'user/message', surfaceOp:'append',
    data:{id:'offline-retraction',role:'user',source:{kind:'user'},content:[{type:'text',text:'撤回上一句。'}]}});
  const b = await h.admit('withdrawal', '请保存之前那条原文。');
  await assert.rejects(h.tools.get(SAVE).execute({text}, {agent:b.agent}), {code:'STM_PRIVACY_BOUNDARY'});
  await b.finish('没有保存。');
});

test('failed policy initialization leaves no host registrations', async t => {
  const cwd = workspace(t);
  const dir = join(cwd, 'data', 'dsh-standalone-memory');
  mkdirSync(dir, {recursive:true});
  const key = createHash('sha256').update('probe').digest('hex');
  writeFileSync(join(dir, 'import-' + key + '.policy'), 'invalid SQLite policy');
  const {apply} = await import('../index.mjs');
  const effects = [];
  assert.throws(() => host((ctx, config) => {
    ctx.on = key => effects.push(key);
    ctx.tools.register = tool => effects.push(tool.name);
    ctx.systemPrompt.context = section => effects.push(section.name);
    apply(ctx,config);
  }, cwd), /not a database/);
  assert.deepEqual(effects, []);
});

test('manual save permits a different source after a resolved withdrawal', async t => {
  const cwd = workspace(t);
  const {h} = await createHost(t, cwd);
  const text = '旅途的照片放在橙色信封里。';
  const first = await h.admit('resolved', text);
  await first.finish('收到。');
  const second = await h.admit('resolved', '我平时喝绿茶。');
  await second.finish('好的。');
  const retract = await h.admit('resolved', '撤回上一句。');
  await retract.finish('收到。');
  const last = await h.admit('resolved', '请记住先前提到的照片位置。');
  const saved = JSON.parse(await h.tools.get(SAVE).execute({text}, {agent:last.agent}));
  assert.ok(saved.id);
  const row = JSON.parse(await h.tools.get(READ).execute({id:saved.id}, {agent:last.agent}));
  assert.equal(row.sourceStatus, 'verified');
  assert.equal(row.text, text);
  await last.finish('已保存。');
});

for (const shape of ['baseline', 'unknown-form', 'invalid-scope', 'not-appended']) {
  test('first original can be withdrawn only across recognized DSH instruction baseline: ' + shape, async t => {
    const cwd = workspace(t);
    const {h} = await createHost(t, cwd);
    const text = '我把合成果篮放在矮柜里。';
    const first = await h.admit('first-quote-withdrawal', '请记住：' + text);
    const saved = JSON.parse(await h.tools.get(SAVE).execute({text}, {agent:first.agent}));
    assert.ok(saved.id);
    const source={
      kind:'agent-instructions', form:shape==='unknown-form'?'unknown':'instructions', baseline:true,
      baselineIdentity:'fixture', changes:[{action:'set', scope:shape==='invalid-scope'?'bad':'.\0AGENTS.md',
        path:'AGENTS.md', digest:'a'.repeat(40)}],
    };
    const event={seq:first.s.seq,time:Date.now(),type:'user/message',
      data:{id:'host-instructions',role:'user',source,content:[{type:'text',text:'Synthetic host instructions.'}]}};
    if (shape!=='not-appended') event.surfaceOp='append';
    first.s.events.push(event);
    await first.finish('收到。');
    const second=await h.admit('first-quote-withdrawal','撤回上一句。');
    const result=JSON.parse(await h.tools.get(FORGET).execute({}, {agent:second.agent}));
    const row=JSON.parse(await h.tools.get(READ).execute({id:saved.id}, {agent:second.agent}));
    if (shape==='baseline') {
      assert.deepEqual(result,{deleted:true,status:'deleted'});
      assert.equal(row,null);
    } else {
      assert.equal(result.deleted,false);
      assert.equal(row?.id,saved.id);
    }
    await second.finish('测试结束。');
  });
}

const unreadable = new Proxy({}, {get() { throw Error('read after deactivation'); }});
async function assertInactive(listeners, middleware) {
  assert.deepEqual(listeners.map(([key]) => key), ['agent/inbox/claimed',
    ...(middleware ? ['agent/pre-step'] : []), 'session/event']);
  for (const [key, fn] of listeners) {
    if (key === 'agent/pre-step') {
      let calls = 0;
      assert.equal(await fn(unreadable, () => { calls++; return 'continued'; }), 'continued');
      assert.equal(calls, 1);
    } else await fn(unreadable, unreadable);
  }
}

for (const [id, tool, section] of [
  ['context', CONTEXT, CONTEXT_HINT.name],
  ['semantic', SEMANTIC],
  ['reminder', 'stm_everyday_reminder', REMINDER_HINT.name],
  ['attendance', 'stm_everyday_attendance', ATTENDANCE_HINT.name],
]) test('partial feature registration fails closed: ' + id, async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const warnings = [], listeners = [];
  const h = host((ctx, config) => {
    ctx.logger.warn = message => warnings.push(message);
    const on = ctx.on.bind(ctx), register = ctx.tools.register.bind(ctx.tools);
    ctx.on = (name, fn) => { listeners.push([name, fn]); return on(name, fn); };
    ctx.tools.register = entry => {
      register(entry);
      if (entry.name === tool) throw Error('synthetic private detail');
      if (!warnings.length) listeners.length = 0;
    };
    apply(ctx, config);
  }, cwd, {experimentalEverydayReminder:true, experimentalEverydayAttendance:true});
  assert.deepEqual(warnings, ['standalone-memory: ' + id + ' failed']);
  await assertInactive(listeners.slice(0, id === 'context' ? 3 : 2), id === 'context');
  if (section) assert.equal(h.sections.find(s=>s.name===section).text(unreadable), '');
  await assert.rejects(h.tools.get(tool).execute({}, unreadable), /unavailable/);
  const text = '我的旅行手册放在茶几下面。';
  const turn = await h.admit('partial', text);
  const exec = {agent:turn.agent};
  const saved = JSON.parse(await h.tools.get(SAVE).execute({text}, exec));
  assert.ok(saved.id);
  assert.equal(JSON.parse(await h.tools.get(READ).execute({id:saved.id}, exec)).text, text);
  await turn.finish('收到。');
});

test('unload revokes retained feature handlers and pending tool delivery', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const cleanups = [], handlers = new Map();
  const h = host((ctx, config) => {
    const on = ctx.on.bind(ctx), register = ctx.tools.register.bind(ctx.tools);
    let pending = [];
    ctx.effect = setup => cleanups.push(setup());
    ctx.on = (key, fn) => { pending.push([key, fn]); return on(key, fn); };
    ctx.tools.register = tool => { handlers.set(tool.name, pending); pending = []; register(tool); };
    apply(ctx, config);
  }, cwd, {experimentalEverydayReminder:true, experimentalEverydayAttendance:true});
  const tools = [CONTEXT, SEMANTIC, 'stm_everyday_reminder', 'stm_everyday_attendance'];
  const call = () => h.tools.get(SEMANTIC).execute({}, {agent:{id:'no-session'}});
  assert.equal(JSON.parse(await call()).status, 'not_requested');
  const pending = call();
  const middleware = handlers.get(CONTEXT).find(([name]) => name === 'agent/pre-step')[1];
  const decision = {kind:'enter', messages:[]};
  const waiting = middleware(unreadable, async () => decision);
  assert.ok(cleanups.length);
  for (const dispose of cleanups.reverse()) { dispose(); dispose(); }
  await assert.rejects(pending, /unavailable/);
  assert.equal(await waiting, decision);
  for (const name of tools) {
    await assertInactive(handlers.get(name), name === CONTEXT);
    await assert.rejects(h.tools.get(name).execute({}, unreadable), /unavailable/);
  }
  for (const hint of [CONTEXT_HINT, REMINDER_HINT, ATTENDANCE_HINT]) {
    assert.equal(h.sections.find(s => s.name === hint.name).text(unreadable), '');
  }
});

for (const mode of ['failed startup', 'unload', 'effect failure', 'immediate unload']) test('core callbacks revoked after ' + mode, async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const hooks = [], tools = [], sections = [], cleanups = [];
  let installConsole;
  const start = () => host((ctx, config) => {
    ctx.on = (key, fn) => hooks.push([key, fn]);
    ctx.inject = (_deps, setup) => { installConsole = setup; };
    ctx.tools.register = tool => {
      tools.push(tool);
      if (mode === 'failed startup' && tool.name === READ) throw Error('late registration');
    };
    ctx.systemPrompt.context = section => sections.push(section);
    ctx.effect = setup => {
      cleanups.push(setup());
      if (mode === 'immediate unload') cleanups.at(-1)();
      if (mode === 'effect failure') throw Error('effect rejected');
    };
    apply(ctx, config);
  }, cwd);
  if (mode === 'unload') {
    start();
    assert.ok(cleanups.length);
    for (const dispose of cleanups.reverse()) { dispose(); dispose(); }
  } else if (mode === 'immediate unload') start();
  else assert.throws(start, {code:mode === 'failed startup' ? 'host_tool_unavailable' : 'host_lifecycle_unavailable'});
  assert.ok(tools.some(t => t.name === SAVE));
  for (const tool of tools) await assert.rejects(async () => tool.execute({}, unreadable), /unavailable/, tool.name);
  assert.ok(hooks.length && sections.length);
  for (const section of sections) assert.equal(section.text(unreadable), '');
  for (const [key, fn] of hooks) {
    if (key === 'agent/pre-step') assert.equal(await fn(unreadable, () => 42), 42);
    else await fn(unreadable, unreadable);
  }
  assert.equal(installConsole(unreadable), undefined);
});

test('owner console stops delivering requests on unload', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const peer = {principal:{kind:'owner'}};
  let dispatch, dispose;
  const services = {
    connection: {browserPeer:peer, register(_scope, _route, callback) { dispatch = callback; }},
    webServer: {host:'127.0.0.1', server:{address:()=>({address:'127.0.0.1'})}},
  };
  host((ctx, config) => {
    ctx.inject = (_deps, setup) => setup({get:key => services[key]});
    ctx.effect = setup => { dispose = setup(); };
    apply(ctx, config);
  }, cwd);
  const call = () => dispatch('dispatch', {op:'cachedDirectory'}, new AbortController().signal, peer);
  assert.equal((await call()).value.ok, true);
  const pending = call();
  dispose();
  for (const request of [pending, call()]) {
    assert.deepEqual(await request, {ok:true,value:{ok:false,error:'unavailable'}});
  }
});

test('missing lifecycle fails before settings and registration; duplicate apply cannot configure twice', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  let configurations = 0;
  host(ctx => {
    ctx.get('settings').configure = () => { configurations++; };
    const incomplete = {...ctx, effect:undefined};
    assert.throws(()=>apply(incomplete),{code:'host_lifecycle_missing'});
    assert.equal(configurations,0);
    apply(ctx);
    assert.throws(()=>apply(ctx),{code:'host_memory_rejected'});
    assert.equal(configurations,1);
  },cwd);
});

test('optional console registration failure cannot activate its handler or take down memory', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const peer = {principal:{kind:'owner'}};
  let handler;
  const services = {connection:{browserPeer:peer, register(_ctx,_path,fn){handler=fn;throw Error('private');}},
    webServer:{host:'127.0.0.1',server:{address:()=>({address:'127.0.0.1'})}}};
  const h = host((ctx,config)=>{ctx.inject=(_,setup)=>setup({get:k=>services[k]});apply(ctx,config);},cwd);
  assert.equal(h.warnings,1);
  assert.ok(h.tools.has(SAVE));
  assert.equal((await handler('dispatch',{op:'cachedDirectory'},new AbortController().signal,peer)).value.ok,false);
});

for (const reason of ['inactive','invalid','badEvent']) test('runtime invalidation is sticky: '+reason, async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  let active = true;
  const h = host((ctx,config)=>{ctx.isActive=()=>active;apply(ctx,config);},cwd);
  if (reason==='badEvent') await h.emit('session/event', {}, {type:'turn/end',seq:-1});
  else active = reason==='inactive' ? false : Promise.resolve(false);
  await assert.rejects(h.tools.get(SAVE).execute({},unreadable), /unavailable/);
  active = true;
  await assert.rejects(h.tools.get(SAVE).execute({},unreadable), /unavailable/);
});

test('a second apply on the same context is rejected before another registration', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const names = [];
  host((ctx) => {
    ctx.tools.register = tool => names.push(tool.name);
    apply(ctx, {});
    const before = names.length;
    assert.throws(() => apply(ctx, {}), error => error.code === 'host_memory_rejected' && !/session|path|database/i.test(error.message));
    assert.equal(names.length, before);
  }, cwd);
});

test('a failed apply claims the context before another registration', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const names = [];
  host((ctx) => {
    ctx.tools.register = tool => {
      names.push(tool.name);
      if (tool.name === 'stm_read') throw new Error('late registration');
    };
    assert.throws(() => apply(ctx, {}), {code:'host_tool_unavailable'});
    const before = names.length;
    assert.ok(before > 0);
    assert.throws(() => apply(ctx, {}), error => error.code === 'host_memory_rejected');
    assert.equal(names.length, before);
  }, cwd);
});

for (const mode of ['unload','startup','feature']) test('subscription ownership: '+mode, async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const registered = [], released = [], warnings = [];
  let stop, atFailure;
  const start = () => host((ctx, config) => {
    ctx.effect = setup => { stop = setup(); };
    ctx.logger.warn = text => warnings.push(text);
    ctx.on = name => {
      const index = registered.push(name) - 1;
      return () => {
        released.push(index);
        if (index === 0) throw Error('private cleanup');
        if (index === 1) return Promise.reject(Error('private rejection'));
      };
    };
    const register = ctx.tools.register.bind(ctx.tools);
    ctx.tools.register = tool => {
      if (mode === 'startup' && tool.name === READ) throw Error('startup');
      if (mode === 'feature' && tool.name === SEMANTIC) {
        atFailure = registered.length;
        throw Error('optional');
      }
      register(tool);
    };
    apply(ctx,config);
  },cwd);
  if (mode === 'startup') assert.throws(start, {code:'host_tool_unavailable'});
  else {
    start();
    if (mode === 'feature') assert.deepEqual(released,[atFailure - 1, atFailure - 2]);
    else assert.deepEqual(released,[]);
    stop(); stop();
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(registered.length > 2);
  assert.deepEqual(released.slice().sort((a,b)=>a-b), registered.map((_,i)=>i));
  assert.equal(warnings.filter(text => text === 'standalone-memory: event cleanupFailed').length,2);
  assert.ok(!warnings.some(text => text.includes('private')));
});

test('lifecycle preflight rejects inactive hosts before configuration', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  let configured = 0;
  host(ctx => {
    ctx.get('settings').configure = () => { configured++; };
    ctx.isActive = () => false;
    assert.throws(() => apply(ctx), {code:'host_lifecycle_rejected'});
    assert.equal(configured,0);
  },cwd);
});

test('a verified lifecycle cannot silently disappear or re-enter after disposal', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  for (const lost of [true,false]) {
    let context;
    const h = host((ctx, config) => {
      context = ctx;
      ctx.isActive = () => true;
      apply(ctx, config);
    },cwd);
    if (lost) delete context.isActive;
    else context.isActive = () => { context.cleanup(); return true; };
    const call = () => h.tools.get(SEMANTIC).execute({}, {agent:{id:"no-session"}});
    await assert.rejects(call, /unavailable/);
    context.isActive = () => true;
    await assert.rejects(call, /unavailable/);
  }
});

test('console injection owns only its current binding and releases it on unload', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const handlers = [], releases = [];
  const peer = {principal:{kind:'owner'}};
  const services = {
    connection:{browserPeer:peer,register(_ctx,_path,handler){
      const index = handlers.push(handler) - 1;
      return () => releases.push(index);
    }},
    webServer:{host:'127.0.0.1',server:{address:()=>({address:'127.0.0.1'})}},
  };
  let inject, stop;
  host((ctx,config)=>{
    ctx.inject = (_deps,setup) => { inject = () => setup({get:k=>services[k]}); };
    ctx.effect = setup => { stop = setup(); };
    apply(ctx,config);
  }, cwd);
  const call = index => handlers[index]('dispatch',{op:'cachedDirectory'},new AbortController().signal,peer);
  const first = inject();
  assert.equal((await call(0)).value.ok,true);
  const pending = call(0);
  const second = inject();
  assert.deepEqual(releases,[0]);
  first();
  for (const response of [await pending,await call(0)]) assert.deepEqual(response.value,{ok:false,error:'unavailable'});
  assert.equal((await call(1)).value.ok,true);
  stop(); second();
  assert.deepEqual(releases,[0,1]);
  assert.equal((await call(1)).value.error,'unavailable');
});

// --- Compatibility snapshot: public apply plus a real injected owner console handler ---
const SNAPSHOT_SECRET = 'synthetic-secret-7f3a9c';
const SNAPSHOT_STATES = new Set(['available','unverified','missing','unsupported','rejected','timeout','unavailable','empty']);
const SNAPSHOT_EVIDENCE = new Set(['registration','operation','none']);
const SNAPSHOT_ACTIONS = new Set(['none','verify','check_host','keep_closed']);
const SNAPSHOT_MODES = new Set(['full','degraded','protected','stopped']);
const SNAPSHOT_AREAS = [
  ['lifecycle','core'], ['settings','core'], ['events','core'], ['tools','core'], ['prompt','core'],
  ['console','optional'], ['features','optional'], ['persistence','scoped'], ['storage','scoped'],
];
const SNAPSHOT_FIELDS = ['version','adapter','plugin','node','sqlite','dsh','range','format','behavior','mode','capabilities'].sort();

function snapshotRow(data, name) {
  return data.capabilities.find(row => row.name === name);
}

function assertCompatibilitySnapshot(data) {
  assert.ok(data && typeof data === 'object' && !Array.isArray(data));
  assert.deepEqual(Object.keys(data).sort(), SNAPSHOT_FIELDS);
  assert.equal(data.version, 1);
  assert.equal(data.adapter, 'dsh-v1');
  assert.equal(data.plugin, '1.1.0');
  assert.equal(data.node, process.versions.node);
  assert.equal(data.sqlite, process.versions.sqlite ?? null);
  assert.equal(data.dsh, null);
  assert.equal(data.range, '>=0.2.2-0 <0.3.0');
  assert.equal(data.format, 0);
  assert.equal(data.behavior, 'unverified');
  assert.ok(SNAPSHOT_MODES.has(data.mode), 'unexpected mode: ' + data.mode);
  assert.ok(Array.isArray(data.capabilities));
  assert.equal(data.capabilities.length, SNAPSHOT_AREAS.length);
  data.capabilities.forEach((row, index) => {
    const [name, impact] = SNAPSHOT_AREAS[index];
    assert.deepEqual(Object.keys(row).sort(), ['action','evidence','impact','name','state']);
    assert.equal(row.name, name);
    assert.equal(row.impact, impact);
    assert.ok(SNAPSHOT_STATES.has(row.state), 'unexpected state: ' + row.state);
    assert.ok(SNAPSHOT_EVIDENCE.has(row.evidence), 'unexpected evidence: ' + row.evidence);
    assert.ok(SNAPSHOT_ACTIONS.has(row.action), 'unexpected action: ' + row.action);
    if (row.state === 'unverified') {
      assert.equal(row.evidence, 'none');
      assert.equal(row.action, 'verify');
    } else {
      assert.notEqual(row.evidence, 'none');
      assert.equal(row.action, row.state === 'available' || row.state === 'empty' ? 'none' : impact === 'scoped' ? 'keep_closed' : 'check_host');
    }
  });
  return data;
}

// The same wiring the host uses: one console handler injected with the two owner-admission services.
function compatibilityHost(apply, cwd, {failSemantic = false} = {}) {
  const peer = {principal:{kind:'owner'}};
  const warnings = [];
  const getKeys = [];
  let handler, captured;
  const services = {
    connection: {browserPeer: peer, register(_ctx, _path, fn) { handler = fn; return () => { handler = undefined; }; }},
    webServer: {host:'127.0.0.1', server:{address:()=>({address:'127.0.0.1'})}},
  };
  const h = host((ctx, config) => {
    captured = ctx;
    ctx.logger.warn = text => { warnings.push(String(text)); };
    ctx.inject = (_deps, setup) => setup({get:key => { getKeys.push(key); return services[key]; }});
    if (failSemantic) {
      const register = ctx.tools.register.bind(ctx.tools);
      ctx.tools.register = tool => {
        register(tool);
        if (tool.name === SEMANTIC) throw Error('semantic registration failed: ' + SNAPSHOT_SECRET);
      };
    }
    apply(ctx, config);
  }, cwd);
  return {
    h, ctx: captured, peer, services, warnings, getKeys,
    invoke: (request, {owner = peer, signal = new AbortController().signal} = {}) =>
      handler('dispatch', request, signal, owner),
  };
}

test('compatibility snapshot: default apply with a real injected owner handler is full', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const x = compatibilityHost(apply, cwd);
  assert.equal(Object.hasOwn(x.ctx, 'isActive'), false);
  assert.equal(typeof x.ctx.cleanup, 'function');
  const response = await x.invoke({op:'compatibility'});
  assert.deepEqual(Object.keys(response), ['ok','value']);
  assert.equal(response.ok, true);
  assert.equal(response.value.ok, true);
  const data = assertCompatibilitySnapshot(response.value.data);
  assert.equal(data.mode, 'full');
  for (const name of ['lifecycle','settings','events','tools','prompt','console','features']) {
    assert.equal(snapshotRow(data,name).state, 'available', name + ' is observed at registration');
  }
  for (const name of ['persistence','storage']) {
    assert.deepEqual(snapshotRow(data,name), {name, state:'unverified', evidence:'none', impact:'scoped', action:'verify'});
  }
  assert.deepEqual((await x.invoke({op:'compatibility'})).value.data, data);
});

test('compatibility snapshot: owner cannot add args, confirm or sessionId', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const x = compatibilityHost(apply, cwd);
  const extras = [
    {args:{}}, {args:{page:1}}, {confirm:false}, {confirm:true},
    {sessionId:null}, {sessionId:'synthetic-session'}, {args:{},confirm:true,sessionId:'synthetic-session'},
  ];
  for (const extra of extras) {
    assert.deepEqual(await x.invoke({op:'compatibility', ...extra}), {ok:true, value:{ok:false, error:'invalid_request'}});
  }
  const valid = await x.invoke({op:'compatibility'});
  assert.equal(valid.value.ok, true);
  assert.equal(assertCompatibilitySnapshot(valid.value.data).mode, 'full');
});

test('compatibility snapshot: non-owner, replaced and aborted callers are refused without data', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const x = compatibilityHost(apply, cwd);
  const refused = {ok:true, value:{ok:false, error:'unavailable'}};
  const responses = [];
  responses.push(await x.invoke({op:'compatibility'}, {owner:{principal:{kind:'owner'}}}));
  responses.push(await x.invoke({op:'compatibility'}, {owner:{principal:{kind:'guest'}}}));
  responses.push(await x.invoke({op:'compatibility'}, {owner:null}));
  const aborted = new AbortController(); aborted.abort();
  responses.push(await x.invoke({op:'compatibility'}, {signal:aborted.signal}));
  x.peer.principal = {kind:'guest'};
  try { responses.push(await x.invoke({op:'compatibility'})); }
  finally { x.peer.principal = {kind:'owner'}; }
  for (const response of responses) assert.deepEqual(response, refused);
  const owned = await x.invoke({op:'compatibility'});
  assert.equal(owned.value.ok, true);
  assert.equal(assertCompatibilitySnapshot(owned.value.data).mode, 'full');
});

test('compatibility snapshot: owner read performs no host, directory or library probe beyond admission', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const x = compatibilityHost(apply, cwd);
  x.getKeys.length = 0;
  const gets = [];
  const originalGet = x.ctx.get;
  x.ctx.get = key => { gets.push(key); return originalGet(key); };
  let sessionReads = 0;
  const sessions = x.ctx.sessions;
  Object.defineProperty(x.ctx, 'sessions', {configurable:true, enumerable:true, get(){ sessionReads++; return sessions; }});
  let isActiveCalls = 0;
  x.ctx.isActive = () => { isActiveCalls++; return true; };
  const fsSpies = ['readFileSync','readdirSync','statSync','lstatSync','existsSync','openSync','readlinkSync','accessSync','opendirSync']
    .map(name => t.mock.method(fs, name));
  fsSpies.push(t.mock.method(fs.realpathSync, 'native'));
  const first = await x.invoke({op:'compatibility'});
  const second = await x.invoke({op:'compatibility'});
  for (const response of [first, second]) {
    assert.equal(response.value.ok, true);
    assert.equal(assertCompatibilitySnapshot(response.value.data).mode, 'full');
  }
  assert.deepEqual(first.value.data, second.value.data);
  assert.ok(x.getKeys.length >= 4, 'owner admission resolves its two services before and after dispatch');
  assert.deepEqual([...new Set(x.getKeys)].sort(), ['connection','webServer']);
  assert.deepEqual(gets, [], 'the root host service reader is never used');
  assert.equal(sessionReads, 0, 'no session view is read');
  assert.ok(isActiveCalls <= 4, 'only the console lifecycle check may read isActive');
  for (const spy of fsSpies) assert.equal(spy.mock.callCount(), 0, 'unexpected filesystem probe: ' + spy.mock.callCount());
});

test('compatibility snapshot: semantic registration failure degrades features without leaking secrets', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const x = compatibilityHost(apply, cwd, {failSemantic:true});
  assert.deepEqual(x.warnings, ['standalone-memory: semantic failed']);
  const response = await x.invoke({op:'compatibility'});
  assert.equal(response.ok, true);
  assert.equal(response.value.ok, true);
  const data = assertCompatibilitySnapshot(response.value.data);
  assert.equal(data.mode, 'degraded');
  assert.deepEqual(snapshotRow(data,'features'), {name:'features', state:'unavailable', evidence:'registration', impact:'optional', action:'check_host'});
  assert.deepEqual(snapshotRow(data,'tools'), {name:'tools', state:'available', evidence:'registration', impact:'core', action:'none'});
  await assert.rejects(x.h.tools.get(SEMANTIC).execute({}, unreadable), /unavailable/);
  for (const name of ['persistence','storage']) {
    assert.deepEqual(snapshotRow(data,name), {name, state:'unverified', evidence:'none', impact:'scoped', action:'verify'});
  }
  assert.equal(JSON.stringify(response).includes(SNAPSHOT_SECRET), false);
  assert.equal(JSON.stringify(data).includes('semantic registration failed'), false);
  assert.equal(x.warnings.join('\n').includes(SNAPSHOT_SECRET), false);
});

test('compatibility snapshot: a degraded instance is isolated from healthy instances', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  const bad = compatibilityHost(apply, cwd, {failSemantic:true});
  const good = compatibilityHost(apply, cwd);
  const badReport = assertCompatibilitySnapshot((await bad.invoke({op:'compatibility'})).value.data);
  const goodReport = assertCompatibilitySnapshot((await good.invoke({op:'compatibility'})).value.data);
  assert.equal(badReport.mode, 'degraded');
  assert.equal(goodReport.mode, 'full');
  assert.equal(snapshotRow(badReport,'features').state, 'unavailable');
  assert.equal(snapshotRow(goodReport,'features').state, 'available');
  // Returned reports are per-call values, not shared mutable ledgers.
  snapshotRow(badReport,'features').state = 'available';
  goodReport.capabilities.length = 0;
  assert.equal(snapshotRow(assertCompatibilitySnapshot((await bad.invoke({op:'compatibility'})).value.data),'features').state, 'unavailable');
  assert.equal(assertCompatibilitySnapshot((await good.invoke({op:'compatibility'})).value.data).mode, 'full');
  // Each handler admits only the owner peer bound to its own connection.
  const refused = {ok:true, value:{ok:false, error:'unavailable'}};
  assert.deepEqual(await good.invoke({op:'compatibility'}, {owner:bad.peer}), refused);
  assert.deepEqual(await bad.invoke({op:'compatibility'}, {owner:good.peer}), refused);
});

test('manual save rejects a replaced profile even between completed operations', async t => {
  const cwd = workspace(t);
  const {h} = await createHost(t, cwd, {options:{conversationArchive:false,autoCapture:false,autoRecall:false}});
  const text = '请记住：散步时偏爱石板路。';
  const {agent} = await h.admit('route-owner', text);
  const original = h.services.profileContext;
  const save = () => h.tools.get(SAVE).execute({text}, {agent});
  h.services.profileContext = {...original,name:'another-profile'};
  await assert.rejects(save(),{code:'host_storage_rejected'});
  h.services.profileContext = original;
  assert.ok(JSON.parse(await save()).id);
});

test('a changing profile cannot direct policy initialization to a different owner', async t => {
  const cwd = workspace(t);
  const {apply} = await import('../index.mjs');
  let n = 0;
  assert.throws(() => host((ctx, config) => {
    const get = ctx.get;
    ctx.get = key => key === 'profileContext' ? {name:++n === 1 ? 'owner' : 'other',dir:cwd} : get(key);
    apply(ctx, config);
  },cwd),{code:'host_storage_rejected'});
  assert.deepEqual(fs.readdirSync(cwd),[]);
});

test('unload cancels a cold workspace lookup even if persistence ignores abort', async t => {
  const cwd = workspace(t);
  const {h} = await createHost(t,cwd,{options:{autoRecall:false}});
  const source = await h.admit('cold-peer','我在夜市买的杯垫是红色的。');
  await source.finish('好的。');
  const asker = await h.admit('requester','请在本工作区查找含有“红色”的原话。');
  const entered = Promise.withResolvers(), held = Promise.withResolvers();
  let opened = 0, timer;
  h.services.sessionPersistence.stat = (_id,{signal}) => { entered.resolve(signal); return held.promise; };
  h.services.sessionPersistence.open = () => { opened++; };
  const lookup = h.tools.get(HISTORY).execute({}, {agent:asker.agent,signal:new AbortController().signal})
    .then(() => 'delivered', error => error.message);
  const deadline = new Promise(resolve => { timer=setTimeout(()=>resolve(null),750); });
  try {
    const pending = await Promise.race([entered.promise, deadline]);
    assert.ok(pending);
    h.ctx.cleanup();
    assert.equal(await Promise.race([lookup, deadline]),'Memory feature unavailable');
    assert.equal(pending.aborted,true);
    assert.equal(opened,0);
  } finally { clearTimeout(timer); held.resolve(null); await lookup; }
});

for (const index of [0,-1]) test('replayed host event stops tools before payload access: '+index,async t=>{
  const {h}=await createHost(t,workspace(t));
  const {s}=await h.admit('replay','这次在海边拍了两张照片。');
  await h.emit('session/event',s,s.events.at(index));
  await assert.rejects(h.tools.get(SAVE).execute(unreadable,unreadable),/unavailable/);
  assert.equal(h.warnings,1);
});

for (const drift of ['id','time','source','tail']) test('manual save refuses provenance drift: '+drift,async t=>{
  const {h}=await createHost(t,workspace(t));
  const text='海边拍的照片放在橙色信封里。';
  const {s,user,agent}=await h.admit('changed',text);
  const original=s.events[user], read=s.eventAt;
  let reads=0, probes=0;
  if(drift==='tail')s.events.push({...original,seq:s.seq,data:{...original.data,get source(){probes++;return {kind:'runtime-context'};}}});
  s.eventAt=n=>{
    if(n!==user||++reads===1||drift==='tail')return read(n);
    if(drift==='time')return {...original,time:original.time+1};
    const data=drift==='id'?{...original.data,id:'changed-id'}:{...original.data,source:{kind:'runtime-context'}};
    return {...original,data};
  };
  await assert.rejects(h.tools.get(SAVE).execute({text},{agent}),{code:'STM_PRIVACY_BOUNDARY'});
  assert.equal(probes,0);
});
