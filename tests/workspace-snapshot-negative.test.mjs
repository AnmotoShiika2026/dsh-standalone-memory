// Independent negative controls for tools/workspace-snapshot.mjs.
// Every fixture is a synthetic, offline workspace under the test temp root.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../core.cjs';
import { classifyWorkspace } from '../modules/storage/workspace-format.cjs';
import { classifyProfileFormat } from '../modules/storage/profile-format.cjs';
import { profileImportPolicy } from '../modules/imports/import-policy.mjs';
import { backupWorkspace, verifyWorkspaceSnapshot, rehearseWorkspaceSnapshot } from '../tools/workspace-snapshot.mjs';

const SIDECARS = ['-wal', '-shm', '-journal'];
const sha256Of = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const namesIn = dir => fs.readdirSync(dir).sort();

function fixture(t, seed = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-snapshot-neg-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const sourceDir = path.join(root,'source'), outDir = path.join(root,'output');
  fs.mkdirSync(sourceDir); fs.mkdirSync(outDir);
  const tag = randomUUID();
  const f = {root, sourceDir, outDir, source:path.join(sourceDir,'workspace.sqlite'),
    workspace:root, sid:tag, peer:'private-'+tag, secret:'淡蓝色纸片', withdrawn:'小麦色桌面'};
  if (seed) seedWorkspace(f);
  return f;
}

function withRaw(file, fn, options = {}) {
  const db = new DatabaseSync(file, options);
  try { return fn(db); } finally { db.close(); }
}

function seedWorkspace(f) {
  const store = new Store(f.source, f.workspace);
  try {
    const epoch = store.archiveStatus().epoch;
    assert.equal(store.archiveTurn({ sid: f.sid, epoch, user: { seq: 1, ts: 101, text: f.secret } }), 1);
    assert.equal(store.archiveTurn({ sid: f.sid, epoch, user: { seq: 2, ts: 102, text: f.withdrawn } }), 1);
    assert.equal(store.withdrawPreceding(f.sid, 4, '撤回上一条', { seq: 2, raw: f.withdrawn }), true);
    assert.equal(store.setSessionIsolation([f.peer], true), 1);
  } finally {
    store.close();
  }
  assert.deepEqual(namesIn(f.sourceDir),[path.basename(f.source)]);
}

function denied(report) {
  assert.ok(['unsupported-source','unsafe-sidecar','unavailable','invalid-path','busy','integrity-failed',
    'invalid-request','unsupported-format','digest-mismatch','invalid-snapshot','sidecar-present'].includes(report.status));
  assert.deepEqual(report,{status:report.status,recall:false});
}

function fingerprint(file) {
  const info = fs.lstatSync(file,{throwIfNoEntry:false});
  return info?.isFile() ? sha256Of(file) : info?.isDirectory() ? namesIn(file) : null;
}

async function refuseSource(f, parent = f.outDir) {
  const state = () => [namesIn(f.root),namesIn(f.sourceDir),fingerprint(f.source),fingerprint(parent)];
  const before = state();
  const first = await backupWorkspace(f.source,parent);
  denied(first);
  assert.deepEqual(await backupWorkspace(f.source,parent),first);
  assert.deepEqual(state(),before);
}

function refuseCopy(file, digest = sha256Of(file)) {
  const state = () => [namesIn(path.dirname(file)), fingerprint(file)];
  const before = state();
  const first = verifyWorkspaceSnapshot(file,digest);
  denied(first);
  assert.deepEqual(verifyWorkspaceSnapshot(file,digest),first);
  denied(rehearseWorkspaceSnapshot(file,digest));
  assert.deepEqual(state(),before);
}

async function capture(f) {
  const saved = await backupWorkspace(f.source,f.outDir);
  const {file,sha256} = saved;
  assert.deepEqual(saved,{status:'snapshot',recall:false,file,sha256:sha256Of(file)});
  assert.equal(path.dirname(path.dirname(file)),f.outDir);
  assert.deepEqual(verifyWorkspaceSnapshot(file,sha256),{status:'verified',recall:false});
  return saved;
}

