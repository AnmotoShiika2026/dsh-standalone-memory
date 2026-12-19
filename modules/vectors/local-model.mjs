// Direct static embeddings: pinned Model2Vec WordPiece/F32 and Chinese Wikipedia BPEmb.
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
const inflate=promisify(gunzip);
// No dynamic modules, subprocess, pickle, native packages, text cache, or inference requests.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
// Downloads run on the no-WASM transport so installs work under `--jitless`.
// `send` is injectable only so tests stay hermetic; production always uses the
// real transport and there is no UI or config path that replaces it.
import {request,disposeBody} from './transport.mjs';

const tokenizer=['tokenizer.json',683666,'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50'];
const registry=new Map([
 ['minishlab/potion-base-2M',['389b9f64be5aa4ae7a6bc6fe95ef20ce485ae5da',64,7559256,'f95ffde02ad06f63ae38eb9d400038cd5ccaf8411ec3cb650c6025113f96cbb8']],
 ['minishlab/potion-base-4M',['9b3cff412d30be9ae8603fe10224c224f3401869',128,15118424,'8a7140edd17ffab30ddcff1135eda127df57abfae856203dbd7b3d061295c31a']]
]);
// Heinzerling & Strube (2018), BPEmb, Chinese Wikipedia. Dataset CC BY 4.0:
// https://doi.org/10.11588/DATA/V9CXPR . Pooled here for sentence retrieval.
const zh='bpemb/zh-wiki-10k-50d',zhLarge='bpemb/zh-wiki-50k-100d';
const zhFiles=[['zh.wiki.bpe.vs10000.vocab',101980,'6847a0fdc39e1f97c6b0dc2b5589e34b5e9215352891250575586531d8e6f758'],['zh.wiki.bpe.vs10000.d50.w2v.bin.tar.gz',1896298,'d469443a974c395053a0062799d11b85464989e2faf7ebdda3e98ba98e1cdb73']];
const zhLargeFiles=[['zh.wiki.bpe.vs50000.vocab',700932,'544ca999e6dce16e8be2f9adabc0a8b9a55ecd74bb30b0cfb4bd4799674c449a'],['zh.wiki.bpe.vs50000.d100.w2v.bin.tar.gz',18917967,'2b0a1d327972d547db50158043d2652ce5a9c2596c5507753146c7495ba370d7']];
export const LOCAL_MODELS=Object.freeze([zh,zhLarge,...registry.keys()]);
const allowed=new Set(['hf-mirror.com','huggingface.co','cas-bridge.xethub.hf.co','cdn-lfs.huggingface.co','cdn-lfs-us-1.hf.co']);
const fail=code=>{throw Error(code);};
function spec(model){
 if(model===zh)return {dir:'bpemb-zh-10k-50d-d469443a-6847a0fd',rows:10000,dim:50,files:zhFiles};
 if(model===zhLarge)return {dir:'bpemb-zh-50k-100d-'+zhLargeFiles[1][2].slice(0,8)+'-544ca999',rows:50000,dim:100,files:zhLargeFiles};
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
// Dispose a response body on every failure path; a locked or already-finished
// body must not turn the original error into an unhandled rejection.
async function discard(res){try{await disposeBody(res.body);}catch{}}
async function download(url,[,size,sha],signal,hosts,send=request){
 for(let i=0;i<5;i++){
  if(url.protocol!=='https:'||url.port||url.username||url.password||!hosts.has(url.hostname))fail('download_endpoint');
  const res=await send(url,{signal,redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',maxResponseBytes:size});
  if([301,302,303,307,308].includes(res.status)){await discard(res);const loc=res.headers.get('location');if(!loc)fail('download_endpoint');url=new URL(loc,url);continue;}
  // The transport decodes a declared Content-Encoding, so content-length only
  // bounds the compressed size; the decoded stream is capped again below.
  if(res.status!==200||res.redirected||!res.body||Number(res.headers.get('content-length'))>size){await discard(res);fail('download_failed');}
  const buf=Buffer.allocUnsafe(size);let n=0;
  try{for await(const chunk of res.body){if(n+chunk.length>size)fail('model_integrity');buf.set(chunk,n);n+=chunk.length;}}catch(e){await discard(res);throw e;}
  if(n!==size)fail('model_integrity');return verify(buf,size,sha);
 }
 fail('download_endpoint');
}
// The larger HITS file supports byte ranges. Limit concurrency and verify both
// each returned interval and the digest of the complete reassembled file.
async function downloadLarge(url,[,size,sha],signal,send=request){
 const result=Buffer.allocUnsafe(size),chunkSize=1024*1024,stop=new AbortController();
 const bounded=AbortSignal.any([signal,stop.signal]);let next=0;
 async function worker(){
  while(next<size){const start=next,end=Math.min(size,start+chunkSize)-1;next=end+1;
   const res=await send(url,{signal:bounded,redirect:'error',credentials:'omit',headers:{range:`bytes=${start}-${end}`},maxResponseBytes:chunkSize});
   if(res.status!==206||!res.body||res.headers.get('content-range')!==`bytes ${start}-${end}/${size}`){await discard(res);fail('download_range');}
   let offset=start;
   try{for await(const part of res.body){if(offset+part.length>end+1)fail('download_range');result.set(part,offset);offset+=part.length;}}catch(e){await discard(res);throw e;}
   if(offset!==end+1)fail('download_range');
  }
 }
 try{await Promise.all(Array.from({length:4},worker));return verify(result,size,sha);}finally{stop.abort();}
}
async function validateDir(dir,s){await directory(dir);for(const f of s.files)await readFile(dir,f);}
export async function listLocalModels({root}={}){
 const items=[];for(const model of LOCAL_MODELS){const s=spec(model);let installed=false;try{await directory(root);await validateDir(path.join(root,s.dir),s);installed=true;}catch{}items.push({model,installed});}return items;
}
let installing=false;
export async function installLocalModel(model,{root,confirm=false,signal,send=request}={}){
 if(confirm!==true)return {ok:false,code:'confirmation_required'};
 if(installing)return {ok:false,code:'install_busy'};installing=true;let stage;
 try{
  const s=spec(model),deadline=AbortSignal.timeout(model===zhLarge?480000:120000),bounded=signal?AbortSignal.any([signal,deadline]):deadline;
  bounded.throwIfAborted();await directory(root,true);const final=path.join(root,s.dir);
  // An existing broken directory is never silently replaced; remove it manually before retrying.
  try{await fs.lstat(final);await validateDir(final,s);return {ok:true,model};}catch(e){if(e.code!=='ENOENT')throw e;}
  stage=await fs.mkdtemp(path.join(root,'.install-'));
  for(const f of s.files){const url=new URL(s.rows?`https://bpemb.h-its.org/zh/${f[0]}`:`https://hf-mirror.com/${model}/resolve/${s.rev}/${f[0]}?download=true`);
   const buf=model===zhLarge&&f===s.files[1]?await downloadLarge(url,f,bounded,send):await download(url,f,bounded,s.rows?new Set(['bpemb.h-its.org']):allowed,send);await fs.writeFile(path.join(stage,f[0]),buf,{flag:'wx',mode:0o600});}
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
// No tar extraction: inspect only the pinned regular member in bounded memory.
async function chineseVectors(dir,{files,rows,dim},input,signal){
 const scores=new Map((await readFile(dir,files[0])).toString('utf8').trimEnd().split('\n').map(line=>{const [piece,score]=line.split('\t');return [piece,Number(score)];}));
 const tar=await inflate(await readFile(dir,files[1]),{maxOutputLength:rows*(dim*4+32)+16384});
 const name=tar.toString('ascii',0,tar.indexOf(0)),size=parseInt(tar.toString('ascii',124,135),8);
 const header=`${rows} ${dim}\n`,expected='data/zh/'+files[1][0].replace(/\.tar\.gz$/u,'');
 if(name!==expected||tar[156]!==48||size>tar.length-512||tar.toString('ascii',512,512+header.length)!==header)fail('model_integrity');
 const offsets=new Map();let i=512+header.length;
 for(let n=0;n<rows;n++){
  const sep=tar.indexOf(32,i),end=sep+1+dim*4;
  if(sep<=i||sep-i>160||end>512+size)fail('model_integrity');
  offsets.set(tar.toString('utf8',i,sep),sep+1);i=end;
 }
 if(i!==512+size||scores.size!==rows||offsets.size!==rows)fail('model_integrity');
 return input.map(text=>{signal?.throwIfAborted();const vec=Array(dim).fill(0);
  const normalized=text.normalize('NFKC').toLowerCase().replace(/\p{Nd}/gu,'0').trim();
  for(const word of normalized.split(/\s+/u)){const parts=Array.from('▁'+word);
   // The highest scored adjacent pair merges first; ties go to the leftmost pair.
   while(parts.length>1){let best=-Infinity,at=-1;for(let j=0;j<parts.length-1;j++){const score=scores.get(parts[j]+parts[j+1]);if(score>best){best=score;at=j;}}if(at<0)break;parts.splice(at,2,parts[at]+parts[at+1]);}
   for(const piece of parts){const off=offsets.get(piece);if(off===undefined||!/[\p{L}\p{N}]/u.test(piece))continue;for(let d=0;d<dim;d++)vec[d]+=tar.readFloatLE(off+4*d);}
  }
  const norm=Math.hypot(...vec);if(!Number.isFinite(norm)||!norm)fail('no_known_local_tokens');return vec.map(v=>v/norm);
 });
}
let running=0;
export async function embedLocalModel(model,input,{root,signal}={}){
 const s=spec(model);signal?.throwIfAborted();
 if(!Array.isArray(input)||!input.length||input.length>65||input.some(t=>typeof t!=='string'||!t.trim()||!t.isWellFormed()||t.length>256))fail('invalid_local_input');
 if(running>=2)fail('model_busy');running++;
 try{
  await directory(root);const dir=path.join(root,s.dir);await directory(dir);
  if(s.rows)return await chineseVectors(dir,s,input,signal);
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
