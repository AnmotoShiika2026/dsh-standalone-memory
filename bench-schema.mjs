import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import core from './core.cjs';
import archive from './modules/archive/archive-store.cjs';
import iso from './modules/storage/session-isolation.cjs';

// Capture a fixed subset of actual idempotent DDL. This does not implement a
// Store fast path or measure an equivalent replacement for Store creation.
const stable = [];
const capture = { function() {}, exec(sql) { stable.push(sql); }, prepare() { return { get() {} }; } };
iso.install(capture);
new archive.ArchiveStore(capture, 'synthetic');
const dir = mkdtempSync(path.join(os.tmpdir(), 'stm-schema-bench-'));
const file = path.join(dir, 'synthetic.sqlite');
const workspace = path.join(dir, 'workspace');
const n = 101;
const all = { store: [], nativeOpen: [], stableDdl: [], versionAndSchemaProbe: [] };
function time(fn, bucket) {
  const start = performance.now();
  try { return fn(); } finally { bucket.push(performance.now() - start); }
}
function stats(xs) {
  const ys = xs.slice(1).sort((a, b) => a - b);
  return Object.fromEntries([['p50', 0.50], ['p95', 0.95]].map(([k, p]) => [k, +ys[Math.ceil(ys.length * p) - 1].toFixed(4)]));
}
try {
  new core.Store(file, workspace).close();
  for (let i = 0; i < n; i++) {
    time(() => new core.Store(file, workspace).close(), all.store);
    const db = time(() => new DatabaseSync(file), all.nativeOpen);
    try {
      const replay = () => time(() => { for (const sql of stable) db.exec(sql); }, all.stableDdl);
      const probe = () => time(() => {
        db.prepare('PRAGMA user_version').get();
        db.prepare("SELECT name,type,sql FROM main.sqlite_schema WHERE name IN ('archive','archive_turn','archive_model_hold_clean','isolated_session_v1')").all();
      }, all.versionAndSchemaProbe);
      if (i % 2) { replay(); probe(); } else { probe(); replay(); }
    } finally { db.close(); }
  }
  console.log(JSON.stringify({node:process.version, sqlite:process.versions.sqlite,
    platform:process.platform, samples:n-1, units:'ms', mode:'fresh connections, OS cache not dropped, initialized empty fixture',
    results:Object.fromEntries(Object.entries(all).map(([k,xs])=>[k,stats(xs)]))}, null, 2));
} finally { rmSync(dir, {recursive:true, force:true}); }
