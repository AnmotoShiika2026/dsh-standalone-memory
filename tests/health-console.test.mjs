import test from 'node:test';
import assert from 'node:assert/strict';
import {createConsole} from '../modules/console/console-host.mjs';
import {healthFor} from '../modules/console/health.mjs';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function fixture(use, recheck=()=>true, config={}){
  const make=id=>({id,seq:2,header:{id,cwd:process.cwd()},inheritedEventCount:0});
  const a=make('synthetic-a'),b=make('synthetic-b'), sessions=new Map([[a.id,a],[b.id,b]]);
  const ctx={get:()=>({name:'synthetic-profile'}),sessions};
  const dispatch=createConsole(ctx,{use,config,select:id=>sessions.get(id),directory:{valid:s=>sessions.get(s.id)===s,recheck}});
  return {a,b,sessions,ctx,call:s=>dispatch({op:'status',sessionId:s.id})};
}

test('owner status is bound to the selected live instance and distinguishes empty storage from failure',async()=>{
  let fail=false;
  const {a,b,ctx,call,sessions}=fixture((_s,write)=>{
    assert.equal(write,false);
    if(fail)throw Error('synthetic-private-path');
  });
  healthFor(ctx).record(a,'archive','error','storage_unavailable');
  const first=await call(a);
  assert.equal(first.data.enabled,true);
  assert.equal(first.data.health.areas.archive.error,1);
  assert.equal((await call(b)).data.health.areas.archive.error,0);
  fail=true;
  const failed=await call(a);
  assert.equal(failed.data.storageUnavailable,true);
  assert.equal(Object.hasOwn(failed.data,'enabled'),false);
  assert.equal(failed.data.health.areas.archive.error,1);
  assert.doesNotMatch(JSON.stringify(failed),/synthetic-private-path|synthetic-a/);
  sessions.set(a.id,{...a});
  assert.equal((await call(a)).data.health.areas.archive.error,0);
});

test('a disabled automatic recall setting is separate from an empty health snapshot',async()=>{
  const {a,call}=fixture(()=>undefined,()=>true,{autoRecall:false});
  const {data}=await call(a);
  assert.equal(data.autoRecallEnabled,false);
  assert.ok(Object.values(data.health.areas.recall).every(n=>n===0));
});

test('health receipt displays only known counters and never unknown diagnostic text',()=>{
  const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
  let receipt;
  vm.runInNewContext(source.replace('  function Console({invoke,request}){','  expose(receipt);\n  function Console({invoke,request}){'),{
    window:{__ModuleLoader__:{load:({factory})=>factory(()=>({createElement(){}}))}},expose:fn=>receipt=fn,
  });
  const counts={ok:0,disabled:0,policy:0,no_match:0,no_attempt:0,error:0,partial:0};
  const lines=receipt('status',{
    enabled:true,profileEnabled:true,assistantGuarded:false,importEnabled:true,isolated:false,
    health:{version:1,areas:{archive:{...counts,ok:2,error:1,unknown:'private-detail'},recall:{...counts,no_match:3}}},
  }).join('\n');
  assert.match(lines,/归档：成功 2；执行失败 1/);
  assert.match(lines,/自动召回：未匹配 3/);
  assert.doesNotMatch(lines,/private-detail/);
  const writes={written:0,policy:0,duplicate:0,unverified:0};
  const detail=receipt('status',{
    health:{version:1,areas:{recall:{...counts}},archiveWrites:{user:{...writes,written:1,duplicate:2},assistant:{...writes,policy:3,unverified:4,extra:'private-detail'}}},
  }).join('\n');
  assert.match(detail,/用户原话：已写入 1；重复，无须写入 2/);
  assert.match(detail,/助手回复：按规则跳过 3；无法核实 4/);
  assert.doesNotMatch(detail,/private-detail/);
});

