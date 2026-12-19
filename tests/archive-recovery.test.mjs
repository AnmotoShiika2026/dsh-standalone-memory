// Synthetic archive recovery: no host services, profile files or user history.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createConsole} from '../modules/console/console-host.mjs';
import core from '../core.cjs';
import {registerArchive} from '../modules/archive/archive-host.mjs';

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-recovery-'));
  const file = path.join(cwd, 'fixture.sqlite');
  let db, observer;
  t.after(() => {
    observer?.close();
    db?.close();
    fs.rmSync(cwd, {recursive: true, force: true});
  });
  const reopen = () => {
    db?.close();
    db = new core.Store(file, cwd);
    return db;
  };
  reopen();
  observer = new DatabaseSync(file, {readOnly: true});
  // A separate connection observes even a committed write that restores the old values.
  const version = () => observer.prepare('PRAGMA data_version').get().data_version;
  return {cwd, file, db, reopen, observer, version};
}

// Drive the registered claim, native append and receipt, never a live DSH tool.
async function command({cwd, db}, enabled, text) {
  const id = 'synthetic-owner', agent = {id};
  const message = {id: 'm1', role: 'user', source: {kind: 'user'}, content: [{type: 'text', text}]};
  const event = {seq: 0, time: Date.now(), type: 'user/message', surfaceOp: 'append', data: message};
  const session = {id, header: {id, cwd}, inheritedEventCount: 0, seq: 0, surface: {nodes: []},
    isOwnSeq: n => n === 0 && session.seq === 1, eventAt: n => session.isOwnSeq(n) ? event : undefined};
  const handlers = new Map(), registered = new Map();
  const ctx = {
    get: key => key === 'profileContext' ? {name: 'synthetic'} : undefined,
    sessions: new Map([[id, session]]), on: (name, fn) => handlers.set(name, fn),
    tools: {register: spec => registered.set(spec.name, spec)},
  };
  const writes = [];
  let accesses = 0;
  registerArchive(ctx, (_session, write, run) => {
    accesses++;
    if (write) writes.push(true);
    return run(db);
  }, {enabled, lookup: false});
  await handlers.get('agent/inbox/claimed')({agent, message, turn: 1});
  session.seq = 1;
  session.surface.nodes.push(0);
  await handlers.get('session/event')(session, event);
  const receipt = JSON.parse(await registered.get('stm_archive_status').execute({}, {agent}));
  assert.equal(receipt.status, 'ok');
  return {receipt, writes: writes.length, accesses};
}

const open = '开启本工作区对话归档', close = '关闭本工作区对话归档', query = '查询本工作区对话归档状态';

test('H01: disabled master rejects opening without changing workspace permission now or after reopen', async t => {
  const f = fixture(t);
  const before = f.db.setArchiveEnabled(false), version = f.version();
  const {receipt, writes, accesses} = await command(f, false, open);
  assert.equal(accesses, 0);
  assert.equal(receipt.reason, 'profile_disabled');
  assert.equal(receipt.applied, false);
  assert.equal(receipt.enabled, false);
  const after = f.db.archiveStatus(), changed = f.version() !== version;
  const reopened = f.reopen();
  const check = await command({cwd: f.cwd, db: reopened}, true, query);
  assert.deepEqual({after, changed, writes, restarted: check.receipt.enabled},
    {after: before, changed: false, writes: 0, restarted: false});
});

test('H01: status is read-only for every master/workspace combination', async t => {
  const f = fixture(t);
  for (const local of [true, false]) {
    const before = f.db.setArchiveEnabled(local), version = f.version();
    for (const enabled of [true, false]) {
      const {receipt, writes} = await command(f, enabled, query);
      assert.equal(receipt.enabled, enabled && local);
      assert.equal(writes, 0);
      assert.deepEqual(f.db.archiveStatus(), before);
      assert.equal(f.version(), version);
    }
  }
});

test('H01: explicit close is allowed under master off, normal opening survives reopen', async t => {
  const f = fixture(t);
  const original = f.db.archiveStatus();
  assert.equal((await command(f, false, close)).receipt.applied, true);
  const closed = f.db.archiveStatus();
  assert.equal(closed.enabled, false);
  assert.notEqual(closed.epoch, original.epoch);
  const {receipt} = await command(f, true, open);
  assert.equal(receipt.applied, true);
  assert.equal(receipt.enabled, true);
  const opened = f.db.archiveStatus();
  assert.notEqual(opened.epoch, closed.epoch);
  assert.deepEqual(f.reopen().archiveStatus(), opened);
});

