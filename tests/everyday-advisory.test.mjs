import test from 'node:test';
import assert from 'node:assert/strict';
import {confirmEverydaySuggestion} from '../modules/everyday/everyday-advisory.mjs';

const fixture={action:'remind',date:'2025-12-12',text:'刚下班，已经在回家的路上',active:()=>true,authorized:()=>true};
const accept='{"action":"remind","source":"c1"}';

test('a callback cannot upgrade its candidate or supply evidence',async()=>{
  for(const value of [null,accept+'\n{}','```json\n'+accept+'\n```','{"action":"decline","source":"c1"}','{"action":"remind","source":"c2"}','{"action":"remind","source":"c1","proof":"invented"}']){
    assert.equal(await confirmEverydaySuggestion({...fixture,advise:()=>value}),false);
  }
  for(const value of [
    '{"action":"none","action":"remind","source":"c1"}',
    '{"action":"remind","source":"c2","source":"c1"}',
    '{"action":"remind","sourc\\u0065":"c2","source":"c1"}',
    '\u00a0'+accept,
  ]) assert.equal(await confirmEverydaySuggestion({...fixture,advise:()=>value}),false,value);
  for(const value of [accept,'\r\n{ "source" : "c1",\t"action" : "remind" }\n']){
    assert.equal(await confirmEverydaySuggestion({...fixture,advise:()=>value}),true,value);
  }
});

test('authorization and validity must hold before send and after receipt',async()=>{
  let calls=0;
  const permitted=()=>{calls++;return accept;};
  assert.equal(await confirmEverydaySuggestion({...fixture,authorized:()=>false,advise:permitted}),false);
  assert.equal(await confirmEverydaySuggestion({...fixture,signal:AbortSignal.abort(),advise:permitted}),false);
  assert.equal(calls,0);
  let live=true;
  const revoke=()=>{live=false;return accept;};
  assert.equal(await confirmEverydaySuggestion({...fixture,active:()=>live,advise:revoke}),false);
  live=true;
  assert.equal(await confirmEverydaySuggestion({...fixture,authorized:()=>live,advise:revoke}),false);
});

test('timeout does not wait for an uncooperative provider',async()=>{
  let lateReply;
  const keepAlive=setTimeout(()=>{},250);
  try {
    assert.equal(await confirmEverydaySuggestion({...fixture,timeoutMs:10,advise:()=>new Promise(resolve=>{lateReply=resolve;})}),false);
    assert.equal(typeof lateReply,'function');
    lateReply(accept);
  } finally {clearTimeout(keepAlive);}
});
