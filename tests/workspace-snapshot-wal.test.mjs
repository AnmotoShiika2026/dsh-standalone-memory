// WAL consistency and concurrent-writer controls for offline workspace snapshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../core.cjs';
import { backupWorkspace, verifyWorkspaceSnapshot } from '../tools/workspace-snapshot.mjs';

const HASH = /^[0-9a-f]{64}$/;
const sidecars = ['-wal', '-shm', '-journal'];

function businessState(db) {
  return [
    'SELECT * FROM archive ORDER BY sid, seq',
    'SELECT * FROM isolated_session_v1 ORDER BY workspace, sid',
    'SELECT * FROM session_domains ORDER BY workspace, sid',
    'SELECT * FROM curated_policy_epoch_v1 ORDER BY project',
  ].map(sql => db.prepare(sql).all());
}

function seed(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'stm-snapshot-wal-'));
  const source = path.join(root,'main.sqlite'), output = path.join(root,'trusted-output');
  mkdirSync(output);
  const token = randomUUID(), sid = `wal-${token}`, text = 'WAL-only synthetic quote';
  let keeper;
  t.after(() => {
    try { keeper?.close(); } finally { rmSync(root, {recursive:true,force:true}); }
  });
  const store = new Store(source,root);
  try {
    const epoch = store.archiveStatus().epoch;
    assert.equal(store.archiveTurn({sid,epoch,user:{seq:1,ts:100,text}}),1);
    assert.equal(store.setSessionIsolation([sid],true),1);
    keeper = new DatabaseSync(source);
    assert.equal(keeper.prepare('SELECT sid FROM archive').get().sid,sid);
  } finally { store.close(); }
  // A naive main-file copy cannot pass: the committed token is still only in WAL.
  assert.equal(readFileSync(source).includes(token),false);
  assert.equal(readFileSync(source+'-wal').includes(token),true);
  assert.equal(readFileSync(source).includes(text),false);
  assert.equal(readFileSync(source+'-wal').includes(text),true);
  const baseline = businessState(keeper);
  const unchanged = () => {
    assert.equal(keeper.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    assert.equal(keeper.prepare('PRAGMA user_version').get().user_version,0);
    assert.deepEqual(businessState(keeper),baseline);
  };
  unchanged();
  return {source,output,root,keeper,sid,text,baseline,unchanged};
}

async function capture(f) {
  const saved = await backupWorkspace(f.source,f.output);
  assert.equal(saved.status,'snapshot');
  assert.equal(saved.recall,false);
  const {file,sha256} = saved;
  assert.match(sha256,HASH);
  assert.ok(path.isAbsolute(file) && lstatSync(file).isFile());
  assert.equal(path.dirname(path.dirname(file)),f.output);
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),sha256);
  assert.deepEqual(verifyWorkspaceSnapshot(file,sha256),{status:'verified',recall:false});
  for (const suffix of sidecars) assert.equal(existsSync(file+suffix),false);
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'delete');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    const state = businessState(db);
    assert.deepEqual(state,f.baseline);
    const [[archive],[isolation],[domain],epochs] = state;
    assert.deepEqual([archive.sid,archive.role,archive.text,archive.project],
      [f.sid,'user',f.text,domain.scope]);
    assert.deepEqual([isolation.workspace,isolation.sid,domain.workspace,domain.sid],
      [f.root,f.sid,f.root,f.sid]);
    assert.ok(epochs.some(row => row.project === domain.scope));
  } finally { db.close(); }
  assert.deepEqual(readdirSync(path.dirname(file)),[path.basename(file)]);
  f.unchanged();
  return file;
}

test('snapshot preserves WAL-only committed archive and isolation rows as a standalone DELETE database', { timeout: 60_000 }, async (t) => {
  const f = seed(t);
  const first = await capture(f);
  assert.deepEqual(verifyWorkspaceSnapshot(first,'0'.repeat(64)),{status:'digest-mismatch',recall:false});
  const second = await capture(f);
  assert.notEqual(path.dirname(first),path.dirname(second));
  assert.equal(readdirSync(f.output).length,2);
});

test('backup refuses an active uncommitted writer without resolving it, then succeeds after rollback', { timeout: 60_000 }, async (t) => {
  const f = seed(t);
  const writer = new DatabaseSync(f.source);
  const pending = db => db.prepare('SELECT count(*) n FROM isolated_session_v1 WHERE sid=?').get('pending').n;
  try {
    writer.exec('BEGIN IMMEDIATE');
    writer.prepare('INSERT INTO isolated_session_v1(workspace,sid) VALUES (?,?)').run(f.root,'pending');
    assert.deepEqual([pending(writer),pending(f.keeper)],[1,0]);
    assert.deepEqual(await backupWorkspace(f.source,f.output),{status:'busy',recall:false});
    assert.equal(writer.isTransaction,true);
    assert.deepEqual([pending(writer),pending(f.keeper)],[1,0]);
    assert.deepEqual(readdirSync(f.output),[]);
    f.unchanged();
    writer.exec('ROLLBACK');
    assert.equal(writer.isTransaction,false);
    assert.equal(pending(writer),0);
  } finally { writer.close(); }
  await capture(f);
  assert.equal(pending(f.keeper),0);
});

test('a second writer cannot change revocation state during the asynchronous SQLite copy', async t => {
  const f = seed(t);
  const writer = new DatabaseSync(f.source);
  try {
    writer.exec('PRAGMA busy_timeout=0');
    const pending = backupWorkspace(f.source,f.output);
    // The call has submitted SQLite backup, but its completion has not run yet.
    try {
      assert.throws(() => writer.exec('BEGIN IMMEDIATE'), error => error.errcode === 5);
    } finally { assert.equal((await pending).status,'snapshot'); }
    writer.exec('BEGIN IMMEDIATE; ROLLBACK');
    f.unchanged();
  } finally { writer.close(); }
});
