import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inventorySnapshot } from '../modules/storage/storage-inventory.mjs';
import core from '../core.cjs';

const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const scope = { workspace: path.resolve('synthetic-workspace') };
const fixture = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-inventory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'synthetic.sqlite') };
};
const supported = typeof DatabaseSync.prototype.deserialize === 'function';

test('synthetic backup restore preserves scope, withdrawals and read-only retention preview', {skip: !supported}, async t=>{
  const {dir,file}=fixture(t), workspace=scope.workspace;
  const sid='synthetic-private', peer='synthetic-peer';
  const texts=['甲 原样保留','乙 蓝色纸片','丙 私域保留'];
  const open=(f,actor)=>new core.Store(f,workspace,actor?{actorId:actor}:{});
  const store=open(file);
  try {
    const epoch=store.archiveStatus().epoch;
    for(const [i,s] of [peer,peer,sid].entries()) {
      assert.equal(store.archiveTurn({sid:s,epoch,user:{seq:i+1,ts:100+i,text:texts[i]}}),1);
    }
    assert.equal(store.withdrawPreceding(peer,4,'撤回上一条',{seq:2,raw:texts[1]}),true);
    assert.equal(store.setSessionIsolation([sid],true),1);
  } finally {store.close();}
  const source=new DatabaseSync(file);
  const snapshot=path.join(dir,'export.sqlite'), restored=path.join(dir,'restored.sqlite');
  try {
    assert.equal(source.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy,0);
    assert.equal(source.prepare('PRAGMA journal_mode=DELETE').get().journal_mode,'delete');
    await backup(source,snapshot);
  } finally {source.close();}
  const sourceHash=hash(file), digest=hash(snapshot);
  const preview={beforeMs:101,budgetBytes:1};
  const expected={archiveOnly:true,...preview,older:{count:1,utf8Bytes:Buffer.byteLength(texts[0])},overBudgetBytes:Buffer.byteLength(texts[0])-1};
  const shared=inventorySnapshot(snapshot,digest,scope,preview);
  assert.equal(shared.status,'snapshot');
  assert.deepEqual(shared.stats.retentionPreview,expected);
  const priv=inventorySnapshot(snapshot,digest,{...scope,sessionId:sid},preview);
  assert.deepEqual(priv.stats.retentionPreview.older,{count:0,utf8Bytes:0});
  assert.equal(priv.stats.retentionPreview.overBudgetBytes,Buffer.byteLength(texts[2])-1);
  assert.doesNotMatch(JSON.stringify([shared,priv]),/原样保留|蓝色纸片|私域保留|synthetic-private/);
  const run=spawnSync(process.execPath,[fileURLToPath(new URL('../modules/storage/inventory-local.mjs',import.meta.url)),'--checkpointed-snapshot',snapshot,digest,'--scope-workspace',workspace,'--preview-retention','101','1'],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);assert.deepEqual(JSON.parse(run.stdout),shared);
  fs.copyFileSync(snapshot,restored,fs.constants.COPYFILE_EXCL);
  assert.equal(hash(restored),digest);
  for(const [actor,text] of [[peer,texts[0]],[sid,texts[2]]]){
    const db=open(restored,actor);
    try {
      assert.equal(db.sessionSelected(sid),true);
      const rows=db.archiveList({from:'1970-01-01',to:'2100-01-01'}).items;
      assert.equal(rows.length,1);
      assert.equal(db.archiveSource(rows[0].id).text,text);
      if(actor===peer){
        assert.equal(db.resolvedWithdrawal(peer,4,'撤回上一条'),true);
        assert.equal(db.archiveTurn({sid:peer,epoch:db.archiveStatus().epoch,user:{seq:2,ts:101,text:texts[1]}}),0);
      }
    } finally {db.close();}
  }
  assert.equal(hash(file),sourceHash);assert.equal(hash(snapshot),digest);
});

test('checkpointed snapshot without app schema never reports zero and creates no sidecars', { skip: !supported }, t => {
  const { dir, file } = fixture(t);
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE dummy(x);');
  db.close();
  const digest = hash(file);
  const before = fs.statSync(file);
  const result = inventorySnapshot(file, digest, scope);
  assert.equal(result.status, 'snapshot');
  assert.equal(result.stats.archive.status, 'unknown-schema');
  assert.deepEqual(fs.readdirSync(dir), ['synthetic.sqlite']);
  assert.equal(hash(file), digest);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
  assert.equal(inventorySnapshot(file, '0'.repeat(64), scope).status, 'digest-mismatch');
});

