import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {ClarificationStore} from '../modules/everyday/everyday-clarification-store.cjs';

const zone='Asia/Shanghai';
const entry={source:'request',action:'decline',zone,epoch:'default-daily',expires:100,choices:[
  {date:'2026-12-12',proofs:['sat'],state:'v1:'+'a'.repeat(64)},
  {date:'2026-12-13',proofs:['sun','prior'],state:'v1:'+'b'.repeat(64)},
]};
const criteria={at:99,zone,epoch:'default-daily'};
function setup(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE archive(id TEXT PRIMARY KEY,project TEXT NOT NULL,role TEXT NOT NULL)');
  const insert=db.prepare('INSERT INTO archive VALUES(?,?,?)');
  for(const id of ['request','replacement','sat','sun','prior']) insert.run(id,'owner','user');
  insert.run('foreign','other','user');
  insert.run('assistant','owner','assistant');
  return {db,store:new ClarificationStore(db,'owner','attendance')};
}

test('pending is persisted, scoped, bounded, replaceable and consumed by exact source',t=>{
  const {db,store}=setup(t);
  assert.equal(store.put(entry),true);
  const reopened=new ClarificationStore(db,'owner','attendance');
  assert.deepEqual({...reopened.get(criteria)},entry);
  assert.equal(reopened.get({...criteria,at:100}),null);
  assert.equal(reopened.get({...criteria,epoch:2}),null);
  assert.equal(reopened.get({...criteria,zone:'UTC'}),null);
  assert.equal(new ClarificationStore(db,'other','attendance').get(criteria),null);
  assert.equal(new ClarificationStore(db,'owner','reminder').get(criteria),null);
  assert.equal(store.put({...entry,expires:200}),false);
  assert.equal(store.put({...entry,source:'replacement'}),true);
  assert.equal(reopened.drop('request'),false);
  assert.equal(reopened.drop('replacement'),true);
  assert.equal(store.get(criteria),null);
});

test('prestate is mandatory even when every archive ID survives',t=>{
  const {db,store}=setup(t);
  const legacy=entry.choices.map(({date,proofs})=>({date,proofs}));
  assert.equal(store.put({...entry,choices:legacy}),false);
  assert.equal(store.put(entry),true);
  db.prepare('UPDATE everyday_clarification_v1 SET choices=?').run(JSON.stringify(legacy));
  assert.equal(store.get(criteria),null);
});

test('proofs cannot cross project or role, and withdrawal and moves destroy pending authority',t=>{
  const {db,store}=setup(t);
  assert.equal(store.put({...entry,source:'assistant'}),false);
  assert.equal(store.put({...entry,choices:[entry.choices[0],{...entry.choices[1],proofs:['foreign']}]}),false);
  assert.equal(store.put(entry),true);
  db.exec("DELETE FROM archive WHERE id='prior'");
  assert.equal(store.get(criteria),null);
  db.exec("INSERT INTO archive VALUES('prior','owner','user')");
  assert.equal(store.put(entry),true);
  db.exec("UPDATE archive SET project='other' WHERE id='request'; UPDATE archive SET project='owner' WHERE id='request'");
  assert.equal(store.get(criteria),null);
});
