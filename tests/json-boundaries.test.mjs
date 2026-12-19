import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {catalogCache} from '../modules/console/catalog-cache.mjs';
import {createOllama} from '../modules/vectors/ollama-provider.mjs';
import {createEmbeddingRank} from '../modules/vectors/embedding-provider.mjs';
import {readStartupConfig} from '../modules/console/settings-host.mjs';

const bom='\uFEFF',bad=[' '+bom,bom+bom];
test('vector configuration accepts one initial signature only; invalid schema stays invalid',()=>{
 const vector=raw=>readStartupConfig({configure(){}},{vectorConfig:raw}).vector;
 const doc='{"provider":"none"}';
 for(const prefix of ['',bom])assert.deepEqual(vector(prefix+doc),{provider:'none'});
 for(const raw of [...bad.map(p=>p+doc),doc+bom,bom+'{',bom+'{"provider":"unknown"}'])assert.throws(()=>vector(raw),/invalid_vector_config/);
});
test('catalog reads one signature, preserves U+FEFF in fields, writes none',async t=>{
 const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'bom-catalog-')));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const cache=catalogCache({get:()=>({name:'owner',dir})}),id='a'.repeat(64),title=bom+'inside'+bom;
 cache.record(new Map([[id,{workspaceId:id,cwd:dir,sessions:[{id:'s',title}]}]]));
 const [name]=await fs.readdir(dir),file=path.join(dir,name),body=await fs.readFile(file,'utf8');assert.equal(body[0],'{');
 for(const prefix of ['',bom]){await fs.writeFile(file,prefix+body);assert.equal(cache.read()[0]?.items[0].title,title);}
 for(const prefix of bad){await fs.writeFile(file,prefix+body);assert.deepEqual(cache.read(),[]);}
});
test('Ollama reader accepts one split UTF-8 signature and rejects misplaced signatures',async()=>{
 for(const prefix of ['',bom,...bad]){
  const bytes=Buffer.from(prefix+'{"models":[]}');
  const api=createOllama(async()=>new Response(new ReadableStream({start(c){c.enqueue(bytes.subarray(0,1));c.enqueue(bytes.subarray(1));c.close();}})));
  if(bad.includes(prefix))await assert.rejects(api.list());else assert.deepEqual(await api.list(),[]);
 }
});
test('Ollama writer emits BOM-free JSON without removing U+FEFF from strings',async()=>{
 const sent=[];const api=createOllama(async(url,r)=>{
   if(r.body)sent.push(r.body);
   const doc=url.endsWith('/tags')?{models:[{name:'test:latest',model:'test:latest',details:{format:'gguf'},size:1,digest:'0'.repeat(64)}]}:url.endsWith('/show')?{details:{format:'gguf'},capabilities:['embedding'],model_info:{'general.architecture':'test','test.embedding_length':1}}:{embeddings:[[1]]};
   return Response.json(doc);
 });
 const input=[bom+'sample'+bom];await api.embed('test',input,{authorized:()=>true});assert.equal(sent.length,2);
 for(const body of sent)assert.equal(body[0],'{');assert.deepEqual(JSON.parse(sent[1]).input,input);
});
test('embedding reader accepts one signature without changing request text or encoding',async()=>{
 const query=bom+'sample'+bom;
 for(const prefix of ['',bom,...bad]){
  let sent;const rank=createEmbeddingRank(()=>({provider:'openai',model:'custom',baseUrl:'https://example.invalid',cloudConsent:true}),assert.fail,{getKey:()=>'',fetch:async(_,r)=>{sent=r.body;return new Response(prefix+'{"data":[{"index":0,"embedding":[1]},{"index":1,"embedding":[1]}]}');}});
  const result=await rank(query,[{id:'r',text:'doc'}],{authorized:()=>true,canSend:()=>true});
  assert.equal(sent[0],'{');assert.equal(JSON.parse(sent).input[0],query);assert.equal(result.ok,!bad.includes(prefix));
 }
});
