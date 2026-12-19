import {test} from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {Store} from '../core.cjs';
import {captureTurn, recallAutomatic} from '../auto-policy.cjs';

const preference = '我的晨间饮品一直喜欢红茶。';
const query = '我的晨间饮品现在喜欢什么？';
const limit = 512 * 1024;

// Astral code points use two UTF-16 units, unlike code-point or byte counts.
function filler(units) {
  return '🌙'.repeat(Math.floor(units / 2)) + (units % 2 ? '星' : '');
}

function check(t, mode, texts, expected) {
  const db = new Store(':memory:', 'synthetic');
  t.after(() => db.close());
  const now = Date.now(), sid = 'owner', epoch = db.archiveStatus().epoch;
  const events = texts.map((text, seq) => {
    const time = now - texts.length + seq;
    if (seq === 0) captureTurn(db, text, {sessionId: sid, seq, eventMs: time});
    else assert.equal(db.observeHistory(sid, seq, text), true);
    assert.equal(db.historyAllowed(sid, seq, text), true);
    if (mode === 'cold') {
      assert.equal(db.archiveTurn({sid, epoch, user: {text, seq, ts: time}}), 1);
    }
    return {text, time};
  });
  const resolve = mode === 'cold' ? null : (id, seq) => id === sid ? events[seq] : false;
  const start = performance.now();
  const rows = recallAutomatic(db, query, now, resolve);
  const elapsed = performance.now() - start;
  t.diagnostic(mode + ' permits=' + texts.length + ' utf16=' + texts.reduce((n, s) => n + s.length, 0) +
    ' lookup_ms=' + elapsed.toFixed(3));
  if (!expected) return assert.deepEqual(rows, []);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].currentValue, '红茶');
  assert.equal(rows[0].summary, preference);
  assert.equal(rows[0].source.sessionId, sid);
  assert.equal(rows[0].source.seq, 0);
}

for (const mode of ['hot', 'cold']) {
  for (const count of [511, 512, 513]) {
    test(mode + ' preference permits: ' + count, t => {
      check(t, mode, [preference, ...Array(count - 1).fill('普通闲聊。')], count <= 512);
    });
  }
  for (const units of [limit - 1, limit, limit + 1]) {
    test(mode + ' preference UTF-16 units: ' + units, t => {
      // Keep count constant and far below the row limit. Only the last
      // unrelated append differs; even a valid older hit must not leak out.
      const texts = [preference, ...Array(127).fill(filler(4096)), filler(units - preference.length - 127 * 4096)];
      assert.equal(texts.reduce((n, text) => n + text.length, 0), units);
      check(t, mode, texts, units <= limit);
    });
  }
}
