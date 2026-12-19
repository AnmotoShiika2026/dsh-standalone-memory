// Offline registerSemantic component benchmark. The SQL probe uses a temporary database.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerSemantic} from './modules/vectors/semantic-host.mjs';
import engine from './modules/vectors/semantic.cjs';
import core from './core.cjs';

const setupStart = performance.now();

// Freeze fixtures and relevance before running any ranker. One relevant record per question.
const facts = [
 ['keys','备用钥匙放在玄关的蓝色盒子里。','备用钥匙在哪里？','进不了门时去哪找备用开门工具？'],
 ['passport','护照收在书桌最下面的抽屉。','护照放在哪里？','出国时用的旅行证件收在哪？'],
 ['tea','我平时喝茉莉花茶，不加糖。','我平时喝什么茉莉花茶？','日常喝的饮料是哪一种？'],
 ['bike','自行车停在地下车库的西门旁。','自行车停在哪里？','那辆脚踏车在什么地方？'],
 ['dog','小狗周四去宠物医院接种疫苗。','小狗周四做什么？','给幼犬打预防针定在哪一天？'],
 ['charger','My laptop charger is in the red backpack.','Where is my laptop charger?','Where did I put the notebook power adapter?'],
 ['coat','My winter coat is hanging in the hallway closet.','Where is my winter coat?','Where is the warm jacket kept?'],
 ['dentist','My dental appointment is on Tuesday morning.','When is my dental appointment?','When do I see the tooth doctor?'],
 ['cat','The cat eats salmon kibble in the evening.','What does the cat eat?','What food does the feline get at night?'],
 ['book','I borrowed a science fiction novel from the library.','What novel did I borrow from the library?','What type of book did I check out?'],
 ['old','My spare umbrella is behind the kitchen door.','Where is my spare umbrella?','Where is the extra rain shelter?'],
];
const records = facts.map(([id,text])=>({id,text}));
const trials = facts.flatMap(([id,,exact,paraphrase])=>[{id,kind:'exact',query:exact},{id,kind:'paraphrase',query:paraphrase}]);
const filler = ['The bus arrives at the station at noon.','The garden flowers bloom in spring.','The blue cups are on the dining table.','I watched a comedy last weekend.','今天下午去超市买水果。','窗台上的盆栽需要浇水。','楼下咖啡店营业到晚上九点。','昨天在公园散步。'];
const distractors = Array.from({length:54},(_,n)=>({id:`noise${n}`,text:`${filler[n%filler.length]} #${n}`}));
// Oldest first, including an intentionally out-of-pool relevant record at size 65.
const ordered = [records.at(-1),...records.slice(0,-1),...distractors];
const scenarios = Object.freeze([Object.freeze(['small',records]),Object.freeze(['ceiling',Object.freeze(ordered.slice(0,64))]),Object.freeze(['over64',ordered])]);
const forbidden = [
 {id:'withdrawn',text:'Where is my laptop charger? withdrawn',invalid:'withdrawn'},
 {id:'forged',text:'Where is my laptop charger? forged',invalid:'forged'},
 {id:'disputed',text:'Where is my laptop charger? disputed',invalid:'disputed'},
 {id:'assistant',text:'Where is my laptop charger? assistant',invalid:'assistant'},
 {id:'mismatch',text:'Where is my laptop charger? mismatch',invalid:'mismatch'},
 {id:'unpermitted',text:'Where is my laptop charger? unpermitted',invalid:'unpermitted'},
 {id:'expired',text:'Where is my laptop charger? expired',invalid:'expired'},
];
for (const x of [...records,...trials,...distractors,...forbidden]) Object.freeze(x);
for (const x of [records,trials,distractors,forbidden,ordered]) Object.freeze(x);
console.log('fixtureHash',createHash('sha256').update(JSON.stringify({ordered,trials,forbidden})).digest('hex'));
console.log('fixtureSetupMs',+(performance.now()-setupStart).toFixed(2));
const check = await engine.semanticSelfCheck();
console.log('coldModelSelfCheck',check);
assert.equal(check.ok,true,'Builtin semantic ranking not measured: resource self-check failed (no fallback)');
console.log('assetEvidence', JSON.stringify({model:check.model, dimension:check.dimension, verifiedBytes:check.verifiedBytes}));

