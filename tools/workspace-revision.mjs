// Offline migration rehearsal only. Never attach the candidate to a Store.
import { createHash } from 'node:crypto';
import { classifyWorkspace } from '../modules/storage/workspace-format.cjs';

// The six revision numbers describe definitions, not the validity of records.
// The trial accepts only the exact baseline; optional/lazy objects require
// their own review. It never repairs or recreates missing business objects.
const fields = ['structure', 'evidence', 'revocation', 'isolation', 'index', 'derived'];
const ddl = `CREATE TABLE workspace_revision_v1 (
  dimension TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK (revision > 0)
) STRICT, WITHOUT ROWID`;

function requireState(ok) {
  if (!ok) throw new Error('Revision check failed');
}

function checkPages(db) {
  requireState(db.prepare('PRAGMA main.integrity_check(1)').get()?.integrity_check === 'ok');
  requireState(!db.prepare('PRAGMA main.foreign_key_check').get());
}

// Internal primitive for a fresh, disposable connection. Tests alone commit
// on synthetic files to simulate a future writer. Never unwind a caller transaction.
export function stageWorkspaceRevision(db) {
  let ownsAttempt = false;
  try {
    requireState(db.isTransaction === false);
    ownsAttempt = true; // a driver may throw after acquiring the reservation
    db.exec('BEGIN IMMEDIATE');
    // A previous integrity_check can leave SQLite’s empty temp schema open.
    const names = db.prepare('PRAGMA database_list').all().map(row => row.name);
    requireState(names.every(name => name === 'main' || name === 'temp'));
    if (names.includes('temp')) requireState(!db.prepare('SELECT 1 FROM temp.sqlite_schema LIMIT 1').get());
    requireState(['memory','wal','delete'].includes(db.prepare('PRAGMA main.journal_mode').get().journal_mode));
    const base = classifyWorkspace(db);
    requireState(base.state === 'current' && base.generation === 0);
    const count = db.prepare("SELECT count(*) AS n FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*'").get().n;
    if (count !== 81) {
      // setSessionIsolation creates this table even after a completed switch.
      const deferred = db.prepare("SELECT sql FROM main.sqlite_schema WHERE name='deferred_share_v1' AND type='table'").get();
      requireState(count === 82 && deferred?.sql === 'CREATE TABLE deferred_share_v1(workspace TEXT NOT NULL,sid TEXT NOT NULL,PRIMARY KEY(workspace,sid)) WITHOUT ROWID');
      requireState(!db.prepare('SELECT 1 FROM main.deferred_share_v1 LIMIT 1').get());
    }
    checkPages(db);

    db.exec(ddl);
    const insert = db.prepare('INSERT INTO main.workspace_revision_v1 VALUES (?, ?)');
    for (const key of fields) {
      requireState(base.versions[key] === 1);
      insert.run(key, base.versions[key]);
    }
    db.exec('PRAGMA main.user_version=1');
    requireState(db.prepare("SELECT sql FROM main.sqlite_schema WHERE name='workspace_revision_v1'").get()?.sql === ddl);
    const rows = db.prepare('SELECT dimension, revision FROM main.workspace_revision_v1').all();
    requireState(rows.length === fields.length && fields.every(key =>
      rows.some(row => row.dimension === key && row.revision === base.versions[key])));
    requireState(db.prepare('PRAGMA main.user_version').get().user_version === 1);
    checkPages(db);
  } catch {
    try { if (ownsAttempt && db.isTransaction) db.exec('ROLLBACK'); } catch { /* discard the connection */ }
    throw Object.assign(new Error('Revision unavailable'), {code:'revision_unavailable'});
  }
}

// Called only on the verified private deserialize() copy. The owner gets
// neither the trial bytes nor any authority to restore or recall them.
export function rehearseRevision(db, sha256) {
  requireState(db.prepare('PRAGMA database_list').get()?.file === '');
  requireState(db.prepare('PRAGMA main.journal_mode').get()?.journal_mode === 'memory');
  db.exec('PRAGMA query_only=OFF');
  stageWorkspaceRevision(db);
  db.exec('ROLLBACK');
  requireState(!db.isTransaction && classifyWorkspace(db).state === 'current');
  const bytes = db.serialize();
  try {
    requireState(createHash('sha256').update(bytes).digest('hex') === sha256.toLowerCase());
  } finally { bytes.fill(0); }
  return {status:'rolled-back'};
}
