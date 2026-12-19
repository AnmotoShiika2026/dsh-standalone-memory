import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {readStorageCounts} from '../modules/storage/storage-counts.mjs';

const workspace = '/fixture/current';
const other = '/fixture/other';
const privateProject = (sid) => 'session:' + createHash('sha256')
  .update(JSON.stringify([workspace, sid])).digest('hex');
const size = (...texts) => ({count: texts.length, utf8Bytes: texts.reduce((sum, s) => sum + Buffer.byteLength(s), 0)});
const status = status => ({status});

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE isolated_session_v1(workspace TEXT, sid TEXT, PRIMARY KEY(workspace,sid)) WITHOUT ROWID;
    CREATE TABLE history_denied(project TEXT, sid TEXT, seq INTEGER, PRIMARY KEY(project,sid,seq)) WITHOUT ROWID;
    CREATE TABLE history_floor(project TEXT, sid TEXT, seq INTEGER, PRIMARY KEY(project,sid)) WITHOUT ROWID;
    CREATE TABLE history_gap_v1(project TEXT, sid TEXT, lo INTEGER, hi INTEGER);
    CREATE TABLE shared_source_cut_v1(workspace TEXT, sid TEXT, cut INTEGER);
    CREATE TABLE history_permit_v2(project TEXT, sid TEXT, seq INTEGER, digest TEXT);
    CREATE TABLE archive(project TEXT, id TEXT UNIQUE, sid TEXT, seq INTEGER, userSeq INTEGER, role TEXT,
      ts INTEGER, day TEXT, text TEXT, digest TEXT, UNIQUE(project,sid,seq));
    CREATE TABLE import_reference_v1(project TEXT, sid TEXT, seq INTEGER, userSeq INTEGER,
      role TEXT, kind TEXT, text TEXT, PRIMARY KEY(project,sid,seq)) WITHOUT ROWID;
    CREATE TABLE import_reference_cut_v1(workspace TEXT, sid TEXT, cut INTEGER);
    CREATE TABLE archive_reply_fence(project TEXT, sid TEXT, cut INTEGER, following INTEGER);
    CREATE TABLE archive_veto(project TEXT, cut INTEGER);
    CREATE TABLE archive_model_hold(id TEXT PRIMARY KEY);
    CREATE TABLE mem(rowid INTEGER PRIMARY KEY, id TEXT UNIQUE, project TEXT, raw BLOB, source TEXT, summary TEXT, tags TEXT);
    CREATE TABLE mem_consent_v2(r INTEGER PRIMARY KEY);
    CREATE TABLE mem_search_only(id TEXT PRIMARY KEY);
    CREATE TABLE mem_sealed_v1(r INTEGER PRIMARY KEY);
    CREATE TABLE curated_policy_epoch_v1(project TEXT PRIMARY KEY);`);
  let i = 0;
  const run = (statement, ...args) => db.prepare(statement).run(...args);
  const archive = (project,sid,seq,userSeq,role,text) => run(`INSERT INTO archive VALUES(?,?,?,?,?,?,0,'2000-01-01',?,'')`,project,`arc-${++i}`,sid,seq,userSeq,role,text);
  const reference = (project,sid,seq,userSeq,role,text,kind = `visible-${role}-text`) => run('INSERT INTO import_reference_v1 VALUES(?,?,?,?,?,?,?)',project,sid,seq,userSeq,role,kind,text);
  function memory(project, text, {sid, seq, source = JSON.stringify(sid == null ? {kind:'note'} : {kind:'host-user-quote',sessionId:sid,seq}), consent=false, search=false, seal=false} = {}) {
    const r=++i, id=`mem-${r}`;
    run('INSERT INTO mem VALUES(?,?,?,?,?,?,?)',r,id,project,Buffer.from(text),source,'ignored summary','ignored tags');
    if (consent) run('INSERT INTO mem_consent_v2 VALUES(?)',r);
    if (search) run('INSERT INTO mem_search_only VALUES(?)',id);
    if (seal) run('INSERT INTO mem_sealed_v1 VALUES(?)',r);
  }
  return {db, run, archive, reference, memory};
}

const queryOnly = db => {
  db.exec('PRAGMA query_only=ON');
  return {prepare(sql) {
    assert.match(sql, /^(?:SELECT|WITH|PRAGMA main\.(?:table_list|table_xinfo\([a-z0-9_]+\)|encoding))/i);
    return db.prepare(sql);
  }};
};

test('counts only policy-visible originals and distinct curated rows, with UTF-8 lengths', t => {
  const {db, run, archive, reference, memory} = fixture(t);
  run('INSERT INTO curated_policy_epoch_v1 VALUES(?)',workspace);
  run('INSERT INTO isolated_session_v1 VALUES(?,?)',workspace,'selected');
  run('INSERT INTO isolated_session_v1 VALUES(?,?)',other,'alpha');
  run('INSERT INTO history_floor VALUES(?,?,?)',workspace,'alpha',2);
  run('INSERT INTO history_denied VALUES(?,?,?)',workspace,'alpha',4);
  run('INSERT INTO history_denied VALUES(?,?,?)',workspace,'ref',11);
  run('INSERT INTO history_gap_v1 VALUES(?,?,?,?)',workspace,'alpha',30,31);
  run('INSERT INTO shared_source_cut_v1 VALUES(?,?,?)',workspace,'shared-cut',3);
  run('INSERT INTO import_reference_cut_v1 VALUES(?,?,?)',workspace,'ref-cut',4);
  run('INSERT INTO archive_reply_fence VALUES(?,?,?,NULL)',workspace,'fenced',0);

  const u = '鲸鱼🙂', a = '回答', u2='next';
  archive(workspace,'alpha',1,1,'user','floored');
  archive(workspace,'alpha',3,2,'assistant','floored via parent');
  archive(workspace,'alpha',4,4,'user','denied');
  archive(workspace,'alpha',5,4,'assistant','denied via parent');
  archive(workspace,'alpha',6,6,'user',u);
  archive(workspace,'alpha',7,6,'assistant',a);
  run('INSERT INTO archive_model_hold SELECT id FROM archive WHERE seq=7');
  archive(workspace,'other-shared',0,0,'user',u2);
  archive(workspace,'alpha',8,8,'tool','not an owner role');
  archive(workspace,'selected',0,0,'user','stale shared row for private actor');
  archive(privateProject('selected'),'selected',0,0,'user','private only');
  archive(other,'alpha',0,0,'user','different workspace');

  const ref = '引用💡', reply = '字';
  reference(workspace,'ref',8,8,'user',ref,'selected-file-user-text');
  reference(workspace,'ref',9,8,'assistant',reply);
  reference(workspace,'ref',11,8,'assistant','denied reference event');
  reference(workspace,'ref',12,11,'assistant','denied reference parent');
  reference(workspace,'alpha',2,2,'user','floored reference');
  reference(workspace,'ref-cut',4,4,'user','cut reference');
  reference(workspace,'fenced',1,0,'assistant','fenced reference');
  reference(workspace,'ref',13,13,'user','bad kind','unknown');
  reference(workspace,'selected',3,3,'user','stale shared reference for private actor');
  reference(other,'ref',0,0,'user','other workspace reference');

  const note='英文example', quote='叠加✨', search='only searchable', consent='only consent';
  memory(workspace,note);
  memory(workspace,quote,{sid:'alpha',seq:6,consent:true,search:true});
  memory(workspace,search,{sid:'alpha',seq:20,search:true});
  memory(workspace,consent,{sid:'alpha',seq:21,consent:true});
  for (const seq of [6,20]) run('INSERT INTO history_permit_v2 VALUES(?,?,?,?)',workspace,'alpha',seq,'fixture');
  memory(workspace,'sealed note',{seal:true});
  memory(workspace,'no grant',{sid:'alpha',seq:7});
  memory(workspace,'search tag without source permit',{sid:'alpha',seq:19,search:true});
  memory(workspace,'floored',{sid:'alpha',seq:2,consent:true});
  memory(workspace,'denied',{sid:'alpha',seq:4,consent:true});
  memory(workspace,'gap',{sid:'alpha',seq:31,consent:true});
  memory(workspace,'source cut',{sid:'shared-cut',seq:3,consent:true});
  memory(workspace,'selected actor',{sid:'selected',seq:10,consent:true});
  memory(workspace,'malformed',{source:'{broken',consent:true});
  memory(other,'other workspace mem');
  memory(privateProject('selected'),'private mem');

  const expected = {scope:'workspace', archive:{status:'available',user:size(u,u2),assistant:size(a)},
    curated:{status:'available',rows:size(note,quote,search,consent)},references:{status:'available',...size(ref,reply)}};
  const conn = queryOnly(db);
  assert.deepEqual(readStorageCounts(conn,{workspace}),expected);
  assert.deepEqual(readStorageCounts(conn,{workspace,sessionId:'alpha'}),expected);
});

test('per-session and global isolation use only the exact private domain, never shared fallback', t => {
  const {db, run, archive, reference, memory} = fixture(t);
  const sid='private', project=privateProject(sid), body='🧪';
  run('INSERT INTO isolated_session_v1 VALUES(?,?)',workspace,sid);
  run('INSERT INTO curated_policy_epoch_v1 VALUES(?)',project);
  run('INSERT INTO history_denied VALUES(?,?,?)',workspace,sid,2);
  run('INSERT INTO history_floor VALUES(?,?,?)',workspace,sid,0);
  archive(workspace,sid,1,1,'user','shared');
  archive(privateProject('other'),sid,1,1,'user','other private');
  archive(project,'wrong-sid',1,1,'user','misattributed');
  archive(project,sid,1,1,'user',body);
  archive(project,sid,0,0,'user','workspace floor');
  archive(project,sid,3,2,'assistant','workspace denial of parent');
  reference(workspace,sid,1,1,'user','shared');
  reference(project,sid,1,1,'user',body);
  reference(project,sid,0,0,'user','workspace floor');
  reference(project,sid,2,1,'assistant','workspace denial of exact event');
  reference(project,sid,3,2,'assistant','workspace denial of parent');
  memory(project,body,{sid,seq:1,consent:true});
  memory(project,'unbound note');
  memory(project,'wrong sid quote',{sid:'wrong-sid',seq:1,consent:true});
  memory(project,'workspace-denied source',{sid,seq:2,consent:true});
  memory(workspace,'shared note');
  const expected = {scope:'session',archive:{status:'available',user:size(body),assistant:size()},
    curated:{status:'available',rows:size(body)},references:{status:'available',...size(body)}};
  const conn=queryOnly(db);
  assert.deepEqual(readStorageCounts(conn,{workspace,sessionId:sid}),expected);
  assert.deepEqual(readStorageCounts(conn,{workspace,sessionId:sid,globalIsolation:true}),expected);
  const withoutPrivate = readStorageCounts(conn,{workspace,sessionId:'unknown',globalIsolation:true});
  assert.deepEqual(withoutPrivate,{scope:'session',archive:{status:'available',user:size(),assistant:size()},
    curated:status('not-reviewed'),references:{status:'available',...size()}});
});

test('deferred moves are workspace-local, report pending without reconciliation, and do not mask preserved private routing', t => {
  const {db, run, archive} = fixture(t);
  const sid = 'moving';
  db.exec('CREATE TABLE deferred_share_v1(workspace TEXT, sid TEXT)');
  run('INSERT INTO deferred_share_v1 VALUES(?,?)',other,sid);
  archive(privateProject(sid),sid,1,1,'user','x');
  assert.equal(readStorageCounts(db,{workspace}).archive.status,'available');
  run('INSERT INTO deferred_share_v1 VALUES(?,?)',workspace,sid);
  const conn=queryOnly(db);
  const pending=status('pending-routing');
  assert.deepEqual(readStorageCounts(conn,{workspace}),{scope:'workspace',archive:pending,curated:pending,references:pending});
  assert.deepEqual(readStorageCounts(conn,{workspace,sessionId:sid,globalIsolation:true}).archive.user,size('x'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM deferred_share_v1').get().n,2);
  assert.equal(db.prepare('SELECT project FROM archive').get().project,privateProject(sid));
});

test('known empty, unreviewed and unknown remain distinct; no database views or temp shadows', t => {
  const {db, run} = fixture(t);
  db.exec(`CREATE TEMP TABLE archive(project TEXT, sid TEXT, userSeq INTEGER, role TEXT, text TEXT);
    CREATE VIEW main.mem_visible_v3 AS SELECT missing_function('no view invocation');`);
  run('INSERT INTO temp.archive VALUES(?,?,?,?,?)',workspace,'fixture',2,'user','shadow');
  const scope={workspace};
  const emptyArchive={status:'available',user:size(),assistant:size()};
  const emptyReferences={status:'available',...size()};
  assert.deepEqual(readStorageCounts(db,scope),{scope:'workspace',archive:emptyArchive,curated:status('not-reviewed'),references:emptyReferences});
  run('INSERT INTO curated_policy_epoch_v1 VALUES(?)',workspace);
  assert.deepEqual(readStorageCounts(db,scope).curated,{status:'available',rows:size()});
  db.exec(`DROP TABLE main.archive; CREATE VIEW main.archive AS SELECT missing_function('not a table') AS project;
    DROP TABLE main.mem_search_only; CREATE TABLE main.mem_search_only(unexpectedColumn TEXT);`);
  assert.deepEqual(readStorageCounts(db,scope),{scope:'workspace',archive:status('unknown-schema'),curated:status('unknown-schema'),references:emptyReferences});
  db.exec('DROP TABLE main.history_floor');
  assert.deepEqual(readStorageCounts(db,scope),{scope:'workspace',archive:status('unknown-schema'),curated:status('unknown-schema'),references:status('unknown-schema')});
});

test('invalid scope fails before any SQL and missing routing schema does not fall back', t => {
  const noDB = {prepare() {assert.fail('unexpected SQL');}};
  for (const opt of [{workspace,globalIsolation:true},{workspace,globalIsolation:'true'},
    {workspace,sessionId:''},{workspace,sessionId:null},{workspace:'\0'},{workspace:'.\ud800'}]) {
    assert.throws(() => readStorageCounts(noDB,opt),TypeError);
  }
  const {db} = fixture(t);
  db.exec('DROP TABLE main.isolated_session_v1');
  const unknown = status('unknown-schema');
  assert.deepEqual(readStorageCounts(db,{workspace}),{scope:'workspace',archive:unknown,curated:unknown,references:unknown});
});
