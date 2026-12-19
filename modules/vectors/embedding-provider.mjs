// Only trusted host configuration selects a destination. No document or vector cache.
import {LOCAL_MODELS} from './local-model.mjs';
import {validOllamaModel} from './ollama-provider.mjs';
// The no-WASM transport is the default so cloud embedding needs no global fetch.
import {request as transportRequest} from './transport.mjs';
const invalid = () => { throw Error('invalid_vector_config'); };
const fail = code => ({ok:false,code,candidates:[]});
const well = (s,n) => typeof s==='string' && s.length<=n && s.isWellFormed() && !!s.trim();
export function validateEmbeddingConfig(value){
  if(value===undefined)return {provider:'none'};
  if(!value || typeof value!=='object' || ![null,Object.prototype].includes(Object.getPrototypeOf(value)))invalid();
  const {provider,baseUrl,model,cloudConsent}=value;
  const keys=provider==='none'?['provider']:['local','ollama'].includes(provider)?['provider','model']:['provider','model','baseUrl','cloudConsent'];
  if(Object.keys(value).some(k=>!keys.includes(k)))invalid();
  if(provider==='none')return {provider};
  if(provider==='ollama'){if(!validOllamaModel(model))invalid();return {provider,model};}
  if(provider==='local'){if(!LOCAL_MODELS.includes(model))invalid();return {provider,model};}
  if(provider!=='openai'||cloudConsent!==true||!well(model,128)||!/^[a-z0-9][a-z0-9._:/-]*$/iu.test(model))invalid();
  if(!well(baseUrl,512)||!baseUrl.startsWith('https://')||/[\s\\?#@%]/u.test(baseUrl))invalid();
  let url;try{url=new URL(baseUrl);}catch{invalid();}
  if(url.protocol!=='https:'||url.username||url.password||!/^[\w./-]*$/u.test(url.pathname)||/\/embeddings\/?$/iu.test(url.pathname))invalid();
  return {provider,model,baseUrl:url.href.replace(/\/$/u,''),cloudConsent:true};
}

// Refuse common explicit restrictions even within otherwise valid lookup text.
export const egressDenied = text => /(?:不(?:要|得|许|准|能|可以)?|别|禁止|拒绝|切勿|不能|不想).{0,12}(?:联网|上网|外发|出站|外传|外送|上传|云端|外部|第三方)|(?:仅|只)(?:限|在|用|允许)?本地|(?:offline[ -]only|local[ -]only|no (?:network|cloud|upload)|(?:do not|don't|don’t|never)\s+(?:.{0,20}\s)?(?:send|upload|transmit|use cloud|go online))/iu.test(text);
const maxResponse=8*1024*1024, timeoutMs=15000;
// A response body may be a fetch ReadableStream or the transport's byte body;
// both expose an async iterator or a reader. Cancelling is best-effort.
async function* bodyChunks(body){
  if(typeof body.getReader==='function'){
    const reader=body.getReader();
    try{for(;;){const {value,done}=await reader.read();if(done)return;yield value;}}
    finally{reader.releaseLock();}
  }else for await(const value of body)yield value;
}
function cancelBody(body){try{return Promise.resolve(body?.cancel?.()).catch(()=>{});}catch{return Promise.resolve();}}
async function readJson(res,signal){
  if(!res.ok||res.redirected||Number(res.headers.get('content-length'))>maxResponse||!res.body){void cancelBody(res.body);throw Error();}
  const chunks=[];let n=0;
  for await(const value of bodyChunks(res.body)){
    signal.throwIfAborted();n+=value.length;
    if(n>maxResponse){void cancelBody(res.body);throw Error();}
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks.map(c=>Buffer.isBuffer(c)?c:Buffer.from(c)),n)));
}
function ordered(data,count){
  if(!Array.isArray(data?.data)||data.data.length!==count)throw Error();
  const result=new Array(count);
  for(const {index,embedding} of data.data){if(!Number.isInteger(index)||index<0||index>=count||Object.hasOwn(result,index))throw Error();result[index]=embedding;}
  return result;
}
function cosine(vec,rows,limit){
  const d=vec?.[0]?.length;if(!Array.isArray(vec)||vec.length!==rows.length+1||!Number.isInteger(d)||d<1||d>8192)throw Error();
  const normalized=vec.map(v=>{if(!Array.isArray(v)||v.length!==d||!v.every(Number.isFinite))throw Error();const norm=Math.hypot(...v);if(!Number.isFinite(norm)||!norm)throw Error();return v.map(x=>x/norm);});
  const q=normalized[0];return rows.map(({id},i)=>({id,score:normalized[i+1].reduce((s,v,j)=>s+v*q[j],0)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,limit);
}
export function createEmbeddingRank(getConfig,builtin,{fetch:request=transportRequest,getKey=()=>process.env.DSH_MEMORY_EMBEDDING_API_KEY,localEmbed,ollama}={}){
  let inFlight=0;
  return async function rank(query,rows,options={}){
    let cfg;try{cfg=validateEmbeddingConfig(getConfig());}catch{return fail('invalid_vector_config');}
    if(cfg.provider==='none')return builtin(query,rows,options);
    const {limit=2,authorized,canSend,signal}=options,cloud=cfg.provider==='openai';
    if(!well(query,256)||!Array.isArray(rows)||!rows.length||rows.length>64||!Number.isInteger(limit)||limit<1||limit>20||rows.some(r=>!r||!(well(r.id,256)||Number.isSafeInteger(r.id))||!well(r.text,512))||new Set(rows.map(r=>r.id)).size!==rows.length)return fail('vector_input_denied');
    if(typeof authorized!=='function'||signal?.aborted||inFlight>=2)return fail('vector_unavailable');
    inFlight++;
    try{
      const input=[query,...rows.map(r=>r.text)],deadline=AbortSignal.timeout(timeoutMs),bounded=signal?AbortSignal.any([deadline,signal]):deadline;
      if(authorized()!==true||bounded.aborted)return fail('vector_input_denied');
      let vec;
      if(cloud){
        if(canSend?.()!==true||input.some(egressDenied))return fail('vector_input_denied');
        const headers={'content-type':'application/json'},body=JSON.stringify({model:cfg.model,input});
        if(Buffer.byteLength(body)>128*1024)return fail('vector_input_denied');
        const key=getKey();if(key){if(!/^[\x21-\x7e]{1,4096}$/u.test(key))return fail('invalid_vector_config');headers.authorization='Bearer '+key;}
        const res=await request(cfg.baseUrl+'/embeddings',{method:'POST',headers,body,signal:bounded,redirect:'error',credentials:'omit'});
        vec=ordered(await readJson(res,bounded),input.length);
      }else if(cfg.provider==='ollama'){
        const current=()=>authorized()===true&&JSON.stringify(validateEmbeddingConfig(getConfig()))===JSON.stringify(cfg);
        vec=await ollama.embed(cfg.model,input,{signal:bounded,authorized:current});
      }else vec=await localEmbed(cfg.model,input,{signal:bounded});
      const candidates=cosine(vec,rows,limit);
      if(bounded.aborted||JSON.stringify(validateEmbeddingConfig(getConfig()))!==JSON.stringify(cfg)||authorized()!==true)return fail('stale_request');
      return {ok:true,model:cfg.model,candidates,scanned:rows.length};
    }catch{return fail('vector_unavailable');}finally{inFlight--;}
  };
}
