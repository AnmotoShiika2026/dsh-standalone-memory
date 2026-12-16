'use strict';
// Typed references only. Caller owns the transaction and revalidates evidence.
class AttendanceStore {
  constructor(db,project){
    this.db=db;this.project=project;
    db.exec(`
      CREATE TABLE IF NOT EXISTS everyday_event_v1 (
        project TEXT NOT NULL, source TEXT PRIMARY KEY, date TEXT NOT NULL,
        zone TEXT NOT NULL, kind TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS everyday_event_dates_v1 ON everyday_event_v1(project,zone,date);
      CREATE TABLE IF NOT EXISTS everyday_attendance_v1 (
        project TEXT NOT NULL, source TEXT PRIMARY KEY, event TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS everyday_attendance_event_v1 ON everyday_attendance_v1(project,event);
      CREATE TRIGGER IF NOT EXISTS everyday_event_links_v1 AFTER DELETE ON everyday_event_v1 BEGIN
        DELETE FROM everyday_attendance_v1 WHERE project=OLD.project AND event=OLD.source;
      END;
      CREATE TRIGGER IF NOT EXISTS everyday_event_delete_v1 AFTER DELETE ON archive BEGIN
        DELETE FROM everyday_attendance_v1 WHERE source=OLD.id;
        DELETE FROM everyday_event_v1 WHERE source=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS everyday_event_move_v1 AFTER UPDATE OF project ON archive
        WHEN NEW.project<>OLD.project BEGIN
        DELETE FROM everyday_event_v1 WHERE source=OLD.id OR source IN (SELECT event FROM everyday_attendance_v1 WHERE source=OLD.id);
        DELETE FROM everyday_attendance_v1 WHERE source=OLD.id;
      END;
    `);
    const columns=db.prepare('PRAGMA table_info(everyday_attendance_v1)').all().map(x=>x.name);
    if(!columns.includes('status'))db.exec("ALTER TABLE everyday_attendance_v1 ADD COLUMN status TEXT NOT NULL DEFAULT 'not-attending' CHECK(status IN ('attending','not-attending'))");
    if(!columns.includes('request_source'))db.exec('ALTER TABLE everyday_attendance_v1 ADD COLUMN request_source TEXT');
    db.exec(`
      CREATE INDEX IF NOT EXISTS everyday_attendance_request_v1 ON everyday_attendance_v1(request_source) WHERE request_source IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS everyday_attendance_request_delete_v1 AFTER DELETE ON archive BEGIN
        DELETE FROM everyday_attendance_v1 WHERE request_source=OLD.id;
      END;
      CREATE TRIGGER IF NOT EXISTS everyday_attendance_request_move_v1 AFTER UPDATE OF project ON archive
        WHEN NEW.project<>OLD.project BEGIN
        DELETE FROM everyday_attendance_v1 WHERE request_source=OLD.id;
      END;
    `);
  }
  create(source,date,zone,kind){
    return this.db.prepare(`INSERT INTO everyday_event_v1(project,source,date,zone,kind)
      SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM everyday_event_v1 m JOIN archive prior ON prior.id=m.source
      JOIN archive current ON current.id=? AND current.project=m.project AND current.digest=prior.digest
      WHERE m.project=? AND m.date=? AND m.zone=? AND m.kind=?) ON CONFLICT(source) DO NOTHING`)
      .run(this.project,source,date,zone,kind,source,this.project,date,zone,kind).changes===1;
  }
  rows(start,end,zone,limit){
    return this.db.prepare(`SELECT e.source,e.date,e.zone,e.kind,a.source AS updateSource,
      a.status AS updateStatus,a.request_source AS requestSource
      FROM everyday_event_v1 e LEFT JOIN everyday_attendance_v1 a ON a.source=(
        SELECT prior.source FROM everyday_attendance_v1 prior JOIN archive b ON b.id=prior.source AND b.project=prior.project
        WHERE prior.project=e.project AND prior.event=e.source ORDER BY b.ts DESC,b.id DESC LIMIT 1)
      WHERE e.project=? AND e.zone=? AND e.date BETWEEN ? AND ? ORDER BY e.date,e.source LIMIT ?`)
      .all(this.project,zone,start,end,limit);
  }
  decline(event,source){return this.update(event,source,'not-attending');}
  update(event,source,status,requestSource=null){
    if(!['attending','not-attending'].includes(status)||requestSource===source)return false;
    return this.db.prepare(`INSERT INTO everyday_attendance_v1(project,source,event,status,request_source)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM everyday_event_v1 WHERE project=? AND source=?)
      AND EXISTS(SELECT 1 FROM archive WHERE project=? AND id=?)
      AND (? IS NULL OR EXISTS(SELECT 1 FROM archive WHERE project=? AND id=?))
      ON CONFLICT(source) DO NOTHING`).run(this.project,source,event,status,requestSource,this.project,event,
        this.project,source,requestSource,this.project,requestSource).changes===1;
  }
}
module.exports={AttendanceStore};
