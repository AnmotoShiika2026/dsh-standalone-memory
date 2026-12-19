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
import {readStartupConfig} from '../modules/console/settings-host.mjs';
import {createConsole} from '../modules/console/console-host.mjs';
import {registerConsoleTransport} from '../modules/console/console-transport.mjs';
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
test('console transport classifies a missing host without exposing the cause',()=>{
  const denied={get(){throw Error('C:\\secret\\profile');}};
  assert.throws(()=>registerConsoleTransport(denied,()=>{}),error=>error.code==='host_console_unavailable'&&!('cause' in error)&&!String(error.stack).includes('secret'));
  assert.throws(()=>registerConsoleTransport({get(){return {};}},()=>{}),error=>error.code==='host_console_unsupported');
});

test('console transport accepts a callable RC4 route cleanup without reading then', async () => {
  const signal = new AbortController().signal;
  const owner = {principal: {kind: 'owner'}, signal};
  let handler, releases = 0;
  const cleanup = () => { releases++; };
  Object.defineProperty(cleanup, 'then', {get() { throw Error('not an asynchronous registration'); }});
  const services = {
    connection: {browserPeer: owner, register(_, route, fn) {
      assert.equal(route, '/standalone-memory-console'); handler = fn; return cleanup;
    }},
    webServer: {host: '127.0.0.1', server: {address: () => ({address: '127.0.0.1'})}},
  };
  const response = {ok: true, data: {verified: true}};
  const dispose = registerConsoleTransport({get: key => services[key]}, () => response);
  assert.deepEqual(await handler('dispatch', {op: 'compatibility'}, signal, owner), {ok: true, value: response});
  dispose(); dispose();
  assert.equal(releases, 1);
  assert.deepEqual(await handler('dispatch', {op: 'compatibility'}, signal, owner), {ok: true, value: {ok: false, error: 'unavailable'}});
});

function consoleTransportHarness(dispatch, owner) {
  let handler, hostDisposals = 0;
  const services = {
    connection: {browserPeer: owner, register(_, __, fn) { handler = fn; return () => { hostDisposals++; }; }},
    webServer: {host: '127.0.0.1', server: {address: () => ({address: '127.0.0.1'})}},
  };
  const dispose = registerConsoleTransport({get: key => services[key]}, dispatch);
  return {owner, services, dispose, get handler() { return handler; }, get hostDisposals() { return hostDisposals; }};
}

test('console transport guard: browserPeer replacement during dispatch withholds content', async () => {
  const secret = 'peer-replacement-private-result', calls = [];
  let settle;
  const h = consoleTransportHarness(input => { calls.push(input); return new Promise(resolve => { settle = () => resolve({ok: true, data: {content: secret}}); }); }, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  const signal = new AbortController().signal, request = {op: 'vectorModels'};
  const accepted = h.handler('dispatch', request, signal, h.owner);
  settle();
  assert.deepEqual(await accepted, {ok: true, value: {ok: true, data: {content: secret}}});
  const pending = h.handler('dispatch', request, signal, h.owner);
  assert.equal(calls.length, 2);
  h.services.connection.browserPeer = {principal: {kind: 'owner'}, signal: new AbortController().signal};
  settle();
  const refused = await pending;
  assert.deepEqual(refused, {ok: true, value: {ok: false, error: 'unavailable'}});
  assert.equal(JSON.stringify(refused).includes(secret), false);
});

test('console transport guard: owner or loopback revocation during dispatch withholds content', async () => {
  const secret = 'revocation-private-result';
  const cases = [
    ['owner principal revoked', h => { h.owner.principal = {kind: 'guest'}; }],
    ['web host escapes loopback', h => { h.services.webServer.host = '0.0.0.0'; }],
    ['listener address escapes loopback', h => { h.services.webServer.server.address = () => ({address: '192.0.2.10'}); }],
  ];
  for (const [name, mutate] of cases) {
    let settle;
    const h = consoleTransportHarness(() => new Promise(resolve => { settle = () => resolve({ok: true, data: {content: secret}}); }), {principal: {kind: 'owner'}, signal: new AbortController().signal});
    const signal = new AbortController().signal, request = {op: 'vectorModels'};
    const accepted = h.handler('dispatch', request, signal, h.owner);
    settle();
    assert.deepEqual(await accepted, {ok: true, value: {ok: true, data: {content: secret}}}, name + ' positive control');
    const pending = h.handler('dispatch', request, signal, h.owner);
    mutate(h);
    settle();
    const refused = await pending;
    assert.deepEqual(refused, {ok: true, value: {ok: false, error: 'unavailable'}}, name);
    assert.equal(JSON.stringify(refused).includes(secret), false, name + ' leaks content');
  }
  let calls = 0;
  const dispatch = () => { calls++; return {ok: true, data: {content: secret}}; };
  const guest = consoleTransportHarness(dispatch, {principal: {kind: 'guest'}, signal: new AbortController().signal});
  assert.deepEqual(await guest.handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, guest.owner), {ok: true, value: {ok: false, error: 'unavailable'}}, 'revoked owner before dispatch');
  const remote = consoleTransportHarness(dispatch, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  remote.services.webServer.host = '192.0.2.10';
  assert.deepEqual(await remote.handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, remote.owner), {ok: true, value: {ok: false, error: 'unavailable'}}, 'non-loopback before dispatch');
  assert.equal(calls, 0);
});

