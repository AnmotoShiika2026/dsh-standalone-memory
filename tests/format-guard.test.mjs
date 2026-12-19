import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, realpathSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { storeServices } from '../modules/store.mjs';
import { beginDiagnostics, activateDiagnostics, compatibilitySnapshot } from '../modules/host/diagnostics.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store } from '../core.cjs';
import { profileImportPolicy } from '../modules/imports/import-policy.mjs';
import { hash, profileReceipts } from '../modules/console/profile-directory.mjs';
import { classifyWorkspace } from '../modules/storage/workspace-format.cjs';
import { AttendanceStore } from '../modules/everyday/everyday-attendance-store.cjs';
import { ClarificationStore } from '../modules/everyday/everyday-clarification-store.cjs';
import { EverydayStore } from '../modules/everyday/everyday-store.cjs';
import { reconcile } from '../modules/storage/session-isolation.cjs';
import { classifyFormat, FORMAT_GENERATION } from '../modules/storage/format-guard.cjs';

test('format classification is read-only and does not treat generation as authorization', () => {
  const db = new DatabaseSync(':memory:');
  assert.equal(FORMAT_GENERATION, 0);
  assert.deepEqual(classifyFormat(db), { state: 'current', reason: 'none', generation: 0, supported: 0 });
  db.exec('PRAGMA user_version=1');
  const future = classifyFormat(db);
  assert.equal(future.state, 'future');
  assert.equal(JSON.stringify(future).includes(':memory:'), false);
  db.close();
  assert.equal(classifyFormat({ prepare() { throw new Error('C:\\secret\\memory.db'); } }).state, 'unverified');
});

test('invalid version cannot authorize schema changes or historical reads', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-invalid-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const file = join(root, 'invalid.sqlite');
  const seed = new DatabaseSync(file);
  seed.exec('PRAGMA user_version=-1; CREATE TABLE marker(id)');
  seed.close();
  for (const history of [undefined,true]) {
    assert.throws(() => new Store(file, 'synthetic', {}, history), {code:'storage_format_unverified'});
  }
  const db = new DatabaseSync(file, {readOnly:true});
  try {
    assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all().map(r=>r.name), ['marker']);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, -1);
  } finally { db.close(); }
});

test('a second connection changing format blocks the next write transaction', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-concurrent-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const file = join(root, 'store.sqlite');
  const store = new Store(file, 'synthetic');
  const peer = new DatabaseSync(file);
  try {
    peer.exec('PRAGMA user_version=2');
    assert.throws(() => store.setSessionIsolation(['sid'],true), {code:'storage_format_future'});
    assert.equal(peer.prepare('SELECT count(*) AS n FROM isolated_session_v1').get().n,0);
    assert.equal(peer.prepare('PRAGMA user_version').get().user_version,2);
  } finally { peer.close(); store.close(); }
});