test('independent copies retain only surviving archive rows and withdrawal state',async t=>{
  const f = fixture(t), hash = sha256Of(f.source);
  const a = await capture(f), b = await capture(f);
  assert.notEqual(path.dirname(a.file),path.dirname(b.file));
  assert.equal(namesIn(f.outDir).length,2);
  for (const {file,sha256} of [a,b]) {
    withRaw(file,db=>{
      assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0);
      assert.equal(db.prepare('PRAGMA application_id').get().application_id, 0);
      assert.equal(db.prepare('PRAGMA integrity_check(1)').get().integrity_check, 'ok');
      assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
      assert.equal(classifyWorkspace(db).state, 'current');
      assert.equal(db.prepare('SELECT count(*) AS n FROM archive').get().n, 1);
      assert.equal(db.prepare('SELECT count(*) AS n FROM history_stop_v1').get().n, 1);
      assert.equal(db.prepare('SELECT count(*) AS n FROM history_resolved').get().n, 1);
      assert.equal(db.prepare('SELECT text FROM archive').get().text,f.secret);
    },{readOnly:true});
    assert.deepEqual(namesIn(path.dirname(file)),[path.basename(file)]);
    assert.equal(sha256Of(file),sha256);
  }
  assert.equal(sha256Of(f.source),hash);
  assert.deepEqual(namesIn(f.sourceDir),[path.basename(f.source)]);
});

const variants = [
  { name: 'future generation', seeded: true, tamper: f => withRaw(f.source, db => db.exec('PRAGMA user_version=1')) },
  { name: 'foreign application id', seeded: true, tamper: f => withRaw(f.source, db => db.exec('PRAGMA application_id=42')) },
  { name: 'unrelated sqlite schema', seeded: false, tamper: f => withRaw(f.source, db => { db.exec('CREATE TABLE notes(body TEXT)'); db.prepare('INSERT INTO notes(body) VALUES(?)').run(f.secret); }) },
  { name: 'empty sqlite', seeded: false, tamper: f => withRaw(f.source, () => {}) },
  { name: 'missing source', seeded: false, tamper: f => { assert.equal(fs.existsSync(f.source),false); } },
  { name: 'directory in place of source', seeded: false, tamper: f => { fs.mkdirSync(f.source); } },
  { name: 'random bytes', seeded: false, tamper: f => fs.writeFileSync(f.source, randomBytes(16384)) },
  { name: 'truncated tail page', seeded: true, tamper: f => {
    const bytes = fs.readFileSync(f.source);
    const pageSize = bytes.readUInt16BE(16) === 1 ? 65536 : bytes.readUInt16BE(16);
    const pages = bytes.readUInt32BE(28);
    assert.ok(pages > 1, 'synthetic workspace should have more than one page');
    fs.writeFileSync(f.source, bytes.subarray(0, (pages - 1) * pageSize));
  } },
  { name: 'corrupted b-tree page header', seeded: true, tamper: f => {
    const bytes = fs.readFileSync(f.source);
    bytes[4096] = 0x00;
    fs.writeFileSync(f.source, bytes);
  } },
];

const revocationTampers = [
  { name: 'routing table dropped with a selected session', sql: 'DROP TABLE deferred_share_v1' },
  { name: 'curated_hide_v1 trigger dropped', sql: 'DROP TRIGGER curated_hide_v1' },
  { name: 'curated_hide_v1 trigger replaced by a no-op', sql: 'DROP TRIGGER curated_hide_v1; CREATE TRIGGER curated_hide_v1 AFTER INSERT ON mem_sealed_v1 BEGIN SELECT 1; END' },
  { name: 'history_stop_v1 table dropped', sql: 'DROP TABLE history_stop_v1' },
  { name: 'history_denied table dropped', sql: 'DROP TABLE history_denied' },
  { name: 'history_resolved table dropped', sql: 'DROP TABLE history_resolved' },
  { name: 'mem_sealed_v1 table dropped', sql: 'DROP TABLE mem_sealed_v1' },
  { name: 'history_native_delete_v1 trigger dropped', sql: 'DROP TRIGGER history_native_delete_v1' },
  { name: 'history_stop_v1 table spoofed as a view', sql: 'DROP TABLE history_stop_v1; CREATE VIEW history_stop_v1 AS SELECT workspace,sid,seq FROM history_denied' },
];

for (const {name,seeded,tamper,sql} of [...variants,...revocationTampers]) {
  test('backup rejects '+name+' without changing source, sidecars or output',async t=>{
    const f = fixture(t,seeded ?? true);
    if (sql) withRaw(f.source, db=>db.exec(sql)); else tamper(f);
    await refuseSource(f);
  });
}

for (const kind of ['missing','regular file']) {
  test('backup refuses '+kind+' as output directory',async t=>{
    const f = fixture(t), target = path.join(f.root,'not-a-directory');
    if (kind === 'regular file') fs.writeFileSync(target,f.secret);
    await refuseSource(f,target);
  });
}

