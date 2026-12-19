import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../core.cjs';
import {captureTurn, recallAutomatic} from '../auto-policy.cjs';
const a='我的晨间饮品一直喜欢红茶。', no='我的晨间饮品已经不喜欢红茶了。', b='我的晨间饮品现在改成喜欢豆浆。';
const query='我的晨间饮品现在喜欢什么？';
function setup(t){
  const db=new Store(':memory:','synthetic');
  t.after(()=>db.close());
  const now=Date.now(),events=new Map();
  function append(text,seq,sid='owner',age=100-seq,archive=false){
    const time=now-age;
    events.set(sid+':'+seq,{text,time});
    captureTurn(db,text,{sessionId:sid,seq,eventMs:time});
    if(archive)assert.equal(db.archiveTurn({sid,epoch:db.archiveStatus().epoch,user:{text,seq,ts:time}}),1);
  }
  const read=(sid,seq)=>events.get(sid+':'+seq);
  return {db,append,events,lookup:(resolve=read)=>recallAutomatic(db,query,now,resolve)};
}
test('unindexed denial vetoes a valid positive across sessions, replacement has its own evidence',t=>{
  const h=setup(t);h.append(a,9);
  assert.equal(h.lookup()[0]?.currentValue,'红茶');
  h.append(no,1,'peer',50);assert.deepEqual(h.lookup(),[]);
  h.append(b,2,'peer',40);assert.equal(h.lookup()[0]?.currentValue,'豆浆');
  assert.equal(h.lookup()[0].source.sessionId,'peer');
});
test('a digest alone, missing append, or swapped native text cannot establish coverage',t=>{
  const h=setup(t);h.append(a,1);
  assert.deepEqual(h.lookup(()=>null),[]);
  h.append(no,2);h.events.get('owner:2').text='无关内容。';
  assert.deepEqual(h.lookup(),[]);
});
test('cold source requires a whole authorized user archive, not a memory summary',t=>{
  const h=setup(t);h.append(a,1,'owner',80,true);
  assert.equal(h.lookup(null)[0]?.currentValue,'红茶');
  h.append(no,2,'peer',60,true);assert.deepEqual(h.lookup(null),[]);
});
test('same-time disagreement and a reversed native clock do not pick a winner',t=>{
  const h=setup(t);h.append(a,1,'owner',20);h.append(no,2,'owner',30);
  assert.deepEqual(h.lookup(),[]);
});
test('an intervening denial during native resolution invalidates the entire read',t=>{
  const h=setup(t);h.append(a,1);
  assert.deepEqual(h.lookup((sid,seq)=>{
    h.append(no,2);return h.events.get(sid+':'+seq);
  }),[]);
});
test('a denial in a later clause and a topic-bound cessation both veto the prior value',t=>{
  const h=setup(t);h.append(a,1);
  h.append('我的晨间饮品以前喜欢红茶，现在已经不喜欢红茶了。',2);
  assert.deepEqual(h.lookup(),[]);
});
for(const [label,age,proven] of [['ordered',40,true],['simultaneous',80,false],['reversed',90,false]]){
  test('peer revision withdrawal: '+label,t=>{
    const h=setup(t);h.append(a,1,'owner',80,true);h.append(b,1,'peer',age,true);
    assert.equal(h.db.withdrawPreceding('peer',2,'撤回上一句',{seq:1,raw:b}),true);
    const hits=h.lookup(null);
    if(!proven)return assert.deepEqual(hits,[]);
    assert.equal(hits[0]?.currentValue,'红茶');assert.equal(hits[0]?.source.sessionId,'owner');
  });
}
test('without archived revision time the peer withdrawal cannot promote an older claim',t=>{
  const h=setup(t);h.append(a,1,'owner',80,true);h.append(b,1,'peer',40);
  assert.equal(h.db.withdrawPreceding('peer',2,'撤回上一句',{seq:1,raw:b}),true);
  assert.deepEqual(h.lookup(),[]);
});
test('an unrelated append cannot mask clock reversal before a replacement',t=>{
  const h=setup(t);h.append(a,1,'owner',80);
  h.append('稍后再聊。',2,'owner',10);
  h.append(b,3,'owner',20);
  assert.deepEqual(h.lookup(),[]);
});
test('a peer connection committing during native resolution invalidates the read',async t=>{
  const fs=await import('node:fs'),path=await import('node:path'),os=await import('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stm-consistency-'));

  const file=path.join(dir,'memory.sqlite'),db=new Store(file,dir),peer=new Store(file,dir);
  t.after(()=>{peer.close();db.close();fs.rmSync(dir,{recursive:true,force:true})});
  const now=Date.now(),native=()=>({text:a,time:now-100});
  captureTurn(db,a,{sessionId:'owner',seq:1,eventMs:now-100});
  assert.equal(recallAutomatic(db,query,now,native)[0]?.currentValue,'红茶');
  assert.deepEqual(recallAutomatic(db,query,now,()=>{
    assert.equal(peer.observeHistory('peer',1,no),true);
    return native();
  }),[]);
});
test('a saturated source window cannot turn partial evidence into a current value',t=>{
  const h=setup(t);h.append(a,1);
  for(let n=2;n<=513;n++)h.db.observeHistory('owner',n,'普通闲聊。');
  let reads=0;assert.deepEqual(h.lookup((sid,seq)=>{reads++;return h.events.get(sid+':'+seq)}),[]);
  assert.equal(reads,0);
});
