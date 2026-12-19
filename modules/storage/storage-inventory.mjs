// Offline owner maintenance only. Never register as a model tool or UI RPC.
import fs from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readStorageCounts } from './storage-counts.mjs';
import { classifyWorkspace } from './workspace-format.cjs';

export const MAX_BYTES = 64 * 1024 * 1024;
const MAGIC = Buffer.from('SQLite format 3\0');
const unavailable = status => ({ status });

// The owner supplies a previously verified SHA-256 of a self-contained,
// checkpointed export in DELETE journal mode, not a live workspace DB.
// SQLite sees only a private memory copy of the exact bytes we validated.
export function inventorySnapshot(file, sha256, scope, preview) {
  return withSnapshot(file, sha256, db => {
    const stats = readStorageCounts(db, scope, preview);
    // Never return file length: one physical workspace file can contain private domains.
    return { status: 'snapshot', stats };
  });
}

// Offline structural verification only. No path to attach or promote these bytes.
export function verifySnapshotFormat(file, sha256) {
  return withSnapshot(file, sha256, db => {
    const report = classifyWorkspace(db);
    if (report.state !== 'current') return unavailable('unsupported-format');
    if (db.prepare('PRAGMA main.integrity_check(1)').get()?.integrity_check !== 'ok' ||
        db.prepare('PRAGMA main.foreign_key_check').get()) return unavailable('integrity-failed');
    return { status: 'verified' };
  });
}

// Synchronous offline maintenance only. The private copy is closed before return.
export function withSnapshot(file, sha256, inspect) {
  if (typeof file !== 'string' || !file || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) return unavailable('invalid-request');
  if (typeof DatabaseSync.prototype.deserialize !== 'function') return unavailable('runtime-unavailable');
  let fd, db, bytes;
  try {
    const meta = fs.lstatSync(file);
    if (!meta.isFile()) return unavailable('not-a-file');
    if (meta.size > MAX_BYTES) return unavailable('too-large');
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.lstatSync(file + suffix); return unavailable('sidecar-present'); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
    }
    fd = fs.openSync(file, 'r');
    const open = fs.fstatSync(fd);
    if (!open.isFile() || meta.dev !== open.dev || meta.ino !== open.ino || open.size !== meta.size) return unavailable('source-changed');
    if (open.size < 100) return unavailable('invalid-snapshot');
    bytes = Buffer.alloc(open.size);
    for (let pos = 0; pos < bytes.length;) {
      const got = fs.readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (!got) return unavailable('source-changed');
      pos += got;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, bytes.length)) return unavailable('source-changed');
    if (!timingSafeEqual(createHash('sha256').update(bytes).digest(), Buffer.from(sha256, 'hex'))) return unavailable('digest-mismatch');
    if (!bytes.subarray(0, 16).equals(MAGIC) || bytes[18] !== 1 || bytes[19] !== 1) return unavailable('invalid-snapshot');
    const pageSize = bytes.readUInt16BE(16) === 1 ? 65536 : bytes.readUInt16BE(16);
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0 ||
        bytes.readUInt32BE(24) !== bytes.readUInt32BE(92) || bytes.readUInt32BE(28) * pageSize !== bytes.length) return unavailable('invalid-snapshot');
    db = new DatabaseSync(':memory:', { allowExtension: false });
    db.deserialize(bytes);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    return inspect(db);
  } catch (error) {
    if (fd === undefined && error?.code === 'ENOENT') return unavailable('not-found');
    return unavailable('unavailable');
  } finally {
    try { db?.close(); } catch { /* no persistent handles */ }
    try { if (fd !== undefined) fs.closeSync(fd); } catch { /* read-only handle */ }
    bytes?.fill(0);
  }
}