const sid = 'synthetic-a', ts = Date.UTC(2026, 10, 3, 10);
test('explicit refusal blocks archive writes and late replay after reopening', t => {
  const f = fixture(t), epoch = f.db.archiveStatus().epoch;
  const text = '我第一次独自完成了环湖骑行。';
  const turn = (seq, text) => ({sid, epoch, user: {seq, ts: ts + seq, text}});
  assert.equal(f.db.archiveTurn(turn(1, text)), 1);
  for (const [seq, veto] of [[3,'严禁记录。'], [5,'严禁 记 录。']]) {
    assert.equal(f.db.archiveTurn(turn(seq, text + veto)), 0);
    assert.equal(f.db.historyAllowed(sid, seq, text + veto), false);
  }
  const reopened = f.reopen();
  for (const seq of [3, 5]) {
    assert.equal(reopened.archiveTurn(turn(seq, text)), 0);
    assert.equal(reopened.historyAllowed(sid, seq, text), false);
  }
  assert.equal(reopened.archiveTurn(turn(7, text)), 1);
  assert.equal(f.observer.prepare('SELECT count(*) AS n FROM archive').get().n, 2);
});

function quote(db, sessionId, seq, text) {
  assert.equal(db.observeHistory(sessionId, seq, text), true);
  const source = {kind: 'host-user-quote', sessionId, seq, block: 0, utf16Offset: 0, utf16Length: text.length};
  return db.save({text, source}, text).id;
}
function seed(db) {
  const epoch = db.archiveStatus().epoch;
  const text = '合成纸盒放在左边';
  const covered = quote(db, sid, 1, text);
  assert.equal(db.archiveTurn({sid, epoch, user: {seq: 1, ts, text}}), 1);
  const reference = {seq: 4, userSeq: 4, ts: ts + 4, userTs: ts + 4, role: 'user',
    kind: 'visible-user-text', text: '合成参考行'};
  assert.equal(db.archiveImportSelected({epoch, sid, references: [reference]}).referenceCount, 1);
  // The reference raises the floor beyond the last archived message.
  const gap = quote(db, sid, 3, '合成纸盒放在右边');
  const later = quote(db, sid, 5, '合成纸盒放在上面');
  const other = quote(db, 'synthetic-b', 1, '合成纸盒放在下面');
  return {covered, gap, later, other};
}

function impact(db) {
  const result = db.previewArchiveClear(sid);
  assert.doesNotMatch(JSON.stringify(result), /合成纸盒|合成参考行/u);
  const {archiveCount, referenceCount, sealedMemories} = result;
  return {archiveCount, referenceCount, sealedMemories};
}

test('LC01: purge seals rather than deletes covered quotes, not later or other-session quotes', t => {
  const {db, observer} = fixture(t);
  const {covered, gap, later, other} = seed(db);
  for (const id of [covered, gap, later, other]) assert.ok(db.read(id));
  assert.equal(db.purgeArchiveSession(sid), true);
  for (const id of [covered, gap]) {
    assert.equal(db.read(id), null);
    assert.ok(observer.prepare('SELECT 1 FROM mem m JOIN mem_sealed_v1 s ON m.rowid=s.r WHERE m.id=?').get(id));
  }
  for (const id of [later, other]) assert.ok(db.read(id));
  assert.equal(db.archiveReferences({sid}).items.length, 0);
  assert.equal(db.purgeArchiveSession(sid), false);
});

test('LC01: repeated preview makes no writes and predicts only newly sealed quotes', t => {
  const {db, version} = fixture(t);
  const ids = seed(db);
  const before = version();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(impact(db), {archiveCount: 1, referenceCount: 1, sealedMemories: 2});
    assert.equal(version(), before);
    for (const id of Object.values(ids)) assert.ok(db.read(id));
    assert.equal(db.archiveReferences({sid}).items.length, 1);
  }
  assert.equal(db.purgeArchiveSession(sid), true);
  const cleared = version();
  assert.deepEqual(impact(db), {archiveCount: 0, referenceCount: 0, sealedMemories: 0});
  assert.equal(version(), cleared);
  const epoch = db.archiveStatus().epoch;
  assert.equal(db.archiveTurn({sid, epoch, user: {seq: 6, ts: ts + 6, text: '合成后续行'}}), 1);
  const renewed = version();
  assert.deepEqual(impact(db), {archiveCount: 1, referenceCount: 0, sealedMemories: 1});
  assert.equal(version(), renewed);
  assert.ok(db.read(ids.later));
});

