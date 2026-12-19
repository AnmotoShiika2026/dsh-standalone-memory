import fs from 'node:fs';
import path from 'node:path';
import {profileName,loadedSession,isLoadedSession} from '../host/host-adapter.mjs';
import {nativeUserAppend,nativeUserText,timeSnapshot} from '../host/native-user.mjs';
import {policyReadDenied} from '../privacy/forget-host.mjs';
import {verified,sourcesCurrent} from '../archive/archive-host.mjs';
import policy from '../../auto-policy.cjs';
import {hasPrivateData,privateDecision} from '../privacy/private-policy.cjs';
import {interpretReminder,unarchivedCancellation} from './everyday-rules.cjs';
import {clarificationReply,adjacentOwnerReply,noLocalRefusal,choiceDate,clarificationChoices,clarificationExpires,clarificationLive} from './everyday-clarification.mjs';
import {decideReminder,resolveLocalDate,resolveWeekdayDate} from './everyday-reminder.cjs';
import {confirmEverydaySuggestion} from './everyday-advisory.mjs';
import {egressDenied} from '../vectors/embedding-provider.mjs';

const eligible=s=>s&&s.header?.id===s.id&&s.inheritedEventCount===0&&!s.header.origin&&!s.header.parentSession&&!s.header.isSeeded&&path.isAbsolute(s.header.cwd??'');
const readBack=(s,f,seq)=>{const e=s.eventAt(seq);return nativeUserAppend(e)&&e.seq===seq&&s.isOwnSeq(seq)&&e.data.id===f.id&&(f.seq===undefined||e.time===f.at&&e.data.source.clientTimeZone===f.clientZone)&&nativeUserText(e.data)===f.raw?e:null;};
const hints={created:'已记录本轮明确请求的顺路取快递提醒。仅在当天对话识别下班回程时提醒；不承诺主动推送，不声称已到件。',clarify:'当前提醒日期或时区无法确定。请问清楚，不声称已存。',ready:'本轮符合情境提醒或取消的初步条件。先调用 stm_everyday_reminder {} 核对；没有明确核对结果就不声称提醒或取消已登记。'};

export function registerEverydayFrames(ctx,useDB,{timeZone,isManagement=()=>false,interpret,interpretUnarchived,onAppend,domain,generation}){
 const frames=new WeakMap();
 const live=(s,f)=>eligible(s)&&frames.get(s)===f&&f.profile&&profileName(ctx)===f.profile&&isLoadedSession(ctx,s)&&fs.realpathSync.native(s.header.cwd)===f.project;
 const withTurn=(s,f,db,run)=>db[domain]({sid:s.id,seq:f.seq,at:f.at,raw:f.raw,epoch:f.epoch},record=>{
   if(!live(s,f)||!readBack(s,f,f.seq)||!s.surface.nodes.includes(f.seq)||generation(domain)!==f.generation||db.everydayIdentity()!==f.database)return;
   return run(record);
 });
 ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
  const s=loadedSession(ctx,agent.id);if(!eligible(s))return;
  const old=frames.get(s);frames.delete(s);
  if(!Number.isSafeInteger(turn))return;
  // Record every sibling claim so a nonmatching message cannot hide a batch.
  const f={agent,turn,session:s,id:message.id,multi:old?.turn===turn};frames.set(s,f);
  const raw=nativeUserText(message);
  if(f.multi||!raw||raw.length>120||isManagement(raw)||policyReadDenied(raw)||hasPrivateData(raw)||privateDecision(raw))return;
  try{
    const directive=policy.historyDirective(raw,'archive');
    const unarchived=directive==='deny'?interpretUnarchived?.(raw):null;
    const intent=unarchived??(directive==='allow'?interpret(raw):null);
    if(intent)Object.assign(f,{raw,intent,unarchived:!!unarchived,profile:profileName(ctx),project:fs.realpathSync.native(s.header.cwd)});
   }catch{/* Fail closed. */}
 });
 ctx.on('session/event',(s,event)=>{
  const f=frames.get(s);if(!f)return;
  if(event.type==='turn/end'||event.type==='turn/start'&&event.data.turn!==f.turn){frames.delete(s);return;}
  if(event.type!=='user/message'||timeSnapshot(event)||['runtime-context','skill-catalog'].includes(event.data?.source?.kind))return;
  if(!f.intent)return;
  try{
   const e=live(s,f)&&readBack(s,f,event.seq);
   if(!e||f.seq!==undefined||e.time!==event.time||e.seq!==s.seq-1){frames.delete(s);return;}
   f.seq=e.seq;f.at=e.time;f.clientZone=e.data.source.clientTimeZone;f.zone=e.data.source.clientTimeZone??timeZone;
   f.date=resolveLocalDate(f.at,f.zone);
   f.hint=useDB(s,false,db=>{
    f.epoch=db.archiveStatus().epoch;
    f.generation=generation(domain);
    if(!f.generation)throw Error('Feature disabled');
    f.database=db.everydayIdentity();
    f.grantEpoch=JSON.stringify([f.epoch,f.generation,f.database]);
    return f.unarchived?'ready':withTurn(s,f,db,record=>onAppend(f,record));
   });
  }catch{frames.delete(s);}
 });
 return {frames,live,withTurn,readBack};
}

