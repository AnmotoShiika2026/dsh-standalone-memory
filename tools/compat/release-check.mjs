import {createHash} from 'node:crypto';
import {fstatSync, lstatSync, openSync, readSync, closeSync} from 'node:fs';
import {basename} from 'node:path';

export const releaseScope = Object.freeze({dsh:'0.3.0-rc.4', node:'24.22.3', platform:'win32', arch:'x64'});
const required = Object.freeze({
  install:'pass', activation:'pass', nativeSource:'pass', persistence:'pass', refusal:'pass',
  withdrawal:'pass', isolation:'pass', settings:'pass', reinstall:'pass', integrity:'pass',
  management:'protected', browserUI:'unverified', liveModel:'unverified',
});

// Pin only the receipt independently approved against the final commit and real RC4 run.
const approvedReceiptSha256 = null;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = (s, n) => typeof s === 'string' && s.length === n && /^[a-f0-9]+$/u.test(s);
const date = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s;
const same = (object, expected) => !!object && !Array.isArray(object) &&
  Object.keys(object).length === Object.keys(expected).length &&
  Object.entries(expected).every(([key, value]) => object[key] === value);

function file(path, limit, consume) {
  if (!lstatSync(path).isFile()) throw Error('Expected regular file');
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size <= 0 || stat.size > limit) throw Error('Invalid file size');
    const buffer = Buffer.alloc(Math.min(stat.size, 65536));
    let count = 0;
    for (let n; (n = readSync(fd, buffer));) {
      count += n;
      if (count > stat.size) throw Error('File grew during read');
      consume(buffer.subarray(0, n));
    }
    if (count !== stat.size) throw Error('Incomplete file');
    return count;
  } finally { closeSync(fd); }
}

export function readReceipt(path) {
  const chunks = [];
  file(path, 8192, bytes => chunks.push(Buffer.from(bytes)));
  return Buffer.concat(chunks);
}

export function identifyPackage(path, expected) {
  if (basename(path) !== expected.name) return null;
  const hash = createHash('sha256');
  const bytes = file(path, expected.bytes, chunk => hash.update(chunk));
  return {name:basename(path), bytes, sha256:hash.digest('hex')};
}

export function evaluateRelease({report, target, receipt, commit, identify}) {
  const result = (status, extra = {}) => ({scope:releaseScope, status, ...extra});
  if (report.reviewRequired) return result('index_review_required');
  if (target?.declared !== true || target.hostNode !== true) return result('target_unavailable');
  if (!receipt) return result('evidence_missing');
  let evidence;
  try { evidence = JSON.parse(new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(receipt)); }
  catch { return result('invalid_evidence'); }
  const a = evidence?.artifact;
  if (!evidence || evidence.schema !== 1 || evidence.kind !== 'isolated-host' ||
      evidence.plugin !== report.plugin || evidence.range !== report.range || !hex(evidence.commit,40) ||
      !date(evidence.observed) ||
      !same(evidence.environment, releaseScope) || !same(evidence.checks, required) ||
      a?.name !== `dsh-standalone-memory-${report.plugin}.tgz` || !hex(a.sha256,64) ||
      !Number.isSafeInteger(a.bytes) || a.bytes <= 0 || a.bytes > 64 * 1024 * 1024 ||
      !same(a, {name:a.name, bytes:a.bytes, sha256:a.sha256}) ||
      !same(evidence,{schema:1,kind:'isolated-host',plugin:report.plugin,range:report.range,
        commit:evidence.commit,observed:evidence.observed,environment:evidence.environment,checks:evidence.checks,artifact:a})) {
    return result('invalid_evidence');
  }
  if (sha256(receipt) !== approvedReceiptSha256) return result('evidence_not_reviewed');
  if (evidence.commit !== commit) return result('commit_mismatch');
  try {
    if (!same(identify(a),a)) return result('artifact_mismatch');
  } catch { return result('artifact_unreadable'); }
  return result('verified', {commit:evidence.commit, observed:evidence.observed, artifact:a, management:'protected'});
}