test('console transport guard: signal abort during dispatch withholds content', async () => {
  const secret = 'abort-private-result';
  for (const source of ['request', 'peer']) {
    let settle, dispatchSignal;
    const calls = [];
    const h = consoleTransportHarness((input, signal) => { calls.push(input); dispatchSignal = signal; return new Promise(resolve => { settle = () => resolve({ok: true, data: {content: secret}}); }); }, {principal: {kind: 'owner'}, signal: new AbortController().signal});
    const requestAbort = new AbortController(), peerAbort = new AbortController();
    if (source === 'peer') h.owner.signal = peerAbort.signal;
    const live = new AbortController().signal, request = {op: 'vectorModels'};
    const accepted = h.handler('dispatch', request, live, h.owner);
    settle();
    assert.deepEqual(await accepted, {ok: true, value: {ok: true, data: {content: secret}}}, source + ' positive control');
    const pending = h.handler('dispatch', request, source === 'request' ? requestAbort.signal : live, h.owner);
    (source === 'request' ? requestAbort : peerAbort).abort();
    assert.equal(dispatchSignal.aborted, true, source + ' abort propagated to dispatch');
    settle();
    const refused = await pending;
    assert.deepEqual(refused, {ok: true, value: {ok: false, error: 'unavailable'}}, source);
    assert.equal(JSON.stringify(refused).includes(secret), false, source + ' leaks content');
    assert.equal(calls.length, 2);
  }
  let calls = 0;
  const h = consoleTransportHarness(() => { calls++; return {ok: true, data: {content: secret}}; }, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await h.handler('dispatch', {op: 'vectorModels'}, aborted.signal, h.owner), {ok: true, value: {ok: false, error: 'unavailable'}}, 'pre-aborted request');
  h.owner.signal = AbortSignal.abort();
  assert.deepEqual(await h.handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, h.owner), {ok: true, value: {ok: false, error: 'unavailable'}}, 'pre-aborted peer');
  assert.equal(calls, 0);
});

