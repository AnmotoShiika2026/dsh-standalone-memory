import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import vault from '../modules/privacy/private-vault.cjs';

const { savePrivateMemory } = vault;
const dirname = 'private-memory-v1';
const synthetic = { workspaceId: 'synthetic-workspace-private', sessionId: 'synthetic-session-private', text: 'synthetic 私密示例 🐋\n  exact text  ' };
function fixture(t) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-private-test-'));
  t.after(() => fs.rmSync(profileDir, { recursive: true, force: true }));
  return { ...synthetic, profileDir };
}
function load(request, id) {
  const dir = path.join(request.profileDir, dirname);
  return JSON.parse(fs.readFileSync(path.join(dir, `${id}.enc`), 'utf8'));
}
function decrypt(envelope, id, key) {
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.nonce,'base64'));
  cipher.setAAD(Buffer.from('dsh-standalone-memory/private-memory/v1/' + id));
  cipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(envelope.ciphertext, 'base64')), cipher.final()]));
}

test('unique authenticated records: no plaintext metadata and exact scope and content', async t => {
  const request = fixture(t), other = fixture(t);
  const keys = new Map();
  const protectKey = key => {
    const wrapped = crypto.randomBytes(64);
    keys.set(wrapped.toString('base64'), Buffer.from(key));
    return wrapped;
  };
  const results = await Promise.all([savePrivateMemory(request, { protectKey }), savePrivateMemory(request, { protectKey }), savePrivateMemory(other, { protectKey })]);
  assert.ok(results.every(r => r.saved === true));
  assert.equal(new Set(results.map(r => r.id)).size, 3);
  assert.equal(fs.readdirSync(path.join(request.profileDir, dirname)).length, 2);
  assert.equal(fs.readdirSync(path.join(other.profileDir, dirname)).length, 1);
  for (const [i, r] of results.entries()) {
    const scope = i === 2 ? other : request;
    const e = load(scope, r.id);
    assert.deepEqual(Object.keys(e).sort(), ['ciphertext', 'nonce', 'protectedKey', 'tag', 'version']);
    const serialized = JSON.stringify(e);
    const key = keys.get(e.protectedKey);
    for (const value of [scope.workspaceId, scope.sessionId, scope.text, scope.profileDir, key.toString('base64')]) assert.ok(!serialized.includes(value));
    const payload = decrypt(e, r.id, key);
    assert.deepEqual(payload, { version: 1, id: r.id, profile: fs.realpathSync.native(scope.profileDir), workspaceId: scope.workspaceId, sessionId: scope.sessionId, savedAt: payload.savedAt, text: scope.text });
    assert.ok(Number.isFinite(Date.parse(payload.savedAt)));
    assert.throws(() => decrypt(e, crypto.randomUUID(), key));
    const modified = Buffer.from(e.ciphertext,'base64'); modified[0] ^= 1;
    assert.throws(() => decrypt({ ...e, ciphertext: modified.toString('base64') }, r.id, key));
  }
});

test('fail closed on invalid input or protector failure without touching disk', async t => {
  const request = fixture(t);
  const base = path.join(request.profileDir, dirname);
  for (const patch of [{ workspaceId: '' }, { sessionId: undefined }, { profileDir: 'relative' }, { text: '' }, { text: '\ud800' }]) {
    assert.deepEqual(await savePrivateMemory({ ...request, ...patch }, { protectKey() { assert.fail('protector must not be called'); } }), { saved: false, reason: 'invalid_input' });
  }
  for (const protectKey of [() => { throw new Error('private error must not escape'); }, () => Buffer.alloc(5), key => key, () => 'not bytes']) {
    assert.deepEqual(await savePrivateMemory(request, { protectKey }), { saved: false, reason: 'protection_failed' });
    assert.equal(fs.existsSync(base), false);
  }
  if (process.platform !== 'win32') assert.deepEqual(await savePrivateMemory(request), { saved: false, reason: 'unsupported_platform' });
});

test('invalid vault directory does not write outside profile', async t => {
  const request = fixture(t);
  const other = fixture(t);
  fs.symlinkSync(other.profileDir, path.join(request.profileDir, dirname), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await savePrivateMemory(request, { protectKey: () => crypto.randomBytes(64) }), { saved: false, reason: 'storage_unavailable' });
  assert.deepEqual(fs.readdirSync(other.profileDir), []);
});

test('Windows CurrentUser DPAPI round trip of synthetic record', { skip: process.platform !== 'win32' }, async t => {
  const request = fixture(t);
  const result = await savePrivateMemory(request);
  assert.equal(result.saved, true, `DPAPI save failed: ${result.reason}`);
  const e = load(request, result.id);
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $blob=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $key=[Security.Cryptography.ProtectedData]::Unprotect($blob,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($key))";
  const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const decoded = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { input: e.protectedKey, timeout: 15000, encoding: 'utf8', windowsHide: true });
  assert.equal(decoded.status, 0);
  const key = Buffer.from(decoded.stdout.trim(), 'base64');
  try { assert.equal(key.length, 32); assert.equal(decrypt(e, result.id, key).text, request.text); } finally { key.fill(0); }
});
