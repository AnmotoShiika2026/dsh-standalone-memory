'use strict';

// Call only inside the scoped archive transaction. Entries carry typed actions,
// dates and proof IDs; they never carry the request or response text.
const actions={attendance:new Set(['decline','restore']),reminder:new Set(['cancel'])};
const isoDate=/^\d{4}-\d{2}-\d{2}$/u;
const validRef=value=>typeof value==='string'&&value.length>0&&value.length<=512;
const validChoices=choices=>Array.isArray(choices)&&choices.length===2&&choices.every(c=>
  c&&Object.keys(c).length===3&&typeof c.state==='string'&&/^v1:[0-9a-f]{64}$/u.test(c.state)&&isoDate.test(c.date)&&Array.isArray(c.proofs)&&c.proofs.length>=1&&c.proofs.length<=3&&c.proofs.every(validRef))&&choices[0].date<choices[1].date;

class ClarificationStore {
  constructor(db,project,domain){
    if(!Object.hasOwn(actions,domain))throw new TypeError('Unknown everyday domain');
    this.db=db;this.project=project;this.domain=domain;
    db.exec(`CREATE TABLE IF NOT EXISTS everyday_clarification_v1 (
      project TEXT NOT NULL,domain TEXT NOT NULL,source TEXT NOT NULL,
      action TEXT NOT NULL,zone TEXT NOT NULL,epoch TEXT NOT NULL,
      expires INTEGER NOT NULL,choices TEXT NOT NULL,
      PRIMARY KEY(project,domain)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS everyday_clarification_source_v1 ON everyday_clarification_v1(source);
    CREATE TRIGGER IF NOT EXISTS everyday_clarification_delete_v1 AFTER DELETE ON archive BEGIN
      DELETE FROM everyday_clarification_v1 WHERE project=OLD.project AND (source=OLD.id OR EXISTS(
        SELECT 1 FROM json_each(choices) c,json_each(c.value,'$.proofs') p WHERE p.value=OLD.id));
    END;
    CREATE TRIGGER IF NOT EXISTS everyday_clarification_move_v1 AFTER UPDATE OF project ON archive
      WHEN NEW.project<>OLD.project BEGIN
      DELETE FROM everyday_clarification_v1 WHERE project=OLD.project AND (source=OLD.id OR EXISTS(
        SELECT 1 FROM json_each(choices) c,json_each(c.value,'$.proofs') p WHERE p.value=OLD.id));
    END;`);
  }
  put({source,action,zone,epoch,expires,choices}){
    if(!validRef(source)||!actions[this.domain].has(action)||!validRef(zone)||!validRef(epoch)||!Number.isSafeInteger(expires)||!validChoices(choices))return false;
    const exists=this.db.prepare("SELECT 1 FROM archive WHERE project=? AND id=? AND role='user'");
    if(![source,...choices.flatMap(c=>c.proofs)].every(id=>exists.get(this.project,id)))return false;
    return this.db.prepare(`INSERT INTO everyday_clarification_v1(project,domain,source,action,zone,epoch,expires,choices)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(project,domain) DO UPDATE SET source=excluded.source,action=excluded.action,
      zone=excluded.zone,epoch=excluded.epoch,expires=excluded.expires,choices=excluded.choices
      WHERE source<>excluded.source`).run(this.project,this.domain,source,action,zone,epoch,expires,JSON.stringify(choices)).changes===1;
  }
  get({at,zone,epoch}){
    const row=this.db.prepare('SELECT source,action,zone,epoch,expires,choices FROM everyday_clarification_v1 WHERE project=? AND domain=? AND zone=? AND epoch=? AND expires>?')
      .get(this.project,this.domain,zone,epoch,at);
    if(!row||!actions[this.domain].has(row.action))return null;
    const choices=JSON.parse(row.choices);
    return validChoices(choices)?{...row,choices}:null;
  }
  drop(source){
    if(!validRef(source))return false;
    return this.db.prepare('DELETE FROM everyday_clarification_v1 WHERE project=? AND domain=? AND source=?').run(this.project,this.domain,source).changes===1;
  }
  clear(){
    return this.db.prepare('DELETE FROM everyday_clarification_v1 WHERE project=? AND domain=?').run(this.project,this.domain).changes===1;
  }
}
module.exports={ClarificationStore};
