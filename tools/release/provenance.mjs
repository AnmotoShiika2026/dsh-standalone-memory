import { createHash, createPublicKey, sign, verify } from 'node:crypto';

export const packageName = 'dsh-standalone-memory';
const repository = 'https://github.com/AnmotoShiika2026/dsh-standalone-memory';
const domain = Buffer.from('dsh-standalone-memory:release-v1\0');

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function requireValid(value, message) {
  if (!value) throw new Error(message);
}

export function fingerprint(publicKey) {
  requireValid(publicKey?.type === 'public' && publicKey.asymmetricKeyType === 'ed25519', 'Expected an Ed25519 public key');
  return digest(publicKey.export({type: 'spki', format: 'der'}));
}

function statement(artifact, expected, publicKey) {
  const {version, commit, keyId} = expected;
  const component = /^(?:0|[1-9][0-9]{0,8})$/;
  requireValid(typeof version === 'string' && version.split('.').length === 3 &&
    version.split('.').every(n => component.test(n)), 'Invalid stable version');
  requireValid(typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit), 'Expected full source commit');
  requireValid(keyId === fingerprint(publicKey), 'Untrusted signing key');
  requireValid(Buffer.isBuffer(artifact) && artifact.length > 0, 'Empty artifact');
  return {
    format: 'maintainer-release/v1',
    package: packageName, version,
    source: {repository, commit, ref: `refs/tags/v${version}`},
    build: {command: 'npm pack --offline --ignore-scripts --json', kind: 'maintainer-repack'},
    subject: {name: `${packageName}-${version}.tgz`, bytes: artifact.length, sha256: digest(artifact)},
    signer: {algorithm: 'Ed25519', spkiSha256: keyId},
  };
}

function signedBytes(payload) {
  return Buffer.concat([domain, Buffer.from(JSON.stringify(payload))]);
}

// The CLI separately enforces tag, clean checkout and a byte-for-byte repack.
export function attest(artifact, expected, privateKey) {
  requireValid(privateKey?.type === 'private' && privateKey.asymmetricKeyType === 'ed25519', 'Expected an Ed25519 private key');
  const payload = statement(artifact, expected, createPublicKey(privateKey));
  const signature = sign(null, signedBytes(payload), privateKey).toString('base64');
  return JSON.stringify({payload, signature}) + '\n';
}

export function verifyProof(artifact, expected, publicKey, proof) {
  const payload = statement(artifact, expected, publicKey);
  requireValid(typeof proof === 'string' && proof.length <= 4096, 'Invalid release envelope');
  const {signature} = JSON.parse(proof);
  requireValid(typeof signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(signature), 'Invalid signature encoding');
  requireValid(proof === JSON.stringify({payload, signature}) + '\n', 'Release metadata or artifact mismatch');
  const sig = Buffer.from(signature, 'base64');
  requireValid(sig.toString('base64') === signature && verify(null, signedBytes(payload), publicKey, sig), 'Invalid release signature');
  return payload.subject;
}
