import fs from 'node:fs';
import {dataHome} from '../host/data-home.cjs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {POLICY,EVERYDAY,assertProfileFormat} from '../storage/profile-format.cjs';

function invalidPolicy(){throw Object.assign(Error('Invalid import policy'),{code:'storage_format_unverified'});}

// Read the whole bounded policy set within the transaction. Never upsert over
// a partial generation set or accept a familiar generation with new settings.
function readPolicy(db,allowLegacy){
  const format=assertProfileFormat(db,'policy',{allowLegacy});
  const rows=db.prepare('SELECT id,enabled,since FROM policy LIMIT 2').all();
  const [row]=rows;
  if(rows.length!==1||row.id!==1||![0,1].includes(row.enabled)||!Number.isSafeInteger(row.since)||row.since<0)invalidPolicy();
  const entries=new Map();
  if(format.state==='current'){
    for(const entry of db.prepare('SELECT domain,setting,generation FROM everyday_policy LIMIT 3').all()){
      if(!['everydayAttendance','everydayReminder'].includes(entry.domain)||entries.has(entry.domain)||
         !/^[A-F0-9]{32}$/.test(entry.generation))invalidPolicy();
      let value;
      try{value=JSON.parse(entry.setting);}catch{invalidPolicy();}
      if(!Array.isArray(value)||value.length!==3||typeof value[0]!=='boolean'||typeof value[1]!=='boolean'||
         !(value[2]===null||typeof value[2]==='string'))invalidPolicy();
      entries.set(entry.domain,entry);
    }
    if(entries.size!==2)invalidPolicy();
  }
  return {...row,entries};
}

// Profile settings apply to every workspace, including one never opened while
// archive was off. Store only the watermark and feature generations, never message data.
export function profileImportPolicy(profile,enabled,config,onFailure){
  if(typeof profile!=='string'||!profile.trim())throw Error('Missing profile identity');
  const home=dataHome();
  if(!path.isAbsolute(home))throw Error('Absolute DSH_HOME required');
  const dir=path.join(home,'data','dsh-standalone-memory'),file=path.join(dir,'import-'+createHash('sha256').update(profile).digest('hex')+'.policy');
  try{
    return openPolicy(dir,file,enabled,config,onFailure);
  }catch(error){onFailure?.();throw error;}
}

function openPolicy(dir,file,enabled,config,onFailure){
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  let allowLegacy=false;
  const registered=new Map();
  let created=false;
  try{fs.closeSync(fs.openSync(file,'wx',0o600));created=true;}catch(e){if(e.code!=='EEXIST')throw e;}
  const db=new DatabaseSync(file);
  try{
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    let hasEntries=false;
    if(created){
      assertProfileFormat(db,'policy',{created});
      db.exec(POLICY);
      db.prepare('INSERT INTO policy VALUES(1,?,0)').run(+enabled);
    }else{
      const row=readPolicy(db,true);
      hasEntries=row.entries.size>0;
      if(row.enabled!==+enabled)db.prepare('UPDATE policy SET enabled=?,since=max(since,?) WHERE id=1').run(+enabled,Date.now());
    }
    if(config){
      const available=enabled&&config.autoCapture!==false&&config.autoRecall!==false&&config.historyLookup!==false;
      if(!hasEntries)db.exec(EVERYDAY);
      for(const [domain,flag] of [['everydayAttendance',config.experimentalEverydayAttendance],['everydayReminder',config.experimentalEverydayReminder]]){
        const active=available&&flag===true;
        const setting=JSON.stringify([active,config.sessionIsolation===true,config.futureTimeZone??null]);
        db.prepare('INSERT INTO everyday_policy VALUES(?,?,hex(randomblob(16))) ON CONFLICT(domain) DO UPDATE SET setting=excluded.setting,generation=excluded.generation WHERE setting<>excluded.setting').run(domain,setting);
        if(active)registered.set(domain,setting);
      }
    }
    const verified=readPolicy(db,!config&&!hasEntries);
    for(const [domain,setting] of registered){
      const entry=verified.entries.get(domain);
      if(entry?.setting!==setting)invalidPolicy();
      registered.set(domain,entry);
    }
    allowLegacy=!verified.entries.size;
    db.exec('COMMIT');
  }finally{db.close();}
  function current(){
    try{
      const db=new DatabaseSync(file,{readOnly:true});
      try{db.exec('BEGIN');return readPolicy(db,allowLegacy);}finally{db.close();}
    }catch(error){onFailure?.();throw error;}
  }
  const since=()=>{const row=current();return row.enabled===1?row.since:Infinity;};
  since.generation=domain=>{
    const expected=registered.get(domain);
    if(!expected)return null;
    const {enabled,entries}=current(),entry=entries.get(domain);
    return enabled===1&&entry.generation===expected.generation&&entry.setting===expected.setting?entry.generation:null;
  };
  return since;
}
