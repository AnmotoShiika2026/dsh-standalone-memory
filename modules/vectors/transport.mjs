// Optional model transport for runtimes without WebAssembly.
//
// Cloud embedding, Ollama and model downloads must keep working when
// `WebAssembly` is absent (for example `node --jitless`). Node's global
// `fetch` is backed by undici's llhttp parser, which is compiled to WASM, so
// every call through it dies with `TypeError: fetch failed` whose cause is
// `ReferenceError: WebAssembly is not defined`. This module speaks HTTP/1.1
// over node:http / node:https directly, uses no Fetch global (`Headers`,
// `Response`, `ReadableStream` are all implementation-local), and returns the
// small part of the fetch Response shape the providers use: `ok`, `status`,
// `statusText`, `headers`, `redirected`, `url`, `body` and `text()`.
//
// Only the policy a caller passes explicitly is applied; nothing is inferred
// from the environment:
//
//   redirect   'error'  reject any 3xx without a second request (default)
//              'manual' return the 3xx response so the caller can decide
//
// There is deliberately no generic follow mode: a redirect is a second
// request to a different origin, and only the caller knows whether that origin
// is still allowed. Download keeps its own host allowlist and re-checks every
// Location it receives; the embedding providers refuse redirects outright.
//   credentials          "omit" is the only accepted value
//   referrerPolicy       "no-referrer" is the only accepted value
//   proxies              {} is the only accepted value; proxy env is ignored
//   allowHttp            false by default; loopback providers opt in
//   maxResponseBytes     reject the body once it grows past this many bytes
//
// TLS is always verified: `rejectUnauthorized: true` and
// `checkServerIdentity: tls.checkServerIdentity` are passed explicitly, so an
// ambient NODE_TLS_REJECT_UNAUTHORIZED=0 cannot downgrade the connection.
//
// Content-Encoding mirrors fetch so behaviour does not silently change: an
// identity response is passed through, and gzip/deflate/br bodies are decoded
// with a streaming, size-bounded zlib decoder (zlib is native, not WASM). The
// transport never advertises an encoding itself; it decodes only what the
// server sends anyway, and any other encoding fails closed instead of handing
// callers undecoded bytes.
//
// Nothing is retried automatically: one failure reaches the caller once, and
// each redirect hop is an explicit, bounded second request. The caller's
// AbortSignal covers the connect, the response stream and every chunk read.

import {createRequire} from 'node:module';
import zlib from 'node:zlib';

// Loading the ESM HTTP namespace can initialize undici on some Node 22 builds.
// Resolve only the selected built-in after request policy and abort checks.
const require = createRequire(import.meta.url);

/** Upper bound on redirects a caller's own loop may follow. */
export const MAX_REDIRECTS = 5;

const CREDENTIALS = new Set(['omit']);
const REFERRER_POLICIES = new Set(['no-referrer']);
const REDIRECT_MODES = new Set(['error', 'manual']);
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function fail(code, message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code });
}

/** Case-insensitive header map with the subset of the Headers API in use. */
export class Headers {
  #map = new Map();

  constructor(init) {
    if (init === undefined || init === null) return;
    if (init instanceof Headers) {
      for (const [key, value] of init) this.append(key, value);
      return;
    }
    if (Array.isArray(init)) {
      for (const [key, value] of init) this.append(key, value);
      return;
    }
    if (typeof init === 'object' && typeof init[Symbol.iterator] === 'function') {
      for (const [key, value] of init) this.append(key, value);
      return;
    }
    for (const [key, value] of Object.entries(init)) {
      if (Array.isArray(value)) this.append(key, value.join(', '));
      else if (value !== undefined) this.append(key, String(value));
    }
  }

  append(key, value) {
    const name = String(key).toLowerCase();
    const text = String(value);
    const previous = this.#map.get(name);
    this.#map.set(name, previous === undefined ? text : `${previous}, ${text}`);
  }

