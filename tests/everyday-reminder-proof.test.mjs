import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {EverydayStore} from '../modules/everyday/everyday-store.cjs';

const friday='2026-12-11', saturday='2026-12-12', zone='Asia/Shanghai';
function setup(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE archive(id TEXT PRIMARY KEY,project TEXT NOT NULL,role TEXT NOT NULL);
    INSERT INTO archive VALUES ('seed','owner','user'),('request','owner','user'),('reply','owner','user');`);
  return {db,store:new EverydayStore(db,'owner')};
}

test('withdrawal of the original cancellation request reopens its reminder',t=>{
  const {db,store}=setup(t);
  assert.equal(store.create('seed',friday,zone),true);
  assert.equal(store.cancel('seed','reply'),true);
  assert.equal(store.attachProof('reply','request','cancel'),true);
  assert.equal(store.pending(friday,zone,3).length,0);
  db.exec("DELETE FROM archive WHERE id='request'");
  assert.equal(store.pending(friday,zone,3)[0]?.source,'seed');
});

test('withdrawing either an original reminder or its move proof never leaves an unproved reminder',t=>{
  for(const source of ['seed','reply']){
    const {db,store}=setup(t);
    assert.equal(store.create('seed',friday,zone),true);
    assert.equal(store.create('reply',saturday,zone),true);
    assert.equal(store.cancel('seed','reply'),true);
    assert.equal(store.attachProof('reply','seed','move'),true);
    db.prepare('DELETE FROM archive WHERE id=?').run(source);
    assert.equal(store.pending(saturday,zone,3).length,0);
    assert.equal(store.pending(friday,zone,3).length,source==='reply'?1:0);
  }
});

test('withdrawing or isolating the initial proof invalidates a chain of reschedules',t=>{
  for(const operation of ["DELETE FROM archive WHERE id='seed'", "UPDATE archive SET project='other' WHERE id='seed'"]){
    const {db,store}=setup(t);
    const sunday='2026-12-13';
    assert.equal(store.create('seed',friday,zone),true);
    assert.equal(store.create('request',saturday,zone),true);
    assert.equal(store.cancel('seed','request'),true);
    assert.equal(store.attachProof('request','seed','move'),true);
    assert.equal(store.create('reply',sunday,zone),true);
    assert.equal(store.cancel('request','reply'),true);
    assert.equal(store.attachProof('reply','request','move'),true);
    db.exec(operation);
    assert.deepEqual(store.upcoming(friday,zone,3),[]);
  }
});

test('recreation after cancellation cannot lead to two claims for one date',t=>{
  const {db,store}=setup(t);
  assert.equal(store.create('seed',friday,zone),true);
  assert.equal(store.cancel('seed','request'),true);
  assert.equal(store.create('reply',friday,zone),true);
  db.exec("DELETE FROM archive WHERE id='request'");
  assert.equal(store.claim('reply'),true);
  assert.equal(store.claim('seed'),false);
});