test('verification rejects wrong hashes, changes, foreign and damaged snapshots even with new hashes',async t=>{
  const f = fixture(t), {file,sha256} = await capture(f);
  for (const wrong of ['0'.repeat(64),'f'.repeat(64),sha256Of(f.source),'bad']) refuseCopy(file,wrong);
  const copy = path.join(f.root,'probe.sqlite');
  const bytes = fs.readFileSync(file);
  for (const sql of [
    'PRAGMA user_version=1','PRAGMA application_id=42','DROP TABLE archive',
    ...revocationTampers.map(v=>v.sql),
  ]) {
    fs.writeFileSync(copy,bytes);
    withRaw(copy,db=>db.exec(sql));
    refuseCopy(copy);
  }
  for (const data of [Buffer.alloc(0),randomBytes(bytes.length),bytes.subarray(0,-17),
    Buffer.concat([bytes,Buffer.from('trailing')])]) {
    fs.writeFileSync(copy,data);
    refuseCopy(copy);
  }
  const other = path.join(f.root,'other.sqlite');
  withRaw(other,db=>db.exec('CREATE TABLE notes(body TEXT)'));
  refuseCopy(other);
  bytes[bytes.length-1] ^= 0x5a;
  fs.writeFileSync(copy,bytes);
  refuseCopy(copy,sha256);
  assert.equal(verifyWorkspaceSnapshot(file,sha256).status,'verified');
});

test('a verified isolation layout may rehearse, but a pending move or lookalike may not',async t=>{
  const f = fixture(t), {file,sha256} = await capture(f);
  assert.deepEqual(rehearseWorkspaceSnapshot(file,sha256),{status:'rolled-back',recall:false});
  assert.equal(sha256Of(file),sha256);
  withRaw(file,db=>db.prepare('INSERT INTO deferred_share_v1 VALUES(?,?)').run(f.workspace,f.sid));
  denied(rehearseWorkspaceSnapshot(file,sha256Of(file)));
  withRaw(file,db=>db.exec('DROP TABLE deferred_share_v1; CREATE TABLE deferred_share_v1(workspace,sid)'));
  denied(rehearseWorkspaceSnapshot(file,sha256Of(file)));
  withRaw(file,db=>db.exec('DROP TABLE deferred_share_v1'));
  refuseCopy(file);
});

test('a failed or incomplete rollback cannot return a successful rehearsal',async t=>{
  const {file,sha256} = await capture(fixture(t));
  const exec = DatabaseSync.prototype.exec;
  let hit = false;
  t.mock.method(DatabaseSync.prototype,'exec',function(sql) {
    if (sql === 'ROLLBACK') {
      hit = true;
      exec.call(this, 'ROLLBACK; DELETE FROM history_stop_v1');
      return;
    }
    return exec.call(this,sql);
  });
  denied(rehearseWorkspaceSnapshot(file,sha256));
  assert.equal(hit,true);
  assert.equal(sha256Of(file),sha256);
  assert.equal(verifyWorkspaceSnapshot(file,sha256).status,'verified');
});

test('both verification and rehearsal refuse extra or partial workspace definitions',async t=>{
  const {file} = await capture(fixture(t));
  for (const sql of ['CREATE INDEX extra ON archive(sid)', 'CREATE TABLE everyday_event_v1(unverified)']) {
    withRaw(file,db=>db.exec(sql));
    const before = sha256Of(file);
    refuseCopy(file,before);
    assert.equal(sha256Of(file),before);
    withRaw(file,db=>db.exec(sql.startsWith('CREATE INDEX') ? 'DROP INDEX extra' : 'DROP TABLE everyday_event_v1'));
  }
});

test('each sidecar vetoes verification even when empty and remains intact',async t=>{
  const f = fixture(t), {file,sha256} = await capture(f);
  for (const suffix of SIDECARS) {
    for (const value of ['',f.secret]) {
      fs.writeFileSync(file+suffix,value,{flag:'wx'});
      refuseCopy(file,sha256);
      assert.equal(fs.readFileSync(file+suffix,'utf8'),value);
      fs.unlinkSync(file+suffix);
      assert.equal(verifyWorkspaceSnapshot(file,sha256).status,'verified');
    }
  }
});

test('missing verification input or directory is not created or modified',async t=>{
  const f = fixture(t), {sha256} = await capture(f);
  refuseCopy(path.join(f.root,'absent'),sha256);
  refuseCopy(f.outDir,sha256);
});

