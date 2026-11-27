import path from 'node:path';import {ImportReadLimit} from './profile-directory.mjs';
import {nativeUserAppend,nativeUserText} from './native-user.mjs';import {importSelected} from './import-host.mjs';
const ok=data=>({ok:true,data}),fail=error=>({ok:false,error});
const pageOf=(rows,page)=>({items:rows.slice((page-1)*20,page*20),page,nextPage:page*20<rows.length?page+1:null});
export const groupedOps=new Set(['workspaces','workspaceSessions','verifySessions','setSessionIsolation','importSessions']);
export async function groupedRequest(op,request,a,{directory,use,manualImport,signal,config,getSince}){
 if(!directory||request.sessionId!==undefined||!a||Array.isArray(a)||![Object.prototype,null].includes(Object.getPrototypeOf(a)))return fail('invalid_request');
 const verify=op==='verifySessions',write=op==='setSessionIsolation'||op==='importSessions',allowed=verify?['workspaceId','sessionIds','purpose']:op==='workspaces'?['page','purpose']:op==='workspaceSessions'?['workspaceId','page','purpose']:op==='importSessions'?['workspaceId','sessionIds','manualImportTokens']:['workspaceId','sessionIds','enabled'];
 if(a.purpose!==undefined&&!['isolation','import'].includes(a.purpose)||Object.keys(a).some(k=>!allowed.includes(k))||request.confirm!==undefined&&typeof request.confirm!=='boolean'||a.page!==undefined&&(!Number.isSafeInteger(a.page)||a.page<1||a.page>1000000)||op!=='workspaces'&&(typeof a.workspaceId!=='string'||!/^[0-9a-f]{64}$/u.test(a.workspaceId)))return fail('invalid_request');
 if(write||verify){if(verify&&request.confirm!==undefined)return fail('invalid_request');if(!Array.isArray(a.sessionIds)||!a.sessionIds.length||a.sessionIds.length>20||new Set(a.sessionIds).size!==a.sessionIds.length||!a.sessionIds.every(id=>typeof id==='string'&&id.trim()&&id.isWellFormed()&&id.length<=512)||op==='setSessionIsolation'&&typeof a.enabled!=='boolean')return fail('invalid_request');if(write&&request.confirm!==true)return fail('confirmation_required');}
 const tokens=a.manualImportTokens;if(tokens!==undefined&&(!tokens||Array.isArray(tokens)||![Object.prototype,null].includes(Object.getPrototypeOf(tokens))||!Object.keys(tokens).length||Object.entries(tokens).some(([id,v])=>!a.sessionIds.includes(id)||typeof v!=='string'||!/^[0-9a-f]{64}$/u.test(v))))return fail('invalid_request');
 if(op==='importSessions'&&config.conversationArchive===false)return fail('disabled');const managing=verify||write||a.purpose!==undefined;const groups=managing?await directory.managementGroups(verify||write?{verify:true,sessionIds:a.sessionIds}:undefined):await directory.groups(),page=a.page??1;
 if(op==='workspaces'){
  const result=pageOf([...groups.values()].sort((a,b)=>a.cwd.localeCompare(b.cwd)||a.workspaceId.localeCompare(b.workspaceId)),page);
  const items=await Promise.all(result.items.map(async group=>{
   const {workspaceId,cwd,sessions}=group;
   const nativeTitle=managing?group.displayName:await directory.workspaceTitle(cwd);
   return {workspaceId,cwd,count:sessions.length,displayName:nativeTitle||path.basename(cwd)||cwd};
  }));
  return ok({...result,items});
 }
 const group=groups.get(a.workspaceId);if(!group)return fail('session_unavailable');const globalIsolated=config.sessionIsolation===true;
 if(verify){
  const byId=new Map(group.sessions.map(s=>[s.id,s])), ids=a.sessionIds.filter(id=>byId.get(id)?.actionable===true);
  const flags=ids.length?directory.flags(group.cwd,ids):[],isolated=new Map(ids.map((id,i)=>[id,!!flags[i]]));
  const items=a.sessionIds.map(id=>isolated.has(id)?{id,actionable:true,reason:null,sessionIsolated:isolated.get(id)}:{id,actionable:false,reason:byId.get(id)?.reason??'session_unavailable',...(a.purpose==='import'&&config.conversationArchive!==false&&directory.issueManual?{manualImportToken:directory.issueManual(byId.get(id))}:{})});
  return ok({workspaceId:a.workspaceId,items,verified:ids.length,unverified:items.length-ids.length});
 }
 if(op==='workspaceSessions'){const p=pageOf(group.sessions,page),ids=p.items.filter(s=>!managing||s.actionable===true).map(s=>s.id),flags=ids.length?directory.flags(group.cwd,ids):[],values=new Map(ids.map((id,i)=>[id,!!flags[i]]));return ok({...p,workspaceId:a.workspaceId,items:p.items.map(({id,title,loaded,actionable,reason})=>({id,title,loaded,...(managing?{actionable,reason}:{}),...(values.has(id)?{sessionIsolated:values.get(id),globalIsolated,isolated:globalIsolated||values.get(id)}:{})}))});}
 const byId=new Map(group.sessions.map(s=>[s.id,s])),rows=a.sessionIds.map(id=>byId.get(id));const manual=id=>tokens&&Object.hasOwn(tokens,id);
 if(op==='importSessions'){
  const items=[];for(const [i,id] of a.sessionIds.entries()){
   const row=rows[i],one=async()=>{
    if(signal?.aborted)return {status:'stale_session'};if(config.conversationArchive===false)return {status:'disabled'};
    if(manual(id)?!manualImport||!row||!['profile_unverified','derived_session'].includes(row.reason):row?.actionable!==true)return {status:row?.reason??'session_unavailable'};
    const s=manual(id)?await directory.resolveManual(row,tokens[id],signal):await directory.resolve(row,{forImport:true,abort:signal});
    if(!s||s.id!==id||!Number.isSafeInteger(s.seq)||s.seq<0)return {status:'session_unavailable'};
    if(!(manual(id)?await directory.recheckManual(s):await directory.recheck(s))||!(manual(id)?directory.validManual(s):directory.valid(s))||signal?.aborted)return {status:'stale_session'};
    if(config.conversationArchive===false)return {status:'disabled'};return manual(id)?manualImport(s):use(s,true,db=>importSelected(s,db,getSince));
   };
   let r;try{r=await one();}catch(e){r={status:e instanceof ImportReadLimit?'limit':signal?.aborted?'stale_session':e?.name==='TimeoutError'?'timeout':'unavailable'};}items.push({id,status:r.status,inserted:r.inserted??0,referenceCount:r.referenceCount??0,skippedCount:r.skippedCount??0,inheritedCount:r.inheritedCount??0,inheritedOnly:r.inheritedOnly===true});
  }
  const sum=k=>items.reduce((n,r)=>n+r[k],0);return ok({items,inserted:sum('inserted'),referenceCount:sum('referenceCount'),skippedCount:sum('skippedCount'),inheritedCount:sum('inheritedCount')});
 }
 if(rows.some(r=>r?.actionable!==true))return fail('session_unavailable');
 const sessions=[];for(const row of rows){if(signal?.aborted)return fail('stale_session');const s=await directory.resolve(row);if(!s||!Number.isSafeInteger(s.seq)||s.seq<0)return fail('session_unavailable');sessions.push(s);}
 if(!(await Promise.all(sessions.map(directory.recheck))).every(Boolean)||!sessions.every(directory.valid)||signal?.aborted)return fail('stale_session');
 return ok({updated:use(sessions[0],true,db=>db.setSessionIsolation(sessions.map(s=>({id:s.id,last:s.seq-1,verify:(n,predicate)=>{if(!Number.isSafeInteger(n)||n<0||n>=s.seq||!s.isOwnSeq(n))return false;const e=s.eventAt(n),raw=e?.seq===n&&nativeUserAppend(e)?nativeUserText(e.data):null;return typeof raw==='string'&&predicate(raw);}})),a.enabled)),globalIsolated});
}
