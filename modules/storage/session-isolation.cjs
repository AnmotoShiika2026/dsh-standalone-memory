'use strict';
const {createHash}=require('node:crypto');
const digest=s=>createHash('sha256').update(s).digest('hex');
const domain=(workspace,id)=>'session:'+digest(JSON.stringify([workspace,id]));
function install(db){db.exec('CREATE TABLE IF NOT EXISTS isolated_session_v1(workspace TEXT NOT NULL,sid TEXT NOT NULL,PRIMARY KEY(workspace,sid)) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS shared_source_cut_v1(workspace TEXT NOT NULL,sid TEXT NOT NULL,cut INTEGER NOT NULL,PRIMARY KEY(workspace,sid)) WITHOUT ROWID');}
function deferred(db){db.exec('CREATE TABLE IF NOT EXISTS deferred_share_v1(workspace TEXT NOT NULL,sid TEXT NOT NULL,PRIMARY KEY(workspace,sid)) WITHOUT ROWID');}
function reconcile(db,w){deferred(db);for(const {sid} of db.prepare('SELECT sid FROM deferred_share_v1 WHERE workspace=?').all(w)){if(!selected(db,w,sid))move(db,domain(w,sid),w,sid);db.prepare('DELETE FROM deferred_share_v1 WHERE workspace=? AND sid=?').run(w,sid);}}
const selected=(db,workspace,sid)=>!!db.prepare('SELECT 1 FROM isolated_session_v1 WHERE workspace=? AND sid=?').get(workspace,sid);
// The directory grants permission to change routing, not to read host events. Operate
// exclusively on rows already attributed in this database. Grants move, not copy.
function move(db,src,dst,id){
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 // A veto/floor can predate the second domain (including old private wipe). Project
 // all such restrictions into both domains BEFORE moving grants or visible data.
 const blocked=(seq)=>`EXISTS(SELECT 1 FROM history_floor WHERE project IN (?,?) AND sid=? AND seq>=${seq} UNION ALL SELECT 1 FROM history_denied WHERE project IN (?,?) AND sid=? AND seq=${seq} UNION ALL SELECT 1 FROM history_gap_v1 WHERE project IN (?,?) AND sid=? AND ${seq} BETWEEN lo AND hi)`;
 const keys=[src,dst,id,src,dst,id,src,dst,id];
 for(const [a,b] of [[src,dst],[dst,src]]){
  run('INSERT INTO history_floor SELECT ?,sid,seq FROM history_floor WHERE project=? AND sid=? ON CONFLICT(project,sid) DO UPDATE SET seq=max(seq,excluded.seq)',b,a,id);
  run('INSERT OR IGNORE INTO history_denied SELECT ?,sid,seq FROM history_denied WHERE project=? AND sid=?',b,a,id);
  run('INSERT INTO history_gap_v1 SELECT ?,sid,lo,hi FROM history_gap_v1 WHERE project=? AND sid=? ON CONFLICT(project,sid,hi) DO UPDATE SET lo=min(lo,excluded.lo)',b,a,id);
 }
 run(`DELETE FROM history_permit_v2 AS p WHERE project IN (?,?) AND sid=? AND ${blocked('p.seq')}`,src,dst,id,...keys);
 run(`INSERT OR IGNORE INTO mem_sealed_v1 SELECT rowid FROM mem WHERE project IN (?,?) AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=? AND ${blocked("json_extract(mem.source,'$.seq')")}`,src,dst,id,...keys);
 for(const table of ['archive','import_reference_v1'])run(`DELETE FROM ${table} AS a WHERE project IN (?,?) AND sid=? AND (${blocked('a.userSeq')} OR ${blocked('a.seq')})`,src,dst,id,...keys,...keys);
 // Fail the whole selection on ambiguous identities rather than overwrite or attach
 // an assistant final to a different user turn with the same position.
 if(db.prepare('SELECT 1 FROM archive a JOIN archive b ON a.sid=b.sid AND (a.userSeq=b.userSeq OR a.seq=b.seq) WHERE a.project=? AND b.project=? AND a.sid=? LIMIT 1').get(src,dst,id))throw Error('Isolation archive conflict');
 for(const table of ['history_permit_v2','history_resolved','archive','import_reference_v1'])run(`UPDATE ${table} SET project=? WHERE project=? AND sid=?`,dst,src,id);
 const oldScope=digest(src),newScope=digest(dst);
 const rows=db.prepare("SELECT rowid r FROM mem WHERE project=? AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=?").all(src,id);
 for(const {r} of rows){
  run('UPDATE mem SET project=? WHERE rowid=?',dst,r);
  run("UPDATE mem_idx SET scope=CASE scope WHEN ? THEN ? WHEN ? THEN ? ELSE scope END WHERE rowid=?",oldScope,newScope,'archive'+oldScope,'archive'+newScope,r);
  for(const table of ['mem_topic','mem_reverse_overflow','organize_event_v1'])run(`UPDATE ${table} SET project=? WHERE r=?`,dst,r);
  // Scope-qualified slots must never point to candidates in another session.
  // Retain explicit access, but hold migrated correction/scheduled claims.
  const slot=db.prepare('SELECT slot FROM mem_meta WHERE r=?').get(r)?.slot;
  if(slot){run('INSERT OR IGNORE INTO mem_auto_hold VALUES(?)',r);run('UPDATE mem_meta SET slot=? WHERE r=?','migrated:'+r,r);}
 }
 if(rows.length)run('INSERT INTO organize_dirty_v1 VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET lo=min(lo,excluded.lo),hi=max(hi,excluded.hi)',dst,rows[0].r,rows.at(-1).r);
}
function set(db,workspace,ids,enabled,global=false){let updated=0;for(const id of ids){const prior=selected(db,workspace,id);if(prior===enabled)continue;
 const priv=domain(workspace,id);db.prepare('INSERT OR IGNORE INTO session_domains VALUES(?,?,?)').run(priv,workspace,id);
 // Existing legacy rows must undergo the ordinary reader quarantine, never be
 // laundered by a move. A genuinely empty domain needs no historical backfill.
 if(!db.prepare('SELECT 1 FROM curated_policy_epoch_v1 WHERE project=?').get(priv)){
  if(db.prepare('SELECT 1 FROM mem WHERE project=? LIMIT 1').get(priv))throw Error('Private domain requires legacy quarantine');
  db.prepare('INSERT INTO curated_policy_epoch_v1 VALUES(?)').run(priv);
 }
 deferred(db);if(!enabled&&global)db.prepare('INSERT OR IGNORE INTO deferred_share_v1 VALUES(?,?)').run(workspace,id);
 else{db.prepare('DELETE FROM deferred_share_v1 WHERE workspace=? AND sid=?').run(workspace,id);move(db,enabled?workspace:priv,enabled?priv:workspace,id);}
 if(enabled)db.prepare('INSERT INTO isolated_session_v1 VALUES(?,?)').run(workspace,id);
 else db.prepare('DELETE FROM isolated_session_v1 WHERE workspace=? AND sid=?').run(workspace,id);
 updated++;}return updated;}
module.exports={domain,install,selected,set,reconcile};
