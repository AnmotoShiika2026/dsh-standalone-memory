import fs from 'node:fs';
import {createHash} from 'node:crypto';
const digest=text=>createHash('sha256').update(text).digest('hex');
import {loadedSession,profileContext,isLoadedSession} from '../host/host-adapter.mjs';
import {nativeUserText as user,nativeUserAppend} from '../host/native-user.mjs';
import rules from './private-policy.cjs';
import policy from '../../auto-policy.cjs';
import vault from './private-vault.cjs';

const ttl=5*60_000;
const offer='检测到这轮可能含有私密信息。不要复述原话。告诉用户这条原话不会进入普通记忆，默认不保存；仅当用户下一条单独回复「确认加密保存」才会将整条原话保存到本机加密库。也可以回复「不保存私密信息」。同时说明加密记录不随普通记忆删除或插件卸载清除，且不会从宿主聊天记录移除。';
const report='这是私密记录确认指令。先调用 stm_private_status {} 核实结果，不复述原话，不根据用户指令猜测保存状态。';
const binding=(ctx,s)=>{
 const p=profileContext(ctx),h=s?.header;
 if(!p?.name||!p.dir||!h||h.id!==s.id||s.inheritedEventCount!==0||h.origin||h.parentSession||h.isSeeded)return null;
 return JSON.stringify([p.name,fs.realpathSync.native(p.dir),fs.realpathSync.native(h.cwd)]);
};
export function registerPrivateMemory(ctx,save=vault.savePrivateMemory,platform=process.platform){
  if(platform!=='win32')return; // Ordinary archive filtering remains active.
 if(typeof ctx.systemPrompt?.context!=='function')return; // Cannot offer informed consent on this host.
 const claims=new WeakMap(),pending=new WeakMap(),frames=new WeakMap();
 const match=(s,f)=>isLoadedSession(ctx,s)&&binding(ctx,s)===f.bound;
 ctx.on('agent/inbox/claimed',({agent,message,turn})=>{
  const s=loadedSession(ctx,agent.id);if(!s)return;
  frames.delete(s);
  try{const bound=binding(ctx,s);if(!bound)return;
   const multi=claims.get(s)?.turn===turn;
   if(multi)pending.delete(s);
   claims.set(s,{agent,turn,id:message.id,raw:user(message),bound,multi});
  }catch{pending.delete(s);claims.delete(s);}
 });
 ctx.on('agent/pre-step',async(p,next)=>{
  const d=await next();
  if(ctx.isActive?.()===false)return d;
  const s=loadedSession(ctx,p.agent.id),c=claims.get(s);
  if(!s||!c||c.turn!==p.turn||c.agent!==p.agent||c.multi||c.used)return d;
  if(d.kind!=='enter'||p.messages.length!==1||d.messages.filter(m=>m.source?.kind==='user').length!==1||![p.messages[0],d.messages.find(m=>m.source?.kind==='user')].every(m=>m?.id===c.id&&user(m)===c.raw&&typeof c.raw==='string')){if(p.messages.length)pending.delete(s);return d;}
  try{
   if(!match(s,c))return d;
   c.admitted=true;
   const verdict=rules.privateDecision(c.raw);
   const offerable=c.raw.length<=16000&&c.raw.isWellFormed()&&rules.hasPrivateData(c.raw)&&policy.historyDirective(c.raw,'private-consent')==='allow';
   if(verdict||offerable)frames.set(s,{bound:c.bound,agent:c.agent,turn:c.turn,offer:offerable,projected:false});
  }catch{pending.delete(s);frames.delete(s);}
  return d;
 });
 ctx.on('session/event',(s,e)=>{
  if(e.type==='turn/end'){
   frames.delete(s);claims.delete(s);const p=pending.get(s);
   if(p&&p.turn===e.data?.turn){if(p.offered&&e.data?.reason?.kind==='completed')p.completed=true;else pending.delete(s);}
   return;
  }
  if(e.type!=='user/message'||e.data?.source?.kind!=='user')return;
  const prior=pending.get(s),c=claims.get(s),projected=frames.get(s)?.projected===true;pending.delete(s);frames.delete(s);
  try{
   if(!c?.admitted||c.used||!match(s,c)||!s.isOwnSeq(e.seq)||!nativeUserAppend(e)||e.data.id!==c.id||user(e.data)!==c.raw||user(s.eventAt(e.seq)?.data)!==c.raw)return;
   c.used=true;
   const verdict=rules.privateDecision(c.raw);
   if(verdict){
    const f={...c,receipt:Promise.resolve(verdict==='decline'?'declined':'no_pending')};frames.set(s,f);
    if(verdict==='save'&&prior?.completed&&prior.bound===c.bound&&prior.agent===c.agent&&prior.turn<c.turn&&Date.now()<prior.until){
     const [,profileDir,workspaceId]=JSON.parse(c.bound);
     const original=s.eventAt(prior.seq), text=user(original?.data);
     if(s.isOwnSeq(prior.seq)&&nativeUserAppend(original)&&original.data.id===prior.id&&typeof text==='string'&&digest(text)===prior.digest&&rules.hasPrivateData(text)&&policy.historyDirective(text,'private-consent')==='allow'){
      f.receipt=Promise.resolve().then(()=>match(s,c)&&frames.get(s)===f?save({profileDir,workspaceId,sessionId:s.id,text}):null).then(r=>r?.saved===true?'saved':'unavailable',()=> 'unavailable');
     }
    }
   }else if(c.raw.length<=16000&&c.raw.isWellFormed()&&rules.hasPrivateData(c.raw)&&policy.historyDirective(c.raw,'private-consent')==='allow'){
    pending.set(s,{seq:e.seq,id:c.id,digest:digest(c.raw),bound:c.bound,turn:c.turn,agent:c.agent,until:Date.now()+ttl,offered:projected});frames.set(s,{bound:c.bound,agent:c.agent,turn:c.turn,offer:true});
   }
  }catch{/* No plaintext fallback or logs. */}
 });
 ctx.systemPrompt.context({name:'standalone-memory:private-consent',order:949,interpolate:false,text:({scope})=>{
  const s=loadedSession(ctx,scope?.id),f=frames.get(s);
  try{if(!f||f.agent!==scope||!match(s,f))return '';
   if(!f.offer)return report;
   const p=pending.get(s);
   if(p&&p.turn===f.turn&&Date.now()<p.until){p.offered=true;return offer;}
   const c=claims.get(s);if(c?.admitted&&!c.used&&c.turn===f.turn){f.projected=true;return offer;}
   return '';
  }catch{return '';}
 }});
 ctx.tools.register({name:'stm_private_status',description:'仅在当前私密记录确认指令之后读取结果。不能写入或读取私密原话。',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]},async execute(args,exec){
  const nope=JSON.stringify({status:'not_requested'});
  try{if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length)return nope;
   const s=loadedSession(ctx,exec?.agent?.id),f=frames.get(s);
   if(!f?.receipt||f.agent!==exec.agent||!match(s,f)||exec.signal?.aborted)return nope;
   const status=await f.receipt;
   return frames.get(s)===f&&match(s,f)&&!exec.signal?.aborted?JSON.stringify({status}):nope;
  }catch{return nope;}
 }});
}
