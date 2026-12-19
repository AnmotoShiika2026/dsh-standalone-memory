// Synthetic, offline counterexamples for tools/workspace-revision.mjs.
// Only temporary workspace-local databases are used; a migrated database is never attached to a Store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../core.cjs';
import { stageWorkspaceRevision } from '../tools/workspace-revision.mjs';

const DIMENSIONS = ['derived', 'evidence', 'index', 'isolation', 'revocation', 'structure'];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(import.meta.dirname, '.revision-data-'));
  let store;
  t.after(() => {
    store?.close();
    assert.equal(path.dirname(root),import.meta.dirname);
    fs.rmSync(root,{recursive:true});
  });
  const f = {
    root, file: path.join(root, 'workspace.sqlite'), workspace: root,
    sid: 'synthetic-session-' + randomUUID(),
    peer: 'synthetic-peer-' + randomUUID(),
    secret: '鹅黄色桌面',
    withdrawn: '浅蓝色纸板',
  };
  store = new Store(f.file, f.workspace);
  const epoch = store.archiveStatus().epoch;
  assert.equal(store.archiveTurn({ sid: f.sid, epoch, user: { seq: 1, ts: 101, text: f.secret } }), 1);
  assert.equal(store.archiveTurn({ sid: f.sid, epoch, user: { seq: 2, ts: 102, text: f.withdrawn } }), 1);
  assert.equal(store.withdrawPreceding(f.sid, 4, '撤回上一条', { seq: 2, raw: f.withdrawn }), true);
  assert.equal(store.setSessionIsolation([f.peer], true), 1);
  return {...f,epoch,store};
}

function readState(db) {
  const schema = db.prepare("SELECT type, name, tbl_name, sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name").all()
    .map(row => ({ type: row.type, name: row.name, tbl_name: row.tbl_name, sql: row.sql }));
  const rows = {};
  for (const { name } of schema.filter(object => object.type === 'table')) {
    const quote = '"' + name.replaceAll('"', '""') + '"';
    rows[name] = db.prepare(`SELECT * FROM main.${quote}`).all();
  }
  return { schema, rows };
}

function withoutRevision(state) {
  return {
    schema: state.schema.filter(object => object.name !== 'workspace_revision_v1'),
    rows: Object.fromEntries(Object.entries(state.rows).filter(([name]) => name !== 'workspace_revision_v1')),
  };
}

function header(db) {
  return {
    userVersion: db.prepare('PRAGMA main.user_version').get().user_version,
    journalMode: db.prepare('PRAGMA main.journal_mode').get().journal_mode,
  };
}

function revisionRows(db) {
  return db.prepare('SELECT dimension, revision FROM main.workspace_revision_v1 ORDER BY dimension').all()
    .map(row => ({ dimension: row.dimension, revision: row.revision }));
}

function assertSeeded(f, state) {
  // The real Store.setSessionIsolation path adds the one allowed empty lazy table.
  assert.equal(state.schema.length, 82);
  assert.equal(state.schema.filter(object => object.name === 'deferred_share_v1' && object.type === 'table').length, 1);
  assert.deepEqual(state.rows.deferred_share_v1, []);
  // Surviving original user quote, withdrawn quote and its revocation markers, isolation marker.
  assert.deepEqual(state.rows.archive.map(row => ({ sid: row.sid, role: row.role, text: row.text })),
    [{ sid: f.sid, role: 'user', text: f.secret }]);
  assert.ok(state.rows.history_stop_v1.some(row => row.sid === f.sid && row.seq === 2));
  assert.ok(state.rows.history_resolved.some(row => row.sid === f.sid && row.seq === 4));
  assert.deepEqual(state.rows.isolated_session_v1.map(row => ({ workspace: row.workspace, sid: row.sid })),
    [{ workspace: f.workspace, sid: f.peer }]);
}

test('real isolation fixture stages revision in one transaction and ROLLBACK restores every value', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.file);
  try {
    const before = readState(db);
    assertSeeded(f, before);
    assert.equal(stageWorkspaceRevision(db), undefined);
    assert.equal(db.isTransaction, true);
    assert.deepEqual(header(db), { userVersion: 1, journalMode: 'wal' });
    assert.deepEqual(revisionRows(db), DIMENSIONS.map(dimension => ({ dimension, revision: 1 })));
    assert.deepEqual(withoutRevision(readState(db)), before);
    const observer = new DatabaseSync(f.file, { readOnly: true });
    try {
      // BEGIN IMMEDIATE is still uncommitted: another connection sees the old generation.
      assert.deepEqual(readState(observer), before);
      assert.equal(header(observer).userVersion, 0);
    } finally { observer.close(); }
    db.exec('ROLLBACK');
    assert.equal(db.isTransaction, false);
    assert.deepEqual(header(db), { userVersion: 0, journalMode: 'wal' });
    assert.deepEqual(readState(db), before);
    const reopened = new DatabaseSync(f.file, { readOnly: true });
    try { assert.deepEqual(readState(reopened), before); } finally { reopened.close(); }
    // Rollback restored the old writer as well: the resident Store can switch isolation again.
    assert.equal(f.store.sessionSelected(f.peer), true);
    assert.equal(f.store.setSessionIsolation([f.peer], false), 1);
    assert.equal(f.store.sessionSelected(f.peer), false);
  } finally { db.close(); }
});