test('owner status does not release diagnostics if the selected session becomes stale',async()=>{
  let checks=0;
  const {a,ctx,call}=fixture(()=>undefined,()=>++checks===1);
  healthFor(ctx).record(a,'recall','ok');
  assert.deepEqual(await call(a),{ok:false,error:'stale_session'});
});

function compatRows(overrides={}){
  return [
    ['lifecycle','available','registration','core','none'],
    ['settings','unverified','none','core','verify'],
    ['events','missing','registration','core','check_host'],
    ['tools','unsupported','registration','core','check_host'],
    ['prompt','rejected','operation','core','check_host'],
    ['console','timeout','operation','optional','check_host'],
    ['features','unavailable','operation','optional','check_host'],
    ['persistence','empty','operation','scoped','none'],
    ['storage','unavailable','operation','scoped','keep_closed'],
  ].map(([name,state,evidence,impact,action])=>({name,state,evidence,impact,action,...(overrides[name]||{})}));
}

function compatReport(overrides={}){
  const keep = {full:[],degraded:['optional'],protected:['optional','scoped'],stopped:['core','optional','scoped']};
  const impacts = keep[overrides.mode] ?? [];
  const capabilities=compatRows().map(row=>{
    if(impacts.includes(row.impact)||row.action==='none'||row.action==='verify')return row;
    return {...row,state:'available',action:'none'};
  });
  return {
    version:1,adapter:'dsh-v1',plugin:'1.1.0',node:'24.21.0',sqlite:'3.50.0',dsh:null,
    range:'>=0.2.2-0 <0.3.0',format:0,behavior:'unverified',mode:'full',capabilities,...overrides,
  };
}

test('compatibility client renders the actual owner payload, never full for inconsistent evidence',async()=>{
  const {beginDiagnostics,activateDiagnostics,observeCapability}=await import('../modules/host/diagnostics.mjs');
  const ctx={};beginDiagnostics(ctx);activateDiagnostics(ctx);
  observeCapability(ctx,'storage','unsupported','operation');
  const dispatch=createConsole(ctx,{});
  let tamper=false;
  const stub=compatibilityFetch(async payload=>{
    const reply=JSON.parse(JSON.stringify(await dispatch(payload)));
    if(tamper)reply.data.mode='full';
    return reply;
  });
  const {mounted}=mountCompatibilityClient(stub.fetch);
  try{
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    await settleClient();
    assert.match(nodeText(mounted.tree),/运行模式：受保护/);
    assert.match(nodeText(mounted.tree),/存储（storage）：状态：不支持/);
    tamper=true;
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    await settleClient();
    assert.doesNotMatch(nodeText(mounted.tree),/运行模式：完整/);
    assert.match(nodeText(mounted.tree),/兼容报告无法识别/);
  }finally{mounted.unmount();}
});

function deferredValue(){
  let resolve,reject;
  const promise=new Promise((res,rej)=>{resolve=res;reject=rej});
  return {promise,resolve,reject};
}