function consoleFor(f, enabled = true) {
  const session = {id: sid, header: {id: sid, cwd: f.cwd}, seq: 7, inheritedEventCount: 0, consoleLive: () => true};
  const ctx = {get: key => key === 'profileContext' ? {name: 'synthetic'} : undefined};
  const calls = [];
  const dispatch = createConsole(ctx, {select: async () => session, config: {conversationArchive: enabled},
    use: (s, write, fn) => { calls.push(write); return fn(f.db); },
    previewClear: s => core.Store.previewClearFile(f.file, f.cwd, s.id, s.seq - 1, false)});
  return {calls, request: (op, args = {}, confirm) => dispatch({op, sessionId: sid, args, confirm})};
}

test('H01: disabled master refuses console opening before store access', async t => {
  const f = fixture(t), {calls, request} = consoleFor(f, false);
  const before = f.db.setArchiveEnabled(false);
  assert.deepEqual(await request('archiveOn', {}, true), {ok: false, error: 'disabled'});
  assert.deepEqual(calls, []);
  assert.deepEqual(f.db.archiveStatus(), before);
});

test('LC01: console requires current preview, deletes rather than seals the selected memories', async t => {
  const f = fixture(t), {request} = consoleFor(f);
  const ids = seed(f.db), version = f.version();
  const first = await request('previewClear');
  assert.equal(first.ok, true, first.error);
  assert.equal(first.data.removedMemories, 3);
  assert.equal(first.data.sealedMemories, 0);
  assert.equal((await request('clear', {}, true)).ok, false);
  assert.equal(f.version(), version);
  const added = quote(f.db, sid, 6, '合成新加入精选');
  const changed = f.version();
  assert.throws(() => f.db.clearConsoleSession(sid, 6, first.data.preview), {code: 'STALE_CLEAR'});
  assert.equal((await request('clear', {preview: first.data.preview}, true)).ok, false);
  assert.equal(f.version(), changed);
  assert.ok(f.db.read(added));
  const {data} = await request('previewClear');
  const done = await request('clear', {preview: data.preview}, true);
  assert.equal(done.ok, true, done.error);
  assert.equal(done.data.cleared, true);
  for (const [key, n] of Object.entries({archiveCount: 1, referenceCount: 1, sealedMemories: 0, removedMemories: 4})) {
    assert.equal(data[key], n);
    assert.equal(done.data[key], n);
  }
  assert.equal(f.observer.prepare('SELECT count(*) n FROM mem').get().n, 1);
  assert.ok(f.db.read(ids.other));
});

test('LC01: CLI previews without writes; bare confirmation or changed scope cannot purge', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-cli-'));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const cwd = fs.realpathSync.native(home), profile = 'synthetic';
  const dir = path.join(home, 'data', 'dsh-standalone-memory');
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, createHash('sha256').update(JSON.stringify([profile, cwd])).digest('hex') + '.sqlite');
  const db = new core.Store(file, cwd), observer = new DatabaseSync(file, {readOnly: true});
  const version = () => observer.prepare('PRAGMA data_version').get().data_version;
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../modules/archive/archive-local.cjs', import.meta.url)),
    profile, cwd, 'purge-session', sid, ...args], {encoding: 'utf8', env: {DSH_HOME: home, SystemRoot: process.env.SystemRoot}});
  try {
    const ids = seed(db), before = version();
    const first = cli();
    assert.equal(first.status, 0, first.stderr);
    const plan = JSON.parse(first.stdout);
    assert.equal(plan.sealedMemories, 2);
    assert.match(plan.preview, /^[0-9a-f]{64}$/u);
    assert.doesNotMatch(first.stdout, /合成纸盒|合成参考行/u);
    assert.equal(cli('--confirm').status, 1);
    assert.equal(version(), before);
    quote(db, sid, 2, '合成预览后加入');
    const changed = version();
    assert.equal(cli('--confirm', plan.preview).status, 1);
    assert.equal(version(), changed);
    assert.ok(db.read(ids.covered));
    const current = JSON.parse(cli().stdout);
    const result = cli('--confirm', current.preview);
    assert.equal(result.status, 0, result.stderr);
    const done = JSON.parse(result.stdout);
    assert.equal(done.deleted, true);
    assert.equal(done.sealedMemories, 3);
    assert.equal(done.referenceCount, 1);
    assert.equal(done.archiveCount, 1);
    assert.equal(db.read(ids.covered), null);
    assert.ok(db.read(ids.later));
  } finally { observer.close(); db.close(); }
});