test('a committed revision keeps values intact while the resident and a fresh Store refuse writes', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.file);
  try {
    const before = readState(db);
    assertSeeded(f, before);
    assert.equal(stageWorkspaceRevision(db), undefined);
    db.exec('COMMIT');
    assert.equal(db.isTransaction, false);
    assert.deepEqual(header(db), { userVersion: 1, journalMode: 'wal' });
    assert.deepEqual(revisionRows(db), DIMENSIONS.map(dimension => ({ dimension, revision: 1 })));
    const committed = readState(db);
    assert.deepEqual(withoutRevision(committed), before);

    // A second attempt on the already-committed nonzero generation rewrites nothing.
    assert.throws(() => stageWorkspaceRevision(db), { code: 'revision_unavailable' });
    assert.equal(db.isTransaction, false);
    assert.deepEqual(readState(db), committed);

    assert.throws(() => f.store.setSessionIsolation(['synthetic-blocked-' + randomUUID()], true),
      { code: 'storage_format_future' });
    assert.throws(() => f.store.archiveTurn({ sid: f.sid, epoch: f.epoch,
      user: { seq: 3, ts: 103, text: '石青色窗框' } }), { code: 'storage_format_future' });
    assert.throws(() => {
      const fresh = new Store(f.file, f.workspace);
      fresh.close();
    }, { code: 'storage_format_future' });
    assert.deepEqual(readState(db), committed);
  } finally { db.close(); }
});

test('every non-zero generation is refused without executing a migration write', t => {
  for (const generation of [1, 2, 99, -1, 2147483647]) {
    const f = fixture(t);
    const db = new DatabaseSync(f.file);
    try {
      db.exec(`PRAGMA main.user_version=${generation}`);
      const before = readState(db);
      const seen = [];
      const exec = db.exec, prepare = db.prepare;
      db.exec = function(sql, ...args) { seen.push(String(sql)); return exec.call(this, sql, ...args); };
      db.prepare = function(sql, ...args) { seen.push(String(sql)); return prepare.call(this, sql, ...args); };
      try {
        assert.throws(() => stageWorkspaceRevision(db), { code: 'revision_unavailable' }, `generation ${generation}`);
      } finally { db.exec = exec; db.prepare = prepare; }
      assert.equal(db.isTransaction, false, `generation ${generation} left a transaction`);
      assert.equal(header(db).userVersion, generation);
      assert.deepEqual(readState(db), before, `generation ${generation} changed data`);
      const writes = seen.filter(sql =>
        /CREATE\s+(?:TABLE|INDEX|TRIGGER|VIEW)|DROP\s+|ALTER\s+|INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM|PRAGMA\s+(?:main\.)?user_version\s*=/i.test(sql));
      assert.deepEqual(writes, [], `generation ${generation} executed a migration write`);
    } finally { db.close(); }
  }
});

test('an existing caller transaction is refused and left intact', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.file);
  try {
    const initial = readState(db);
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO archive_setting(project, enabled, since, epoch) VALUES (?, 1, 0, ?)')
      .run(f.workspace, 'synthetic-pending-caller-write');
    const pending = readState(db);
    assert.notDeepEqual(pending, initial);
    assert.throws(() => stageWorkspaceRevision(db), { code: 'revision_unavailable' });
    assert.equal(db.isTransaction, true);
    assert.equal(header(db).userVersion, 0);
    assert.deepEqual(readState(db), pending);
    db.exec('ROLLBACK');
    assert.equal(db.isTransaction, false);
    assert.deepEqual(readState(db), initial);
  } finally { db.close(); }
});

test('a failure after revision rows are written rolls back the partial transaction exactly', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.file);
  try {
    const before = readState(db);
    assertSeeded(f, before);
    const exec = db.exec;
    const seen = [];
    let injected = false;
    db.exec = function(sql, ...args) {
      seen.push(String(sql));
      if (/PRAGMA\s+(?:main\.)?user_version\s*=\s*1/i.test(String(sql))) {
        assert.deepEqual(revisionRows(db), DIMENSIONS.map(dimension => ({ dimension, revision: 1 })));
        injected = true;
        throw new Error('synthetic failure after revision rows');
      }
      return exec.call(this, sql, ...args);
    };
    try {
      assert.throws(() => stageWorkspaceRevision(db), { code: 'revision_unavailable' });
    } finally { db.exec = exec; }
    assert.equal(injected, true);
    assert.ok(seen.some(sql => /workspace_revision_v1/i.test(sql)));
    assert.equal(db.isTransaction, false);
    assert.equal(header(db).userVersion, 0);
    assert.equal(readState(db).schema.some(object => object.name === 'workspace_revision_v1'), false);
    assert.deepEqual(readState(db), before);
    assert.equal(db.prepare('PRAGMA main.integrity_check(1)').get().integrity_check, 'ok');
  } finally { db.close(); }
});