function createClientRenderer(){
  const instances=new Map();
  let current=null,rootElement=null,rootTree=null,mounted=false,rendering=false,updatesAfterUnmount=0;
  function normalize(value,out){
    if(value===null||value===undefined||value===false||value===true)return;
    if(Array.isArray(value)){for(const item of value)normalize(item,out);return;}
    out.push(value);
  }
  function renderNode(node,path){
    if(node===null||node===undefined||node===false||node===true)return null;
    if(typeof node==='string'||typeof node==='number')return String(node);
    if(Array.isArray(node)){
      const parts=[];
      for(let i=0;i<node.length;i++){
        const rendered=renderNode(node[i],path+'.'+i);
        if(rendered===null)continue;
        if(Array.isArray(rendered))parts.push(...rendered);else parts.push(rendered);
      }
      return parts;
    }
    const type=node.type,props=node.props||{};
    if(typeof type==='function'){
      let instance=instances.get(path);
      if(!instance){instance={hooks:[],effects:[]};instances.set(path,instance);}
      const previous=current,active={instance,index:0,effects:[]};
      current=active;
      let output;
      try{output=type(props);}finally{current=previous;}
      for(const hookIndex of active.effects){
        const effect=instance.effects[hookIndex];
        if(effect&&effect.pending){
          effect.pending=false;
          const cleanup=effect.fn();
          effect.cleanup=typeof cleanup==='function'?cleanup:undefined;
        }
      }
      return renderNode(output,path);
    }
    const raw=[];normalize(props.children,raw);
    const children=[];
    for(let i=0;i<raw.length;i++){
      const rendered=renderNode(raw[i],path+'.'+i);
      if(rendered===null)continue;
      if(Array.isArray(rendered))children.push(...rendered);else children.push(rendered);
    }
    const {children:_children,...rest}=props;
    return {type,props:rest,children};
  }
  function renderRoot(){
    if(!mounted)return;
    rendering=true;
    try{rootTree=renderNode(rootElement,'root');}finally{rendering=false;}
  }
  const api={
    createElement(type,props,...children){
      const value={...(props||{})};
      if(children.length===0)value.children=undefined;
      else if(children.length===1)value.children=children[0];
      else value.children=children;
      return {type,props:value};
    },
    useState(initial){
      const active=current,i=active.index++,instance=active.instance;
      if(!(i in instance.hooks))instance.hooks[i]=typeof initial==='function'?initial():initial;
      const setValue=next=>{
        if(!mounted){updatesAfterUnmount++;return;}
        const previous=instance.hooks[i];
        const value=typeof next==='function'?next(previous):next;
        if(Object.is(value,previous))return;
        instance.hooks[i]=value;
        if(!rendering)renderRoot();
      };
      return [instance.hooks[i],setValue];
    },
    useRef(initial){
      const active=current,i=active.index++,instance=active.instance;
      if(!(i in instance.hooks))instance.hooks[i]={current:initial};
      return instance.hooks[i];
    },
    useEffect(fn,deps){
      const active=current,i=active.index++,instance=active.instance;
      const previous=instance.effects[i];
      const changed=!previous||deps===undefined||!Array.isArray(previous.deps)||!Array.isArray(deps)||deps.length!==previous.deps.length||deps.some((value,j)=>!Object.is(value,previous.deps[j]));
      if(!changed)return;
      if(previous&&typeof previous.cleanup==='function')previous.cleanup();
      instance.effects[i]={deps:Array.isArray(deps)?deps.slice():undefined,fn,pending:true,cleanup:undefined};
      active.effects.push(i);
    },
  };
  return {
    api,
    mount(element){
      rootElement=element;mounted=true;renderRoot();
      return {
        get tree(){return rootTree;},
        get updatesAfterUnmount(){return updatesAfterUnmount;},
        unmount(){
          if(!mounted)return;
          mounted=false;
          for(const instance of instances.values())for(const effect of instance.effects){
            if(effect&&typeof effect.cleanup==='function'){
              const cleanup=effect.cleanup;effect.cleanup=undefined;
              try{cleanup();}catch{}
            }
          }
        },
      };
    },
  };
}

function mountCompatibilityClient(fetchImpl,host={connection:{isLoopback:true}}){
  const renderer=createClientRenderer();
  let plugin=null,uuid=0;
  vm.runInNewContext(readFileSync(new URL('../client.js',import.meta.url),'utf8'),{
    window:{__ModuleLoader__:{load:({factory})=>{plugin=factory(()=>renderer.api);}}},
    fetch:fetchImpl,
    crypto:{randomUUID:()=>'00000000-0000-4000-8000-'+String(++uuid).padStart(12,'0')},
  });
  assert.ok(plugin);
  let renderSlot=null;
  const slots={
    inject(_name,register){register();},
    register(_meta,render){renderSlot=render;},
  };
  plugin.apply({remote:host.remote,get(name){
    if(name==='slots')return slots;
    if(name==='connection')return host.connection;
    throw new Error('unexpected client context '+name);
  }});
  assert.equal(typeof renderSlot,'function');
  const root=renderSlot();
  return {mounted:renderer.mount(root),request:root.props.request,invoke:root.props.invoke};
}

