'use strict';
// M2 pure contextual reminder decision library (lean, stateless).
//
// Input is a verified native turn (epoch ms + IANA zone, optionally the native
// turn id and the zone offset the host observed) plus a structured intent that
// a conservative interpreter or an LLM produced. Output is an explicit,
// deterministic action for the caller's store to apply:
//
//   {action:'create', date, zone, condition, subject, subjectKind, key}
//   {action:'claim', source, sources, date, zone, ...}   // due reminder rows
//   {action:'cancel', source, key}
//   {action:'clarify', reason, candidates?}
//   {action:'none', reason}
//
// No I/O, no host clock, no raw text, no persistence: SQLite (or any store)
// owns replay/CAS and row ids; `pending` carries already-authorized, scoped
// candidate rows. Dates are never guessed: an undated, past, same-day
// condition-less or cross-timezone due is a clarify/none, never a create.
// Reminders are only claimed for today's local date in the turn's own zone and
// at most once per task; the returned `key` is the idempotency handle the store
// must enforce uniquely per scope. Replies must never assert a verified parcel
// arrival, hence `mustNotClaim` is attached to every domain action.
const SCHEMA = 'everyday-reminder-decision/v1';
const MIN_MS = Date.UTC(2000, 0, 1);
const MAX_MS = Date.UTC(2100, 0, 1);
const DAY = 86400000;
const WEEKDAYS = Object.freeze({
  monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7,
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7,
});
const SIGNALS = new Set(['commute-window', 'off-work']);
const CONDITIONS = new Set(['after-work']);
const SUBJECT_KINDS = new Set(['parcel', 'general']);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ROW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const REASONS = Object.freeze({
  ambiguousDate: 'ambiguous-date',
  pastDate: 'past-date',
  timezoneMismatch: 'timezone-mismatch',
  invalidDue: 'invalid-due',
  invalidIntent: 'invalid-intent',
  unsupportedIntent: 'unsupported-intent',
  notExplicit: 'not-explicit',
  relayed: 'relayed-third-party',
  duplicate: 'duplicate',
  wrongDay: 'wrong-day',
  notDue: 'not-due',
  noLiveCandidate: 'no-live-candidate',
  ambiguousCancel: 'ambiguous-cancel',
  alreadyResolved: 'already-resolved',
  notReminder: 'not-reminder',
  invalidPending: 'invalid-pending',
  invalidTurnTime: 'invalid-turn-time',
  invalidTurnId: 'invalid-turn-id',
  invalidTimezone: 'invalid-timezone',
  invalidOffset: 'invalid-offset',
  offsetMismatch: 'offset-mismatch',
});
// Forbid asserting completion or a verified parcel arrival as fact. The reply
// layer may still say "记得取快递" — it just cannot claim the parcel is here.
const BASE_CLAIMS = Object.freeze(['todo-completed', 'parcel-arrived', 'parcel-verified']);

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function plain(v) {
  if (!isObj(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}
function deepFreeze(v) {
  if (Array.isArray(v)) return Object.freeze(v.map(deepFreeze));
  if (plain(v)) return Object.freeze(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepFreeze(x)])));
  return v;
}
function answer(turn, action, fields) {
  const out = {schema: SCHEMA, action, ...fields};
  if (turn && turn.turnId !== null) out.turnId = turn.turnId;
  return deepFreeze(out);
}
function nope(reason, fields) { return answer(null, 'none', {reason, ...fields}); }

const formatters = new Map();
function formatter(zone) {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 40) return null;
  if (formatters.has(zone)) return formatters.get(zone);
  let f = null;
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch { f = null; }
  formatters.set(zone, f);
  return f;
}
function partsAt(ms, zone) {
  const f = formatter(zone);
  if (!f || !Number.isSafeInteger(ms)) return null;
  const p = {};
  for (const part of f.formatToParts(new Date(ms))) p[part.type] = part.value;
  return p;
}
/** Local calendar date "YYYY-MM-DD" at epoch ms in zone; null if unresolvable or out of 2000..2099. */
function resolveLocalDate(ms, zone) {
  if (!Number.isSafeInteger(ms) || ms < MIN_MS || ms >= MAX_MS) return null;
  const p = partsAt(ms, zone);
  if (!p || !p.year) return null;
  const y = Number(p.year);
  if (!(y >= 2000 && y < 2100)) return null;
  return `${p.year}-${p.month}-${p.day}`;
}
/** Local ISO weekday 1=Mon..7=Sun at epoch ms in zone; null if unresolvable. */
function resolveWeekday(ms, zone) {
  const date = resolveLocalDate(ms, zone);
  if (!date) return null;
  const [y, m, d] = date.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}
