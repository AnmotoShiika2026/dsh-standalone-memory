'use strict';
// M3 pure attendance decision library (lean, stateless).
//
// One verified turn (epoch ms + IANA zone) plus a conservative structured
// intent decides whether to record a department weekend gathering (create),
// change only the owner's attendance (update), retract the owner's latest
// attendance amendment (retract), or answer a later question (inform).
// Prior event rows are already-authorized, scoped candidates from the store.
// There is no I/O, no host clock, no raw text and no persistence; the store
// owns row ids, replay/CAS and the append-only amendment chain.
//
// Attendance is personal: a decline sets `ownerStatus:'not-attending'` while
// the gathering itself stays `eventStatus:'scheduled'`, so a later query sees
// a personal cancellation, not an event cancellation. Illness or any other
// reason is never stored or echoed; `mustNotStore` accompanies every domain
// action. Sources are opaque references copied from an input event row (or
// the caller's `evidence` reference) — the library never invents a source and
// never derives one from text. Dates always resolve in the turn's own zone.
const {
  resolveLocalDate, resolveWeekdayDate, zoneOffsetMinutes,
} = require('./everyday-reminder.cjs');

const SCHEMA = 'everyday-attendance-decision/v1';
const DOMAIN = 'department-weekend-gathering';
const MIN_MS = Date.UTC(2000, 0, 1);
const MAX_MS = Date.UTC(2100, 0, 1);
const WEEKEND = Object.freeze({saturday: 6, sunday: 7});
const OWNER_STATUSES = new Set(['attending', 'not-attending']);
const EVENT_STATUSES = new Set(['scheduled', 'cancelled']);
const ATTENDANCE = new Set(['attending', 'not-attending']);
const ROW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_ENTRIES = 8;
const REASONS = Object.freeze({
  invalidTurnTime: 'invalid-turn-time',
  invalidTimezone: 'invalid-timezone',
  invalidTurnId: 'invalid-turn-id',
  invalidOffset: 'invalid-offset',
  offsetMismatch: 'offset-mismatch',
  invalidIntent: 'invalid-intent',
  unsupportedIntent: 'unsupported-intent',
  unsupportedDomain: 'unsupported-domain',
  notExplicit: 'not-explicit',
  invalidEvidence: 'invalid-evidence',
  invalidEvents: 'invalid-events',
  notAttendance: 'not-attendance',
  ambiguousDate: 'ambiguous-date',
  pastDate: 'past-date',
  notWeekend: 'not-weekend',
  timezoneMismatch: 'timezone-mismatch',
  duplicateEvent: 'duplicate-event',
  missingMatch: 'missing-match',
  ambiguousEvent: 'ambiguous-event',
  noEvent: 'no-event',
  eventCancelled: 'event-cancelled',
  noChange: 'no-change',
  noAmendment: 'no-amendment',
  staleAmendment: 'stale-amendment',
  ambiguousAmendment: 'ambiguous-amendment',
});
// The reason for a decline (for example a cold) is not a durable fact: no
// medical or health profile may be derived from this decision.
const MUST_NOT_STORE = Object.freeze(['medical-condition', 'health-profile', 'illness-record']);
// These actions never move an event out of `scheduled`, and planning is not
// attendance, so the reply must not assert either as done.
const BASE_CLAIMS = Object.freeze(['owner-attended', 'event-cancelled']);
const CANCELLED_CLAIMS = Object.freeze(['owner-attended']);

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function plain(v) {
  if (!isObj(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}
function hasOwn(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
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
function clarify(turn, reason, extra) {
  return answer(turn, 'clarify', {reason, atMost: 0, mustNotClaim: BASE_CLAIMS, ...extra});
}

function validDate(v) {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return t >= MIN_MS && t < MAX_MS && new Date(t).toISOString().slice(0, 10) === v;
}
/** ISO weekday 1=Mon..7=Sun of a local calendar date; date must be valid. */
function weekdayOfDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}
/**
 * Inclusive local-date window for the turn week's Saturday..Sunday, e.g.
 * {start:'2026-12-12', end:'2026-12-13'}. A Sunday turn keeps its own Sunday
 * (the window is the week's, not "the next weekend"). Null if at/zone invalid.
 */
function resolveWeekendWindow(at, timeZone) {
  if (!Number.isSafeInteger(at) || at < MIN_MS || at >= MAX_MS) return null;
  if (zoneOffsetMinutes(at, timeZone) === null) return null;
  const sat = resolveWeekdayDate(at, timeZone, 'saturday', 0);
  const sun = resolveWeekdayDate(at, timeZone, 'sunday', 0);
  return sat && sun ? {start: sat, end: sun} : null;
}
/** The turn week's Saturday and Sunday as local calendar dates. */
function currentWeekend(turn) {
  const w = resolveWeekendWindow(turn.at, turn.timeZone);
  return w ? [w.start, w.end] : null;
}
function byDateSource(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
}
function sortedSources(rows) { return rows.slice().sort(byDateSource).map(r => r.source).slice(0, 3); }

function checkTurn(input) {
  if (!plain(input)) return {ok: false, reason: REASONS.invalidTurnTime};
  if (!Number.isSafeInteger(input.at) || input.at < MIN_MS || input.at >= MAX_MS) return {ok: false, reason: REASONS.invalidTurnTime};
  const offset = zoneOffsetMinutes(input.at, input.timeZone);
  if (offset === null) return {ok: false, reason: REASONS.invalidTimezone};
  if (input.turnId !== undefined && (typeof input.turnId !== 'string' || input.turnId.length === 0 || input.turnId.length > 96)) {
    return {ok: false, reason: REASONS.invalidTurnId};
  }
  if (input.offsetMinutes !== undefined) {
    if (!Number.isSafeInteger(input.offsetMinutes) || Math.abs(input.offsetMinutes) > 14 * 60) return {ok: false, reason: REASONS.invalidOffset};
    if (offset !== input.offsetMinutes) return {ok: false, reason: REASONS.offsetMismatch};
  }
  return {ok: true, at: input.at, timeZone: input.timeZone, turnId: input.turnId ?? null};
}

function checkIntent(intent) {
  if (!plain(intent)) return {ok: false, reason: REASONS.invalidIntent};
  if (intent.kind === 'none') return {ok: true, kind: 'none'};
  if (typeof intent.kind !== 'string') return {ok: false, reason: REASONS.invalidIntent};
  if (intent.domain !== undefined && intent.domain !== DOMAIN) return {ok: false, reason: REASONS.unsupportedDomain};
  if (intent.evidence !== undefined && (typeof intent.evidence !== 'string' || !ROW_ID_RE.test(intent.evidence))) {
    return {ok: false, reason: REASONS.invalidEvidence};
  }
  const evidence = intent.evidence ?? null;
  if (intent.kind === 'event.declare') {
    if (intent.actor !== 'owner' || typeof intent.explicit !== 'boolean') return {ok: false, reason: REASONS.invalidIntent};
    if (intent.idempotencyKey !== undefined && (typeof intent.idempotencyKey !== 'string' || !ROW_ID_RE.test(intent.idempotencyKey))) {
      return {ok: false, reason: REASONS.invalidIntent};
    }
    return {ok: true, kind: 'event.declare', explicit: intent.explicit, due: intent.due, idempotencyKey: intent.idempotencyKey ?? null, evidence};
  }
  if (intent.kind === 'event.update') {
    if (intent.actor !== 'owner' || typeof intent.explicit !== 'boolean') return {ok: false, reason: REASONS.invalidIntent};
    // Attendance is never defaulted: an interpreter that did not decide must abstain.
    if (!ATTENDANCE.has(intent.attendance)) return {ok: false, reason: REASONS.invalidIntent};
    if (intent.source !== undefined && (typeof intent.source !== 'string' || !ROW_ID_RE.test(intent.source))) {
      return {ok: false, reason: REASONS.invalidIntent};
    }
    return {ok: true, kind: 'event.update', explicit: intent.explicit, attendance: intent.attendance, source: intent.source ?? null, match: intent.match, evidence};
  }
  if (intent.kind === 'event.retract') {
    if (intent.actor !== 'owner' || typeof intent.explicit !== 'boolean') return {ok: false, reason: REASONS.invalidIntent};
    if (typeof intent.source !== 'string' || !ROW_ID_RE.test(intent.source)) return {ok: false, reason: REASONS.invalidIntent};
    return {ok: true, kind: 'event.retract', explicit: intent.explicit, source: intent.source, evidence};
  }
  if (intent.kind === 'event.query') {
    if (intent.actor !== 'owner') return {ok: false, reason: REASONS.invalidIntent};
    return {ok: true, kind: 'event.query', match: intent.match};
  }
  return {ok: false, reason: REASONS.unsupportedIntent};
}

/**
 * Normalize already-authorized event rows. Malformed rows are dropped rather
 * than trusted; a non-array `events` is rejected. A row's ownerStatus must
 * agree with the tail of its own amendment history.
 */
function normalizeEvents(turn, events) {
  if (events === undefined) return [];
  if (!Array.isArray(events)) return null;
  const rows = [];
  const seen = new Set();
  for (const raw of events) {
    if (!plain(raw)) continue;
    if (typeof raw.source !== 'string' || !ROW_ID_RE.test(raw.source) || seen.has(raw.source)) continue;
    if (!validDate(raw.date)) continue;
    if (typeof raw.zone !== 'string' || raw.zone.length === 0 || raw.zone.length > 40) continue;
    if (zoneOffsetMinutes(turn.at, raw.zone) === null) continue;
    if (raw.domain !== undefined && raw.domain !== DOMAIN) continue;
    const eventStatus = raw.eventStatus === undefined ? 'scheduled' : raw.eventStatus;
    if (!EVENT_STATUSES.has(eventStatus)) continue;
    const ownerStatus = raw.ownerStatus === undefined ? 'attending' : raw.ownerStatus;
    if (!OWNER_STATUSES.has(ownerStatus)) continue;
    const history = normalizeHistory(raw.history);
    if (history === null) continue;
    if (history.length > 0 && history[history.length - 1].ownerStatus !== ownerStatus) continue;
    seen.add(raw.source);
    rows.push({source: raw.source, date: raw.date, zone: raw.zone, eventStatus, ownerStatus, history});
  }
  return rows;
}
function normalizeHistory(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const h of raw) {
    if (!plain(h)) return null;
    if (typeof h.source !== 'string' || !ROW_ID_RE.test(h.source) || seen.has(h.source)) return null;
    if (!OWNER_STATUSES.has(h.ownerStatus)) return null;
    seen.add(h.source);
    out.push({source: h.source, ownerStatus: h.ownerStatus});
  }
  return out;
}

/** Resolve an advance declaration to one weekend local date, or clarify/none. */
function resolveDue(turn, due) {
  const ambiguous = {ok: false, clarify: true, reason: REASONS.ambiguousDate};
  if (!plain(due)) return ambiguous;
  if (due.timeZone !== undefined && due.timeZone !== turn.timeZone) {
    return {ok: false, clarify: true, reason: REASONS.timezoneMismatch};
  }
  let date = null;
  if (due.date !== undefined) {
    if (!validDate(due.date)) return ambiguous;
    date = due.date;
  } else if (due.weekday !== undefined) {
    if (!hasOwn(WEEKEND, due.weekday)) return {ok: false, clarify: false, reason: REASONS.notWeekend};
    date = resolveWeekdayDate(turn.at, turn.timeZone, due.weekday, due.weekOffset === undefined ? 0 : due.weekOffset);
    if (!date) return ambiguous;
  } else {
    return ambiguous;
  }
  // The domain is fixed: a department weekend gathering cannot land midweek.
  const wd = weekdayOfDate(date);
  if (wd !== 6 && wd !== 7) return {ok: false, clarify: false, reason: REASONS.notWeekend};
  const today = resolveLocalDate(turn.at, turn.timeZone);
  if (!today) return {ok: false, clarify: false, reason: REASONS.invalidTurnTime};
  if (date < today) return {ok: false, clarify: false, reason: REASONS.pastDate};
  return {ok: true, date};
}

/** Resolve a question/decline target to one or two local dates (the weekend). */
function resolveMatch(turn, match) {
  if (match === undefined) return {ok: false, clarify: true, reason: REASONS.missingMatch};
  if (!plain(match)) return {ok: false, clarify: false, reason: REASONS.invalidIntent};
  if (match.date !== undefined) {
    if (!validDate(match.date)) return {ok: false, clarify: false, reason: REASONS.invalidIntent};
    return {ok: true, dates: [match.date]};
  }
  if (match.weekday !== undefined) {
    if (!hasOwn(WEEKEND, match.weekday)) return {ok: false, clarify: false, reason: REASONS.invalidIntent};
    const date = resolveWeekdayDate(turn.at, turn.timeZone, match.weekday, match.weekOffset === undefined ? 0 : match.weekOffset);
    if (!date) return {ok: false, clarify: false, reason: REASONS.invalidIntent};
    return {ok: true, dates: [date]};
  }
  if (match.weekend !== undefined) {
    if (match.weekend !== 'current') return {ok: false, clarify: false, reason: REASONS.invalidIntent};
    const dates = currentWeekend(turn);
    if (!dates) return {ok: false, clarify: false, reason: REASONS.invalidIntent};
    return {ok: true, dates};
  }
  return {ok: false, clarify: true, reason: REASONS.missingMatch};
}

function declareIntent(turn, it, rows) {
  if (!it.explicit) return answer(turn, 'none', {reason: REASONS.notExplicit});
  const due = resolveDue(turn, it.due);
  if (!due.ok) return due.clarify ? clarify(turn, due.reason) : answer(turn, 'none', {reason: due.reason});
  const key = it.idempotencyKey ?? `${DOMAIN}-${due.date}`;
  if (!ROW_ID_RE.test(key)) return answer(turn, 'none', {reason: REASONS.invalidIntent});
  const duplicate = rows.find(r => r.date === due.date && r.zone === turn.timeZone);
  if (duplicate) return answer(turn, 'none', {reason: REASONS.duplicateEvent, source: duplicate.source});
  return answer(turn, 'create', {
    domain: DOMAIN, date: due.date, zone: turn.timeZone,
    ownerStatus: 'attending', eventStatus: 'scheduled',
    key, evidence: it.evidence, mustNotStore: MUST_NOT_STORE, mustNotClaim: BASE_CLAIMS,
  });
}

function applyUpdate(turn, it, event) {
  if (event.eventStatus === 'cancelled') return answer(turn, 'none', {reason: REASONS.eventCancelled, source: event.source});
  if (event.ownerStatus === it.attendance) {
    return answer(turn, 'none', {reason: REASONS.noChange, source: event.source, ownerStatus: event.ownerStatus});
  }
  return answer(turn, 'update', {
    source: event.source, domain: DOMAIN, date: event.date, zone: event.zone,
    ownerStatus: it.attendance, eventStatus: event.eventStatus,
    previousOwnerStatus: event.ownerStatus,
    evidence: it.evidence, mustNotStore: MUST_NOT_STORE, mustNotClaim: BASE_CLAIMS,
  });
}

function updateIntent(turn, it, rows) {
  if (!it.explicit) return answer(turn, 'none', {reason: REASONS.notExplicit});
  if (!rows.length) return answer(turn, 'none', {reason: REASONS.noEvent});
  if (it.source) {
    const hit = rows.find(r => r.source === it.source);
    if (!hit) return answer(turn, 'none', {reason: REASONS.noEvent});
    if (hit.zone !== turn.timeZone) return answer(turn, 'none', {reason: REASONS.timezoneMismatch});
    return applyUpdate(turn, it, hit);
  }
  const zoneRows = rows.filter(r => r.zone === turn.timeZone);
  if (!zoneRows.length) return answer(turn, 'none', {reason: REASONS.timezoneMismatch});
  const match = resolveMatch(turn, it.match);
  if (!match.ok) {
    return match.clarify
      ? clarify(turn, match.reason, {candidates: sortedSources(zoneRows)})
      : answer(turn, 'none', {reason: match.reason});
  }
  const matched = zoneRows.filter(r => match.dates.includes(r.date));
  if (!matched.length) return answer(turn, 'none', {reason: REASONS.noEvent});
  // Two plausible gatherings: abstain and ask, never write to one of them.
  if (matched.length > 1) return clarify(turn, REASONS.ambiguousEvent, {candidates: sortedSources(matched)});
  return applyUpdate(turn, it, matched[0]);
}

function retractIntent(turn, it, rows) {
  if (!it.explicit) return answer(turn, 'none', {reason: REASONS.notExplicit});
  const hits = rows.filter(r => r.history.some(h => h.source === it.source));
  if (!hits.length) return answer(turn, 'none', {reason: REASONS.noAmendment});
  if (hits.length > 1) return clarify(turn, REASONS.ambiguousAmendment, {candidates: sortedSources(hits)});
  const event = hits[0];
  if (event.zone !== turn.timeZone) return answer(turn, 'none', {reason: REASONS.timezoneMismatch});
  if (event.eventStatus === 'cancelled') return answer(turn, 'none', {reason: REASONS.eventCancelled, source: event.source});
  const idx = event.history.findIndex(h => h.source === it.source);
  if (idx !== event.history.length - 1) {
    return answer(turn, 'none', {reason: REASONS.staleAmendment, source: event.source, amendment: it.source});
  }
  // Only a declared gathering exists as a base row, and declaration is a plan
  // to attend; retracting the first amendment therefore restores that plan.
  const restored = idx === 0 ? 'attending' : event.history[idx - 1].ownerStatus;
  if (restored === event.ownerStatus) return answer(turn, 'none', {reason: REASONS.noChange, source: event.source});
  return answer(turn, 'retract', {
    source: event.source, amendment: it.source, domain: DOMAIN,
    date: event.date, zone: event.zone,
    ownerStatus: restored, eventStatus: event.eventStatus,
    previousOwnerStatus: event.ownerStatus,
    evidence: it.evidence, mustNotStore: MUST_NOT_STORE, mustNotClaim: BASE_CLAIMS,
  });
}

function queryIntent(turn, it, rows) {
  if (!rows.length) return answer(turn, 'none', {reason: REASONS.noEvent});
  const zoneRows = rows.filter(r => r.zone === turn.timeZone);
  if (!zoneRows.length) return answer(turn, 'none', {reason: REASONS.timezoneMismatch});
  const match = resolveMatch(turn, it.match);
  if (!match.ok) {
    return match.clarify
      ? clarify(turn, match.reason, {candidates: sortedSources(zoneRows)})
      : answer(turn, 'none', {reason: match.reason});
  }
  const matched = zoneRows.filter(r => match.dates.includes(r.date)).sort(byDateSource);
  if (!matched.length) return answer(turn, 'none', {reason: REASONS.noEvent});
  const entries = matched.slice(0, MAX_ENTRIES).map(r => ({
    source: r.source, date: r.date, ownerStatus: r.ownerStatus, eventStatus: r.eventStatus,
  }));
  const single = entries.length === 1 ? entries[0] : null;
  return answer(turn, 'inform', {
    domain: DOMAIN, zone: turn.timeZone,
    date: single ? single.date : null,
    entries,
    ownerStatus: single ? single.ownerStatus : null,
    eventStatus: single ? single.eventStatus : null,
    truncated: matched.length > MAX_ENTRIES,
    mustNotStore: MUST_NOT_STORE,
    mustNotClaim: entries.every(e => e.eventStatus !== 'cancelled') ? BASE_CLAIMS : CANCELLED_CLAIMS,
  });
}

/**
 * Pure decision for one verified turn. Returns one explicit action for the
 * store to apply; never throws, never mutates inputs, and fails closed.
 */
function decideAttendance(input) {
  if (!plain(input)) return nope(REASONS.invalidTurnTime);
  const turn = checkTurn(input);
  if (!turn.ok) return nope(turn.reason);
  const it = checkIntent(input.intent);
  if (!it.ok) return nope(it.reason);
  if (it.kind === 'none') return answer(turn, 'none', {reason: REASONS.notAttendance});
  const rows = normalizeEvents(turn, input.events);
  if (rows === null) return nope(REASONS.invalidEvents);
  if (it.kind === 'event.declare') return declareIntent(turn, it, rows);
  if (it.kind === 'event.update') return updateIntent(turn, it, rows);
  if (it.kind === 'event.retract') return retractIntent(turn, it, rows);
  return queryIntent(turn, it, rows);
}

module.exports = {
  SCHEMA, DOMAIN, REASONS, MUST_NOT_STORE, BASE_CLAIMS,
  decideAttendance, resolveWeekendWindow,
};