function nodeText(node){
  if(typeof node==='string')return node;
  if(!node||typeof node!=='object'||node.type==='style')return '';
  return (node.children||[]).map(nodeText).join('');
}

function findNode(root,predicate){
  let found=null;
  const walk=node=>{
    if(found||!node||typeof node!=='object')return;
    if(predicate(node)){found=node;return;}
    for(const child of node.children||[])walk(child);
  };
  walk(root);
  return found;
}

function buttonByText(root,title){
  return findNode(root,node=>node.type==='button'&&nodeText(node)===title);
}

function compatibilityFetch(handler){
  const calls=[];
  async function fetch(url,init){
    const body=JSON.parse(init.body);
    calls.push({url,init,body});
    const result=await handler(body.payload,calls.length-1);
    return {ok:true,json:async()=>({type:'server-response',rpcId:body.rpcId,result:{ok:true,value:result}})};
  }
  return {fetch,calls};
}

async function settleClient(){
  await Promise.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  await Promise.resolve();
}

test('compatibility panel mounts on the real home without auto requests and requires an explicit compatibility invoke',async()=>{
  const pending=deferredValue();
  const stub=compatibilityFetch(()=>pending.promise);
  const {mounted}=mountCompatibilityClient(stub.fetch);
  try{
    assert.equal(stub.calls.length,0);
    await settleClient();
    assert.equal(stub.calls.length,0);
    let text=nodeText(mounted.tree);
    assert.ok(text.includes('主要功能'));
    assert.ok(text.includes('宿主兼容检查'));
    const panel=findNode(mounted.tree,node=>node.type==='section'&&node.props['aria-label']==='宿主兼容检查');
    assert.ok(panel);
    assert.ok(text.includes('不读取会话、消息、文件或数据库，不改动设置，也不会自动运行。'));
    assert.equal(text.includes('运行模式：'),false);
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    assert.equal(stub.calls.length,1);
    assert.equal(stub.calls[0].url,'/standalone-memory-console/dispatch');
    assert.equal(stub.calls[0].init.method,'POST');
    assert.equal(stub.calls[0].body.type,'client-request');
    assert.equal(stub.calls[0].body.method,'dispatch');
    assert.deepEqual(stub.calls[0].body.payload,{op:'compatibility'});
    assert.deepEqual(Object.keys(stub.calls[0].body.payload),['op']);
    assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,true);
    assert.ok(nodeText(mounted.tree).includes('正在读取兼容报告…'));
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    assert.equal(stub.calls.length,1);
    await settleClient();
    assert.equal(stub.calls.length,1);
    pending.resolve({ok:true,data:compatReport({mode:'protected'})});
    await settleClient();
    text=nodeText(mounted.tree);
    assert.ok(text.includes('运行模式：受保护。该模式仅指当前已观察到的运行链，不是兼容结论。'));
    assert.ok(text.includes('插件版本：1.1.0；适配器：dsh-v1；Node 版本：24.21.0；SQLite 版本：3.50.0。'));
    assert.ok(text.includes('DSH 版本：未核验（未提供）；声明支持范围：>=0.2.2-0 <0.3.0；支持的格式代数：0；实际行为：未核验。'));
    assert.ok(text.includes('DSH 版本、真实行为和实际库格式未核验；格式代数只表示支持的代数，不代表当前数据库格式。'));
    assert.ok(text.includes('生命周期（lifecycle）：状态：可用；依据：宿主登记；影响：核心；建议：无需操作。'));
    assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,false);
    assert.equal(text.includes('报告中有无法识别或缺失的项目'),false);
  } finally { mounted.unmount(); }
});

