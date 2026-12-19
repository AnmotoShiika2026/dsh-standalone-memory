'use strict';
const { createHash } = require('node:crypto');

// Full-scan reference for the synthetic harness only. Never page a filtered
// set of grants: a stale grant can hide the only counterexample. Separate
// count and terminal checks also reject a short or skipped cursor traversal.
function* projectionPages(db, validPosition, sql,alias,params,stable){
  const expected=db.prepare(`SELECT count(*) AS n FROM (${sql})`).get(...params).n;
  const keys=`${alias}.sid,${alias}.seq`;
  const first=db.prepare(`${sql} ORDER BY ${keys} LIMIT 128`);
  const next=db.prepare(`${sql} AND (${keys})>(?,?) ORDER BY ${keys} LIMIT 128`);
  let cursor,seen=0;
  for(;;){
    if(!stable())break;
    const page=cursor?next.all(...params,cursor.sid,cursor.seq):first.all(...params);
    seen+=page.length;
    if(!stable()||page.length>128||seen>expected)break;
    // SQLite BINARY orders UTF-8 bytes, not JS UTF-16 code units.
    for(const row of page){
      if(!row||!validPosition(row.sid,row.seq)||cursor&&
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

// Permits cover unindexed denials, too. A digest authenticates an append,
// not its meaning. Never project from a partial window or from summaries.
function projectPreference(scope, topic, now, resolve) {
  const { db, project, workspace, sessionId, paged, validPosition } = scope;
  const unknown={state:'unknown'};
  // Detect a write through this connection (including resolver re-entry)
  // or a commit by a second connection while collecting the evidence.
  const stable=scope.preferenceGuard();
  const permitSql=`SELECT h.sid,h.seq,h.digest,a.id FROM history_permit_v2 h
    LEFT JOIN archive a ON a.project=h.project AND a.sid=h.sid AND a.seq=h.seq
    WHERE h.project=?`;
  const permits=paged?projectionPages(db, validPosition, permitSql,'h',[project],stable):
    db.prepare(permitSql+' ORDER BY h.sid,h.seq LIMIT 513').all(project);
  if(!paged&&permits.length>512)return unknown;
  // Never read an unpermitted archive body. An archive-only event is
  // ignorable only with proof it was not a source (e.g. another speaker).
  // Older stores can still prove this from an exact live native append.
  const exclusion=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archive_non_source_v1'").get()?
    db.prepare('SELECT 1 FROM archive_non_source_v1 WHERE id=? AND digest=?'):null;
  const extraSql=`SELECT a.id,a.sid,a.seq,a.digest,a.ts FROM archive a WHERE a.project=? AND a.role='user'
    AND NOT EXISTS(SELECT 1 FROM history_stop_v1 s WHERE s.workspace=? AND s.sid=a.sid AND s.seq=a.userSeq)
    AND NOT EXISTS(SELECT 1 FROM history_permit_v2 h WHERE h.project=a.project
       AND h.sid=a.sid AND h.seq=a.seq)`;
  const extra=paged?projectionPages(db, validPosition, extraSql,'a',[project,workspace],stable):
    db.prepare(extraSql+' LIMIT ?').all(project,workspace,513-permits.length);
  if(!paged&&extra.length+permits.length>512)return unknown;
  const rows=[],enabled=scope.archiveStatus().enabled;
  let remaining=512*1024;
  for(const entry of extra){
    if(!entry)return unknown;
    const {id,sid,seq,digest,ts}=entry;
    if(!enabled||!validPosition(sid,seq)||scope.behindFloor(sid,seq))return unknown;
    if(paged){
      if(!exclusion?.get(id,digest))return unknown;
      continue; // Never fetch unpermitted text for the paged reference.
    }
    const native=resolve?.(sid,seq);
    if(native==null&&exclusion?.get(id,digest))continue;
    if(typeof native?.text!=='string'||(remaining-=native.text.length)<0||native.time!==ts||
        createHash('sha256').update(native.text).digest('hex')!==digest||
        require('../../auto-policy.cjs').historyDirective(native.text)!=='deny')return unknown;
  }
  // A stale grant may hide a denial. Abort the entire projection rather than
  // filtering the row out, and check both scopes before resolving any text.
  const permitted=db.prepare(`SELECT 1 FROM history_permit_v2 p WHERE p.project=$project AND p.sid=$sid
    AND p.seq=$seq AND p.digest=$digest AND ${scope.historyPermitFilter(paged,paged)}`);
  let previous;
  for(const entry of permits){
    if(!entry)return unknown;
    const {sid,seq,digest,id}=entry;
    if(!validPosition(sid,seq)||sessionId!==null&&sid!==sessionId||
       !permitted.get({...scope.historyParams(sid),$seq:seq,$digest:digest}))return unknown;
    const native=resolve?.(sid,seq);
    if(native===false)return unknown; // loaded, but invalid: do not fall back
    if(paged&&native!==null&&(!native||!Object.hasOwn(native,'messageId')))return unknown;
    // The registered host supplies an envelope, not merely matching text.
    // Do not consult the archive to repair a failed live identity check.
    if(native&&Object.hasOwn(native,'messageId')&&!scope.matchesNativeHistory(sid,seq,native.text,native.messageId,native.time))return unknown;
    const saved=id&&enabled?scope.archiveModelSource(id):null;
    if(id&&enabled&&(!saved||saved.role!=='user'||saved.userSeq!==seq||saved.digest!==digest||
        (native&&(saved.text!==native.text||saved.ts!==native.time))))return unknown;
    const text=native?.text??saved?.text,time=native?.time??saved?.ts;
    if(typeof text!=='string'||(remaining-=text.length)<0||!scope.historyAllowed(sid,seq,text)||
        !Number.isSafeInteger(time)||time<0||time>now)return unknown;
    if(previous?.sid===sid&&previous.time>time)return unknown;
    previous={sid,time};
    if(text.includes(topic))rows.push({sid,seq,text,time});
  }
  if(!stable())return unknown;
  const result=require('../recall/preference-projection.cjs').project(topic,rows,now);
  // Reject changes during computation; not an atomic handoff to the caller.
  return paged&&!stable()?unknown:result;
}

module.exports = { projectPreference };