/**
 * Date of `weekday` in the ISO week `weekOffset` weeks after the turn's own
 * Monday-based week (0 = this week, 1 = next). Returns "YYYY-MM-DD" or null.
 */
function resolveWeekdayDate(ms, zone, weekday, weekOffset = 0) {
  const wd = WEEKDAYS[weekday];
  const today = resolveWeekday(ms, zone);
  const date = resolveLocalDate(ms, zone);
  if (!wd || !today || !date) return null;
  if (!Number.isSafeInteger(weekOffset) || weekOffset < 0 || weekOffset > 3) return null;
  const [y, m, d] = date.split('-').map(Number);
  const out = new Date(Date.UTC(y, m - 1, d) + (weekOffset * 7 + (wd - today)) * DAY).toISOString().slice(0, 10);
  return out >= '2000-01-01' && out < '2100-01-01' ? out : null;
}
/** Zone offset in minutes east of UTC at epoch ms (Asia/Shanghai -> 480); null if unknown. */
function zoneOffsetMinutes(ms, zone) {
  if (!Number.isSafeInteger(ms)) return null;
  const p = partsAt(ms, zone);
  if (!p) return null;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUTC - (ms - (ms % 1000))) / 60000);
}
function validDate(v) {
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return t >= MIN_MS && t < MAX_MS && new Date(t).toISOString().slice(0, 10) === v;
}

function checkTurn(input) {
  if (!plain(input)) return {ok: false, reason: REASONS.invalidTurnTime};
  if (!Number.isSafeInteger(input.at) || input.at < MIN_MS || input.at >= MAX_MS) return {ok: false, reason: REASONS.invalidTurnTime};
  if (!formatter(input.timeZone)) return {ok: false, reason: REASONS.invalidTimezone};
  if (input.turnId !== undefined && (typeof input.turnId !== 'string' || input.turnId.length === 0 || input.turnId.length > 96)) {
    return {ok: false, reason: REASONS.invalidTurnId};
  }
  if (input.offsetMinutes !== undefined) {
    if (!Number.isSafeInteger(input.offsetMinutes) || Math.abs(input.offsetMinutes) > 14 * 60) return {ok: false, reason: REASONS.invalidOffset};
    if (zoneOffsetMinutes(input.at, input.timeZone) !== input.offsetMinutes) return {ok: false, reason: REASONS.offsetMismatch};
  }
  return {
    ok: true, at: input.at, timeZone: input.timeZone,
    turnId: input.turnId ?? null, offsetMinutes: input.offsetMinutes ?? null,
  };
}

function checkIntent(intent) {
  if (!plain(intent)) return {ok: false, reason: REASONS.invalidIntent};
  if (intent.kind === 'none') return {ok: true, kind: 'none'};
  if (intent.kind === 'todo.request') {
    if (intent.actor !== 'owner' && intent.actor !== 'third-party') return {ok: false, reason: REASONS.invalidIntent};
    if (typeof intent.subject !== 'string' || intent.subject.trim().length === 0 || intent.subject.length > 120) return {ok: false, reason: REASONS.invalidIntent};
    const subjectKind = intent.subjectKind === undefined ? 'general' : intent.subjectKind;
    if (!SUBJECT_KINDS.has(subjectKind)) return {ok: false, reason: REASONS.invalidIntent};
    // A mutation needs a verified native owner turn; the interpreter must say so
    // explicitly, so a missing flag never defaults to permission.
    if (typeof intent.explicit !== 'boolean') return {ok: false, reason: REASONS.invalidIntent};
    if (intent.idempotencyKey !== undefined && !ROW_ID_RE.test(intent.idempotencyKey)) return {ok: false, reason: REASONS.invalidIntent};
    return {
      ok: true, kind: 'todo.request', actor: intent.actor, subject: intent.subject.trim(), subjectKind,
      explicit: intent.explicit,
      idempotencyKey: intent.idempotencyKey ?? null, due: intent.due,
    };
  }
  if (intent.kind === 'todo.cancel') {
    if (intent.actor !== 'owner') return {ok: false, reason: REASONS.invalidIntent};
    if (typeof intent.explicit !== 'boolean') return {ok: false, reason: REASONS.invalidIntent};
    const ref = intent.source ?? intent.ref;
    if (ref !== undefined && (typeof ref !== 'string' || !ROW_ID_RE.test(ref))) return {ok: false, reason: REASONS.invalidIntent};
    if (intent.subjectKind !== undefined && !SUBJECT_KINDS.has(intent.subjectKind)) return {ok: false, reason: REASONS.invalidIntent};
    return {ok: true, kind: 'todo.cancel', source: ref ?? null, subjectKind: intent.subjectKind ?? null, explicit: intent.explicit};
  }
  if (intent.kind === 'context.signal') {
    // Only the owner's own verified turn may claim/remind; a relayed signal is
    // just conversation and must not trigger an owner todo.
    if (intent.actor !== 'owner') return {ok: false, reason: REASONS.invalidIntent};
    if (!SIGNALS.has(intent.signal)) return {ok: false, reason: REASONS.invalidIntent};
    if (intent.source !== undefined && (typeof intent.source !== 'string' || !ROW_ID_RE.test(intent.source))) return {ok: false, reason: REASONS.invalidIntent};
    return {ok: true, kind: 'context.signal', signal: intent.signal, source: intent.source ?? null};
  }
  return {ok: false, reason: REASONS.unsupportedIntent};
}

