import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hash, profileReceipts } from '../modules/console/profile-directory.mjs';
import {beginDiagnostics,activateDiagnostics,compatibilitySnapshot} from '../modules/host/diagnostics.mjs';

const owner = 'synthetic-owner';
function setup(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'memory-catalog-')));
  const prior = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (prior === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prior;
    rmSync(root, { recursive: true, force: true });
  });
  const handlers = new Map(), session = { id: 'sid', seq: 0, inheritedEventCount: 0,
    header: { id: 'sid', cwd: root, createdAt: 1 }, isOwnSeq: () => true };
  const profile = { name: owner, dir: root };
  const ctx = { get: key => key === 'profileContext' ? profile : undefined,
    sessions: new Map([[session.id, session]]), on: (name, handler) => handlers.set(name, handler) };
  beginDiagnostics(ctx); activateDiagnostics(ctx);
  const receipts = profileReceipts(ctx);
  return { root, handlers, session, receipts, ctx,
    file: join(root, 'data', 'dsh-standalone-memory', 'catalog-' + hash(owner) + '.sqlite') };
}
function writeTitle(h, title) {
  h.handlers.get('session/created')(h.session);
  h.handlers.get('session/event')(h.session, { type: 'turn/start', seq: 0, data: { turn: 1 } });
  h.handlers.get('session/event')(h.session, { type: 'session/title', seq: 1, data: { title } });
}
function mutate(h, change) {
  const db = new DatabaseSync(h.file);
  try { change(db); } finally { db.close(); }
}
function seeded(t, change) { const h = setup(t); writeTitle(h, 'before'); mutate(h, change); return h; }
function assertRejectedUnchanged(h) {
  const before = readFileSync(h.file);
  for (const read of [() => h.receipts.get('sid'), () => h.receipts.all()])
    assert.throws(read, { code: 'storage_format_unverified' });
  assert.ok(readFileSync(h.file).equals(before), 'a rejected catalogue read modified the file');
  assert.doesNotThrow(() => writeTitle(h, 'must not persist'));
  assert.ok(readFileSync(h.file).equals(before), 'a rejected catalogue write modified the file');
  const report = compatibilitySnapshot(h.ctx);
  assert.equal(report.mode,'protected');
  assert.equal(report.capabilities.find(row=>row.name==='storage').action,'keep_closed');
  assert.doesNotMatch(JSON.stringify(report),/synthetic-owner|memory-catalog|must not persist/);
}
test('new receipt catalogue supports reads and writes', t => {
  const h = setup(t);
  assert.deepEqual(h.receipts.all(), []);
  assert.equal(h.receipts.get('sid'), undefined);
  writeTitle(h, 'fresh title');
  assert.deepEqual(h.receipts.all().map(r => [r.id, r.cwd, r.born, r.title]), [['sid', h.root, 1, 'fresh title']]);
  writeTitle(h, 'second title');
  assert.equal(h.receipts.get('sid').title, 'second title');
});
for (const [name, change] of [
  ['a same-version heterogeneous receipts table', db => db.exec('ALTER TABLE receipts ADD COLUMN extra TEXT')],
  ['an extra trigger', db => db.exec('CREATE TRIGGER receipts_extra AFTER UPDATE ON receipts BEGIN SELECT 1; END')],
  ['a missing receipts table', db => db.exec('DROP TABLE receipts')],
]) test(`catalogue format rejects ${name} on read and write`, t => assertRejectedUnchanged(seeded(t, change)));
test('catalogue format rejects a foreign application database on read and write', t => {
  const h = setup(t); mkdirSync(dirname(h.file), { recursive: true });
  mutate(h, db => db.exec("PRAGMA application_id=7311; CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT) STRICT; INSERT INTO notes VALUES(1,'keep')"));
  assertRejectedUnchanged(h);
});
test('catalogue format rejects an unrelated database on read and write', t => {
  const h = setup(t); mkdirSync(dirname(h.file), { recursive: true });
  mutate(h, db => db.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT) STRICT; INSERT INTO notes VALUES(1,'keep')"));
  assertRejectedUnchanged(h);
});
test('catalogue format rejects a pre-existing emptied database on read and write', t => {
  const h = setup(t); mkdirSync(dirname(h.file), { recursive: true }); writeFileSync(h.file, '');
  assertRejectedUnchanged(h);
});