test('a newer policy or catalogue cannot silently grant access or accept writes', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-aux-'));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    rmSync(root, {recursive:true, force:true});
  });
  const owner = 'synthetic-owner', dir = join(root,'data','dsh-standalone-memory');
  const config = {experimentalEverydayReminder:true};
  const since = profileImportPolicy(owner,true,config);
  assert.equal(since(),0);
  assert.ok(since.generation('everydayReminder'));
  const policy = new DatabaseSync(join(dir,'import-'+createHash('sha256').update(owner).digest('hex')+'.policy'));
  try {
    policy.exec('PRAGMA user_version=2');
    for (const operation of [since,()=>since.generation('everydayReminder'),()=>profileImportPolicy(owner,false,config)]) {
      assert.throws(operation, {code:'storage_format_future'});
    }
    assert.equal(policy.prepare('SELECT enabled FROM policy').get().enabled,1);
  } finally { policy.close(); }
  const handlers = new Map(), session = {id:'sid',seq:0,inheritedEventCount:0,
    header:{id:'sid',cwd:root,createdAt:1},isOwnSeq:() => true};
  const original = () => ({name:owner,dir:root});
  let profile = original;
  const receipts = profileReceipts({get:key=>key==='profileContext'?profile():undefined,
    sessions:new Map([[session.id,session]]), on:(name,handler)=>handlers.set(name,handler)});
  handlers.get('session/created')(session);
  handlers.get('session/event')(session,{type:'turn/start',seq:0,data:{turn:1}});
  assert.equal(receipts.get('sid').title,null);
  const catalog = new DatabaseSync(join(dir,'catalog-'+hash(owner)+'.sqlite'));
  try {
    for (const changed of [()=>({name:owner,dir:join(root,"other")}),()=>{throw Error("secret");}]) {
      profile = changed;
      handlers.get('session/created')(session);
      handlers.get('session/event')(session,{type:'session/title',seq:1,data:{title:'not authorized'}});
      assert.equal(receipts.same(),false);
      assert.equal(catalog.prepare('SELECT title FROM receipts').get().title,null);
    }
    profile = original;
    catalog.exec('PRAGMA user_version=2');
    assert.throws(()=>receipts.all(), {code:'storage_format_future'});
    handlers.get('session/event')(session,{type:'session/title',seq:1,data:{title:'must not persist'}});
    assert.equal(catalog.prepare('SELECT title FROM receipts').get().title,null);
  } finally { catalog.close(); }
});

test('writer construction refuses a future format before creating current tables', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-format-'));
  const file = join(root, 'future.sqlite');
  const prepared = new DatabaseSync(file);
  prepared.exec('PRAGMA user_version=1; CREATE TABLE future_marker(x INTEGER)');
  prepared.close();
  assert.throws(() => new Store(file, 'C:/synthetic/format-guard'), error => error.code === 'storage_format_future');
  assert.throws(() => Store.readHistoryFile(file, 'synthetic', 'sid', false, assert.fail), {code:'storage_format_future'});
  assert.throws(() => Store.previewClearFile(file, 'synthetic', 'sid', 0), {code:'storage_format_future'});

  const observed = new DatabaseSync(file, { readOnly: true });
  const names = observed.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
  assert.deepEqual(names, ['future_marker']);
  assert.equal(observed.prepare('PRAGMA user_version').get().user_version, 1);
  observed.close();
  const current = new Store(join(root, 'current.sqlite'), 'C:/synthetic/format-guard');
  current.close();
  assert.throws(() => new Store(file, 'C:/synthetic/format-guard', {}, true), error => error.code === 'storage_format_future');
  const legacy = join(root, 'legacy.sqlite');
  const legacyDb = new DatabaseSync(legacy);
  legacyDb.close();
  let legacyError;
  try { new Store(legacy, 'C:/synthetic/format-guard', {}, true); }
  catch (error) { legacyError = error; }
  assert.ok(legacyError);
  assert.notEqual(legacyError.code, 'storage_format_future');
  rmSync(root, { recursive: true, force: true });
});

