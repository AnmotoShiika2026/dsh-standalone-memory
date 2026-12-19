// Synthetic loopback transport tests: no real network, no WASM, no Fetch globals.
// Certificates below are self-signed test fixtures for 127.0.0.1 / localhost only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import {execFile} from 'node:child_process';
import {mkdtemp, writeFile, rm, readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {request, collectBody, disposeBody, MAX_REDIRECTS} from '../modules/vectors/transport.mjs';

const CERT1 = `-----BEGIN CERTIFICATE-----
MIIBqDCCAU6gAwIBAgIUAoCCLUprYtdYSKZSANlSbmruoSwwCgYIKoZIzj0EAwIw
ITEfMB0GA1UEAwwWZHNoLXRyYW5zcG9ydC1sb29wYmFjazAeFw0yNjEyMDgwMzUx
NTNaFw0zNjEyMDUwMzUxNTNaMCExHzAdBgNVBAMMFmRzaC10cmFuc3BvcnQtbG9v
cGJhY2swWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAR/Jj5sN5pYil30F9ZnEVDC
qPnsqhikYhbfGrpOFi33Q1bLiUKuuG6CKNaHu70Fm+Y+2MUCiCBLJsxh9l+pSHZU
o2QwYjAdBgNVHQ4EFgQUCtRmNtlrTtuGikudKfIfRi/WquAwHwYDVR0jBBgwFoAU
CtRmNtlrTtuGikudKfIfRi/WquAwDwYDVR0RBAgwBocEfwAAATAPBgNVHRMBAf8E
BTADAQH/MAoGCCqGSM49BAMCA0gAMEUCIDb4fKYA52XKO0Dsc4SI2G1OEaEIfAZ/
Kri9xqhZ27ymAiEA4Xx8y0eaVLf2UwQfAmdENytW12NfgIzUYRma/TbVqbI=
-----END CERTIFICATE-----`;
const KEY1 = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg7Mp6tNtej7U+nF+z
yPg7Tmi2ZV6M5Ho890hUIXWZioKhRANCAAR/Jj5sN5pYil30F9ZnEVDCqPnsqhik
YhbfGrpOFi33Q1bLiUKuuG6CKNaHu70Fm+Y+2MUCiCBLJsxh9l+pSHZU
-----END PRIVATE KEY-----`;
const CERT2 = `-----BEGIN CERTIFICATE-----
MIIBpjCCAU2gAwIBAgIUOtm1ensA/DXTmYRrqzWEJFg/C9IwCgYIKoZIzj0EAwIw
HjEcMBoGA1UEAwwTZHNoLXRyYW5zcG9ydC1vdGhlcjAeFw0yNjEyMDgwMzUxNTNa
Fw0zNjEyMDUwMzUxNTNaMB4xHDAaBgNVBAMME2RzaC10cmFuc3BvcnQtb3RoZXIw
WTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAASMQuJp+DOdeGgWVvdUI58aA87MBOBX
04qFBOYmC+a/77ax9ZssP1VJx83xs/9vR+vzXAcusetaytOrZ6ibGdZao2kwZzAd
BgNVHQ4EFgQUqrv1J/qzrFabsSfY5cg26XG2aAgwHwYDVR0jBBgwFoAUqrv1J/qz
rFabsSfY5cg26XG2aAgwFAYDVR0RBA0wC4IJbG9jYWxob3N0MA8GA1UdEwEB/wQF
MAMBAf8wCgYIKoZIzj0EAwIDRwAwRAIgQbrsuHabICQLI/M/y2zPDU2hhmjdcpU8
NpHmvU56AioCIFjrEKQtxKyh6nfdE7brnZ3rQwhVA9qlpYErJOjG/BV3
-----END CERTIFICATE-----`;
const KEY2 = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgyEQ85yBG89LimC5P
Kg3RNdmEVlSq6ET5gTvP7BMyg6ihRANCAASMQuJp+DOdeGgWVvdUI58aA87MBOBX
04qFBOYmC+a/77ax9ZssP1VJx83xs/9vR+vzXAcusetaytOrZ6ibGdZa
-----END PRIVATE KEY-----`;

async function serve(handler, {secure = false, cert = CERT1, key = KEY1} = {}) {
  const hits = [];
  const server = secure
    ? https.createServer({cert, key}, (req, res) => { hits.push(req.url); handler(req, res); })
    : http.createServer((req, res) => { hits.push(req.url); handler(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address();
  return {
    server,
    hits,
    base: `${secure ? 'https' : 'http'}://127.0.0.1:${port}`,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

async function readAll(body) {
  const chunks = [];
  for await (const chunk of body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Runs a snippet in a child process; `args` go before `-e` so Node flags work.
const run = (code, nodeArgs = [], scriptArgs = [], env = {}) => new Promise((resolve, reject) => {
  execFile(process.execPath, [...nodeArgs, '-e', code, ...scriptArgs],
    {env: {...process.env, ...env}, timeout: 30000},
    (error, stdout, stderr) => (error ? reject(Object.assign(error, {stdout, stderr})) : resolve(stdout)));
});
const transportUrl = JSON.stringify(new URL('../modules/vectors/transport.mjs', import.meta.url).href);
const tmp = () => mkdtemp(path.join(os.tmpdir(), 'transport-test-'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('offline entry and refused requests do not initialize network transports', async () => {
  const entry = JSON.stringify(new URL('../index.mjs', import.meta.url).href);
  const script = `
    const before = new Set(process.moduleLoadList);
    const {apply} = await import(${entry});
    const {request} = await import(${transportUrl});
    let refused;
    try { await request('file:///not-a-network-target'); } catch (error) { refused = error.code; }
    await new Promise(setImmediate);
    const loaded = ['http','https','tls'].filter(name => {
      const key = 'NativeModule ' + name;
      return !before.has(key) && process.moduleLoadList.includes(key);
    });
    process.stdout.write(JSON.stringify({entry:typeof apply, wasm:typeof WebAssembly, refused, loaded}));`;
  const output = await run(script, ['--input-type=module','--jitless','--unhandled-rejections=strict']);
  assert.deepEqual(JSON.parse(output), {entry:'function', wasm:'undefined', refused:'transport_url', loaded:[]});
});

test('plain HTTP is refused unless the caller opts in for a loopback endpoint', async t => {
  const s = await serve((req, res) => {
    res.writeHead(200, {'content-type': 'application/json', 'x-synthetic': 'yes'});
    res.end('{"ok":true}');
  });
  t.after(() => s.close());
  await assert.rejects(request(s.base), err => err.code === 'transport_url');
  const res = await request(s.base, {allowHttp: true, maxResponseBytes: 64});
  assert.equal(res.status, 200);
  assert.equal(res.ok, true);
  assert.equal(res.redirected, false);
  assert.equal(res.headers.get('x-synthetic'), 'yes');
  assert.deepEqual(await readAll(res.body), Buffer.from('{"ok":true}'));
  // Exactly one request: there is no implicit retry and no second hit.
  assert.equal(s.hits.length, 1);
  assert.equal(MAX_REDIRECTS, 5);
});

test('declared Content-Encoding is decoded, so byte caps apply to what callers read', async t => {
  const payload = Buffer.from('synthetic '.repeat(400));
  const variants = {gzip: zlib.gzipSync(payload), deflate: zlib.deflateSync(payload), br: zlib.brotliCompressSync(payload)};
  const s = await serve((req, res) => {
    const body = variants[req.url.slice(1)];
    res.writeHead(200, {'content-encoding': req.url.slice(1), 'content-length': String(body.length)});
    res.end(body);
  });
  t.after(() => s.close());
  for (const [encoding, wire] of Object.entries(variants)) {
    const res = await request(s.base + '/' + encoding, {allowHttp: true, maxResponseBytes: payload.length});
    assert.equal(Number(res.headers.get('content-length')), wire.length);
    assert.deepEqual(await readAll(res.body), payload, encoding);
  }
  // The decoded size, not the compressed size, decides the cap.
  const tiny = await request(s.base + '/gzip', {allowHttp: true, maxResponseBytes: 16});
  await assert.rejects(readAll(tiny.body), err => err.code === 'transport_too_large');
});

test('unknown encodings fail closed instead of leaking compressed bytes', async t => {
  const s = await serve((req, res) => { res.writeHead(200, {'content-encoding': 'zstd'}); res.end('opaque'); });
  t.after(() => s.close());
  await assert.rejects(request(s.base, {allowHttp: true}), err => err.code === 'transport_encoding');
  assert.equal(s.hits.length, 1);
});

test('a decoder failure before a reader attaches is reported on read, never unhandled', async t => {
  const truncated = zlib.gzipSync(Buffer.from('truncated payload '.repeat(200))).subarray(0, 48);
  const s = await serve((req, res) => { res.writeHead(200, {'content-encoding': 'gzip'}); res.end(truncated); });
  t.after(() => s.close());
  const uncaught = [];
  const onUncaught = err => uncaught.push(err);
  process.on('uncaughtException', onUncaught);
  t.after(() => process.off('uncaughtException', onUncaught));
  const res = await request(s.base, {allowHttp: true});
  await sleep(50);
  await assert.rejects(readAll(res.body), err => err.code === 'transport_encoding_failed');
  assert.deepEqual(uncaught, []);
});

test('an abandoned body disposes the socket, including on an early iterator break', async t => {
  const closed = [];
  const s = await serve((req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.write('first');
    if (req.url === '/early') res.write('second');
    res.on('close', () => closed.push(req.url));
  });
  t.after(() => s.close());
  const broken = await request(s.base + '/break', {allowHttp: true});
  const reader = broken.body.getReader();
  assert.equal((await reader.read()).done, false);
  await reader.cancel();
  assert.throws(() => broken.body.getReader(), err => err.code === 'transport_body');

  // Breaking out of the iterator must dispose as well, not only an explicit cancel.
  const early = await request(s.base + '/early', {allowHttp: true});
  for await (const chunk of early.body) { assert.ok(chunk.length); break; }

  const over = await request(s.base + '/cap', {allowHttp: true, maxResponseBytes: 4});
  await assert.rejects(collectBody(over.body), err => err.code === 'transport_too_large');
  await sleep(150);
  assert.deepEqual(closed.sort(), ['/break', '/cap', '/early']);
});

test('collectBody always disposes, even when the reader is already locked', async t => {
  const closed = [];
  const s = await serve((req, res) => {
    res.writeHead(200, {'content-type': 'text/plain'});
    res.write('0123456789');
    res.on('close', () => closed.push(req.url));
  });
  t.after(() => s.close());
  const res = await request(s.base + '/cap', {allowHttp: true, maxResponseBytes: 4});
  await assert.rejects(collectBody(res.body), err => err.code === 'transport_too_large');
  await sleep(100);
  assert.deepEqual(closed, ['/cap']);
});

test('redirects are a policy decision: error mode makes exactly one request', async t => {
  const s = await serve((req, res) => { res.writeHead(302, {location: '/elsewhere'}); res.end(); });
  t.after(() => s.close());
  await assert.rejects(request(s.base, {allowHttp: true}), err => err.code === 'transport_redirect');
  assert.deepEqual(s.hits, ['/']);
  const manual = await request(s.base, {allowHttp: true, redirect: 'manual'});
  assert.equal(manual.status, 302);
  assert.equal(manual.redirected, false);
  assert.equal(manual.headers.get('location'), '/elsewhere');
  disposeBody(manual.body);
  assert.deepEqual(s.hits, ['/', '/']);
});

test('unsupported policy is rejected before any connection is made', async t => {
  const s = await serve((req, res) => res.end('never'));
  t.after(() => s.close());
  const cases = [
    [{allowHttp: true, redirect: 'follow'}, 'transport_redirect_mode'],
    [{allowHttp: true, credentials: 'include'}, 'transport_credentials'],
    [{allowHttp: true, referrerPolicy: 'origin'}, 'transport_referrer'],
    [{allowHttp: true, proxies: {http: 'http://127.0.0.1:9'}}, 'transport_proxy'],
    [{allowHttp: true, maxResponseBytes: -1}, 'transport_limit'],
    [{allowHttp: true, maxResponseBytes: 1.5}, 'transport_limit'],
    [{allowHttp: true, body: {}}, 'transport_body'],
  ];
  for (const [init, code] of cases) await assert.rejects(request(s.base, init), err => err.code === code, code);
  await assert.rejects(request('http://user:pass@127.0.0.1/'), err => err.code === 'transport_url');
  await assert.rejects(request('ftp://127.0.0.1/'), err => err.code === 'transport_url');
  assert.deepEqual(s.hits, []);
});

test('abort before and during a request never yields a partial success', async t => {
  const s = await serve((req, res) => { res.writeHead(200); res.write('part'); });
  t.after(() => s.close());
  const pre = AbortSignal.abort();
  await assert.rejects(request(s.base, {allowHttp: true, signal: pre}), err => err === pre.reason);
  assert.deepEqual(s.hits, []);
  const abort = new AbortController();
  const res = await request(s.base, {allowHttp: true, signal: abort.signal});
  const reader = res.body.getReader();
  await reader.read();
  abort.abort();
  await assert.rejects(reader.read(), err => err.name === 'AbortError' || err.code === 'transport_aborted');
});

test('TLS: verification accepts only the trusted loopback certificate', async t => {
  const dir = await tmp();
  t.after(() => rm(dir, {recursive: true, force: true}));
  const ca = path.join(dir, 'ca.pem');
  await writeFile(ca, CERT1);
  const s = await serve((req, res) => res.end('secure'), {secure: true});
  t.after(() => s.close());
  const script = `import {request} from ${transportUrl};
const res = await request(process.argv[1], {maxResponseBytes: 64});
process.stdout.write(await res.text());`;
  assert.equal(await run(script, [], [s.base], {NODE_EXTRA_CA_CERTS: ca}), 'secure');
  // No trust anchor means no connection at all, and the server never sees a hit.
  const hits = s.hits.length;
  const failed = await run(`import {request} from ${transportUrl};
try { await request(process.argv[1]); process.stdout.write('accepted'); }
catch (err) { process.stdout.write(err.code); }`, [], [s.base], {NODE_EXTRA_CA_CERTS: path.join(dir, 'absent.pem')});
  assert.equal(failed, 'transport_failed');
  assert.equal(s.hits.length, hits);
});

test('TLS: NODE_TLS_REJECT_UNAUTHORIZED=0 cannot downgrade verification', async t => {
  const dir = await tmp();
  t.after(() => rm(dir, {recursive: true, force: true}));
  const ca = path.join(dir, 'ca.pem');
  await writeFile(ca, CERT1);
  const s = await serve((req, res) => res.end('secure'), {secure: true, cert: CERT2, key: KEY2});
  t.after(() => s.close());
  const script = `import {request} from ${transportUrl};
try { const res = await request(process.argv[1]); process.stdout.write('accepted:' + res.status); }
catch (err) { process.stdout.write('rejected:' + err.code); }`;
  const output = await run(script, [], [s.base], {NODE_EXTRA_CA_CERTS: ca, NODE_TLS_REJECT_UNAUTHORIZED: '0'});
  assert.equal(output, 'rejected:transport_failed');
  assert.equal(s.hits.length, 0);
});

test('cloud embedding runs end to end over the transport, with no fetch injection', async t => {
  const dir = await tmp();
  t.after(() => rm(dir, {recursive: true, force: true}));
  const ca = path.join(dir, 'ca.pem');
  await writeFile(ca, CERT1);
  const seen = [];
  const s = await serve((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      seen.push({url: req.url, authorization: req.headers.authorization, body: JSON.parse(body)});
      // One vector per input: query plus the two rows, matching what was sent.
      const payload = Buffer.from(JSON.stringify({data: [{index: 0, embedding: [1, 0]}, {index: 1, embedding: [0.6, 0.8]}, {index: 2, embedding: [0, 1]}]}));
      res.writeHead(200, {'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(zlib.gzipSync(payload).length)});
      res.end(zlib.gzipSync(payload));
    });
  }, {secure: true});
  t.after(() => s.close());
  const script = `const {createEmbeddingRank} = await import(${JSON.stringify(new URL('../modules/vectors/embedding-provider.mjs', import.meta.url).href)});
const config = {provider: 'openai', baseUrl: process.argv[1], model: 'synthetic-embed', cloudConsent: true};
const rank = createEmbeddingRank(() => config, () => { throw Error('no builtin'); }, {getKey: () => 'synthetic-token'});
const result = await rank('synthetic query', [{id: 'a', text: 'first row'}, {id: 'b', text: 'second row'}],
  {authorized: () => true, canSend: () => true, limit: 2});
process.stdout.write(JSON.stringify({ok: result.ok, ids: result.candidates.map(c => c.id), model: result.model, scanned: result.scanned}));`;
  const output = JSON.parse(await run(script, [], [s.base], {NODE_EXTRA_CA_CERTS: ca}));
  assert.deepEqual(output, {ok: true, ids: ['a'], model: 'synthetic-embed', scanned: 2});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/embeddings');
  assert.equal(seen[0].authorization, 'Bearer synthetic-token');
  assert.deepEqual(seen[0].body, {model: 'synthetic-embed', input: ['synthetic query', 'first row', 'second row']});
});

test('cloud embedding still refuses a redirect without a second request', async t => {
  const dir = await tmp();
  t.after(() => rm(dir, {recursive: true, force: true}));
  const ca = path.join(dir, 'ca.pem');
  await writeFile(ca, CERT1);
  const hits = [];
  const s = await serve((req, res) => { hits.push(req.url); res.writeHead(307, {location: '/elsewhere'}); res.end(); }, {secure: true});
  t.after(() => s.close());
  const script = `const {createEmbeddingRank} = await import(${JSON.stringify(new URL('../modules/vectors/embedding-provider.mjs', import.meta.url).href)});
const config = {provider: 'openai', baseUrl: process.argv[1], model: 'synthetic-embed', cloudConsent: true};
const rank = createEmbeddingRank(() => config, () => { throw Error('no builtin'); }, {getKey: () => 'synthetic-token'});
const result = await rank('synthetic query', [{id: 'a', text: 'first row'}], {authorized: () => true, canSend: () => true});
process.stdout.write(JSON.stringify(result));`;
  const output = JSON.parse(await run(script, [], [s.base], {NODE_EXTRA_CA_CERTS: ca}));
  assert.deepEqual(output, {ok: false, code: 'vector_unavailable', candidates: []});
  assert.deepEqual(hits, ['/embeddings']);
});

test('no-WASM runtime: the whole flow works under --jitless without Fetch globals', async t => {
  const s = await serve((req, res) => {
    res.writeHead(200, {'content-encoding': 'gzip'});
    res.end(zlib.gzipSync(Buffer.from('jitless payload')));
  });
  t.after(() => s.close());
  // Every Fetch entry point the old code used is gone; ReadableStream itself
  // stays because Node's lazy undici loader asserts it exists on first require.
  const script = `for (const name of ['fetch', 'Headers', 'Request', 'Response']) delete globalThis[name];
const {request, Headers: LocalHeaders} = await import(${transportUrl});
const res = await request(process.argv[1], {allowHttp: true, maxResponseBytes: 1024});
process.stdout.write(JSON.stringify({wasm: typeof WebAssembly, fetch: typeof globalThis.fetch,
  headers: typeof globalThis.Headers, response: typeof globalThis.Response, local: res.headers instanceof LocalHeaders, body: await res.text()}));`;
  const output = JSON.parse(await run(script, ['--jitless'], [s.base]));
  assert.deepEqual(output, {wasm: 'undefined', fetch: 'undefined', headers: 'undefined', response: 'undefined', local: true, body: 'jitless payload'});
});
test('no-WASM cloud embedding: --jitless child without Fetch globals reaches a TLS endpoint', async t => {
  const dir = await tmp();
  t.after(() => rm(dir, {recursive: true, force: true}));
  const ca = path.join(dir, 'ca.pem');
  await writeFile(ca, CERT1);
  const seen = [];
  const s = await serve((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      seen.push({url: req.url, authorization: req.headers.authorization, body: JSON.parse(body)});
      const payload = Buffer.from(JSON.stringify({data: [{index: 0, embedding: [1, 0]}, {index: 1, embedding: [0.6, 0.8]}, {index: 2, embedding: [0, 1]}]}));
      const gzip = zlib.gzipSync(payload);
      res.writeHead(200, {'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(gzip.length)});
      res.end(gzip);
    });
  }, {secure: true});
  t.after(() => s.close());
  const script = `for (const name of ['fetch', 'Headers', 'Request', 'Response']) delete globalThis[name];
const {createEmbeddingRank} = await import(${JSON.stringify(new URL('../modules/vectors/embedding-provider.mjs', import.meta.url).href)});
const config = {provider: 'openai', baseUrl: process.argv[1], model: 'synthetic-embed', cloudConsent: true};
const rank = createEmbeddingRank(() => config, () => { throw Error('no builtin'); }, {getKey: () => 'synthetic-token'});
const result = await rank('synthetic query', [{id: 'a', text: 'first row'}, {id: 'b', text: 'second row'}],
  {authorized: () => true, canSend: () => true, limit: 2});
process.stdout.write(JSON.stringify({wasm: typeof WebAssembly, fetch: typeof globalThis.fetch,
  ok: result.ok, ids: result.candidates.map(c => c.id), model: result.model, scanned: result.scanned}));`;
  const output = JSON.parse(await run(script, ['--jitless'], [s.base], {NODE_EXTRA_CA_CERTS: ca}));
  assert.deepEqual(output, {wasm: 'undefined', fetch: 'undefined', ok: true, ids: ['a'], model: 'synthetic-embed', scanned: 2});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/embeddings');
  assert.equal(seen[0].authorization, 'Bearer synthetic-token');
});

// The pinned download endpoints are https:// on allowlisted hosts, so a synthetic
// stub cannot be reached by URL. These tests map the *unmodified* request (same
// method, headers, signal, caps) onto a loopback server through the real
// transport: the download plumbing, bounds and integrity checks all run, only the
// socket destination differs. Authentic upstream bytes are never fabricated, so
// the install is expected to fail closed on the pinned digest.
test('no-WASM download: --jitless install runs on the transport and still fails closed on integrity', async t => {
  const root = await tmp();
  t.after(() => rm(root, {recursive: true, force: true}));
  const seen = [];
  const s = await serve((req, res) => {
    seen.push({url: req.url, range: req.headers.range ?? null});
    // Exact pinned tokenizer size, wrong bytes: the read completes and the
    // digest check is what rejects it, so failure cannot come from the cap.
    res.writeHead(200, {'content-length': '683666'});
    res.end(Buffer.alloc(683666));
  });
  t.after(() => s.close());
  const modelUrl = JSON.stringify(new URL('../modules/vectors/local-model.mjs', import.meta.url).href);
  const routeUrl = JSON.stringify(new URL('../modules/vectors/transport.mjs', import.meta.url).href);
  const script = `for (const name of ['fetch', 'Headers', 'Request', 'Response']) delete globalThis[name];
const {installLocalModel} = await import(${modelUrl});
const {request} = await import(${routeUrl});
const base = process.argv[1];
const inits = [];
// Loopback reroute only: the pinned URL keeps its host/path/query and the
// transport still receives the original init, so caps and redirect policy are
// the production ones.
const send = (url, init) => { inits.push({url: String(url), init: Object.keys(init).sort(), redirect: init.redirect, credentials: init.credentials, referrerPolicy: init.referrerPolicy, maxResponseBytes: init.maxResponseBytes, signal: init.signal instanceof AbortSignal}); return request(new URL(new URL(url).pathname + new URL(url).search, base), {...init, allowHttp: true}); };
const result = await installLocalModel('minishlab/potion-base-2M', {root: process.argv[2], confirm: true, send});
process.stdout.write(JSON.stringify({wasm: typeof WebAssembly, result, inits}));`;
  const output = JSON.parse(await run(script, ['--jitless'], [s.base, root]));
  assert.deepEqual(output.result, {ok: false, code: 'model_install_failed'});
  assert.equal(output.wasm, 'undefined');
  // The download layer still hands the pinned policy to the transport: manual
  // redirects (the downloader re-validates them itself), no credentials, no
  // referrer, a pinned byte cap and a live signal.
  assert.deepEqual(output.inits, [{
    url: 'https://hf-mirror.com/minishlab/potion-base-2M/resolve/389b9f64be5aa4ae7a6bc6fe95ef20ce485ae5da/tokenizer.json?download=true',
    init: ['credentials', 'maxResponseBytes', 'redirect', 'referrerPolicy', 'signal'],
    redirect: 'manual',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    maxResponseBytes: 683666,
    signal: true,
  }]);
  // The first pinned file is fetched from its exact pinned path. The install
  // stops there because the digest is real and the stub bytes are not: the
  // second file is never requested, and nothing is published.
  assert.deepEqual(seen.map(hit => hit.url), [
    '/minishlab/potion-base-2M/resolve/389b9f64be5aa4ae7a6bc6fe95ef20ce485ae5da/tokenizer.json?download=true',
  ]);
  // The staging directory is removed and nothing is published under the model name.
  assert.deepEqual(await readdir(root), []);
});

test('no-WASM download caps: an oversized body and an off-allowlist redirect are both refused', async t => {
  const root = await tmp();
  t.after(() => rm(root, {recursive: true, force: true}));
  const hits = [];
  const s = await serve((req, res) => {
    hits.push(req.url);
    if (req.url.startsWith('/redir')) { res.writeHead(302, {location: 'https://evil.invalid/x'}); res.end(); return; }
    // Larger than the pinned tokenizer size: the transport cap must stop the read.
    res.writeHead(200, {'content-length': '700000'});
    res.end(Buffer.alloc(700000));
  });
  t.after(() => s.close());
  const modelUrl = JSON.stringify(new URL('../modules/vectors/local-model.mjs', import.meta.url).href);
  const routeUrl = JSON.stringify(new URL('../modules/vectors/transport.mjs', import.meta.url).href);
  const script = `for (const name of ['fetch', 'Headers', 'Request', 'Response']) delete globalThis[name];
const {installLocalModel} = await import(${modelUrl});
const {request} = await import(${routeUrl});
const base = process.argv[1];
let mode = 'big';
const send = (url, init) => {
  const target = mode === 'big' ? new URL('/big', base) : new URL('/redir', base);
  return request(target, {...init, allowHttp: true});
};
const big = await installLocalModel('minishlab/potion-base-2M', {root: process.argv[2], confirm: true, send});
mode = 'redir';
const redir = await installLocalModel('minishlab/potion-base-2M', {root: process.argv[2], confirm: true, send});
process.stdout.write(JSON.stringify({big, redir, wasm: typeof WebAssembly}));`;
  const output = JSON.parse(await run(script, ['--jitless'], [s.base, root]));
  assert.deepEqual(output, {big: {ok: false, code: 'model_install_failed'}, redir: {ok: false, code: 'model_install_failed'}, wasm: 'undefined'});
  // One oversized hit, one redirect hit: no retry after the endpoint is refused.
  assert.deepEqual(hits, ['/big', '/redir']);
});

// Port 11434 is fixed and may be occupied by a real daemon, so the Ollama test
// keeps the production destination check intact by wrapping the request: the
// caller-supplied URL is still `http://127.0.0.1:11434/...`, and only the socket
// target is rerouted to an ephemeral loopback server through the real transport.
test('no-WASM Ollama: --jitless child with Fetch globals deleted reads and embeds over the transport', async t => {
  const template = {
    '/api/tags': {models: [{name: 'synthetic:latest', model: 'synthetic:latest', size: 4096, digest: 'sha256:' + 'a'.repeat(64), details: {format: 'gguf'}}]},
    '/api/show': {details: {format: 'gguf'}, capabilities: ['embedding'], model_info: {'general.architecture': 'bert', 'bert.embedding_length': 8}},
    '/api/embed': {embeddings: [[0.5, 0.5, 0, 0, 0, 0, 0, 0]]},
  };
  const seen = [];
  const s = await serve((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const route = new URL(req.url, 'http://127.0.0.1').pathname;
      seen.push({route, method: req.method, body: body ? JSON.parse(body) : null});
      const payload = Buffer.from(JSON.stringify(template[route]));
      // Compressed so the shared decoder path is exercised here too.
      const gzip = zlib.gzipSync(payload);
      res.writeHead(200, {'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(gzip.length)});
      res.end(gzip);
    });
  });
  t.after(() => s.close());
  const ollamaUrl = JSON.stringify(new URL('../modules/vectors/ollama-provider.mjs', import.meta.url).href);
  const routeUrl = JSON.stringify(new URL('../modules/vectors/transport.mjs', import.meta.url).href);
  const script = `for (const name of ['fetch', 'Headers', 'Request', 'Response']) delete globalThis[name];
const {createOllama} = await import(${ollamaUrl});
const {request} = await import(${routeUrl});
const base = process.argv[1];
const api = createOllama((url, init) => {
  const original = new URL(url);
  if (original.origin !== 'http://127.0.0.1:11434') throw Error('unexpected ollama origin ' + original.origin);
  return request(new URL(original.pathname + original.search, base), {...init, allowHttp: true});
});
const list = await api.list(AbortSignal.timeout(5000));
const vectors = await api.embed('synthetic:latest', ['first', 'second'], {authorized: () => true});
// A cloud/remote tag must be refused before any request is made.
let denied = null;
try { await api.embed('gpt-oss:120b-cloud', ['x'], {authorized: () => true}); } catch (error) { denied = error.message; }
process.stdout.write(JSON.stringify({wasm: typeof WebAssembly, list, vectors, denied}));`;
  const output = JSON.parse(await run(script, ['--jitless'], [s.base]));
  assert.deepEqual(output, {
    wasm: 'undefined',
    list: [{model: 'synthetic:latest', installed: true}],
    vectors: [[0.5, 0.5, 0, 0, 0, 0, 0, 0]],
    denied: 'ollama_unavailable',
  });
  // Exact production sequence, and the refused model never reaches the daemon.
  assert.deepEqual(seen.map(hit => [hit.route, hit.method]), [
    ['/api/tags', 'GET'],
    ['/api/tags', 'GET'],
    ['/api/show', 'POST'],
    ['/api/embed', 'POST'],
  ]);
  assert.deepEqual(seen[2].body, {model: 'synthetic:latest'});
  assert.deepEqual(seen[3].body, {model: 'synthetic:latest', input: ['first', 'second'], truncate: false});
});

// The larger pinned archive is fetched with byte ranges; the transport must send
// the Range header verbatim and hand a 206 back untouched, without the caller
// needing fetch.
test('byte ranges are forwarded verbatim and a 206 comes back as a partial success', async t => {
  const seen = [];
  const payload = Buffer.alloc(3000, 7);
  const s = await serve((req, res) => {
    seen.push({range: req.headers.range ?? null, method: req.method});
    const match = /^bytes=(\d+)-(\d+)$/u.exec(req.headers.range ?? '');
    if (!match) { res.writeHead(400); res.end(); return; }
    const [start, end] = [Number(match[1]), Number(match[2])];
    const slice = payload.subarray(start, end + 1);
    res.writeHead(206, {'content-range': `bytes ${start}-${end}/${payload.length}`, 'content-length': String(slice.length)});
    res.end(slice);
  });
  t.after(() => s.close());
  const res = await request(s.base, {
    allowHttp: true, headers: {range: 'bytes=1000-1999'}, redirect: 'error', maxResponseBytes: 1024,
  });
  assert.equal(res.status, 206);
  assert.equal(res.ok, true);
  assert.equal(res.redirected, false);
  assert.equal(res.headers.get('content-range'), 'bytes 1000-1999/3000');
  // maxResponseBytes caps the decoded body, so a one-chunk range fits and the
  // bytes are exactly the requested slice.
  const body = await readAll(res.body);
  assert.equal(body.length, 1000);
  assert.deepEqual(body, payload.subarray(1000, 2000));
  assert.deepEqual(seen, [{range: 'bytes=1000-1999', method: 'GET'}]);
});
