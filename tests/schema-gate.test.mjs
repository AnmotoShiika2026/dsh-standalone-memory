import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../core.cjs';

// Exercise SQLite primitives for the proposed gate, not a production migration.
test('version marker and migration DDL are atomic and visible across connections', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-schema-gate-'));
  const file = path.join(dir, 'synthetic.sqlite');
  const a = new DatabaseSync(file), b = new DatabaseSync(file);
  t.after(() => { b.close(); a.close(); fs.rmSync(dir, {recursive:true, force:true}); });
  const version = db => db.prepare('PRAGMA user_version').get().user_version;
  const table = db => db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='synthetic'").get();
  a.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; CREATE TABLE synthetic(x); PRAGMA user_version=1;');
  assert.equal(version(a), 1);
  assert.equal(version(b), 0);
  assert.equal(table(b), undefined);
  assert.throws(() => b.exec('BEGIN IMMEDIATE;'), /locked|busy/i);
  a.exec('ROLLBACK;');
  assert.equal(version(a), 0);
  assert.equal(table(a), undefined);
  a.exec('BEGIN IMMEDIATE; CREATE TABLE synthetic(x); PRAGMA user_version=1; COMMIT;');
  b.exec('BEGIN IMMEDIATE;');
  try { assert.equal(version(b), 1); assert.ok(table(b)); } finally { b.exec('ROLLBACK;'); }
});

test('an unchanged migration version does not prove a policy trigger exists', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE synthetic(x); CREATE TRIGGER guard BEFORE INSERT ON synthetic BEGIN SELECT RAISE(ABORT,\'guard\'); END; PRAGMA user_version=1;');
    assert.throws(() => db.exec('INSERT INTO synthetic VALUES(1)'), /guard/);
    db.exec('DROP TRIGGER guard;');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='trigger' AND name='guard'").get(), undefined);
  } finally { db.close(); }
});

const SCOPE = 'C:/synthetic/writer-bootstrap';
const schemaOf = file => {
  const db = new DatabaseSync(file);
  try {
    return {
      version: db.prepare('PRAGMA user_version').get().user_version,
      objects: db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(row => ({...row})),
    };
  } finally { db.close(); }
};
const failExecAfter = (t, needle, failure) => {
  const original = DatabaseSync.prototype.exec, state = {fired: false};
  const mocked = t.mock.method(DatabaseSync.prototype, 'exec', function(sql, ...args) {
    const result = original.call(this, sql, ...args);
    if (!state.fired && typeof sql === 'string' && sql.includes(needle)) { state.fired = true; throw failure; }
    return result;
  });
  state.restore = () => { mocked.mock.restore(); assert.equal(DatabaseSync.prototype.exec, original); };
  return state;
};

test('writer bootstrap rolls back first initialization after a late DDL failure', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-writer-bootstrap-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'fresh.sqlite'), failure = new Error('synthetic writer bootstrap failure');
  const hook = failExecAfter(t, 'curated_policy_epoch_v1', failure);
  try { assert.throws(() => new Store(file, SCOPE), error => error === failure || error?.cause === failure); }
  finally { hook.restore(); }
  assert.equal(hook.fired, true);
  assert.deepEqual(schemaOf(file), {version: 0, objects: []});
});

test('writer bootstrap rolls back session_domains writes when an existing database fails', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-writer-bootstrap-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'existing.sqlite');
  const first = new Store(file, SCOPE); first.close();
  const seed = new DatabaseSync(file);
  seed.prepare('INSERT INTO history_stop_v1(workspace,sid,seq) VALUES(?,?,?)').run(SCOPE, 'seed-stop', 7);
  seed.close();
  const before = schemaOf(file), failure = new Error('synthetic writer bootstrap failure');
  const hook = failExecAfter(t, 'curated_policy_epoch_v1', failure);
  try { assert.throws(() => new Store(file, SCOPE, {sessionId: 'failed-session'}), error => error === failure || error?.cause === failure); }
  finally { hook.restore(); }
  assert.equal(hook.fired, true);
  const after = new DatabaseSync(file);
  try {
    assert.equal(after.prepare('SELECT count(*) AS n FROM session_domains').get().n, 0);
    assert.deepEqual(after.prepare('SELECT workspace, sid, seq FROM history_stop_v1').all().map(row => ({...row})), [{workspace: SCOPE, sid: 'seed-stop', seq: 7}]);
  } finally { after.close(); }
  assert.deepEqual(schemaOf(file), before);
});

test('writer bootstrap rejects a peer raising user_version before BEGIN IMMEDIATE without writing objects', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-writer-bootstrap-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'race.sqlite'), peer = new DatabaseSync(file);
  try {
    const original = DatabaseSync.prototype.exec;
    let fired = false;
    const mocked = t.mock.method(DatabaseSync.prototype, 'exec', function(sql, ...args) {
      if (!fired && typeof sql === 'string' && /\bBEGIN\s+IMMEDIATE\b/i.test(sql)) { fired = true; peer.exec('PRAGMA user_version=7'); }
      return original.call(this, sql, ...args);
    });
    try { assert.throws(() => new Store(file, SCOPE), {code: 'storage_format_future'}); }
    finally { mocked.mock.restore(); }
    assert.equal(DatabaseSync.prototype.exec, original);
    assert.equal(fired, true);
    assert.equal(peer.prepare('PRAGMA user_version').get().user_version, 7);
    assert.deepEqual(peer.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(row => ({...row})), []);
  } finally { peer.close(); }
});

test('writer bootstrap keeps WAL and generation 0 and reopens fresh and seeded databases', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-writer-bootstrap-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const seeded = path.join(dir, 'seeded.sqlite'), fresh = path.join(dir, 'fresh.sqlite');
  const initial = new Store(seeded, SCOPE); initial.close();
  const seed = new DatabaseSync(seeded);
  seed.prepare('INSERT INTO history_stop_v1(workspace,sid,seq) VALUES(?,?,?)').run(SCOPE, 'seed-stop', 7);
  seed.close();
  for (const file of [seeded, fresh]) {
    const first = new Store(file, SCOPE); first.close();
    const reopened = new Store(file, SCOPE); reopened.close();
    const raw = new DatabaseSync(file);
    try {
      assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
      assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 0);
      assert.ok(raw.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mem'").get());
      assert.ok(raw.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='curated_policy_epoch_v1'").get());
      if (file === seeded) assert.deepEqual(raw.prepare('SELECT workspace, sid, seq FROM history_stop_v1').all().map(row => ({...row})), [{workspace: SCOPE, sid: 'seed-stop', seq: 7}]);
    } finally { raw.close(); }
  }
});
