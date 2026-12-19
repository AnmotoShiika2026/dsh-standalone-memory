import {loadedSession} from '../host/host-adapter.mjs';
import {verified,sourcesCurrent} from '../archive/archive-host.mjs';
import {registerEverydayFrames} from './everyday-host.mjs';
import {interpretAttendance} from './everyday-attendance-rules.cjs';
import {clarificationReply,adjacentOwnerReply,noLocalRefusal,choiceDate,clarificationChoices,clarificationExpires,clarificationLive} from './everyday-clarification.mjs';
import {decideAttendance,resolveWeekendWindow} from './everyday-attendance.cjs';
import {confirmEverydaySuggestion} from './everyday-advisory.mjs';
import {egressDenied} from '../vectors/embedding-provider.mjs';

const calendarMatch=(intent,window)=>intent.monthDay&&window?[window.start,window.end].find(date=>date.slice(5).split('-').map(Number).join('-')===intent.monthDay):null;
const decide=(f,events)=>{
 const i=f.intent;
 if(i.type==='clarify-only')return {action:events.length>1?'clarify':'none'};
 const date=i.monthDay?calendarMatch(i,resolveWeekendWindow(f.at,f.zone)):null;
 if(i.monthDay&&!date)return {action:'none'};
 const intent=i.type==='create'?{kind:'event.declare',explicit:true,due:i.day?{weekday:i.day}:{date}}:
 ['decline','restore'].includes(i.type)?{kind:'event.update',explicit:true,attendance:i.type==='restore'?'attending':'not-attending',match:i.day?{weekday:i.day}:date?{date}:{weekend:'current'}}:
 {kind:'event.query',match:date?{date}:{weekday:i.day}};
 return decideAttendance({at:f.at,timeZone:f.zone,intent:{...intent,actor:'owner'},events});
};
const options=(f,{store,get})=>{
 const window=resolveWeekendWindow(f.at,f.zone);
 if(!window)return [];
 const day=f.intent.day;
 const date=f.intent.monthDay?calendarMatch(f.intent,window):day==='sunday'?window.end:day==='saturday'?window.start:null;
 if(f.intent.monthDay&&!date)return [];
 return store.rows(date??window.start,date??window.end,f.zone,3).map(({source,date,zone,updateSource,updateStatus,requestSource})=>{
  const ownerStatus=updateSource?updateStatus:'attending';
  return {row:{source,date,zone,eventStatus:'scheduled',ownerStatus,history:updateSource?[{source:updateSource,ownerStatus}]:[]},proofs:[get(source),...(updateSource?[get(updateSource)]:[]),...(requestSource?[get(requestSource)]:[])]};
 });
};
const hints={created:'已记下本轮明确说会参加的部门火锅聚会。',clarify:'尚未记录出席安排；请先确认日期或时区。',ready:'本轮可能涉及部门火锅聚会。先调用 stm_everyday_attendance {} 核对，不自行猜测、不把本人不去说成聚会取消。'};
const json=(status,fields={})=>JSON.stringify({status,...fields});

