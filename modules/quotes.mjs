import {nativeUserText,nativeUserAppend,eventEnvelope} from './host/native-user.mjs';
import fs from 'node:fs';
import path from 'node:path';
import policy from '../auto-policy.cjs';
import {loadedSession,readSessionView} from './host/host-adapter.mjs';

// A caller may propose an exact quote, never a trusted project, session, event or source.
function locate(session, quote) {
  const view = readSessionView(session), end = session.seq;
  if (!Number.isSafeInteger(end) || end < 0) throw Error('Invalid session length');
  let match;
  for(let seq=end-1;seq>=Math.max(0,end-512);seq--){
    if(!view.isOwnSeq(seq)) break;
    const e=view.eventAt(seq);
    if(!nativeUserAppend(e)||e.seq!==seq) continue;
    const raw=nativeUserText(e.data);if(raw===null)continue;
    const offset=raw.indexOf(quote);
    if(offset<0) continue;
    if(policy.historyDirective(raw)!=='allow') throw Object.assign(Error('This source message cannot be stored.'),{code:'STM_PRIVACY_BOUNDARY'});
    if(match||raw.indexOf(quote,offset+1)>=0) throw Error('Ambiguous quotation. Provide a longer unique excerpt.');
    match={end, original:raw, id:e.data.id, time:e.time, quote:{text:raw.slice(offset,offset+quote.length),source:{kind:'host-user-quote',sessionId:session.id,seq:e.seq,block:0,utf16Offset:offset,utf16Length:quote.length}}};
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
    if(s && s.id===p.sessionId && path.isAbsolute(s.header.cwd) && fs.realpathSync.native(s.header.cwd)===fs.realpathSync.native(current.header.cwd)){
      const view = readSessionView(s), e=view.isOwnSeq(p.seq)?view.eventAt(p.seq):null, raw=nativeUserAppend(e)?nativeUserText(e.data):null;
      if(e){status='mismatch';
        if(raw!==null && e.seq===p.seq && p.block===0 && Number.isSafeInteger(p.utf16Offset) && p.utf16Offset>=0 && Number.isSafeInteger(p.utf16Length) && p.utf16Length>0 && p.utf16Offset+p.utf16Length<=raw.length){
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

// Hold primitive evidence only for this operation. Never spread the full message
// or transient host identity into the public quote, database or tool output.
function stillOwned(session, view, match) {
  const {source} = match.quote;
  if (!view.isOwnSeq(source.seq)) return false;
  const event = view.eventAt(source.seq);
  return nativeUserAppend(event) && event.seq === source.seq && event.time === match.time &&
    nativeUserText(event.data) === match.original && event.data.id === match.id &&
    session.id === source.sessionId && session.seq === match.end;
}

export function sourceFor(session, text, whole = false) {
  const match = locate(session, text);
  if (whole && match.original !== text) return null;
  if (!stillOwned(session, readSessionView(session), match)) throw Error('Unverified quotation');
  return match.quote;
}

// Both manual entry points must prove that no later withdrawal remains unresolved.
export function saveBoundary(session, db, text) {
  const match = locate(session, text), view = readSessionView(session);
  const denied = {error:'unverified_source'};
  for (let n = match.quote.source.seq + 1; n < match.end; n++) {
    if (!view.isOwnSeq(n)) return denied;
    const later = view.eventAt(n);
    if (!eventEnvelope(later) || later.seq !== n || typeof later.type !== 'string') return denied;
    if (later.type !== 'user/message') continue;
    const kind = later.data.source?.kind;
    if (typeof kind !== 'string' || !kind) return denied;
    if (kind !== 'user') continue;
    const raw = nativeUserText(later.data);
    if (raw === null || !nativeUserAppend(later) ||
        (policy.historyDirective(raw) === 'retract' && !db.resolvedWithdrawal(session.id, n, raw))) {
      return {error:'privacy_boundary'};
    }
  }
  return stillOwned(session, view, match) ? {quote:match.quote, original:match.original} : denied;
}
