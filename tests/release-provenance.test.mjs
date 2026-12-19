import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attest, fingerprint, verifyProof } from '../tools/release/provenance.mjs';

const cli = fileURLToPath(new URL('../tools/release/cli.mjs', import.meta.url));
const {publicKey, privateKey} = generateKeyPairSync('ed25519');
const expected = {version: '1.2.3', commit: 'a'.repeat(40), keyId: fingerprint(publicKey)};
const bytes = Buffer.from('synthetic tarball');
const proof = attest(bytes, expected, privateKey);
test('maintainer proof binds package, digest and release identity', () => {
  const subject = verifyProof(bytes, expected, publicKey, proof);
  assert.equal(subject.name, 'dsh-standalone-memory-1.2.3.tgz');
  assert.equal(subject.bytes, bytes.length);
  assert.throws(() => verifyProof(Buffer.from('synthetic Tarball'), expected, publicKey, proof));
});
test('reject substituted keys, missing pins, replay and wrong algorithms', () => {
  const other = generateKeyPairSync('ed25519');
  assert.throws(() => verifyProof(bytes, expected, other.publicKey, proof));
  assert.throws(() => attest(bytes, expected, other.privateKey));
  assert.throws(() => fingerprint(generateKeyPairSync('ed448').publicKey));
  for (const override of [{keyId: null}, {version: '1.2.4'}, {commit: 'b'.repeat(40)}, {version: '1.2.3-alpha'}]) {
    assert.throws(() => verifyProof(bytes, {...expected, ...override}, publicKey, proof));
  }
});
for (const item of ['signer', 'source', 'commit', 'ref', 'build', 'name', 'signature', 'unknown']) {
  test(`reject modified ${item}`, () => {
    const envelope = JSON.parse(proof);
    const p = envelope.payload;
    if (item === 'signer') p.signer.algorithm = 'untrusted';
    if (item === 'source') p.source.repository += '-fork';
    if (item === 'commit') p.source.commit = 'b'.repeat(40);
    if (item === 'ref') p.source.ref = 'refs/heads/main';
    if (item === 'build') p.build.command = 'other';
    if (item === 'name') p.subject.name = 'other.tgz';
    if (item === 'unknown') p.extra = 'unverified';
    if (item === 'signature') envelope.signature = Buffer.alloc(64).toString('base64');
    assert.throws(() => verifyProof(bytes, expected, publicKey, JSON.stringify(envelope) + '\n'));
  });
}
test('reject duplicate fields and incomplete proof', () => {
  for (const invalid of ['', proof.trim(), proof.replace('{', '{"signature":"x",'), '{}', proof.repeat(10)]) {
    assert.throws(() => verifyProof(bytes, expected, publicKey, invalid));
  }
});

test('verify CLI reads only the sidecar, artifact and independently pinned key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'proof-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'dsh-standalone-memory-1.2.3.tgz');
  const pub = join(dir, 'public.pem');
  writeFileSync(pub, publicKey.export({type: 'spki', format: 'pem'}));
  writeFileSync(file, bytes);
  const verify = () => spawnSync(process.execPath, [cli, 'verify', file, expected.version, expected.commit, expected.keyId, pub], {cwd: dir, encoding: 'utf8'});
  assert.equal(verify().status, 1);
  writeFileSync(file + '.proof.json', proof);
  const result = verify();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(JSON.parse(proof).payload.subject.sha256));
  writeFileSync(file, 'altered');
  assert.equal(verify().status, 1);
});

test('sign only a clean tagged source and its exact offline rebuild', t => {
  const base = mkdtempSync(join(tmpdir(), 'release-test-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const cwd = join(base, 'fixture');
  mkdirSync(cwd);
  const env = {...process.env, GIT_CONFIG_GLOBAL: join(base, 'empty-config'), GIT_CONFIG_NOSYSTEM: '1',
    npm_config_cache: join(base, 'cache'), npm_config_pack_destination: base, npm_config_userconfig: join(base, 'empty-npmrc')};
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY']) delete env[key];
  const options = {cwd, env, encoding: 'utf8'};
  const git = (...args) => execFileSync('git', args, options).trim();
  git('init', '-q', '--template=');
  writeFileSync(join(cwd, '.gitattributes'), '* text eol=lf\n');
  writeFileSync(join(cwd, '.gitignore'), 'ignored.js\n');
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({name: 'dsh-standalone-memory', version: expected.version,
    repository: {type: 'git', url: 'git+https://github.com/AnmotoShiika2026/dsh-standalone-memory.git'},
    files: ['*.js']}) + '\n');
  writeFileSync(join(cwd, 'index.js'), 'module.exports = 1;\n');
  git('add', '--', '.gitattributes', '.gitignore', 'package.json', 'index.js');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'synthetic source');
  const commit = git('rev-parse', 'HEAD');
  const file = join(base, 'dsh-standalone-memory-1.2.3.tgz');
  const pack = () => execSync('npm pack --offline --ignore-scripts --json', options);
  pack();
  const clean = readFileSync(file);
  const input = privateKey.export({type: 'pkcs8', format: 'pem'});
  const sign = () => spawnSync(process.execPath, [cli, 'sign', file, expected.version, commit, expected.keyId], {...options, input});
  assert.equal(sign().status, 1, 'absent tag');
  git('tag', 'v1.2.3');
  writeFileSync(join(cwd, 'index.js'), 'changed');
  assert.equal(sign().status, 1, 'dirty tree');
  writeFileSync(join(cwd, 'index.js'), 'module.exports = 1;\n');
  writeFileSync(join(cwd, 'ignored.js'), 'untracked input');
  pack();
  assert.notDeepEqual(readFileSync(file), clean);
  assert.equal(sign().status, 1, 'untracked input in submitted artifact');
  writeFileSync(file, clean);
  const result = sign();
  assert.equal(result.status, 0, result.stderr);
  const sidecar = readFileSync(file + '.proof.json', 'utf8');
  verifyProof(clean, {...expected, commit}, publicKey, sidecar);
  assert.equal(sign().status, 1, 'never overwrite a sidecar');
});