test('console transport guard: explicit dispose revokes a retained handler', async () => {
  let calls = 0;
  const h = consoleTransportHarness(async () => { calls++; return {ok: true, data: {content: 'before-dispose'}}; }, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  assert.equal(typeof h.dispose, 'function');
  const signal = new AbortController().signal, request = {op: 'vectorModels'};
  assert.deepEqual(await h.handler('dispatch', request, signal, h.owner), {ok: true, value: {ok: true, data: {content: 'before-dispose'}}});
  h.dispose();
  assert.equal(h.hostDisposals, 1);
  assert.deepEqual(await h.handler('dispatch', request, signal, h.owner), {ok: true, value: {ok: false, error: 'unavailable'}});
  assert.equal(calls, 1);
});

test('console transport guard: explicit dispose during dispatch withholds the pending result', async () => {
  const secret = 'dispose-pending-private-result';
  let settle;
  const calls = [];
  const h = consoleTransportHarness(() => { calls.push(1); return new Promise(resolve => { settle = () => resolve({ok: true, data: {content: secret}}); }); }, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  const signal = new AbortController().signal, request = {op: 'vectorModels'};
  const accepted = h.handler('dispatch', request, signal, h.owner);
  settle();
  assert.deepEqual(await accepted, {ok: true, value: {ok: true, data: {content: secret}}});
  const pending = h.handler('dispatch', request, signal, h.owner);
  h.dispose();
  settle();
  const refused = await pending;
  assert.deepEqual(refused, {ok: true, value: {ok: false, error: 'unavailable'}});
  assert.equal(JSON.stringify(refused).includes(secret), false);
  assert.equal(calls.length, 2);
});

test('console transport guard: accessor requests and arguments are rejected without invoking getters', async () => {
  const secret = 'accessor-private-secret';
  let opReads = 0, argsReads = 0, nestedReads = 0, hiddenReads = 0, symbolReads = 0;
  const opInput = {};
  Object.defineProperty(opInput, 'op', {enumerable: true, get() { opReads++; return 'vectorModels'; }});
  const argsInput = {op: 'sessions'};
  Object.defineProperty(argsInput, 'args', {enumerable: true, get() { argsReads++; return {page: 1}; }});
  const nestedInput = {op: 'sessions', args: {}};
  Object.defineProperty(nestedInput.args, 'page', {enumerable: true, get() { nestedReads++; return 1; }});
  const hiddenInput = {op: 'vectorModels'};
  Object.defineProperty(hiddenInput, 'toJSON', {enumerable: false, get() { hiddenReads++; return () => ({op: 'vectorModels'}); }});
  const symbolKey = Symbol('hidden');
  const symbolInput = {op: 'vectorModels'};
  Object.defineProperty(symbolInput, symbolKey, {enumerable: true, get() { symbolReads++; return secret; }});
  const cases = [
    ['op getter', opInput, () => opReads],
    ['args getter', argsInput, () => argsReads],
    ['nested args getter', nestedInput, () => nestedReads],
    ['hidden getter', hiddenInput, () => hiddenReads],
    ['symbol getter', symbolInput, () => symbolReads],
  ];
  let dispatchCalls = 0;
  const dispatch = async () => { dispatchCalls++; return {ok: true, data: {content: 'accessor-accepted'}}; };
  const h = consoleTransportHarness(dispatch, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  const signal = new AbortController().signal;
  assert.deepEqual(await h.handler('dispatch', {op: 'vectorModels'}, signal, h.owner), {ok: true, value: {ok: true, data: {content: 'accessor-accepted'}}}, 'plain request positive control');
  assert.deepEqual(await h.handler('dispatch', {op: 'sessions', args: {page: 1}}, signal, h.owner), {ok: true, value: {ok: true, data: {content: 'accessor-accepted'}}}, 'plain nested args positive control');
  const before = dispatchCalls;
  for (const [name, input, reads] of cases) {
    const result = await h.handler('dispatch', input, signal, h.owner);
    assert.deepEqual(result, {ok: true, value: {ok: false, error: 'invalid_request'}}, name);
    assert.equal(JSON.stringify(result).includes(secret), false, name + ' leaks secret');
    assert.equal(reads(), 0, name + ' invoked getter');
    assert.equal(dispatchCalls, before, name + ' dispatched');
  }
});

test('console transport guard: proxy requests and arguments are rejected without invoking traps', async () => {
  const secret = 'proxy-private-secret';
  let dispatchCalls = 0;
  const dispatch = async () => { dispatchCalls++; return {ok: true, data: {content: secret}}; };
  const h = consoleTransportHarness(dispatch, {principal: {kind: 'owner'}, signal: new AbortController().signal});
  const signal = new AbortController().signal;
  assert.deepEqual(await h.handler('dispatch', {op: 'vectorModels'}, signal, h.owner), {ok: true, value: {ok: true, data: {content: secret}}}, 'plain request positive control');
  assert.deepEqual(await h.handler('dispatch', {op: 'sessions', args: {page: 1}}, signal, h.owner), {ok: true, value: {ok: true, data: {content: secret}}}, 'plain nested args positive control');
  const before = dispatchCalls;
  const makeProxy = (target, note) => new Proxy(target, {
    get(target, key, receiver) { note('get'); return Reflect.get(target, key, receiver); },
    getPrototypeOf(target) { note('getPrototypeOf'); return Reflect.getPrototypeOf(target); },
    getOwnPropertyDescriptor(target, key) { note('getOwnPropertyDescriptor'); return Reflect.getOwnPropertyDescriptor(target, key); },
    ownKeys(target) { note('ownKeys'); return Reflect.ownKeys(target); },
    has(target, key) { note('has'); return Reflect.has(target, key); },
  });
  const proxyCase = target => { const touched = []; return [makeProxy(target, name => touched.push(name)), () => touched]; };
  const cases = [];
  { const [proxy, touched] = proxyCase({op: 'vectorModels'}); cases.push(['proxy request', proxy, touched]); }
  { const [proxy, touched] = proxyCase({}); cases.push(['proxy args', {op: 'vectorModels', args: proxy}, touched]); }
  { const [proxy, touched] = proxyCase({}); cases.push(['nested proxy args', {op: 'sessions', args: {page: 1, nested: proxy}}, touched]); }
  const revocable = Proxy.revocable({op: 'vectorModels'}, {});
  revocable.revoke();
  cases.push(['revoked proxy request', revocable.proxy, () => []]);
  let hostileTouches = 0;
  const hostile = new Proxy({op: 'vectorModels'}, {
    get() { hostileTouches++; throw Error(secret); },
    getPrototypeOf() { hostileTouches++; throw Error(secret); },
    getOwnPropertyDescriptor() { hostileTouches++; throw Error(secret); },
    ownKeys() { hostileTouches++; throw Error(secret); },
  });
  cases.push(['hostile proxy request', hostile, () => hostileTouches ? ['touched'] : []]);
  for (const [name, input, touched] of cases) {
    const result = await h.handler('dispatch', input, signal, h.owner);
    assert.deepEqual(result, {ok: true, value: {ok: false, error: 'invalid_request'}}, name);
    assert.equal(JSON.stringify(result).includes(secret), false, name + ' leaks secret');
    assert.deepEqual(touched(), [], name + ' invoked proxy traps');
  }
  assert.equal(dispatchCalls, before);
});

test('console transport guard: hostile host accessors and proxies are refused without leaking secrets', async () => {
  const secret = 'host-private-secret';
  const unavailable = error => error.code === 'host_console_unavailable' && error.message === 'Host console unavailable' && !('cause' in error) && !String(error.stack).includes(secret);
  let dispatchCalls = 0;
  const dispatch = async () => { dispatchCalls++; return {ok: true, data: {content: secret}}; };
  assert.throws(() => registerConsoleTransport({get get() { throw Error(secret); }}, dispatch), unavailable);
  assert.throws(() => registerConsoleTransport(new Proxy({}, {get() { throw Error(secret); }}), dispatch), unavailable);
  assert.throws(() => registerConsoleTransport({get() { throw Error(secret); }}, dispatch), unavailable);
  const deniedConnection = {browserPeer: {principal: {kind: 'owner'}}};
  Object.defineProperty(deniedConnection, 'register', {get() { throw Error(secret); }});
  assert.throws(() => registerConsoleTransport({get: key => key === 'connection' ? deniedConnection : {host: '127.0.0.1', server: {address: () => ({address: '127.0.0.1'})}}}, dispatch), unavailable);
  assert.equal(dispatchCalls, 0);
  const baseOwner = {principal: {kind: 'owner'}, signal: new AbortController().signal};
  const make = peer => {
    let handler;
    const services = {connection: {browserPeer: peer, register(_, __, fn) { handler = fn; return () => {}; }}, webServer: {host: '127.0.0.1', server: {address: () => ({address: '127.0.0.1'})}}};
    registerConsoleTransport({get: key => services[key]}, dispatch);
    return {handler, services};
  };
  const refused = {ok: true, value: {ok: false, error: 'unavailable'}};
  const check = async (name, result) => {
    assert.deepEqual(result, refused, name);
    assert.equal(JSON.stringify(result).includes(secret), false, name + ' leaks secret');
  };
  { const {handler, services} = make(baseOwner); Object.defineProperty(services.webServer, 'host', {get() { throw Error(secret); }}); await check('web host getter', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, baseOwner)); }
  { const {handler, services} = make(baseOwner); Object.defineProperty(services.webServer.server, 'address', {get() { throw Error(secret); }}); await check('listener address getter', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, baseOwner)); }
  { const {handler, services} = make(baseOwner); services.webServer.server.address = () => { throw Error(secret); }; await check('listener address throw', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, baseOwner)); }
  { const {handler, services} = make(baseOwner); Object.defineProperty(services.connection, 'browserPeer', {get() { throw Error(secret); }}); await check('browserPeer getter', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, baseOwner)); }
  { const peer = {signal: new AbortController().signal}; Object.defineProperty(peer, 'principal', {get() { throw Error(secret); }}); const {handler} = make(peer); await check('principal getter', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, peer)); }
  { const peer = {principal: {kind: 'owner'}}; Object.defineProperty(peer, 'signal', {get() { throw Error(secret); }}); const {handler} = make(peer); await check('peer signal getter', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, peer)); }
  { const {handler} = make(baseOwner); const badSignal = {get aborted() { throw Error(secret); }}; await check('request signal getter', await handler('dispatch', {op: 'vectorModels'}, badSignal, baseOwner)); }
  { const peer = new Proxy({}, {get() { throw Error(secret); }}); const {handler} = make(peer); await check('proxy peer', await handler('dispatch', {op: 'vectorModels'}, new AbortController().signal, peer)); }
  assert.equal(dispatchCalls, 0);
});

