import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
function panel(importHandler){
 const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');let Console,i=0;const state=[];
 const R={createElement:(type,props,...children)=>({type,props:props||{},children}),useEffect(){},useState(v){const n=i++;if(!(n in state))state[n]=v;return [state[n],v=>state[n]=typeof v==='function'?v(state[n]):v]},useRef(v){return state[i++]??={current:v}}};
 vm.runInNewContext(source.replace('  function Console({invoke,request}){','  expose(Console);\n  function Console({invoke,request}){'),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>R)}},btoa,expose:c=>Console=c});
 const calls=[],rows=['warm','cold','derived'].map((id,i)=>({id,title:id+' name',actionable:!i,reason:['','profile_unverified','derived_session'][i],...(i?{}:{sessionIsolated:false,globalIsolated:false,isolated:false})}));let fail=false;
 async function invoke(r){calls.push(r);if(fail)throw Error();switch(r.op){case 'workspaces':return {page:1,items:[{workspaceId:'w',cwd:'/safe',displayName:'Project',count:3}]};case 'workspaceSessions':return {page:1,workspaceId:'w',items:rows};case 'verifySessions':return {workspaceId:'w',items:r.args.sessionIds.map(id=>rows.find(s=>s.id===id))};case 'setSessionIsolation':return {updated:r.args.sessionIds.length,globalIsolated:false};case 'importReferences':return {items:[{classification:'reference',provenance:'post_import',role:'assistant',text:'REFERENCE '+r.args.page,source:{sessionId:r.args.sessionId,seq:1}}],nextPage:r.args.page===1?2:null};case 'importSessions':if(importHandler)return importHandler(r);return {items:r.args.sessionIds.map(id=>({id,status:'ok',inserted:0,referenceCount:2,skippedCount:3})),inserted:0,referenceCount:r.args.sessionIds.length*2,skippedCount:r.args.sessionIds.length*3};default:throw Error();}}
 function flat(node){if(!node||typeof node!=='object')return [];if(node.type?.name==='SessionChooser')return flat(node.type(node.props));return [node,...node.children.flatMap(flat)];}
 function nodes(){i=0;return flat(Console({invoke,request:assert.fail}));}
 function fileHarness(component,invokeFile){state.length=0;const all=()=>{i=0;return flat(component({invoke:invokeFile}))};return {all,button:t=>all().find(n=>n.type==='button'&&n.children.includes(t)),field:t=>all().find(n=>n.props['aria-label']===t)}}
 return {calls,rows,fileHarness,fail(){fail=true},nodes,button:t=>nodes().find(n=>n.type==='button'&&n.children.includes(t)),check:t=>nodes().find(n=>n.props['aria-label']===t)};
}
const tick=()=>new Promise(r=>setImmediate(r));
test('file fallback stays available when the session directory fails',async()=>{const p=panel();p.fail();p.button('导入旧对话').props.onClick();await tick();assert.ok(p.nodes().some(n=>n.type?.name==='SelectedFileImport'));assert.ok(!p.calls.some(c=>c.op==='importSelectedFile'));});
test('empty file targets explain recovery without asking for a new session or allowing a write',async()=>{
 const p=panel();p.fail();p.button('导入旧对话').props.onClick();await tick();const C=p.nodes().find(n=>n.type?.name==='SelectedFileImport').type;
 const sent=[],f=p.fileHarness(C,async r=>{sent.push(r.op);return {page:1,items:[],nextPage:null}});
 f.field('会话文件').props.onChange({target:{files:[{size:1,name:'old.jsonl',arrayBuffer:assert.fail}]}});await f.button('加载目标工作区').props.onClick();
 assert.ok(f.all().some(n=>n.props.role==='status'&&n.children.includes('宿主未提供可核验的目标工作区，未写入任何记录。请在工作区恢复后重试。')));
 const submit=f.button('确认导入所选文件');assert.equal(submit.props.disabled,true);await submit.props.onClick();assert.deepEqual(sent,['fileImportTargets']);
});
test('file content is read only after explicit confirmation, sends bytes not path, rejects oversize and duplicate clicks',async()=>{
 const p=panel();p.button('导入旧对话').props.onClick();await tick();const Component=p.nodes().find(n=>n.type?.name==='SelectedFileImport').type;
 const sent=[],bytes=Buffer.alloc(24578,241);let reads=0;
 const f=p.fileHarness(Component,async r=>{sent.push(r);if(r.op==='fileImportTargets')return {page:1,items:[{workspaceId:'w',displayName:'Project',cwd:'/safe'}]};if(r.op==='importSelectedFile')return {status:'ok',inserted:0,referenceCount:4,skippedCount:0,destination:'imported_references'};assert.fail()});
 const choose=file=>f.field('会话文件').props.onChange({target:{files:[file]}});choose({size:8*1024*1024+1});assert.ok(f.button('确认导入所选文件').props.disabled);
 choose({name:'archive.jsonl',size:bytes.length,async arrayBuffer(){reads++;return bytes}});await f.button('加载目标工作区').props.onClick();f.field('目标工作区').props.onChange({target:{value:'w'}});assert.equal(reads,0);assert.deepEqual(sent.map(r=>r.op),['fileImportTargets']);assert.ok(f.all().some(n=>n.children.includes('待确认：archive.jsonl（24578 字节） → Project · /safe')));
 assert.ok(f.button('查看工作区文件后导入记录'));
 const go=f.button('确认导入所选文件').props.onClick;await Promise.all([go(),go()]);assert.equal(reads,1);assert.equal(sent.length,2);assert.deepEqual(JSON.parse(JSON.stringify(sent[1])),{op:'importSelectedFile',args:{workspaceId:'w',base64:bytes.toString('base64')},confirm:true});assert.ok(f.all().some(n=>n.children.some(t=>typeof t==='string'&&t.includes('新增后导入记录 4 条'))));
});
test('file reference reader works after reopening without a file or a session selection',async()=>{const p=panel();p.fail();p.button('导入旧对话').props.onClick();await tick();const C=p.nodes().find(n=>n.type?.name==='SelectedFileImport').type;const sent=[];const f=p.fileHarness(C,async r=>{sent.push(r);if(r.op==='fileImportTargets')return {page:1,items:[{workspaceId:'w',cwd:'/w',displayName:'W'}]};assert.equal(r.op,'fileImportReferences');return {page:r.args.page,items:[{classification:'reference',provenance:'post_import',text:'FILE '+r.args.page}],nextPage:r.args.page===1?2:null}});await f.button('加载目标工作区').props.onClick();f.field('目标工作区').props.onChange({target:{value:'w'}});await f.button('查看工作区文件后导入记录').props.onClick();await f.button('下一页文件记录').props.onClick();assert.ok(f.all().some(n=>n.children.includes('FILE 2')));assert.deepEqual(sent.slice(1).map(r=>[r.args.workspaceId,r.args.page]),[['w',1],['w',2]]);});
test('both management tabs place their only refresh action in the header',async()=>{const p=panel();for(const tab of ['导入旧对话','会话记忆隔离']){p.button(tab).props.onClick();await tick();const refresh=p.button('刷新会话清单');assert.ok(p.nodes().find(n=>n.type==='header')?.children.some(n=>n?.children?.includes('刷新会话清单')));assert.ok(refresh);assert.ok(!p.nodes().some(n=>n.children.some(t=>typeof t==='string'&&t.includes('包括不能操作的项目'))));}});
test('manual legacy import tickets are sent only at confirmation',async()=>{const p=panel();p.rows[1].manualImportToken='a'.repeat(64);p.button('导入旧对话').props.onClick();await tick();p.check('全选会话').props.onChange({target:{checked:true}});await p.button('核验所选').props.onClick();assert.ok(!p.calls.some(c=>c.op==='importSessions'));await p.button('开始导入').props.onClick();const r=p.calls.find(c=>c.op==='importSessions');assert.equal(r.args.manualImportTokens?.cold,'a'.repeat(64));});
test('batch selection includes tentative cold rows; only independently verified rows reach import',async()=>{
 const p=panel();p.button('导入旧对话').props.onClick();await tick();p.check('全选会话').props.onChange({target:{checked:true}});
 assert.ok(p.nodes().some(n=>n.children.some(x=>typeof x==='string'&&x.includes('已勾选 3 个'))));
 assert.equal(p.button('开始导入'),undefined);await p.button('核验所选').props.onClick();assert.ok(p.calls.some(c=>c.op==='verifySessions'||p.calls.filter(x=>x.op==='workspaces').length===2));
 assert.ok(!p.calls.some(c=>c.op==='importSessions'));await p.button('开始导入').props.onClick();assert.deepEqual(Array.from(p.calls.find(c=>c.op==='importSessions').args.sessionIds),['warm']);
});
test('changing an isolated session to shared checks a fresh baseline and preserves an explicit uncheck on refresh',async()=>{
 const p=panel();p.rows[0].sessionIsolated=true;p.button('会话记忆隔离').props.onClick();await tick();p.button('展开 Project').props.onClick();assert.equal(p.check('会话 warm name').props.checked,true);p.check('会话 warm name').props.onChange({target:{checked:false}});await p.button('刷新会话清单').props.onClick();assert.equal(p.check('会话 warm name').props.checked,false);assert.equal(p.button('核验所选'),undefined);await p.button('保存隔离变更').props.onClick();assert.ok(!p.calls.some(c=>c.op==='verifySessions'));assert.equal(p.calls.find(c=>c.op==='setSessionIsolation').args.enabled,false);
});
test('a cold selection still needs its own host proof after directory metadata turns actionable',async()=>{
 const p=panel();p.button('导入旧对话').props.onClick();await tick();p.check('全选会话').props.onChange({target:{checked:true}});Object.assign(p.rows[1],{actionable:true,sessionIsolated:false,globalIsolated:false,isolated:false});await p.button('刷新会话清单').props.onClick();await p.button('核验所选').props.onClick();assert.deepEqual(Array.from(p.calls.find(c=>c.op==='verifySessions').args.sessionIds),['cold','derived']);
});
test('derived import selection can page reference-only material; isolation cannot select it',async()=>{const p=panel();p.rows[2].manualImportToken='b'.repeat(64);p.button('导入旧对话').props.onClick();await tick();p.button('展开 Project').props.onClick();p.check('会话 derived name').props.onChange({target:{checked:true}});assert.ok(!p.calls.some(x=>x.op==='importReferences'));await p.button('查看后导入记录').props.onClick();await p.button('下一页后导入记录').props.onClick();assert.ok(p.nodes().some(x=>x.children.includes('REFERENCE 2')));assert.equal(p.calls.filter(x=>x.op==='importReferences').length,2);await p.button('核验所选').props.onClick();await p.button('开始导入').props.onClick();assert.equal(p.calls.find(x=>x.op==='importSessions').args.manualImportTokens.derived,'b'.repeat(64));assert.ok(p.nodes().some(x=>x.children.some(t=>typeof t==='string'&&t.includes('derived name：已导入（后导入 2，跳过 3）'))));p.button('会话记忆隔离').props.onClick();await tick();p.button('展开 Project').props.onClick();assert.equal(p.check('会话 derived name').props.disabled,true);assert.ok(!p.button('查看后导入记录'));});
test('unexpected legacy privacy receipt cannot initiate a second write',async()=>{
 const ticket='c'.repeat(64);const p=panel(r=>{const items=r.args.sessionIds.map(id=>id==='cold'&&!r.args.reviewTickets?{id,status:'privacy_review',reviewTicket:ticket,reviewCount:1,inserted:0,referenceCount:0,skippedCount:0}:{id,status:'ok',inserted:0,referenceCount:1,skippedCount:r.args.reviewTickets?2:0});return {items,inserted:0,referenceCount:items.filter(x=>x.status==='ok').length,skippedCount:items.reduce((n,x)=>n+x.skippedCount,0)};});p.rows[1].manualImportToken='b'.repeat(64);
 p.button('导入旧对话').props.onClick();await tick();p.check('全选会话').props.onChange({target:{checked:true}});await p.button('核验所选').props.onClick();await p.button('开始导入').props.onClick();
 const sent=()=>p.calls.filter(x=>x.op==='importSessions');assert.equal(sent().length,1);assert.equal(p.button('跳过涉及消息和同轮回复，导入其余'),undefined);assert.ok(p.nodes().some(x=>x.children.some(t=>typeof t==='string'&&t.includes('warm name：已导入'))));
 assert.equal(sent().length,1);assert.equal(p.button('放弃整个会话'),undefined);
});
test('returning to catalog shows cached metadata read-only if refresh fails',async()=>{
 const p=panel();p.button('导入旧对话').props.onClick();await tick();p.button('主页').props.onClick();p.fail();p.button('导入旧对话').props.onClick();assert.ok(p.check('全选会话')?.props.disabled);await tick();assert.ok(p.check('全选会话')?.props.disabled);assert.equal(p.button('开始导入'),undefined);
});
