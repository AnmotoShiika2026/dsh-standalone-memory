import policy from './auto-policy.cjs';
import forgetRules from './curated-forget.cjs';
// Claim tracking and the native-user write listener, extracted from auto-host.
// Both capture and recall read `claims`, so this registration is installed even
// when capture is disabled; turn boundaries and expiry stay on one lifecycle.
export function registerAutomaticCapture(ctx,useDB,{capture,getTimeZone,isManagement,quoteTrial,episodeTrial,claims,sessionOf,eligible,warn,userText,ancillaryAppend}){
 const boundaries=new WeakMap();
 ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
   const s=sessionOf(agent),text=userText(message);if(!eligible(s)||!text||isManagement(text))return;
   const boundary=boundaries.get(s);
   if(!Number.isSafeInteger(turn)||turn<0)return;
   if(boundary&&(boundary.closed?turn<=boundary.turn:turn!==boundary.turn))return;
   let f=claims.get(s);if(!f||f.turn!==turn)claims.set(s,f={turn,items:new Map()});
   // Keep consumed IDs (not their text) until turn end. A late claim must
   // neither rearm an append nor make a multi-message turn look singular.
   if(f.items.has(message.id)){
     if(f.items.get(message.id)!==text)f.items.set(message.id,null);
     return;
   }
   if(f.items.size)f.multi=true;
   if(f.items.size<64)f.items.set(message.id,text);
 });
 ctx.on('session/event',(s,e)=>{
   // Claims may arrive before or after start. A replayed boundary must not
   // displace this turn, or reopen a turn whose pending claims expired.
   if(e.type==='turn/start'||e.type==='turn/end'){
     const turn=e.data?.turn,closed=e.type==='turn/end',prior=boundaries.get(s);
     if(!Number.isSafeInteger(turn)||turn<0){claims.delete(s);return;}
     if(prior&&(turn<prior.turn||(turn===prior.turn&&prior.closed)))return;
     boundaries.set(s,{turn,closed});
     if(closed||claims.get(s)?.turn!==turn)claims.delete(s);
   }
   // Only after an own turn ends; never read a historical message or call a model.
   if(capture&&eligible(s)&&e.type==='turn/end'&&s.isOwnSeq(e.seq)){
     try{useDB(s,false,db=>db.maintainCapture(8));}catch{warn('maintenance');}return;
   }
   if(!eligible(s)||e.type!=='user/message'||e.surfaceOp!=='append'||e.sourceEventSeqs!==undefined||!s.isOwnSeq(e.seq))return;
   const raw=userText(e.data),map=claims.get(s)?.items;if(!raw||map?.get(e.data.id)!==raw)return;
   map.set(e.data.id,null);
   try{
     const own=s.eventAt?.(e.seq);
     if(sessionOf(s)!==s||s.header?.id!==s.id||s.header?.isSeeded||s.inheritedEventCount!==0||
        e.seq!==s.seq-1||own?.seq!==e.seq||own.type!=='user/message'||own.surfaceOp!=='append'||
        own.sourceEventSeqs!==undefined||own.data?.id!==e.data.id||userText(own.data)!==raw||
        !Number.isSafeInteger(own.time)||own.time!==e.time)return;
     const d=policy.historyDirective(raw);
     if(forgetRules.request(raw)){useDB(s,true,db=>db.archiveVeto({sid:s.id,seq:e.seq,ts:e.time,text:raw}));return;}
     if(policy.stopPlacement(raw)){
       if(claims.get(s)?.multi)return;
       // Unlike an explicit last-user-message withdrawal, a suggestion may
       // be the assistant's. Never jump over speech, tools or unknown events.
       const turn=claims.get(s)?.turn,limit=Math.max(0,e.seq-32);
       let started=false,closed=false,stepped=false;
       for(let i=e.seq-1;i>=limit;i--){
         const p=s.eventAt?.(i);
         if(!s.isOwnSeq(i)||!p||p.seq!==i||p.sourceEventSeqs!==undefined)return;
         if(p.type==='turn/start'){
           if(started||closed||p.surfaceOp!==undefined||!Number.isSafeInteger(turn)||p.data?.turn!==turn)return;
           started=true;continue;
         }
         if(p.type==='turn/end'){
           if(!started||closed||p.surfaceOp!==undefined||p.data?.turn!==turn-1||p.data.reason?.kind!=='completed')return;
           closed=true;continue;
         }
         if(p.type==='step/end'){
           if(!closed||stepped||i-1<limit||!s.isOwnSeq(i-1)||p.surfaceOp!==undefined||
              p.data?.turn!==turn-1||!Number.isSafeInteger(p.data.step)||p.data.step<1)return;
           const begin=s.eventAt(i-1);
           if(begin?.seq!==i-1||begin.type!=='step/start'||begin.surfaceOp!==undefined||
              begin.sourceEventSeqs!==undefined||begin.data?.turn!==turn-1||begin.data.step!==p.data.step)return;
           stepped=true;i--;continue;
         }
         if(ancillaryAppend(p))continue;
         if(started!==closed)return;
         if(p.type!=='user/message'||p.surfaceOp!=='append'||p.data?.source?.kind!=='user'||
            !Number.isSafeInteger(p.time)||p.time>e.time||p.data.id===e.data.id)return;
         const text=userText(p.data);
         if(text)useDB(s,true,db=>db.stopPrecedingUse(s.id,e.seq,raw,
           {seq:i,raw:text,messageId:p.data.id,time:p.time}));
         return;
       }
       return;
     }
     if(d==='retract') {
       if(claims.get(s)?.multi)return;
       let prev;
       if(policy.previousWithdrawal(raw)){
         for(let i=e.seq-1;i>=Math.max(0,e.seq-512);i--){if(!s.isOwnSeq(i))break;const p=s.eventAt?.(i);if(!p||p.seq!==i)break;if(p.type!=='user/message'||ancillaryAppend(p))continue;if(p.surfaceOp!=='append'||p.sourceEventSeqs!==undefined||p.data?.source?.kind!=='user')break;
           const text=userText(p.data);if(text)prev={seq:i,raw:text};break;}
       }useDB(s,true,db=>db.withdrawPreceding(s.id,e.seq,raw,prev));return;
     }
     if(!capture||d!=='allow')return;
     const eventMs=own.time;
     useDB(s,true,db=>policy.captureTurn(db,raw,{sessionId:s.id,seq:e.seq,eventMs,messageId:own.data.id,zone:getTimeZone()},quoteTrial===true,episodeTrial===true));
   }catch{warn('capture');}
 });
}