  set(key, value) {
    this.#map.set(String(key).toLowerCase(), String(value));
  }

  get(key) {
    const value = this.#map.get(String(key).toLowerCase());
    return value === undefined ? null : value;
  }

  has(key) {
    return this.#map.has(String(key).toLowerCase());
  }

  delete(key) {
    this.#map.delete(String(key).toLowerCase());
  }

  *keys() {
    yield* this.#map.keys();
  }

  *entries() {
    yield* this.#map.entries();
  }

  *values() {
    yield* this.#map.values();
  }

  *[Symbol.iterator]() {
    yield* this.#map.entries();
  }

  forEach(fn, thisArg) {
    for (const [key, value] of this.#map) fn.call(thisArg, value, key, this);
  }
}

function parsePolicy(init) {
  const redirect = init.redirect === undefined ? 'error' : init.redirect;
  if (!REDIRECT_MODES.has(redirect)) throw fail('transport_redirect_mode', `unsupported redirect mode: ${String(init.redirect)}`);
  if (init.credentials !== undefined && !CREDENTIALS.has(init.credentials)) {
    throw fail('transport_credentials', `unsupported credentials mode: ${String(init.credentials)}`);
  }
  if (init.referrerPolicy !== undefined && !REFERRER_POLICIES.has(init.referrerPolicy)) {
    throw fail('transport_referrer', `unsupported referrer policy: ${String(init.referrerPolicy)}`);
  }
  const proxies = init.proxies === undefined ? {} : init.proxies;
  const keys = proxies && typeof proxies === 'object' ? Object.keys(proxies) : null;
  if (!keys || keys.length) throw fail('transport_proxy', 'proxies are not supported by this transport');
  return { redirect };
}

function headerPairs(value) {
  if (!value) return [];
  if (value instanceof Headers) return [...value];
  if (typeof value.get === 'function' && typeof value.keys === 'function') {
    const pairs = new Map();
    for (const key of value.keys()) pairs.set(String(key).toLowerCase(), [String(key), String(value.get(key) ?? '')]);
    return [...pairs.values()];
  }
  if (Array.isArray(value)) return value.map(([k, v]) => [String(k), String(v)]);
  return Object.entries(value).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]);
}

// `http.request` only understands a plain object (an array of pairs is read as
// numeric keys and produces a malformed message). Repeated names are combined
// the way the HTTP field spec allows, so no value is silently dropped.
function toNodeHeaders(pairs) {
  const headers = Object.create(null);
  for (const [name, value] of pairs) {
    const key = String(name).toLowerCase();
    const separator = key === 'cookie' ? '; ' : ', ';
    headers[key] = key in headers ? `${headers[key]}${separator}${value}` : value;
  }
  return headers;
}

function bodyPayload(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  throw fail('transport_body', 'body must be a string, Buffer or Uint8Array');
}

function assertTarget(url, allowHttp) {
  if (url.username || url.password) throw fail('transport_url', 'URL credentials are not supported');
  if (url.protocol === 'https:') return;
  if (allowHttp && url.protocol === 'http:') return;
  throw fail('transport_url', `unsupported protocol: ${url.protocol}`);
}

function assertSignal(signal) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : fail('transport_aborted', 'aborted');
}

// `agent: false` keeps each call out of any ambient keep-alive or proxy agent,
// matching the previous programmatic requests. TLS options are explicit rather
// than left to defaults so no environment variable can weaken verification.
function openRequest(url, method, headers, payload, signal) {
  const secure = url.protocol === 'https:';
  const options = { method, headers, agent: false, signal };
  if (secure) {
    options.rejectUnauthorized = true;
    options.checkServerIdentity = require('node:tls').checkServerIdentity;
    options.minVersion = 'TLSv1.2';
  }
  const transport = secure ? require('node:https') : require('node:http');
  return new Promise((resolve, reject) => {
    let request;
    try {
      request = transport.request(url, options, resolve);
    } catch (cause) {
      reject(fail('transport_request', 'request could not be started', cause));
      return;
    }
    request.on('error', cause => reject(cause instanceof Error && cause.code === 'ABORT_ERR' ? cause : fail('transport_failed', 'request failed', cause)));
    request.end(payload ?? undefined);
  });
}

