// rc.5's JSONL index spans profiles. A log's presence, title, UUID or cwd alone is not a profile grant.
import fs from 'node:fs';import path from 'node:path';import {dataHome} from '../host/data-home.cjs';import {createHash,randomBytes} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';
import {projectSelectedEvent} from '../imports/import-host.mjs';
import isolation from '../storage/session-isolation.cjs';
import {assertWorkspaceFormat} from '../storage/workspace-format.cjs';
import {assertProfileFormat,RECEIPTS} from '../storage/profile-format.cjs';
import {observeCapability} from '../host/diagnostics.mjs';
import archive from '../archive/archive-store.cjs';
import {profileContext,sessionsService,loadedSession,isLoadedSession,readSessionPersistence,cachedSessionTitle,workspaceRegistry} from '../host/host-adapter.mjs';
const MAX_IMPORT_EVENTS=262144,MAX_IMPORT_UNITS=32*1024*1024,PAGE=128;
export class ImportReadLimit extends Error{}
// Count strings without serializing them or allocating another payload-sized copy. Charge
// container/field overhead too, so millions of tiny blocks cannot evade the text bound.
function units(v,left){if(left<0)throw new ImportReadLimit();if(typeof v==='string')return v.length+1;if(!v||typeof v!=='object')return 1;let used=1;for(const k in v)if(Object.hasOwn(v,k)){used+=3+k.length+units(v[k],left-used);if(used>left)throw new ImportReadLimit();}return used;}
async function selectedPages(h,first,signal,current){const events=[];let left=MAX_IMPORT_UNITS;for(;;){signal.throwIfAborted();if(!current())return null;const {events:page}=await h.read(first+events.length,PAGE,{signal});signal.throwIfAborted();if(!current()||!Array.isArray(page)||page.length>PAGE)return null;if(events.length+page.length>MAX_IMPORT_EVENTS)throw new ImportReadLimit();for(const raw of page){if(raw?.seq!==first+events.length)return null;const e=projectSelectedEvent(raw);left-=units(e,left);if(left<0)throw new ImportReadLimit();events.push(e);}if(page.length<PAGE)return events;}}
export const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const title=t=>typeof t==='string'&&t.trim()&&t.isWellFormed()&&t.length<=4096?t:null;
const absHome=()=>{const h=dataHome();if(!path.isAbsolute(h))throw Error('Absolute home required');return path.join(h,'data','dsh-standalone-memory');};
const rc=s=>fs.realpathSync.native(s);
export const rootSession=s=>!!s&&s.id===s.header?.id&&typeof s.id==='string'&&s.id.trim()&&s.id.length<=512&&!s.header.origin&&!s.header.parentSession&&!s.header.isSeeded&&!(s.header.delegationDepth>0)&&s.inheritedEventCount===0&&path.isAbsolute(s.header.cwd??'');
// Observe a freshly born log, not session/created alone (also emitted on restoration).
export function profileReceipts(ctx){const profile=profileContext(ctx),owner=profile?.name,profileDir=profile?.dir,dir=absHome(),file=path.join(dir,'catalog-'+hash(owner)+'.sqlite');
 // bindProfile records storage rejection. A denied catalogue scope must
 // neither touch receipts nor propagate the failure into conversation events.
 function same(){
   try {
     const now=profileContext(ctx);
     return typeof owner==='string'&&!!owner.trim()&&now?.name===owner&&now.dir===profileDir;
   } catch { return false; }
 }
 const dbCall=(write,fn)=>{
   if(!same())return;
   try{
     let created=false;
     if(!fs.existsSync(file)){
       if(!write)return;
       fs.mkdirSync(dir,{recursive:true,mode:0o700});
       try{fs.closeSync(fs.openSync(file,'wx',0o600));created=true;}catch(error){if(error.code!=='EEXIST')throw error;}
     }
     const db=new DatabaseSync(file,{readOnly:!write});
     try{
       db.exec(write?'PRAGMA busy_timeout=3000; BEGIN IMMEDIATE':'BEGIN');
       assertProfileFormat(db,'receipts',{created});
       if(created){db.exec(RECEIPTS);assertProfileFormat(db,'receipts');}
       const result=fn(db);
       db.exec('COMMIT');
       return result;
     }finally{db.close();}
   }catch(error){
     observeCapability(ctx,'storage','unavailable','operation');
     throw error;
   }
 };
 // Only the fresh import-management page may query the workspace database.
 // Persist no badge or receipt: forgetting the last reference clears it.
 const imported=(cwd,ids,globalIsolated)=>{
  const current=profileContext(ctx);if(!same()||current?.dir!==profileDir)throw Error('Profile changed');
  try{if(rc(cwd)!==cwd)return [];}catch{return [];}
  const file=path.join(dir,hash([owner,cwd])+'.sqlite');if(!fs.existsSync(file))return [];
  const db=new DatabaseSync(file,{readOnly:true});try{
   db.exec('PRAGMA busy_timeout=3000; BEGIN');
   assertWorkspaceFormat(db);
   const hasTable=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
   if(!hasTable.get('import_reference_v1'))return [];
   if(!ids.length)return [];
   // Match the per-session log, including management-only rows; never union domains.
   const scope=globalIsolated===true?'r.privateScope':hasTable.get('isolated_session_v1')
    ?'CASE WHEN EXISTS(SELECT 1 FROM isolated_session_v1 i WHERE i.workspace=w.cwd AND i.sid=r.sid) THEN r.privateScope ELSE w.cwd END':'w.cwd';
   const rows=db.prepare(`WITH workspace(cwd) AS (VALUES (?)), requested(sid,privateScope) AS (VALUES ${ids.map(()=>'(?,?)').join(',')})
    SELECT r.sid FROM requested r CROSS JOIN workspace w WHERE EXISTS(SELECT 1 FROM import_reference_v1 a WHERE a.project=${scope} AND a.sid=r.sid AND ${archive.visible})`
   ).all(cwd,...ids.flatMap(id=>[id,isolation.domain(cwd,id)]));
   const found=new Set(rows.map(r=>r.sid));return ids.map(id=>found.has(id));
  }finally{db.close();}
 };
 const referencePage=(cwd,id,page,globalIsolated)=>{
   if(!same()||profileContext(ctx)?.dir!==profileDir||rc(cwd)!==cwd)throw Error('Reference scope changed');
   const file=path.join(dir,hash([owner,cwd])+'.sqlite'),empty={items:[],page,nextPage:null};
   if(!fs.existsSync(file))return empty;
   const db=new DatabaseSync(file,{readOnly:true});try{
    // Resolve the flag and read from that domain in one snapshot, with no migration.
    db.exec('PRAGMA busy_timeout=3000; BEGIN');
    assertWorkspaceFormat(db);
    const hasTable=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    if(!hasTable.get('import_reference_v1'))return empty;
    const scope=globalIsolated===true||hasTable.get('isolated_session_v1')&&isolation.selected(db,cwd,id)?isolation.domain(cwd,id):cwd;
    return archive.ArchiveStore.readReferences(db,scope,{sid:id,page});
   }finally{db.close();}
 };
 const newborn=new WeakSet();ctx.on?.('session/created',s=>{if(same()&&rootSession(s)&&isLoadedSession(ctx,s)&&s.seq===0)newborn.add(s);});
 ctx.on?.('session/event',(s,e)=>{if(!same()||!rootSession(s)||!isLoadedSession(ctx,s)||!Number.isSafeInteger(s.header.createdAt)||e?.seq!==0&&e?.type!=='session/title'||!s.isOwnSeq(e.seq))return;try{const cwd=rc(s.header.cwd),born=s.header.createdAt;dbCall(true,db=>{if(e.seq===0&&newborn.delete(s))db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?,?,NULL)').run(s.id,cwd,born);if(e.type==='session/title')db.prepare('UPDATE receipts SET title=? WHERE id=? AND cwd=? AND born=?').run(title(e.data?.title),s.id,cwd,born);});}catch{/* Catalogue failure must not interrupt a conversation. */}});
 return {owner,same,imported,referencePage,all:()=>dbCall(false,db=>db.prepare('SELECT * FROM receipts').all())??[],get:id=>dbCall(false,db=>db.prepare('SELECT * FROM receipts WHERE id=?').get(id)),flags:(cwd,ids)=>{const file=path.join(dir,hash([owner,cwd])+'.sqlite');if(!same()||!fs.existsSync(file))return [];const db=new DatabaseSync(file,{readOnly:true});try{db.exec('BEGIN');assertWorkspaceFormat(db);if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='isolated_session_v1'").get())return [];const q=db.prepare('SELECT 1 FROM isolated_session_v1 WHERE workspace=? AND sid=?');return ids.map(id=>!!q.get(cwd,id));}finally{db.close();}}};}
export function nativeDirectory(ctx,receipts){const {owner,same}=receipts,service=sessionsService(ctx),auth=new WeakMap();const loaded=id=>{if(!same())return null;const s=service.get(id);return rootSession(s)&&s.id===id&&loadedSession(ctx,id)===s?s:null;};
 const nativeTitle=(header,fallback)=>{try{return title(cachedSessionTitle(ctx,header))??title(fallback);}catch{return title(fallback);}};
 const liveRow=s=>{try{if(loaded(s.id)!==s)return null;const cwd=rc(s.header.cwd),receipt=receipts.get(s.id);return {id:s.id,cwd,title:nativeTitle(s.header,receipt?.cwd===cwd&&receipt.born===s.header.createdAt?receipt.title:null),loaded:true,s};}catch{return null;}};
 const match=(h,r)=>r&&h?.id===r.id&&h.createdAt===r.born&&rootSession({id:r.id,header:h,inheritedEventCount:0})&&rc(h.cwd)===r.cwd;
 const persist=()=>{try{return readSessionPersistence(ctx);}catch{return undefined;}};async function rows(){if(!same())throw Error('profile changed');const out=new Map();for(const s of service.list()){const row=liveRow(s);if(row)out.set(s.id,row);}const permits=new Map(receipts.all().map(r=>[r.id,r]));if(permits.size){const p=persist();if(p?.identity){const snaps=await p.list({signal:AbortSignal.timeout(10000)});if(!same()||persist()?.identity!==p.identity)throw Error('stale index');const seen=new Set();for(const snap of snaps){const id=snap.header?.id;if(out.get(id)?.loaded||service.get(id)||!permits.has(id))continue;if(seen.has(id)){out.delete(id);continue;}seen.add(id);const r=permits.get(id);try{if(snap.formatStatus==='current'&&snap.revision&&match(snap.header,r))out.set(id,{id,cwd:r.cwd,title:nativeTitle(snap.header,r.title),loaded:false,revision:snap.revision});}catch{/* Inaccessible workspace. */}}}}return [...out.values()].sort((a,b)=>a.id.localeCompare(b.id));}
 async function groups(){const m=new Map();for(const row of await rows()){const workspaceId=hash([owner,row.cwd]);if(!m.has(workspaceId))m.set(workspaceId,{workspaceId,cwd:row.cwd,sessions:[]});m.get(workspaceId).sessions.push(row);}return m;}
 // This catalogue is metadata for the two owner management pages only. Never feed
 // its rows into catalog(), select(), model tools, or a restoration/open API.
 const candidates=new WeakMap(),tickets=new Map(),manualSessions=new WeakMap();
 const lineage=h=>hash([h.origin,h.parentSession,h.isSeeded,h.delegationDepth]);
 async function managementGroups({verify=false,sessionIds=[]}={}){
  const selected=verify?new Set(sessionIds):null;
  if(!same())throw Error('profile changed');
  const p=persist(),snaps=p?.identity?await p.list({signal:AbortSignal.timeout(10000)}):[];
  if(!same()||p?.identity!==persist()?.identity)throw Error('stale index');
  const permits=new Map(receipts.all().map(r=>[r.id,r])),m=new Map(),byId=new Map(),liveIds=new Set();
  function bucket(cwd){if(typeof cwd!=='string'||!cwd.isWellFormed()||!path.isAbsolute(cwd))return null;const workspaceId=hash([owner,cwd]);if(!m.has(workspaceId))m.set(workspaceId,{workspaceId,cwd,sessions:[]});return m.get(workspaceId);}
  function add({header:h,loaded,snap,s}){
   if(!h||selected&&!selected.has(h.id))return;const id=h.id;let cwd=h.cwd,reason=null,owned=null;
   if(typeof id!=='string'||!id.trim()||!id.isWellFormed()||id.length>512){bucket(cwd);return;}
   const refs=byId.get(id)??[];
   const live=service.get(id);
   if(refs.length>1||loaded&&refs.length===1&&(refs[0].header.cwd!==cwd||refs[0].header.createdAt!==h.createdAt)||!loaded&&live)reason='ambiguous_session';
   else if(h.origin||h.parentSession||h.isSeeded||loaded&&s.inheritedEventCount!==0||h.delegationDepth>0)reason='derived_session';
   else if(!loaded&&(snap.formatStatus!=='current'||!snap.revision)||loaded&&refs[0]?.formatStatus&&refs[0].formatStatus!=='current')reason='unsupported_session';
   else if(loaded&&verify){
    // In background verification a globally restored object is not profile evidence.
    try{const r=permits.get(id);if(!match(h,r))reason='profile_unverified';else if(service.get(id)!==s)reason='ambiguous_session';else owned={id,cwd:r.cwd,loaded:true,s};}catch{reason='workspace_unavailable';}
   }
   else if(loaded){owned=liveRow(s);if(!owned)reason='workspace_unavailable';}
   else {const r=permits.get(id);try{if(match(h,r))owned={id,cwd:r.cwd,loaded:false,revision:snap.revision};else reason='profile_unverified';}catch{reason='workspace_unavailable';}}
   if(owned)cwd=owned.cwd;const g=bucket(cwd);if(!g)return;
   const r=permits.get(id);const row={...owned,id,cwd,title:verify?null:owned?.title??nativeTitle(h,owned&&r&&r.born===h.createdAt&&r.cwd===cwd?r.title:null),loaded,actionable:!reason,reason};
   const derived=reason==='derived_session',ref=refs[0];
   if((derived||reason==='profile_unverified')&&(refs.length===1&&ref.formatStatus==='current'&&ref.revision||loaded&&!refs.length)&&Number.isSafeInteger(h.createdAt)&&h.createdAt>=0){try{if(rc(cwd)===cwd&&(!ref||lineage(ref.header)===lineage(h)))candidates.set(row,{id,cwd,born:h.createdAt,revision:ref?.revision,identity:p?.identity,workspaceId:g.workspaceId,derived,lineage:lineage(h),live:loaded?s:null,seq:loaded?s.seq:null});}catch{/* unavailable workspace */}}
   if(!g.seen)g.seen=new Set();if(!g.seen.has(id)){g.seen.add(id);g.sessions.push(row);}
  }
  for(const snap of snaps){const id=snap?.header?.id;if(!byId.has(id))byId.set(id,[]);byId.get(id).push(snap);}
  for(const s of service.list()){if(s?.id===s?.header?.id&&service.get(s.id)===s){liveIds.add(s.id);add({header:s.header,loaded:true,s});}}
  for(const snap of snaps){if(!liveIds.has(snap?.header?.id)||byId.get(snap.header.id).length>1||service.get(snap.header.id)?.header.cwd!==snap.header.cwd)add({header:snap?.header,loaded:false,snap});}
  // WorkspaceRegistry supplies registered workspaces (including zero sessions)
  // and native membership hints. A registry-only session id is not a grant.
  let entities=[];try{const hints=await workspaceRegistry(ctx)?.list();if(Array.isArray(hints))entities=hints;}catch{/* Registry supplies optional display hints, not scope evidence. */}
  if(!same()||p?.identity!==persist()?.identity)throw Error('stale index');
  for(const entity of entities){const g=bucket(entity?.path);if(!g)continue;g.displayName=title(entity.title);const ids=entity.sessionIds;if(!Array.isArray(ids))continue;g.seen??=new Set();for(const id of ids){if(selected&&!selected.has(id)||typeof id!=='string'||!id.trim()||!id.isWellFormed()||id.length>512||g.seen.has(id))continue;g.seen.add(id);g.sessions.push({id,cwd:g.cwd,title:null,loaded:false,actionable:false,reason:'unsupported_session'});}}
  for(const g of m.values()){delete g.seen;g.sessions.sort((a,b)=>a.id.localeCompare(b.id));}return m;
 }
 // File upload writes only to a fresh host-declared target. Never use an uploaded cwd or list session logs here.
 async function fileTargets(){if(!same())throw Error('profile changed');const groups=new Map();function add(raw,name){try{if(typeof raw!=='string'||!path.isAbsolute(raw))return;const cwd=rc(raw),workspaceId=hash([owner,cwd]);groups.set(workspaceId,{workspaceId,cwd,displayName:title(name)??path.basename(cwd)??cwd});}catch{/* Path no longer exists. */}}
  const entities=await workspaceRegistry(ctx)?.list();if(!same())throw Error('profile changed');for(const s of service.list())if(s?.id===s?.header?.id&&service.get(s.id)===s)add(s.header.cwd);for(const e of entities??[])add(e?.path,e?.title);return groups;}
 // Owner-only namespace management. Rows here are keys for local plugin state, not session grants.
 async function isolationGroups({sessionIds}={}){
  if(!same())throw Error('profile changed');const p=persist(),identity=p?.identity,selected=sessionIds?new Set(sessionIds):null;
  const snaps=identity?await p.list({signal:AbortSignal.timeout(10000)}):[];
  const registry=workspaceRegistry(ctx);const entities=registry?await registry.list():[];
  if(!same()||persist()?.identity!==identity)throw Error('stale index');
  const groups=new Map(),locations=new Map(),invalid=new Set(),seenLogs=new Set(),paths=new Map(),headers=new Map();
  const validId=id=>typeof id==='string'&&id.trim()&&id.isWellFormed()&&id.length<=512;
  function bucket(raw){if(paths.has(raw))return paths.get(raw);let g=null;try{if(typeof raw==='string'&&path.isAbsolute(raw)&&raw.isWellFormed()){const cwd=rc(raw),workspaceId=hash([owner,cwd]);if(!groups.has(workspaceId))groups.set(workspaceId,{cwd,workspaceId,sessions:[],byId:new Map()});g=groups.get(workspaceId);}}catch{/* An unavailable workspace cannot identify a local store. */}paths.set(raw,g);return g;}
  function add(raw,id,h=null,loaded=false){if(!validId(id)||selected&&!selected.has(id))return;const g=bucket(raw);if(!g){invalid.add(id);return;}if(locations.has(id)&&locations.get(id)!==g)invalid.add(id);locations.set(id,g);
   let row=g.byId.get(id);if(!row){row={id,title:null,loaded:false,actionable:true,reason:null};g.byId.set(id,row);g.sessions.push(row);}row.loaded||=loaded;if(h&&!selected)row.title??=nativeTitle(h,null);}
  for(const snap of snaps){const h=snap?.header;if(!h)continue;if(seenLogs.has(h.id))invalid.add(h.id);seenLogs.add(h.id);headers.set(h.id,h);add(h.cwd,h.id,h);}
  for(const s of service.list()){const h=s?.header;if(!h||h.id!==s.id||service.get(s.id)!==s){invalid.add(s?.id);invalid.add(h?.id);continue;}if(headers.has(s.id)&&headers.get(s.id).createdAt!==h.createdAt)invalid.add(s.id);add(h.cwd,s.id,h,true);}
  for(const entity of entities){const g=bucket(entity?.path);if(g)g.displayName=title(entity.title);if(Array.isArray(entity?.sessionIds))for(const id of entity.sessionIds)add(entity.path,id);}
  for(const g of groups.values()){delete g.byId;for(const r of g.sessions)if(invalid.has(r.id)){r.actionable=false;r.reason='ambiguous_session';}g.sessions.sort((a,b)=>a.id.localeCompare(b.id));}return groups;
 }
 // Resolve presentation metadata only for an already authorized, paginated query row.
 async function workspaceTitle(cwd){
  if(!same())throw Error('profile changed');
  let entity;
  try{entity=await workspaceRegistry(ctx)?.resolveByPath?.(cwd);}catch{/* Missing workspace metadata falls back to the path label. */}
  if(!same())throw Error('profile changed');
  return entity?.path===cwd?title(entity.title):null;
 }
 // A short-lived one-shot ticket authorizes only an owner-confirmed import, never select()/owns().
 const manualCurrent=c=>!!c&&same()&&persist()?.identity===c.identity&&(service.get(c.id)??null)===c.live&&(!c.live||c.live.seq===c.seq&&manualHeader(c.live.header,c))&&rc(c.cwd)===c.cwd;
 function issueManual(row){const c=candidates.get(row);if(!manualCurrent(c))return;while(tickets.size>=256)tickets.delete(tickets.keys().next().value);const token=randomBytes(32).toString('hex');tickets.set(token,{...c,expires:Date.now()+300000});return token;}
 const manualHeader=(h,c)=>h?.id===c.id&&h.createdAt===c.born&&h.cwd===c.cwd&&lineage(h)===c.lineage&&(c.derived||match(h,c));
 const validManual=s=>manualCurrent(manualSessions.get(s));
 async function recheckManual(s){const c=manualSessions.get(s);if(!manualCurrent(c))return false;if(c.live&&!c.revision)return true;const snap=await persist().stat(c.id,{signal:AbortSignal.timeout(5000)});return manualCurrent(c)&&snap?.formatStatus==='current'&&snap.revision===c.revision&&manualHeader(snap.header,c);}
 async function resolveManual(row,token,abort){const c=tickets.get(token),now=candidates.get(row);tickets.delete(token);
  if(!now||!c||Date.now()>=c.expires||!manualCurrent(c)||['id','cwd','born','workspaceId','revision','identity','lineage','derived','live','seq'].some(k=>now[k]!==c[k]))return null;
  const p=persist(),signal=abort?AbortSignal.any([abort,AbortSignal.timeout(60000)]):AbortSignal.timeout(60000);
  if(c.live&&!c.revision){const src=c.live,first=src.inheritedEventCount;if(!Number.isSafeInteger(first)||first<0||!Number.isSafeInteger(c.seq)||c.seq<first||!c.derived&&first!==0)return null;if(c.seq-first>MAX_IMPORT_EVENTS)throw new ImportReadLimit();
   const handle={read:(start,n)=>{const events=[];for(let i=start;i<Math.min(c.seq,start+n);i++){if(!src.isOwnSeq(i))return {};events.push(src.eventAt(i));}return {events};}};
   const events=await selectedPages(handle,first,signal,()=>manualCurrent(c));if(!events)return null;const s={id:c.id,referenceOnly:true,header:{...src.header},seq:c.seq,inheritedEventCount:first,isOwnSeq:n=>Number.isSafeInteger(n)&&n>=first&&n<c.seq,eventAt:n=>events[n-first]};manualSessions.set(s,c);return validManual(s)?s:null;}
  const snap=await p.stat(c.id,{signal});
  if(signal.aborted||!manualCurrent(c)||snap?.formatStatus!=='current'||snap.revision!==c.revision||!manualHeader(snap.header,c))return null;
  const h=await p.open(c.id,'read',{signal});let first,events;try{first=h.inheritedEventCount;if(signal.aborted||!manualCurrent(c)||h.id!==c.id||h.access!=='read'||!Number.isSafeInteger(first)||first<0||first>Number.MAX_SAFE_INTEGER-MAX_IMPORT_EVENTS||!c.derived&&first!==0||c.live&&first!==c.live.inheritedEventCount||!manualHeader(h.header,c))return null;
   // Never read or expose the inherited prefix: its source may be in a different privacy domain.
   events=await selectedPages(h,first,signal,()=>manualCurrent(c));if(!events)return null;
  }finally{await h.close();}
  const seq=first+events.length;if(c.live&&seq!==c.seq)return null;
  const s={id:c.id,referenceOnly:true,header:snap.header,inheritedEventCount:first,seq,isOwnSeq:n=>Number.isSafeInteger(n)&&n>=first&&n<seq,eventAt:n=>Number.isSafeInteger(n)&&n>=first&&n<seq?events[n-first]:undefined};manualSessions.set(s,c);return !signal.aborted&&await recheckManual(s)?s:null;
 }
 const valid=s=>{const c=auth.get(s);if(!c)return loaded(s?.id)===s;const r=receipts.get(s.id);return same()&&persist()?.identity===c.identity&&!service.get(s.id)&&match(s.header,r)&&r.cwd===c.cwd;};
 const recheck=async s=>{if(!valid(s))return false;const c=auth.get(s);if(!c)return true;const snap=await persist().stat(s.id,{signal:AbortSignal.timeout(5000)});return snap?.revision===c.rev&&snap.formatStatus==='current'&&valid(s)&&match(snap.header,receipts.get(s.id));};
 async function resolve(row,{forImport=false,abort}={}){if(row.loaded)return loaded(row.id)===row.s&&rc(row.s.header.cwd)===row.cwd?row.s:null;const p=persist(),r=receipts.get(row.id),signal=abort?AbortSignal.any([abort,AbortSignal.timeout(60000)]):AbortSignal.timeout(forImport?60000:15000),current=()=>same()&&persist()?.identity===p?.identity&&!service.get(row.id);if(!r||!p?.identity||r.cwd!==row.cwd||!current())return null;const snap=await p.stat(row.id,{signal});if(!current()||snap?.revision!==row.revision||snap.formatStatus!=='current'||!match(snap.header,r))return null;
 const h=await p.open(row.id,'read',{signal});let events=[];try{if(!current()||h.id!==row.id||h.access!=='read'||h.inheritedEventCount!==0||!match(h.header,r))return null;if(forImport){events=await selectedPages(h,0,signal,current);if(!events)return null;}else for(;;){const page=await h.read(events.length,128,{signal});if(!current()||!Array.isArray(page.events)||page.events.length>128||events.length+page.events.length>250000)return null;for(const e of page.events){if(e?.seq!==events.length)return null;events.push(e);}if(page.events.length<128)break;}}finally{await h.close();}
 const s={id:row.id,header:snap.header,inheritedEventCount:0,seq:events.length,isOwnSeq:n=>Number.isSafeInteger(n)&&n>=0&&n<events.length,eventAt:n=>events[n]};auth.set(s,{rev:row.revision,identity:p.identity,cwd:r.cwd});return await recheck(s)?s:null;}
 return {select:async(id,op)=>{const s=loaded(id);if(s||!op||!same())return s;const r=(await rows()).find(r=>r.id===id);return r?resolve(r):null;},catalog:async page=>{const all=await rows();return {items:all.slice((page-1)*20,page*20).map(({id,cwd,title,loaded})=>({id,cwd,title,loaded})),page,nextPage:page*20<all.length?page+1:null};},directory:{groups,managementGroups,isolationGroups,fileTargets,workspaceTitle,issueManual,resolveManual,validManual,recheckManual,resolve,valid,recheck,flags:receipts.flags,imported:receipts.imported,referencePage:receipts.referencePage,owns:s=>auth.has(s)&&valid(s)}};}