test('a refused workspace open protects the instance report without disclosing the workspace', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-protected-'));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    rmSync(root, {recursive:true, force:true});
  });
  const id = 'synthetic-secret-session', session = {id,header:{id,cwd:root}};
  const ctx = {sessions:new Map([[id,session]]),get:()=>({name:'synthetic-secret-profile'})};
  beginDiagnostics(ctx); activateDiagnostics(ctx);
  const {withStore, context} = storeServices(ctx, {}, {directory:{owns:()=>false}});
  assert.equal(compatibilitySnapshot(ctx).mode,'full');
  const target = context(session);
  mkdirSync(target.dir,{recursive:true});
  const seed = new DatabaseSync(join(target.dir, target.token+'.sqlite'));
  seed.exec('PRAGMA user_version=3');
  seed.close();
  assert.throws(()=>withStore(session,true,assert.fail), {code:'storage_format_future'});
  const report = compatibilitySnapshot(ctx);
  assert.equal(report.mode,'protected');
  assert.deepEqual(report.capabilities.find(c=>c.name==='storage'), {
    name:'storage',state:'unsupported',evidence:'operation',impact:'scoped',action:'keep_closed',
  });
  assert.doesNotMatch(JSON.stringify(report),/synthetic-secret|memory-protected/);
});
function guardSnapshot(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const schema = db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all();
    const rows = Object.fromEntries(schema.filter(o => o.type === 'table' && !o.name.startsWith('sqlite_'))
      .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()]));
    return { version: db.prepare('PRAGMA user_version').get().user_version, schema, rows };
  } finally { db.close(); }
}
function guardBase(t, name) {
  const root = mkdtempSync(join(tmpdir(), 'memory-workspace-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, name + '.sqlite');
  new Store(file, 'synthetic').close();
  return file;
}
function guardExec(file, sql) { const db = new DatabaseSync(file); try { db.exec(sql); } finally { db.close(); } }
function guardRefused(file) { let store; try { store = new Store(file, 'synthetic'); } catch { return true; } finally { store?.close(); } return false; }

test('workspace guard refuses missing, replaced or altered authorization objects without repairing them', t => {
  const faults = [
    'DROP TABLE history_floor', 'DROP TABLE history_denied', 'DROP TABLE history_gap_v1', 'DROP TABLE history_permit_v2', 'DROP TABLE history_stop_v1', 'DROP TABLE mem_sealed_v1', 'DROP TABLE mem_consent_v2', 'DROP TABLE isolated_session_v1', 'DROP TABLE shared_source_cut_v1', 'DROP TABLE curated_policy_epoch_v1', 'DROP TABLE archive', 'DROP TABLE import_reference_v1', 'DROP TABLE archive_model_hold', 'DROP TABLE archive_non_source_v1',
    'DROP TRIGGER curated_hide_v1', 'DROP TRIGGER curated_floor_v1', 'DROP TRIGGER curated_floor_update_v1', 'DROP TRIGGER curated_denied_v1', 'DROP TRIGGER curated_unseal_deleted_v1', 'DROP TRIGGER history_native_delete_v1', 'DROP TRIGGER history_native_move_v1', 'DROP TRIGGER import_reference_isolate_v1', 'DROP TRIGGER organize_on_consent_loss_v1', 'DROP TRIGGER organize_on_permit_loss_v1', 'DROP TRIGGER archive_non_source_clean', 'DROP TRIGGER archive_model_hold_clean',
    'DROP TRIGGER curated_hide_v1; CREATE TRIGGER curated_hide_v1 AFTER INSERT ON mem_sealed_v1 BEGIN SELECT 1; END',
    'DROP TRIGGER curated_floor_v1; CREATE TRIGGER curated_floor_v1 AFTER INSERT ON history_floor BEGIN SELECT 1; END',
    'DROP TRIGGER history_native_delete_v1; CREATE TRIGGER history_native_delete_v1 AFTER DELETE ON history_permit_v2 BEGIN SELECT 1; END',
    "DROP TABLE history_stop_v1; CREATE VIEW history_stop_v1 AS SELECT 'synthetic' workspace,'sid' sid,0 seq",
    'DROP TABLE mem_sealed_v1; CREATE VIEW mem_sealed_v1 AS SELECT 1 r',
  ];
  for (const [i, fault] of faults.entries()) {
    const file = guardBase(t, 'fault-' + i);
    guardExec(file, fault);
    const before = guardSnapshot(file);
    assert.equal(guardRefused(file), true, 'refused: ' + fault);
    assert.deepEqual(guardSnapshot(file), before, 'unchanged: ' + fault);
  }
});

test('workspace guard refuses an unowned non-empty database without adopting its tables', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-workspace-guard-foreign-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'foreign.sqlite'), seed = new DatabaseSync(file);
  seed.exec("CREATE TABLE foreign_owner_note(x TEXT); INSERT INTO foreign_owner_note VALUES('keep')");
  seed.close();
  const before = guardSnapshot(file);
  assert.equal(guardRefused(file), true, 'unowned table');
  assert.deepEqual(guardSnapshot(file), before, 'unowned unchanged');
});

