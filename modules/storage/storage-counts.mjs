import isolation from './session-isolation.cjs';

const unavailable = (status = 'unknown-schema') => ({status});
const unavailableIn = (scope, status) => ({
  scope, archive: unavailable(status), curated: unavailable(status), references: unavailable(status),
});
const validKey = (s, limit) => typeof s === 'string' && s.trim().length > 0 &&
  s.length <= limit && s.isWellFormed() && !s.includes('\0');

// Inspect only fixed schema metadata. Do not run database-supplied views or
// virtual tables, or let temp/attached objects shadow the main database.
function schema(db) {
  const tables = new Map(db.prepare('PRAGMA main.table_list').all().map(r => [r.name, r.type]));
  const columns = new Map();
  return {
    has: table => tables.has(table),
    supports(table, ...required) {
      if (tables.get(table) !== 'table') return false;
      if (!columns.has(table)) {
        // table is a fixed identifier from a supports() call below.
        columns.set(table, new Set(db.prepare(`PRAGMA main.table_xinfo(${table})`)
          .all().filter(r => r.hidden === 0).map(r => r.name)));
      }
      return required.every(name => columns.get(table).has(name));
    },
  };
}

const deniedOrFloor = (project, sid, seq) => `(
  EXISTS(SELECT 1 FROM main.history_denied h WHERE h.project COLLATE BINARY=${project} AND h.sid COLLATE BINARY=${sid} AND h.seq=${seq})
  OR EXISTS(SELECT 1 FROM main.history_floor f WHERE f.project COLLATE BINARY=${project} AND f.sid COLLATE BINARY=${sid} AND f.seq>=${seq})
)`;
const selected = sid => `EXISTS(SELECT 1 FROM main.isolated_session_v1 i WHERE i.workspace COLLATE BINARY=$workspace AND i.sid COLLATE BINARY=${sid})`;
const withinRoute = sid => `(($sid IS NULL AND NOT ${selected(sid)}) OR ${sid} COLLATE BINARY=$sid)`;
const totals = row => ({count: row.count, utf8Bytes: row.utf8Bytes});
// The database uses SQLite's UTF-8 encoding. Casting to BLOB counts bytes
// (including embedded NULs), not SQLite text characters; mem.raw is UTF-8.
const aggregates = payload => `count(*) AS count, coalesce(sum(length(CAST(${payload} AS BLOB))),0) AS utf8Bytes`;
const roleCondition = `a.role COLLATE BINARY IN ('user','assistant')`;
const visibleSource = (alias, seq) => `NOT ${deniedOrFloor(`${alias}.project`, `${alias}.sid`, seq)}
  AND ($sid IS NULL OR NOT ${deniedOrFloor('$workspace', `${alias}.sid`, seq)})`;
const archiveScope = `a.project COLLATE BINARY=$project AND ${withinRoute('a.sid')} AND ${roleCondition}
  AND ${visibleSource('a', 'a.userSeq')}`;

/**
 * Policy-visible owner inventory for one logical domain of a trusted, stable,
 * already-open SQLite snapshot. The caller owns snapshot, connection and host
 * identity verification. A verified actor ID only selects routing; it does
 * not turn a shared workspace inventory into a session history search.
 *
 * Returns aggregate original-payload bytes only. It does not verify, export
 * or grant access to native history, and never migrates/reconciles the file.
 */
