import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
