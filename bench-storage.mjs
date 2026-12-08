// Synthetic-only benchmark. Run directly; never point it at an existing DB.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { cpus, platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import core from './core.cjs';

const { Store } = core;
const script = fileURLToPath(import.meta.url);
const project = 'synthetic-storage-benchmark';
const optionsFor = actorId => ({ actorId, globalIsolation: false });
const firstDay = '2024-01-01';
const lastDay = '2024-07-31';
const firstTs = Date.UTC(2024, 0, 2, 12);
const dayMs = 86400000;
const groups = ['amber', 'birch', 'cobalt', 'dahlia', 'elm', 'fennel', 'granite', 'hazel'];
const paragraph = 'A model train crosses an imaginary valley beside a lookout. This invented entry records the layout of the scenery, including a bridge, two lamps and a small station. ';
const corpus = [
  { name: 'small', archiveRows: 400, notes: 100, sessions: 10 },
  { name: 'large', archiveRows: 100000, notes: 5000, sessions: 500 },
];
const metricNames = ['open', 'close', 'archiveList', 'search', 'archiveTurn', 'listTotal', 'searchTotal', 'turnTotal'];
const metrics = () => Object.fromEntries(metricNames.map(name => [name, []]));

function seed(file, fixture) {
  const store = new Store(file, project, optionsFor('fixture-seed'));
  try {
    for (let i = 0; i < fixture.notes; i++) {
      const term = groups[i % groups.length];
      const result = store.save({ text: `Synthetic ${term} specimen ${i}. ${paragraph}`, summary: `${term} specimen ${i}`, keywords: [term] });
      assert.equal(result.created, true);
    }
  } finally {
    store.close();
  }
  // Bulk load only the synthetic history; time real archiveTurn() below, not SQL inserts.
  const db = new DatabaseSync(file);
  try {
    const insert = db.prepare('INSERT INTO archive(project,id,sid,seq,userSeq,role,ts,day,text,digest) VALUES(?,?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < fixture.archiveRows; i++) {
        const turn = Math.floor(i / 2);
        const slot = turn % fixture.sessions;
        const sid = `fixture-${slot}`;
        const userSeq = 2 * Math.floor(turn / fixture.sessions);
        const role = i % 2 ? 'assistant' : 'user';
        const ts = firstTs + Math.floor(turn * 180 / (fixture.archiveRows / 2)) * dayMs + turn * 2 + i % 2;
        const local = new Date(ts);
        const day = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
        const text = `Synthetic ${role} entry ${i}. ` + paragraph.repeat(1 + (i * 17 % 12));
        insert.run(project, `arc-${randomUUID()}`, sid, userSeq + i % 2, userSeq, role, ts, day, text, createHash('sha256').update(text).digest('hex'));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    checkpoint(db);
    assert.equal(archiveCount(db), fixture.archiveRows);
    assert.equal(db.prepare('SELECT count(*) AS n FROM mem WHERE project=?').get(project).n, fixture.notes);
  } finally {
    db.close();
  }
  return statSync(file).size;
}

function checkpoint(db) {
  assert.equal(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0);
}

function archiveCount(db) {
  return db.prepare('SELECT count(*) AS n FROM archive WHERE project=?').get(project).n;
}

// No assertions or result recording inside the individual operation timers.
function exercise(file, { mode, id, samples }) {
  const out = metrics();
  const errors = {};
  let writtenRows = 0;
  let maxSampledWalBytes = 0;
  const sid = `bench-writer-${id}`;
  let reused;
  const epoch = 'default-daily';
  function open() {
    const t = performance.now();
    const store = new Store(file, project, optionsFor(sid));
    out.open.push(performance.now() - t);
    return store;
  }
  function close(store) {
    const t = performance.now();
    store.close();
    out.close.push(performance.now() - t);
  }
  function attempt(operation, total, work, verify) {
    let fresh;
    let value;
    let elapsed;
    let start = performance.now();
    try {
      try {
        const store = reused ?? (fresh = open());
        const t = performance.now();
        value = work(store);
        elapsed = performance.now() - t;
      } finally {
        if (fresh) close(fresh);
      }
    } catch (error) {
      const key = `${operation}:${error.code ?? error.name}:${error.message}`;
      errors[key] = (errors[key] ?? 0) + 1;
      return;
    }
    out[total].push(performance.now() - start);
    out[operation].push(elapsed);
    verify(value); // Reject empty-read/no-op measurements rather than reporting them as successes.
  }
  if (mode === 'reuse') reused = open();
  try {
    for (let i = 0; i < samples; i++) {
      const query = { from: firstDay, to: lastDay, role: i % 2 ? 'user' : 'assistant', page: 1 + (i % 5) };
      const term = groups[(i + id) % groups.length];
      const ts = Date.now();
      const turn = { epoch, sid,
        user: { seq: i * 2, ts, text: `Synthetic user turn ${id}/${i}. ${paragraph}` },
        assistant: { seq: i * 2 + 1, ts, text: `Synthetic visible reply ${id}/${i}. ` + paragraph.repeat(5) },
      };
      attempt('archiveList', 'listTotal', store => store.archiveList(query), r => assert.equal(r.items.length, 3));
      attempt('search', 'searchTotal', store => store.search(term), r => assert.equal(r.length, 5));
      attempt('archiveTurn', 'turnTotal', store => store.archiveTurn(turn), n => {
        assert.equal(n, 2);
        writtenRows += n;
      });
      maxSampledWalBytes=Math.max(maxSampledWalBytes,statSync(file+'-wal',{throwIfNoEntry:false})?.size??0);
    }
  } finally {
    if (reused) close(reused);
  }
  return { out, writtenRows, errors, maxSampledWalBytes };
}

const startAt = target => new Promise(resolveDelay => setTimeout(resolveDelay, Math.max(0, target - Date.now())));

function launch(dir, spec) {
  const child = fork(script, ['--worker'], { cwd: dir, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  let result;
  let readyResolve, readyReject;
  const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
  const exit = new Promise((res, rej) => {
    child.on('message', message => {
      if (message === 'ready') readyResolve();
      else if (message.result) result = message.result;
    });
    child.once('error', error => { readyReject(error); rej(error); });
    child.once('close', (code, signal) => {
      if (code === 0 && result) res(result);
      else {
        const error = Error(`Worker ${spec.id} failed with ${signal ?? code}`);
        readyReject(error);
        rej(error);
      }
    });
  });
  // A failed child can exit before the ready barrier completes.
  exit.catch(() => {});
  return { child, ready, exit, spec };
}

async function runPhase(dir, { mode, workers, samples }) {
  const active = [];
  try {
    for (let id = 0; id < workers; id++) active.push(launch(dir, { mode, id, samples }));
    await Promise.all(active.map(w => w.ready));
    const target = Date.now() + 100;
    for (const w of active) w.child.send({ ...w.spec, target });
    return await Promise.all(active.map(w => w.exit));
  } finally {
    for (const w of active) if (w.child.exitCode === null && w.child.signalCode === null) w.child.kill();
    await Promise.allSettled(active.map(w => w.exit));
  }
}

// A bare schema metadata read is a cost reference, not a usable Store or a
// prediction of migration/authorization fast-path performance.
function compareSchemaProbe(file, samples) {
  const full = [], probe = [];
  const runs = [
    () => {
      const start = performance.now();
      const store = new Store(file, project, optionsFor('metadata-probe'));
      store.close();
      full.push(performance.now() - start);
    },
    () => {
      const start = performance.now();
      const db = new DatabaseSync(file, { readOnly: true });
      let version, schema;
      try {
        version = db.prepare('PRAGMA user_version').get();
        schema = db.prepare('SELECT name, type FROM sqlite_schema ORDER BY name').all();
      } finally { db.close(); }
      probe.push(performance.now() - start);
      assert(Number.isInteger(version.user_version) && schema.some(row => row.name === 'archive'));
    },
  ];
  for (let i = 0; i < samples; i++) {
    runs[i % 2]();
    runs[1 - i % 2]();
  }
  return { fullStoreOpenClose: summarize(full), bareReadOnlySchemaProbeOpenClose: summarize(probe) };
}

// Read-only SQL probes against our own synthetic file. Candidate scan and
// ranking overlap in SQLite; separate probe timings must not be added together.
function searchBreakdown(file,samples){
  const db=new DatabaseSync(file,{readOnly:true});
  const store=new Store(file,project,optionsFor('search-probe'));
  try {
    const scope=createHash('sha256').update(project).digest('hex');
    const match=term=>`(scope:"${scope}" OR scope:"archive${scope}") AND {summary keywords body}:("${term}")`;
    const base='FROM mem_idx JOIN mem_visible_v3 m ON m.rowid=mem_idx.rowid WHERE mem_idx MATCH ? AND m.project=?';
    const order='ORDER BY bm25(mem_idx,0,4,6,1),m.rowid DESC LIMIT 5';
    const count=db.prepare(`SELECT count(*) n ${base}`);
    const ranked=db.prepare(`SELECT m.id ${base} ${order}`);
    const byId=db.prepare('SELECT id FROM mem_visible_v3 WHERE id=? AND project=?');
    const results=Object.fromEntries(['candidateCount','rankOnly','publicSearch','publicSearchAndRead','rankAndSqlRead'].map(k=>[k,[]]));
    const counts=new Set();
    for(let i=0;i<samples;i++){
      const term=groups[i%groups.length],q=match(term);
      const timed=(name,fn)=>{const t=performance.now();const v=fn();results[name].push(performance.now()-t);return v;};
      const runs=[
        ()=>{counts.add(timed('candidateCount',()=>count.get(q,project)).n);},
        ()=>timed('rankOnly',()=>ranked.all(q,project).map(r=>r.id)),
        ()=>timed('publicSearch',()=>store.search(term).map(r=>r.id)),
        ()=>timed('publicSearchAndRead',()=>store.search(term).map(r=>store.read(r.id).id)),
        ()=>timed('rankAndSqlRead',()=>ranked.all(q,project).map(r=>byId.get(r.id,project).id)),
      ];
      const values=[];
      for(let j=0;j<runs.length;j++){const k=(i+j)%runs.length;values[k]=runs[k]();}
      assert.equal(values[2].length,5);
      for(const k of [1,3,4])assert.deepEqual(values[k],values[2]);
    }
    return {matchCounts:[...counts],candidateIsEquivalent:false,limitation:'rankAndSqlRead checks only ordered IDs on synthetic notes; it omits source authorization, metadata and row hydration',latency:Object.fromEntries(Object.entries(results).map(([k,v])=>[k,summarize(v)]))};
  } finally {db.close();store.close();}
}

function summarize(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  const rank = p => n ? Number(sorted[Math.ceil(n * p) - 1].toFixed(4)) : null;
  return { n, p50Ms: rank(0.50), p95Ms: rank(0.95) };
}

const usage = `Usage: node bench-storage.mjs [--samples 60] [--workers 4] [--tmp-root /local/existing/scratch]
  --samples   Iterations per process per fixture and connection mode (1–500).
  --workers   Concurrent processes (2–8); serial phases also run automatically.
  --tmp-root  Existing local scratch directory on the volume to measure (default: OS temp).
              The benchmark creates and removes only its own unique child directory.
              Use a slow local volume here to measure actual I/O; never use a network share.
  --help      Print this help without opening databases.
JSON output; all timings are wall-clock milliseconds. No OS cache eviction.`;

function number(value, name, lo, hi) {
  if (!/^\d+$/.test(value) || Number(value) < lo || Number(value) > hi) throw Error(`${name} must be an integer from ${lo} to ${hi}`);
  return Number(value);
}

async function main() {
  const { values } = parseArgs({ options: {
    samples: { type: 'string', default: '60' }, workers: { type: 'string', default: '4' },
    'tmp-root': { type: 'string', default: tmpdir() }, help: { type: 'boolean' },
  } });
  if (values.help) { console.log(usage); return; }
  const samples = number(values.samples, '--samples', 1, 500);
  const workers = number(values.workers, '--workers', 2, 8);
  const inputRoot = resolve(values['tmp-root']);
  if (platform() === 'win32' && inputRoot.startsWith('\\\\')) throw Error('Use local scratch, not a UNC path');
  const root = realpathSync(inputRoot);
  if (platform() === 'win32' && root.startsWith('\\\\')) throw Error('Use local scratch, not a UNC path');
  assert(statSync(root).isDirectory(), 'Use an existing local scratch directory');
  const run = mkdtempSync(join(root, 'stm-storage-bench-'));
  const report = {
    environment: { node: process.version, sqlite: process.versions.sqlite, platform: platform(), release: release(), cpu: cpus()[0]?.model.trim(), tmpRoot: root },
    cache: 'Fresh SQLite connections, not OS-cold; seeded and copied immediately before measuring.',
    samplesPerProcess: samples,
    freshEmptyCreate: null,
    fixtures: [],
  };
  try {
    const first = [];
    for (let i = 0; i < Math.min(samples, 30); i++) {
      const t = performance.now();
      const store = new Store(join(run, `new-${i}.sqlite`), project, optionsFor('first-create'));
      first.push(performance.now() - t);
      store.close();
    }
    report.freshEmptyCreate = summarize(first);
    for (const fixture of corpus) {
      const seedFile = join(run, `${fixture.name}-seed.sqlite`);
      const info = { ...fixture, databaseBytes: seed(seedFile, fixture), schemaProbe: compareSchemaProbe(seedFile, samples), searchBreakdown: searchBreakdown(seedFile,samples), phases: [] };
      report.fixtures.push(info);
      // Each phase has identical initial rows and independent WAL sidecars.
      for (const processes of [1, workers]) for (const mode of ['fresh', 'reuse']) {
        const dir = mkdtempSync(join(run, 'phase-'));
        try {
          const file = join(dir, 'fixture.sqlite');
          copyFileSync(seedFile, file);
          const results = await runPhase(dir, { mode, workers: processes, samples });
          const db = new DatabaseSync(file, { readOnly: true });
          let after;
          try { after = archiveCount(db); } finally { db.close(); }
          const writtenRows = results.reduce((n, r) => n + r.writtenRows, 0);
          assert.equal(after, fixture.archiveRows + writtenRows, 'Unexpected archive count after child exits');
          const errors = {};
          for (const r of results) for (const [key, n] of Object.entries(r.errors)) errors[key] = (errors[key] ?? 0) + n;
          if (Object.keys(errors).length) process.exitCode = 1;
          info.phases.push({
            processes, mode, writtenRows, errors,
            maxSampledWalBytes: Math.max(...results.map(r=>r.maxSampledWalBytes)),
            latency: Object.fromEntries(metricNames.map(key => [key, summarize(results.flatMap(r => r.out[key]))])),
          });
        } finally {
          rmSync(dir, { recursive: true, maxRetries: 3 });
        }
      }
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(run, { recursive: true, maxRetries: 3 });
  }
}

if (process.argv[2] === '--worker' && process.send) {
  process.once('message', async spec => {
    await startAt(spec.target);
    const result = exercise(resolve('fixture.sqlite'), spec);
    process.send({ result }, error => {
      if (error) throw error;
      process.disconnect();
    });
  });
  process.send('ready');
} else {
  await main();
}