test('missing, corrupt and journal-backed inputs fail closed without writing', { skip: !supported }, t => {
  const { dir, file } = fixture(t);
  assert.equal(inventorySnapshot(file, '0'.repeat(64), scope).status, 'not-found');
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.writeFileSync(file, Buffer.alloc(512));
  assert.equal(inventorySnapshot(file, hash(file), scope).status, 'invalid-snapshot');
  const db = new DatabaseSync(file + '-source');
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES (1);');
  const liveFile = file + '-source';
  try {
    const before = fs.readdirSync(dir).map(name => [name, hash(path.join(dir, name))]);
    assert.equal(inventorySnapshot(liveFile, hash(liveFile), scope).status, 'sidecar-present');
    assert.deepEqual(fs.readdirSync(dir).map(name => [name, hash(path.join(dir, name))]), before);
  } finally { db.close(); }
  assert.equal(inventorySnapshot(liveFile, hash(liveFile), scope).status, 'invalid-snapshot');
});

test('production schema checkpoint reports the selected scope without rewriting the export', { skip: !supported }, t => {
  const { file, dir } = fixture(t);
  const store = new core.Store(file, scope.workspace);
  const text = '合成原话';
  try {
    assert.equal(store.archiveTurn({ sid: 'synthetic-a', epoch: store.archiveStatus().epoch, user: { seq: 1, ts: 100, text } }), 1);
    assert.equal(store.setSessionIsolation(['synthetic-a'], true), 1);
  } finally { store.close(); }
  const exportSource = new DatabaseSync(file);
  try { assert.equal(exportSource.prepare('PRAGMA journal_mode=DELETE').get().journal_mode, 'delete'); }
  finally { exportSource.close(); }
  const digest = hash(file);
  const shared = inventorySnapshot(file, digest, scope);
  const isolated = inventorySnapshot(file, digest, { ...scope, sessionId: 'synthetic-a' });
  assert.equal(shared.stats.archive.user.count, 0);
  assert.equal(isolated.stats.scope, 'session');
  assert.deepEqual(isolated.stats.archive.user, { count: 1, utf8Bytes: Buffer.byteLength(text) });
  assert.ok(!JSON.stringify(isolated).includes(text));
  const cli = fileURLToPath(new URL('../modules/storage/inventory-local.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, '--checkpointed-snapshot', file, digest, ...args], { encoding: 'utf8' });
  const privateRun = run('--scope-session', scope.workspace, 'synthetic-a');
  assert.equal(privateRun.status, 0, privateRun.stderr);
  assert.deepEqual(JSON.parse(privateRun.stdout), isolated);
  const peer = run('--scope-session', scope.workspace, 'synthetic-b');
  assert.equal(peer.status, 1, peer.stderr);
  assert.deepEqual(JSON.parse(peer.stdout), { status: 'session-not-isolated' });
  assert.deepEqual(fs.readdirSync(dir), ['synthetic.sqlite']);
  assert.equal(hash(file), digest);
});

test('a digest cannot make an old pre-withdrawal snapshot eligible for recall', {skip: !supported}, t => {
  let store;
  t.after(() => store?.close());
  const {dir,file} = fixture(t);
  const sid = 'synthetic-owner', text = 'synthetic-withdrawn-content';
  store = new core.Store(file, scope.workspace);
  const cli = fileURLToPath(new URL('../tools/workspace-snapshot-local.mjs', import.meta.url));
  const run = (expected, ...args) => {
    const p = spawnSync(process.execPath, ['--no-warnings', cli, ...args], {encoding:'utf8'});
    assert.equal(p.status, expected, p.stderr);
    assert.equal(p.stderr, '');
    assert.ok(!p.stdout.includes(path.basename(dir)) && !p.stdout.includes(text));
    const report = JSON.parse(p.stdout);
    assert.equal(report.recall, false);
    return report;
  };
  const capture = () => {
    const saved = run(0, '--backup', file, dir);
    assert.match(saved.folder, /^workspace-backup-[a-zA-Z0-9]+$/);
    const snapshot = path.join(dir, saved.folder, 'workspace.sqlite');
    assert.equal(saved.sha256, hash(snapshot));
    return [snapshot, saved.sha256];
  };
  assert.equal(store.archiveTurn({sid, epoch:store.archiveStatus().epoch, user:{seq:1,ts:100,text}}), 1);
  const before = capture();
  assert.equal(store.withdrawPreceding(sid, 2, '撤回上一条', {seq:1,raw:text}), true);
  const after = capture();
  assert.equal(inventorySnapshot(...before, scope).stats.archive.user.count, 1);
  assert.equal(inventorySnapshot(...after, scope).stats.archive.user.count, 0);
  assert.equal(run(0, '--verify', ...before).status, 'verified');
  assert.equal(run(0, '--verify', ...after).status, 'verified');
  for (const snap of [before, after]) {
    const state = fs.readdirSync(path.dirname(snap[0]));
    assert.deepEqual(run(0, '--rehearse', ...snap), {status:'rolled-back', recall:false});
    assert.equal(hash(snap[0]), snap[1]);
    assert.deepEqual(fs.readdirSync(path.dirname(snap[0])), state);
  }
  assert.equal(run(1, '--rehearse', before[0], after[1]).status, 'digest-mismatch');
  assert.equal(run(1, '--rehearse', ...before, '--commit').status, 'invalid-request');
  assert.equal(run(1, '--restore', ...before).status, 'invalid-request');
  assert.equal(run(1, '--backup', file, dir, '--force').status, 'invalid-request');
  assert.equal(store.archiveTurn({sid,epoch:store.archiveStatus().epoch,user:{seq:1,ts:100,text}}), 0);
});

test('interrupted publication never reports success and releases the writer reservation', {skip: !supported}, async t => {
  const { backupWorkspace } = await import('../tools/workspace-snapshot.mjs');
  const {dir,file} = fixture(t);
  new core.Store(file,scope.workspace).close();
  const rename = fs.renameSync;
  let interrupted = false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(from) !== 'incomplete') return rename(from, to);
    interrupted = true;
    throw new Error('synthetic-private-error');
  });
  assert.deepEqual(await backupWorkspace(file,dir), {status:'unavailable',recall:false});
  assert.ok(interrupted);
  assert.deepEqual(fs.readdirSync(dir).filter(name=>name.startsWith('workspace-backup-')), []);
  const check = new DatabaseSync(file);
  try { check.exec('BEGIN IMMEDIATE; ROLLBACK;'); } finally { check.close(); }
});