export function readStorageCounts(db, {workspace, sessionId, globalIsolation = false} = {}, preview) {
  if (preview !== undefined && (!Number.isSafeInteger(preview?.beforeMs) || preview.beforeMs < 0 || !Number.isSafeInteger(preview?.budgetBytes) || preview.budgetBytes < 0)) throw new TypeError('Invalid retention preview');
  if (!validKey(workspace, 4096) || typeof globalIsolation !== 'boolean' ||
      (sessionId !== undefined && !validKey(sessionId, 512)) ||
      (globalIsolation && sessionId === undefined)) throw new TypeError('Invalid storage scope');
  const tables = schema(db);
  const logicalScope = globalIsolation ? 'session' : 'workspace';
  if (!tables.supports('isolated_session_v1', 'workspace', 'sid')) {
    return unavailableIn(logicalScope);
  }
  const isPrivate = globalIsolation || (sessionId !== undefined && !!db.prepare(
    'SELECT 1 FROM main.isolated_session_v1 WHERE workspace COLLATE BINARY=? AND sid COLLATE BINARY=? LIMIT 1',
  ).get(workspace, sessionId));
  const scope = isPrivate ? 'session' : 'workspace';
  // No normal Store open here: it may move deferred shares. With shared
  // routing, a pending move in this workspace makes its totals incomplete.
  if (!isPrivate && tables.has('deferred_share_v1')) {
    if (!tables.supports('deferred_share_v1', 'workspace', 'sid')) return unavailableIn(scope);
    const pending = db.prepare(`SELECT 1 FROM main.deferred_share_v1 d
      WHERE d.workspace COLLATE BINARY=$workspace AND NOT ${selected('d.sid')} LIMIT 1`).get({$workspace: workspace});
    if (pending) return unavailableIn(scope, 'pending-routing');
  }
  const args = {$workspace: workspace,
    $project: isPrivate ? isolation.domain(workspace, sessionId) : workspace,
    $sid: isPrivate ? sessionId : null};
  const result = unavailableIn(scope);
  if (db.prepare('PRAGMA main.encoding').get()?.encoding !== 'UTF-8' ||
      !tables.supports('history_denied', 'project', 'sid', 'seq') ||
      !tables.supports('history_floor', 'project', 'sid', 'seq')) return result;

  if (tables.supports('archive', 'project', 'sid', 'userSeq', 'role', 'text')) {
    const rows = db.prepare(`SELECT a.role, ${aggregates('a.text')}
      FROM main.archive a WHERE ${archiveScope} GROUP BY a.role COLLATE BINARY`).all(args);
    result.archive = {status: 'available', user: {count: 0, utf8Bytes: 0}, assistant: {count: 0, utf8Bytes: 0}};
    for (const row of rows) result.archive[row.role] = totals(row);
    if (preview && tables.supports('archive', 'ts')) {
      const older=db.prepare(`SELECT ${aggregates('a.text')} FROM main.archive a WHERE ${archiveScope} AND a.ts<$beforeMs`).get({...args,$beforeMs:preview.beforeMs});
      const bytes=result.archive.user.utf8Bytes+result.archive.assistant.utf8Bytes;
      result.retentionPreview={archiveOnly:true,beforeMs:preview.beforeMs,budgetBytes:preview.budgetBytes,older:totals(older),overBudgetBytes:Math.max(0,bytes-preview.budgetBytes)};
    }
  }

  if (tables.supports('import_reference_v1', 'project', 'sid', 'seq', 'userSeq', 'role', 'kind', 'text') &&
      tables.supports('import_reference_cut_v1', 'workspace', 'sid', 'cut') &&
      tables.supports('archive_veto', 'project') && tables.supports('archive_reply_fence', 'project', 'sid')) {
    const row = db.prepare(`SELECT ${aggregates('a.text')}
      FROM main.import_reference_v1 a WHERE ${archiveScope}
      AND ${visibleSource('a', 'a.seq')}
      AND NOT EXISTS(SELECT 1 FROM main.import_reference_cut_v1 c WHERE c.workspace COLLATE BINARY=$workspace AND c.sid COLLATE BINARY=a.sid AND c.cut>=a.userSeq)
      AND ((a.role COLLATE BINARY='user' AND a.seq=a.userSeq AND a.kind COLLATE BINARY IN ('derived-own-user-text','visible-user-text','selected-file-user-text'))
        OR (a.role COLLATE BINARY='assistant' AND a.kind COLLATE BINARY IN ('visible-assistant-text','selected-file-assistant-text')
          AND NOT EXISTS(SELECT 1 FROM main.archive_veto v WHERE v.project COLLATE BINARY=$workspace)
          AND NOT EXISTS(SELECT 1 FROM main.archive_reply_fence f WHERE f.project COLLATE BINARY=$workspace AND f.sid COLLATE BINARY=a.sid)))`).get(args);
    result.references = {status: 'available', ...totals(row)};
  }

  if (tables.supports('mem', 'rowid', 'id', 'project', 'raw', 'source') &&
      tables.supports('mem_consent_v2', 'r') && tables.supports('mem_search_only', 'id') &&
      tables.supports('mem_sealed_v1', 'r') && tables.supports('history_permit_v2', 'project', 'sid', 'seq') &&
      tables.supports('history_gap_v1', 'project', 'sid', 'lo', 'hi') &&
      tables.supports('shared_source_cut_v1', 'workspace', 'sid', 'cut') &&
      tables.supports('curated_policy_epoch_v1', 'project')) {
    if (!db.prepare('SELECT 1 FROM main.curated_policy_epoch_v1 WHERE project COLLATE BINARY=? LIMIT 1').get(args.$project)) {
      result.curated = unavailable('not-reviewed');
    } else {
      // Mirror mem_visible_v3's two grants using a disjunction instead of
      // UNION ALL: one physical curated row can qualify for both grants.
      // Parse only valid source JSON; malformed provenance is not counted.
      // In a private domain, require a source bound to that exact session;
      // a note without a session-bound host quote cannot establish that tie.
      const row = db.prepare(`WITH scoped AS (
        SELECT m.rowid AS r, m.id, m.raw, m.project,
          CASE WHEN json_valid(m.source) THEN m.source END AS src
        FROM main.mem m WHERE m.project COLLATE BINARY=$project
          AND NOT EXISTS(SELECT 1 FROM main.mem_sealed_v1 s WHERE s.r=m.rowid)
      ), provenance AS (
        SELECT r,id,raw,project,coalesce(json_extract(src,'$.kind'),'') AS kind,
          json_extract(src,'$.sessionId') AS sid, json_extract(src,'$.seq') AS seq
        FROM scoped WHERE json_type(src)='object'
      ) SELECT ${aggregates('m.raw')} FROM provenance m
      WHERE ($sid IS NULL AND m.kind COLLATE BINARY<>'host-user-quote') OR (
        m.kind COLLATE BINARY='host-user-quote' AND typeof(m.sid)='text' AND length(m.sid)>0 AND typeof(m.seq)='integer' AND m.seq BETWEEN 0 AND 9007199254740991
        AND ${withinRoute('m.sid')}
        AND NOT ${deniedOrFloor('m.project', 'm.sid', 'm.seq')}
        AND NOT ${deniedOrFloor('$workspace', 'm.sid', 'm.seq')}
        AND NOT EXISTS(SELECT 1 FROM main.history_gap_v1 g WHERE g.project COLLATE BINARY IN (m.project,$workspace) AND g.sid COLLATE BINARY=m.sid AND m.seq BETWEEN g.lo AND g.hi)
        AND ($sid IS NOT NULL OR NOT EXISTS(SELECT 1 FROM main.shared_source_cut_v1 c WHERE c.workspace COLLATE BINARY=$workspace AND c.sid COLLATE BINARY=m.sid AND c.cut>=m.seq))
        AND (EXISTS(SELECT 1 FROM main.mem_consent_v2 c WHERE c.r=m.r) OR (
          EXISTS(SELECT 1 FROM main.mem_search_only q WHERE q.id COLLATE BINARY=m.id)
          AND EXISTS(SELECT 1 FROM main.history_permit_v2 h WHERE h.project COLLATE BINARY=m.project AND h.sid COLLATE BINARY=m.sid AND h.seq=m.seq)
        )))`).get(args);
      result.curated = {status: 'available', rows: totals(row)};
    }
  }
  return result;
}
