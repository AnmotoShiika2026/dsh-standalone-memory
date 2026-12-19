// Offline owner maintenance. Never imported by a host plugin or model tool.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import * as sqlite from 'node:sqlite';
import { classifyWorkspace } from '../modules/storage/workspace-format.cjs';
import { MAX_BYTES, verifySnapshotFormat, withSnapshot } from '../modules/storage/storage-inventory.mjs';
import { rehearseRevision } from './workspace-revision.mjs';

const result = status => ({ status, recall: false });
const sidecars = ['-wal', '-shm', '-journal'];

// Require a trusted, stable, local directory tree. Not a sandbox against a
// concurrent filesystem adversary. Reject aliases before handing paths to SQLite.
function localPath(file, directory = false) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !file.isWellFormed() ||
      file.includes('\0') || file.startsWith('//') || path.resolve(file) !== file) return false;
  if (process.platform === 'win32' && (!/^[a-z]:/i.test(file) || file.slice(2).includes(':'))) return false;
  const chain = [];
  for (let p = file; ; p = path.dirname(p)) {
    chain.push(p);
    if (p === path.dirname(p)) break;
  }
  for (const p of chain.reverse()) {
    const info = fs.lstatSync(p);
    if (p === file && !directory) {
      if (!info.isFile() || info.nlink !== 1) return false;
    } else if (!info.isDirectory()) return false;
  }
  return true;
}

export function verifyWorkspaceSnapshot(file, sha256) {
  try {
    if (!localPath(file)) return result('invalid-path');
    return result(verifySnapshotFormat(file, sha256).status);
  } catch { return result('unavailable'); }
}

export function rehearseWorkspaceSnapshot(file, sha256) {
  try {
    if (!localPath(file)) return result('invalid-path');
    return result(withSnapshot(file, sha256, db => rehearseRevision(db, sha256)).status);
  } catch { return result('unavailable'); }
}

function boundedWorkspace(db) {
  if (classifyWorkspace(db).state !== 'current') return false;
  const size = db.prepare('PRAGMA page_size').get().page_size * db.prepare('PRAGMA page_count').get().page_count;
  return Number.isSafeInteger(size) && size > 0 && size <= MAX_BYTES;
}

// BEGIN IMMEDIATE excludes other writers for the whole backup. SQLite backup
// must read through a separate connection (not one holding a write transaction).
async function copyWorkspace(source, staging) {
  const lock = new sqlite.DatabaseSync(source, { allowExtension: false });
  try {
    lock.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    const reader = new sqlite.DatabaseSync(source, { readOnly: true, allowExtension: false });
    try {
      reader.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
      if (!boundedWorkspace(reader)) return false;
      await sqlite.backup(reader, staging);
      return true;
    } finally { reader.close(); }
  } finally {
    try { if (lock.isTransaction) lock.exec('ROLLBACK'); } finally { lock.close(); }
  }
}

function seal(staging) {
  const copy = new sqlite.DatabaseSync(staging, { allowExtension: false });
  try {
    copy.exec('PRAGMA trusted_schema=OFF');
    if (copy.prepare('PRAGMA main.journal_mode=DELETE').get()?.journal_mode !== 'delete') return;
  } finally { copy.close(); }
  const fd = fs.openSync(staging, 'r+');
  let bytes;
  try {
    fs.fsyncSync(fd);
    if (fs.fstatSync(fd).size > MAX_BYTES) return;
    bytes = fs.readFileSync(fd);
    return createHash('sha256').update(bytes).digest('hex');
  } finally { bytes?.fill(0); fs.closeSync(fd); }
}

// On failure remove only our known scratch files, never existing user files.
function discard(folder, staging) {
  for (const suffix of ['', ...sidecars]) {
    try { fs.unlinkSync(staging + suffix); }
    catch (error) { if (error?.code !== 'ENOENT') return false; }
  }
  try { fs.rmdirSync(folder); return true; } catch { return false; }
}

export async function backupWorkspace(source, outputParent) {
  if (typeof sqlite.backup !== 'function' || typeof sqlite.DatabaseSync.prototype.deserialize !== 'function') {
    return result('runtime-unavailable');
  }
  let folder, staging;
  let failure = 'unavailable';
  try {
    if (!localPath(source) || !localPath(outputParent, true)) return result('invalid-path');
    let logged = false;
    for (const suffix of sidecars) {
      const file = source + suffix;
      if (!fs.lstatSync(file, { throwIfNoEntry: false })) continue;
      if (suffix === '-journal' || !localPath(file)) return result('unsafe-sidecar');
      logged = true;
    }
    // Offline, stable, sidecar-free inputs only: a negative filter to avoid
    // creating WAL/SHM when rejecting an unsupported database. Never use this
    // view for backup: immutable ignores WAL. Always recheck under the lock.
    const probe = logged ? source : pathToFileURL(source).href + '?immutable=1';
    const preflight = new sqlite.DatabaseSync(probe, { readOnly: true, allowExtension: false });
    try {
      preflight.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
      if (!boundedWorkspace(preflight)) return result('unsupported-source');
      if (preflight.prepare('PRAGMA main.integrity_check(1)').get()?.integrity_check !== 'ok') {
        return result('integrity-failed');
      }
    } finally { preflight.close(); }
    folder = fs.mkdtempSync(path.join(outputParent, 'workspace-backup-'));
    if (fs.readdirSync(folder).length) return result('cleanup-required');
    const scratch = path.join(folder, 'incomplete');
    const fd = fs.openSync(scratch, 'wx', 0o600);
    staging = scratch;
    fs.closeSync(fd);
    if (await copyWorkspace(source, staging)) {
      const sha256 = seal(staging);
      if (sha256 && verifyWorkspaceSnapshot(staging, sha256).status === 'verified') {
        const file = path.join(folder, 'workspace.sqlite');
        if (fs.readdirSync(folder).length !== 1) throw new Error('output-conflict');
        fs.renameSync(staging, file);
        return { ...result('snapshot'), file, sha256 };
      }
      failure = 'verification-failed';
    } else failure = 'unsupported-source';
  } catch (error) {
    if (error?.errcode === 5 || error?.errcode === 6) failure = 'busy';
  }
  return result(folder && (!staging || !discard(folder, staging)) ? 'cleanup-required' : failure);
}
