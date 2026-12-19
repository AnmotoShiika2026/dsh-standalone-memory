'use strict';
// Bounded, content-free health for archive and automatic recall.
//
// Scope rules:
// - Counters live per host context AND per live session INSTANCE. Two contexts,
//   two sessions, or a replaced session object never share a count.
// - Fixed enums only. No raw text, query, path, session id, event seq, error
//   message, stack, or arbitrary error code is stored or returned.
// - Reads (snapshot) do no storage or host work and never create an entry.
// - Counters are plain integers bounded by Number.MAX_SAFE_INTEGER.

export const OUTCOMES = Object.freeze(['ok', 'disabled', 'policy', 'no_match', 'no_attempt', 'error', 'partial']);
export const AREAS = Object.freeze(['archive', 'recall']);
export const CODES = Object.freeze([
  'aborted',
  'host_unavailable',
  'invalid_request',
  'storage_busy',
  'storage_corrupt',
  'storage_unavailable',
  'unknown',
  'verification_failed',
]);

const VERSION = 1;
const isKey = value => value !== null && (typeof value === 'object' || typeof value === 'function');
const contexts = new WeakMap(); // host context -> { sessions: WeakMap }

function emptyArea() {
  const area = {};
  for (const outcome of OUTCOMES) area[outcome] = 0;
  return area;
}
function emptyCodes() {
  const codes = {};
  for (const code of CODES) codes[code] = 0;
  return codes;
}
const WRITE_OUTCOMES = ['written','policy','duplicate','unverified'];
const emptyWrites = () => Object.fromEntries(WRITE_OUTCOMES.map(k=>[k,0]));
function emptySnapshot() {
  return { version: VERSION, areas: { archive: emptyArea(), recall: emptyArea() }, codes: { archive: emptyCodes(), recall: emptyCodes() }, archiveWrites:{user:emptyWrites(),assistant:emptyWrites()} };
}
function fresh() {
  return { areas: { archive: emptyArea(), recall: emptyArea() }, codes: { archive: emptyCodes(), recall: emptyCodes() }, archiveWrites:{user:emptyWrites(),assistant:emptyWrites()} };
}

// Node SQLite primary result codes. Extended codes (e.g. 517 BUSY_RECOVERY)
// share (code & 0xff); classify the primary code so the generic JS wrapper
// code ERR_SQLITE_ERROR can never mask a busy/corrupt result.
const PRIMARY = new Map([
  [5, 'storage_busy'],
  [6, 'storage_busy'],
  [11, 'storage_corrupt'],
  [26, 'storage_corrupt'],
  [3, 'storage_unavailable'],
  [8, 'storage_unavailable'],
  [10, 'storage_unavailable'],
  [13, 'storage_unavailable'],
  [14, 'storage_unavailable'],
  [21, 'storage_unavailable'],
]);
const SQLITE_STRING = new Map([
  ['SQLITE_BUSY', 'storage_busy'],
  ['SQLITE_LOCKED', 'storage_busy'],
  ['SQLITE_BUSY_RECOVERY', 'storage_busy'],
  ['SQLITE_BUSY_SNAPSHOT', 'storage_busy'],
  ['SQLITE_BUSY_TIMEOUT', 'storage_busy'],
  ['SQLITE_CORRUPT', 'storage_corrupt'],
  ['SQLITE_NOTADB', 'storage_corrupt'],
  ['SQLITE_CANTOPEN', 'storage_unavailable'],
  ['SQLITE_IOERR', 'storage_unavailable'],
  ['SQLITE_FULL', 'storage_unavailable'],
  ['SQLITE_READONLY', 'storage_unavailable'],
  ['SQLITE_PERM', 'storage_unavailable'],
  ['SQLITE_PROTOCOL', 'storage_unavailable'],
  ['SQLITE_NOMEM', 'storage_busy'],
]);
const SYSCALL = new Map([
  ['EBUSY', 'storage_busy'],
  ['EDEADLK', 'storage_busy'],
  ['EMFILE', 'storage_busy'],
  ['ENFILE', 'storage_busy'],
  ['ENOMEM', 'storage_busy'],
  ['EAGAIN', 'storage_busy'],
  ['EACCES', 'storage_unavailable'],
  ['EPERM', 'storage_unavailable'],
  ['ENOENT', 'storage_unavailable'],
  ['ENOTDIR', 'storage_unavailable'],
  ['EISDIR', 'storage_unavailable'],
  ['EROFS', 'storage_unavailable'],
  ['ENOSPC', 'storage_unavailable'],
  ['EDQUOT', 'storage_unavailable'],
  ['EIO', 'storage_unavailable'],
]);

export function failureCode(error) {
  try {
    if (!isKey(error)) return 'unknown';
    const name = typeof error.name === 'string' ? error.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') return 'aborted';
    const errcode = typeof error.errcode === 'number' ? error.errcode : typeof error.errno === 'number' ? error.errno : null;
    if (errcode !== null && Number.isSafeInteger(errcode) && errcode > 0 && errcode < 0x100000) {
      const primary = PRIMARY.get(errcode & 0xff);
      if (primary) return primary;
    }
    const code = typeof error.code === 'string' ? error.code : '';
    if (SQLITE_STRING.has(code)) return SQLITE_STRING.get(code);
    if (SYSCALL.has(code)) return SYSCALL.get(code);
    // Generic wrappers only after numeric evidence (busy/corrupt) was considered.
    if (code === 'ERR_SQLITE_ERROR') return 'storage_unavailable';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function healthFor(context) {
  if (!isKey(context)) throw TypeError('A host context is required.');
  let registry = contexts.get(context);
  if (!registry) contexts.set(context, registry = { sessions: new WeakMap() });
  const counter = session => {
    if (!isKey(session)) return undefined;
    let state = registry.sessions.get(session);
    if (!state) registry.sessions.set(session, state = fresh());
    return state;
  };
  function record(session, area, outcome, code) {
    if (!isKey(session) || !AREAS.includes(area) || !OUTCOMES.includes(outcome)) return false;
    if (code !== undefined && !CODES.includes(code)) return false;
    const state = counter(session);
    if (!state) return false;
    const slot = state.areas[area];
    slot[outcome] = Math.min(slot[outcome] + 1, Number.MAX_SAFE_INTEGER);
    if (code) state.codes[area][code] = Math.min(state.codes[area][code] + 1, Number.MAX_SAFE_INTEGER);
    return true;
  }
  return Object.freeze({
    version: VERSION,
    record,
    archiveWrite(session,role,outcome) {
      if (!['user','assistant'].includes(role) || !WRITE_OUTCOMES.includes(outcome)) return false;
      const state=counter(session);if(!state)return false;
      const slot=state.archiveWrites[role];slot[outcome]=Math.min(slot[outcome]+1,Number.MAX_SAFE_INTEGER);
      return true;
    },
    // Classify a thrown host/storage failure without retaining the error.
    failure(session, area, error) {
      return record(session, area, 'error', failureCode(error));
    },
    snapshot(session) {
      const state = isKey(session) ? registry.sessions.get(session) : undefined;
      if (!state) return emptySnapshot();
      return {
        version: VERSION,
        areas: { archive: { ...state.areas.archive }, recall: { ...state.areas.recall } },
        codes: { archive: { ...state.codes.archive }, recall: { ...state.codes.recall } },
        archiveWrites: {user:{...state.archiveWrites.user},assistant:{...state.archiveWrites.assistant}},
      };
    },
  });
}
