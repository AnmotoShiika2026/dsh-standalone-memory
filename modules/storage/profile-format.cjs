'use strict';
const {classifyFormat} = require('./format-guard.cjs');

// The two profile files are not workspaces. Match their complete generation-0
// schema, including implicit indexes, before interpreting any rows as grants.
const POLICY = 'CREATE TABLE policy(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),since INTEGER NOT NULL CHECK(since>=0)) STRICT';
const EVERYDAY = 'CREATE TABLE everyday_policy(domain TEXT PRIMARY KEY, setting TEXT NOT NULL, generation TEXT NOT NULL) STRICT';
const RECEIPTS = 'CREATE TABLE receipts(id TEXT PRIMARY KEY,cwd TEXT NOT NULL,born INTEGER NOT NULL,title TEXT) STRICT';

function classifyProfileFormat(db, kind) {
  const {state,reason,generation} = classifyFormat(db);
  const report = (state,reason) => Object.freeze({state,reason,generation});
  if (state !== 'current') return report(state,reason);
  if (kind !== 'policy' && kind !== 'receipts') return report('unverified','unknown_kind');
  try {
    if (db.prepare('PRAGMA main.application_id').get()?.application_id !== 0) return report('unverified','foreign_application');
    const rows = db.prepare('SELECT type,name,tbl_name,sql FROM main.sqlite_schema LIMIT 4').all();
    if (!rows.length) {
      return db.prepare('PRAGMA main.schema_version').get()?.schema_version === 0 &&
        db.prepare('PRAGMA main.page_count').get()?.page_count <= 1
        ? report('empty','no_objects') : report('unverified','previous_schema');
    }
    const matches = (type,name,table,sql) => rows.some(r => r.type === type && r.name === name &&
      r.tbl_name === table && r.sql === sql);
    const table = (name,sql) => matches('table',name,name,sql);
    const indexed = (name,sql) => table(name,sql) && matches('index','sqlite_autoindex_'+name+'_1',name,null);
    if (kind === 'receipts') {
      if (rows.length === 2 && indexed('receipts',RECEIPTS)) return report('current','none');
    } else if (table('policy',POLICY)) {
      if (rows.length === 1) {
        // The known single-table writer issued one DDL statement. A later
        // schema cookie or freed pages can refute this origin, never prove it.
        if (db.prepare('PRAGMA main.schema_version').get()?.schema_version !== 1 ||
            db.prepare('PRAGMA main.freelist_count').get()?.freelist_count !== 0) {
          return report('unverified','previous_schema');
        }
        return report('legacy','policy_only');
      }
      if (rows.length === 3 && indexed('everyday_policy',EVERYDAY)) return report('current','none');
    }
    return report('unverified','unexpected_schema');
  } catch { return report('unverified','unreadable'); }
}

// Called in the transaction that uses the result. Only the exclusive file
// creator can initialize; a pre-existing empty file may be a failed bootstrap.
function assertProfileFormat(db, kind, {created=false, allowLegacy=false} = {}) {
  const result = classifyProfileFormat(db,kind);
  if (created ? result.state === 'empty' : result.state === 'current' || (allowLegacy && result.state === 'legacy')) return result;
  const error = Error('Unsupported profile storage format');
  error.code = result.state === 'future' ? 'storage_format_future' : 'storage_format_unverified';
  throw error;
}

module.exports = {POLICY,EVERYDAY,RECEIPTS,classifyProfileFormat,assertProfileFormat};
