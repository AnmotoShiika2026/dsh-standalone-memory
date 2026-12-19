import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildMatrix} from '../tools/compat/matrix.mjs';
const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const catalog = read('../tools/compat/versions.json');
const manifest = read('../package.json');
const copy = value => structuredClone(value);
const build = (c = catalog, m = manifest, n = '24.21.0') => buildMatrix(c, m, n);
const versions = r => r.tracks.map(t => t.version);
const hostNodes = n => build(catalog, manifest, n).tracks.map(t => t.hostNode);

test('three tracks: minimum, no stable (latest tag is not stable), newest prerelease', () => {
  const r = build();
  assert.equal(r.releaseReady, false);
  assert.deepEqual(r.tracks.map(t => t.track), ['minimum', 'stable', 'prerelease']);
  assert.deepEqual(versions(r), ['0.2.2-alpha.2', null, '0.3.0-rc.4']);
  assert.deepEqual(r.tracks.map(t => t.declared), [true, null, true]);
  assert.deepEqual(r.tracks.map(t => t.hostNode), [true, null, false]);
  assert.ok(r.tracks.every(t => t.behavior === 'unverified'));
  assert.equal(catalog.tags.latest, '0.3.0-rc.4', 'premise: latest tag is a prerelease');
});
test('stable comes from versions by semver order and declaration stays inside the fixed range', () => {
  const c = copy(catalog);
  c.versions.push('0.3.0-rc.10', '0.2.4-rc.9', '0.2.3');
  c.versions.reverse();
  const r = build(c);
  assert.deepEqual(r.tracks.map(t => t.track), ['minimum', 'stable', 'prerelease']);
  assert.deepEqual(versions(r), ['0.2.2-alpha.2', '0.2.3', '0.3.0-rc.10']);
  assert.deepEqual(r.tracks.map(t => t.declared), [true, true, true]);
  assert.equal(r.tracks[1].hostNode, null);
  assert.equal(r.releaseReady, false);
  const out = copy(catalog); out.versions.push('0.3.0');
  assert.deepEqual(versions(build(out)), ['0.2.2-alpha.2', '0.3.0', '0.3.0-rc.4']);
  assert.equal(build(out).tracks[1].declared, false);
});
test('hostNode uses numeric Node boundaries, not lexical comparison; node must be exact', () => {
  for (const [n, expected] of [['24.8.99', [false, null, false]], ['24.9.0', [true, null, false]], ['24.10.0', [true, null, false]],
    ['24.22.2', [true, null, false]], ['24.22.3', [true, null, true]], ['24.99.99', [true, null, true]],
    ['25.0.0', [true, null, false]], ['26.13.0', [true, null, false]], ['26.13.1', [true, null, true]]])
    assert.deepEqual(hostNodes(n), expected, n);
  for (const n of ['v24.21.0', '24.21', '24.21.0 ', '', null, 24, '24.021.0'])
    assert.throws(() => build(catalog, manifest, n), String(n));
});
test('rejects corrupted shapes, duplicate or non-SemVer versions', () => {
  for (const c of [null, []]) assert.throws(() => build(c));
  for (const mutate of [c => { delete c.versions; }, c => { c.versions = '0.3.0-rc.4'; }, c => { c.versions.push('0.3.0-rc.4'); }]) {
    const c = copy(catalog); mutate(c); assert.throws(() => build(c));
  }
  for (const bad of ['v0.3.0-rc.4', '0.3', '0.3.0.1', '0.3.0-', '0.3.0-rc.04', ' 0.3.0-rc.4', '', 1]) {
    const c = copy(catalog); c.versions.push(bad);
    assert.throws(() => build(c), String(bad));
  }
});
test('rejects dangling or malformed tags, unknown fields and broken metadata', () => {
  for (const field of ['latest', 'next', 'alpha']) {
    const c = copy(catalog); c.tags[field] = '9.9.9';
    assert.throws(() => build(c), `dangling ${field}`);
  }
  for (const mutate of [c => { c.tags.latest = 'v0.3.0-rc.4'; }, c => { c.extra = true; }, c => { c.metadata[0].node = null; },
    c => { c.metadata[0].extra = true; }, c => { c.metadata.push(copy(c.metadata[0])); }, c => { c.metadata[0].version = '9.9.9'; },
    c => { c.metadata[0].source = 'https://example.invalid/x'; }, c => { c.metadata[0].node = '>=1.0.0'; }]) {
    const c = copy(catalog); mutate(c); assert.throws(() => build(c));
  }
});
test('engines are fixed: widening, removing or changing them is rejected', () => {
  const mutate = fn => { const m = copy(manifest); fn(m); return () => build(catalog, m); };
  assert.throws(mutate(m => { m.engines.dsh = '*'; }));
  assert.throws(mutate(m => { m.engines.dsh = '>=0.2.2-0 <0.4.0'; }));
  assert.throws(mutate(m => { m.engines.dsh = '>=0.2.2-0 <0.3.0 || >=0.3.0'; }));
  assert.throws(mutate(m => { m.engines.node = '>=22.0.0'; }));
  assert.throws(mutate(m => { delete m.engines.dsh; }));
  assert.throws(mutate(m => { delete m.engines.node; }));
  assert.throws(mutate(m => { delete m.engines; }));
});
