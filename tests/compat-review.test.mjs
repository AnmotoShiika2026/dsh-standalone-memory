import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildMatrix, selectTests} from '../tools/compat/matrix.mjs';

const json = file => JSON.parse(readFileSync(new URL(file,import.meta.url),'utf8'));
const manifest = json('../package.json');
const source = json('../tools/compat/versions.json');
const report = data => buildMatrix(data, manifest, '24.21.0');

test('offline release snapshot matches the reviewed index, not the npm latest label as stable', () => {
  const result = report(source);
  assert.equal(result.reviewRequired,false);
  assert.equal(result.releaseReady,false);
  assert.deepEqual(result.tracks.map(row=>row.version),['0.2.2-alpha.2',null,'0.3.0-rc.4']);
  assert.ok(result.tracks.every(row=>row.artifact === null && row.installed === null && row.active === null));
  const changed = structuredClone(source);
  changed.versions.unshift('0.3.0','0.3.1-rc.10','0.3.1-rc.2');
  const newer = report(changed);
  assert.equal(newer.reviewRequired,true);
  assert.equal(newer.releaseReady,false);
  assert.deepEqual(newer.tracks.map(row=>row.version),['0.2.2-alpha.2','0.3.0','0.3.1-rc.10']);
  assert.equal(newer.tracks[1].declared,false);
  assert.equal(newer.tracks[2].hostNode,null);
});

test('change selection is a closed subset of the existing offline gate; ambiguous inputs expand', () => {
  const all = selectTests(manifest,[]);
  assert.deepEqual(all,manifest.scripts.check.split(' ').filter(token=>token.startsWith('tests/')));
  for (const name of ['package.json','unrecognized.mjs','core.cjs','tools/compat/versions.json']) {
    assert.deepEqual(selectTests(manifest,[name]),all);
  }
  const names = ['modules/host/events.mjs','modules/storage/format-guard.cjs'];
  const selected = selectTests(manifest,names);
  assert.deepEqual(selectTests(manifest,[...names,...names].reverse()),selected);
  for (const suite of ['host-events','format-guard','catalog-format','modular-host-contract','compat-review']) {
    assert.ok(selected.includes(`tests/${suite}.test.mjs`));
  }
  assert.ok(selected.length < all.length && selected.every(file=>all.includes(file)));
  for (const extra of [' tests/experiment.test.mjs',' && unexpected',' tests/../other.test.mjs']) {
    const mutated = structuredClone(manifest);
    mutated.scripts.check += extra;
    assert.throws(()=>selectTests(mutated,[]));
  }
});

test('only reviewed paths narrow selection, and identity or format changes cross both layers', () => {
  const all = selectTests(manifest,[]);
  const extended = structuredClone(manifest);
  for (const path of ['modules/host/future-adapter.mjs','modules/storage/future-layout.cjs']) {
    extended.files.push(path);
    assert.deepEqual(selectTests(extended,[path]),all);
    assert.deepEqual(selectTests(extended,['modules/host/events.mjs',path]),all);
  }
  for (const path of ['modules/host/data-home.cjs','modules/host/host-adapter.mjs',
    'modules/storage/format-guard.cjs','modules/storage/workspace-format.cjs']) {
    const selected = selectTests(manifest,[path]);
    for (const suite of ['host-adapter','host-capability','format-guard','catalog-format','workspace-snapshot-negative']) {
      assert.ok(selected.includes(`tests/${suite}.test.mjs`),`${path} omitted ${suite}`);
    }
    assert.ok(selected.length < all.length);
  }
});

test('only reviewed metadata and unchanged plugin boundary avoid review', () => {
  const reversed = structuredClone(source);
  reversed.versions.reverse();
  assert.deepEqual(report(reversed),report(source));
  for (const field of ['observed','metadata','tags']) {
    const c = structuredClone(source);
    if (field === 'observed') c.observed = '2026-12-19';
    if (field === 'metadata') c.metadata.pop();
    if (field === 'tags') c.tags.latest = '0.2.2-rc.5';
    assert.equal(report(c).reviewRequired,true);
  }
  const bad = structuredClone(source);
  bad.metadata[1].source = 'https://invalid.example/foreign';
  assert.throws(()=>report(bad));
  const absent = structuredClone(manifest);
  absent.files = absent.files.filter(file=>file !== 'modules/host/events.mjs');
  assert.deepEqual(selectTests(absent,['modules/host/events.mjs']),selectTests(absent,[]));
  const unlisted = structuredClone(source);
  unlisted.versions.push('0.2.2-0','0.2.2-1','0.2.2-10');
  assert.equal(report(unlisted).tracks[0].version,'0.2.2-0');
});
