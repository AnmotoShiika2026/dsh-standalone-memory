// Public-entry contract tests for the legacy modular host entry.
// Only the synthetic companion host and public exports of index.mjs are used:
// no internal module imports, SQLite probes, source snapshots or real host data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync} from 'node:fs';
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

const DEFAULT_TOOLS = [
  RECALL, PRIVATE, IMPORT, ARCHIVE_STATUS, ARCHIVE, ARCHIVE_GET, CONTEXT,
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
const DEFAULT_SECTIONS = [RECALL_HINT, PRIVATE_CONSENT, CONTEXT_HINT];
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
    label: 'all five feature switches false leaves only private storage tools',
    options: {conversationArchive: false, autoCapture: false, autoRecall: false, historyLookup: false, legacyImport: false},
    expectedTools: [PRIVATE, ARCHIVE_STATUS, SAVE, SEARCH, READ, CORRECT, FORGET],
    expectedSections: [PRIVATE_CONSENT],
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
  assert.deepEqual(countByKey, {
    'session/created': 1,
    'session/event': 11,
    'agent/inbox/claimed': 10,
    'agent/pre-step': 3,
  });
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

test('default apply does not opt into everyday experiments or internal synthetic trials', async t => {
  const cwd = workspace(t);
  const plain = await createHost(t, cwd, {mode: 'default', trace: true, profile: 'probe-default'});
  assert.equal(plain.h.tools.has('stm_everyday_reminder'), false);
  assert.equal(plain.h.tools.has('stm_everyday_attendance'), false);
  assert.deepEqual(plain.rec.sections, DEFAULT_SECTIONS);
  assert.equal(plain.rec.hooks.filter(hook => hook.key === 'agent/pre-step').length, 3);
  await (await plain.h.admit('probe-session', '普通的一句话。')).finish('好的。');
  assert.equal(plain.h.warnings, 0);

  // Unknown config keys must not impersonate the explicit synthetic seam.
  const accidental = await createHost(t, cwd, {
    mode: 'apply', options: {lookupTrial: true, pagedProjection: true}, profile: 'probe-accidental',
  });
  assert.deepEqual(accidental.rec.toolNames, DEFAULT_TOOLS);
  assert.deepEqual(accidental.rec.sections, DEFAULT_SECTIONS);
  assert.equal(accidental.rec.hooks.filter(hook => hook.key === 'agent/pre-step').length, 3);
  await (await accidental.h.admit('probe-session', '普通的一句话。')).finish('好的。');
  assert.equal(accidental.h.warnings, 0);
});

test('the local-history trial seam is opt-in only through applyWithEverydayAdvisory', async t => {
  const cwd = workspace(t);
  const {h, rec} = await createHost(t, cwd, {mode: 'trial', profile: 'probe-trial'});
  assert.deepEqual(rec.toolNames, DEFAULT_TOOLS);
  assert.deepEqual(rec.sections, [...DEFAULT_SECTIONS, LOCAL_HISTORY_HINT]);
  assert.equal(rec.hooks.filter(hook => hook.key === 'agent/pre-step').length, 4);
  assert.equal(h.warnings, 0);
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

test('repeated apply instances keep tool registrations, traces and stored memory isolated', async t => {
  const cwd = workspace(t);
  const first = await createHost(t, cwd, {mode: 'default', trace: true, profile: 'probe-instance-a'});
  const second = await createHost(t, cwd, {mode: 'default', trace: true, profile: 'probe-instance-b'});
  assert.notEqual(first.h.tools.get(SAVE), second.h.tools.get(SAVE), 'each apply registers its own tool object');
  assert.deepEqual(first.rec.toolNames, DEFAULT_TOOLS);
  assert.deepEqual(second.rec.toolNames, DEFAULT_TOOLS);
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

test('sessionIsolation keeps workspace history lookups inside the current session', async t => {
  const cwd = workspace(t);
  const peerText = '我在夜市买的杯垫是红色的。';
  const question = '请在本工作区查找含有“红色”的原话。';
  async function lookup(isolated, profile) {
    const {h} = await createHost(t, cwd, {mode: 'apply', options: {sessionIsolation: isolated}, profile});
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
  else assert.throws(start, mode === 'failed startup' ? /late registration/ : /effect rejected/);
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
