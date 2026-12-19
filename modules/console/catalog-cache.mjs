import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {optionalProfileContext} from '../host/host-adapter.mjs';
const LIMIT=2*1024*1024,TTL=7*86400000;
const text=(s,n)=>typeof s==='string'&&s.length<=n&&s.isWellFormed()&&!/[\x00-\x1f\x7f]/u.test(s);
function project(rows,native){
 if(!Array.isArray(rows)||rows.length>1024)throw Error();
 let n=0;const ids=new Set();return rows.map(w=>{
  if(!text(w.workspaceId,64)||!/^[0-9a-f]{64}$/u.test(w.workspaceId)||ids.has(w.workspaceId)||!text(w.cwd,4096)||!path.isAbsolute(w.cwd))throw Error();ids.add(w.workspaceId);
  const displayName=w.displayName||path.basename(w.cwd)||w.cwd;if(!text(displayName,512))throw Error();
  const sessions=native?w.sessions:w.items;if(!Array.isArray(sessions)||(n+=sessions.length)>10000)throw Error();
  const seen=new Set();return {workspaceId:w.workspaceId,cwd:w.cwd,displayName,items:sessions.map(s=>{
   if(!text(s.id,512)||!s.id.trim()||seen.has(s.id))throw Error();seen.add(s.id);return {id:s.id,title:text(s.title,512)?s.title:''};
  })};
 });
}
export function catalogCache(ctx){
 const pc=optionalProfileContext(ctx),owner=pc?.name,root=pc?.dir;
 const valid=()=>{const current=optionalProfileContext(ctx);return text(owner,256)&&owner.trim()&&current?.name===owner&&current.dir===root&&typeof root==='string'&&path.resolve(root)===root&&fs.realpathSync.native(root)===root;};
 const token=()=>createHash('sha256').update(JSON.stringify([owner,root])).digest('hex');
 const file=()=>path.join(root,'.standalone-memory-directory-'+token()+'.json');
 let last='',written=0;
 return {read(){try{
  if(!valid())return [];const f=file(),st=fs.lstatSync(f);if(!st.isFile()||st.nlink!==1||st.size>LIMIT) return [];
  const fd=fs.openSync(f,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;try{const actual=fs.fstatSync(fd);if(!actual.isFile()||actual.size>LIMIT||actual.nlink!==1||actual.ino!==st.ino||actual.dev!==st.dev)return [];bytes=Buffer.alloc(actual.size);if(fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length)return [];}finally{fs.closeSync(fd);}
  const d=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),age=Date.now()-d.at;
  return valid()&&d.version===1&&d.profile===token()&&Number.isSafeInteger(d.at)&&age>=0&&age<TTL?project(d.groups,false):[];
 }catch{return []; }},record(groups){let tmp;try{
  if(!valid()||!(groups instanceof Map)||groups.size>1024)return;
  const rows=project([...groups.values()],true),snapshot=JSON.stringify(rows),now=Date.now();if(snapshot===last&&now-written<60000)return;
  const body=JSON.stringify({version:1,profile:token(),at:now,groups:rows});if(Buffer.byteLength(body)>LIMIT)return;
  const f=file();try{const st=fs.lstatSync(f);if(!st.isFile()||st.nlink!==1)return;}catch(e){if(e.code!=='ENOENT')return;}
  const candidate=f+'.'+randomUUID()+'.tmp';const fd=fs.openSync(candidate,'wx',0o600);tmp=candidate;try{fs.writeFileSync(fd,body);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(!valid())return;fs.renameSync(tmp,f);tmp=undefined;last=snapshot;written=now;
 }catch{/* A snapshot failure must not block the live owner directory. */}finally{if(tmp)try{fs.unlinkSync(tmp);}catch{}}}};
}
