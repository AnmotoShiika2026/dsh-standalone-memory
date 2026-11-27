import fs from 'node:fs';import {checkLongOwner,noteLongProjection} from './import-long-owner.mjs';
import path from 'node:path';
import policy from './auto-policy.cjs';

const command='确认导入本会话可见原文';
export const isImportCommand=text=>text===command;
const controls=new Set([command,'开启本工作区对话归档','查询本工作区对话归档状态','恢复本工作区未来助手归档']);
const MAX_EVENTS=8192, MAX_UNITS=2*1024*1024, MAX_MESSAGE=65536;
const exact=(o,...keys)=>!!o&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const native=e=>e.surfaceOp==='append'&&e.sourceEventSeqs===undefined;
const clean=s=>s?.id&&s.id===s.header?.id&&!s.header.origin&&!s.header.parentSession&&!s.header.isSeeded&&!(s.header.delegationDepth>0)&&s.inheritedEventCount===0&&path.isAbsolute(s.header.cwd??'');
const own=(s,i)=>{const e=s.eventAt(i);return s.isOwnSeq(i)&&e?.seq===i?e:null;};
const textBlock=b=>exact(b,'type','text')&&b.type==='text'&&typeof b.text==='string';
import {nativeUserText as user,timeSnapshot} from './native-user.mjs';
function final(e,end,done){
 const d=e?.data,m=d?.message,stop=d?.stream?.at(-1);
 if(e?.type!=='assistant/message'||!native(e)||d.interrupted||m?.role!=='assistant'||m.source?.kind!=='model'||typeof m.id!=='string'||!m.id||!Array.isArray(m.content)||!m.content.every(b=>textBlock(b)||['thinking','reasoning'].includes(b?.type))||stop?.type!=='chunk'||stop.chunk?.type!=='finish'||stop.chunk.reason!=='stop')return null;
 if(end?.type!=='step/end'||end.data.turn!==done.data.turn||d.turn!==done.data.turn||end.data.step!==d.step||done.data.reason?.kind!=='completed')return null;
 const blocks=m.content.filter(textBlock);return blocks.length?blocks.map(b=>b.text).join(''):null;
}
const denied=()=>({status:'not_requested'});
// Read the original reopened session, never list sessions, read files, assemble prompts,
// or consume a derived surface. Validate the *entire* prefix before any SQLite write.
function collect(s,stop){
 if(stop>MAX_EVENTS)return {status:'limit'};
 const turns=[];let t=null,units=0,checked=0;
 for(let i=0;i<stop;i++){
  const e=own(s,i);if(!e)return {status:'unverified_source'};
  if(e.type==='tool/result'&&e.surfaceOp==='append')continue;
  if(pluginKind(e)&&e.surfaceOp?.op==='replace'&&Array.isArray(e.sourceEventSeqs)){
   if((checked+=e.sourceEventSeqs.length)>MAX_EVENTS)return {status:'limit'};
   if(pluginReplacement(s,e)){if(t)t.mixed=true;continue;}
  }
  if(e.sourceEventSeqs!==undefined||e.surfaceOp&&e.surfaceOp!=='append')return {status:'unverified_source'};
  if(e.type==='turn/start'){t={turn:e.data.turn,count:0};continue;}
  if(e.type==='user/message'){
   if(timeSnapshot(e)||['runtime-context','skill-catalog'].includes(e.data?.source?.kind))continue;
   if(e.data?.source?.kind!=='user'){if(t)t.mixed=true;continue;}
   const text=native(e)?user(e.data):null;
   // An opaque owner message could itself be a withdrawal. Do not import even a prefix.
   if(text===null)return {status:'unverified_source'};
   units+=text.length;if(units>MAX_UNITS||text.length>MAX_MESSAGE)return {status:'limit'};
   if(text==='关闭本工作区对话归档'||policy.ongoingArchiveRefusal(text)||policy.historyDirective(text,'archive')!=='allow')return {status:'privacy_boundary'};
   if(t){t.count++;if(!controls.has(text))t.user={seq:i,ts:e.time,text};}
  }
  if(e.type==='turn/end'){
   if(t?.turn===e.data.turn&&t.count===1&&!t.mixed&&t.user&&e.data.reason?.kind==='completed'){
    const a=own(s,i-2),end=own(s,i-1),text=final(a,end,e),row={user:t.user};
    if(text&&text.length<=MAX_MESSAGE&&a.seq>t.user.seq&&policy.historyDirective(text,'archive')==='allow'&&!policy.ongoingArchiveRefusal(text)){
     units+=text.length;if(units>MAX_UNITS)return {status:'limit'};row.assistant={seq:a.seq,ts:a.time,text};
    }turns.push(row);
   }t=null;
  }
 }return {turns};
}
// Owner-console selection is separate from the original-session command above. Only
// mixed/native append blocks have provable local provenance; never flatten a prompt.
const privateText=text=>text.trim()==='关闭本工作区对话归档'||policy.ongoingArchiveRefusal(text)||policy.historyDirective(text,'archive')!=='allow';
// A broad archive filter is deliberately conservative about what to STORE. It
// is not evidence that the owner withdrew every earlier row. Explicit refusals
// and unresolved conversation withdrawals still veto the entire transaction.
function boundary(text){
 if(!privateText(text))return false;
 if(/^(?:请)?(?:只|仅)?(?:不要|别|请勿|禁止)(?:再)?(?:保存|记录|归档|收录|记住|留存)(?:这|本)(?:一)?(?:条(?:消息)?|句(?:话)?|轮(?:对话)?)[。！!]?$/u.test(text.trim()))return false;
 if(text.trim()==='关闭本工作区对话归档'||policy.ongoingArchiveRefusal(text)||policy.previousWithdrawal(text))return true;
 // Only disregard individual keyword matches that name a non-conversation target.
 // If any other private clause remains, fail closed. The whole message and its
 // reply are still omitted even when all matches were technical mentions.
 const technical=/^(?:请问)?(?:这(?:个|项)|那个)?(?:文件|目录|路径|代码|缓存|分支|仓库)?(?:的)?(?:删除|撤回)(?:文件|目录|缓存|分支|仓库)?(?:的)?(?:功能|按钮|接口|操作|逻辑|命令)(?:应该|应当|要)?(?:如何|怎么)(?:实现|编写|使用|设计|测试|调用)[？?。！!]?$/u;
 return !technical.test(text.trim());
}
// Only isolated scope-ambiguous edit/correction words are reviewable. Remove
// those words and rerun the actual archive veto so a second refusal is not masked.
const historyObject=/归档|存档|留档|留底|留痕|留存|保留|保存|记录|记忆|入库|聊天|消息|原话|隐私|授权|许可|同意|我(?:刚才|之前)?说的|[上那这前]一?(?:句|条|段|轮)(?:话|对话)?|conversation|chat|message|history|memory|permission|consent|privacy|transcript|record/iu;
function reviewable(raw,context){
 const t=raw.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
 if(!t.isWellFormed()||policy.previousWithdrawal(t)||policy.ongoingArchiveRefusal(t)||/(?:当我没[说讲]|不要再提|别再提|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})/iu.test(t))return false;
 // Mirror the archive lane's broad vocabulary, not an additional admission list.
 const broad=/忘掉|忘了|忘记|遗忘|撤回|收回|删掉|删去|删除|抹掉|清除|清空|说错了|说反了|作废|\b(?:forget|retract|erase|delete|withdraw|disregard|scratch that|take (?:that|it) back)\b/giu;
 const masked=t.replace(broad,'◇');if(masked===t||policy.historyDirective(masked,'archive')!=='allow')return false;
 const boundAction=new RegExp('(?:◇\\s*(?:(?:我|你|把|将|那个|这个|这份|这段|上一条|刚才|以前|先前|全部|所有|的|发的|说的|写的|保存的|有关|关于|the|my|previous|last|all|that|this)\\s*)*(?:'+historyObject.source+')|(?:'+historyObject.source+')(?:内容|信息|数据|条目|这一项|这一条|都|请|全部|彻底|立刻|给我|予以|要|应|该|应当|需要|必须|一并|被|已|已经|\\s)*◇)','iu');
 // Corrections are not deletion verbs. On the consent lane they still veto the
 // whole turn, but they cannot by themselves bind a command to an archive object.
 const actions=t.replace(/说错了|说反了/gu,'○').replace(broad,'◇');
 for(const c of actions.split(/[。！？；;!?，,\n]/u)){
  if(!c.includes('◇')){if(c.trim())context=historyObject.test(c);continue;}
  const request=/(?:请(?!问)|我要(?:求|你)?|我想(?:让你)?|我希望|我要求|务必|必须|给我|帮我|麻烦|please|I (?:want|need) you to).{0,80}◇/iu.test(c);
  const bare=/^\s*(?:◇|把|将|(?:那|这|上|前)(?:条|句|段)|(?:聊天|历史|对话)记录)/u.test(c)&&!/(?:的(?:按钮|接口|功能|逻辑|方式|方法|时候)|如果|是否|怎样|怎么|如何|会不会|是什么意思|了吗|过了|完毕)/u.test(c);
  if((request||bare)&&(boundAction.test(c)||request&&historyObject.test(c)||context&&/(?:它|这个|那个|上面|\b(?:that|it)\b)/iu.test(c)))return false;
  if(/^\s*(?:请|帮我|麻烦|给我|马上|现在|把|将)?\s*◇(?:吧|掉|一下|全部|所有)?\s*$/u.test(c)&&!/说错了|说反了/u.test(t))return false;
 }
 return true;
}
const pluginKind=e=>e?.type==='user/message'&&e.data?.role==='user'&&typeof e.data.source?.kind==='string'&&/^plugin:[a-zA-Z0-9@][a-zA-Z0-9@/_.-]{0,255}$/.test(e.data.source.kind)?e.data.source.kind:null;
// A plugin may replace its own transport messages. Such a rewrite grants no
// content: prove the full inclusive interval, then discard it and its reply.
function pluginReplacement(s,e){
 const k=pluginKind(e),op=e.surfaceOp,refs=e.sourceEventSeqs;
 if(!k||!exact(op,'op','startSeq','endSeq')||op.op!=='replace'||!Number.isSafeInteger(op.startSeq)||!Number.isSafeInteger(op.endSeq)||op.startSeq<s.inheritedEventCount||op.endSeq<op.startSeq||op.endSeq>=e.seq||!Array.isArray(refs)||refs.length!==op.endSeq-op.startSeq+1||refs.length>4096)return false;
 for(let i=0;i<refs.length;i++){const n=op.startSeq+i;if(refs[i]!==n||!s.isOwnSeq(n))return false;const src=s.eventAt(n);if(src?.seq!==n||!native(src)||pluginKind(src)!==k)return false;}
 return true;
}
// Index native turn spans before constructing any output. A late replacement
// can invalidate an already completed turn, not just the current model reply.
const machinery=new Set(['tool/call','step/start','step/end','session-log-deepseek/delivery-accepted','job/registered','job/settled']);
function quarantineIndex(s,start,stop,budget){
 const spans=new Int32Array(stop-start),bad=new Set(),rewrites=new Set(),closed=new Set();let begin=-1,turn,work=0;
 const fail={status:'unverified_source'};
 for(let i=start;i<stop;i++){
  const e=own(s,i);if(!e)return fail;
  const marker=e.sourceEventSeqs===undefined&&(e.surfaceOp===undefined||e.surfaceOp==='append');
  if(e.type==='turn/start'){begin=marker&&Number.isSafeInteger(e.data?.turn)?i:-1;turn=e.data?.turn;}
  spans[i-start]=begin;
  if(e.type==='turn/end'){if(begin>=0&&marker&&turn===e.data?.turn)closed.add(begin);begin=-1;}
  if(!pluginKind(e)||e.surfaceOp?.op!=='replace')continue;
  const op=e.surfaceOp,refs=e.sourceEventSeqs,lo=op.startSeq,hi=op.endSeq;
  if(!exact(op,'op','startSeq','endSeq')||!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||lo<start||hi>=i||lo>hi||hi-lo>=4096||!Array.isArray(refs)||!refs.length||refs.length>hi-lo+1)return fail;
  if((work+=hi-lo+1)>budget)return {status:'limit'};
  if(pluginReplacement(s,e))continue;
  const span=spans[lo-start];if(span<0||!closed.has(span))return fail;
  const expected=s.eventAt(span).data.turn;let pos=0,models=0;const calls=new Set();
  for(let n=lo;n<=hi;n++){
   const src=own(s,n);if(!src||spans[n-start]!==span||src.data?.turn!==undefined&&src.data.turn!==expected)return fail;
   if(src.type==='assistant/message'){if(!native(src)||src.data?.turn!==expected||src.data.message?.role!=='assistant'||src.data.message.source?.kind!=='model'||refs[pos++]!==n)return fail;models++;}
   else if(src.type==='tool/result'){const r=src.sourceEventSeqs;if(src.surfaceOp!=='append'||!Array.isArray(r)||r.length!==1||!calls.delete(r[0])||refs[pos++]!==n)return fail;}
   else if(!machinery.has(src.type)||src.sourceEventSeqs!==undefined||src.surfaceOp!==undefined)return fail;
   else if(src.type==='tool/call')calls.add(n);
  }
  if(!models||calls.size||pos!==refs.length)return fail;
  bad.add(span);if(begin>=0)bad.add(begin);rewrites.add(i);
 }
 return {bad,rewrites};
}
// Selection-only snapshot projection. Never expose this as an ordinary session:
// no tools, media, hidden reasoning, stream chunks or source transport payloads.
export function projectSelectedEvent(e){
 const p={seq:e.seq,type:e.type,time:e.time,surfaceOp:e.surfaceOp};if(e.sourceEventSeqs!==undefined)p.sourceEventSeqs=[];
 const d=e.data;if(e.type==='tool/result'&&Array.isArray(e.sourceEventSeqs)&&e.sourceEventSeqs.length===1&&Number.isSafeInteger(e.sourceEventSeqs[0]))p.sourceEventSeqs=[e.sourceEventSeqs[0]];
 if((machinery.has(e.type)||e.type==='tool/result')&&d?.turn!==undefined)p.data={turn:d.turn};
 if(['turn/start','turn/end','step/end'].includes(e.type)){p.data={turn:d?.turn,step:d?.step,reason:{kind:d?.reason?.kind}};return p;}
 if(e.type!=='user/message'&&e.type!=='assistant/message')return p;
 const isUser=e.type==='user/message',m=isUser?d:d?.message;
 if(isUser&&m?.source?.kind!=='user'){p.data={role:m?.role,source:{kind:timeSnapshot(e)?'runtime-context':m?.source?.kind}};
  if(pluginKind(e)&&Array.isArray(e.sourceEventSeqs)&&e.sourceEventSeqs.length<=4096&&e.sourceEventSeqs.every(Number.isSafeInteger))p.sourceEventSeqs=e.sourceEventSeqs.slice();return p;}
 const content=Array.isArray(m?.content)?m.content.map(b=>b?.type==='text'?(textBlock(b)?{type:'text',text:b.text}:{type:'text',text:typeof b.text==='string'?b.text:null,nonstandard:true}):{type:['thinking','reasoning'].includes(b?.type)?'thinking':'non-text'}):null;
 const probe={id:m?.id,role:m?.role,source:m?.source,content:[{type:'text',text:'x'}]};
 const msg={id:typeof m?.id==='string'&&m.id?'id':null,role:m?.role,source:{kind:isUser?(user(probe)===null?'invalid-owner':'user'):m?.source?.kind},content};
 if(isUser){if(msg.source.kind==='invalid-owner'){msg.source={kind:'user',unverified:true};}if(user(m)===null)msg.nonstandard=true;if(content?.some(b=>b.type==='text')&&content.reduce((n,b)=>n+(b.text?.length??0),0)>MAX_MESSAGE)noteLongProjection(m,msg);p.data=msg;}
 else {const last=Array.isArray(d?.stream)?d.stream.at(-1):null;p.data={turn:d?.turn,step:d?.step,interrupted:!!d?.interrupted,message:msg,stream:[{type:last?.type,chunk:{type:last?.chunk?.type,reason:last?.chunk?.reason}}]};}
 return p;
}
function collectSelected(s,derived){
 const start=s.inheritedEventCount,stop=s.seq,turns=[],references=[],longBudget={left:4*1024*1024};
 if(!Number.isSafeInteger(stop)||stop<start||stop-start>262144)return {status:'limit'};
 const audit=quarantineIndex(s,start,stop,262144);if(audit.status)return audit;
 const reviewSeqs=[];let historyContext=false;
 let skippedCount=0,units=0,checkedSources=0,t=null,ownChat=false;
 for(let i=start;i<stop;i++){
  const e=own(s,i);if(!e)return {status:'unverified_source'};
  if(!['turn/start','turn/end','user/message','assistant/message'].includes(e.type))continue;
  if(audit.rewrites.has(i)){skippedCount++;continue;}
  if(pluginKind(e)&&e.surfaceOp?.op==='replace'){
   // Bound repeated overlapping ranges without admitting a partially audited log.
   if(Array.isArray(e.sourceEventSeqs)&&(checkedSources+=e.sourceEventSeqs.length)>262144)return {status:'limit'};
   if(pluginReplacement(s,e)){if(t)t.mixed=true;skippedCount++;continue;}
  }
  // Non-chat tool results can legitimately link their request position. Only
  // authored message surfaces can carry a withdrawal we might otherwise miss.
  if(e.sourceEventSeqs!==undefined||e.surfaceOp&&e.surfaceOp!=='append')return {status:'unverified_source'};
  if(e.type==='turn/start'){t={turn:e.data.turn,users:[],answers:[],mixed:false,withheld:audit.bad.has(i)};continue;}
  const isUser=e.type==='user/message',isAnswer=e.type==='assistant/message';
  if(isUser||isAnswer){
   const m=isUser?e.data:e.data?.message;
   if(isUser&&(timeSnapshot(e)||['runtime-context','skill-catalog'].includes(m?.source?.kind)))continue;
   if(isUser&&m?.source?.kind!=='user'){if(t)t.mixed=true;skippedCount++;continue;}
   ownChat=true;
   if(!native(e)||!Array.isArray(m?.content)||m.role!==(isUser?'user':'assistant')){if(isUser)return {status:'unverified_source'};skippedCount++;continue;}
   if(!isUser&&(derived||m.source?.kind!=='model'||e.data.interrupted||!t||t.turn!==e.data.turn)){skippedCount++;continue;}
   const blocks=m.content.filter(b=>b?.type==='text');
   if(blocks.some(b=>typeof b.text!=='string'))return {status:'unverified_source'};
   const strs=blocks.map(b=>b.text),length=strs.reduce((n,x)=>n+x.length,0);units+=length;if(units>32*1024*1024)return {status:'limit'};
   // Never truncate a possible withdrawal. If a single owner message cannot be
   // inspected within policy limits, refuse the transaction rather than a prefix.
   if(length>MAX_MESSAGE){if(isUser){const status=checkLongOwner(m,strs,length,longBudget);if(status)return {status};if(t)t.withheld=true;}skippedCount++;continue;}
   const text=strs.join(''),parts=strs.length===1?strs:[...strs,text,strs.join('\n')];if(isUser){
     if(user({id:m.id,role:m.role,source:m.source,content:[{type:'text',text}]})===null&&text.trim())return {status:'unverified_source'};
     const veto=parts.filter(x=>x.trim()&&boundary(x));
     if(veto.length){if(!t||!veto.every(x=>reviewable(x,historyContext)))return {status:'privacy_boundary'};
      if(reviewSeqs.length>=512)return {status:'limit'};reviewSeqs.push(i);t.withheld=true;skippedCount++;continue;}
    }
    if(text.trim())historyContext=historyObject.test(text);
   if(isUser&&parts.some(x=>x.trim()&&privateText(x))){if(t)t.withheld=true;skippedCount++;continue;}
   if(isUser&&user({id:m.id,role:m.role,source:m.source,content:[{type:'text',text}]})===null)return {status:'unverified_source'};
   if(!text.trim()||controls.has(text)||blocks.some(b=>!textBlock(b))||(!isUser&&privateText(text))){if(isUser&&t)t.mixed=true;skippedCount++;continue;}
   const item={seq:i,ts:e.time,text,role:m.role,kind:derived?'derived-own-user-text':isUser?'visible-user-text':'visible-assistant-text'};
   if(!t){references.push({...item,userSeq:i,userTs:e.time});continue;}
   if(isUser)t.users.push({...item,strict:user(m)!==null});else t.answers.push(item);continue;
  }
  if(e.type!=='turn/end')continue;
  if(!t||t.withheld||t.turn!==e.data.turn||e.data.reason?.kind!=='completed'||!t.users.length){skippedCount+=(t?.users.length??0)+(t?.answers.length??0);t=null;continue;}
  const u=t.users[0],strict=!derived&&!t.mixed&&t.users.length===1&&u.strict;
  const a=t.answers.at(-1);let strictAnswer=false;
  if(strict){const row={user:u};if(a&&a.seq===i-2&&a.seq>u.seq&&final(own(s,i-2),own(s,i-1),e)===a.text){row.assistant=a;strictAnswer=true;}turns.push(row);}
  else for(const v of t.users)references.push({...v,userSeq:v.seq,userTs:v.ts});
  // Never infer an assistant's owner from an agent/tool/multi-owner input.
  for(const v of t.answers){if(v===a&&strictAnswer)continue;if(t.users.length===1&&!t.mixed&&v.seq>u.seq)references.push({...v,userSeq:u.seq,userTs:u.ts});else skippedCount++;}
  t=null;
 }return {turns,references,reviewSeqs,inheritedOnly:start>0&&!ownChat,skippedCount:skippedCount+(t?.users.length??0)+(t?.answers.length??0)};
}
export function importSelected(s,db,getSince,approval){
 const counts={inserted:0,referenceCount:0,skippedCount:0,inheritedCount:Number.isSafeInteger(s?.inheritedEventCount)?s.inheritedEventCount:0};
 if(!s?.id||s.id!==s.header?.id||!path.isAbsolute(s.header.cwd??'')||!Number.isSafeInteger(s.inheritedEventCount)||s.inheritedEventCount<0)return {...counts,status:'unverified_source'};
 const st=db.archiveStatus(),since=getSince();if(!st.enabled||!Number.isSafeInteger(since)||since<0)return {...counts,status:'disabled'};
 const scan=collectSelected(s,!clean(s));if(scan.status)return {...counts,status:scan.status};
 const now=getSince();if(!Number.isSafeInteger(now)||now<0)return {...counts,status:'disabled'};
 const seqs=scan.reviewSeqs;
 if(seqs.length||approval!==undefined){const a=approval?.approvedSeqs;if(!seqs.length||!Array.isArray(a)||a.length!==seqs.length||!seqs.every((n,i)=>a[i]===n))return {...counts,status:'privacy_review',reviewSeqs:seqs};}
 const result=db.archiveImportSelected({epoch:st.epoch,sid:s.id,turns:scan.turns,references:scan.references,since:Math.max(since,now)});
 return {status:'ok',...result,inheritedCount:counts.inheritedCount,inheritedOnly:scan.inheritedOnly,skippedCount:scan.skippedCount+result.skippedCount,destination:'archive_only'};
}
export function registerImport(ctx,withStore,{enabled=false,getImportSince=()=>0}={}){
 if(enabled!==true)return;
 const claims=new WeakMap();const profile=()=>ctx.get('profileContext')?.name;
 const bound=(s,f)=>clean(s)&&ctx.sessions.get(s.id)===s&&profile()===f.profile&&fs.realpathSync.native(s.header.cwd)===f.project;
 ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
  const s=ctx.sessions.get(agent?.id);if(!s)return;const prior=claims.get(s);claims.delete(s);
  if(!clean(s)||!Number.isSafeInteger(turn)||!profile())return;
  const f={turn,grant:false};claims.set(s,f);
  if(prior?.turn===turn||!isImportCommand(user(message)))return;
  try{Object.assign(f,{agent,id:message.id,profile:profile(),project:fs.realpathSync.native(s.header.cwd),grant:true});}catch{f.grant=false;}
 });
 ctx.on('session/event',(s,ev)=>{
  const f=claims.get(s);if(!f?.grant)return;
  try{const e=own(s,ev.seq);if(!e||e.type!==ev.type||!bound(s,f)||e.type==='turn/end'||e.type==='turn/start'&&e.data.turn!==f.turn){f.grant=false;return;}
   if(e.type==='user/message'&&!timeSnapshot(e)&&!['runtime-context','skill-catalog'].includes(e.data?.source?.kind)){
    if(f.seq!==undefined||!native(e)||e.data.id!==f.id||!isImportCommand(user(e.data))){f.grant=false;return;}
    f.seq=e.seq;const st=withStore(s,false,db=>db.archiveStatus());f.epoch=st===undefined?'default-daily':st.enabled?st.epoch:null;
   }
  }catch{f.grant=false;}
 });
 ctx.tools.register({name:'stm_import_session',description:'Only on the owner’s current exact command 确认导入本会话可见原文, call {} to import the permitted visible archive of this original session. No session selector. Report the returned status and inserted count; never report a curated fact.',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]},execute(args,exec){
  try{const s=ctx.sessions.get(exec?.agent?.id),f=claims.get(s),e=f?.seq===undefined?null:own(s,f.seq);
   if(!exact(args)||Array.isArray(args)||!f?.grant||!bound(s,f)||f.agent!==exec.agent||exec.signal?.aborted||!e||!native(e)||e.type!=='user/message'||e.data.id!==f.id||!isImportCommand(user(e.data)))return JSON.stringify(denied());
   if(!f.epoch)return JSON.stringify({status:'disabled'});
   const boundary=getImportSince();if(!Number.isSafeInteger(boundary)||boundary<0)return JSON.stringify({status:'disabled'});
   if(f.receipt)return JSON.stringify(f.receipt);
   const scan=collect(s,f.seq);if(!scan.turns)return JSON.stringify(scan);
   const out=withStore(s,true,db=>{const st=db.archiveStatus();if(!st.enabled||st.epoch!==f.epoch)return {status:'disabled'};
    const since=getImportSince();if(!Number.isSafeInteger(since)||since<0)return {status:'disabled'};
    const inserted=db.archiveImportTurns({epoch:f.epoch,sid:s.id,turns:scan.turns,since});return {status:'ok',inserted,scope:'this_original_session',destination:'archive_only'};});
   if(out.status==='ok')f.receipt=out;return JSON.stringify(out);
  }catch{return JSON.stringify({status:'unavailable'});}
 }});
}