export function registerEverydayAttendance(ctx,useDB,config){
 const selection=(f,record)=>{
  const p=record.pending.get({...f,epoch:f.grantEpoch}),prior=p&&record.get(p.source);
  if(!clarificationLive(p,f.at,f.zone)||p.action!=='decline'||!prior||prior.ts>=f.at||p.expires!==clarificationExpires(prior.ts,f.zone,p.choices)||!noLocalRefusal(f.session,prior,f.seq))return null;
  if(!f.intent.explicit&&!adjacentOwnerReply(f.session,prior,f.seq))return null;
  const date=choiceDate(p.choices,f.intent);
  if(!date||date<f.date)return null;
  const original=interpretAttendance(prior.text);
  if(!original||!['decline','clarify-only'].includes(original.type)||original.day||original.monthDay)return null;
  const candidates=options({...f,at:prior.ts,intent:original},record);
  if(JSON.stringify(clarificationChoices(candidates))!==JSON.stringify(p.choices))return null;
  const match=candidates.find(o=>o.row.date===date&&o.row.ownerStatus==='attending');
  return match?{p,prior,candidates,match}:null;
 };
 const {frames,live,withTurn,readBack}=registerEverydayFrames(ctx,useDB,{...config,domain:'everydayAttendance',interpret:raw=>clarificationReply('attendance',raw)??interpretAttendance(raw),onAppend:(f,record)=>{
   if(f.intent.type==='selection')return selection(f,record)?'ready':undefined;
   if(f.intent.type!=='query')record.pending.clear();
  if(!f.date)return 'clarify';
  if(f.intent.type==='create'){
   const decision=decide(f,[]);
   if(decision.action==='clarify')return 'clarify';
   if(decision.action==='create'&&record.store.create(record.source,decision.date,decision.zone,f.intent.kind))return 'created';
  }else if(f.intent.type==='query'||options(f,record).length)return 'ready';
 }});
 ctx.systemPrompt.context({name:'standalone-memory:everyday-attendance',order:953,interpolate:false,text:({scope})=>{
  const s=loadedSession(ctx,scope?.id),f=frames.get(s);
  try{
   if(!f?.intent||f.agent!==scope||f.used||!live(s,f))return '';
   // Routing before append does not imply an event exists or was updated.
   if(f.seq===undefined)return f.intent.type==='create'?'':hints.ready;
   return readBack(s,f,f.seq)?(hints[f.hint]??''):'';
  }catch{return '';}
 }});
 ctx.tools.register({name:'stm_everyday_attendance',description:'仅收到本轮聚会核对提示时调用 {}；不把本人不参加视为聚会取消。',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]},async execute(args,exec){
  const unavailable=json('unavailable');
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)return unavailable;
  let committed;
  try{
   const s=loadedSession(ctx,exec.agent.id),f=frames.get(s);
   const active=()=>f?.agent===exec.agent&&!exec.signal?.aborted&&live(s,f)&&!!readBack(s,f,f.seq);
   if(f?.hint!=='ready'||f.used||!active())return unavailable;
   f.used=true;
   const signal=AbortSignal.any([exec.signal,AbortSignal.timeout(1500)].filter(Boolean));
   const execute=async db=>{
    const current=()=>active()&&!signal.aborted;
    const scopeCurrent=()=>current()&&db.isolated===(config.globalIsolation===true||db.sessionSelected(s.id));
     if(f.intent.type==='selection'){
      const before=withTurn(s,f,db,record=>selection(f,record));
      if(!before)return unavailable;
      const proofs=[before.prior,...before.candidates.flatMap(o=>o.proofs)];
      const verifyAll=async()=>{
       const budget={events:384,recheck:[]};
       for(const proof of proofs)if(!proof||proof.ts>=f.at||!scopeCurrent()||await verified(ctx,s,db,proof,signal,budget,{rejectSubsequentRefusal:proof.id===before.prior.id})===null)return false;
       return await sourcesCurrent(budget)&&scopeCurrent();
      };
      if(!await verifyAll())return unavailable;
      if(config.advisory){
       const authorized=()=>!egressDenied(f.raw)&&config.advisory.authorized()===true;
       const unchanged=()=>scopeCurrent()&&JSON.stringify(withTurn(s,f,db,record=>selection(f,record)))===JSON.stringify(before);
       if(!await confirmEverydaySuggestion({action:'decline',date:before.match.row.date,text:f.raw,active:unchanged,signal,authorized,advise:config.advisory.advise}))return unavailable;
       if(!await verifyAll()||!authorized())return unavailable;
      }
      return withTurn(s,f,db,record=>{
       const next=selection(f,record);
       if(!scopeCurrent()||JSON.stringify(next)!==JSON.stringify(before))return unavailable;
       const {source,date}=next.match.row;
       if(!record.store.update(source,record.source,'not-attending',next.p.source))return unavailable;
       if(!record.pending.drop(next.p.source))throw Error('Pending authorization changed');
       return json('updated',{date,attendance:'not-attending',message:'记下了，这场部门聚会你不参加。',eventCancelled:false});
      });
     }
     const initial=withTurn(s,f,db,record=>options(f,record));
    if(f.intent.type==='query'&&initial?.length===0&&scopeCurrent()){
      const window=resolveWeekendWindow(f.at,f.zone);
      if(window&&(!f.intent.monthDay||calendarMatch(f.intent,window)))
        return json('not-found',{message:'未查到对应日期的部门火锅出席记录，不代表没有其他安排。'});
    }
    if(!initial?.length||initial.length>2)return unavailable;
    const budget={events:384,recheck:[]};
    for(const {proofs} of initial)for(const proof of proofs){
     if(!proof||proof.ts>=f.at||!current()||await verified(ctx,s,db,proof,signal,budget)===null)return unavailable;
    }
    if(!await sourcesCurrent(budget))return unavailable;
    const decision=decide(f,initial.map(x=>x.row));
     if(decision.action==='clarify'){
      const choices=clarificationChoices(initial);
      if(!choices||!['decline','clarify-only'].includes(f.intent.type)||f.intent.day||f.intent.monthDay)return unavailable;
      return withTurn(s,f,db,record=>{
       if(!scopeCurrent()||JSON.stringify(options(f,record))!==JSON.stringify(initial))return unavailable;
       const saved=record.pending.put({source:record.source,zone:f.zone,epoch:f.grantEpoch,action:'decline',expires:clarificationExpires(f.at,f.zone,choices),choices});
       return saved?json('clarify',{choices:choices.map(c=>c.date)}):unavailable;
      });
     }
     const advisory=config.advisory;
    if(f.intent.type==='decline'&&advisory){
     const choice=decide(f,initial.map(x=>x.row));
     if(choice.action==='clarify')return json('clarify');
     if(choice.action!=='update')return unavailable;
     const unchanged=()=>current()&&db.isolated===(config.globalIsolation===true||db.sessionSelected(s.id))&&
       withTurn(s,f,db,record=>JSON.stringify(options(f,record))===JSON.stringify(initial))===true;
     const authorized=()=>!egressDenied(f.raw)&&advisory.authorized()===true;
     if(!await confirmEverydaySuggestion({action:'decline',date:choice.date,text:f.raw,active:unchanged,signal,
       authorized,advise:advisory.advise}))return unavailable;
     const postBudget={events:384,recheck:[]};
     for(const {proofs} of initial)for(const proof of proofs){
      if(!current()||await verified(ctx,s,db,proof,signal,postBudget)===null)return unavailable;
     }
     if(!await sourcesCurrent(postBudget)||!unchanged()||!authorized())return unavailable;
    }
    return withTurn(s,f,db,record=>{
     if(!scopeCurrent()||JSON.stringify(options(f,record))!==JSON.stringify(initial))return unavailable;
     const decision=decide(f,initial.map(x=>x.row));
     if(decision.action==='clarify')return json('clarify');
     if(decision.action==='update'&&record.store.update(decision.source,record.source,decision.ownerStatus))return json('updated',{date:decision.date,attendance:decision.ownerStatus,message:decision.ownerStatus==='attending'?'记下了，这场部门聚会你还是会参加。':'记下了，这次部门火锅你不参加。',eventCancelled:false});
     if(decision.action==='inform'&&decision.entries.length===1){
      const {date,ownerStatus}=decision.entries[0];
      return json('attendance',{date,attendance:ownerStatus,message:ownerStatus==='not-attending'?`${date} 的部门火锅，你后来已经说不去了。`:`你之前说 ${date} 要和部门同事去吃火锅。`,eventCancelled:false});
     }
     return unavailable;
    });
   };
   // Store returns after COMMIT. A late abort or close error cannot undo a
   // durable action. Reads, unlike receipts, still require a live turn.
   const result=await useDB(s,false,async db=>{
    const value=await execute(db);
    if(value&&['updated'].includes(JSON.parse(value).status))committed=value;
    return value;
   });
   return committed??(active()&&!signal.aborted?(result??unavailable):unavailable);
  }catch{return committed??unavailable;}
 }});
}
