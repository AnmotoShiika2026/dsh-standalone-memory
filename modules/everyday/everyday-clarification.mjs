import {createHash} from 'node:crypto';
import policy from '../../auto-policy.cjs';
import {attendanceReply} from './everyday-attendance-rules.cjs';
import {reminderReply} from './everyday-rules.cjs';
import {nativeUserAppend,nativeUserText,timeSnapshot} from '../host/native-user.mjs';
import {resolveLocalDate,zoneOffsetMinutes} from './everyday-reminder.cjs';

const WEEKDAYS=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const HOURS_72=72*60*60*1000;
const SYSTEM_SOURCE=new Set(['runtime-context','skill-catalog']);

// For a bare reply require provable adjacency in the native event log, not
// adjacency in the assembled prompt. Never expand the scan on budget failure.
export function adjacentOwnerReply(session,prior,current){
  if(prior.sid!==session.id||!Number.isSafeInteger(prior.seq)||!Number.isSafeInteger(current)||
     current<=prior.seq||current-prior.seq>128||!session.surface.nodes.includes(prior.seq)||!session.surface.nodes.includes(current))return false;
  for(const seq of [prior.seq,current]){
    const e=session.eventAt(seq);
    if(!session.isOwnSeq(seq)||e?.seq!==seq||e.type!=='user/message')return false;
  }
  for(let seq=current-1;seq>prior.seq;seq--){
    const e=session.eventAt(seq);
    if(!session.isOwnSeq(seq)||e?.seq!==seq)return false;
    if(e.type==='user/message'&&!timeSnapshot(e)&&!SYSTEM_SOURCE.has(e.data?.source?.kind))return false;
  }
  return true;
}

// A later same-session refusal invalidates old authority even if the source
// remains visible in the chat. Archive withdrawal itself is checked separately.
export function noLocalRefusal(session,prior,current){
  if(prior.sid!==session.id)return true;
  if(!Number.isSafeInteger(prior.seq)||!Number.isSafeInteger(current)||current<=prior.seq||current-prior.seq>128)return false;
  for(let seq=prior.seq+1;seq<current;seq++){
    const e=session.eventAt(seq);
    if(!session.isOwnSeq(seq)||e?.seq!==seq)return false;
    if(e.type!=='user/message'||timeSnapshot(e)||SYSTEM_SOURCE.has(e.data?.source?.kind))continue;
    const text=nativeUserAppend(e)?nativeUserText(e.data):null;
    if(text===null||policy.historyDirective(text,'archive')!=='allow')return false;
  }
  return true;
}

// A date or domain noun is never evidence of the operation. Outside native
// adjacency require a complete, owner-attributed reference to the prior action
// followed by a date selection in that domain. Do not search inside a quote.
const references={
  attendance:/^(?:我?(?:刚才|刚刚|之前|先前|上次)我?说的?)(?:我)?(?:不参加|不去|不出席|去不了|无法参加|缺席)的(?:部门|组里|科室)的?(?:火锅(?:聚会|聚餐)?|聚会|聚餐)[，,]?(?:指的是|说的是|就是|是)/u,
  reminder:/^(?:我?(?:刚才|刚刚|之前|先前|上次)我?说的?)(?:要|想要)?(?:取消|撤掉|撤销|取消掉)的(?:下班(?:顺路)?)?(?:取件|取快递|拿快递|拿件)提醒[，,]?(?:指的是|说的是|就是|是)/u,
};
export function clarificationReply(domain,raw){
  if(typeof raw!=='string'||raw.length>120||!Object.hasOwn(references,domain))return null;
  const text=raw.trim();
  const reference=references[domain].exec(text);
  const rest=reference?text.slice(reference[0].length):text;
  const selection=domain==='attendance'?attendanceReply(rest):reminderReply(rest);
  return selection?{...selection,explicit:!!reference}:null;
}

export function choiceDate(choices,reply){
  if(!reply||(!reply.day&&!reply.monthDay))return null;
  const matches=choices.filter(({date})=>{
    const weekday=WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
    const monthDay=date.slice(5).split('-').map(Number).join('-');
    return (!reply.day||reply.day===weekday)&&(!reply.monthDay||reply.monthDay===monthDay);
  });
  return matches.length===1?matches[0].date:null;
}

export function clarificationChoices(options){
  if(options.length!==2||options.some(o=>!o?.row?.date||!o.proofs?.length||o.proofs.some(p=>!p?.id)))return null;
  // Bind both alternatives, including status and the ordered source chain.
  // Only the fingerprint and archive IDs persist, never conversation text.
  const choices=options.map(({row,proofs})=>{
    const basis=[row.source,row.date,row.zone,row.eventStatus??'pending',row.ownerStatus??null,
      proofs.map(p=>[p.id,p.sid,p.seq,p.ts,p.digest])];
    const state='v1:'+createHash('sha256').update(JSON.stringify(basis)).digest('hex');
    return {date:row.date,proofs:proofs.map(p=>p.id),state};
  }).sort((a,b)=>a.date.localeCompare(b.date));
  return choices[0].date<choices[1].date?choices:null;
}

function validWindow(choices){
  if(!Array.isArray(choices)||choices.length!==2)return false;
  for(const choice of choices){
    const date=choice?.date;
    if(typeof date!=='string'||!/^20\d\d-\d\d-\d\d$/u.test(date)||resolveLocalDate(Date.parse(date),'UTC')!==date)return false;
  }
  return choices[0].date<choices[1].date;
}

// The sorted pair ends on Sunday for attendance or the last parcel date.
// Find the first excluded millisecond within the 72 elapsed hours. Local
// dates, unlike offsets sampled at issuance, handle even a skipped midnight.
export function clarificationExpires(at,zone,choices){
  const today=resolveLocalDate(at,zone);
  if(!today||!validWindow(choices)||today>choices[1].date)return null;
  const last=choices[1].date;
  let lo=at,hi=at+HOURS_72;
  // A rollback just after midnight can briefly enter the next day twice.
  // Check the earlier candidate before binary search (local date is then
  // not monotone). Accept it only if the actual local date has advanced.
  const offset=zoneOffsetMinutes(at,zone);
  if(offset===null)return null;
  const first=Date.parse(last)+86_400_000-offset*60_000;
  if(first>at&&first<=hi&&resolveLocalDate(first,zone)>last)hi=first;
  const end=resolveLocalDate(hi,zone);
  if(!end)return null;
  if(end<=last)return hi;
  while(hi-lo>1){
    const mid=lo+Math.floor((hi-lo)/2);
    const date=resolveLocalDate(mid,zone);
    if(!date)return null;
    if(date<=last)lo=mid;
    else hi=mid;
  }
  return hi;
}
export function clarificationLive(pending,at,zone){
  if(!pending||pending.zone!==zone||!Number.isSafeInteger(pending.expires)||at>=pending.expires||!validWindow(pending.choices))return false;
  const today=resolveLocalDate(at,zone);
  return !!today&&today<=pending.choices[1].date;
}