test('compatibility panel renders every fixed mode and capability vocabulary without host detail',async()=>{
  const queue=[];
  const stub=compatibilityFetch(()=>{
    const next=queue.shift();
    if(!next)throw new Error('missing synthetic reply');
    return next;
  });
  const {mounted}=mountCompatibilityClient(stub.fetch);
  try{
    const modes=[['full','完整'],['degraded','降级'],['protected','受保护'],['stopped','已停止']];
    for(let index=0;index<modes.length;index++){
      queue.push({ok:true,data:compatReport({mode:modes[index][0]})});
      buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
      await settleClient();
      const text=nodeText(mounted.tree);
      assert.ok(text.includes('运行模式：'+modes[index][1]+'。该模式仅指当前已观察到的运行链，不是兼容结论。'));
      if(modes[index][0]==='stopped'){
        for(const row of [
          '生命周期（lifecycle）：状态：可用；依据：宿主登记；影响：核心；建议：无需操作。',
          '设置（settings）：状态：未核验；依据：没有可用证据；影响：核心；建议：需要核验。',
          '事件（events）：状态：缺失；依据：宿主登记；影响：核心；建议：检查宿主。',
          '工具（tools）：状态：不支持；依据：宿主登记；影响：核心；建议：检查宿主。',
          '提示词（prompt）：状态：已拒绝；依据：运行操作观察；影响：核心；建议：检查宿主。',
          '管理面板（console）：状态：超时；依据：运行操作观察；影响：可选；建议：检查宿主。',
          '功能（features）：状态：不可用；依据：运行操作观察；影响：可选；建议：检查宿主。',
          '持久化（persistence）：状态：空；依据：运行操作观察；影响：限定范围；建议：无需操作。',
          '存储（storage）：状态：不可用；依据：运行操作观察；影响：限定范围；建议：保持关闭。',
        ])assert.ok(text.includes(row),row);
      }
    }
    queue.push({ok:true,data:compatReport({mode:'full',node:null,sqlite:null})});
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    await settleClient();
    assert.ok(nodeText(mounted.tree).includes('插件版本：1.1.0；适配器：dsh-v1；Node 版本：未提供；SQLite 版本：未提供。'));
    assert.equal(stub.calls.length,5);
  } finally { mounted.unmount(); }
});

test('compatibility rendering hides unknown capability values and never passes hostile text through',async()=>{
  let reply=null;
  const stub=compatibilityFetch(()=>reply);
  const {mounted}=mountCompatibilityClient(stub.fetch);
  async function show(value){
    reply=value;
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    await settleClient();
    return nodeText(mounted.tree);
  }
  try{
    const sentinel='PRIVATE_UNMAPPED_7f3a';
    const rows=compatRows().map(row=>row.name==='storage'
      ?{...row,state:sentinel,evidence:'<img src=x onerror=alert(1)>',impact:'javascript:alert(1)',action:sentinel}
      :{...row,debug:sentinel});
    rows.push({name:sentinel,state:'available',evidence:'registration',impact:'core',action:'none'});
    rows.push({...compatRows().find(row=>row.name==='storage'),debug:sentinel});
    let text=await show({ok:true,data:{...compatReport({mode:'full'}),debug:sentinel,capabilities:rows}});
    assert.equal(text.includes('运行模式：完整'),false);
    assert.ok(text.includes('生命周期（lifecycle）：状态：可用；依据：宿主登记；影响：核心；建议：无需操作。'));
    assert.ok(text.includes('持久化（persistence）：状态：空；依据：运行操作观察；影响：限定范围；建议：无需操作。'));
    assert.equal(text.includes(sentinel),false);
    assert.equal(text.includes('<img'),false);
    assert.equal(text.includes('onerror'),false);
    assert.equal(text.includes('javascript:'),false);
    assert.equal(text.includes('存储（storage）'),false);
    assert.ok(text.includes('报告中有无法识别或缺失的项目，已隐藏；其余只按固定映射显示。'));
    assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,false);
    for(const field of ['state','evidence','impact','action']){
      text=await show({ok:true,data:compatReport({capabilities:compatRows({storage:{[field]:sentinel}})})});
      assert.equal(text.includes(sentinel),false,field);
      assert.equal(text.includes('存储（storage）'),false,field);
      assert.ok(text.includes('报告中有无法识别或缺失的项目，已隐藏；其余只按固定映射显示。'));
      assert.ok(text.includes('持久化（persistence）：状态：空；依据：运行操作观察；影响：限定范围；建议：无需操作。'));
    }
  } finally { mounted.unmount(); }
});