function decoderFor(encoding) {
  switch (encoding) {
    case '': case 'identity': return null;
    case 'gzip': case 'x-gzip': return zlib.createGunzip();
    case 'deflate': return zlib.createInflate();
    case 'br': return zlib.createBrotliDecompress();
    default: return undefined;
  }
}

/**
 * Build the declared-encoding stream for one response. Unknown encodings fail
 * closed so no caller ever receives compressed bytes labelled as text.
 *
 * A decoder can fail before anyone attaches a consumer (a corrupt gzip body
 * arrives immediately). Its 'error' event is therefore always absorbed and
 * remembered here, and re-thrown from the first read, so it can never become an
 * unhandled 'error' on an EventEmitter.
 */
function makeSource(response, headers) {
  const encoding = (headers.get('content-encoding') ?? '').trim().toLowerCase();
  const decoder = decoderFor(encoding);
  if (decoder === undefined) {
    response.destroy();
    throw fail('transport_encoding', `unsupported content-encoding: ${encoding}`);
  }
  if (decoder === null) {
    return {
      stream: response,
      dispose: () => { response.destroy(); },
      failure: () => null,
    };
  }
  let failure = null;
  response.pipe(decoder);
  response.on('error', cause => { failure = cause; decoder.destroy(cause); });
  decoder.on('error', cause => { failure = cause; });
  return {
    stream: decoder,
    dispose: () => {
      decoder.destroy();
      response.destroy();
    },
    failure: () => failure,
  };
}

/**
 * Wrap the message (or its decoder) in a body that is an async iterable and
 * also offers a minimal reader. Byte counting applies after decoding, so
 * `maxResponseBytes` bounds what a caller can actually allocate.
 */
function makeBody(source, signal, limit) {
  let received = 0;
  let iterator = null;
  let disposed = false;

  function dispose() {
    if (disposed) return Promise.resolve();
    disposed = true;
    try {
      source.dispose();
    } catch {}
    if (iterator && typeof iterator.return === 'function') {
      try {
        return Promise.resolve(iterator.return()).catch(() => {});
      } catch {}
    }
    return Promise.resolve();
  }

  function stream() {
    if (!iterator) {
      if (typeof source.stream[Symbol.asyncIterator] !== 'function') throw fail('transport_body', 'response body is not readable');
      iterator = source.stream[Symbol.asyncIterator]();
    }
    return iterator;
  }

  async function pull() {
    assertSignal(signal);
    const early = source.failure();
    if (early) throw fail('transport_encoding_failed', 'response body could not be decoded', early);
    const { done, value } = await stream().next();
    const late = source.failure();
    if (late) throw fail('transport_encoding_failed', 'response body could not be decoded', late);
    if (done) {
      await dispose();
      return { done: true, value: undefined };
    }
    received += value.length;
    if (limit !== null && received > limit) throw fail('transport_too_large', 'response body exceeds maxResponseBytes');
    return { done: false, value };
  }

  let locked = false;
  const body = {
    getReader() {
      if (locked) throw fail('transport_body', 'body is already locked');
      locked = true;
      let done = false;
      return {
        async read() {
          try {
            const step = await pull();
            if (step.done) done = true;
            return step;
          } catch (cause) {
            await dispose();
            throw cause;
          }
        },
        async cancel() {
          done = true;
          await dispose();
        },
        releaseLock() {
          locked = false;
        },
        get closed() {
          return done;
        },
      };
    },
    cancel: dispose,
    destroy: () => {
      void dispose();
    },
    async *[Symbol.asyncIterator]() {
      try {
        for (;;) {
          const step = await pull();
          if (step.done) return;
          yield step.value;
        }
      } catch (cause) {
        throw cause;
      } finally {
        // Also runs when a consumer breaks out early (iterator.return), so an
        // abandoned response never keeps a socket or decoder alive.
        await dispose();
      }
    },
  };
  return body;
}