test('workspace verification rejects broken data pages even with a correct digest and intact schema', {skip: !supported}, async t => {
  const { backupWorkspace, verifyWorkspaceSnapshot } = await import('../tools/workspace-snapshot.mjs');
  const {dir,file} = fixture(t);
  new core.Store(file,scope.workspace).close();
  const saved = await backupWorkspace(file,dir);
  assert.equal(saved.status, 'snapshot');
  const db = new DatabaseSync(saved.file,{readOnly:true});
  let offset;
  try {
    const root = db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='mem'").get().rootpage;
    offset = (root - 1) * db.prepare('PRAGMA page_size').get().page_size;
  } finally { db.close(); }
  assert.ok(offset >= 512);
  const fd = fs.openSync(saved.file,'r+');
  try { fs.writeSync(fd,Buffer.of(0),0,1,offset); } finally { fs.closeSync(fd); }
  assert.equal(verifyWorkspaceSnapshot(saved.file, hash(saved.file)).status, 'integrity-failed');
});

test('backup refuses a pre-existing output or sidecar without removing it', {skip: !supported}, async t => {
  const { backupWorkspace } = await import('../tools/workspace-snapshot.mjs');
  const {dir,file} = fixture(t);
  new core.Store(file,scope.workspace).close();
  const mk = fs.mkdtempSync;
  let target, name;
  t.mock.method(fs, 'mkdtempSync', prefix => {
    const folder = mk(prefix);
    target = path.join(folder, name);
    fs.writeFileSync(target, 'existing', {flag:'wx'});
    return folder;
  });
  for (name of ['incomplete','workspace.sqlite','workspace.sqlite-wal']) {
    const attempt = await backupWorkspace(file,dir);
    assert.equal(attempt.status, 'cleanup-required');
    assert.equal(fs.readFileSync(target, 'utf8'), 'existing');
  }
});

test('process loss before publication leaves only quarantined scratch; retry never reuses it', {skip:!supported}, async t=>{
  const { backupWorkspace } = await import('../tools/workspace-snapshot.mjs');
  const {dir,file} = fixture(t);
  new core.Store(file,scope.workspace).close();
  const moduleURL = new URL('../tools/workspace-snapshot.mjs',import.meta.url).href;
  const script = [
    "import fs from 'node:fs';",
    `import { backupWorkspace } from ${JSON.stringify(moduleURL)};`,
    'fs.renameSync = () => process.exit(19);',
    'await backupWorkspace(process.argv[1], process.argv[2]);',
  ].join('\n');
  const p = spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',script,file,dir],
    {encoding:'utf8',timeout:15000});
  assert.equal(p.status,19,p.stderr);
  const left = fs.readdirSync(dir).filter(n=>n.startsWith('workspace-backup-'));
  assert.equal(left.length,1);
  const folder = path.join(dir,left[0]);
  assert.deepEqual(fs.readdirSync(folder), ['incomplete']);
  const digest = hash(path.join(folder,'incomplete'));
  const retry = await backupWorkspace(file,dir);
  assert.equal(retry.status,'snapshot');
  assert.notEqual(path.dirname(retry.file),folder);
  assert.equal(hash(path.join(folder,'incomplete')),digest);
});
