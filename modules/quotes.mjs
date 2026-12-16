import {nativeUserText,nativeUserAppend} from '../native-user.mjs';
import fs from 'node:fs';
import path from 'node:path';
import policy from '../auto-policy.cjs';
import {loadedSession} from '../host-adapter.mjs';

// A caller may propose an exact quote, never a trusted project, session, event or source.
export function sourceFor(session, quote) {
  let match;
  for(let seq=session.seq-1;seq>=Math.max(0,session.seq-512);seq--){
    if(!session.isOwnSeq(seq)) break;
    const e=session.eventAt(seq);
    if(!nativeUserAppend(e)||e.seq!==seq) continue;
    const raw=nativeUserText(e.data);if(raw===null)continue;
    const offset=raw.indexOf(quote);
    if(offset<0) continue;
    if(policy.historyDirective(raw)!=='allow') throw Object.assign(Error('This source message cannot be stored.'),{code:'STM_PRIVACY_BOUNDARY'});
    if(match||raw.indexOf(quote,offset+1)>=0) throw Error('Ambiguous quotation. Provide a longer unique excerpt.');
    match={text:raw.slice(offset,offset+quote.length),source:{kind:'host-user-quote',sessionId:session.id,seq:e.seq,block:0,utf16Offset:offset,utf16Length:quote.length}};
  }
  if(!match) throw Error('No matching plain user message in recent own session events. Do not paraphrase or invent a source.');
  return match;
}
// Compare the saved quotation with an owned native event, never a derived summary.
export function verifySource(ctx,db,row,current){
  if(!row)return null;
  let status='unavailable';
  try{
    const p=row.source,s=p.sessionId===current.id?current:loadedSession(ctx,p.sessionId);
    if(s && s.id===p.sessionId && path.isAbsolute(s.header.cwd) && fs.realpathSync.native(s.header.cwd)===fs.realpathSync.native(current.header.cwd) && s.isOwnSeq(p.seq)){
      const e=s.eventAt(p.seq), raw=nativeUserAppend(e)?nativeUserText(e.data):null;
      if(e){status='mismatch';
        if(e.seq===p.seq && raw!==null && p.block===0 && Number.isSafeInteger(p.utf16Offset) && p.utf16Offset>=0 && Number.isSafeInteger(p.utf16Length) && p.utf16Length>0 && p.utf16Offset+p.utf16Length<=raw.length){
          let saved='',offset=0;do{const page=db.read(row.id,offset,4000);saved+=page.text;offset=page.nextOffset;}while(offset!==null);
          if(saved===raw.slice(p.utf16Offset,p.utf16Offset+p.utf16Length))status='verified';
        }
      }
    }
  }catch{/* Source not accessible; retain the stored quote, not a verification claim. */}
  return {...row,sourceStatus:status};
}
// Verified means the native text matched, not that an action happened outside the chat.
export function describeClaim(r){return r?.type==='utterance'?{...r,summary:'发言引文：'+r.summary,claimStatus:'not_established',meaning:'用户曾发过此句；仅为发言证据，不证明现实经历、当前物品位置或长期习惯。'}:r;}

// Both manual entry points must prove that no later withdrawal remains unresolved.
export function saveBoundary(session, db, seq) {
  const end = session.seq;
  const event = session.eventAt(seq);
  if (!Number.isSafeInteger(end) || seq >= end || !session.isOwnSeq(seq) || event?.seq !== seq ||
      !nativeUserAppend(event) || nativeUserText(event.data) === null) return 'unverified_source';
  for (let n = seq + 1; n < end; n++) {
    const later = session.eventAt(n);
    if (!session.isOwnSeq(n) || later?.seq !== n) return 'unverified_source';
    if (later.type !== 'user/message' || later.data?.source?.kind !== 'user') continue;
    const raw = nativeUserText(later.data);
    if (raw === null || !nativeUserAppend(later) ||
        (policy.historyDirective(raw) === 'retract' && !db.resolvedWithdrawal(session.id, n, raw))) {
      return 'privacy_boundary';
    }
  }
  return session.seq === end ? null : 'unverified_source';
}
