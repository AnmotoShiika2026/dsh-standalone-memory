// Synthetic SQLite rows only. Candidate admission is not a semantic answer.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../core.cjs';

function quote(db, seq, text, {sid = 'owner', permit = true, consent = true, ...extra} = {}) {
  const source = {kind: 'host-user-quote', sessionId: sid, seq, block: 0,
    utf16Offset: 0, utf16Length: text.length};
  if (permit) assert.equal(db.observeHistory(sid, seq, text), true);
  return db.save({text, source, ...extra}, consent ? text : undefined).id;
}

function memory(t) {
  const db = new Store(':memory:', 'synthetic');
  t.after(() => db.close());
  return db;
}

function fill(db, count = 12) {
  for (let i = 0; i < count; i++) quote(db, i, 'unrelated filler ' + i, {sid: 'recent'});
}

test('hybrid: identical terms and source positions never cross project or session scope', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm-hybrid-scope-'));
  const file = path.join(dir, 'scope.sqlite');
  const stores = [];
  t.after(() => {
    for (const db of stores) db.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });
  for (const [project, sessionId] of [['a', null], ['b', null], ['a', 'owner']]) {
    stores.push(new Store(file, project, {sessionId}));
  }
  const expected = stores.map(db => quote(db, 0, '稀有词 星棱标尺'));
  assert.equal(new Set(expected).size, 3);
  for (const [i, db] of stores.entries()) {
    for (let n = 1; n <= 8; n++) quote(db, n, 'local sample ' + n);
    const pool = db.semanticHybridPool('星棱标尺', 5);
    assert.deepEqual(pool.filter(id => expected.includes(id)), [expected[i]]);
  }
});

test('hybrid: lexical path needs both permits, active state and non-search-only consent', t => {
  const db = memory(t);
  const valid = quote(db, 1, 'spectroscope confirmed');
  const denied = [
    quote(db, 2, 'spectroscope no history', {permit: false}),
    quote(db, 3, 'spectroscope no consent', {consent: false}),
    quote(db, 4, 'spectroscope expired', {created: 1, expires: 2}),
    quote(db, 5, 'spectroscope indexed only', {searchOnly: true}),
  ];
  fill(db);
  const pool = db.semanticHybridPool('spectroscope', 7);
  assert.ok(pool.includes(valid));
  assert.deepEqual(pool.filter(id => denied.includes(id)), []);
  assert.equal(pool.length, 7);
});

test('hybrid: rare term survives frequent noise and repeated query terms do not multiply votes', t => {
  const db = memory(t);
  const rare = quote(db, 0, 'zirconium');
  for (let i = 1; i <= 115; i++) quote(db, i, 'common ' + i);
  const pool = db.semanticHybridPool('common zirconium', 3);
  assert.equal(pool.length, 3);
  assert.equal(pool[2], rare, 'one lexical slot must prefer the rare match');
  assert.deepEqual(db.semanticHybridPool('common '.repeat(14) + 'ZIRCONIUM', 3), pool);
  assert.ok(!db.semanticHybridPool('common', 3).includes(rare));
});

// Manual rows are ordinary lexical postings, but not authorized quotes. An
// intentional cutoff miss must not cause the pool to admit an ineligible row.
for (const noise of [95, 96]) {
  test('hybrid: posting cutoff under unauthorized noise ' + noise, t => {
    const db = memory(t);
    const old = quote(db, 0, 'astrolabe');
    const blocked = new Set();
    for (let i = 0; i < noise; i++) blocked.add(db.save({text: 'astrolabe manual ' + i}).id);
    fill(db);
    const pool = db.semanticHybridPool('astrolabe', 4);
    assert.equal(pool.includes(old), noise === 95);
    assert.ok(pool.every(id => !blocked.has(id)));
    assert.equal(pool.length, 4);
  });
}

// Four disjoint postings lists stay well below the per-term cap. At 256
// entries all four terms tie; at 257 the target term is also the most common.
for (const total of [256, 257]) {
  test('hybrid: global verification boundary at rank ' + total, t => {
    const db = memory(t);
    const words = ['zenith', 'azimuth', 'nadir', 'parallax'];
    const old = quote(db, 0, words[0]);
    for (let i = 1; i < total; i++) db.save({text: words[i % 4] + ' noise ' + i});
    fill(db);
    const recent = db.semanticPool(4);
    const pool = db.semanticHybridPool(words.join(' '), 4);
    assert.equal(pool.includes(old), total === 256);
    assert.ok(pool.every(id => id === old || recent.includes(id)));
    assert.equal(pool.length, 4);
  });
}

test('hybrid: term budget counts normalized distinct words, not punctuation or repeats', t => {
  const db = memory(t);
  const id = quote(db, 0, 'sextant');
  fill(db);
  const words = Array.from({length: 48}, (_, i) => 'w' + i);
  const atLimit = [...words.slice(0, 47), 'W0', 'ＳＥＸＴＡＮＴ'].join(' ');
  assert.ok(db.semanticHybridPool(atLimit, 2).includes(id));
  assert.ok(!db.semanticHybridPool([...words, 'sextant'].join(' '), 2).includes(id));
  assert.deepEqual(db.semanticHybridPool('…？！', 2), db.semanticPool(2));
});

test('hybrid: invalid limits and overlong queries fail rather than expand the pool', t => {
  const db = memory(t);
  for (const limit of [1, 0, -1, 2.5, 65]) {
    assert.throws(() => db.semanticHybridPool('sextant', limit), RangeError);
  }
  assert.throws(() => db.semanticHybridPool('a'.repeat(257)), TypeError);
  assert.throws(() => db.semanticHybridPool('  '), TypeError);
});
