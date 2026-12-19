// Offline, reviewed subset only. No registry, plugin code or host is loaded.
import {createHash} from 'node:crypto';

const reviewed = 'b3c12668ac3bbc677d57959d2d47fea83e4f430f226f75808f7125ca701fce65';
const registry = 'https://registry.npmjs.org/@deepseek-ai%2fdsh/';
const range = '>=0.2.2-0 <0.3.0';

function check(condition) {
  if (!condition) throw Error('Invalid compatibility input');
}

function shape(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  check(Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key)));
}

// Published x.y.z or x.y.z-prerelease. Reject build aliases and unreviewed
// range syntax rather than silently treating this as a general SemVer library.
function parse(value) {
  check(typeof value === 'string' && value.length <= 128);
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
  check(m);
  const core = m.slice(1,4).map(Number);
  check(core.every(Number.isSafeInteger));
  const pre = m[4]?.split('.') ?? [];
  check(pre.every(id => !/^0\d+$/.test(id)));
  return {value,core,pre};
}

function compare(a,b) {
  for (let i=0;i<3;i++) if (a.core[i] !== b.core[i]) return a.core[i]-b.core[i];
  if (!a.pre.length || !b.pre.length) return b.pre.length-a.pre.length;
  for (let i=0;i<Math.min(a.pre.length,b.pre.length);i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx !== ny) return nx ? -1 : 1;
    if (nx && x.length !== y.length) return x.length-y.length;
    return x < y ? -1 : 1;
  }
  return a.pre.length-b.pre.length;
}

function inRange(v) {
  return compare(v,parse('0.2.2-0')) >= 0 && compare(v,parse('0.3.0')) < 0;
}

function hostNode(requirement,node) {
  switch (requirement) {
    case '>=24.9.0': return compare(node,parse('24.9.0')) >= 0;
    case '^24.22.3 || >=26.13.1':
      return (node.core[0] === 24 && compare(node,parse('24.22.3')) >= 0) || compare(node,parse('26.13.1')) >= 0;
    default: return null;
  }
}

export function releaseTarget(data, version, nodeVersion) {
  const row = data.metadata.find(entry => entry.version === version);
  if (!row || !data.versions.includes(version)) return null;
  return {declared:inRange(parse(version)), hostNode:hostNode(row.node,parse(nodeVersion))};
}

export function buildMatrix(data, manifest, nodeVersion) {
  check(manifest.name === 'dsh-standalone-memory' && manifest.engines.dsh === range && manifest.engines.node === '>=22.13.0');
  parse(manifest.version);
  const node = parse(nodeVersion);
  check(!node.pre.length);
  shape(data,['schema','package','observed','sources','tags','versions','metadata']);
  check(data.schema === 1 && data.package === '@deepseek-ai/dsh');
  check(typeof data.observed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.observed) &&
    new Date(data.observed).toISOString().slice(0,10) === data.observed);
  shape(data.sources,['tags','versions']);
  check(data.sources.tags === 'https://registry.npmjs.org/-/package/@deepseek-ai%2fdsh/dist-tags' && data.sources.versions === 'https://data.jsdelivr.com/v1/package/npm/@deepseek-ai/dsh');
  check(Array.isArray(data.versions) && data.versions.length > 0 && data.versions.length <= 4096);
  const ids = new Set(data.versions);
  check(ids.size === data.versions.length);
  const versions = Array.from(ids,parse).sort(compare);
  shape(data.tags,['alpha','latest','next']);
  check(Object.values(data.tags).every(v => ids.has(v)));
  const requirements = new Map();
  check(Array.isArray(data.metadata) && data.metadata.length <= ids.size);
  for (const row of data.metadata) {
    shape(row,['version','node','source']);
    check(ids.has(row.version) && !requirements.has(row.version) && row.source === registry+row.version);
    check(typeof row.node === 'string' && hostNode(row.node,node) !== null);
    requirements.set(row.version,row.node);
  }
  const normalized = {...data, versions:[...ids].sort()};
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  const track = (track,entry) => {
    const version = entry?.value ?? null;
    const required = requirements.get(version) ?? null;
    return {track, version, declared:entry ? inRange(entry) : null, requiredNode:required,
      hostNode:hostNode(required,node), artifact:null, installed:null, active:null,
      capabilities:'unverified', behavior:'unverified'};
  };
  return {schema:1, evidence:'offline-index', observed:data.observed, fingerprint,
    reviewRequired:fingerprint !== reviewed, plugin:manifest.version, range, node:nodeVersion,
    pluginNode:compare(node,parse('22.13.0')) >= 0, releaseReady:false, tracks:[
      track('minimum',versions.find(inRange)),
      track('stable',versions.findLast(v=>!v.pre.length)),
      track('prerelease',versions.findLast(v=>v.pre.length)),
    ]};
}

// Recommendations only. Never execute manifest text, input paths or tests.
const groups = {
  base: 'module-quality packed-runtime-closure modular-host-contract compat-review compat-versions compat-cli compat-pack compat-pack-faults compat-rehearsal'.split(' '),
  host: 'modular-runtime host-capability offline-diagnostics host-events host-adapter vector-panel health-console current-preference-host'.split(' '),
  storage: 'schema-gate storage-inventory workspace-snapshot-wal workspace-snapshot-negative workspace-revision-recovery workspace-revision-data format-guard catalog-format'.split(' '),
  distribution: 'release-provenance vector-package'.split(' '),
};
const routes = new Map([
  ...['native-user.mjs','capability.mjs','persistence.mjs','events.mjs','bound-query.mjs']
    .map(name=>[`modules/host/${name}`,['host']]),
  ...['storage-counts.mjs','storage-inventory.mjs','inventory-local.mjs']
    .map(name=>[`modules/storage/${name}`,['storage']]),
  ...['host-adapter.mjs','data-home.cjs','diagnostics.mjs']
    .map(name=>[`modules/host/${name}`,['host','storage']]),
  ...['primitives.cjs','schema.cjs','format-guard.cjs','profile-format.cjs','workspace-format.cjs',
    'history-view.cjs','projection.cjs','capture-maintenance.cjs','session-isolation.cjs']
    .map(name=>[`modules/storage/${name}`,['host','storage']]),
]);
const file = name => `tests/${name}.test.mjs`;
export function selectTests(manifest, changed) {
  const prefix = 'npm run quality && node --no-warnings --test --test-concurrency=1 ';
  const command = manifest.scripts.check;
  check(command.startsWith(prefix));
  const all = command.slice(prefix.length).split(' ');
  const approved = Object.values(groups).flat().map(file);
  check(all.length === approved.length && approved.every(name=>all.includes(name)));
  check(Array.isArray(changed) && changed.length <= 256);
  let full = !changed.length;
  const selected = new Set(groups.base);
  for (const path of changed) {
    check(typeof path === 'string' && path.length <= 240 && path.split('/').every(part =>
      /^[A-Za-z0-9_.][A-Za-z0-9._-]*$/.test(part) && !part.endsWith('.')));
    const areas = routes.get(path);
    if (!areas || !Array.isArray(manifest.files) || !manifest.files.includes(path)) full = true;
    else for (const area of areas) for (const name of groups[area]) selected.add(name);
  }
  const files = new Set([...selected].map(file));
  return full ? all : all.filter(path=>files.has(path));
}
