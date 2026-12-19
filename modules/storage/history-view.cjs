'use strict';
const { DatabaseSync } = require('node:sqlite');
const { assertWorkspaceFormat } = require('./workspace-format.cjs');
const { createHash } = require('node:crypto');
const { string, integer, canonical, sessionProject, unblockedSlot, nativeHistoryMatch, fileIdentity } = require('./primitives.cjs');

// Omitted last = offline purge through the latest archive/reference. Console
// clears also forget the selected project's memories, even beyond that cut.
function planClear(db,workspace,project,sid,last){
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
function readHistoryFile(file,workspace,sid,globalIsolation,read){
  string(workspace,'workspace',4096);string(sid,'session',512);
  if(typeof globalIsolation!=='boolean'||typeof read!=='function')throw TypeError('Invalid history scope');
  const identity=fileIdentity(file);
  const db=new DatabaseSync(file,{readOnly:true});
  let active=true;
  try{
    const version=()=>db.prepare('PRAGMA data_version').get().data_version;
    const before=version();
    db.exec('BEGIN');
    assertWorkspaceFormat(db);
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
    const policy=require('../../auto-policy.cjs');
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
    if(version()!==before||fileIdentity(file)!==identity)throw Error('History database changed');
    // A clock change or natural expiry does not advance SQLite's data_version.
    if(validFrom!==null){
      const now=Date.now();
      if(!(now>=validFrom&&now<validUntil))throw Error('Curated validity changed');
    }
    return result;
  }finally{active=false;db.close();}
}

module.exports = { planClear, readHistoryFile };
