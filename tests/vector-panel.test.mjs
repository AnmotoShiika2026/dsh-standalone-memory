import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
test('home title carries the package version and the model page immediately follows general settings',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  let home,titles;
  const react={createElement:(type,props,...children)=>({type,children})};
  vm.runInNewContext(source.replace('  function Console({invoke,request}){','  expose(Home,tabTitles);\n  function Console({invoke,request}){'),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>react)}},expose:(a,b)=>{home=a;titles=b;}});
  const title=home().children[0].children.find(node=>node.type==='h3');
  assert.equal(title.children.join(''),'让记忆回到原话');
  assert.equal(home().children[0].children.at(-1).type,'small');
  assert.equal(home().children[0].children.at(-1).children.join(''),'v'+pkg.version);
  const tabs=Object.values(titles);assert.equal(tabs[tabs.indexOf('常规设置')+1],'语义模型选择');
});
test('general and model tabs mount separate controls and opening either page only reads settings',async()=>{
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  for(const modelsOnly of [true,false]){
    const slots=[],effects=[],calls=[];let cursor,Settings,VectorSettings;
    const react={createElement:(type,props,...children)=>({type,children}),useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],v=>slots[i]=v];},useRef(initial){return slots[cursor++]??={current:initial};},useEffect(fn){if(!slots[cursor++]){slots[cursor-1]=true;effects.push(fn);}}};
    vm.runInNewContext(source.replace("  return { inject: ['slots'","  expose(Settings,VectorSettings);\n  return { inject: ['slots'"),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>react)}},expose:(a,b)=>{Settings=a;VectorSettings=b;}});
    const request=async op=>{calls.push(op);return {writable:true,revision:1,vectorConfig:''};};
    function render(){cursor=0;return Settings({modelsOnly,request,invoke:assert.fail});}
    function flat(n){return n&&typeof n==='object'?[n,...n.children.flatMap(flat)]:[];}
    render();assert.deepEqual(calls,[]);effects.splice(0).forEach(fn=>fn());await new Promise(resolve=>setImmediate(resolve));
    const nodes=flat(render());assert.deepEqual(calls,['read']);assert.equal(nodes.some(n=>n.type===VectorSettings),modelsOnly);assert.equal(nodes.some(n=>n.children.includes('插件开关')),!modelsOnly);
  }
});
const chineseModel='bpemb/zh-wiki-10k-50d';
function directPanel({installed=false,install,request,vectorConfig=''}) {
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  const slots=[],effects=[],cleanups=[];let cursor=0,render;
  const react={
    createElement:(type,props,...children)=>({type,props:props||{},children}),
    useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],v=>slots[i]=typeof v==='function'?v(slots[i]):v];},
    useRef(initial){const i=cursor++;return slots[i]??={current:initial};},
    useEffect(fn,deps){const i=cursor++;if(!slots[i]||deps.some((v,n)=>v!==slots[i][n])){slots[i]=deps;effects.push(fn);}}
  };
  vm.runInNewContext(source.replace('  function Settings({ request,invoke,modelsOnly }) {','  expose(VectorSettings);\n  function Settings({ request,invoke,modelsOnly }) {'),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>react)}},expose:fn=>render=fn});
  const saved={revision:7,writable:true,vectorConfig};
  const props={saved,reload:async()=>{},onActivated:()=>{},request,invoke:async action=>action.op==='vectorModels'?{models:[{model:chineseModel,installed}]}:install(action)};
  function flat(node){return node&&typeof node==='object'?[node,...node.children.flatMap(flat)]:[];}
  function controls(){cursor=0;const nodes=flat(render(props));for(const fn of effects.splice(0)){const cleanup=fn();if(cleanup)cleanups.push(cleanup);}return nodes;}
  return {async open(){controls().find(n=>n.type==='select').props.onChange({target:{value:'local'}});controls();await new Promise(resolve=>setImmediate(resolve));},controls,unmount(){cleanups.forEach(cleanup=>cleanup());},button(){return controls().find(n=>n.type==='button'&&n.children.includes(installed?'启用此模型':'下载并启用'));}};
}
test('model panel explains offline defaults without triggering model I/O',()=>{
  const panel=directPanel({request:assert.fail,install:assert.fail});
  const note=panel.controls().find(n=>n.type==='p'&&n.children.join('').startsWith('内置检索无需联网。'));
  assert.match(note?.children.join('')??'',/只影响语义检索，不改变归档、按日期回查或自动召回/);
});
test('settings panel reads a single initial BOM without accepting a double one',()=>{
  for(const [prefix,expected] of [['\uFEFF','ollama'],['\uFEFF\uFEFF','invalid']]){
    const panel=directPanel({vectorConfig:prefix+JSON.stringify({provider:'ollama',model:'bge-m3'}),request:assert.fail,install:assert.fail});
    panel.controls();assert.equal(panel.controls().find(n=>n.type==='select').props.value,expected);
  }
});
test('direct activation installs once before a revision-checked save; installed models skip download',async()=>{
  for(const installed of [false,true]){
    let installs=0,writes=0;const value=JSON.stringify({provider:'local',model:chineseModel});
    const panel=directPanel({installed,install:async action=>{assert.equal(action.args.model,chineseModel);assert.equal(action.confirm,true);installs++;return {installed:chineseModel};},request:async(op,payload)=>{if(op==='saveVector'){assert.equal(payload.revision,7);assert.equal(payload.value,value);writes++;}return {vectorConfig:writes?value:'',revision:writes?8:7};}});
    await panel.open();const button=panel.button();assert.ok(button,'one-click activation');await Promise.all([button.props.onClick(),button.props.onClick()]);assert.equal(installs,installed?0:1);assert.equal(writes,1);assert.ok(panel.controls().some(n=>n.children.includes('已启用 '+chineseModel)));
  }
});
test('leaving the panel during download prevents a later activation write',async()=>{
  let finish,writes=0;
  const panel=directPanel({install:()=>new Promise(resolve=>finish=resolve),request:()=>{writes++;}});
  await panel.open();const pending=panel.button().props.onClick();panel.unmount();finish({installed:chineseModel});await pending;assert.equal(writes,0);
});
test('direct activation preserves current settings on install failure or revision conflict',async()=>{
  for(const conflict of [false,true]){
    let writes=0;const panel=directPanel({install:async()=>{if(!conflict)throw Error();return {installed:chineseModel};},request:async op=>{if(op==='saveVector'){writes++;throw Error('stale revision');}return {revision:8,vectorConfig:'newer'};}});
    await panel.open();assert.ok(panel.button());await panel.button().props.onClick();assert.ok(writes<=(conflict?1:0));const note=panel.controls().find(n=>n.props.role==='status').children.join('');assert.match(note,conflict?/配置版本已变化/:/下载或校验失败/);
  }
});
test('Ollama presets populate the editable model field without network or configuration writes',()=>{
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  const state=[];let cursor=0,render;
  const react={createElement:(type,props,...children)=>({type,props:props||{},children}),useEffect(){},useRef(initial){const n=cursor++;return state[n]??={current:initial};},useState(initial){const n=cursor++;if(!(n in state))state[n]=initial;return [state[n],v=>state[n]=v];}};
  vm.runInNewContext(source.replace('  function Settings({ request,invoke,modelsOnly }) {','  expose(VectorSettings);\n  function Settings({ request,invoke,modelsOnly }) {'),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>react)}},expose:fn=>render=fn});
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