test('compatibility panel fails closed on malformed reports and raw host errors, then retries',async()=>{
  const sentinel='PRIVATE_HOST_FAILURE_4c1a';
  let reply=null,thrown=null;
  const stub=compatibilityFetch(()=>{
    if(thrown){const error=thrown;thrown=null;throw error;}
    return reply;
  });
  const {mounted}=mountCompatibilityClient(stub.fetch);
  async function show(value){
    reply=value;
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    await settleClient();
    return nodeText(mounted.tree);
  }
  try{
    for(const field of ['mode','plugin','adapter','behavior','format','dsh','range','node','sqlite']){
      const value=field==='format'?1:sentinel;
      const text=await show({ok:true,data:compatReport({[field]:value})});
      assert.ok(text.includes('兼容报告无法识别，未显示任何内容。'),field);
      assert.equal(text.includes('运行模式：'),false,field);
      assert.equal(text.includes(sentinel),false,field);
      assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,false,field);
    }
    for(const data of [
      compatReport({version:2}),
      compatReport({plugin:'1.0.1'}),
      compatReport({plugin:'1.0.0-secret'}),
      compatReport({node:'24.21.0-secret'}),
      compatReport({sqlite:'3.50.0-secret'}),
      compatReport({range:'>0.2.2-0 <0.3.0'}),
      {...compatReport(),capabilities:null},
      {...compatReport(),capabilities:Array.from({length:65},()=>compatRows()[0])},
    ]){
      const text=await show({ok:true,data});
      assert.ok(text.includes('兼容报告无法识别，未显示任何内容。'));
      assert.equal(text.includes('运行模式：'),false);
      assert.equal(text.includes('-secret'),false);
      assert.equal(text.includes('>0.2.2-0'),false);
    }
    let text=await show({ok:false,error:'unavailable',debug:sentinel});
    assert.ok(text.includes('兼容检查未能完成，请稍后重试。'));
    assert.equal(text.includes('暂时无法完成操作'),false);
    assert.equal(text.includes('未收到有效回执'),false);
    assert.equal(text.includes(sentinel),false);
    assert.equal(text.includes('运行模式：'),false);
    assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,false);
    text=await show({ok:false,error:sentinel});
    assert.ok(text.includes('兼容检查未能完成，请稍后重试。'));
    assert.equal(text.includes(sentinel),false);
    assert.equal(text.includes('未能确认这次操作的结果'),false);
    thrown=new Error(sentinel);
    buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
    await settleClient();
    text=nodeText(mounted.tree);
    assert.ok(text.includes('兼容检查未能完成，请稍后重试。'));
    assert.equal(text.includes(sentinel),false);
    assert.equal(text.includes('Error'),false);
    text=await show({ok:true,data:compatReport({mode:'degraded'})});
    assert.ok(text.includes('运行模式：降级。该模式仅指当前已观察到的运行链，不是兼容结论。'));
    assert.equal(text.includes('兼容检查未能完成'),false);
    assert.equal(text.includes('兼容报告无法识别'),false);
    assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,false);
  } finally { mounted.unmount(); }
});