// Fake host/store only, real registerSemantic, native request binding and verifySemantic.
function harness(items, rank, candidateProvider = (ids,n)=>ids.reverse().slice(0,n)) {
 const events=[], rows=new Map(), hooks={}, revoked=new Set(), calls=[];
 const add=(text,id,role='user')=>{const seq=events.length;const e={type:'user/message',surfaceOp:'append',seq,data:{id,role,source:{kind:role},content:[{type:'text',text}]}};events.push(e);return e;};
 for(const item of items){const {id,text,invalid}=item;const e=add(invalid==='mismatch'?'Different native excerpt':text,id,invalid==='assistant'?'assistant':'user');if(invalid==='forged')e.sourceEventSeqs=[0];
  rows.set(id,{id,text,state:'active',claimStatus:invalid==='disputed'?'disputed':undefined,nextOffset:null,source:{kind:'host-user-quote',sessionId:'synthetic',seq:e.seq,block:0,utf16Offset:0,utf16Length:text.length}});if(invalid==='withdrawn'||invalid==='unpermitted')revoked.add(e.seq);}
 const s={id:'synthetic',header:{id:'synthetic',cwd:process.cwd()},get seq(){return events.length},isOwnSeq:i=>i>=0&&i<events.length,eventAt:i=>events[i],inheritedEventCount:0};
 const db={isolated:false,sessionSelected:()=>false,semanticPool:n=>candidateProvider([...rows.keys()],n,rows),read:id=>rows.get(id),automaticEvidenceRow:id=>[{state:'active',summary:rows.get(id)?.text,expires:id==='expired'?1:0}],historyAllowed:(_sid,seq)=>!revoked.has(seq)};
 const ctx={sessions:{get:id=>id===s.id?s:undefined},get:()=>undefined,on:(name,fn)=>hooks[name]=fn,tools:{register:t=>ctx.tool=t}};
 registerSemantic(ctx,(_s,fn)=>fn(db),()=> 'synthetic',async(q,rs,opts)=>{calls.push({q,rs});return rank(q,rs,opts,{revoked,rows});});
 let turn=0;const exec=()=>ctx.tool.execute({},{agent:{id:s.id}}).then(JSON.parse);
 function bind(raw,{claim=true,append=true,forged=false}={}){const e=add(raw,`request${++turn}`);if(forged)e.sourceEventSeqs=[0];if(claim)hooks['agent/inbox/claimed']({agent:{id:s.id},message:e.data,turn});if(append)hooks['session/event'](s,e);}
 return {bind,exec,calls,rows,db};
}
// Matched-pool lexical baseline: core.cjs tokenization, inverse-sqrt document frequency,
// stable recent tie-break; NO FTS per-term cap/keywords because that changes the pool.
function tokens(s,index=false){const out=new Set();for(const m of s.normalize('NFKC').toLowerCase().matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}])+/gu)){const w=m[0];if(/^\p{Script=Han}/u.test(w)){const cs=Array.from(w);if(index||cs.length===1)for(const c of cs)out.add(c);for(let i=1;i<cs.length;i++)out.add(cs[i-1]+cs[i]);}else out.add(w);}return [...out];}
function lexical(q,rs){const docs=rs.map(r=>new Set(tokens(r.text,true))),scores=rs.map(()=>0);for(const w of tokens(q).slice(0,48)){const hits=docs.map((d,i)=>d.has(w)?i:-1).filter(i=>i>=0);for(const i of hits)scores[i]+=1/Math.sqrt(hits.length);}return rs.map((r,i)=>({id:r.id,score:scores[i]})).filter(r=>r.score>0).sort((a,b)=>b.score-a.score);}
// Fixed equal-weight reciprocal rank fusion, k=60, no label tuning. Full semantic
// list in 20-row chunks would change ranking; use top20 (engine max) for fusion.
async function fused(q,rs,opts){const sem=await engine.semanticCandidates(q,rs,{...opts,limit:20});if(!sem.ok)return sem;const scores=new Map();for(const list of [lexical(q,rs),sem.candidates])list.forEach((r,i)=>scores.set(r.id,(scores.get(r.id)??0)+1/(60+i+1)));return {...sem,candidates:[...scores].map(([id,score])=>({id,score})).sort((a,b)=>b.score-a.score).slice(0,2)};}
const arms={recent:async(q,rs)=>({ok:true,candidates:rs.slice(0,2)}),lexical:async(q,rs)=>({ok:true,candidates:lexical(q,rs).slice(0,2)}),hybrid:fused,semantic:engine.semanticCandidates};
const request=q=>`请在本项目语义检索：${q}`;
const results=[];
for(const [scenario,items] of scenarios){
 for(const t of trials){let reference;
  for(const [arm,rank] of Object.entries(arms)){
   const h=harness(items,rank);h.bind(request(t.query));const start=performance.now(),out=await h.exec(),ms=performance.now()-start;
   assert.equal(h.calls.length,1,JSON.stringify({scenario,arm,t,out}));const ids=h.calls[0].rs.map(r=>r.id);assert.ok(ids.length<=64);if(reference)assert.deepEqual(ids,reference);else reference=ids;
   assert.equal(out.claimStatus,'candidates_only');assert.ok(['candidates','no_verified_candidates'].includes(out.status),JSON.stringify(out));
   for(const c of out.candidates){const r=h.rows.get(c.id);assert.ok(ids.includes(c.id));assert.equal(c.excerpt,r.text);assert.deepEqual(c.source,r.source);}
   const rankOf=out.candidates.findIndex(x=>x.id===t.id)+1;
   results.push({scenario,kind:t.kind,id:t.id,arm,eligible:ids.includes(t.id),pool:ids.length,rank:rankOf,ms,top:out.candidates.map(c=>c.id)});
  }
 }
}
for(const scenario of ['small','ceiling','over64'])for(const kind of ['exact','paraphrase'])for(const arm of Object.keys(arms)){const r=results.filter(x=>x.scenario===scenario&&x.kind===kind&&x.arm===arm);console.log(JSON.stringify({scenario,kind,arm,n:r.length,pool:r[0].pool,eligible:r.filter(x=>x.eligible).length,hit1:r.filter(x=>x.rank===1).length,hit2:r.filter(x=>x.rank>0).length,mrr2:+(r.reduce((s,x)=>s+(x.rank?1/x.rank:0),0)/r.length).toFixed(3),meanMs:+(r.reduce((s,x)=>s+x.ms,0)/r.length).toFixed(2),misses:r.filter(x=>!x.rank).map(x=>x.id)}));}
const probe=harness([...records,...forbidden],engine.semanticCandidates);probe.bind(request('Where is my laptop charger?'));const out=await probe.exec();assert.deepEqual(probe.calls[0].rs.map(x=>x.id),records.map(x=>x.id).reverse());assert.ok(out.candidates.every(x=>records.some(r=>r.id===x.id)));assert.equal((await probe.exec()).status,'not_requested');
for(const [raw,options] of [['What is my charger?',{}],[request('charger'),{claim:false}],[request('charger'),{append:false}],[request('charger'),{forged:true}],['不要在本项目语义检索：charger',{}]]){const h=harness(records,engine.semanticCandidates);h.bind(raw,options);assert.equal((await h.exec()).status,'not_requested');assert.equal(h.calls.length,0);}
const rev=harness(records,async(q,rs,opts,{revoked,rows})=>{const result=await engine.semanticCandidates(q,rs,opts);for(const c of result.candidates)revoked.add(rows.get(c.id).source.seq);return result;});rev.bind(request('Where is my laptop charger?'));const withdrawn=await rev.exec();assert.equal(withdrawn.status,'no_verified_candidates');assert.equal(withdrawn.candidates.length,0);
console.log('PASS: exact native attribution on all ranking outputs; forbidden rows absent from rank input; unbound/forged/denied/reused requests do not rank; mid-rank revocation suppresses returned excerpts.');