test('console transport drops suspended delivery even when dispatch ignores abort', {timeout:2000}, async () => {
  for (const mode of ['dispose','abort']) {
    let reject, signal;
    const h = consoleTransportHarness((_req, combined) => {
      signal = combined;
      return new Promise((_resolve, fail) => { reject = fail; });
    }, {principal:{kind:'owner'}});
    const controller = new AbortController();
    const pending = h.handler('dispatch',{op:'sessions'},controller.signal,h.owner);
    if (mode === 'abort') controller.abort(); else h.dispose();
    assert.deepEqual((await pending).value,{ok:false,error:'unavailable'});
    assert.equal(signal.aborted,true);
    reject(Error('late private rejection'));
    h.dispose();
    assert.equal(h.hostDisposals,1);
  }
});

test('console transport snapshots JSON arrays and checks live service bindings', async () => {
  const owner = {principal:{kind:'owner'}};
  const h = consoleTransportHarness(async request => {
    await Promise.resolve();
    return {ok:true,data:request.args.sessionIds};
  },owner);
  const run = args => h.handler('dispatch',{op:'verifySessions',args},new AbortController().signal,owner);
  const args = {sessionIds:['a','b']};
  const result = run(args);
  args.sessionIds[1] = 'changed';
  assert.deepEqual((await result).value,{ok:true,data:['a','b']});
  const circular = {}; circular.self = circular;
  for (const bad of [circular,{sessionIds:Array(2)},{sessionIds:['x'.repeat(131072)]}]) {
    assert.deepEqual((await run(bad)).value,{ok:false,error:'invalid_request'});
  }
  const pending = run(args);
  h.services.connection = {...h.services.connection};
  for (const res of [await pending,await run(args)]) assert.deepEqual(res.value,{ok:false,error:'unavailable'});
});

test('explicit refusal after retaining an owner handler cannot authorize dispatch', async () => {
  let retained, calls=0;
  const peer = {principal:{kind:'owner'}};
  const services = {
    connection:{browserPeer:peer,register(_ctx,_path,fn){retained=fn;return false;}},
    webServer:{host:'127.0.0.1',server:{address:()=>({address:'127.0.0.1'})}},
  };
  assert.throws(()=>registerConsoleTransport({get:k=>services[k]},()=>calls++), {code:'host_console_rejected'});
  const result = await retained('dispatch',{},new AbortController().signal,peer);
  assert.equal(result.value.error,'unavailable');
  assert.equal(calls,0);
});
