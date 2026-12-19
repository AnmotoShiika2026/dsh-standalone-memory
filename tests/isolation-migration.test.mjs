import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';import core from '../core.cjs';
const text='蓝港灯塔';function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'isolation-move-')),file=path.join(dir,'w.sqlite');t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));return {file,open:(id=null)=>new core.Store(file,dir,{actorId:id}),dir};}
function put(db,id,seq,str=text){assert.equal(db.observeHistory(id,seq,str),true);return db.save({text:str,source:{kind:'host-user-quote',sessionId:id,seq,block:0,utf16Offset:0,utf16Length:str.length}},str).id;}
test('same ID, grants, original archive and search follow both moves across restart; peers stay put',t=>{const {open}=fixture(t);let db=open();const a=put(db,'a',10),b=put(db,'b',11),z=put(db,'a',3);assert.ok(db.forget(z));assert.equal(db.archiveTurn({sid:'a',epoch:db.archiveStatus().epoch,user:{seq:10,ts:100,text}}),1);const arc=db.archiveList({from:'1970-01-01',to:'2100-01-01'}).items[0].id;db.close();for(const enabled of [true,false,true,false]){db=open();assert.equal(db.setSessionIsolation(['a'],enabled),1);assert.equal(db.setSessionIsolation(['a'],enabled),0);db.close();for(const actor of ['a','b']){db=open(actor);const allowed=actor==='a'||!enabled;assert.equal(!!db.read(a),allowed);assert.equal(!!db.read(b),actor==='b'||!enabled);assert.equal(db.search(text).some(x=>x.id===a),allowed);assert.equal(db.historyAllowed('a',10,text),allowed);assert.equal(!!db.archiveSource(arc),allowed);assert.equal(!!db.read(z),false);db.close();}}});
test('global isolation defers sharing; explicit global-off open migrates even with a legacy cutoff',t=>{const {open,file,dir}=fixture(t);let db=open();const a=put(db,'a',3);db.setSessionIsolation(['a'],true);db.setSessionIsolation(['a'],false,{global:true});db.close();const sql=new DatabaseSync(file);sql.prepare('INSERT INTO shared_source_cut_v1 VALUES(?,?,?)').run(dir,'a',100);sql.close();db=new core.Store(file,dir,{actorId:'b',sessionId:'b',globalIsolation:true});assert.equal(db.read(a),null);db.close();db=new core.Store(file,dir,{actorId:'b',globalIsolation:false});assert.equal(db.read(a).text,text);assert.ok(db.search(text).some(x=>x.id===a));assert.ok(db.historyAllowed('a',3,text));db.close();});
test('second-session SQL failure rolls back all data and routing flags', t=>{
  const {open}=fixture(t);
  const db=open();
  try {
    const a=put(db,'a',1), b=put(db,'b',2);
    const prepare=DatabaseSync.prototype.prepare;
    t.mock.method(DatabaseSync.prototype,'prepare',function(sql,...args){
      if(sql==='UPDATE mem SET project=? WHERE rowid=?'){
        this.exec(`CREATE TEMP TRIGGER IF NOT EXISTS fail_move BEFORE UPDATE OF project ON main.mem
          WHEN old.id='${b}' AND EXISTS(SELECT 1 FROM isolated_session_v1 WHERE sid='a')
          BEGIN SELECT RAISE(ABORT,'move failure'); END`);
      }
      return prepare.call(this,sql,...args);
    });
    assert.throws(()=>db.setSessionIsolation(['a','b'],true),/move failure/);
    for(const id of ['a','b'])assert.equal(db.sessionSelected(id),false);
    assert.ok(db.read(a));
    assert.ok(db.read(b));
  } finally { db.close(); }
});