test('workspace guard rechecks an open store before its next isolation write', t => {
  const tampers = [
    'DROP TRIGGER curated_hide_v1; CREATE TRIGGER curated_hide_v1 AFTER INSERT ON mem_sealed_v1 BEGIN SELECT 1; END',
    'DROP TABLE history_stop_v1',
    'DROP TRIGGER curated_floor_v1',
    "DROP TABLE history_stop_v1; CREATE VIEW history_stop_v1 AS SELECT 'synthetic' workspace,'sid' sid,0 seq",
  ];
  for (const [i, tamper] of tampers.entries()) {
    const file = guardBase(t, 'live-' + i);
    const store = new Store(file, 'synthetic');
    try {
      guardExec(file, tamper);
      const before = guardSnapshot(file);
      let refused = false;
      try { store.setSessionIsolation(['sid'], true); } catch { refused = true; }
      assert.equal(refused, true, 'refused: ' + tamper);
      assert.deepEqual(guardSnapshot(file), before, 'unchanged: ' + tamper);
      assert.equal(store.sessionSelected('sid'), false, 'not selected: ' + tamper);
    } finally { store.close(); }
  }
});

test('workspace guard keeps fresh, empty and complete reopened databases usable', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-workspace-guard-ok-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['fresh.sqlite', 'empty.sqlite']) {
    const file = join(root, name);
    if (name === 'empty.sqlite') { const blank = new DatabaseSync(file); blank.close(); }
    const created = new Store(file, 'synthetic');
    try { assert.equal(created.setSessionIsolation(['sid'], true), 1, name); } finally { created.close(); }
    const reopened = new Store(file, 'synthetic');
    try { assert.equal(reopened.sessionSelected('sid'), true, name); } finally { reopened.close(); }
  }
});

test('workspace classifier identifies six contracts without trusting substituted SQL or exposing names', t => {
  const file = guardBase(t,'classifier'), db = new DatabaseSync(file);
  try {
    assert.equal(classifyWorkspace(db).state,'current');
    assert.deepEqual(classifyWorkspace(db).versions, {structure:1,evidence:1,revocation:1,isolation:1,index:1,derived:1});
    const cases = [['structure','mem'],['evidence','history_native_v1'],['revocation','history_stop_v1'],
      ['isolation','isolated_session_v1'],['index','archive_turn'],['derived','mem_fact']];
    for (const [dimension,name] of cases) {
      db.exec('BEGIN');
      db.exec(`DROP ${dimension==='index'?'INDEX':'TABLE'} ${name}`);
      const result = classifyWorkspace(db);
      assert.equal(result.state,'incomplete');
      assert.equal(result.dimension,dimension);
      db.exec('ROLLBACK');
    }
    db.exec('DROP TRIGGER curated_hide_v1; CREATE TRIGGER curated_hide_v1 AFTER INSERT ON mem_sealed_v1 BEGIN SELECT 1; END');
    assert.equal(classifyWorkspace(db).reason,'definition_mismatch');
    db.exec('CREATE TABLE synthetic_private_path(secret TEXT)');
    assert.equal(classifyWorkspace(db).reason,'unknown_object');
    assert.doesNotMatch(JSON.stringify(classifyWorkspace(db)),/secret|synthetic_private_path/);
  } finally {db.close();}
});