test('LC01: isolated panel scope deletes its own memories and seals covered shared ones', t => {
  const f = fixture(t);
  const covered = quote(f.db, sid, 1, '共享合成条目');
  const isolated = new core.Store(f.file, f.cwd, {sessionId: sid});
  try {
    const local = quote(isolated, sid, 2, '独立合成条目');
    const before = f.version();
    const plan = core.Store.previewClearFile(f.file, f.cwd, sid, 2, true);
    assert.equal(f.version(), before);
    assert.equal(plan.removedMemories, 1);
    assert.equal(plan.sealedMemories, 1);
    assert.throws(() => f.db.clearConsoleSession(sid, 2, plan.preview), {code: 'STALE_CLEAR'});
    assert.ok(f.db.read(covered));
    const done = isolated.clearConsoleSession(sid, 2, plan.preview);
    assert.deepEqual(done, {cleared: true, ...plan});
    assert.equal(f.db.read(covered), null);
    assert.equal(isolated.read(local), null);
    assert.equal(f.observer.prepare('SELECT count(*) n FROM mem_sealed_v1').get().n, 1);
  } finally { isolated.close(); }
});

test('LC01: panel shows impact before confirmation and forwards only the bound request', async t => {
  const f = fixture(t), {request} = consoleFor(f), ids = seed(f.db);
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let component, cursor;
  const hooks = [], sent = [];
  const React = {
    createElement: (type, props, ...children) => ({type, props, children}),
    useState(value) { const i = cursor++; hooks[i] ??= value; return [hooks[i], next => {hooks[i] = next;}]; },
    useRef(value) { return hooks[cursor++] ??= {current: value}; }, useEffect() {},
  };
  vm.runInNewContext(source.replace('  function DataActions(', '  expose(DataActions); function DataActions('), {
    window: {__ModuleLoader__: {load: ({factory}) => factory(() => React)}}, expose: fn => {component = fn;},
  });
  const catalog = [{cwd: f.cwd, displayName: '合成工作区', items: [{id: sid, label: '合成会话', cwd: f.cwd}]}];
  const invoke = async req => {
    sent.push(JSON.parse(JSON.stringify(req)));
    const {op, args, confirm} = sent.at(-1);
    const result = await request(op, args, confirm);
    if (!result.ok) throw Error(result.error);
    return result.data;
  };
  const walk = node => node?.children ? [node, ...node.children.flatMap(walk)] : [node];
  const render = () => {cursor = 0; return walk(component({catalog, invoke}));};
  const choose = (label, value) => render().find(n => n?.props?.['aria-label'] === label).props.onChange({target: {value}});
  const click = text => render().find(n => n?.type === 'button' && n.children.includes(text)).props.onClick();
  choose('操作会话', sid);
  choose('功能', '清理数据');
  choose('操作', 'clear');
  click('清除数据');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [{op: 'previewClear', sessionId: sid, args: {}}]);
  assert.ok(f.db.read(ids.covered));
  assert.match(JSON.stringify(render()), /删除归档 1 条、参考副本 1 条、精选记忆 3 条；另封存精选 0 条/u);
  await click('确认执行');
  assert.equal(sent.length, 2);
  assert.deepEqual(Object.keys(sent[1]).sort(), ['args', 'confirm', 'op', 'sessionId']);
  assert.equal(sent[1].confirm, true);
  assert.equal(f.db.read(ids.covered), null);
  assert.match(JSON.stringify(render()), /已清除所选会话/u);
});
