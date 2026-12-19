import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verified} from '../modules/archive/archive-host.mjs';
import {nativeUserText} from '../modules/host/native-user.mjs';

const original = 'A synthetic archive fixture';
const header = {id:'source',cwd:process.cwd()};
const owner = (seq,content) => ({seq,time:seq+1,type:'user/message',surfaceOp:'append',
  data:{id:`synthetic-${seq}`,role:'user',source:{kind:'user',rpcId:'synthetic',clientTimeZone:'Asia/Shanghai'},content}});
const text = text => ({type:'text',text});
const image = () => ({type:'image',attachment:{attachmentId:'synthetic-image',bytes:64,height:4,width:4,mediaType:'image/png',name:'fixture.png',originalDimensions:{width:8,height:8}}});
const row = {sid:header.id,seq:0,ts:1,userSeq:0,role:'user',text:original,
  digest:createHash('sha256').update(original).digest('hex')};
const db = {resolvedWithdrawal(){return false;}};

async function verifyBoth(later,expected) {
  const events=[owner(0,[text(original)]),later];
  const live={id:header.id,header,seq:events.length,isOwnSeq:i=>i>=0&&i<events.length,eventAt:i=>events[i]};
  assert.equal(await verified({},live,db,row),expected,'live');
  const persistence = {identity:Symbol('synthetic'),stat:()=>({header,revision:'v1',formatStatus:'current'}),open:()=>({
    id:header.id,header,access:'read',inheritedEventCount:0,read:(i,n)=>({events:events.slice(i,i+n)}),close(){},
  })};
  assert.equal(await verified({get:()=>persistence},{id:'requester',header:{...header,id:'requester'}},db,row),expected,'read-only persisted');
}

test('a verified legacy image and benign caption do not hide an earlier plain original',async()=>{
  const later=owner(1,[image(),text('A synthetic picture.')]);
  assert.equal(nativeUserText(later.data),null,'not eligible as an original or an authorization');
  await verifyBoth(later,original);
});

test('mixed withdrawal, refusal, and unknown or non-native blocks remain closed',async()=>{
  const later=owner(1,[image(),text('A synthetic picture.')]);
  for(const unacceptable of [
    owner(1,[image(),text('刚才那条不要保存')]),
    owner(1,[image(),text('从现在起不要归档')]),
    owner(1,[image(),text('')]),
    owner(1,[image(),text('A picture'),text('撤回上一条')]),
    owner(1,[{type:'file',attachment:image().attachment},text('A file')]),
    owner(1,[{...image(),caption:'不要归档'},text('A picture')]),
    owner(1,[{type:'image',attachment:{...image().attachment,unknown:true}},text('A picture')]),
    owner(1,[image(),text('API key: sk-0123456789abcdefghijklmnopqrstuv')]),
    {...later,sourceEventSeqs:[0]},
  ]) await verifyBoth(unacceptable,null);
});