test('workspace classifier does not initialize a foreign application or an emptied database', t=>{
  const root = mkdtempSync(join(tmpdir(),'memory-unowned-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const [fileName,sql] of [['app','PRAGMA application_id=42'],['old','CREATE TABLE old(x); DROP TABLE old']]){
    const file=join(root,fileName+'.sqlite');
    guardExec(file, sql);
    const before = guardSnapshot(file);
    assert.ok(guardRefused(file),fileName);
    assert.deepEqual(guardSnapshot(file),before);
  }
});

test('workspace classifier protects read-only history, preview and pinned policy before returning any data', t=>{
  const file = guardBase(t,'read');
  const open = Store.pinHistoryFile(file,'synthetic','sid',false);
  guardExec(file,'DROP TRIGGER curated_hide_v1');
  const before = guardSnapshot(file);
  const refused = {code:'storage_format_unverified'};
  assert.throws(()=>Store.readHistoryFile(file,'synthetic','sid',false,assert.fail),refused);
  assert.throws(()=>Store.previewClearFile(file,'synthetic','sid',0),refused);
  assert.throws(()=>open().close(),refused);
  assert.deepEqual(guardSnapshot(file),before);
});

test('workspace classifier pins the history revision before inspecting the format', t=>{
  const file = guardBase(t,'pin');
  const open = Store.pinHistoryFile(file,'synthetic','sid',false);
  const original = DatabaseSync.prototype.prepare;
  let changed=false;
  const hook=t.mock.method(DatabaseSync.prototype,'prepare',function(sql,...args){
    if(!changed && sql==='PRAGMA data_version'){
      changed=true;
      guardExec(file,'PRAGMA user_version=3');
    }
    return original.call(this,sql,...args);
  });
  try{assert.throws(()=>open().close());assert.equal(changed,true);}
  finally{hook.mock.restore();}
});

// withStore route identity: synthetic workspaces only; never reads real directories.

function routeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'memory-route-'));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = join(root, 'home');
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const s = { id: 'synthetic-route', header: { id: 'synthetic-route', cwd: join(root, 'a') } };
  const other = { id: s.id, header: { id: s.id, cwd: join(root, 'b') } };
  mkdirSync(s.header.cwd); mkdirSync(other.header.cwd);
  const storeDir = join(process.env.DSH_HOME, 'data', 'dsh-standalone-memory');
  const created = () => existsSync(storeDir) ? readdirSync(storeDir).filter(n => n.endsWith('.sqlite')).sort() : [];
  const profile = { name: 'synthetic-route-profile', dir: root };
  const service = (get, owns = () => false) => storeServices(
    { sessions: { get }, get: key => key === 'profileContext' ? profile : undefined },
    {}, { directory: { owns } });
  const tokenFile = cwd => createHash('sha256')
    .update(JSON.stringify([profile.name, realpathSync.native(cwd)])).digest('hex') + '.sqlite';
  return { s, other, created, service, tokenFile };
}

test('withStore refuses a loaded session whose later lookup returns a same-id different-workspace object', t => {
  const f = routeFixture(t);
  let lookups = 0;
  const { withStore } = f.service(id => id === f.s.id ? (lookups++ === 0 ? f.s : f.other) : undefined);
  let called = 0, refused = false;
  try { withStore(f.s, true, () => { called++; }); } catch { refused = true; }
  assert.equal(refused, true, 'session swap must be refused; fn called=' + called + ' created=' + JSON.stringify(f.created()));
  assert.equal(called, 0, 'fn not called after session swap');
  assert.deepEqual(f.created(), [], 'no store created after session swap');
});

test('withStore rejects non-boolean cold directory ownership without calling fn or creating a store', t => {
  const f = routeFixture(t);
  for (const owns of [1, 'true', { ok: true }, []]) {
    const { withStore } = f.service(() => undefined, () => owns);
    let called = 0, refused = false;
    try { withStore(f.s, true, () => { called++; }); } catch { refused = true; }
    const label = 'owns=' + JSON.stringify(owns);
    assert.equal(refused, true, label + ' must be refused; fn called=' + called + ' created=' + JSON.stringify(f.created()));
    assert.equal(called, 0, 'fn not called for ' + label);
    assert.deepEqual(f.created(), [], 'no store created for ' + label);
  }
});

