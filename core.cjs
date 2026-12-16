'use strict';
const { DatabaseSync } = require('node:sqlite');
const { createHash, randomUUID } = require('node:crypto');

function disputeLabel(disputed) {return disputed?{claimStatus:'disputed',meaning:'原话可核对，但有未解决的更正，不能据此确定当前值。'}:{};}
function string(v, name, max, allowEmpty = false) {
  if (typeof v !== 'string' || (!allowEmpty && !v.trim()) || v.length > max || !v.isWellFormed()) throw new TypeError(`Invalid ${name}`);
  return v;
}
function integer(v, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new RangeError(`Expected integer ${min}..${max}`);
  return v;
}
function tags(v = []) {
  if (!Array.isArray(v) || v.length > 32) throw new TypeError('Invalid keywords');
  return [...new Set(v.map(x => string(x, 'keyword', 80).trim()))];
}
function label(v) { return string(v, 'summary', 240).replace(/[\u0000-\u001F]/g,' ').trim(); }
function normalized(s) { return s.normalize('NFKC').toLowerCase(); }
// Pre-tokenize in JS so a two-character Han query remains indexable. Values entering
// MATCH consist exclusively of letters, digits, and combining marks, never FTS syntax.
function tokens(s, indexing = false) {
  const out = new Set();
  for (const m of normalized(s).matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}])+/gu)) {
    const w = m[0];
    if (/^\p{Script=Han}/u.test(w)) {
      const cs = Array.from(w);
      if (indexing || cs.length === 1) for (const c of cs) out.add(c);
      for (let i = 1; i < cs.length; i++) out.add(cs[i-1] + cs[i]);
    } else out.add(w);
  }
  return [...out];
}
function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])]));
  return x;
}
// SQL fragment for the trusted `m` table alias, never built from caller input.
const visibleV2 = `(coalesce(json_extract(m.source,'$.kind'),'')<>'host-user-quote' OR EXISTS(SELECT 1 FROM mem_consent_v2 v WHERE v.r=m.rowid))`;
// A pending reverse claim casts doubt on this exact slot, independent of
// shortlist size, insertion order or the number of siblings. Deletion removes
// just that claimant. An indexed EXISTS never treats a truncated list as unique.
const unblockedSlot = `(NOT EXISTS(SELECT 1 FROM mem_reverse_pending p WHERE p.slot=a.slot) AND NOT EXISTS(SELECT 1 FROM mem_future_v1 t WHERE t.slot=a.slot))`;
function sessionProject(workspace,id){return 'session:'+createHash('sha256').update(JSON.stringify([workspace,id])).digest('hex');}
// A hash of the original host envelope is evidence, not a grant. Never infer it on read.
function historyFingerprint(sid,seq,raw,messageId,time){
  if(typeof messageId!=='string'||!messageId||!messageId.isWellFormed()||!Number.isSafeInteger(time))return null;
  return createHash('sha256').update(JSON.stringify([sid,seq,messageId,time,raw])).digest('hex');
}
function nativeHistoryMatch(db,project,sid,seq,raw,messageId,time){
  const fingerprint=historyFingerprint(sid,seq,raw,messageId,time);
  return !!fingerprint&&!!db.prepare('SELECT 1 FROM history_native_v1 WHERE project=? AND sid=? AND seq=? AND fingerprint=?')
    .get(project,sid,seq,fingerprint);
}
class Store {
  #path; #db;
  everydayIdentity(){return Store.#fileIdentity(this.#path);}
  static #fileIdentity(file){
    const stat=require('node:fs').statSync(file,{bigint:true});
    if(!stat.isFile()||!stat.ino)throw Error('No stable database identity');
    return createHash('sha256').update([stat.dev,stat.ino,stat.birthtimeNs].join(':')).digest('hex');
  }
  #project; #workspace; #sid; #actor; #archive; #insideTransaction=false;
  // Pin before yielding to the host. Never reopen through the migrating writer.
  static pinHistoryFile(file,workspace,sid,globalIsolation){
    if(typeof globalIsolation!=='boolean')throw TypeError('Invalid history scope');
    const identity=Store.#fileIdentity(file);
    return ()=>{
      if(Store.#fileIdentity(file)!==identity)throw Error('History database changed');
      return new Store(file,workspace,{actorId:sid,globalIsolation,sessionId:globalIsolation?sid:null},identity);
    };
  }
  #historyIdentity; #historyVersion; #projectionIdentity;
  historyCurrent(){
    return !!this.#historyIdentity&&this.everydayIdentity()===this.#historyIdentity&&
      this.#db.prepare('PRAGMA data_version').get().data_version===this.#historyVersion;
  }
  constructor(dbPath, project, {sessionId=null,actorId=null,globalIsolation,pagedProjection=false}={},historyIdentity) {
    this.#workspace=string(project,'project',4096);
    this.#actor=actorId===null?null:string(actorId,'session',512);
    this.#sid=sessionId===null?null:string(sessionId,'session',512);
    // Not an absolute path: cannot collide with a host canonical workspace key.
    this.#project=this.#sid===null?project:sessionProject(project,this.#sid);
    this.#path=dbPath;
    if(historyIdentity){
      this.#db=new DatabaseSync(dbPath,{readOnly:true});
      try{
        this.#historyIdentity=historyIdentity;
        this.#historyVersion=this.#db.prepare('PRAGMA data_version').get().data_version;
        if(require('./session-isolation.cjs').selected(this.#db,project,this.#actor)){
          this.#sid=this.#actor;this.#project=sessionProject(project,this.#actor);
        }
        if(!this.isolated&&this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE name='deferred_share_v1'").get()&&
          this.#db.prepare('SELECT 1 FROM deferred_share_v1 WHERE workspace=? LIMIT 1').get(project))throw Error('History routing pending');
        if(!this.#db.prepare('SELECT 1 FROM curated_policy_epoch_v1 WHERE project=?').get(this.#project)||!this.historyCurrent())
          throw Error('History policy unavailable');
        return;
      }catch(e){this.#db.close();throw e;}
    }
    this.#db = new DatabaseSync(dbPath);
    try {
      if(pagedProjection===true)this.#projectionIdentity=this.everydayIdentity();
      this.#db.exec('PRAGMA busy_timeout=3000');const iso=require('./session-isolation.cjs');iso.install(this.#db);
      if(actorId!==null&&iso.selected(this.#db,project,string(actorId,'session',512))){this.#sid=actorId;this.#project=iso.domain(project,actorId);}
      this.#db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS mem (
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
      if (!this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='dispute_project_v1'").get()) this.#tx(() => {
        this.#db.exec(`CREATE TABLE IF NOT EXISTS dispute_owned_hold(r INTEGER PRIMARY KEY);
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
      this.#db.exec('CREATE TABLE IF NOT EXISTS session_domains(scope TEXT PRIMARY KEY, workspace TEXT NOT NULL, sid TEXT NOT NULL) WITHOUT ROWID');
      if(this.#sid)this.#db.prepare('INSERT OR IGNORE INTO session_domains VALUES(?,?,?)').run(this.#project,this.#workspace,this.#sid);
      this.#archive=new (require('./archive-store.cjs').ArchiveStore)(this.#db,this.#project,this.#workspace);
      require('./capture-maintenance.cjs').install(this.#db);
      // Old readers also consult consent/FTS: remove the grants and derived
      // data in the DB, not merely in one reader's WHERE clause. Unknown
      // targets remain sealed in mem until an explicit forget/wipe.
      if(!this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name='curated_floor_v1'").get())this.#tx(()=>{
        const matches=(sid,seq,op)=>`project=NEW.project AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=${sid} AND json_extract(source,'$.seq')${op}${seq}`;
        const seal=(op)=>`INSERT OR IGNORE INTO mem_sealed_v1 SELECT rowid FROM mem WHERE ${matches('NEW.sid','NEW.seq',op)};`;
        this.#db.exec(`CREATE TABLE IF NOT EXISTS mem_sealed_v1(r INTEGER PRIMARY KEY);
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
      this.#db.exec('CREATE TABLE IF NOT EXISTS curated_policy_epoch_v1(project TEXT PRIMARY KEY) WITHOUT ROWID');
      const done=this.#db.prepare('SELECT 1 FROM curated_policy_epoch_v1 WHERE project=?');
      if(!done.get(this.#project))this.#tx(()=>{
        if(done.get(this.#project))return;
        const rows=this.#db.prepare(`SELECT m.rowid r,m.raw,m.source,h.digest FROM mem m LEFT JOIN history_permit_v2 h ON h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq') WHERE m.project=? AND m.rowid>? AND json_extract(m.source,'$.kind')='host-user-quote' ORDER BY m.rowid LIMIT 32`);
        const seal=this.#db.prepare('INSERT OR IGNORE INTO mem_sealed_v1 VALUES(?)');let cursor=0;
        for(;;){const batch=rows.all(this.#project,cursor);if(!batch.length)break;for(const row of batch){cursor=row.r;const p=JSON.parse(row.source),raw=Buffer.from(row.raw).toString('utf8');
          if(!this.#validPosition(p.sessionId,p.seq)||p.block!==0||p.utf16Offset!==0||p.utf16Length!==raw.length||row.digest!==createHash('sha256').update(raw).digest('hex')||!this.historyAllowed(p.sessionId,p.seq,raw)||this.#behindFloor(p.sessionId,p.seq))seal.run(row.r);
        }}this.#db.prepare('INSERT INTO curated_policy_epoch_v1 VALUES(?)').run(this.#project);
      });
      if(globalIsolation===false&&this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name='deferred_share_v1'").get()&&this.#db.prepare('SELECT 1 FROM deferred_share_v1 WHERE workspace=? LIMIT 1').get(project))this.#tx(()=>iso.reconcile(this.#db,project));
    } catch (e) { this.#db.close(); throw e; }
  }
  get isolated(){return this.#sid!==null;}
  sessionSelected(id){return require('./session-isolation.cjs').selected(this.#db,this.#workspace,id);}
  setSessionIsolation(members,enabled,{global=false}={}){
    const ids=Array.isArray(members)?members.map(m=>typeof m==='string'?m:m?.id):[];
    if(typeof enabled!=='boolean'||typeof global!=='boolean'||!ids.length||ids.length>20||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!id.trim()||id.length>512||!id.isWellFormed()))throw Error('Invalid isolation selection');
    return this.#tx(()=>require('./session-isolation.cjs').set(this.#db,this.#workspace,ids,enabled,global));}
  #tx(fn) {
    if(this.#insideTransaction)return fn(); // nested synchronous writes belong to the batch
    this.#db.exec('BEGIN IMMEDIATE'); this.#insideTransaction=true;
    try { const r = fn(); this.#db.exec('COMMIT'); return r; }
    catch(e) { this.#db.exec('ROLLBACK'); throw e; }
    finally { this.#insideTransaction=false; }
  }
  // No backfill: old databases may have physically deleted forgotten source pointers.
  // Only an independently observed, exact committed append can mint a new permit.
  #validPosition(sid,seq) { return typeof sid==='string' && !!sid.length && sid.length<=512 && Number.isSafeInteger(seq) && seq>=0; }
  #stopped(sid,seq){
    return !!this.#db.prepare('SELECT 1 FROM history_stop_v1 WHERE workspace=? AND sid=? AND seq=?').get(this.#workspace,sid,seq);
  }
  // A negative check is never a grant: native identity and the whole text still need verification.
  historyStopped(sid,seq){
    return !this.#validPosition(sid,seq)||this.#stopped(sid,seq);
  }
  #behindFloor(sid,seq) {
    if(this.#stopped(sid,seq))return true;
    if(this.#sid!==null && sid!==this.#sid)return true;
    if(this.#sid===null&&(this.sessionSelected(sid)||this.#db.prepare('SELECT 1 FROM shared_source_cut_v1 WHERE workspace=? AND sid=? AND cut>=?').get(this.#workspace,sid,seq)))return true;
    // Revocations are keyed by the native event, not by the mode used to read it.
    const p=this.#workspace;
    return !!this.#db.prepare('SELECT 1 FROM history_gap_v1 WHERE project=? AND sid=? AND ? BETWEEN lo AND hi UNION ALL SELECT 1 FROM history_floor WHERE project=? AND sid=? AND seq>=? UNION ALL SELECT 1 FROM history_denied WHERE project=? AND sid=? AND seq=? LIMIT 1').get(p,sid,seq,p,sid,seq,p,sid,seq);
  }
  #coverThrough(sid,seq) {
    this.#archive.deny(sid,seq,true);
    this.#db.prepare("INSERT OR IGNORE INTO mem_auto_hold SELECT rowid FROM mem WHERE project=? AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=? AND json_extract(source,'$.seq')<=?").run(this.#project,sid,seq);
    this.#db.prepare('INSERT INTO history_floor VALUES(?,?,?) ON CONFLICT(project,sid) DO UPDATE SET seq=max(history_floor.seq,excluded.seq)').run(this.#project,sid,seq);
    this.#db.prepare('DELETE FROM history_permit_v2 WHERE project=? AND sid=? AND seq<=?').run(this.#project,sid,seq);
  }
  // A history permit pins the entire native append. Claim it exactly once in
  // the same transaction as all quotes, index rows and supersession links.
  saveCaptureTurn(sid,seq,raw,items,native) {
    if(!this.#validPosition(sid,seq)||!Array.isArray(items)||items.length>12)throw Error('Invalid capture batch');
    const {historyDirective}=require('./auto-policy.cjs');
    if(historyDirective(raw)!=='allow')return [];
    return this.#tx(()=>{
      if(this.#db.prepare('SELECT 1 FROM history_permit_v2 WHERE project=? AND sid=? AND seq=?').get(this.#project,sid,seq)||!this.observeHistory(sid,seq,raw))return [];
      if(native!==undefined){
        const fingerprint=historyFingerprint(sid,seq,raw,native.messageId,native.time);
        if(!fingerprint)throw Error('Invalid native history identity');
        this.#db.prepare('INSERT INTO history_native_v1 VALUES(?,?,?,?)').run(this.#project,sid,seq,fingerprint);
      }
      let end=0;
      return items.map(c=>{
        const {kind,sessionId,seq:sourceSeq,block,utf16Offset:i,utf16Length:n}=c.source;
        if(kind!=='host-user-quote'||sessionId!==sid||sourceSeq!==seq||block!==0||!Number.isSafeInteger(i)||i<end||!Number.isSafeInteger(n)||n<=0||i+n>raw.length||raw.slice(i,i+n)!==c.text||historyDirective(c.text)!=='allow')throw Error('Invalid capture span');
        end=i+n;
        if(c.materialSwitch){
          const slot=`${this.#scope()}:personal-choice:${c.slot}`;
          const rows=this.#db.prepare("SELECT m.rowid r,m.raw,a.expires,f.value,f.conditions,f.property,f.subject FROM mem m JOIN mem_meta a ON a.r=m.rowid LEFT JOIN mem_fact f ON f.r=m.rowid WHERE m.project=? AND a.slot=? AND a.state='active' LIMIT 2").all(this.#project,slot);
          if(rows.length!==1||c.text!==raw||i!==0||n!==raw.length)return null;
          const p=rows[0],proof=this.#futureClean(p,Date.now()),old=Buffer.from(p.raw).toString('utf8').replace(/[。！!.]$/u,'');
          if(!proof||this.#behindFloor(proof.pos.sessionId,proof.pos.seq)||proof.pos.sessionId===sid&&proof.pos.seq>=seq||p.subject!=='self'||p.property!=='use'||p.conditions!==JSON.stringify(c.evidence.conditions)||old!==`我${c.materialSwitch}时习惯用${p.value}`||p.value===c.evidence.value||this.#db.prepare(`SELECT 1 FROM mem_meta a WHERE a.r=? AND NOT ${unblockedSlot}`).get(p.r))return null;
          const dest=this.save(c,raw);if(!dest.created)throw Error('Unexpected material switch replay');
          this.#link(p.r,this.#db.prepare('SELECT rowid r FROM mem WHERE project=? AND id=?').get(this.#project,dest.id).r);return dest;
        }
        if(c.requirePrior){
          const key=`${this.#scope()}:personal-choice:${c.slot}`;
          const matched=this.#db.prepare("SELECT a.r FROM mem_meta a JOIN mem_visible_v2 m ON m.rowid=a.r JOIN mem_fact f ON f.r=a.r WHERE m.project=? AND a.slot=? AND a.state='active' AND f.subject='self' AND f.property=? AND f.value=? AND substr(rtrim(CAST(m.raw AS TEXT),'。！!.'),-length(?))=? LIMIT 2").all(this.#project,key,c.evidence?.property,c.oldValue,c.oldValue,c.oldValue);
          if(matched.length!==1)return null;
          const prior=matched[0].r;
          const held=this.#db.prepare('SELECT 1 FROM mem_auto_hold WHERE r=? UNION ALL SELECT 1 FROM mem_disputed WHERE prior=? OR revision=? LIMIT 1').get(prior,prior,prior);
          if(held)return null;
        }
        const saved=this.save(c,raw);
        // Elliptical replacement: the user named a category, not the old
        // value. Never invent it. Close only a unique whole, permitted routine.
        const parse=require('./auto-policy.cjs').curatedChoice;
        const f=saved.created&&c.type==='habit'&&c.curatedChoice&&raw===c.text&&parse(raw);
        if(f?.kind==='revision'||f?.kind==='causal'){
          const words=tokens(f.activity);
          const probe=words.map(w=>`body:"${w}"`).join(' AND ');
          const rows=this.#db.prepare(`SELECT m.rowid r,m.raw FROM mem_idx JOIN mem_visible_v2 m ON m.rowid=mem_idx.rowid JOIN mem_meta a ON a.r=m.rowid WHERE mem_idx MATCH ? AND m.project=? AND m.id<>? AND a.state='active' AND a.type='habit' LIMIT 65`).all(`scope:"${this.#scope()}" AND ${probe}`,this.#project,saved.id);
          const stem=new RegExp(`^我(?:(?:平时|通常|一般)${f.activity}都|${f.activity}时(?:通常|平时|一般))${f.verb}(\\p{Script=Han}{1,12})[。！!.]?$`,'u');
          const prior=rows.filter(x=>{const q=Buffer.from(x.raw).toString('utf8'),past=parse(q);if(f.kind==='causal')return past?past.activity===f.activity:q.includes(f.activity);return stem.test(q)||(past?.kind==='revision'&&past.activity===f.activity&&past.verb===f.verb);});
          const dest=this.#db.prepare('SELECT rowid r FROM mem WHERE project=? AND id=?').get(this.#project,saved.id).r;
          if(rows.length<65&&prior.length===1){const x=prior[0],q=Buffer.from(x.raw).toString('utf8'),prev=parse(q),v=stem.exec(q)?.[1]||prev?.value,proof=this.#wholeQuote(x.r);
            if(proof&&(f.kind==='causal'?['standingTool','causal'].includes(prev?.kind)&&v===f.prior:v?.endsWith(f.noun))&&v!==f.value&&(proof.pos.sessionId===sid?proof.pos.seq<seq:(!prev||prev.kind==='standingTool'))&&!this.#db.prepare('SELECT 1 FROM mem_auto_hold WHERE r=? UNION ALL SELECT 1 FROM mem_disputed WHERE prior=? OR revision=? LIMIT 1').get(x.r,x.r,x.r)){this.#link(x.r,dest);return saved;}}
          if(rows.length===65||prior.length)this.#db.prepare('INSERT INTO mem_auto_hold VALUES(?)').run(dest);
        }
        return saved;
      }).filter(Boolean);
    });
  }
  #futureSlot(activity){
    // Compute the existing self/use slot via the same canonical evidence encoder.
    const base=require('./auto-policy.cjs').selectCapture(`我${activity}时习惯用绿丝线。`);
    return base?.slot&&`${this.#scope()}:personal-choice:${base.slot}`;
  }
  #futureRoots(slot){return this.#db.prepare(`SELECT m.rowid r,m.id,m.raw,a.expires FROM mem_meta a JOIN mem m ON m.rowid=a.r WHERE m.project=? AND a.slot=? AND a.state='active' LIMIT 2`).all(this.#project,slot);}
  #futureClean(r,now){return (!r.expires||r.expires>now)&&!this.#db.prepare('SELECT 1 FROM mem_auto_hold WHERE r=? UNION ALL SELECT 1 FROM mem_disputed WHERE prior=? OR revision=? LIMIT 1').get(r.r,r.r,r.r)&&this.#wholeQuote(r.r);}
  saveFutureTurn(sid,seq,raw,eventMs,zone,native){
    const f=require('./future-choice.cjs'),p=f.future(raw),at=f.monday(eventMs,zone);
    if(!p||at===null)return this.saveCaptureTurn(sid,seq,raw,[],native);
    return this.#tx(()=>{
      const slot=this.#futureSlot(p.activity),roots=slot&&this.#futureRoots(slot),old=roots?.length===1&&roots[0];
      const prev=old&&f.standing(Buffer.from(old.raw).toString('utf8')),proof=prev&&this.#futureClean(old,eventMs);
      const pending=old&&this.#db.prepare('SELECT 1 FROM mem_future_v1 WHERE prior=?').get(old.r);
      if(!proof||prev.activity!==p.activity||prev.value===p.value||(proof.pos.sessionId===sid&&proof.pos.seq>=seq)||(!pending&&!this.automaticEvidenceRow(old.id)[0]?.summary))return this.saveCaptureTurn(sid,seq,raw,[],native);
      const rows=this.saveCaptureTurn(sid,seq,raw,[{text:raw,summary:raw,type:'plan',searchOnly:true,source:{kind:'host-user-quote',sessionId:sid,seq,block:0,utf16Offset:0,utf16Length:raw.length}}],native);
      if(rows.length!==1||!rows[0].created||!this.historyAllowed(sid,seq,raw))return [];
      const revision=this.#db.prepare('SELECT rowid FROM mem WHERE id=?').get(rows[0].id).rowid;
      if(pending){ // A second promise is not an ordered replacement of the first.
        this.#db.prepare('INSERT INTO mem_disputed VALUES(?,?)').run(old.r,revision);
      }else this.#db.prepare('INSERT INTO mem_future_v1 VALUES(?,?,?,?,?,?)').run(old.r,revision,slot,eventMs,at,zone);
      return rows;
    });
  }
  futureChoice(query,now){
    const f=require('./future-choice.cjs'),q=f.question(query);if(!q)return null;
    const slot=this.#futureSlot(q.activity);if(!slot)return null;
    const edges=this.#db.prepare('SELECT * FROM mem_future_v1 WHERE slot=? LIMIT 2').all(slot);if(!edges.length)return this.#futureRoots(slot).length>1?[]:null;
    if(edges.length!==1||!Number.isSafeInteger(now))return [];const e=edges[0],olds=this.#futureRoots(slot),old=olds[0];
    if(olds.length!==1||old.r!==e.prior||!this.#futureClean(old,now)||e.effective_ms!==f.monday(e.event_ms,e.zone))return [];
    const next=this.#db.prepare(`SELECT m.rowid r,m.id,m.raw,m.source,m.summary,a.state,a.expires FROM mem m JOIN mem_search_only g ON g.id=m.id JOIN mem_meta a ON a.r=m.rowid WHERE m.project=? AND m.rowid=? AND NOT EXISTS(SELECT 1 FROM mem_auto_hold WHERE r=m.rowid) AND NOT EXISTS(SELECT 1 FROM mem_disputed WHERE prior=m.rowid OR revision=m.rowid) AND NOT EXISTS(SELECT 1 FROM mem_reverse_pending WHERE slot=?)`).get(this.#project,e.revision,slot);
    if(!next||next.state!=='active'||next.expires&&next.expires<=now)return [];
    const s=JSON.parse(next.source),raw=Buffer.from(next.raw).toString('utf8'),p=f.future(raw),prior=f.standing(Buffer.from(old.raw).toString('utf8'));
    if(!p||!prior||p.activity!==q.activity||prior.activity!==q.activity||next.summary!==raw||s.kind!=='host-user-quote'||s.block!==0||s.utf16Offset!==0||s.utf16Length!==raw.length||!this.historyAllowed(s.sessionId,s.seq,raw))return [];
    const due=now>=e.effective_ms;return [{id:due?next.id:old.id,type:'habit',summary:due?p.value:prior.value}];
  }
  #matchesPrevious(sid,seq,raw,project=this.#project){
    if(typeof raw!=='string')return false;
    const permit=this.#db.prepare('SELECT digest FROM history_permit_v2 WHERE project=? AND sid=? AND seq=?').get(project,sid,seq);
    if(permit)return permit.digest===createHash('sha256').update(raw).digest('hex');
    const archived=this.#db.prepare("SELECT digest FROM archive WHERE project=? AND sid=? AND seq=? AND role='user'").get(project,sid,seq);
    if(archived)return archived.digest===createHash('sha256').update(raw).digest('hex');
    // A manually saved excerpt need not have permission to search the entire event.
    const rows=this.#db.prepare("SELECT source,raw FROM mem WHERE project=? AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=? AND json_extract(source,'$.seq')=?").all(project,sid,seq);
    return rows.length>0&&rows.every(r=>{const p=JSON.parse(r.source),i=p.utf16Offset,n=p.utf16Length;return p.block===0&&Number.isSafeInteger(i)&&i>=0&&Number.isSafeInteger(n)&&n>0&&i+n<=raw.length&&Buffer.from(raw.slice(i,i+n)).equals(r.raw);});
  }
  #denyEvent(sid,seq,ts){
    // Revoke the same native source in both key spaces; never copy its contents.
    const other=sessionProject(this.#workspace,sid),known=this.#db.prepare('SELECT 1 FROM session_domains WHERE scope=?').get(other);
    for(const p of known?[this.#workspace,other]:[this.#workspace]){
      if(!this.#db.prepare('SELECT 1 FROM history_denied WHERE project=? AND sid=? AND seq=?').get(p,sid,seq)){
        this.#archive.denyIn(p,sid,seq,false);
        this.#db.prepare('INSERT INTO history_denied VALUES(?,?,?)').run(p,sid,seq);
        // A refusal also revokes outstanding questions from peer sessions in this scope.
        if(this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='everyday_clarification_v1'").get())
          this.#db.prepare('DELETE FROM everyday_clarification_v1 WHERE project=?').run(p);
      }
      this.#db.prepare('DELETE FROM history_permit_v2 WHERE project=? AND sid=? AND seq=?').run(p,sid,seq);
    }
  }
  resolvedWithdrawal(sid,seq,raw){return !!this.#db.prepare('SELECT 1 FROM history_resolved WHERE project=? AND sid=? AND seq=? AND digest=?').get(this.#project,sid,seq,createHash('sha256').update(raw).digest('hex'));}
  // Stop use of one authenticated proposal, without deleting its text, turning
  // off archiving, rolling back changes, or vetoing earlier/later sources.
  stopPrecedingUse(sid,seq,raw,previous){
    const policy=require('./auto-policy.cjs');
    if(!this.#validPosition(sid,seq)||!policy.stopPlacement(raw)||!previous)return false;
    const {seq:pos,raw:text,messageId,time}=previous;
    if(!this.#validPosition(sid,pos)||pos>=seq||seq-pos>32||!policy.singlePlacement(text))return false;
    return this.#tx(()=>{
      if(this.#behindFloor(sid,pos)||!this.historyAllowed(sid,pos,text,messageId,time))return false;
      const workspace=this.#workspace,other=sessionProject(workspace,sid);
      this.#db.prepare('INSERT INTO history_stop_v1 VALUES(?,?,?)').run(workspace,sid,pos);
      this.#db.prepare('DELETE FROM history_permit_v2 WHERE project IN (?,?) AND sid=? AND seq=?').run(workspace,other,sid,pos);
      this.#db.prepare(`INSERT OR IGNORE INTO mem_sealed_v1 SELECT rowid FROM mem WHERE project IN (?,?)
        AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=?
        AND json_extract(source,'$.seq')=?`).run(workspace,other,sid,pos);
      return true;
    });
  }
  withdrawPreceding(sid,seq,raw,previous){
    if(!this.#validPosition(sid,seq)||!require('./auto-policy.cjs').previousWithdrawal(raw))return false;
    return this.#tx(()=>{this.#denyEvent(sid,seq);
      // A previous mixed-format message has no native quote proof. Seal existing
      // references without resolving it as an authenticated user quotation.
      this.#archive.retractReferences(sid,seq);
      if(this.resolvedWithdrawal(sid,seq,raw))return true;
      if(!previous||!this.#validPosition(sid,previous.seq)||previous.seq>=seq||![this.#workspace,sessionProject(this.#workspace,sid)].some(p=>this.#matchesPrevious(sid,previous.seq,previous.raw,p)))return false;
        const pos=previous.seq;
        const rows=this.#db.prepare("SELECT id FROM mem WHERE project=? AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=? AND json_extract(source,'$.seq')=?").all(this.#project,sid,pos);
        const prior=rows.length===1?this.#rollbackPrior(rows[0].id):null;
        for(const row of rows)this.forget(row.id);this.#denyEvent(sid,pos);
        // Skip only this resolved source before parsing. The directive itself
        // must remain visible to the scanner so it can verify the receipt.
        this.#db.prepare('INSERT OR IGNORE INTO history_stop_v1 VALUES(?,?,?)').run(this.#workspace,sid,pos);
        if(prior!==null)this.#db.prepare("UPDATE mem_meta SET state='active' WHERE r=? AND state='superseded'").run(prior);
        this.#db.prepare('INSERT OR IGNORE INTO history_resolved VALUES(?,?,?,?)').run(this.#project,sid,seq,createHash('sha256').update(raw).digest('hex'));
      return true;
    });
  }
  observeHistory(sid,seq,raw,admit=true){
    if(!this.#validPosition(sid,seq))throw Error('Invalid history position');
    const d=require('./auto-policy.cjs').historyDirective(raw);
    if(d!=='allow'){this.archiveVeto({sid,seq,text:raw});return false;}
    if(!admit)return false;
    const digest=createHash('sha256').update(raw).digest('hex');
    return this.#tx(()=>{
      if(this.#behindFloor(sid,seq))return false;
      this.#db.prepare('INSERT OR IGNORE INTO history_permit_v2 VALUES(?,?,?,?)').run(this.#project,sid,seq,digest);
      return true;
    });
  }
  // Enumerate only the current profile/project's previously observed permits. Never list global logs.
  // A stale permit is not permission even to open a cold session. Test the
  // same barriers at enumeration and at exact whole-message verification.
  #historyPermitFilter(requireNative=true,strictFormat=false){
    const witness=`EXISTS (SELECT 1 FROM history_native_v1 n WHERE n.project=p.project AND n.sid=p.sid AND n.seq=p.seq
         ${strictFormat?"AND typeof(n.fingerprint)='text' AND length(CAST(n.fingerprint AS BLOB))=64":''}
         AND length(n.fingerprint)=64 AND n.fingerprint NOT GLOB '*[^0-9a-f]*')`;
    return `${requireNative?witness+' AND ':''}NOT EXISTS (SELECT 1 FROM history_denied d WHERE d.project IN ($workspace,$private) AND d.sid=p.sid AND d.seq=p.seq)
       AND NOT EXISTS (SELECT 1 FROM history_stop_v1 s WHERE s.workspace=$workspace AND s.sid=p.sid AND s.seq=p.seq)
       AND NOT EXISTS (SELECT 1 FROM history_floor f WHERE f.project IN ($workspace,$private) AND f.sid=p.sid AND f.seq>=p.seq)
       AND NOT EXISTS (SELECT 1 FROM history_gap_v1 g WHERE g.project IN ($workspace,$private) AND g.sid=p.sid AND p.seq BETWEEN g.lo AND g.hi)
       AND ($isolated OR (NOT EXISTS (SELECT 1 FROM isolated_session_v1 i WHERE i.workspace=$workspace AND i.sid=p.sid)
         AND NOT EXISTS (SELECT 1 FROM shared_source_cut_v1 c WHERE c.workspace=$workspace AND c.sid=p.sid AND c.cut>=p.seq)))`;
  }
  #historyParams(sid){
    return {$project:this.#project,$workspace:this.#workspace,$private:sessionProject(this.#workspace,sid),
      $isolated:Number(this.isolated),$sid:sid};
  }
  historySessions(except,limit) {
    integer(limit,1,32);
    const candidates=this.#db.prepare(`SELECT DISTINCT p.sid FROM history_permit_v2 p WHERE p.project=? AND p.sid<>?
      AND NOT EXISTS (SELECT 1 FROM history_stop_v1 s WHERE s.workspace=? AND s.sid=p.sid AND s.seq=p.seq)
      ORDER BY p.sid LIMIT ?`).all(this.#project,except,this.#workspace,limit).map(r=>r.sid);
    if(!this.#historyIdentity)return candidates;
    if(this.isolated)return [];
    const eligible=this.#db.prepare(`SELECT 1 FROM history_permit_v2 p WHERE p.project=$project AND p.sid=$sid
      AND ${this.#historyPermitFilter()} LIMIT 1`);
    const result=candidates.filter(id=>this.#validPosition(id,0)&&eligible.get(this.#historyParams(id)));
    if(candidates.length===limit&&result.length<limit)result.truncated=true;
    return result;
  }
  historyAnnotation(sid,seq,raw,start,length,verified=[],locate=false){
    if(!this.#validPosition(sid,seq)||!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||length<=0||start<0||start+length>raw.length)return null;
    if(!this.historyAllowed(sid,seq,raw))return null;
    const source=JSON.stringify(canonical({kind:'host-user-quote',sessionId:sid,seq,block:0,utf16Offset:start,utf16Length:length})),text=raw.slice(start,start+length);
    const hash=createHash('sha256').update(source).update('\0').update(text).digest('hex');
    // Indexed exact lookup; a stale superseded flag with no remaining link proves nothing.
    // Never load the replacement body/summary or expose its identity. Abstain if its permit is gone.
    const row=this.#db.prepare(`SELECT n.source destination,n.dedup destinationDigest FROM mem_visible_v2 m JOIN mem_meta a ON a.r=m.rowid JOIN mem_change c ON c.old=m.rowid JOIN mem_visible_v2 n ON n.rowid=c.new AND n.project=m.project JOIN history_permit_v2 hp ON hp.project=n.project AND hp.sid=json_extract(n.source,'$.sessionId') AND hp.seq=json_extract(n.source,'$.seq') WHERE m.project=? AND m.dedup=? AND m.source=? AND m.raw=? AND a.state='superseded' AND json_extract(n.source,'$.kind')='host-user-quote' `).get(this.#project,hash,source,Buffer.from(text));
    if(!row)return null;const p=JSON.parse(row.destination);
    if(locate==='direct-span')return p; if(locate)return {id:p.sessionId,seq:p.seq};
    if(this.#historyIdentity||p.sessionId!==sid){const c=verified.find(v=>v.id===p.sessionId&&v.seq===p.seq);if(!c||this.#historyIdentity&&!this.matchesNativeHistory(c.id,c.seq,c.raw,c.messageId,c.time)||!this.historyAllowed(c.id,c.seq,c.raw)||p.block!==0||p.utf16Offset<0||p.utf16Length<=0||p.utf16Offset+p.utf16Length>c.raw.length)return null;
      const digest=createHash('sha256').update(row.destination).update('\0').update(c.raw.slice(p.utf16Offset,p.utf16Offset+p.utf16Length)).digest('hex');if(digest!==row.destinationDigest)return null;}
    return {state:'superseded'};
  }
  matchesNativeHistory(sid,seq,raw,messageId,time){
    return nativeHistoryMatch(this.#db,this.#project,sid,seq,raw,messageId,time);
  }
  historyAllowed(sid,seq,raw,messageId,time) {
    if(!this.#validPosition(sid,seq)||require('./auto-policy.cjs').historyDirective(raw)!=='allow')return false;
    if(arguments.length>3&&!this.matchesNativeHistory(sid,seq,raw,messageId,time))return false;
    if(this.#historyIdentity){
      if(this.isolated&&sid!==this.#sid)return false;
      return !!this.#db.prepare(`SELECT 1 FROM history_permit_v2 p WHERE p.project=$project AND p.sid=$sid
        AND p.seq=$seq AND p.digest=$digest AND ${this.#historyPermitFilter(false)}`).get({
          ...this.#historyParams(sid),$seq:seq,$digest:createHash('sha256').update(raw).digest('hex')});
    }
    return !this.#stopped(sid,seq)&&!!this.#db.prepare('SELECT 1 FROM history_permit_v2 WHERE project=? AND sid=? AND seq=? AND digest=?').get(this.#project,sid,seq,createHash('sha256').update(raw).digest('hex'));
  }
  #scope() { return createHash('sha256').update(this.#project).digest('hex'); }
  #index(rowid, text, summary, ks, searchOnly=false) {
    this.#db.prepare('INSERT INTO mem_idx(rowid,scope,summary,keywords,body) VALUES (?,?,?,?,?)').run(rowid,searchOnly?'archive'+this.#scope():this.#scope(),tokens(summary,true).join(' '),tokens(ks.join(' '),true).join(' '),tokens(text,true).join(' '));
  }
  save({text,summary,keywords,source = {kind:'note'},type='note',concepts=[],slot='',replace=false,evidence=null,oldValue=null,created=Date.now(),expires=0,searchOnly=false},wholeMessage) {
    if(type==='utterance' && !searchOnly)throw Error('Utterances require search-only storage');
    if (!['utterance','note','preference','habit','project','experience','plan'].includes(type)) throw Error('Invalid memory type');
    integer(created,0,Number.MAX_SAFE_INTEGER);integer(expires,0,Number.MAX_SAFE_INTEGER); string(slot,'slot',128,true); concepts=tags(concepts);
    string(text, 'text', 200000);
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw new TypeError('Invalid source');
    const src = string(JSON.stringify(canonical(source)), 'source', 8192), ks = tags(keywords);
    const title = label(summary ?? Array.from(text.trim()).slice(0,80).join(''));
    const {hasPrivateData}=require('./private-policy.cjs');
    if([text,wholeMessage,title,...ks,...concepts,slot,...Object.values(source)].some(hasPrivateData))throw Object.assign(Error('Private content cannot enter ordinary memory.'),{code:'STM_PRIVACY_BOUNDARY'});
    const hash = createHash('sha256').update(src).update('\0').update(text).digest('hex');
    return this.#tx(() => {
      if(source.kind==='host-user-quote' && this.#validPosition(source.sessionId,source.seq) && this.#behindFloor(source.sessionId,source.seq))throw Object.assign(Error('Source withdrawn or forgotten.'),{code:'STM_PRIVACY_BOUNDARY'});
      const prev = this.#db.prepare('SELECT id FROM mem WHERE project=? AND dedup=?').get(this.#project,hash);
      if (prev) return {id:prev.id,created:false};
      const id = randomUUID();
      const r = this.#db.prepare('INSERT INTO mem(id,project,dedup,raw,summary,tags,source) VALUES(?,?,?,?,?,?,?)').run(id,this.#project,hash,Buffer.from(text),title,JSON.stringify(ks),src);
      const verified=source.kind==='host-user-quote' && typeof wholeMessage==='string' && require('./auto-policy.cjs').historyDirective(wholeMessage)==='allow' && wholeMessage.slice(source.utf16Offset,source.utf16Offset+source.utf16Length)===text;
      if(searchOnly){
        // Separate grant: even an RC7 reader on a downgraded database cannot promote this to curated recall.
        if(!verified || !this.historyAllowed(source.sessionId,source.seq,wholeMessage) || slot || replace || evidence || concepts.length)throw Error('Invalid search-only capture');
        this.#db.prepare('INSERT INTO mem_search_only VALUES(?)').run(id);
      }else if(verified)this.#db.prepare('INSERT INTO mem_consent_v2 VALUES(?)').run(r.lastInsertRowid);
      const family=evidence?.subject==='self' && ['habit','preference'].includes(type)?'personal-choice':type;
      const key=slot ? `${this.#scope()}:${family}:${slot}` : '';
      if(evidence) this.#db.prepare('INSERT INTO mem_fact VALUES(?,?,?,?,?)').run(r.lastInsertRowid,evidence.subject,JSON.stringify(evidence.conditions),evidence.property,evidence.value);
      let repair=null;
      if(key && replace){
        // No last-write-wins on an ambiguous slot: close just one identified predecessor.
        const parsed=family==='personal-choice' && require('./value-frame.cjs').parseValueFrame(text);
        const contrast=parsed?.key && createHash('sha256').update(parsed.key).digest('hex')===slot ? parsed : null;
        const prior=contrast?.prior ? this.#contrastPredecessor(contrast,r.lastInsertRowid) : this.#db.prepare("SELECT a.r FROM mem_meta a JOIN mem_visible_v2 m ON m.rowid=a.r LEFT JOIN mem_fact f ON f.r=a.r WHERE slot=? AND state='active' AND (? IS NULL OR (f.value=? AND substr(rtrim(CAST(m.raw AS TEXT),'。！!.'),-length(?))=?)) LIMIT 2").all(key,oldValue,oldValue,oldValue,oldValue);
        // Count held matches when detecting ambiguity, but never let a held quote certify a successor.
        const reverse=contrast?.kind==='reverse';
        const granted=reverse && verified && this.historyAllowed(source.sessionId,source.seq,wholeMessage);
        const priorQuote=reverse && prior.length===1 && this.#wholeQuote(prior[0].r);
        // Separate sessions have no comparable clocks. An explicit replacement
        // can identify a standing default, but cannot order two revision events.
        const ordered=!reverse || (granted && priorQuote && (source.sessionId===priorQuote.pos.sessionId ? source.seq>priorQuote.pos.seq : priorQuote.frame?.kind!=='reverse'));
        if(prior.length===1 && ordered && !this.#db.prepare('SELECT 1 FROM mem_auto_hold WHERE r=? UNION ALL SELECT 1 FROM mem_disputed WHERE prior=? OR revision=? LIMIT 1').get(prior[0].r,prior[0].r,prior[0].r)){
          this.#link(prior[0].r,r.lastInsertRowid);
          if(granted)repair=contrast;
        }
        else if(oldValue || contrast?.prior){
          // Keep the authorized quote for deliberate reading, not as an automatic current value.
          this.#db.prepare('INSERT INTO mem_auto_hold VALUES(?)').run(r.lastInsertRowid);
          if(granted){
            const overflow=this.#db.prepare('SELECT 1 FROM mem_reverse_overflow WHERE project=? AND denial=? AND r=?').get(this.#project,JSON.stringify([contrast.key,contrast.prior]),r.lastInsertRowid);
            this.#db.prepare('INSERT INTO mem_reverse_pending VALUES(?,?,?)').run(r.lastInsertRowid,key,Number(!overflow && !prior.length));
            // A standing default can have a different slot from the revision.
            // Also veto its exact denied value if that default arrives later.
            this.#db.prepare('INSERT OR IGNORE INTO mem_reverse_overflow VALUES(?,?,?)').run(this.#project,JSON.stringify([contrast.key,contrast.prior]),r.lastInsertRowid);
          }
          // Only suppress positively identified alternatives, never a guessed legacy row.
          if(verified && contrast?.prior && (prior.length>1 || (granted && prior.length===1 && !ordered))){const mark=this.#db.prepare('INSERT INTO mem_disputed VALUES(?,?)');for(const p of prior)mark.run(p.r,r.lastInsertRowid);}
        }
      }
      this.#db.prepare('INSERT INTO mem_meta VALUES(?,?,?,?,?,?)').run(r.lastInsertRowid,type,created,expires,'active',key);
      for(const c of concepts)this.#db.prepare('INSERT INTO mem_topic VALUES(?,?,?)').run(this.#project,c,r.lastInsertRowid);
      this.#index(r.lastInsertRowid,text,title,ks,searchOnly);
      if(repair)this.#repairReverse(r.lastInsertRowid,key,repair);
      return {id,created:true};
    });
  }
  // Roll back only a verified same-session revision→revision edge at its tip.
  // A bare forget, holding a quote, or finding an older similar sentence is not proof.
  #rollbackPrior(id){
    const edge=this.#db.prepare(`SELECT c.old p,c.new n,a.slot FROM mem_visible_v3 m JOIN mem_meta a ON a.r=m.rowid JOIN mem_change c ON c.new=m.rowid JOIN mem_visible_v3 prior ON prior.rowid=c.old AND prior.project=m.project JOIN mem_meta b ON b.r=c.old WHERE m.project=? AND m.id=? AND a.state='active' AND b.state='superseded' AND b.slot=a.slot AND a.slot<>'' AND NOT EXISTS(SELECT 1 FROM mem_change WHERE old=c.new) AND NOT EXISTS(SELECT 1 FROM mem_meta WHERE slot=a.slot AND state='active' AND r<>c.new) AND NOT EXISTS(SELECT 1 FROM mem_auto_hold WHERE r IN(c.old,c.new)) AND NOT EXISTS(SELECT 1 FROM mem_disputed WHERE prior IN(c.old,c.new) OR revision IN(c.old,c.new)) LIMIT 2`).all(this.#project,id);
    if(edge.length!==1)return null;const {p,n}=edge[0],b=this.#wholeQuote(p),c=this.#wholeQuote(n);
    if(b&&c&&!this.#behindFloor(b.pos.sessionId,b.pos.seq)&&!this.#behindFloor(c.pos.sessionId,c.pos.seq)){
      const {frame}=require('./scoped-preference.cjs'),before=frame(b.raw),after=frame(c.raw);
      if(after?.change&&before?.topic===after.topic){
        if(b.pos.sessionId===c.pos.sessionId)return b.pos.seq<c.pos.seq?p:null;
        // Sequence numbers from different streams are incomparable. Require
        // both original user timestamps before the withdrawal erases one.
        if(!this.archiveStatus().enabled)return null;
        const stamp=({pos,raw})=>{
          const row=this.#db.prepare("SELECT id FROM archive WHERE project=? AND sid=? AND seq=? AND userSeq=seq AND role='user'").get(this.#project,pos.sessionId,pos.seq);
          const a=row&&this.archiveModelSource(row.id);
          if(a?.text===raw&&a.digest===createHash('sha256').update(raw).digest('hex')&&
              Number.isSafeInteger(a.ts)&&a.ts>=0&&a.ts<=Date.now())return a.ts;
        };
        return stamp(b)<stamp(c)?p:null;
      }
    }
    return b?.frame?.kind==='reverse'&&c?.frame?.kind==='reverse'&&b.frame.key===c.frame.key&&b.frame.current===c.frame.prior&&b.pos.sessionId===c.pos.sessionId&&b.pos.seq<c.pos.seq?p:null;
  }
  #link(old,next){
    this.#db.prepare("UPDATE mem_meta SET state='superseded' WHERE r=?").run(old);
    this.#db.prepare('INSERT INTO mem_change VALUES(?,?)').run(old,next);
  }
  #wholeQuote(r){
    const x=this.#db.prepare('SELECT m.raw,m.source,m.summary FROM mem m JOIN mem_consent_v2 g ON g.r=m.rowid WHERE m.rowid=? AND m.project=?').get(r,this.#project);
    if(!x)return null;
    const pos=JSON.parse(x.source),raw=Buffer.from(x.raw).toString('utf8');
    if(pos.kind!=='host-user-quote'||pos.block!==0||pos.utf16Offset!==0||pos.utf16Length!==raw.length||x.summary!==raw||!this.historyAllowed(pos.sessionId,pos.seq,raw))return null;
    return {pos,raw,frame:require('./value-frame.cjs').parseValueFrame(raw)};
  }
  #repairReverse(row,slot,frame){
    // Only an isolated, strictly later, whole-append successor may discharge
    // its own hold. LIMIT 2 detects non-uniqueness without truncating to one.
    const xs=this.#db.prepare(`SELECT a.r,p.retry FROM mem_meta a LEFT JOIN mem_reverse_pending p ON p.r=a.r WHERE a.slot=? AND a.state='active' AND a.r<>? LIMIT 2`).all(slot,row);
    if(xs.length!==1||!xs[0].retry)return;
    const next=xs[0].r,x=this.#wholeQuote(next),cur=this.#wholeQuote(row);
    if(!cur||!x||x.pos.sessionId!==cur.pos.sessionId||x.pos.seq<=cur.pos.seq||x.frame?.kind!=='reverse'||x.frame.key!==frame.key||x.frame.prior!==frame.current)return;
    if(this.#db.prepare('SELECT 1 FROM mem_disputed WHERE prior IN (?,?) OR revision IN (?,?) LIMIT 1').get(row,next,row,next))return;
    const candidates=this.#contrastPredecessor(x.frame,next);
    if(candidates.length!==1||candidates[0].r!==row)return;
    this.#link(row,next);
    this.#db.prepare('DELETE FROM mem_reverse_overflow WHERE r=?').run(next);
    this.#db.prepare('DELETE FROM mem_reverse_pending WHERE r=?').run(next);
    this.#db.prepare('DELETE FROM mem_auto_hold WHERE r=?').run(next);
  }
  #contrastPredecessor(frame,currentRow) {
    if(frame.kind==='reverse'){
      // Literal prior argument or an omitted, shared complement: both end
      // characters are known before lookup. Do not scan the project corpus.
      const probe=[...new Set([...tokens(frame.ctx),...tokens(frame.prior)])].map(t=>`body:"${t}"`).join(' AND ');
      const rows=this.#db.prepare(`SELECT m.rowid r,m.raw,a.type,a.state FROM mem_idx JOIN mem m ON m.rowid=mem_idx.rowid JOIN mem_meta a ON a.r=m.rowid JOIN mem_consent_v2 g ON g.r=m.rowid WHERE mem_idx MATCH ? AND m.project=? AND a.state='active' AND a.type IN ('habit','preference') AND m.rowid<>? LIMIT 65`).all(`scope:"${this.#scope()}" AND ${probe}`,this.#project,currentRow);
      const overflow=()=>{if(this.#db.prepare('SELECT 1 FROM mem_consent_v2 WHERE r=?').get(currentRow))this.#db.prepare('INSERT OR IGNORE INTO mem_reverse_overflow VALUES(?,?,?)').run(this.#project,JSON.stringify([frame.key,frame.prior]),currentRow);return [];};
      if(rows.length>64)return overflow();
      const {reversePrior,parseValueFrame}=require('./value-frame.cjs');
      const matches=rows.filter(row=>row.state==='active'&&['habit','preference'].includes(row.type)&&reversePrior(Buffer.from(row.raw).toString('utf8'),frame));
      // A previous contrast ends in the *retired* value, so the tail index
      // cannot enumerate chains. Independently probe the exact activity slot.
      const scoped=this.#db.prepare(`SELECT m.rowid r,m.raw FROM mem_meta a JOIN mem m ON m.rowid=a.r JOIN mem_consent_v2 g ON g.r=a.r WHERE a.slot=? AND a.state='active' AND m.project=? AND a.type IN ('habit','preference') LIMIT 65`).all(`${this.#scope()}:personal-choice:${createHash('sha256').update(frame.key).digest('hex')}`,this.#project);
      if(scoped.length>64)return overflow();
      for(const row of scoped){const p=parseValueFrame(Buffer.from(row.raw).toString('utf8'));if(p?.key===frame.key&&p.current===frame.prior&&!matches.some(x=>x.r===row.r))matches.push(row);}
      return matches;
    }
    // Use a project-local suffix bucket. Overflow is uncertainty, never an
    // excuse to assume that the first N happen to contain the only match.
    const rows=this.#db.prepare(`SELECT m.rowid r, m.raw,m.source,a.type,a.state FROM mem m
      INDEXED BY mem_quote_tail LEFT JOIN mem_meta a ON a.r=m.rowid
      WHERE m.project=? AND ${visibleV2} AND substr(rtrim(CAST(m.raw AS TEXT),'。！!.'),-1)=? AND m.rowid<>? LIMIT 65`).all(this.#project,Array.from(frame.prior).at(-1),currentRow);
    if(rows.length>64)return [];
    return rows.filter(row=>{
      if(row.state!=='active'||!['preference','habit'].includes(row.type)||JSON.parse(row.source).kind!=='host-user-quote')return false;
      const raw=Buffer.from(row.raw).toString('utf8');if(!raw.replace(/[。！!.]$/u,'').endsWith(frame.prior))return false;
      const prior=require('./value-frame.cjs').parseValueFrame(raw);
      return prior?.key===frame.key && prior.current===frame.prior;
    });
  }
  consolePage(page=1){integer(page,1,100000);const hits=this.#db.prepare('SELECT DISTINCT id FROM mem_visible_v3 WHERE project=? ORDER BY id LIMIT 21 OFFSET ?').all(this.#project,(page-1)*20);return {page,nextPage:hits.length>20?page+1:null,items:hits.slice(0,20).map(({id})=>{const {type,state,summary,claimStatus}=this.read(id,0,1);return {id,type,state,summary,claimStatus};})};}
  // Omitted last = offline purge through the latest archive/reference. Console
  // clears also forget the selected project's memories, even beyond that cut.
  static #planClear(db,workspace,project,sid,last){
    string(sid,'session',512);
    const panel=last!==undefined, scopes=[workspace,sessionProject(workspace,sid),sid];
    if(panel)integer(last,-1,Number.MAX_SAFE_INTEGER);
    const cut=panel?last:db.prepare(`SELECT max(seq) seq FROM (
      SELECT max(seq) seq FROM archive WHERE project IN (?,?) AND sid=? UNION ALL
      SELECT max(seq) seq FROM import_reference_v1 WHERE project IN (?,?) AND sid=?)`).get(...scopes,...scopes).seq??-1;
    const digest=createHash('sha256').update(JSON.stringify([workspace,project,sid,panel,cut]));
    const impact={archiveCount:0,referenceCount:0,removedMemories:0,sealedMemories:0};
    const denied=new Set(),remove=[];
    const memories=db.prepare(`SELECT m.id,m.project,json_extract(m.source,'$.kind') kind,
      json_extract(m.source,'$.seq') seq,s.r sealed FROM mem m LEFT JOIN mem_sealed_v1 s ON m.rowid=s.r
      WHERE m.project IN (?,?) AND json_extract(m.source,'$.sessionId')=? ORDER BY m.id`);
    // forget() denies the same position in both key spaces. A legacy unbounded
    // source would arm a workspace-wide guard: never present it as a local clear.
    if(panel)for(const m of memories.iterate(...scopes))if(m.project===project){
      if(m.kind!=='host-user-quote'||!Number.isSafeInteger(m.seq)||m.seq<0)throw Error('Unbounded memory source');
      denied.add(m.seq);remove.push(m.id);impact.removedMemories++;digest.update(JSON.stringify(['remove',m.id,m.seq]));
    }
    for(const m of memories.iterate(...scopes)){
      if(panel&&m.project===project||m.sealed!==null||m.kind!=='host-user-quote')continue;
      if(m.seq<=cut||denied.has(m.seq)){impact.sealedMemories++;digest.update(JSON.stringify(['seal',m.id]));}
    }
    const archives=db.prepare('SELECT project,id,userSeq FROM archive WHERE project IN (?,?) AND sid=? ORDER BY project,seq');
    for(const row of archives.iterate(...scopes))if(row.userSeq<=cut||denied.has(row.userSeq)){
      impact.archiveCount++;digest.update(JSON.stringify(row));
    }
    const refs=db.prepare('SELECT project,seq,userSeq,role,kind FROM import_reference_v1 WHERE project IN (?,?) AND sid=? ORDER BY project,seq');
    let earliest=cut>=0?cut:Infinity;
    for(const seq of denied)earliest=Math.min(earliest,seq);
    for(const row of refs.iterate(...scopes)){
      if(row.userSeq<=cut||row.seq<=cut||denied.has(row.userSeq)||denied.has(row.seq)||row.role==='assistant'&&row.userSeq>earliest){
        impact.referenceCount++;digest.update(JSON.stringify(row));
      }
    }
    return {cut,remove,impact:{...impact,preview:digest.digest('hex')}};
  }
  // A synchronous capability, not a Store: opening this path never installs or migrates tables.
  static readHistoryFile(file,workspace,sid,globalIsolation,read){
    string(workspace,'workspace',4096);string(sid,'session',512);
    if(typeof globalIsolation!=='boolean'||typeof read!=='function')throw TypeError('Invalid history scope');
    const identity=Store.#fileIdentity(file);
    const db=new DatabaseSync(file,{readOnly:true});
    let active=true;
    try{
      const version=()=>db.prepare('PRAGMA data_version').get().data_version;
      const before=version();
      db.exec('BEGIN');
      const selected=require('./session-isolation.cjs').selected(db,workspace,sid);
      const isolated=globalIsolation||selected,privateScope=sessionProject(workspace,sid);
      const project=isolated?privateScope:workspace;
      // Global isolation may have deferred returning this session to the shared scope.
      // Do not reconcile here or report an incomplete shared snapshot as authoritative.
      if(!isolated&&db.prepare("SELECT 1 FROM sqlite_schema WHERE name='deferred_share_v1'").get()&&
          db.prepare('SELECT 1 FROM deferred_share_v1 WHERE workspace=? AND sid=?').get(workspace,sid)){
        throw Error('History routing pending');
      }
      const permitted=db.prepare('SELECT 1 FROM history_permit_v2 WHERE project=? AND sid=? AND seq=? AND digest=?');
      const resolved=db.prepare('SELECT 1 FROM history_resolved WHERE project=? AND sid=? AND seq=? AND digest=?');
      const cut=db.prepare('SELECT 1 FROM shared_source_cut_v1 WHERE workspace=? AND sid=? AND cut>=?');
      const blocked=db.prepare(`SELECT 1 FROM history_denied WHERE project IN (?,?) AND sid=? AND seq=?
        UNION ALL SELECT 1 FROM history_floor WHERE project IN (?,?) AND sid=? AND seq>=?
        UNION ALL SELECT 1 FROM history_gap_v1 WHERE project IN (?,?) AND sid=? AND ? BETWEEN lo AND hi LIMIT 1`);
      const policy=require('./auto-policy.cjs');
      function valid(id,seq,raw){
        if(!active)throw Error('History view expired');
        return id===sid&&Number.isSafeInteger(seq)&&seq>=0&&typeof raw==='string'&&!!raw&&raw.isWellFormed();
      }
      const digest=raw=>createHash('sha256').update(raw).digest('hex');
      const stop=db.prepare('SELECT 1 FROM history_stop_v1 WHERE workspace=? AND sid=? AND seq=?');
      function historyStopped(id,seq){
        if(!active)throw Error('History view expired');
        return id!==sid||!Number.isSafeInteger(seq)||seq<0||!!stop.get(workspace,sid,seq);
      }
      const view=Object.freeze({isolated,
        historyAllowed(id,seq,raw,messageId,time){
          if(!valid(id,seq,raw)||historyStopped(id,seq)||policy.historyDirective(raw)!=='allow')return false;
          const key=[workspace,privateScope,sid,seq];
          return !!permitted.get(project,sid,seq,digest(raw))&&!blocked.get(...key,...key,...key)&&
            (isolated||!cut.get(workspace,sid,seq))&&
            (arguments.length===3||nativeHistoryMatch(db,project,id,seq,raw,messageId,time));
        },
        resolvedWithdrawal(id,seq,raw){
          return valid(id,seq,raw)&&policy.previousWithdrawal(raw)&&!!resolved.get(project,sid,seq,digest(raw));
        }
      });
      // Suppression only. Check a known ID and exact source; never return stored text.
      let validFrom=null,validUntil=Infinity;
      function curatedExact(id,seq,raw,offset,length){
        if(!active)throw Error('History view expired');
        if(typeof id!=='string'||!id||id.length>128||typeof raw!=='string'||raw.length>16000||
           !Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<1||length>160||
           offset+length>raw.length||!view.historyAllowed(sid,seq,raw))return false;
        const text=raw.slice(offset,offset+length);
        if(!text.isWellFormed())return false;
        const src=JSON.stringify(canonical({kind:'host-user-quote',sessionId:sid,seq,block:0,utf16Offset:offset,utf16Length:length}));
        const hash=createHash('sha256').update(src).update('\0').update(text).digest('hex');
        const now=Date.now();
        const hit=db.prepare(`SELECT a.created,a.expires FROM mem m JOIN mem_meta a ON a.r=m.rowid JOIN mem_consent_v2 g ON g.r=m.rowid
          WHERE m.project=? AND m.id=? AND m.dedup=? AND m.source=? AND m.raw=?
            AND a.state='active' AND typeof(a.created)='integer' AND a.created BETWEEN 0 AND ?
            AND typeof(a.expires)='integer' AND (a.expires=0 OR (a.expires>? AND a.expires<=9007199254740991))
            AND NOT EXISTS(SELECT 1 FROM mem_search_only q WHERE q.id=m.id)
            AND NOT EXISTS(SELECT 1 FROM mem_auto_hold h WHERE h.r=m.rowid)
            AND NOT EXISTS(SELECT 1 FROM mem_disputed d WHERE d.prior=m.rowid OR d.revision=m.rowid)
            AND ${unblockedSlot}`).get(project,id,hash,src,Buffer.from(text),now,now);
        if(!hit)return false;
        validFrom=Math.max(validFrom??0,hit.created);
        if(hit.expires)validUntil=Math.min(validUntil,hit.expires);
        return true;
      }
      const result=read(view,identity,curatedExact,historyStopped);
      active=false;
      if(typeof result?.then==='function')throw TypeError('History read must be synchronous');
      // Check outside the snapshot: a WAL writer may have revoked any part of the evidence.
      db.exec('COMMIT');
      if(version()!==before||Store.#fileIdentity(file)!==identity)throw Error('History database changed');
      // A clock change or natural expiry does not advance SQLite's data_version.
      if(validFrom!==null){
        const now=Date.now();
        if(!(now>=validFrom&&now<validUntil))throw Error('Curated validity changed');
      }
      return result;
    }finally{active=false;db.close();}
  }
  // Do not construct Store for owner previews: the constructor can migrate data.
  static previewClearFile(file,workspace,sid,last,globalIsolation=false){
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      db.exec('BEGIN');
      const isolated=last!==undefined&&(globalIsolation||require('./session-isolation.cjs').selected(db,workspace,sid));
      return Store.#planClear(db,workspace,isolated?sessionProject(workspace,sid):workspace,sid,last).impact;
    }finally{db.close();}
  }
  #clearPlan(sid,last){
    if(!this.#validPosition(sid,0)||(this.#sid!==null&&sid!==this.#sid))throw Error('Invalid session');
    return Store.#planClear(this.#db,this.#workspace,this.#project,sid,last);
  }
  previewArchiveClear(sid,last){
    if(this.#insideTransaction)return this.#clearPlan(sid,last).impact;
    this.#db.exec('BEGIN');
    try{return this.#clearPlan(sid,last).impact;}finally{this.#db.exec('ROLLBACK');}
  }
  #commitClear(sid,last,preview){return this.#tx(()=>{
    const {cut,remove,impact}=this.#clearPlan(sid,last);
    // Owner surfaces require a digest; direct storage callers may still use the legacy API.
    if(preview!==undefined&&preview!==impact.preview)throw Object.assign(Error('Clear scope changed; preview again'),{code:'STALE_CLEAR'});
    for(const id of remove)if(!this.forget(id))throw Error('Memory changed');
    if(cut>=0)for(const p of [this.#workspace,sessionProject(this.#workspace,sid)]){
      this.#db.prepare('INSERT INTO history_floor VALUES(?,?,?) ON CONFLICT(project,sid) DO UPDATE SET seq=max(seq,excluded.seq)').run(p,sid,cut);
      this.#db.prepare('DELETE FROM history_permit_v2 WHERE project=? AND sid=? AND seq<=?').run(p,sid,cut);
      this.#archive.denyIn(p,sid,cut,true);
    }
    return last===undefined?{deleted:cut>=0,...impact}:{cleared:true,...impact};
  });}
  clearConsoleSession(sid,last,preview){
    integer(last,-1,Number.MAX_SAFE_INTEGER);
    return this.#commitClear(sid,last,preview);
  }
  search(query, limit = 5) {
    string(query,'query',1024); integer(limit,1,20);
    const words = tokens(query).slice(0,48);
    if (!words.length) return [];
    const match = `(scope:"${this.#scope()}" OR scope:"archive${this.#scope()}") AND {summary keywords body}:(${words.map(w => `"${w}"`).join(' OR ')})`;
    return this.#db.prepare(`SELECT (EXISTS(SELECT 1 FROM mem_disputed d WHERE d.prior=m.rowid OR d.revision=m.rowid) OR (a.state='active' AND NOT ${unblockedSlot})) disputed,m.id,m.summary,coalesce(a.type,'note') type,coalesce(a.state,'active') state,coalesce(a.expires,0) expires FROM mem_idx JOIN mem_visible_v3 m ON m.rowid=mem_idx.rowid LEFT JOIN mem_meta a ON a.r=m.rowid WHERE mem_idx MATCH ? AND m.project=? ORDER BY bm25(mem_idx,0,4,6,1),m.rowid DESC LIMIT ?`).all(match,this.#project,limit).map(({disputed,...row})=>({...row,...disputeLabel(disputed)}));
  }
  // Automatic admission only. Manual search() keeps full-corpus BM25 ranking.
  // Sample each posting list independently so an old unique term survives common terms.
  // On saturated lists, deliberately prefer recently inserted rows over exhaustive ranking.
  // Enumerate object postings within a project, independently of ranking.
  // Overflow is unknown, not evidence that a short top-K list is unique.
  preparationEvidence(work,now){
    if(!/^[\p{Script=Han}]{3,23}$/u.test(work))return null;
    const probe=tokens(work.slice(-2)).map(t=>`body:"${t}"`).join(' AND ');if(!probe)return null;
    const rows=this.#db.prepare(`SELECT m.rowid r,m.id,m.raw,a.state,a.expires FROM mem_idx JOIN mem m ON m.rowid=mem_idx.rowid JOIN mem_meta a ON a.r=m.rowid JOIN mem_consent_v2 g ON g.r=m.rowid WHERE mem_idx MATCH ? AND m.project=? AND a.type='habit' LIMIT 65`).all(`scope:"${this.#scope()}" AND ${probe}`,this.#project);if(rows.length>64)return null;
    const {curatedChoice}=require('./auto-policy.cjs');const roots=[];
    for(const r of rows){const f=curatedChoice(Buffer.from(r.raw).toString('utf8'));if(f?.kind==='standingTool'&&(work===f.object+f.activity||f.activity.startsWith('做')&&work===f.object+f.action+f.activity.slice(1)))roots.push({r,f});}
    if(roots.length!==1)return null;let {r,f}=roots[0];if(!this.#wholeQuote(r.r))return null;
    if(r.state==='superseded'){const next=this.#db.prepare('SELECT m.rowid r,m.id,m.raw,a.state,a.expires FROM mem_change c JOIN mem m ON m.rowid=c.new JOIN mem_meta a ON a.r=c.new WHERE c.old=? AND m.project=?').get(r.r,this.#project);if(!next||!this.#wholeQuote(next.r))return null;const changed=curatedChoice(Buffer.from(next.raw).toString('utf8'));if(changed?.kind!=='causal'||changed.activity!==f.activity||changed.prior!==f.value)return null;r=next;f=changed;}
    if(r.state!=='active'||r.expires&&r.expires<=now)return null;
    const [h]=this.automaticEvidenceRow(r.id);return h?.summary===Buffer.from(r.raw).toString('utf8')?{id:h.id,type:h.type,summary:f.value}:null;
  }
  placementOwner(object,ctx){
    if(!/^[\p{Script=Han}]{1,24}$/u.test(object))return null;
    const probe=tokens(object).map(t=>`body:"${t}"`).join(' AND ');
    const rows=this.#db.prepare(`SELECT m.id,m.raw,EXISTS(SELECT 1 FROM mem_auto_hold h WHERE h.r=m.rowid) held FROM mem_idx JOIN mem m ON m.rowid=mem_idx.rowid JOIN mem_meta a ON a.r=m.rowid JOIN mem_consent_v2 g ON g.r=m.rowid WHERE mem_idx MATCH ? AND m.project=? AND a.state='active' AND a.type IN ('habit','preference') LIMIT 65`).all(`scope:"${this.#scope()}" AND ${probe}`,this.#project);if(rows.length>64)return null;
    const matches=rows.filter(r=>{const f=/^我([\p{Script=Han}]{0,28}?)(?:通常|平时|一般|习惯|总是)(?:把|将)([\p{Script=Han}]{1,24}?)(?:放|收|存)(?:在|到)([\p{Script=Han}]{1,32})[。！!.]?$/u.exec(Buffer.from(r.raw).toString('utf8'));return f&&f[2]===object&&(!ctx||ctx===f[1]);});return matches.length===1&&!matches[0].held?matches[0].id:null;
  }
  instrumentEvidence(q,now){
    if(!q?.valid)return null;
    const probe=tokens(q.activity).map(t=>`body:"${t}"`).join(' AND ');if(!probe)return null;
    const rows=this.#db.prepare(`SELECT m.id,m.summary,m.raw,a.state,a.type,a.expires FROM mem_idx JOIN mem m ON m.rowid=mem_idx.rowid JOIN mem_meta a ON a.r=m.rowid WHERE mem_idx MATCH ? AND ${visibleV2} AND m.project=? AND a.state='active' AND a.type IN ('habit','preference') LIMIT 65`).all(`scope:"${this.#scope()}" AND ${probe}`,this.#project);if(rows.length>64)return null;
    const {conditioned}=require('./value-frame.cjs');let unique=null;
    for(const r of rows){const raw=Buffer.from(r.raw).toString('utf8'),f=conditioned(raw);if(!f||f.activity!==q.activity||f.condition!==q.condition)continue;if(unique||raw!==r.summary||!f.value||r.expires&&r.expires<=now)return null;const end=raw.replace(/[。！!]$/u,'').length,start=end-f.value.length;if(raw.slice(start,end)!==f.value)return null;unique={id:r.id,value:f.value,start,end};}return unique;
  }
  #overflowSafe(hits){
    if(!this.#db.prepare('SELECT 1 FROM mem_reverse_overflow WHERE project=? LIMIT 1').get(this.#project))return hits;
    const {denialKeys,reversePrior,parseValueFrame}=require('./value-frame.cjs');
    const stmt=this.#db.prepare(`SELECT m.raw FROM mem_reverse_overflow o JOIN mem m ON m.rowid=o.r JOIN mem_consent_v2 g ON g.r=o.r JOIN history_permit_v2 h ON h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq') WHERE o.project=? AND m.project=o.project AND o.denial=? LIMIT 9`);
    return hits.map(hit=>{if(!hit.summary||!['habit','preference'].includes(hit.type))return hit;
      for(const key of denialKeys(hit.summary)){const rows=stmt.all(this.#project,key);if(rows.length>8||rows.some(row=>{const f=parseValueFrame(Buffer.from(row.raw).toString('utf8')),p=parseValueFrame(hit.summary);return f?.kind==='reverse'&&(reversePrior(hit.summary,f)||p?.key===f.key&&p.current===f.prior);}))return {...hit,summary:null};}return hit;});
  }
  searchAutomatic(query,limit=12) {
    string(query,'query',1024); integer(limit,1,20);
    const words=tokens(query).slice(0,48), pool=new Map(), cap=24;
    const stmt=this.#db.prepare('SELECT rowid FROM mem_idx WHERE mem_idx MATCH ? ORDER BY rowid DESC LIMIT ?');
    const scope=this.#scope();
    for(const word of words){
      const rows=stmt.all(`scope:"${scope}" AND {summary keywords body}:"${word}"`,cap+1);
      const weight=1/Math.sqrt(Math.max(1,rows.length));
      for(const {rowid} of rows.slice(0,cap))pool.set(rowid,(pool.get(rowid)||0)+weight);
    }
    if(!pool.size)return [];
    const ids=[...pool.keys()].sort((a,b)=>pool.get(b)-pool.get(a)||b-a);
    // Only hydrate the scored prefix, rechecking project ownership on the principal table.
    const shortlist=ids.slice(0,limit*2);
    return this.#automaticRows(shortlist).sort((a,b)=>pool.get(b.rowid)-pool.get(a.rowid)||b.rowid-a.rowid).slice(0,limit).map(({rowid,...hit})=>hit);
  }
  automaticEvidenceRow(id){
    const found=this.#db.prepare(`SELECT m.rowid FROM mem m WHERE m.project=? AND m.id=? AND ${visibleV2} AND EXISTS(SELECT 1 FROM mem_consent_v2 g WHERE g.r=m.rowid)`).get(this.#project,id);
    if(!found)return [];return this.#automaticRows([found.rowid]).map(({rowid,...hit})=>hit);
  }
  #automaticRows(shortlist){
    const sql=`SELECT m.rowid,m.id,CASE WHEN NOT EXISTS(SELECT 1 FROM mem_auto_hold h WHERE h.r=m.rowid) AND NOT EXISTS(SELECT 1 FROM mem_disputed d WHERE d.prior=m.rowid) AND ${unblockedSlot} AND m.summary=substr(CAST(substr(m.raw,1,960) AS TEXT),1,length(m.summary)) THEN m.summary END summary,coalesce(a.type,'note') type,coalesce(a.state,'active') state,coalesce(a.expires,0) expires FROM mem m${shortlist.length>=24?' NOT INDEXED':''} LEFT JOIN mem_meta a ON a.r=m.rowid WHERE ${visibleV2} AND m.project=? AND m.rowid IN (${shortlist.map(()=>'?').join(',')})`;
    return this.#overflowSafe(this.#db.prepare(sql).all(this.#project,...shortlist));
  }
  // Bounded pool of curated rows, not archives, search-only items, or imported notes.
  semanticPool(limit=64) {
    integer(limit,1,256);
    const rows=this.#db.prepare(`SELECT m.rowid FROM mem m JOIN mem_consent_v2 g ON g.r=m.rowid JOIN history_permit_v2 h ON h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq') WHERE m.project=? AND json_extract(m.source,'$.kind')='host-user-quote' AND NOT EXISTS(SELECT 1 FROM mem_search_only q WHERE q.id=m.id) ORDER BY m.rowid DESC LIMIT ?`).all(this.#project,limit);
    if(!rows.length)return [];
    return this.#automaticRows(rows.map(r=>r.rowid)).filter(r=>r.summary&&r.state==='active'&&(!r.expires||r.expires>Date.now())).map(r=>r.id);
  }
  // Experimental local-only admission. There is no runtime configuration for
  // this path; callers still have to verify native sources before ranking.
  semanticHybridPool(query,limit=64) {
    string(query,'query',256); integer(limit,2,64);
    const recent=this.semanticPool(limit), reserve=Math.ceil(limit/2);
    const words=tokens(query).slice(0,48);
    if(!words.length)return recent;
    const prefix=recent.slice(0,reserve), skip=new Set(prefix);
    const scope=this.#scope(), cap=96, scores=new Map();
    const postings=this.#db.prepare('SELECT rowid FROM mem_idx WHERE mem_idx MATCH ? ORDER BY rowid DESC LIMIT ?');
    for(const word of words){
      const found=postings.all(`scope:"${scope}" AND {summary keywords body}:"${word}"`,cap+1);
      const weight=1/Math.sqrt(Math.max(1,found.length));
      for(const {rowid} of found.slice(0,cap))scores.set(rowid,(scores.get(rowid)||0)+weight);
    }
    const order=[...scores.keys()].sort((a,b)=>scores.get(b)-scores.get(a)||b-a);
    const admitted=this.#db.prepare(`SELECT m.rowid FROM mem m JOIN mem_consent_v2 g ON g.r=m.rowid JOIN history_permit_v2 h ON h.project=m.project AND h.sid=json_extract(m.source,'$.sessionId') AND h.seq=json_extract(m.source,'$.seq') WHERE m.project=? AND m.rowid=? AND json_extract(m.source,'$.kind')='host-user-quote' AND NOT EXISTS(SELECT 1 FROM mem_search_only q WHERE q.id=m.id)`);
    const out=[...prefix], now=Date.now(), quota=limit-reserve;
    // Bound verification work even when unqualified postings dominate; report
    // this cutoff in benchmarking rather than treating a miss as absence.
    for(let offset=0;offset<Math.min(order.length,256)&&out.length<prefix.length+quota;offset+=32){
      const rows=order.slice(offset,offset+32).filter(rowid=>admitted.get(this.#project,rowid));
      if(!rows.length)continue;
      const hits=new Map(this.#automaticRows(rows).map(r=>[r.rowid,r]));
      for(const rowid of rows){
        const r=hits.get(rowid);
        if(!r?.summary||r.state!=='active'||(r.expires&&r.expires<=now)||skip.has(r.id))continue;
        skip.add(r.id);out.push(r.id);
        if(out.length>=prefix.length+quota)break;
      }
    }
    // Preserve old behavior when lexical coverage is weak or no rows qualify.
    for(const id of recent){
      if(out.length>=limit)break;
      if(!skip.has(id)){skip.add(id);out.push(id);}
    }
    return out;
  }
  // Check the same connection through the final evidence and consent read.
  preferenceGuard() {
    const version=this.#db.prepare('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version');
    const start=version.get();
    return ()=>{
      if(this.#projectionIdentity){
        try{if(this.everydayIdentity()!==this.#projectionIdentity)return false;}
        catch{return false;}
      }
      const end=version.get();
      return start.local===end.local&&start.external===end.external;
    };
  }
  // The first page is not a uniqueness proof. Count same-position siblings
  // before applying summary holds, expiry or other eligibility checks.
  preferenceAt(concept,sid,seq) {
    if(!this.#validPosition(sid,seq)||this.#sid!==null&&this.#sid!==sid)return [];
    const rows=this.#db.prepare(`SELECT m.id,CASE WHEN NOT EXISTS(SELECT 1 FROM mem_auto_hold h WHERE h.r=m.rowid)
      AND NOT EXISTS(SELECT 1 FROM mem_disputed d WHERE d.prior=m.rowid OR d.revision=m.rowid)
      AND ${unblockedSlot} AND m.summary=substr(CAST(substr(m.raw,1,960) AS TEXT),1,length(m.summary))
      THEN m.summary END summary,a.type,a.expires,a.state
      FROM mem_topic t JOIN mem_visible_v2 m ON t.r=m.rowid JOIN mem_meta a ON a.r=t.r
      WHERE t.project=? AND t.topic=? AND m.project=? AND a.state='active'
        AND json_extract(m.source,'$.sessionId')=? AND json_extract(m.source,'$.seq')=? LIMIT 2`)
      .all(this.#project,concept,this.#project,sid,seq);
    return rows.length===1?this.#overflowSafe(rows):[];
  }
  conceptCandidates(concepts,limit=12) {
    const results=new Map(); integer(limit,1,20);
    for(const c of tags(concepts).slice(0,4))for(const h of this.#db.prepare(`SELECT m.id,CASE WHEN NOT EXISTS(SELECT 1 FROM mem_auto_hold h WHERE h.r=m.rowid) AND NOT EXISTS(SELECT 1 FROM mem_disputed d WHERE d.prior=m.rowid) AND ${unblockedSlot} AND m.summary=substr(CAST(substr(m.raw,1,960) AS TEXT),1,length(m.summary)) THEN m.summary END summary,a.type,a.expires,a.state FROM mem_topic t JOIN mem_visible_v2 m ON t.r=m.rowid JOIN mem_meta a ON a.r=t.r WHERE t.project=? AND t.topic=? AND m.project=? ORDER BY t.r DESC LIMIT ?`).all(this.#project,c,this.#project,limit)) results.set(h.id,{...h});
    return this.#overflowSafe([...results.values()]);
  }
  read(id, offset = 0, limit = 1000) {
    integer(offset,0,Number.MAX_SAFE_INTEGER); integer(limit,1,4000);
    const r = this.#db.prepare(`SELECT (EXISTS(SELECT 1 FROM mem_disputed d WHERE d.prior=m.rowid OR d.revision=m.rowid) OR (a.state='active' AND NOT ${unblockedSlot})) disputed,m.raw,m.summary,m.tags,m.source,coalesce(a.type,'note') type,coalesce(a.state,'active') state,coalesce(a.expires,0) expires FROM mem_visible_v3 m LEFT JOIN mem_meta a ON a.r=m.rowid WHERE m.project=? AND m.id=?`).get(this.#project,string(id,'id',128));
    if (!r) return null;
    const chars = Array.from(Buffer.from(r.raw).toString('utf8'));
    const fact=this.#db.prepare('SELECT f.* FROM mem_fact f JOIN mem_visible_v2 m ON m.rowid=f.r WHERE m.project=? AND m.id=?').get(this.#project,id);
    const evidence=fact?{subject:fact.subject,conditions:JSON.parse(fact.conditions),property:fact.property,value:fact.value}:null;
    const links=this.#db.prepare('SELECT p.id previous,n.id current FROM mem_change c JOIN mem_visible_v2 p ON p.rowid=c.old JOIN mem_visible_v2 n ON n.rowid=c.new WHERE (c.old=? OR c.new=?) AND p.project=? AND n.project=?').all(fact?.r??-1,fact?.r??-1,this.#project,this.#project);
    return {id,...disputeLabel(r.disputed),evidence,links:links.map(x=>({...x})),type:r.type,state:r.state,expires:r.expires,summary:r.summary,keywords:JSON.parse(r.tags),source:JSON.parse(r.source),text:chars.slice(offset,offset+limit).join(''),offset,nextOffset:offset+limit<chars.length?offset+limit:null,total:chars.length};
  }
  correct(id, {summary, keywords}) {
    if (summary === undefined && keywords === undefined) throw new TypeError('No correction supplied');
    return this.#tx(() => {
      const r = this.#db.prepare('SELECT rowid,summary,tags,raw,EXISTS(SELECT 1 FROM mem_search_only q WHERE q.id=mem_visible_v3.id) searchOnly FROM mem_visible_v3 WHERE project=? AND id=?').get(this.#project,string(id,'id',128));
      if (!r) return false;
      const title = summary===undefined?r.summary:label(summary), ks = keywords===undefined?JSON.parse(r.tags):tags(keywords);
      if([title,...ks,Buffer.from(r.raw).toString('utf8')].some(require('./private-policy.cjs').hasPrivateData))throw Object.assign(Error('Private content cannot enter ordinary memory.'),{code:'STM_PRIVACY_BOUNDARY'});
      if(title!==r.summary)this.#db.prepare('INSERT OR IGNORE INTO mem_auto_hold VALUES(?)').run(r.rowid);
      this.#db.prepare('UPDATE mem SET summary=?,tags=? WHERE rowid=?').run(title,JSON.stringify(ks),r.rowid);
      this.#db.prepare('DELETE FROM mem_idx WHERE rowid=?').run(r.rowid);
      this.#index(r.rowid,Buffer.from(r.raw).toString('utf8'),title,ks,r.searchOnly); return true;
    });
  }
  maintainCapture(limit=8){return this.#tx(()=>require('./capture-maintenance.cjs').run(this.#db,this.#project,limit));}
  purgeArchiveSession(sid,preview){
    const result=this.#commitClear(sid,undefined,preview);
    return preview===undefined?result.deleted:result;
  }
  resumeArchiveReplies(){return this.#tx(()=>this.#archive.resume());}
  archiveStatus(){return this.#archive.status();}
  setArchiveEnabled(on){return this.#tx(()=>this.#archive.set(on));}
  archiveImportSelected({epoch,sid,references,since=0}){return this.#tx(()=>{
    const st=this.archiveStatus();if(!st.enabled||st.epoch!==epoch||!this.#validPosition(sid,0)||(this.#sid&&sid!==this.#sid)||!Array.isArray(references))throw Error('Archive import authorization changed.');
    if(!Number.isSafeInteger(since)||since<0)throw Error('Invalid import policy');
    let referenceCount=0;
    for(const r of references){if(r.userTs>since&&!this.#behindFloor(sid,r.userSeq)&&!this.#behindFloor(sid,r.seq))referenceCount+=this.#archive.putReference(sid,r);}
    return {inserted:0,referenceCount,skippedCount:references.length-referenceCount};
  });}
  fileReferenceSources({page=1}={}){return this.#archive.fileReferences({sid:this.#sid??undefined,page},true);}
  fileReferencePage({sid,page=1}={}){if(this.#sid!==null&&sid!==undefined&&sid!==this.#sid)throw Error('Scope');return this.#archive.fileReferences({sid:this.#sid??sid,page});}
  archiveReferences(q){if(this.#sid!==null&&q?.sid!==this.#sid)throw Error('Scope');return this.#archive.references(q);}
  archiveList(q){return this.#archive.list(q);}
  archiveContextPool(exclude){return this.#archive.contextPool(exclude);}
  // Internal only: an effect is licensed by the current, owned archive append.
  // Epoch and domain are rechecked in the same transaction as the write.
  everydayReminder(frame,run){return this.#everyday(frame,run,false);}
  // A native-only command licenses a cancellation, never an archive permit.
  // The host proves the exact live append; the store exposes no other mutation.
  everydayUnarchivedCancellation({sid,seq,at,raw,epoch,zone},run){return this.#tx(()=>{
    const st=this.archiveStatus();
    if(!this.#validPosition(sid,seq)||!Number.isSafeInteger(at)||!st.enabled||st.epoch!==epoch||at<=st.since||sid!==this.#actor)return;
    const policy=require('./auto-policy.cjs');
    const intent=require('./everyday-rules.cjs').unarchivedCancellation(raw);
    if(!intent||policy.historyDirective(raw,'archive')!=='deny')return;
    const p=this.#workspace;
    if(this.#sid!==null?sid!==this.#sid:this.sessionSelected(sid))return;
    if(this.#db.prepare('SELECT 1 FROM shared_source_cut_v1 WHERE workspace=? AND sid=? AND cut>=? UNION ALL SELECT 1 FROM history_gap_v1 WHERE project=? AND sid=? AND ? BETWEEN lo AND hi UNION ALL SELECT 1 FROM history_floor WHERE project=? AND sid=? AND seq>=? LIMIT 1').get(p,sid,seq,p,sid,seq,p,sid,seq))return;
    if(!this.#db.prepare('SELECT 1 FROM history_denied WHERE project=? AND sid=? AND seq=?').get(p,sid,seq))return;
    const {resolveLocalDate,resolveWeekdayDate}=require('./everyday-reminder.cjs');
    const today=resolveLocalDate(at,zone),date=resolveWeekdayDate(at,zone,intent.cancelWeekday,0);
    if(!today||!date||date<today)return;
    const store=new (require('./everyday-store.cjs').EverydayStore)(this.#db,this.#project);
    const options=store.pending(date,zone,2).map(row=>{
      const a=this.archiveModelSource(row.source);
      return {row,proof:a?.role==='user'&&a.ts<at&&!this.#behindFloor(a.sid,a.seq)?a:null};
    });
    if(options.length!==1||!options[0].proof)return;
    return run({options,cancel:()=>store.cancel(options[0].row.source,'business-cancel:v1')});
  });}
  everydayAttendance(frame,run){return this.#everyday(frame,run,true);}
  #everyday({sid,seq,at,raw,epoch},run,attendance){return this.#tx(()=>{
    const st=this.archiveStatus();
    if(!st.enabled||st.epoch!==epoch||at<=st.since||sid!==this.#actor||this.#behindFloor(sid,seq))return undefined;
    const row=this.#db.prepare("SELECT id FROM archive WHERE project=? AND sid=? AND seq=? AND userSeq=seq AND role='user' AND ts=? AND text=?").get(this.#project,sid,seq,at,raw);
    if(!row||require('./auto-policy.cjs').historyDirective(raw,'archive')!=='allow')return undefined;
    const get=id=>{const a=this.archiveModelSource(id);return a?.role==='user'&&!this.#behindFloor(a.sid,a.seq)?a:null;};
    const Adapter=attendance?require('./everyday-attendance-store.cjs').AttendanceStore:require('./everyday-store.cjs').EverydayStore;
    const store=new Adapter(this.#db,this.#project);
    const pending=new (require('./everyday-clarification-store.cjs').ClarificationStore)(this.#db,this.#project,attendance?'attendance':'reminder');
    return run({store,source:row.id,get,pending});
  });}
  
  // Permits cover unindexed denials, too. A digest authenticates an append,
  // not its meaning. Never project from a partial window or from summaries.
  // Full-scan reference for the synthetic harness only. Never page a filtered
  // set of grants: a stale grant can hide the only counterexample. Separate
  // count and terminal checks also reject a short or skipped cursor traversal.
  *#projectionPages(sql,alias,params,stable){
    const expected=this.#db.prepare(`SELECT count(*) AS n FROM (${sql})`).get(...params).n;
    const keys=`${alias}.sid,${alias}.seq`;
    const first=this.#db.prepare(`${sql} ORDER BY ${keys} LIMIT 128`);
    const next=this.#db.prepare(`${sql} AND (${keys})>(?,?) ORDER BY ${keys} LIMIT 128`);
    let cursor,seen=0;
    for(;;){
      if(!stable())break;
      const page=cursor?next.all(...params,cursor.sid,cursor.seq):first.all(...params);
      seen+=page.length;
      if(!stable()||page.length>128||seen>expected)break;
      // SQLite BINARY orders UTF-8 bytes, not JS UTF-16 code units.
      for(const row of page){
        if(!row||!this.#validPosition(row.sid,row.seq)||cursor&&
           (cursor.sid===row.sid?cursor.seq>=row.seq:Buffer.compare(Buffer.from(cursor.sid),Buffer.from(row.sid))>=0)){
          yield null;return;
        }
        cursor=row;
        yield row;
      }
      if(page.length<128){
        if(seen===expected&&stable())return;
        break;
      }
    }
    yield null; // for..of ignores the generator's terminal return value.
  }
  preferenceProjection(topic,now,resolve){
    const unknown={state:'unknown'};
    // Detect a write through this connection (including resolver re-entry)
    // or a commit by a second connection while collecting the evidence.
    const stable=this.preferenceGuard();
    const paged=!!this.#projectionIdentity;
    const permitSql=`SELECT h.sid,h.seq,h.digest,a.id FROM history_permit_v2 h
      LEFT JOIN archive a ON a.project=h.project AND a.sid=h.sid AND a.seq=h.seq
      WHERE h.project=?`;
    const permits=paged?this.#projectionPages(permitSql,'h',[this.#project],stable):
      this.#db.prepare(permitSql+' ORDER BY h.sid,h.seq LIMIT 513').all(this.#project);
    if(!paged&&permits.length>512)return unknown;
    // Never read an unpermitted archive body. An archive-only event is
    // ignorable only with proof it was not a source (e.g. another speaker).
    // Older stores can still prove this from an exact live native append.
    const exclusion=this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archive_non_source_v1'").get()?
      this.#db.prepare('SELECT 1 FROM archive_non_source_v1 WHERE id=? AND digest=?'):null;
    const extraSql=`SELECT a.id,a.sid,a.seq,a.digest,a.ts FROM archive a WHERE a.project=? AND a.role='user'
      AND NOT EXISTS(SELECT 1 FROM history_stop_v1 s WHERE s.workspace=? AND s.sid=a.sid AND s.seq=a.userSeq)
      AND NOT EXISTS(SELECT 1 FROM history_permit_v2 h WHERE h.project=a.project
         AND h.sid=a.sid AND h.seq=a.seq)`;
    const extra=paged?this.#projectionPages(extraSql,'a',[this.#project,this.#workspace],stable):
      this.#db.prepare(extraSql+' LIMIT ?').all(this.#project,this.#workspace,513-permits.length);
    if(!paged&&extra.length+permits.length>512)return unknown;
    const rows=[],enabled=this.archiveStatus().enabled;
    let remaining=512*1024;
    for(const entry of extra){
      if(!entry)return unknown;
      const {id,sid,seq,digest,ts}=entry;
      if(!enabled||!this.#validPosition(sid,seq)||this.#behindFloor(sid,seq))return unknown;
      if(paged){
        if(!exclusion?.get(id,digest))return unknown;
        continue; // Never fetch unpermitted text for the paged reference.
      }
      const native=resolve?.(sid,seq);
      if(native==null&&exclusion?.get(id,digest))continue;
      if(typeof native?.text!=='string'||(remaining-=native.text.length)<0||native.time!==ts||
          createHash('sha256').update(native.text).digest('hex')!==digest||
          require('./auto-policy.cjs').historyDirective(native.text)!=='deny')return unknown;
    }
    // A stale grant may hide a denial. Abort the entire projection rather than
    // filtering the row out, and check both scopes before resolving any text.
    const permitted=this.#db.prepare(`SELECT 1 FROM history_permit_v2 p WHERE p.project=$project AND p.sid=$sid
      AND p.seq=$seq AND p.digest=$digest AND ${this.#historyPermitFilter(paged,paged)}`);
    let previous;
    for(const entry of permits){
      if(!entry)return unknown;
      const {sid,seq,digest,id}=entry;
      if(!this.#validPosition(sid,seq)||this.#sid!==null&&sid!==this.#sid||
         !permitted.get({...this.#historyParams(sid),$seq:seq,$digest:digest}))return unknown;
      const native=resolve?.(sid,seq);
      if(native===false)return unknown; // loaded, but invalid: do not fall back
      if(paged&&native!==null&&(!native||!Object.hasOwn(native,'messageId')))return unknown;
      // The registered host supplies an envelope, not merely matching text.
      // Do not consult the archive to repair a failed live identity check.
      if(native&&Object.hasOwn(native,'messageId')&&!this.matchesNativeHistory(sid,seq,native.text,native.messageId,native.time))return unknown;
      const saved=id&&enabled?this.archiveModelSource(id):null;
      if(id&&enabled&&(!saved||saved.role!=='user'||saved.userSeq!==seq||saved.digest!==digest||
          (native&&(saved.text!==native.text||saved.ts!==native.time))))return unknown;
      const text=native?.text??saved?.text,time=native?.time??saved?.ts;
      if(typeof text!=='string'||(remaining-=text.length)<0||!this.historyAllowed(sid,seq,text)||
          !Number.isSafeInteger(time)||time<0||time>now)return unknown;
      if(previous?.sid===sid&&previous.time>time)return unknown;
      previous={sid,time};
      if(text.includes(topic))rows.push({sid,seq,text,time});
    }
    if(!stable())return unknown;
    const result=require('./preference-projection.cjs').project(topic,rows,now);
    // Reject changes during computation; not an atomic handoff to the caller.
    return paged&&!stable()?unknown:result;
  }
  archiveSource(id){return this.#archive.source(id);}
  archiveModelSource(id){return this.#archive.source(id,true);}
  archiveModelHeld(id){return this.#archive.held(id);}
  archiveVeto({sid,seq,text,ts}){
    if(!this.#validPosition(sid,seq)||require('./auto-policy.cjs').historyDirective(text,'archive')==='allow')return false;
    return this.#tx(()=>{if(this.#db.prepare('SELECT 1 FROM history_denied WHERE project=? AND sid=? AND seq=?').get(this.#project,sid,seq))return false;
      this.#denyEvent(sid,seq,ts);return true;});
  }
  archiveTurn(t,{detail=false}={}){return this.#tx(()=>{
    const skipped=()=>detail?{count:0,user:'policy',assistant:t.assistant?'policy':'not_attempted'}:0;
    if(t.user&&typeof t.user.text==='string'&&require('./auto-policy.cjs').historyDirective(t.user.text,'archive')!=='allow'){
      this.archiveVeto({sid:t.sid,...t.user});return skipped();
    }if(t.user&&this.#validPosition(t.sid,t.user.seq)&&this.#behindFloor(t.sid,t.user.seq))return skipped();
    return this.#archive.turn(t,undefined,detail);
  });}
  wipeProject(){return this.#tx(()=>{
    // Keep only non-content fences. Removing a grant alone would permit a
    // delayed handler to mint it again from the still-existing native log.
    this.#db.prepare(`INSERT INTO history_floor(project,sid,seq) SELECT project,sid,max(seq) FROM (
      SELECT project,sid,seq FROM history_permit_v2 WHERE project=? UNION ALL SELECT project,sid,seq FROM archive WHERE project=? UNION ALL SELECT project,sid,seq FROM import_reference_v1 WHERE project=?
      ) GROUP BY project,sid ON CONFLICT(project,sid) DO UPDATE SET seq=max(history_floor.seq,excluded.seq)`).run(this.#project,this.#project,this.#project);
    for(const r of this.#db.prepare('SELECT id FROM mem WHERE project=?').all(this.#project))this.forget(r.id);
    for(const table of ['archive','import_reference_v1','archive_setting','history_resolved','history_permit_v2','organize_event_v1','organize_dirty_v1'])this.#db.prepare(`DELETE FROM ${table} WHERE project=?`).run(this.#project);
    this.#archive.guard();this.#archive.set(false);return true;
  });}
  forget(id) {
    return this.#tx(() => {
      if(typeof id==='string'&&id.startsWith('arc-')){
        const r=this.archiveSource(id);if(!r)return false;
        if(r.role==='assistant'){this.#archive.fence(r.sid,r.userSeq);return true;}
        const related=this.#db.prepare("SELECT id FROM mem WHERE project=? AND json_extract(source,'$.kind')='host-user-quote' AND json_extract(source,'$.sessionId')=? AND json_extract(source,'$.seq')=?").all(this.#project,r.sid,r.seq);
        for(const m of related)this.forget(m.id);
        this.#denyEvent(r.sid,r.seq,r.ts);return true;
      }
      const r = this.#db.prepare('DELETE FROM mem WHERE project=? AND id=? RETURNING rowid,source').get(this.#project,string(id,'id',128));
      if (!r) return false;
      this.#db.prepare('DELETE FROM mem_search_only WHERE id=?').run(id);
      const p=JSON.parse(r.source);
      if(p.kind==='host-user-quote' && this.#validPosition(p.sessionId,p.seq)) this.#denyEvent(p.sessionId,p.seq);
      else this.#archive.guard(); // No source position to bound possible assistant quotations.
      this.#db.prepare('DELETE FROM mem_idx WHERE rowid=?').run(r.rowid);
      this.#db.prepare('DELETE FROM mem_topic WHERE r=?').run(r.rowid);
      this.#db.prepare('DELETE FROM mem_change WHERE old=? OR new=?').run(r.rowid,r.rowid);
      this.#db.prepare('DELETE FROM mem_consent_v2 WHERE r=?').run(r.rowid);
      this.#db.prepare('DELETE FROM mem_auto_hold WHERE r=?').run(r.rowid);
      this.#db.prepare('DELETE FROM mem_disputed WHERE prior=? OR revision=?').run(r.rowid,r.rowid);
      this.#db.prepare('DELETE FROM mem_fact WHERE r=?').run(r.rowid);
      this.#db.prepare('DELETE FROM mem_meta WHERE r=?').run(r.rowid);return true;
    });
  }
  historyLiteralTarget(raw){
    const digest=createHash('sha256').update(raw).digest('hex');
    const hits=this.#db.prepare('SELECT sid,seq FROM history_permit_v2 WHERE project=? AND digest=? LIMIT 2').all(this.#project,digest);
    if(hits.length>1)return {status:'ambiguous',deleted:false};
    if(!hits.length)return null;
    const {sid,seq}=hits[0];
    const linked=this.#db.prepare(`SELECT id,raw,source,rowid FROM mem WHERE project=? AND json_extract(source,'$.sessionId')=? AND json_extract(source,'$.seq')=? LIMIT 2`).all(this.#project,sid,seq);
    let linkedId=null;
    if(linked.length){
      if(!raw.startsWith('请记住：'))return null; // preserve existing exact-body deletion policy
      if(linked.length!==1)return {deleted:false,status:'ambiguous'};
      const row=linked[0],p=JSON.parse(row.source),body=raw.slice(4);
      if(!body||p.kind!=='host-user-quote'||p.block!==0||p.utf16Offset!==4||p.utf16Length!==body.length||!Buffer.from(row.raw).equals(Buffer.from(body))||!this.#db.prepare('SELECT 1 FROM mem_consent_v2 WHERE r=?').get(row.rowid)||!this.historyAllowed(sid,seq,raw))return {deleted:false,status:'unavailable'};
      if(this.#db.prepare('SELECT 1 FROM mem WHERE project=? AND raw=? AND id<>? LIMIT 1').get(this.#project,Buffer.from(body),row.id)||this.#db.prepare('SELECT 1 FROM archive WHERE project=? AND role=? AND digest=? LIMIT 1').get(this.#project,'user',createHash('sha256').update(body).digest('hex')))return {deleted:false,status:'ambiguous'};
      linkedId=row.id;
    }
    if(this.#db.prepare('SELECT 1 FROM mem WHERE project=? AND raw=?').get(this.#project,Buffer.from(raw))||this.#db.prepare('SELECT 1 FROM archive WHERE project=? AND digest=? AND NOT(sid=? AND seq=?) LIMIT 1').get(this.#project,digest,sid,seq))return {status:'ambiguous',deleted:false};
    const a=this.#db.prepare('SELECT id,userSeq,role,text,digest,ts FROM archive WHERE project=? AND sid=? AND seq=?').get(this.#project,sid,seq);
    if(a&&(a.userSeq!==seq||a.role!=='user'||a.digest!==digest))return {status:'unavailable',deleted:false};
    return {sid,seq,archiveId:a?.id??null,archiveTime:a?.ts??null,...(linkedId?{linkedId}:{})};
  }
  revokeVerifiedLiteral(raw,sid,seq,archiveId,archiveTime,linkedId){return this.#tx(()=>{const again=this.historyLiteralTarget(raw);if(again?.sid!==sid||again?.seq!==seq||again.archiveId!==archiveId||again.archiveTime!==archiveTime||again.linkedId!==linkedId||!this.historyAllowed(sid,seq,raw))return {deleted:false,status:'unavailable'};if(linkedId&&!this.forget(linkedId))throw Error('stale verified target');this.#denyEvent(sid,seq,archiveTime??Date.now());return {deleted:true,status:'deleted'};});}
  forgetConsoleLiteral(raw,sid,seq){return this.#tx(()=>{const found=require('./literal.cjs').resolve(this.#db,this.#project,{literal:raw});if(!found.id)return found;const r=this.read(found.id,0,1);if(r?.source?.sessionId!==sid||r.source.seq!==seq)return {deleted:false,status:'unavailable'};return {deleted:this.forget(found.id),status:'deleted'};});}
  forgetRequested(raw){const rules=require('./curated-forget.cjs'),t=rules.request(raw);if(!t)return {deleted:false,status:'not_requested'};return this.#tx(()=>{const found=t.id?t:rules.resolve(this.#db,this.#project,t);if(!found.id)return found;const deleted=this.forget(found.id);return {deleted,status:deleted?'deleted':'not_found'};});}
  close() { this.#db.close(); }
}
module.exports = {Store};
