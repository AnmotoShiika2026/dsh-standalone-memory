// Direct Model2Vec inference. Only immutable, reviewed WordPiece/F32 tables are supported.
// No dynamic modules, subprocess, pickle, native packages, text cache, or inference requests.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

const tokenizer=['tokenizer.json',683666,'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50'];
const registry=new Map([
 ['minishlab/potion-base-2M',['389b9f64be5aa4ae7a6bc6fe95ef20ce485ae5da',64,7559256,'f95ffde02ad06f63ae38eb9d400038cd5ccaf8411ec3cb650c6025113f96cbb8']],
 ['minishlab/potion-base-4M',['9b3cff412d30be9ae8603fe10224c224f3401869',128,15118424,'8a7140edd17ffab30ddcff1135eda127df57abfae856203dbd7b3d061295c31a']]
]);
export const LOCAL_MODELS=Object.freeze([...registry.keys()]);
const allowed=new Set(['hf-mirror.com','huggingface.co','cas-bridge.xethub.hf.co','cdn-lfs.huggingface.co','cdn-lfs-us-1.hf.co']);
const fail=code=>{throw Error(code);};
function spec(model){
 const row=registry.get(model);if(!row)fail('unknown_local_model');
 const [rev,dim,size,sha]=row;
 return {rev,dim,dir:model.split('/')[1]+'-'+rev,files:[tokenizer,['model.safetensors',size,sha]]};
}
async function directory(p,create=false){
 if(typeof p!=='string'||!path.isAbsolute(p)||path.resolve(p)!==p)fail('invalid_model_root');
 const parent=path.dirname(p);if(parent!==p)await directory(parent,create);
 if(create && parent!==p){try{await fs.mkdir(p,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}}
 if(!(await fs.lstat(p)).isDirectory())fail('invalid_model_root');
}
function verify(buf,size,sha){if(buf.length!==size||createHash('sha256').update(buf).digest('hex')!==sha)fail('model_integrity');return buf;}
async function readFile(dir,[name,size,sha]){
 const file=path.join(dir,name),st=await fs.lstat(file);
 if(!st.isFile()||st.size!==size)fail('model_integrity');
 const h=await fs.open(file,'r');try{
  const stat=await h.stat();if(!stat.isFile()||stat.dev!==st.dev||stat.ino!==st.ino||stat.size!==size)fail('model_integrity');
  const buf=Buffer.allocUnsafe(size);let offset=0;
  while(offset<size){const {bytesRead}=await h.read(buf,offset,size-offset,offset);if(!bytesRead)fail('model_integrity');offset+=bytesRead;}
  return verify(buf,size,sha);
 }finally{await h.close();}
}
async function download(url,[,size,sha],signal){
 for(let i=0;i<5;i++){
  if(url.protocol!=='https:'||url.port||url.username||url.password||!allowed.has(url.hostname))fail('download_endpoint');
  const res=await fetch(url,{signal,redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer'});
  if([301,302,303,307,308].includes(res.status)){await res.body?.cancel();const loc=res.headers.get('location');if(!loc)fail('download_endpoint');url=new URL(loc,url);continue;}
  if(res.status!==200||res.redirected||!res.body||Number(res.headers.get('content-length'))>size){await res.body?.cancel();fail('download_failed');}
  const buf=Buffer.allocUnsafe(size);let n=0;
  for await(const chunk of res.body){if(n+chunk.length>size)fail('model_integrity');buf.set(chunk,n);n+=chunk.length;}
  if(n!==size)fail('model_integrity');return verify(buf,size,sha);
 }
 fail('download_endpoint');
}
async function validateDir(dir,s){await directory(dir);for(const f of s.files)await readFile(dir,f);}
export async function listLocalModels({root}={}){
 const items=[];for(const model of LOCAL_MODELS){const s=spec(model);let installed=false;try{await directory(root);await validateDir(path.join(root,s.dir),s);installed=true;}catch{}items.push({model,installed});}return items;
}
let installing=false;
export async function installLocalModel(model,{root,confirm=false,signal}={}){
 if(confirm!==true)return {ok:false,code:'confirmation_required'};
 if(installing)return {ok:false,code:'install_busy'};installing=true;let stage;
 try{
  const s=spec(model),deadline=AbortSignal.timeout(120000),bounded=signal?AbortSignal.any([signal,deadline]):deadline;
  bounded.throwIfAborted();await directory(root,true);const final=path.join(root,s.dir);
  // An existing broken directory is never silently replaced; remove it manually before retrying.
  try{await fs.lstat(final);await validateDir(final,s);return {ok:true,model};}catch(e){if(e.code!=='ENOENT')throw e;}
  stage=await fs.mkdtemp(path.join(root,'.install-'));
  for(const f of s.files){const url=new URL(`https://hf-mirror.com/${model}/resolve/${s.rev}/${f[0]}?download=true`);
   const buf=await download(url,f,bounded);await fs.writeFile(path.join(stage,f[0]),buf,{flag:'wx',mode:0o600});}
  bounded.throwIfAborted();await fs.rename(stage,final);stage=undefined;return {ok:true,model};
 }catch{return {ok:false,code:'model_install_failed'};}finally{try{if(stage)await fs.rm(stage,{recursive:true,force:true});}finally{installing=false;}}
}
// Both pinned tokenizers share BERT uncased normalization and greedy WordPiece.
function wordpiece(text,vocab){
 const clean=text.replace(/[\t\n\r\p{Zs}]/gu,' ').replace(/[\x00\uFFFD\p{Cc}\p{Cf}]/gu,'').toLowerCase().normalize('NFD').replace(/\p{Mn}/gu,'');
 const words=clean.replace(/([\p{Script=Han}\p{P}\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e])/gu,' $1 ').trim().split(/\s+/u),out=[];
 for(const word of words){const chars=Array.from(word);if(chars.length>100)continue;const ids=[];let i=0;
  while(i<chars.length){let j=chars.length;for(;j>i;j--){const piece=(i?'##':'')+chars.slice(i,j).join('');if(Object.hasOwn(vocab,piece)){ids.push(vocab[piece]);break;}}if(j===i)break;i=j;}
  if(i===chars.length)out.push(...ids);
 }return out;
}
let running=0;
export async function embedLocalModel(model,input,{root,signal}={}){
 const s=spec(model);signal?.throwIfAborted();
 if(!Array.isArray(input)||!input.length||input.length>65||input.some(t=>typeof t!=='string'||!t.trim()||!t.isWellFormed()||t.length>256))fail('invalid_local_input');
 if(running>=2)fail('model_busy');running++;
 try{
  await directory(root);const dir=path.join(root,s.dir);await directory(dir);
  const {model:{vocab}}=JSON.parse(await readFile(dir,s.files[0]));const buf=await readFile(dir,s.files[1]);
  const header=Number(buf.readBigUInt64LE(0));if(header<=0||header>4096)fail('model_integrity');
  const {dtype,shape,data_offsets}=JSON.parse(buf.toString('utf8',8,8+header)).embeddings;
  const start=8+header;if(dtype!=='F32'||shape[0]!==29528||shape[1]!==s.dim||data_offsets[0]!==0||data_offsets[1]!==shape[0]*s.dim*4||start+data_offsets[1]!==buf.length)fail('model_integrity');
  return input.map(text=>{signal?.throwIfAborted();const vec=Array(s.dim).fill(0);
   for(const id of wordpiece(text,vocab))for(let d=0;d<s.dim;d++)vec[d]+=buf.readFloatLE(start+(id*s.dim+d)*4);
   const norm=Math.hypot(...vec);if(!Number.isFinite(norm)||!norm)fail('no_known_local_tokens');return vec.map(x=>x/norm);
  });
 }finally{running--;}
}
