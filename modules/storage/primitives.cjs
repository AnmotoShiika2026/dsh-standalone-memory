'use strict';
const { createHash } = require('node:crypto');

function string(v, name, max, allowEmpty = false) {
  if (typeof v !== 'string' || (!allowEmpty && !v.trim()) || v.length > max || !v.isWellFormed()) throw new TypeError(`Invalid ${name}`);
  return v;
}
function integer(v, min, max) {
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new RangeError(`Expected integer ${min}..${max}`);
  return v;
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
function fileIdentity(file){
  const stat=require('node:fs').statSync(file,{bigint:true});
  if(!stat.isFile()||!stat.ino)throw Error('No stable database identity');
  return createHash('sha256').update([stat.dev,stat.ino,stat.birthtimeNs].join(':')).digest('hex');
}

module.exports = {
  string, integer, canonical, visibleV2, unblockedSlot, sessionProject,
  historyFingerprint, nativeHistoryMatch, fileIdentity,
};