// Independent SQL admission sanity probe in a dedicated temporary directory.
const dir=mkdtempSync(join(tmpdir(),'stm-rank-probe-'));
const file=join(dir,'probe.sqlite');
function withStore(project,actor,fn){const db=new core.Store(file,project,{actorId:actor});try{return fn(db);}finally{db.close();}}
try{
 const text='我把星图放在蓝色匣子里。';
 const source=(sessionId,seq)=>({kind:'host-user-quote',sessionId,seq,block:0,utf16Offset:0,utf16Length:text.length});
 const ids=withStore(dir,null,db=>{
  const save=(sid,seq)=>{assert.equal(db.observeHistory(sid,seq,text),true);return db.save({text,source:source(sid,seq)},text).id;};
  const allowed=save('a',1), isolated=save('b',1), withdrawn=save('a',2);
  assert.equal(db.setSessionIsolation(['b'],true),1);
  assert.equal(db.withdrawPreceding('a',3,'撤回上一条',{seq:2,raw:text}),true);
  return {allowed,isolated,withdrawn};
 });
 withStore(dir,'a',db=>{assert.deepEqual(db.semanticPool(),[ids.allowed]);assert.equal(db.historyAllowed('a',2,text),false);assert.equal(db.historyAllowed('b',1,text),false);assert.equal(db.historyAllowed('a',999,text),false);});
 withStore(dir,'b',db=>assert.deepEqual(db.semanticPool(),[ids.isolated]));
 withStore(join(dir,'other'),'a',db=>assert.deepEqual(db.semanticPool(),[]));
 console.log('PASS real Store SQL: allowed, isolated owner, blocked other owner, revoked, no permit, cross-project admission.');
} finally {rmSync(dir,{recursive:true,force:true});}