test('an idle WAL peer keeps its sidecars and remains usable',async t=>{
  const f = fixture(t);
  const peer = new DatabaseSync(f.source);
  try {
    const count = () => peer.prepare('SELECT count(*) n FROM archive').get().n;
    assert.equal(count(),1);
    const before = namesIn(f.sourceDir), sha = sha256Of(f.source);
    for (const suffix of ['-wal','-shm']) assert.ok(fs.existsSync(f.source+suffix));
    await capture(f);
    assert.deepEqual(namesIn(f.sourceDir),before);
    assert.equal(sha256Of(f.source),sha);
    assert.equal(count(),1);
  } finally { peer.close(); }
});

test('uncommitted history stops stay with their writer and never enter output',async t=>{
  const f = fixture(t), writer = new DatabaseSync(f.source);
  const stops = db => db.prepare('SELECT sid,seq FROM history_stop_v1 ORDER BY seq').all();
  let baseline;
  try {
    writer.exec('BEGIN IMMEDIATE');
    baseline = stops(writer);
    assert.equal(baseline.length,1);
    const insert = writer.prepare('INSERT INTO history_stop_v1(workspace,sid,seq) VALUES(?,?,?)');
    insert.run(f.workspace,'pending',424242);
    const before = namesIn(f.sourceDir);
    for (let i=0;i<2;i++) {
      assert.deepEqual(await backupWorkspace(f.source,f.outDir),{status:'busy',recall:false});
      assert.deepEqual(namesIn(f.sourceDir),before);
      assert.deepEqual(namesIn(f.outDir),[]);
    }
    assert.equal(writer.isTransaction,true);
    assert.equal(stops(writer)[1].sid,'pending');
    insert.run(f.workspace,'pending-2',424243);
    assert.equal(stops(writer).length,3);
    writer.exec('ROLLBACK');
    assert.deepEqual(stops(writer),baseline);
  } finally { writer.close(); }
  const {file} = await capture(f);
  withRaw(file,db=>assert.deepEqual(stops(db),baseline),{readOnly:true});
});

test('individually valid workspace and policy copies are not a recovery point', async t=>{
  const f = fixture(t,false);
  const home = path.join(f.root,'profile-home');
  const refreshPolicy = enabled => {
    const prior = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
      const policy = profileImportPolicy('synthetic',enabled,{experimentalEverydayReminder:true});
      return {since:policy(), generation:policy.generation('everydayReminder')};
    } finally {
      if (prior === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = prior;
    }
  };
  const policy = path.join(home,'data','dsh-standalone-memory',
    'import-'+createHash('sha256').update('synthetic').digest('hex')+'.policy');
  const oldPolicy = path.join(f.root,'old-policy.sqlite');
  const enabled = refreshPolicy(true);
  assert.ok(enabled.generation);
  fs.copyFileSync(policy,oldPolicy,fs.constants.COPYFILE_EXCL);
  const store = new Store(f.source,f.workspace);
  let older, newer;
  try {
    const user = {seq:1,ts:101,text:f.secret};
    assert.equal(store.archiveTurn({sid:f.sid,epoch:store.archiveStatus().epoch,user}),1);
    older = await capture(f);
    assert.equal(store.withdrawPreceding(f.sid,2,'撤回上一条',{seq:1,raw:f.secret}),true);
    assert.deepEqual(refreshPolicy(false),{since:Infinity,generation:null});
    newer = await capture(f);
  } finally { store.close(); }

  for (const [copy, policyCopy, archiveRows, policyEnabled] of [
    [older,policy,1,0], [newer,oldPolicy,0,1],
  ]) {
    const readonly = {readOnly:true};
    assert.equal(withRaw(policyCopy,db=>classifyProfileFormat(db,'policy').state,readonly),'current');
    assert.equal(withRaw(policyCopy,db=>db.prepare('SELECT enabled FROM policy').get().enabled,readonly),policyEnabled);
    assert.equal(withRaw(copy.file,db=>db.prepare('SELECT count(*) n FROM archive').get().n,readonly),archiveRows);
    const files = [copy.file, policyCopy];
    const state = () => files.map(file=>[sha256Of(file),namesIn(path.dirname(file))]);
    const before = state();
    assert.deepEqual(verifyWorkspaceSnapshot(copy.file,copy.sha256),{status:'verified',recall:false});
    assert.deepEqual(rehearseWorkspaceSnapshot(copy.file,copy.sha256),{status:'rolled-back',recall:false});
    assert.deepEqual(state(),before);
  }
});