export function registerEverydayReminder(ctx,useDB,config={}){
 const pending=(store,get,f)=>{
  const {kind,cancelWeekday}=f.intent;
  const date=!['todo.cancel','todo.move'].includes(kind)?f.date:cancelWeekday?resolveWeekdayDate(f.at,f.zone,cancelWeekday,0):null;
  if(cancelWeekday&&(!date||date<f.date))return [];
  return (date===null?store.upcoming(f.date,f.zone,3):store.pending(date,f.zone,3)).map(row=>({row,proof:get(row.source)}));
 };
 const choicesOf=options=>clarificationChoices(options.map(({row,proof})=>({row,proofs:[proof]})));
 const selection=(f,record)=>{
   const p=record.pending.get({...f,epoch:f.grantEpoch}),prior=p&&record.get(p.source);
   if(!clarificationLive(p,f.at,f.zone)||p.action!=='cancel'||!prior||prior.ts>=f.at||p.expires!==clarificationExpires(prior.ts,f.zone,p.choices)||!noLocalRefusal(f.session,prior,f.seq))return null;
   if(!f.intent.explicit&&!adjacentOwnerReply(f.session,prior,f.seq))return null;
   const date=choiceDate(p.choices,f.intent);
   if(!date||date<f.date)return null;
   const original=interpretReminder(prior.text);
   if(original.kind!=='todo.cancel'||original.cancelWeekday)return null;
   const options=pending(record.store,record.get,{...f,at:prior.ts,date:resolveLocalDate(prior.ts,f.zone),intent:original});
   if(JSON.stringify(choicesOf(options))!==JSON.stringify(p.choices))return null;
   const match=options.find(o=>o.row.date===date);
   return match?{p,prior,options,match}:null;
 };
 const {frames,live,withTurn}=registerEverydayFrames(ctx,useDB,{...config,domain:'everydayReminder',interpretUnarchived:unarchivedCancellation,interpret:raw=>{const i=clarificationReply('reminder',raw)??interpretReminder(raw);return i.kind==='none'?null:i;},onAppend:(f,record)=>{
      const {store,source,get}=record;
      if(f.intent.kind==='selection')return selection(f,record)?'ready':undefined;
      if(f.intent.kind!=='context.signal')record.pending.clear();
     if(f.intent.kind==='todo.request'){
      const d=decideReminder({at:f.at,timeZone:f.zone,intent:f.intent,pending:[]});
      if(d.action==='clarify'||!f.date)return 'clarify';
      if(d.action==='create'&&store.create(source,d.date,d.zone))return 'created';
     }else if(f.date&&(f.intent.kind==='todo.cancel'||pending(store,get,f).length))return 'ready';
 }});
 ctx.systemPrompt.context({name:'standalone-memory:everyday-reminder',order:952,interpolate:false,text:({scope})=>{
  const s=loadedSession(ctx,scope?.id),f=frames.get(s);
  try{
   if(!f?.intent||f.agent!==scope||f.used||!live(s,f))return '';
   // Before the owner append, route without reading or disclosing saved state.
   // Execution still requires the durable owner event and verified candidate.
   if(f.seq===undefined)return f.intent.kind==='todo.request'?'':hints.ready;
   return readBack(s,f,f.seq)?(hints[f.hint]??''):'';
  }catch{return '';}
 }});
 ctx.tools.register({name:'stm_everyday_reminder',description:'仅当前收到情境提醒核对提示时调用 {}；无结果不得声称已提醒或已取消。',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]},async execute(args,exec){
  const out=status=>JSON.stringify({status}),unavailable=()=>out('unavailable');
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)return unavailable();
  let committed;
  try{
   const s=loadedSession(ctx,exec.agent.id),f=frames.get(s);
   const active=()=>f?.agent===exec.agent&&!exec.signal?.aborted&&live(s,f)&&!!readBack(s,f,f.seq);
   if(f?.hint!=='ready'||f.used||!active())return unavailable();f.used=true;
   const signal=AbortSignal.any([exec.signal,AbortSignal.timeout(1500)].filter(Boolean));
   const execute=async db=>{
    const current=()=>active()&&!signal.aborted;
    if(f.unarchived){
     if(f.intent.kind==='restate')return JSON.stringify({status:'restate',message:'本次未取消提醒。如需取消，请另行明确说明要取消哪一天的取件提醒。'});
     const command=run=>db.everydayUnarchivedCancellation({sid:s.id,seq:f.seq,at:f.at,raw:f.raw,epoch:f.epoch,zone:f.zone},run);
     const stillLive=()=>current()&&config.generation('everydayReminder')===f.generation&&db.everydayIdentity()===f.database&&s.surface.nodes.includes(f.seq)&&db.isolated===(config.globalIsolation===true||db.sessionSelected(s.id));
     if(!stillLive())return unavailable();
     const before=command(({options})=>options);
     if(!before||await verified(ctx,s,db,before[0].proof,signal,{events:384})===null||!stillLive())return unavailable();
     return command(({options,cancel})=>stillLive()&&JSON.stringify(options)===JSON.stringify(before)&&cancel()?JSON.stringify({status:'cancelled',date:options[0].row.date}):unavailable());
    }
    const scopeCurrent=()=>current()&&db.isolated===(config.globalIsolation===true||db.sessionSelected(s.id));
     if(f.intent.kind==='selection'){
      const before=withTurn(s,f,db,record=>selection(f,record));
      if(!before)return unavailable();
      const budget={events:384,recheck:[]};
      for(const proof of [before.prior,...before.options.map(o=>o.proof)]){
       if(!proof||proof.ts>=f.at||!scopeCurrent()||await verified(ctx,s,db,proof,signal,budget,{rejectSubsequentRefusal:proof.id===before.prior.id})===null)return unavailable();
      }
      if(!await sourcesCurrent(budget))return unavailable();
      return withTurn(s,f,db,record=>{
       const next=selection(f,record);
       if(!scopeCurrent()||JSON.stringify(next)!==JSON.stringify(before))return unavailable();
       if(!record.store.cancel(next.match.row.source,record.source))return unavailable();
       if(!record.store.attachProof(record.source,next.p.source,'cancel')||!record.pending.drop(next.p.source))throw Error('Pending authorization changed');
       return JSON.stringify({status:'cancelled',date:next.match.row.date});
      });
     }
     const options=withTurn(s,f,db,({store,get})=>pending(store,get,f));
    if(f.intent.kind==='todo.cancel'&&options?.length===0&&scopeCurrent()){
      const day=f.intent.cancelWeekday;
      const date=day?resolveWeekdayDate(f.at,f.zone,day,0):f.date;
      // A dated command with other pending days is a target mismatch,
      // not evidence that the user has no outstanding reminders.
      if(day&&withTurn(s,f,db,({store})=>store.upcoming(f.date,f.zone,1).length)!==0)return unavailable();
      if(date&&date>=f.date)return JSON.stringify({status:'not-found',message:'未找到匹配的待办提醒，本次未取消。'});
    }
    if(!options?.length||options.some(o=>!o.proof||o.proof.ts>f.at))return unavailable();
    if(f.intent.kind==='todo.move'){
      const date=resolveWeekdayDate(f.at,f.zone,f.intent.newWeekday,0);
      if(!date||date<f.date||options.length!==1||options[0].proof.ts>=f.at||!scopeCurrent()||
         await verified(ctx,s,db,options[0].proof,signal,{events:384})===null)return unavailable();
      return withTurn(s,f,db,record=>{
       if(!scopeCurrent()||JSON.stringify(pending(record.store,record.get,f))!==JSON.stringify(options))return unavailable();
       if(!record.store.create(record.source,date,f.zone))return unavailable();
       if(!record.store.cancel(options[0].row.source,record.source)||!record.store.attachProof(record.source,options[0].row.source,'move'))throw Error('Reminder changed during reschedule');
       return JSON.stringify({status:'rescheduled',date,oldDate:options[0].row.date});
      });
     }
     const decision=decideReminder({at:f.at,timeZone:f.zone,intent:f.intent,pending:options.map(o=>o.row)});
    if(decision.action==='clarify'){
      const choices=choicesOf(options);
      if(!choices||f.intent.kind!=='todo.cancel'||f.intent.cancelWeekday)return unavailable();
      const budget={events:384,recheck:[]};
      for(const {proof} of options){
       if(proof.ts>=f.at||!scopeCurrent()||await verified(ctx,s,db,proof,signal,budget)===null)return unavailable();
      }
      if(!await sourcesCurrent(budget))return unavailable();
      return withTurn(s,f,db,record=>{
       if(!scopeCurrent()||JSON.stringify(pending(record.store,record.get,f))!==JSON.stringify(options))return unavailable();
       const saved=record.pending.put({source:record.source,zone:f.zone,epoch:f.grantEpoch,action:'cancel',expires:clarificationExpires(f.at,f.zone,choices),choices});
       return saved?JSON.stringify({status:'clarify',choices:choices.map(c=>c.date)}):unavailable();
      });
     }
    if(!['claim','cancel'].includes(decision.action))return unavailable();
    const match=options.find(o=>o.row.source===decision.source);
    if(!match||!current()||await verified(ctx,s,db,match.proof,signal,{events:384})===null||!current())return unavailable();
    const advisory=config.advisory;
    if(decision.action==='claim'&&advisory){
     const unchanged=()=>current()&&db.isolated===(config.globalIsolation===true||db.sessionSelected(s.id))&&
       withTurn(s,f,db,({store,get})=>JSON.stringify(pending(store,get,f))===JSON.stringify(options))===true;
     const authorized=()=>!egressDenied(f.raw)&&advisory.authorized()===true;
     if(!await confirmEverydaySuggestion({action:'remind',date:f.date,text:f.raw,active:unchanged,signal,
       authorized,advise:advisory.advise}))return unavailable();
     if(!current()||await verified(ctx,s,db,match.proof,signal,{events:384})===null||!unchanged()||!authorized())return unavailable();
    }
    return withTurn(s,f,db,({store,source,get})=>{
     const next=pending(store,get,f);
     if(JSON.stringify(next)!==JSON.stringify(options)||!scopeCurrent())return unavailable();
     if(decision.action==='cancel')return store.cancel(decision.source,source)?JSON.stringify({status:'cancelled',date:match.row.date}):unavailable();
     if(!store.claim(decision.source))return unavailable();
     return JSON.stringify({status:'remind',date:match.row.date,message:'对了，你之前让我提醒你今天下班顺路取快递。',arrivalVerified:false});
    });
   };
   // Store returns after COMMIT. A late abort or close error cannot undo a
   // durable action. Reads, unlike receipts, still require a live turn.
   const result=await useDB(s,false,async db=>{
    const value=await execute(db);
    if(value&&['remind','cancelled','rescheduled'].includes(JSON.parse(value).status))committed=value;
    return value;
   });
   return committed??(active()&&!signal.aborted?(result??unavailable()):unavailable());
  }catch{return committed??unavailable();}
 }});
}
