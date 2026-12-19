'use strict';

// Explicit private saves only. The caller must authenticate the current owner,
// confirmation, and scope; this module is deliberately not a recall/index API.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const DIRECTORY = 'private-memory-v1';
const AAD_PREFIX = 'dsh-standalone-memory/private-memory/v1/';
const DPAPI_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$key=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
  'try {',
  '  if ($key.Length -ne 32) { throw "Invalid key length" }',
  '  $blob=[Security.Cryptography.ProtectedData]::Protect($key,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '  [Console]::Out.Write([Convert]::ToBase64String($blob))',
  '} finally { [Array]::Clear($key,0,$key.Length) }',
].join('\n');

function protectWindowsKey(key) {
  if (process.platform !== 'win32') throw new Error('DPAPI unavailable');
  const root = process.env.SystemRoot;
  if (!root || !path.isAbsolute(root)) throw new Error('DPAPI unavailable');
  const executable = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Fixed script only in argv; the key travels over the child's stdin. No
  // secret text, key, scope or user-controlled script is passed through argv/env.
  const input = Buffer.alloc(44);
  input.write(key.toString('base64'), 'ascii');
  try {
    const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', DPAPI_SCRIPT], {
      input, windowsHide: true, timeout: 15000, maxBuffer: 65536, encoding: 'utf8',
    });
    if (result.error || result.status !== 0 || result.stderr || typeof result.stdout !== 'string') throw new Error('DPAPI failed');
    const encoded = result.stdout.trim();
    const blob = Buffer.from(encoded, 'base64');
    if (blob.length < 32 || blob.toString('base64') !== encoded) throw new Error('DPAPI returned invalid data');
    return blob;
  } finally {
    input.fill(0);
  }
}

function validString(value, limit) {
  return typeof value === 'string' && value.length <= limit && !!value.trim() && value.isWellFormed();
}

/**
 * Save one immutable encrypted record. `options.protectKey` is an internal test
 * seam only, never a tool argument or runtime configuration. Production has
 * exactly one protector: Windows CurrentUser DPAPI, with no fallback.
 * Returns only a random receipt ID or a fixed, non-sensitive failure code.
 */
async function savePrivateMemory(request, options = {}) {
  const { profileDir, workspaceId, sessionId, text } = request ?? {};
  if (!validString(profileDir, 32768) || !path.isAbsolute(profileDir) ||
      !validString(workspaceId, 32768) || !validString(sessionId, 512) || !validString(text, 16000)) {
    return { saved: false, reason: 'invalid_input' };
  }
  if (!options.protectKey && process.platform !== 'win32') return { saved: false, reason: 'unsupported_platform' };
  let profile;
  try {
    profile = fs.realpathSync.native(profileDir);
    if (!fs.statSync(profile).isDirectory()) throw new Error('Invalid profile directory');
  } catch {
    return { saved: false, reason: 'storage_unavailable' };
  }
  const id = crypto.randomUUID();
  const key = crypto.randomBytes(32);
  let payload, envelope;
  try {
    let wrapped;
    try {
      wrapped = (options.protectKey ?? protectWindowsKey)(key);
      if (!Buffer.isBuffer(wrapped) || wrapped.length < 32 || wrapped.length > 49152 || wrapped.equals(key)) throw new Error('Invalid protected key');
    } catch {
      return { saved: false, reason: 'protection_failed' };
    }
    // Scope, date and text are inside the encrypted, authenticated payload;
    // the UUID is also authenticated as AAD so renaming swaps cannot succeed.
    payload = Buffer.from(JSON.stringify({ version: 1, id, profile, workspaceId, sessionId, savedAt: new Date().toISOString(), text }), 'utf8');
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(AAD_PREFIX + id, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
    envelope = JSON.stringify({ version: 1, protectedKey: wrapped.toString('base64'), nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
  } catch {
    return { saved: false, reason: 'encryption_failed' };
  } finally {
    key.fill(0);
    payload?.fill(0);
  }
  let fd, target, created = false;
  try {
    const directory = path.join(profile, DIRECTORY);
    try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    // Do not follow a pre-existing vault symlink/junction outside this profile.
    if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync.native(directory) !== directory) throw new Error('Invalid vault directory');
    target = path.join(directory, `${id}.enc`);
    fd = fs.openSync(target, 'wx', 0o600);
    created = true;
    fs.writeFileSync(fd, envelope, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    return { saved: true, id };
  } catch {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* best effort */ } }
    if (created) { try { fs.unlinkSync(target); } catch { /* partial ciphertext only */ } }
    return { saved: false, reason: 'storage_unavailable' };
  }
}

module.exports = { savePrivateMemory };