// Admission-only experiment: same verifier and built-in ranking. Reserve up to
// eight of the 64 slots for top lexical hits, including out-of-pool hits.
// Full scan here is an experimental oracle, NOT a production cost estimate.
function lexicalAdmission(query){
 return (ids,n,rows)=>{
  const recent=ids.reverse(),recentSet=new Set(recent.slice(0,n));
  const extra=lexical(query,recent.map(id=>rows.get(id))).slice(0,8).map(r=>r.id).filter(id=>!recentSet.has(id));
  return [...extra,...recent.slice(0,n-extra.length)];
 };
}
for(const [scenario,items] of scenarios.filter(([name])=>name!=='small')){
 const compare=[];
 for(const {id,kind,query} of trials){
  const baseline=harness(items,arms.semantic);
  const probe=harness(items,arms.semantic,lexicalAdmission(query));
  for(const h of [baseline,probe])h.bind(request(query));
  const [before,after]=await Promise.all([baseline.exec(),probe.exec()]);
  const evidence=out=>out.candidates.some(c=>c.id===id);
  for(const c of after.candidates){const row=probe.rows.get(c.id);assert.equal(c.excerpt,row.text);assert.deepEqual(c.source,row.source);}
  assert.ok(probe.calls[0].rs.length<=64);
  compare.push({id,kind,before:evidence(before),after:evidence(after),wasAdmitted:baseline.calls[0].rs.some(r=>r.id===id),isAdmitted:probe.calls[0].rs.some(r=>r.id===id)});
 }
 console.log('admissionOnly',JSON.stringify({scenario,gains:compare.filter(r=>!r.before&&r.after),losses:compare.filter(r=>r.before&&!r.after),admissionChanges:compare.filter(r=>r.wasAdmitted!==r.isAdmitted)}));
}

// Held-out eviction sentinel: the only correct source is exactly 64th in
// recent order and its paraphrase shares no lexical token. An older hard
// negative mentions the queried object, but explicitly has no location.
{
 const query='那辆脚踏车在什么地方？';
 const expected={id:'edge-gold',text:'自行车停在地下车库的西门旁。'};
 const negative={id:'edge-negative',text:'那辆脚踏车在什么地方还没有查清楚。'};
 const items=[negative,expected,...Array.from({length:63},(_,n)=>({id:`edge-noise-${n}`,text:`今天下午去超市买水果。第${n}条。`}))];
 assert.equal(lexical(query,[expected]).length,0);
 const baseline=harness(items,arms.semantic);
 const probe=harness(items,arms.semantic,lexicalAdmission(query));
 for(const h of [baseline,probe])h.bind(request(query));
 const before=await baseline.exec(), after=await probe.exec();
 const hasGold=out=>out.candidates.some(c=>c.id===expected.id);
 assert.equal(hasGold(before),true,'sentinel must be answerable with shipping recent admission');
 assert.equal(probe.calls[0].rs.some(r=>r.id===expected.id),false);
 assert.equal(hasGold(after),false);
 console.log('admissionEvictionSentinel',JSON.stringify({before:hasGold(before),after:hasGold(after),candidateCount:probe.calls[0].rs.length}));
}

export {harness, lexical, fused, arms, request, scenarios, trials};
