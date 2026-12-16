'use strict';
// Store only typed effects and archive references, never a second copy of chat text.
// Internal adapter: every public operation is called inside Store's transaction.
class EverydayStore {
  constructor(db, project) {
    this.db=db;
    this.project=project;
    // UNION (not UNION ALL) visits each dependent at most once, even if an
    // inconsistent database contains a cycle. Scope every edge to OLD.project.
    const dependentMoves=`WITH RECURSIVE descendants(id) AS (
      SELECT effect FROM everyday_reminder_proof_v1 WHERE project=OLD.project AND prior=OLD.id AND kind='move'
      UNION SELECT p.effect FROM everyday_reminder_proof_v1 p JOIN descendants d ON p.prior=d.id
        WHERE p.project=OLD.project AND p.kind='move'
    ) SELECT id FROM descendants`;
    db.exec(`
      CREATE TABLE IF NOT EXISTS everyday_reminder_v1 (
        project TEXT NOT NULL,
        source TEXT NOT NULL PRIMARY KEY,
        date TEXT NOT NULL,
        zone TEXT NOT NULL,
        cancelled_by TEXT,
        claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0,1))
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS everyday_reminder_day_v1 ON everyday_reminder_v1(project,date,zone);
      CREATE INDEX IF NOT EXISTS everyday_reminder_cancel_v1 ON everyday_reminder_v1(cancelled_by) WHERE cancelled_by IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS everyday_reminder_delete_v1 AFTER DELETE ON archive BEGIN
        DELETE FROM everyday_reminder_v1 WHERE source=OLD.id;
        UPDATE everyday_reminder_v1 SET cancelled_by=NULL WHERE cancelled_by=OLD.id;
      END;
      -- Derived reminders do not move across isolation boundaries. A moved
      -- cancellation cannot disclose its existence or re-arm an old reminder.
      CREATE TRIGGER IF NOT EXISTS everyday_reminder_move_v1 AFTER UPDATE OF project ON archive
        WHEN NEW.project<>OLD.project BEGIN
        DELETE FROM everyday_reminder_v1 WHERE source=OLD.id OR cancelled_by=OLD.id;
      END;
      CREATE TABLE IF NOT EXISTS everyday_reminder_proof_v1 (
        project TEXT NOT NULL, effect TEXT PRIMARY KEY, prior TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('cancel','move'))
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS everyday_reminder_prior_v1 ON everyday_reminder_proof_v1(prior);
      CREATE TRIGGER IF NOT EXISTS everyday_reminder_proof_delete_v1 AFTER DELETE ON archive BEGIN
        UPDATE everyday_reminder_v1 SET cancelled_by=NULL WHERE project=OLD.project AND cancelled_by IN
          (SELECT effect FROM everyday_reminder_proof_v1 WHERE project=OLD.project AND prior=OLD.id AND kind='cancel');
        DELETE FROM everyday_reminder_v1 WHERE project=OLD.project AND source IN (${dependentMoves});
        DELETE FROM everyday_reminder_proof_v1 WHERE project=OLD.project AND
          (effect=OLD.id OR prior=OLD.id OR prior IN (${dependentMoves}));
      END;
      CREATE TRIGGER IF NOT EXISTS everyday_reminder_proof_move_v1 AFTER UPDATE OF project ON archive
        WHEN NEW.project<>OLD.project BEGIN
        DELETE FROM everyday_reminder_v1 WHERE project=OLD.project AND
          (source IN (${dependentMoves}) OR
           cancelled_by IN (SELECT effect FROM everyday_reminder_proof_v1 WHERE project=OLD.project AND prior=OLD.id AND kind='cancel'));
        DELETE FROM everyday_reminder_proof_v1 WHERE project=OLD.project AND
          (effect=OLD.id OR prior=OLD.id OR prior IN (${dependentMoves}));
      END;
    `);
  }
  attachProof(effect,prior,kind) {
    if(effect===prior)return false;
    return this.db.prepare(`INSERT INTO everyday_reminder_proof_v1(project,effect,prior,kind)
      SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM archive WHERE project=? AND id=? AND role='user')
      AND EXISTS(SELECT 1 FROM archive WHERE project=? AND id=? AND role='user')`).run(this.project,effect,prior,kind,this.project,effect,this.project,prior).changes===1;
  }
  create(source,date,zone) {
    return this.db.prepare(`INSERT INTO everyday_reminder_v1(project,source,date,zone)
      SELECT ?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM everyday_reminder_v1 r WHERE r.project=? AND r.date=? AND r.zone=? AND (r.cancelled_by IS NULL OR r.claimed=1)
      ) ON CONFLICT(source) DO NOTHING`).run(this.project,source,date,zone,this.project,date,zone).changes===1;
  }
  pending(date,zone,limit) {
    return this.db.prepare(`SELECT source, date, zone FROM everyday_reminder_v1
      WHERE project=? AND zone=? ${date===null?'':'AND date=?'} AND cancelled_by IS NULL AND claimed=0 ORDER BY source LIMIT ?`).all(this.project,zone,...(date===null?[]:[date]),limit);
  }
  upcoming(from,zone,limit) {
    return this.db.prepare(`SELECT source,date,zone FROM everyday_reminder_v1 WHERE project=? AND zone=? AND date>=?
      AND cancelled_by IS NULL AND claimed=0 ORDER BY date,source LIMIT ?`).all(this.project,zone,from,limit);
  }
  claim(source) {
    return this.db.prepare(`UPDATE everyday_reminder_v1 AS r SET claimed=1 WHERE project=? AND source=? AND claimed=0 AND cancelled_by IS NULL
      AND NOT EXISTS(SELECT 1 FROM everyday_reminder_v1 c WHERE c.project=r.project AND c.date=r.date AND c.zone=r.zone AND c.claimed=1)`).run(this.project,source).changes===1;
  }
  cancel(source, cancellation) {
    return this.db.prepare('UPDATE everyday_reminder_v1 SET cancelled_by=? WHERE project=? AND source=? AND claimed=0 AND cancelled_by IS NULL').run(cancellation,this.project,source).changes===1;
  }
}
module.exports={EverydayStore};