test('compatibility panel ignores a pending reply after unmount',async()=>{
  const pending=deferredValue();
  const stub=compatibilityFetch(()=>pending.promise);
  const {mounted}=mountCompatibilityClient(stub.fetch);
  buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
  assert.equal(stub.calls.length,1);
  buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
  assert.equal(stub.calls.length,1);
  mounted.unmount();
  pending.resolve({ok:true,data:compatReport()});
  await settleClient();
  assert.equal(mounted.updatesAfterUnmount,0);
  assert.equal(nodeText(mounted.tree).includes('运行模式：'),false);
});

test('browser loopback must be true at dispatch and the same connection at delivery',async()=>{
  const pending=deferredValue();
  const stub=compatibilityFetch(()=>pending.promise);
  let writes=0;
  const host={connection:{isLoopback:'false'},remote:{settings:{async mutate(){return {ok:true,value:++writes};}}}};
  const {mounted,request,invoke}=mountCompatibilityClient(stub.fetch,host);
  const save=()=>request('saveVector',{value:'{}',revision:1});
  try {
    await assert.rejects(save());
    const refused=invoke({op:'compatibility'});
    pending.resolve({ok:true,data:{mode:'stale'}});
    await assert.rejects(refused);
    assert.equal(stub.calls.length,0);
    assert.equal(writes,0);
    host.connection.isLoopback=true;
    const read=invoke({op:'compatibility'}), write=save();
    host.connection={isLoopback:true};
    await Promise.all([assert.rejects(read),assert.rejects(write)]);
    assert.equal(stub.calls.length,1);
    assert.equal(writes,1); // Refusing delivery cannot undo a dispatched write.
    assert.equal(await save(),2);
    const pendingRead=invoke({op:'compatibility'});
    host.connection.isLoopback=false;
    await assert.rejects(pendingRead);
  } finally { mounted.unmount(); }
});

test('compatibility panel states the internal contract and matches recovery advice to each fault without leaking fields',async()=>{
  const sentinel='PRIVATE_RECOVERY_6f3a';
  const extras={debug:sentinel,detail:sentinel,advice:sentinel,message:sentinel,path:sentinel,title:sentinel,summary:sentinel,recovery:[sentinel]};
  const clean=compatReport().capabilities;
  const faults={
    events:{state:'missing',evidence:'registration',action:'check_host'},
    console:{state:'timeout',evidence:'operation',action:'check_host'},
    storage:{state:'unavailable',evidence:'operation',action:'keep_closed'},
    persistence:{state:'unavailable',evidence:'operation',action:'keep_closed'},
  };
  const hints={events:'加载器',console:'独立',storage:'不降级数据库',persistence:'冷读'};
  const cases=[
    ['full',[]], ['stopped',['events']], ['degraded',['console']],
    ['protected',['storage']], ['protected',['persistence']], ['stopped',Object.keys(faults)],
  ];
  let reply=null;
  const stub=compatibilityFetch(()=>reply);
  const {mounted}=mountCompatibilityClient(stub.fetch);
  try {
    for(const [mode,failed] of cases){
      const name=mode+': '+failed.join(',');
      const capabilities=clean.map(row=>({...row,...extras,...(failed.includes(row.name)?faults[row.name]:{})}));
      reply={ok:true,data:{...compatReport({mode,capabilities}),...extras}};
      buttonByText(mounted.tree,'宿主兼容检查').props.onClick();
      await settleClient();
      const text=nodeText(mounted.tree);
      assert.equal(text.includes('兼容报告无法识别'),false,name);
      assert.ok(text.includes('内部契约：v1'),name);
      for(const [key,hint] of Object.entries(hints))assert.equal(text.includes(hint),failed.includes(key),name+hint);
      assert.equal(text.includes(sentinel),false,name+': extra fields leaked');
      assert.equal(buttonByText(mounted.tree,'宿主兼容检查').props.disabled,false,name);
    }
    assert.equal(stub.calls.length,cases.length);
  } finally { mounted.unmount(); }
});
