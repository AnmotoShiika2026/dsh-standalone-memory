import { createPrivateKey, createPublicKey, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { attest, packageName, verifyProof } from './provenance.mjs';

const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trimEnd();

function requireCommittedInputs(commit, files, snapshot) {
  const entries = git('ls-tree', '-r', '-z', commit).split('\0');
  const blobs = new Map();
  for (const line of entries) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t([^\0]+)$/.exec(line);
    if (match) blobs.set(match[2], match[1]);
  }
  if (!files.some(f => f.path === 'package.json')) throw new Error('Missing manifest');
  for (const {path} of files) {
    if (!blobs.has(path)) throw new Error('Untracked release input');
    const bytes = readFileSync(join(snapshot, path));
    const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if (blob !== blobs.get(path)) throw new Error('Release input differs from commit');
  }
}

function checkSource(expected, bytes) {
  const {version, commit} = expected;
  const tag = `refs/tags/v${version}^{commit}`;
  if (git('rev-parse', '--show-prefix') || git('rev-parse', 'HEAD') !== commit ||
      git('rev-parse', '--verify', '--end-of-options', tag) !== commit ||
      git('status', '--porcelain', '--untracked-files=all')) throw new Error('Expected clean tagged checkout');
  // Rebuild from the pinned tree, not from ignored or generated working files.
  if (git('ls-tree', '-r', commit).split('\n').some(row => !/^100(?:644|755) blob /.test(row))) {
    throw new Error('Only ordinary files are allowed in release sources');
  }
  const output = mkdtempSync(join(process.cwd(), '.proof-pack-'));
  try {
    const snapshot = mkdtempSync(join(output, 'source-'));
    const archive = execFileSync('git', ['--no-replace-objects', 'archive', '--format=tar', commit], {maxBuffer: 128 * 1024 * 1024});
    execFileSync('tar', ['-xf', '-', '-C', snapshot], {input: archive, stdio: ['pipe', 'ignore', 'pipe']});
    const manifest = JSON.parse(readFileSync(join(snapshot, 'package.json'), 'utf8'));
    if (manifest.name !== packageName || manifest.version !== version ||
        manifest.repository?.url !== 'git+https://github.com/AnmotoShiika2026/dsh-standalone-memory.git') {
      throw new Error('Unexpected package identity');
    }
    const command = 'npm pack --offline --ignore-scripts --json';
    // Fixed command for the Windows npm shim. Never interpolate user arguments.
    const report = execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'npm',
      process.platform === 'win32' ? ['/d', '/c', command] : command.split(' ').slice(1), {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, cwd: snapshot,
        env: {...process.env, npm_config_pack_destination: output, npm_config_update_notifier: 'false'},
      });
    const name = `${packageName}-${version}.tgz`;
    const parsed = JSON.parse(report);
    const results = Array.isArray(parsed) ? parsed :
      (Object.keys(parsed).length === 1 && Object.hasOwn(parsed, packageName) ? [parsed[packageName]] : []);
    if (results.length !== 1 || results[0].filename !== name || !readFileSync(join(output, name)).equals(bytes)) {
      throw new Error('Rebuilt package differs');
    }
    requireCommittedInputs(commit, results[0].files, snapshot);
  } finally {
    rmSync(output, {recursive: true, force: true});
  }
}

function main(args) {
  const [mode, file, version, commit, keyId, keyFile] = args;
  if (!((mode === 'sign' && args.length === 5) || (mode === 'verify' && args.length === 6)) ||
      !/^(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}$/.test(version) ||
      !/^[0-9a-f]{40}$/.test(commit) || !/^[0-9a-f]{64}$/.test(keyId) ||
      basename(file) !== `${packageName}-${version}.tgz`) throw new Error('Invalid release arguments');
  const expected = {version, commit, keyId};
  const bytes = readFileSync(file);
  const sidecar = resolve(file + '.proof.json');
  if (mode === 'sign') {
    checkSource(expected, bytes);
    const secret = readFileSync(0);
    try {
      const proof = attest(bytes, expected, createPrivateKey(secret));
      writeFileSync(sidecar, proof, {flag: 'wx'});
    } finally { secret.fill(0); }
    console.log('Signed release sidecar');
    return;
  }
  const key = createPublicKey(readFileSync(keyFile));
  const subject = verifyProof(bytes, expected, key, readFileSync(sidecar, 'utf8'));
  console.log('Verified SHA-256: ' + subject.sha256);
}

try {
  main(process.argv.slice(2));
} catch {
  console.error('Release check failed. Stop; verify arguments, artifact, source and pinned signer.');
  process.exitCode = 1;
}