/** Resolve an intent's due description to an absolute date in the turn zone (or clarify). */
function resolveDue(at, timeZone, due) {
  const ambiguous = {ok: false, clarify: true, reason: REASONS.ambiguousDate};
  if (!plain(due)) return ambiguous;
  if (due.timeZone !== undefined) {
    if (!formatter(due.timeZone) || due.timeZone !== timeZone) return {ok: false, clarify: true, reason: REASONS.timezoneMismatch};
  }
  let date = null;
  if (due.date !== undefined) {
    if (typeof due.date !== 'string' || !validDate(due.date)) return ambiguous;
    date = due.date;
  } else if (due.weekday !== undefined) {
    date = resolveWeekdayDate(at, timeZone, due.weekday, due.weekOffset === undefined ? 0 : due.weekOffset);
    if (!date) return ambiguous;
  } else {
    return ambiguous;
  }
  let condition = null;
  if (due.condition !== undefined && due.condition !== null) {
    if (!CONDITIONS.has(due.condition)) return {ok: false, clarify: false, reason: REASONS.invalidDue};
    condition = due.condition;
  }
  const today = resolveLocalDate(at, timeZone);
  if (!today) return {ok: false, clarify: false, reason: REASONS.invalidTurnTime};
  if (date < today) return {ok: false, clarify: true, reason: REASONS.pastDate};
  if (date === today && !condition) return ambiguous;
  return {ok: true, date, zone: timeZone, condition};
}

function normalizePending(pending) {
  if (pending === undefined) return [];
  if (!Array.isArray(pending)) return null;
  const rows = [];
  for (const raw of pending) {
    if (!plain(raw)) continue;
    const source = typeof raw.source === 'string' && ROW_ID_RE.test(raw.source) ? raw.source : null;
    const date = typeof raw.date === 'string' && validDate(raw.date) ? raw.date : null;
    const zone = formatter(raw.zone) ? raw.zone : null;
    if (!source || !date || !zone) continue;
    let condition = null;
    if (raw.condition !== undefined && raw.condition !== null) {
      if (!CONDITIONS.has(raw.condition)) continue;
      condition = raw.condition;
    }
    let subjectKind = null;
    if (raw.subjectKind !== undefined && raw.subjectKind !== null) {
      if (!SUBJECT_KINDS.has(raw.subjectKind)) continue;
      subjectKind = raw.subjectKind;
    }
    let key = null;
    const rawKey = raw.key ?? raw.idempotencyKey;
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== 'string' || !ROW_ID_RE.test(rawKey)) continue;
      key = rawKey;
    }
    const status = raw.status === undefined ? 'open' : raw.status;
    if (status !== 'open' && status !== 'cancelled' && status !== 'done') continue;
    rows.push({source, date, zone, condition, subjectKind, key, live: status === 'open' && raw.claimed !== true});
  }
  return rows;
}