function toResponse(response, url, redirected, signal, limit) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(response.headers)) {
    if (value !== undefined) headers.append(key, Array.isArray(value) ? value.join(', ') : String(value));
  }
  const status = response.statusCode ?? 0;
  const source = makeSource(response, headers);
  const body = makeBody(source, signal, limit);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: response.statusMessage ?? '',
    headers,
    redirected,
    url: url.href,
    body,
    async text() {
      const chunks = [];
      for await (const chunk of body) chunks.push(chunk);
      return Buffer.concat(chunks).toString('utf8');
    },
  };
}

/**
 * Read a body to memory under a byte cap, always disposing the stream — even
 * when the reader is already locked, as it is on an over-limit abort.
 */
export async function collectBody(body, { cap = null, signal = null } = {}) {
  let reader = null;
  let finished = false;
  const dispose = async () => {
    if (finished) return;
    finished = true;
    if (reader) {
      try {
        await reader.cancel();
      } catch {}
      try {
        reader.releaseLock();
      } catch {}
      reader = null;
    } else {
      try {
        await body?.cancel?.();
      } catch {}
    }
  };
  try {
    if (!body) throw fail('transport_body', 'response has no body');
    const chunks = [];
    let bytes = 0;
    if (typeof body.getReader === 'function') {
      reader = body.getReader();
      for (;;) {
        assertSignal(signal);
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (cap !== null && bytes > cap) throw fail('transport_too_large', 'response body exceeds maxResponseBytes');
        chunks.push(value);
      }
      finished = true;
      try {
        reader.releaseLock();
      } catch {}
      reader = null;
    } else if (typeof body[Symbol.asyncIterator] === 'function') {
      for await (const value of body) {
        assertSignal(signal);
        bytes += value.length;
        if (cap !== null && bytes > cap) throw fail('transport_too_large', 'response body exceeds maxResponseBytes');
        chunks.push(value);
      }
      finished = true;
    } else {
      throw fail('transport_body', 'response body is not readable');
    }
    return Buffer.concat(chunks.map(chunk => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))), bytes);
  } catch (cause) {
    await dispose();
    throw cause;
  }
}

/** Best-effort disposal for a response body the caller will not read. */
export function disposeBody(body) {
  try {
    const result = body?.cancel?.();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {}
}

/**
 * One HTTP(S) request under the caller's explicit policy. Exactly one request
 * is made: a 3xx is either an error or is handed back untouched.
 *
 * @param {string|URL} input
 * @param {object} [init] fetch-shaped init plus `allowHttp`, `maxResponseBytes`
 *   and `proxies`.
 */
export async function request(input, init = {}) {
  const target = input instanceof URL ? input : new URL(String(input));
  const allowHttp = init.allowHttp === true;
  assertTarget(target, allowHttp);
  const { redirect } = parsePolicy(init);
  const signal = init.signal ?? null;
  const limit = init.maxResponseBytes === undefined ? null : init.maxResponseBytes;
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) throw fail('transport_limit', 'maxResponseBytes must be a non-negative safe integer');
  assertSignal(signal);

  const method = String(init.method ?? 'GET').toUpperCase();
  const headers = toNodeHeaders(headerPairs(init.headers));
  const payload = bodyPayload(init.body);
  const response = await openRequest(target, method, headers, payload, signal);
  const status = response.statusCode ?? 0;
  const rawLocation = response.headers.location;
  const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
  if (REDIRECT_STATUS.has(status) && location != null) {
    if (redirect === 'error') {
      response.destroy();
      throw fail('transport_redirect', `redirect not allowed: ${target.href} -> ${location}`);
    }
  }
  return toResponse(response, target, false, signal, limit);
}

export default request;