test('withStore delivers a stable loaded session to its own workspace store', t => {
  const f = routeFixture(t);
  const { withStore } = f.service(id => id === f.s.id ? f.s : undefined);
  let seen;
  assert.equal(withStore(f.s, true, db => { seen = [db.isolated, db.sessionSelected(f.s.id)]; return 'stable'; }), 'stable');
  assert.deepEqual(seen, [false, false]);
  assert.deepEqual(f.created(), [f.tokenFile(f.s.header.cwd)]);
});

// Profile storage is checked through its public path: a complete policy-only layout can be configured once; every other same-generation layout is refused.
function policyState(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return { ...guardSnapshot(file), applicationId: db.prepare('PRAGMA main.application_id').get().application_id }; }
  finally { db.close(); }
}

test('policy guard allows configured extension of the legitimate layout and keeps authorization time', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-policy-layout-'));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => { if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior; rmSync(root, { recursive: true, force: true }); });
  const owner = 'synthetic-policy-owner', config = { experimentalEverydayReminder: true };
  const file = join(root, 'data', 'dsh-standalone-memory', 'import-' + createHash('sha256').update(owner).digest('hex') + '.policy');
  assert.equal(profileImportPolicy(owner, false)(), Infinity);
  const enabled = profileImportPolicy(owner, true), since = enabled();
  assert.ok(Number.isSafeInteger(since) && since > 0);
  const opened = guardSnapshot(file).rows;
  assert.equal(opened.policy.length, 1);
  assert.deepEqual({ ...opened.policy[0] }, { id: 1, enabled: 1, since });
  const configured = profileImportPolicy(owner, true, config), reminder = configured.generation('everydayReminder');
  assert.ok(reminder); assert.equal(configured(), since);
  const extended = profileImportPolicy(owner, true, { ...config, experimentalEverydayAttendance: true });
  assert.equal(extended(), since);
  assert.equal(extended.generation('everydayReminder'), reminder);
  assert.ok(extended.generation('everydayAttendance'));
  const after = guardSnapshot(file);
  assert.equal(after.rows.policy.length, 1);
  assert.deepEqual({ ...after.rows.policy[0] }, { id: 1, enabled: 1, since });
  assert.equal(after.rows.everyday_policy.length, 2);
});

test('policy guard refuses modified layouts for since, registered generations and writes without changing data', t => {
  const root = mkdtempSync(join(tmpdir(), 'memory-policy-guard-'));
  const prior = process.env.DSH_HOME;
  t.after(() => { if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior; rmSync(root, { recursive: true, force: true }); });
  const owner = 'synthetic-policy-guard', config = { experimentalEverydayReminder: true };
  const faults = [
    'ALTER TABLE policy ADD COLUMN synthetic_extra TEXT',
    'ALTER TABLE everyday_policy ADD COLUMN synthetic_extra TEXT',
    'CREATE TABLE synthetic_policy_extra(x)',
    'CREATE INDEX synthetic_policy_index ON policy(since)',
    'CREATE TRIGGER synthetic_policy_trigger AFTER INSERT ON policy BEGIN SELECT 1; END',
    'PRAGMA application_id=42',
  ];
  for (const [i, fault] of faults.entries()) {
    process.env.DSH_HOME = join(root, 'case-' + i);
    const policy = profileImportPolicy(owner, true, config), since = policy(), generation = policy.generation('everydayReminder');
    assert.ok(Number.isSafeInteger(since) && since >= 0 && generation, fault);
    const file = join(process.env.DSH_HOME, 'data', 'dsh-standalone-memory', 'import-' + createHash('sha256').update(owner).digest('hex') + '.policy');
    guardExec(file, fault);
    const before = policyState(file);
    const refused = { code: 'storage_format_unverified' };
    for (const operation of [policy, () => policy.generation('everydayReminder'), () => profileImportPolicy(owner, true, config), () => profileImportPolicy(owner, true, { ...config, experimentalEverydayAttendance: true }), () => profileImportPolicy(owner, false)])
      assert.throws(operation, refused, fault);
    assert.deepEqual(policyState(file), before, fault);
  }
});