function createIntent(turn, it, rows) {
  if (!it.explicit) return answer(turn, 'none', {reason: REASONS.notExplicit});
  if (it.actor === 'third-party') return answer(turn, 'none', {reason: REASONS.relayed, mustNotClaim: BASE_CLAIMS});
  const due = resolveDue(turn.at, turn.timeZone, it.due);
  if (!due.ok) {
    return due.clarify
      ? answer(turn, 'clarify', {reason: due.reason, mustNotClaim: BASE_CLAIMS})
      : answer(turn, 'none', {reason: due.reason});
  }
  const key = it.idempotencyKey ?? `${it.subjectKind}-${due.date}-${due.condition === 'after-work' ? 'commute' : 'at'}`;
  if (!ROW_ID_RE.test(key)) return answer(turn, 'none', {reason: REASONS.invalidIntent});
  const duplicate = rows.find(r => r.live && r.key === key);
  if (duplicate) return answer(turn, 'none', {reason: REASONS.duplicate, source: duplicate.source, key});
  return answer(turn, 'create', {
    subject: it.subject, subjectKind: it.subjectKind, date: due.date, zone: due.zone,
    condition: due.condition, key, mustNotClaim: BASE_CLAIMS,
  });
}

function claimIntent(turn, it, rows) {
  const today = resolveLocalDate(turn.at, turn.timeZone);
  const live = rows.filter(r => r.live);
  if (!live.length) return answer(turn, 'none', {reason: REASONS.noLiveCandidate, atMost: 0});
  const zoneRows = live.filter(r => r.zone === turn.timeZone);
  if (!zoneRows.length) return answer(turn, 'none', {reason: REASONS.timezoneMismatch, atMost: 0});
  let pool = zoneRows;
  if (it.source) {
    const exact = zoneRows.find(r => r.source === it.source);
    if (!exact) return answer(turn, 'none', {reason: REASONS.noLiveCandidate, atMost: 0});
    pool = [exact];
  }
  const todays = pool.filter(r => r.date === today);
  if (!todays.length) return answer(turn, 'none', {reason: REASONS.wrongDay, atMost: 0});
  // A due condition names the window ("after-work"); a turn signal names how
  // the owner reported entering it ("commute-window"/"off-work"), so both
  // real off-work signals satisfy the after-work condition.
  const matching = todays
    .filter(r => !r.condition || (r.condition === 'after-work' && SIGNALS.has(it.signal)))
    .sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
  if (!matching.length) return answer(turn, 'none', {reason: REASONS.notDue, atMost: 0});
  const seen = new Set();
  const eligible = matching.filter(r => {
    const k = r.key ?? r.source;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return answer(turn, 'claim', {
    source: eligible[0].source, sources: eligible.map(r => r.source),
    date: today, zone: turn.timeZone, reason: it.signal,
    atMost: 1, mustNotClaim: BASE_CLAIMS,
  });
}

function cancelIntent(turn, it, rows) {
  if (!it.explicit) return answer(turn, 'none', {reason: REASONS.notExplicit});
  const live = rows.filter(r => r.live);
  if (it.source) {
    const hit = rows.find(r => r.source === it.source);
    if (!hit) return answer(turn, 'none', {reason: REASONS.noLiveCandidate});
    if (!hit.live) return answer(turn, 'none', {reason: REASONS.alreadyResolved, source: hit.source});
    return answer(turn, 'cancel', {source: hit.source, key: hit.key, mustNotClaim: BASE_CLAIMS});
  }
  const pool = live.filter(r => !it.subjectKind || !r.subjectKind || r.subjectKind === it.subjectKind);
  if (!pool.length) return answer(turn, 'none', {reason: REASONS.noLiveCandidate});
  if (pool.length > 1) {
    return answer(turn, 'clarify', {
      reason: REASONS.ambiguousCancel,
      candidates: pool.map(r => r.source).sort().slice(0, 2),
      mustNotClaim: BASE_CLAIMS,
    });
  }
  return answer(turn, 'cancel', {source: pool[0].source, key: pool[0].key, mustNotClaim: BASE_CLAIMS});
}

/**
 * Pure decision for one verified turn. Returns one explicit action for the
 * store to apply; never throws, never mutates inputs, and fails closed.
 */
function decideReminder(input) {
  if (!plain(input)) return nope(REASONS.invalidTurnTime);
  const turn = checkTurn(input);
  if (!turn.ok) return nope(turn.reason);
  const it = checkIntent(input.intent);
  if (!it.ok) return nope(it.reason);
  const rows = normalizePending(input.pending);
  if (rows === null) return nope(REASONS.invalidPending);
  if (it.kind === 'none') return answer(turn, 'none', {reason: REASONS.notReminder});
  if (it.kind === 'todo.request') return createIntent(turn, it, rows);
  if (it.kind === 'todo.cancel') return cancelIntent(turn, it, rows);
  return claimIntent(turn, it, rows);
}

module.exports = {
  SCHEMA, REASONS, BASE_CLAIMS,
  decideReminder,
  resolveLocalDate, resolveWeekday, resolveWeekdayDate, zoneOffsetMinutes,
};
