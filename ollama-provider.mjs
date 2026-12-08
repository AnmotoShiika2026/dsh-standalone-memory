// Plain HTTP to numeric loopback only. The request path is the shared no-WASM
// transport, which ignores proxy environment and global fetch dispatchers.
import {request as transportRequest,disposeBody} from './transport.mjs';
const base='http://127.0.0.1:11434';
const fail=()=>{throw Error('ollama_unavailable');};
export const validOllamaModel=m=>typeof m==='string'&&m.length<=128&&/^(?:[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)?$/u.test(m)&&!m.includes('cloud')&&!m.startsWith('localhost/')&&!m.includes('..');
const full=m=>m.includes(':')?m:m+':latest';
// `allowHttp` is the only relaxation: the destination is fixed to numeric
// loopback below, so nothing else can be reached through this entry point.
function loopback(url,{method,body,headers,signal}){
 const target=new URL(url);
 if(target.origin!==base)fail();
 return transportRequest(target,{method,headers,body,signal,allowHttp:true});
}
function bounded(ms,signal){const deadline=AbortSignal.timeout(ms);return signal?AbortSignal.any([deadline,signal]):deadline;}
function proxy(meta){return !meta||typeof meta!=='object'||Object.entries(meta).some(([k,v])=>/^(?:remote|cloud)(?:_|[A-Z]|$)/u.test(k)&&!!v);}
function installed(row){return !proxy(row)&&!proxy(row.details)&&row.details.format==='gguf'&&Number.isSafeInteger(row.size)&&row.size>0&&typeof row.digest==='string'&&/^(?:sha256:)?[a-f0-9]{64}$/u.test(row.digest)&&validOllamaModel(row.name)&&row.name===row.model;}
async function* chunks(body){
 if(typeof body?.getReader==='function'){const reader=body.getReader();try{for(;;){const {done,value}=await reader.read();if(done)return;yield value;}}finally{reader.releaseLock();}}
 else for await(const value of body)yield value;
}
export function createOllama(request=loopback){
 async function json(path,data,signal,cap){signal.throwIfAborted();const body=data===null?undefined:JSON.stringify(data);if(body&&Buffer.byteLength(body)>128*1024)fail();
  const res=await request(base+path,{method:body?'POST':'GET',headers:body?{'content-type':'application/json'}:{},body,signal,redirect:'error',credentials:'omit'});
  if(!res.ok||res.redirected||!res.body||Number(res.headers.get('content-length'))>cap){disposeBody(res.body);fail();}
  const parts=[];let bytes=0;
  for await(const value of chunks(res.body)){signal.throwIfAborted();if((bytes+=value.length)>cap){disposeBody(res.body);fail();}parts.push(value);}
  signal.throwIfAborted();
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts.map(p=>Buffer.isBuffer(p)?p:Buffer.from(p)),bytes)));
 }
 async function tags(signal){const {models}=await json('/api/tags',null,signal,1024*1024);if(!Array.isArray(models)||models.length>2048)fail();return models;}
 async function localModel(name,signal){
  if(!validOllamaModel(name))fail();const model=full(name),matches=(await tags(signal)).filter(r=>r?.name===model);if(matches.length!==1||!installed(matches[0]))fail();
  const info=await json('/api/show',{model},signal,1024*1024),arch=info?.model_info?.['general.architecture'];
  if(proxy(info)||proxy(info.details)||info.details.format!=='gguf'||!Array.isArray(info.capabilities)||!info.capabilities.includes('embedding')||typeof arch!=='string'||!/^[a-z0-9_-]{1,64}$/u.test(arch)||!Number.isSafeInteger(info.model_info[arch+'.embedding_length'])||info.model_info[arch+'.embedding_length']<1)fail();
  return model;
 }
 let pulling=false;
 return {
  async list(signal){return (await tags(bounded(5000,signal))).filter(installed).map(({name:model})=>({model,installed:true}));},
  async pull(name,{confirm,signal}={}){if(!validOllamaModel(name)||confirm!==true||pulling)return {ok:false,code:'ollama_pull_denied'};pulling=true;try{const end=bounded(600000,signal),res=await json('/api/pull',{model:name,stream:false},end,65536);if(res.status!=='success'||res.error)fail();await localModel(name,end);return {ok:true,model:name};}catch{return {ok:false,code:'ollama_pull_failed'};}finally{pulling=false;}},
  async embed(name,input,{signal,authorized}){const end=bounded(15000,signal);if(authorized()!==true)fail();const model=await localModel(name,end);if(authorized()!==true)fail();const res=await json('/api/embed',{model,input,truncate:false},end,8*1024*1024);return res.embeddings;}
 };
}
