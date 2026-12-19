'use strict';
const { createHash } = require('node:crypto');
const { visibleV2 } = require('./primitives.cjs');

// Run only on a writer, after scope selection. WAL setup stays outside transactions.
function installSchema(db, project, workspace, sid, transaction) {
  db.exec(`CREATE TABLE IF NOT EXISTS mem (
      rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, project TEXT NOT NULL,
      dedup TEXT NOT NULL, raw BLOB NOT NULL, summary TEXT NOT NULL, tags TEXT NOT NULL,
      source TEXT NOT NULL, UNIQUE(project,dedup));
    CREATE VIRTUAL TABLE IF NOT EXISTS mem_idx USING fts5(scope,summary,keywords,body);
    CREATE TABLE IF NOT EXISTS mem_meta(r INTEGER PRIMARY KEY,type TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL,slot TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mem_topic(project TEXT NOT NULL,topic TEXT NOT NULL,r INTEGER NOT NULL,PRIMARY KEY(project,topic,r)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS mem_topic_r ON mem_topic(r);
    CREATE TABLE IF NOT EXISTS mem_fact(r INTEGER PRIMARY KEY,subject TEXT,conditions TEXT NOT NULL,property TEXT,value TEXT);
    CREATE TABLE IF NOT EXISTS mem_consent_v2(r INTEGER PRIMARY KEY);
    CREATE VIEW IF NOT EXISTS mem_visible_v2 AS SELECT m.rowid AS rowid,m.* FROM mem m WHERE ${visibleV2};
    CREATE TABLE IF NOT EXISTS mem_search_only(id TEXT PRIMARY KEY NOT NULL);
    CREATE VIEW IF NOT EXISTS mem_visible_v3 AS SELECT * FROM mem_visible_v2 UNION ALL
      SELECT m.rowid AS rowid,m.* FROM mem_search_only q JOIN mem m ON m.id=q.id
      JOIN history_permit_v2 h ON h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq');
    CREATE TABLE IF NOT EXISTS mem_auto_hold(r INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS mem_reverse_overflow(project TEXT NOT NULL,denial TEXT NOT NULL,r INTEGER NOT NULL,PRIMARY KEY(project,denial,r)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS mem_reverse_cleanup AFTER DELETE ON mem BEGIN DELETE FROM mem_reverse_overflow WHERE r=OLD.rowid AND project=OLD.project; END;
    CREATE INDEX IF NOT EXISTS mem_reverse_cleanup_r ON mem_reverse_overflow(r);
    CREATE TABLE IF NOT EXISTS mem_disputed(prior INTEGER NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(prior,revision)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS mem_disputed_revision ON mem_disputed(revision);
    CREATE TRIGGER IF NOT EXISTS mem_disputed_cleanup AFTER DELETE ON mem BEGIN
      DELETE FROM mem_disputed WHERE prior=OLD.rowid OR revision=OLD.rowid;
    END;
    -- No backfill. A pending marker is a veto, not a grant. Only holds
    -- owned exclusively by a missing predecessor can ever be released.
    CREATE TABLE IF NOT EXISTS mem_reverse_pending(r INTEGER PRIMARY KEY,slot TEXT NOT NULL,retry INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS mem_reverse_pending_slot ON mem_reverse_pending(slot,r);
    CREATE TRIGGER IF NOT EXISTS mem_reverse_pending_forget AFTER DELETE ON mem BEGIN DELETE FROM mem_reverse_pending WHERE r=OLD.rowid; END;
    CREATE TRIGGER IF NOT EXISTS mem_reverse_pending_keep BEFORE INSERT ON mem_auto_hold BEGIN UPDATE mem_reverse_pending SET retry=0 WHERE r=NEW.r; END;
    CREATE TABLE IF NOT EXISTS mem_future_v1(prior INTEGER NOT NULL,revision INTEGER PRIMARY KEY,slot TEXT NOT NULL,event_ms INTEGER NOT NULL,effective_ms INTEGER NOT NULL,zone TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS mem_future_slot ON mem_future_v1(slot);
    CREATE INDEX IF NOT EXISTS mem_future_prior ON mem_future_v1(prior);
    CREATE TRIGGER IF NOT EXISTS future_forget_v1 AFTER DELETE ON mem BEGIN DELETE FROM mem_future_v1 WHERE prior=OLD.rowid OR revision=OLD.rowid; END;
    CREATE TABLE IF NOT EXISTS mem_change(old INTEGER PRIMARY KEY,new INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS mem_change_new ON mem_change(new);
    CREATE INDEX IF NOT EXISTS mem_meta_slot ON mem_meta(slot,state,r);
    CREATE INDEX IF NOT EXISTS mem_quote_tail ON mem(project,substr(rtrim(CAST(raw AS TEXT),'。！!.'),-1));
    CREATE TABLE IF NOT EXISTS history_permit_v2(project TEXT NOT NULL,sid TEXT NOT NULL,seq INTEGER NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(project,sid,seq)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS history_native_v1(project TEXT NOT NULL,sid TEXT NOT NULL,seq INTEGER NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(project,sid,seq)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS history_native_delete_v1 AFTER DELETE ON history_permit_v2 BEGIN
      DELETE FROM history_native_v1 WHERE project=OLD.project AND sid=OLD.sid AND seq=OLD.seq; END;
    CREATE TRIGGER IF NOT EXISTS history_native_move_v1 AFTER UPDATE OF project ON history_permit_v2 BEGIN
      UPDATE history_native_v1 SET project=NEW.project WHERE project=OLD.project AND sid=OLD.sid AND seq=OLD.seq; END;
    CREATE TABLE IF NOT EXISTS history_stop_v1(workspace TEXT NOT NULL,sid TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(workspace,sid,seq)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS history_denied(project TEXT NOT NULL,sid TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(project,sid,seq)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS history_resolved(project TEXT NOT NULL,sid TEXT NOT NULL,seq INTEGER NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(project,sid,seq)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS history_gap_v1(project TEXT NOT NULL,sid TEXT NOT NULL,lo INTEGER NOT NULL,hi INTEGER NOT NULL,PRIMARY KEY(project,sid,hi)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS history_floor(project TEXT NOT NULL,sid TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(project,sid)) WITHOUT ROWID;`);
  // Older readers consult mem_auto_hold. Track only holds created by the
  // dispute projection. Any independent hold request relinquishes ownership.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='dispute_project_v1'").get()) transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS dispute_owned_hold(r INTEGER PRIMARY KEY);
      INSERT OR IGNORE INTO dispute_owned_hold SELECT DISTINCT prior FROM mem_disputed
        WHERE prior NOT IN (SELECT r FROM mem_auto_hold);
      INSERT OR IGNORE INTO mem_auto_hold SELECT r FROM dispute_owned_hold WHERE r NOT IN (SELECT r FROM mem_auto_hold);
      CREATE TRIGGER IF NOT EXISTS dispute_independent_hold BEFORE INSERT ON mem_auto_hold BEGIN
        DELETE FROM dispute_owned_hold WHERE r=NEW.r;
      END;
      CREATE TRIGGER IF NOT EXISTS dispute_project_v1 AFTER INSERT ON mem_disputed
      WHEN NOT EXISTS(SELECT 1 FROM mem_auto_hold WHERE r=NEW.prior) BEGIN
        INSERT INTO mem_auto_hold VALUES(NEW.prior);
        INSERT INTO dispute_owned_hold VALUES(NEW.prior);
      END;
      CREATE TRIGGER IF NOT EXISTS dispute_release_v1 AFTER DELETE ON mem_disputed
      WHEN NOT EXISTS(SELECT 1 FROM mem_disputed WHERE prior=OLD.prior) BEGIN
        DELETE FROM mem_auto_hold WHERE r=OLD.prior AND r IN (SELECT r FROM dispute_owned_hold WHERE r=OLD.prior);
        DELETE FROM dispute_owned_hold WHERE r=OLD.prior;
      END;`);
  });
  db.exec('CREATE TABLE IF NOT EXISTS session_domains(scope TEXT PRIMARY KEY, workspace TEXT NOT NULL, sid TEXT NOT NULL) WITHOUT ROWID');
  if(sid)db.prepare('INSERT OR IGNORE INTO session_domains VALUES(?,?,?)').run(project,workspace,sid);
}

// Install after ArchiveStore has registered its SQL functions.
function installConsent(db, project, transaction, authorized) {
  require('./capture-maintenance.cjs').install(db);
  // Old readers also consult consent/FTS: remove the grants and derived
  // data in the DB, not merely in one reader's WHERE clause. Unknown
  // targets remain sealed in mem until an explicit forget/wipe.
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='curated_floor_v1'").get())transaction(()=>{
    const matches=(sid,seq,op)=>`project=NEW.project AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=${sid} AND json_extract(source,'$.seq')${op}${seq}`;
    const seal=(op)=>`INSERT OR IGNORE INTO mem_sealed_v1 SELECT rowid FROM mem WHERE ${matches('NEW.sid','NEW.seq',op)};`;
    db.exec(`CREATE TABLE IF NOT EXISTS mem_sealed_v1(r INTEGER PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS curated_hide_v1 AFTER INSERT ON mem_sealed_v1 BEGIN
        DELETE FROM mem_consent_v2 WHERE r=NEW.r;
        DELETE FROM mem_search_only WHERE id=(SELECT id FROM mem WHERE rowid=NEW.r);
        DELETE FROM mem_idx WHERE rowid=NEW.r;
        DELETE FROM mem_fact WHERE r=NEW.r;
        DELETE FROM mem_topic WHERE r=NEW.r;
        DELETE FROM mem_reverse_pending WHERE r=NEW.r;
        DELETE FROM mem_reverse_overflow WHERE r=NEW.r;
        DELETE FROM mem_change WHERE old=NEW.r OR new=NEW.r;
        DELETE FROM mem_disputed WHERE prior=NEW.r OR revision=NEW.r;
        DELETE FROM mem_auto_hold WHERE r=NEW.r;
        DELETE FROM mem_meta WHERE r=NEW.r;
      END;
      CREATE TRIGGER IF NOT EXISTS curated_unseal_deleted_v1 AFTER DELETE ON mem BEGIN DELETE FROM mem_sealed_v1 WHERE r=OLD.rowid; END;
      CREATE TRIGGER IF NOT EXISTS curated_floor_v1 AFTER INSERT ON history_floor BEGIN ${seal('<=')} END;
      CREATE TRIGGER IF NOT EXISTS curated_floor_update_v1 AFTER UPDATE OF seq ON history_floor BEGIN ${seal('<=')} END;
      CREATE TRIGGER IF NOT EXISTS curated_denied_v1 AFTER INSERT ON history_denied BEGIN ${seal('=')} END;
      INSERT OR IGNORE INTO mem_sealed_v1 SELECT m.rowid FROM mem m WHERE json_extract(m.source,'$.kind')='host-user-quote' AND (
        EXISTS(SELECT 1 FROM history_floor h WHERE h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq>=json_extract(m.source,'$.seq')) OR
        EXISTS(SELECT 1 FROM history_denied h WHERE h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq')));
      DELETE FROM history_permit_v2 WHERE EXISTS(SELECT 1 FROM history_floor h WHERE h.project=history_permit_v2.project AND h.sid=history_permit_v2.sid AND h.seq>=history_permit_v2.seq) OR EXISTS(SELECT 1 FROM history_denied h WHERE h.project=history_permit_v2.project AND h.sid=history_permit_v2.sid AND h.seq=history_permit_v2.seq);`);
  });
  // One-time, transactional quarantine for this workspace, before any read.
  // A historical row grant is not evidence for the *whole* source event.
  db.exec('CREATE TABLE IF NOT EXISTS curated_policy_epoch_v1(project TEXT PRIMARY KEY) WITHOUT ROWID');
  const done=db.prepare('SELECT 1 FROM curated_policy_epoch_v1 WHERE project=?');
  if(!done.get(project))transaction(()=>{
    if(done.get(project))return;
    const rows=db.prepare(`SELECT m.rowid r,m.raw,m.source,h.digest FROM mem m LEFT JOIN history_permit_v2 h ON h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq') WHERE m.project=? AND m.rowid>? AND json_extract(m.source,'$.kind')='host-user-quote' ORDER BY m.rowid LIMIT 32`);
    const seal=db.prepare('INSERT OR IGNORE INTO mem_sealed_v1 VALUES(?)');let cursor=0;
    for(;;){const batch=rows.all(project,cursor);if(!batch.length)break;for(const row of batch){cursor=row.r;const p=JSON.parse(row.source),raw=Buffer.from(row.raw).toString('utf8');
      if(p.block!==0||p.utf16Offset!==0||p.utf16Length!==raw.length||row.digest!==createHash('sha256').update(raw).digest('hex')||!authorized(p.sessionId,p.seq,raw))seal.run(row.r);
    }}db.prepare('INSERT INTO curated_policy_epoch_v1 VALUES(?)').run(project);
  });
}

module.exports = { installSchema, installConsent };
