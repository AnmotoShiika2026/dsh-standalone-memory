// Only synthetic databases ever commit a trial generation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../core.cjs';
import { stageWorkspaceRevision as stage } from '../tools/workspace-revision.mjs';

const generation = db => db.prepare('PRAGMA user_version').get().user_version;
const schema = db => db.prepare('SELECT type,name,sql FROM main.sqlite_schema ORDER BY type,name').all();
const refused = db => assert.throws(() => stage(db), {code:'revision_unavailable'});

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(),'stm-revision-recovery-'));
  const file = path.join(root,'synthetic.sqlite');
  const connections = [];
  t.after(() => {
    for (const db of connections) db.close();
    assert.equal(path.dirname(root),path.resolve(tmpdir()));
    rmSync(root,{recursive:true});
  });
  new Store(file,root).close();
  function open() {
    const db = new DatabaseSync(file);
    connections.push(db);
    db.exec('PRAGMA busy_timeout=0');
    return db;
  }
  return {file,open};
}

test('staging cannot steal a writer lock or publish uncommitted changes', t => {
  const {open} = fixture(t);
  const db = open(), other = open(), before = schema(db);
  other.exec('BEGIN IMMEDIATE');
  refused(db);
  assert.equal(other.isTransaction,true);
  assert.equal(db.isTransaction,false);
  other.exec('ROLLBACK');
  assert.equal(stage(db),undefined);
  assert.equal(generation(db),1);
  assert.equal(generation(other),0);
  assert.deepEqual(schema(other),before);
  assert.throws(() => other.exec('BEGIN IMMEDIATE'),{errcode:5});
  db.exec('ROLLBACK');
  assert.deepEqual(schema(db),before);
});

test('leave caller transactions alone; reject temp objects and attached databases',t => {
  const db = fixture(t).open();
  db.exec('BEGIN; CREATE TEMP TABLE caller(x); INSERT INTO caller VALUES(7)');
  refused(db);
  assert.equal(db.isTransaction,true);
  assert.equal(db.prepare('SELECT x FROM temp.caller').get().x,7);
  db.exec('COMMIT');
  refused(db);
  db.exec("DROP TABLE temp.caller; ATTACH ':memory:' AS other");
  refused(db);
  db.exec('DETACH other; PRAGMA integrity_check'); // empty temp schema remains
  stage(db);
  db.exec('ROLLBACK');
});

for (const stop of ['BEGIN IMMEDIATE','CREATE TABLE','PRAGMA main.user_version=1']) {
  test(`exception just after ${stop} releases the reservation and rolls back`,t => {
    const db = fixture(t).open(), before = schema(db);
    const exec = db.exec.bind(db);
    let fired = false;
    db.exec = sql => {
      exec(sql);
      if (sql.startsWith(stop)) { fired = true; throw Error('private synthetic fault'); }
    };
    assert.throws(() => stage(db),{code:'revision_unavailable',message:'Revision unavailable'});
    assert.ok(fired);
    assert.equal(db.isTransaction,false);
    assert.equal(generation(db),0);
    assert.deepEqual(schema(db),before);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
}

for (const mode of ['after-header','after-stage']) {
  test(`child exit ${mode} recovers generation zero and permits a fresh migration`,t => {
    const {file,open} = fixture(t);
    const initial = new DatabaseSync(file);
    const before = schema(initial);
    initial.close();
    const url = new URL('../tools/workspace-revision.mjs',import.meta.url);
    const script = [
      "import { DatabaseSync } from 'node:sqlite';",
      `import { stageWorkspaceRevision } from ${JSON.stringify(url.href)};`,
      `const db = new DatabaseSync(${JSON.stringify(file)});`,
      'const exec = db.exec.bind(db);',
      "const ready = () => db.isTransaction && db.prepare('PRAGMA user_version').get().user_version === 1;",
      "db.exec = sql => { exec(sql); if (process.argv[1] === 'after-header' && ready()) process.exit(23); };",
      'stageWorkspaceRevision(db); if (ready()) process.exit(41);',
    ].join('\n');
    const r = spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',script,mode],{timeout:15000,encoding:'utf8'});
    assert.equal(r.status,mode === 'after-header' ? 23 : 41,r.stderr);
    const db = open();
    assert.equal(generation(db),0);
    assert.deepEqual(schema(db),before);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    stage(db);
    db.exec('COMMIT');
    const reopened = open();
    assert.equal(generation(reopened),1);
    const committed = schema(reopened);
    refused(reopened);
    assert.equal(generation(reopened),1);
    assert.deepEqual(schema(reopened),committed);
  });
}
