import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
test('Ollama presets populate the editable model field without network or configuration writes',()=>{
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  const state=[];let cursor=0,render;
  const react={createElement:(type,props,...children)=>({type,props:props||{},children}),useEffect(){},useState(initial){const n=cursor++;if(!(n in state))state[n]=initial;return [state[n],v=>state[n]=v];}};
  vm.runInNewContext(source.replace('  function Settings({ request,invoke }) {','  expose(VectorSettings);\n  function Settings({ request,invoke }) {'),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>react)}},expose:fn=>render=fn});
  function tree(){cursor=0;return render({saved:{writable:true,vectorConfig:''},request:assert.fail,invoke:assert.fail});}
  function flat(node){return node&&typeof node==='object'?[node,...node.children.flatMap(flat)]:[];}
  const controls=()=>flat(tree());controls().find(x=>x.type==='select').props.onChange({target:{value:'ollama'}});
  for(const [model,size] of [['bge-m3','1.2 GB'],['qwen3-embedding:0.6b','639 MB'],['qwen3-embedding:4b','2.5 GB']]){
    const label=controls().find(x=>x.type==='label'&&x.children.includes('推荐预设 '));assert.ok(label,'selectable preset control');const select=flat(label).find(x=>x.type==='select');const option=flat(select).find(x=>x.type==='option'&&x.props.value===model);assert.ok(option.children.join('').includes(size));
    select.props.onChange({target:{value:model}});assert.equal(controls().find(x=>x.type==='input').props.value,model);
  }
});
import assert from 'node:assert/strict';
import {readStartupConfig} from '../settings-host.mjs';
import {createConsole} from '../console-host.mjs';
import {registerConsoleTransport} from '../console-transport.mjs';
const model='minishlab/potion-base-2M';
test('Ollama owner operations list or confirm pull only, never forward arbitrary parameters',async()=>{
  const calls=[];const dispatch=createConsole({},{ollama:{list:async()=>[{model:'bge-m3:latest',installed:true}],pull:async(model,options)=>{calls.push({model,options});return {ok:true,model}}}});
  const signal=AbortSignal.timeout(5000),args={model:'bge-m3'};
  for(const r of [{op:'ollamaPull',args},{op:'ollamaPull',args,confirm:false},{op:'ollamaPull',args:{...args,url:'https://example.com'},confirm:true},{op:'ollamaPull',args:{model:'x.com/a/b'},confirm:true},{op:'ollamaPull',args,confirm:true,sessionId:'s'},{op:'ollamaModels',args:{url:'http://example.com'}}])assert.equal((await dispatch(r,signal)).ok,false);
  assert.equal(calls.length,0);assert.deepEqual(await dispatch({op:'ollamaModels'},signal),{ok:true,data:{models:[{model:'bge-m3:latest',installed:true}]}});
  assert.deepEqual(await dispatch({op:'ollamaPull',args,confirm:true},signal),{ok:true,data:{installed:'bge-m3'}});assert.deepEqual(calls,[{model:'bge-m3',options:{confirm:true,signal}}]);
});
test('profile vector setting is atomic, opt-in and read live',()=>{
  let raw;const config=readStartupConfig({configure(){}},{vectorConfig:{get:()=>raw}});
  assert.deepEqual(config.vector,{provider:'none'});
  const local={provider:'local',model},cloud={provider:'openai',model:'custom-v1',baseUrl:'https://example.com/v1',cloudConsent:true};
  for(const good of [cloud,local,{provider:'none'}]){raw=JSON.stringify(good);assert.deepEqual(config.vector,good);}
  for(const invalid of ['{',JSON.stringify({...cloud,cloudConsent:false}),JSON.stringify({...local,model:'../escape'}),JSON.stringify({...cloud,baseUrl:'https://username:password@example.com/v1'}),JSON.stringify({...cloud,baseUrl:'http://example.com/v1'})]){raw=invalid;assert.throws(()=>config.vector,/invalid_vector_config/);}
});
test('only owner browser can confirm a curated model installation, not relay a URL or enter DB',async()=>{
  const calls=[],directModel={models:[model],list:async()=>[{model,installed:false}],install:async(...args)=>{calls.push(args);return {ok:true,model};}};
  const dispatch=createConsole({},{directModel});let rpc;const signal=new AbortController().signal;
  const owner={principal:{kind:'owner'},signal};const services={connection:{browserPeer:owner,register(_,__,fn){rpc=fn;}},webServer:{host:'127.0.0.1',server:{address:()=>({address:'127.0.0.1'})}}};
  registerConsoleTransport({get:k=>services[k]},dispatch);
  const req={op:'vectorInstall',confirm:true,args:{model}};
  const run=async (input,peer=owner)=>(await rpc('dispatch',input,signal,peer)).value;
  for(const [input,peer] of [[req,{...owner}],[{...req,confirm:false}],[{...req,sessionId:'foo'}],[{...req,args:{model,url:'https://elsewhere.invalid'}}],[{...req,args:{model:'unknown/model'}}],[{...req,args:{model:'../escape'}}]])assert.equal((await run(input,peer)).ok,false);
  assert.deepEqual((await run({op:'vectorModels'})).data,{models:[{model,installed:false}]});assert.equal(calls.length,0);
  assert.deepEqual((await run(req)).data,{installed:model});assert.equal(calls.length,1);assert.equal(calls[0][0],model);assert.ok(calls[0][1] instanceof AbortSignal);
  directModel.install=async()=>({ok:false,code:'arbitrary private response'});assert.deepEqual(await run(req),{ok:false,error:'install_failed'});
});
