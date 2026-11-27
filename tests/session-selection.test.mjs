import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
function panel(importHandler){
 const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');let Console,i=0;const state=[];
 const R={createElement:(type,props,...children)=>({type,props:props||{},children}),useEffect(){},useState(v){const n=i++;if(!(n in state))state[n]=v;return [state[n],v=>state[n]=typeof v==='function'?v(state[n]):v]},useRef(v){return state[i++]??={current:v}}};
 vm.runInNewContext(source.replace('  function Console({invoke,request}){','  expose(Console);\n  function Console({invoke,request}){'),{window:{__ModuleLoader__:{load:({factory})=>factory(()=>R)}},expose:c=>Console=c});
 const calls=[],rows=['warm','cold','derived'].map((id,i)=>({id,title:id+' name',actionable:!i,reason:['','profile_unverified','derived_session'][i],...(i?{}:{sessionIsolated:false,globalIsolated:false,isolated:false})}));let fail=false;
 async function invoke(r){calls.push(r);if(fail)throw Error();switch(r.op){case 'workspaces':return {page:1,items:[{workspaceId:'w',cwd:'/safe',displayName:'Project',count:3}]};case 'workspaceSessions':return {page:1,workspaceId:'w',items:rows};case 'verifySessions':return {workspaceId:'w',items:r.args.sessionIds.map(id=>rows.find(s=>s.id===id))};case 'setSessionIsolation':return {updated:r.args.sessionIds.length,globalIsolated:false};case 'importReferences':return {items:[{classification:'reference',role:'assistant',text:'REFERENCE '+r.args.page,source:{sessionId:r.args.sessionId,seq:1}}],nextPage:r.args.page===1?2:null};case 'importSessions':if(importHandler)return importHandler(r);return {items:r.args.sessionIds.map(id=>({id,status:'ok',inserted:1,referenceCount:2,skippedCount:3})),inserted:r.args.sessionIds.length,referenceCount:r.args.sessionIds.length*2,skippedCount:r.args.sessionIds.length*3};default:throw Error();}}
 function flat(node){if(!node||typeof node!=='object')return [];if(node.type?.name==='SessionChooser')return flat(node.type(node.props));return [node,...node.children.flatMap(flat)];}
 function nodes(){i=0;return flat(Console({invoke,request:assert.fail}));}
 return {calls,rows,fail(){fail=true},nodes,button:t=>nodes().find(n=>n.type==='button'&&n.children.includes(t)),check:t=>nodes().find(n=>n.props['aria-label']===t)};
}
const tick=()=>new Promise(r=>setImmediate(r));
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
test('derived import selection can page reference-only material; isolation cannot select it',async()=>{const p=panel();p.rows[2].manualImportToken='b'.repeat(64);p.button('导入旧对话').props.onClick();await tick();p.button('展开 Project').props.onClick();p.check('会话 derived name').props.onChange({target:{checked:true}});assert.ok(!p.calls.some(x=>x.op==='importReferences'));await p.button('查看已导入参考资料').props.onClick();await p.button('下一页参考资料').props.onClick();assert.ok(p.nodes().some(x=>x.children.includes('REFERENCE 2')));assert.equal(p.calls.filter(x=>x.op==='importReferences').length,2);await p.button('核验所选').props.onClick();await p.button('开始导入').props.onClick();assert.equal(p.calls.find(x=>x.op==='importSessions').args.manualImportTokens.derived,'b'.repeat(64));assert.ok(p.nodes().some(x=>x.children.some(t=>typeof t==='string'&&t.includes('derived name：已导入（原话 1，参考 2，跳过 3）'))));p.button('会话记忆隔离').props.onClick();await tick();p.button('展开 Project').props.onClick();assert.equal(p.check('会话 derived name').props.disabled,true);assert.ok(!p.button('查看已导入参考资料'));});
test('unexpected legacy privacy receipt cannot initiate a second write',async()=>{
 const ticket='c'.repeat(64);const p=panel(r=>{const items=r.args.sessionIds.map(id=>id==='cold'&&!r.args.reviewTickets?{id,status:'privacy_review',reviewTicket:ticket,reviewCount:1,inserted:0,referenceCount:0,skippedCount:0}:{id,status:'ok',inserted:1,referenceCount:0,skippedCount:r.args.reviewTickets?2:0});return {items,inserted:items.filter(x=>x.status==='ok').length,referenceCount:0,skippedCount:items.reduce((n,x)=>n+x.skippedCount,0)};});p.rows[1].manualImportToken='b'.repeat(64);
 p.button('导入旧对话').props.onClick();await tick();p.check('全选会话').props.onChange({target:{checked:true}});await p.button('核验所选').props.onClick();await p.button('开始导入').props.onClick();
 const sent=()=>p.calls.filter(x=>x.op==='importSessions');assert.equal(sent().length,1);assert.equal(p.button('跳过涉及消息和同轮回复，导入其余'),undefined);assert.ok(p.nodes().some(x=>x.children.some(t=>typeof t==='string'&&t.includes('warm name：已导入'))));
 assert.equal(sent().length,1);assert.equal(p.button('放弃整个会话'),undefined);
});
test('returning to catalog shows cached metadata read-only if refresh fails',async()=>{
 const p=panel();p.button('导入旧对话').props.onClick();await tick();p.button('主页').props.onClick();p.fail();p.button('导入旧对话').props.onClick();assert.ok(p.check('全选会话')?.props.disabled);await tick();assert.ok(p.check('全选会话')?.props.disabled);assert.equal(p.button('开始导入'),undefined);
});
