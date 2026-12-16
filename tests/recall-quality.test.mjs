import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import core from '../core.cjs';

// Fixed gold labels are independent of tokenizer and implementation ranking.
const corpus=[
  ['a',10,'我校准星图时通常用铜尺。'],
  ['a',12,'我用格纹布包裹测光仪。'],
  ['b',10,'我的私有航海钟放在青匣里。'],
  ['a',20,'我把蓝鹭标本放进白箱。'],
];
test('synthetic recall gold: top hit and quote attribution; zero private/withdrawn hits',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stm-recall-gold-'));
  const dbPath=path.join(dir,'gold.sqlite');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  function withStore(actor,fn,project=dir){
    const db=new core.Store(dbPath,project,{actorId:actor});
    try{return fn(db);}finally{db.close();}
  }
  const ids=withStore(null,db=>{
    const ids=corpus.map(([sessionId,seq,text])=>{
      assert.equal(db.observeHistory(sessionId,seq,text),true);
      return db.save({text,source:{kind:'host-user-quote',sessionId,seq,block:0,utf16Offset:0,utf16Length:text.length}},text).id;
    });
    assert.equal(db.setSessionIsolation(['b'],true),1);
    assert.equal(db.withdrawPreceding('a',21,'撤回上一条',{seq:20,raw:corpus[3][2]}),true);
    return ids;
  });
  const gold=[['a','星图 铜尺',0],['a','格纹布 测光仪',1],['b','航海钟 青匣',2],['a','南极破冰船',null]];
  for(const [actor,query,expected] of gold) withStore(actor,db=>{
    const hits=db.search(query);
    if(expected===null){assert.deepEqual(hits,[]);return;}
    assert.equal(hits[0]?.id,ids[expected]);
    const item=db.read(hits[0].id),[sessionId,seq,text]=corpus[expected];
    assert.equal(item.text,text);
    assert.deepEqual([item.source.sessionId,item.source.seq,item.source.kind],[sessionId,seq,'host-user-quote']);
    assert.equal(db.historyAllowed(sessionId,seq,text),true);
  });
  const blocked=[['a','航海钟 青匣',2,dir],['a','蓝鹭标本 白箱',3,dir],['outsider','测光仪 格纹布',1,path.join(dir,'other')]];
  for(const [actor,query,index,project] of blocked) withStore(actor,db=>{
    const [sid,seq,text]=corpus[index];
    assert.deepEqual(db.search(query),[]);
    assert.equal(db.read(ids[index]),null);
    assert.equal(db.historyAllowed(sid,seq,text),false);
    assert.ok(!db.semanticPool().includes(ids[index]));
    assert.ok(!db.semanticHybridPool(query).includes(ids[index]));
  },project);
});

test('hybrid pool recovers an old permitted quote, deduplicates and preserves fallback',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stm-hybrid-gold-'));
  const db=new core.Store(path.join(dir,'hybrid.sqlite'),dir);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  function save(sessionId,seq,text){
    assert.equal(db.observeHistory(sessionId,seq,text),true);
    return db.save({text,source:{kind:'host-user-quote',sessionId,seq,block:0,utf16Offset:0,utf16Length:text.length}},text).id;
  }
  const old=save('old',0,'我用铜尺校准星图。');
  const denied=save('denied',0,'我用绿色铜尺校准星图。');
  assert.equal(db.withdrawPreceding('denied',1,'撤回上一条',{seq:0,raw:'我用绿色铜尺校准星图。'}),true);
  const manual=db.save({text:'铜尺 校准 星图 search-only note'}).id;
  for(let i=0;i<80;i++)save('recent',i,`合成填充条目 ${i}`);
  const recent=db.semanticPool(), match=db.semanticHybridPool('铜尺 校准 星图');
  assert.equal(recent.length,64);
  assert.ok(!recent.includes(old));
  assert.equal(match.length,64);
  assert.equal(new Set(match).size,64);
  assert.deepEqual(match.slice(0,32),recent.slice(0,32));
  assert.ok(match.includes(old));
  assert.ok(!match.includes(denied));
  assert.ok(!match.includes(manual));
  assert.deepEqual(db.semanticHybridPool('unmatched'),recent);
});
