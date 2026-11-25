import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readStartupConfig} from '../settings-host.mjs';
import {createConsole} from '../console-host.mjs';
import {registerConsoleTransport} from '../console-transport.mjs';
const model='minishlab/potion-base-2M';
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