function policyRoot(t){
  const root=mkdtempSync(join(tmpdir(),'policy-format-'));
  const prior=process.env.DSH_HOME;
  process.env.DSH_HOME=root;
  t.after(()=>{
    if(prior===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=prior;
    rmSync(root,{recursive:true,force:true});
  });
  return root;
}

test('policy pins complete layout, settings and both domains, never healing partial grants', t=>{
  const root=policyRoot(t);
  for(const [kind,sql] of Object.entries({
    drop:'DROP TABLE everyday_policy',
    partial:"DELETE FROM everyday_policy WHERE domain='everydayAttendance'",
    generation:"UPDATE everyday_policy SET generation=''",
    setting:"UPDATE everyday_policy SET setting='[false,false,null]' WHERE domain='everydayReminder'",
    invalid:"UPDATE everyday_policy SET setting='null'",
    watermark:'DELETE FROM policy',
  })){
    const setup=()=>profileImportPolicy(kind,true,{experimentalEverydayReminder:true});
    const since=setup(),generation=()=>since.generation('everydayReminder');
    assert.equal(since(),0);assert.ok(generation());
    const file=join(root,'data','dsh-standalone-memory','import-'+createHash('sha256').update(kind).digest('hex')+'.policy');
    const db=new DatabaseSync(file);
    try{
      db.exec(sql);
      if(kind==='setting'){assert.equal(generation(),null);continue;}
      const unchanged=()=>db.prepare('PRAGMA data_version').get().data_version;
      const before=unchanged();
      const operations=[since,generation,setup];
      for(const operation of operations)assert.throws(operation,{code:'storage_format_unverified'},kind);
      assert.equal(unchanged(),before);
    }finally{db.close();}
  }
});

test('known policy-only DDL upgrades atomically without rotating the watermark on interrupted setup', t=>{
  const root=policyRoot(t);
  const dir=join(root,'data','dsh-standalone-memory'),owner='synthetic-atomic';
  mkdirSync(dir,{recursive:true});
  const file=join(dir,'import-'+createHash('sha256').update(owner).digest('hex')+'.policy');
  // Independent fixture from c2ef8b9, not generated by the writer under test.
  guardExec(file,'CREATE TABLE policy(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),since INTEGER NOT NULL CHECK(since>=0)) STRICT;INSERT INTO policy VALUES(1,1,241)');
  const before=guardSnapshot(file);
  let reads=0;
  assert.throws(()=>profileImportPolicy(owner,false,{
    get futureTimeZone(){if(++reads===2)throw Error('synthetic interruption');return null;}
  }),/synthetic interruption/);
  assert.equal(reads,2);
  assert.deepEqual(guardSnapshot(file),before);
  assert.equal(profileImportPolicy(owner,true,{})(),241);
  assert.equal(guardSnapshot(file).rows.everyday_policy.length,2);
});

test('opening an incompatible policy stops before subscriptions and records only bounded evidence', async t=>{
  const {apply}=await import('../index.mjs');
  const {host,profile}=await import('./companion-probe-host.mjs');
  const root=policyRoot(t);
  profileImportPolicy(profile,true,{});
  const file=join(root,'data','dsh-standalone-memory','import-'+createHash('sha256').update(profile).digest('hex')+'.policy');
  guardExec(file,'CREATE TABLE private_marker(a)');
  let context,calls=0;
  assert.throws(()=>host((ctx,config)=>{
    context=ctx;
    ctx.on=ctx.tools.register=ctx.systemPrompt.context=()=>{calls++;};
    apply(ctx,config);
  },root),{code:'storage_format_unverified'});
  assert.equal(calls,0);
  const snapshot=compatibilitySnapshot(context);
  assert.equal(snapshot.mode,'stopped');
  assert.equal(snapshot.capabilities.find(r=>r.name==='storage').state,'unavailable');
  assert.doesNotMatch(JSON.stringify(snapshot),/private_marker|policy-format/);
});

test('workspace guard rejects extra triggers and indexes before reopen or a live write', t => {
  for (const [i,sql] of [
    'CREATE INDEX synthetic_extra ON archive(sid)',
    'CREATE TRIGGER synthetic_extra AFTER INSERT ON isolated_session_v1 BEGIN SELECT 1; END',
    'CREATE TABLE everyday_event_v1(unverified)',
    'CREATE TABLE everyday_clarification_v1(project TEXT NOT NULL, domain TEXT NOT NULL, source TEXT NOT NULL, action TEXT NOT NULL, zone TEXT NOT NULL, epoch TEXT NOT NULL, expires INTEGER NOT NULL, choices TEXT NOT NULL, PRIMARY KEY(project,domain)) WITHOUT ROWID',
    'CREATE TABLE deferred_share_v1(workspace,sid)',
  ].entries()) {
    const file = guardBase(t,'extra-'+i), store = new Store(file,'synthetic');
    try {
      guardExec(file,sql);
      const before = guardSnapshot(file);
      const refused = {code:'storage_format_unverified'};
      assert.throws(()=>store.setSessionIsolation(['sid'],true),refused,sql);
      assert.throws(()=>new Store(file,'synthetic'),refused,sql);
      assert.deepEqual(guardSnapshot(file),before,sql);
    } finally { store.close(); }
  }
});

test('workspace optional definitions are complete groups, not a table name allowlist', t => {
  const file = guardBase(t,'groups'), db = new DatabaseSync(file);
  const install = [
    ()=>reconcile(db,'synthetic'),
    ()=>new AttendanceStore(db,'synthetic'),
    ()=>new EverydayStore(db,'synthetic'),
    ()=>new ClarificationStore(db,'synthetic','attendance'),
  ];
  try {
    for (let mask=0;mask<16;mask++) {
      db.exec('BEGIN');
      install.forEach((fn,i)=>{ if (mask & (1<<i)) fn(); });
      assert.equal(classifyWorkspace(db).state,'current',String(mask));
      db.exec('ROLLBACK');
    }
    for (const fn of install) fn();
    for (const sql of [
      'DROP INDEX everyday_event_dates_v1',
      'DROP TRIGGER everyday_reminder_proof_delete_v1',
      'ALTER TABLE everyday_clarification_v1 ADD COLUMN extra TEXT',
      'ALTER TABLE deferred_share_v1 ADD COLUMN extra TEXT',
      'DROP TRIGGER everyday_event_links_v1; CREATE TRIGGER everyday_event_links_v1 AFTER DELETE ON everyday_event_v1 BEGIN SELECT 1; END',
      'DROP INDEX everyday_reminder_day_v1; CREATE INDEX everyday_reminder_day_v1 ON everyday_reminder_v1(zone)',
    ]) {
      db.exec('BEGIN');
      db.exec(sql);
      assert.notEqual(classifyWorkspace(db).state,'current',sql);
      db.exec('ROLLBACK');
    }
  } finally { db.close(); }
  new Store(file,'synthetic').close();
});

test('a selected session witnesses the missing deferred routing group', t => {
  const file = guardBase(t,'routing-witness');
  new Store(file,'synthetic',{actorId:'global',sessionId:'global',globalIsolation:true}).close();
  const store = new Store(file,'synthetic');
  try {
    assert.equal(store.setSessionIsolation(['selected'],true),1);
    guardExec(file,'DROP TABLE deferred_share_v1');
    const before = guardSnapshot(file);
    const expected = {code:'storage_format_unverified'};
    assert.throws(()=>{ new Store(file,'synthetic').close(); },expected);
    assert.throws(()=>store.setSessionIsolation(['peer'],true),expected);
    assert.deepEqual(guardSnapshot(file),before);
    assert.equal(store.sessionSelected('selected'),true);
  } finally { store.close(); }
});
