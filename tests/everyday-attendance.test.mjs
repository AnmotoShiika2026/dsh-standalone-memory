// M3 everyday attendance: pure decision tests. Synthetic dev scenarios only —
// no host, no model, no persistence, no clock read. The store owns scope, CAS,
// row ids and the append-only amendment chain; this library only answers what
// one verified owner turn does with already-authorized event rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, DOMAIN, REASONS, MUST_NOT_STORE, BASE_CLAIMS,
  decideAttendance, resolveWeekendWindow,
} from '../modules/everyday/everyday-attendance.cjs';

const ZONE = 'Asia/Shanghai';
const MON = Date.parse('2026-12-07T20:00:00+08:00');
const THU = Date.parse('2026-12-10T12:00:00+08:00');
const FRI = Date.parse('2026-12-11T18:05:00+08:00');
const SAT = Date.parse('2026-12-12T10:00:00+08:00');
const SUN = Date.parse('2026-12-13T09:00:00+08:00');

const event = (over = {}) => ({
  source: 'arc-0001', date: '2026-12-13', zone: ZONE,
  eventStatus: 'scheduled', ownerStatus: 'attending', ...over,
});
const declare = (over = {}) => ({
  kind: 'event.declare', actor: 'owner', explicit: true,
  due: {weekday: 'sunday', weekOffset: 0}, ...over,
});
const decline = (over = {}) => ({
  kind: 'event.update', actor: 'owner', explicit: true,
  attendance: 'not-attending', match: {weekend: 'current'}, ...over,
});
const retract = (over = {}) => ({kind: 'event.retract', actor: 'owner', explicit: true, source: 'arc-a1', ...over});
const query = (over = {}) => ({
  kind: 'event.query', actor: 'owner', match: {weekday: 'sunday', weekOffset: 0}, ...over,
});
const decide = (at, intent, events, extra = {}) => decideAttendance({at, timeZone: ZONE, intent, events, ...extra});

test('constants and reply constraints are frozen', () => {
  assert.equal(SCHEMA, 'everyday-attendance-decision/v1');
  assert.equal(DOMAIN, 'department-weekend-gathering');
  assert.ok(Object.isFrozen(REASONS));
  assert.ok(Object.isFrozen(MUST_NOT_STORE));
  assert.ok(MUST_NOT_STORE.includes('medical-condition'));
  assert.ok(BASE_CLAIMS.includes('event-cancelled'));
});

test('the weekend window helper returns the week Sat/Sun, including a Sunday turn', () => {
  assert.deepEqual(resolveWeekendWindow(FRI, ZONE), {start: '2026-12-12', end: '2026-12-13'});
  assert.deepEqual(resolveWeekendWindow(SAT, ZONE), {start: '2026-12-12', end: '2026-12-13'});
  assert.deepEqual(resolveWeekendWindow(SUN, ZONE), {start: '2026-12-12', end: '2026-12-13'});
  assert.deepEqual(resolveWeekendWindow(MON, ZONE), {start: '2026-12-12', end: '2026-12-13'});
  assert.deepEqual(resolveWeekendWindow(Date.parse('2026-12-14T09:00:00+08:00'), ZONE), {start: '2026-12-19', end: '2026-12-20'});
  assert.equal(resolveWeekendWindow(FRI, 'Not/AZone'), null);
  assert.equal(resolveWeekendWindow('now', ZONE), null);
});

test('declaring Sunday from Monday creates one scheduled gathering the owner plans to attend', () => {
  const d = decide(MON, declare());
  assert.equal(d.action, 'create');
  assert.equal(d.schema, SCHEMA);
  assert.equal(d.domain, DOMAIN);
  assert.equal(d.date, '2026-12-13');
  assert.equal(d.zone, ZONE);
  assert.equal(d.ownerStatus, 'attending');
  assert.equal(d.eventStatus, 'scheduled');
  assert.equal(d.key, 'department-weekend-gathering-2026-12-13');
  assert.equal(d.source, undefined);
  assert.equal(d.evidence, null);
  assert.deepEqual(d.mustNotStore, MUST_NOT_STORE);
  assert.deepEqual(d.mustNotClaim, BASE_CLAIMS);
  assert.ok(Object.isFrozen(d));
});

test('a Friday turn resolves the same local Sunday date', () => {
  const d = decide(FRI, declare());
  assert.equal(d.action, 'create');
  assert.equal(d.date, '2026-12-13');
});

test('a same-day declaration on Sunday is still a valid plan', () => {
  const d = decide(SUN, declare());
  assert.equal(d.action, 'create');
  assert.equal(d.date, '2026-12-13');
});

test('next weekend resolves by local week offset, and custom keys are accepted', () => {
  const d = decide(MON, declare({due: {weekday: 'sunday', weekOffset: 1}, idempotencyKey: 'arc-k1'}));
  assert.equal(d.action, 'create');
  assert.equal(d.date, '2026-12-20');
  assert.equal(d.key, 'arc-k1');
});

test('a declared Saturday gathering is in-domain too', () => {
  const d = decide(MON, declare({due: {date: '2026-12-12'}}));
  assert.equal(d.action, 'create');
  assert.equal(d.date, '2026-12-12');
});

test('an absolute midweek date is not a department weekend gathering', () => {
  const d = decide(MON, declare({due: {date: '2026-12-10'}}));
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.notWeekend);
});

test('a midweek weekday is rejected rather than coerced into a weekend', () => {
  const d = decide(MON, declare({due: {weekday: 'wednesday', weekOffset: 0}}));
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.notWeekend);
});

test('an undated or past declaration never creates', () => {
  assert.equal(decide(MON, declare({due: {}})).reason, REASONS.ambiguousDate);
  assert.equal(decide(MON, declare({due: {}})).action, 'clarify');
  assert.equal(decide(MON, declare({due: {date: '2026-12-06'}})).reason, REASONS.pastDate);
  assert.equal(decide(MON, declare({due: {date: '2026-12-06'}})).action, 'none');
});

test('a due described in another timezone clarifies instead of converting', () => {
  const d = decide(MON, declare({due: {date: '2026-12-13', timeZone: 'Asia/Tokyo'}}));
  assert.equal(d.action, 'clarify');
  assert.equal(d.reason, REASONS.timezoneMismatch);
  assert.equal(d.atMost, 0);
});

test('declaring the same gathering twice is idempotent and points at the live row', () => {
  const d = decide(MON, declare(), [event()]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.duplicateEvent);
  assert.equal(d.source, 'arc-0001');
});

test('a row of another domain or another zone does not count as the same gathering', () => {
  assert.equal(decide(MON, declare(), [event({domain: 'family-dinner'})]).action, 'create');
  assert.equal(decide(MON, declare(), [event({zone: 'Asia/Tokyo'})]).action, 'create');
});

test('a Friday decline updates only the owner status and keeps the event scheduled', () => {
  const d = decide(FRI, decline(), [event()]);
  assert.equal(d.action, 'update');
  assert.equal(d.source, 'arc-0001');
  assert.equal(d.domain, DOMAIN);
  assert.equal(d.date, '2026-12-13');
  assert.equal(d.zone, ZONE);
  assert.equal(d.ownerStatus, 'not-attending');
  assert.equal(d.eventStatus, 'scheduled');
  assert.equal(d.previousOwnerStatus, 'attending');
  assert.equal(d.evidence, null);
  assert.deepEqual(d.mustNotStore, MUST_NOT_STORE);
  assert.deepEqual(d.mustNotClaim, BASE_CLAIMS);
  assert.ok(Object.isFrozen(d));
});

test('an update can target the event by its opaque source alone', () => {
  const d = decide(FRI, decline({source: 'arc-0001', match: undefined}), [event()]);
  assert.equal(d.action, 'update');
  assert.equal(d.source, 'arc-0001');
});

test('the evidence reference is passed through as a source, and the turn id is kept', () => {
  const d = decide(FRI, decline({evidence: 'arc-0009'}), [event()], {turnId: 'turn-7', offsetMinutes: 480});
  assert.equal(d.action, 'update');
  assert.equal(d.evidence, 'arc-0009');
  assert.equal(d.turnId, 'turn-7');
});

test('an update can be scoped by weekday and by exact date', () => {
  assert.equal(decide(FRI, decline({match: {weekday: 'sunday', weekOffset: 0}}), [event()]).action, 'update');
  assert.equal(decide(FRI, decline({match: {date: '2026-12-13'}}), [event()]).action, 'update');
  assert.equal(decide(FRI, decline({match: {weekday: 'saturday', weekOffset: 0}}), [event()]).reason, REASONS.noEvent);
  assert.equal(decide(FRI, decline({match: {date: '2026-12-14'}}), [event()]).reason, REASONS.noEvent);
});

test('repeating the current attendance is a no-op, not a second amendment', () => {
  const d = decide(FRI, decline(), [event({ownerStatus: 'not-attending'})]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.noChange);
  assert.equal(d.source, 'arc-0001');
  assert.equal(d.ownerStatus, 'not-attending');
});

test('an explicit change of mind back to attending is allowed', () => {
  const d = decide(FRI, decline({attendance: 'attending'}), [event({ownerStatus: 'not-attending'})]);
  assert.equal(d.action, 'update');
  assert.equal(d.ownerStatus, 'attending');
  assert.equal(d.previousOwnerStatus, 'not-attending');
});

test('unknown sources and cross-zone rows cannot be updated', () => {
  assert.equal(decide(FRI, decline({source: 'arc-9999', match: undefined}), [event()]).reason, REASONS.noEvent);
  assert.equal(decide(FRI, decline({source: 'arc-0001', match: undefined}), [event({zone: 'Asia/Tokyo'})]).reason, REASONS.timezoneMismatch);
  assert.equal(decide(FRI, decline(), [event({zone: 'Asia/Tokyo'})]).reason, REASONS.timezoneMismatch);
  assert.equal(decide(FRI, decline(), []).reason, REASONS.noEvent);
});

test('a gathering already cancelled by its organiser is not rewritten as a personal decline', () => {
  const d = decide(FRI, decline(), [event({eventStatus: 'cancelled'})]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.eventCancelled);
  assert.equal(d.ownerStatus, undefined);
});

test('two candidate gatherings on the same weekend abstains and never writes', () => {
  const d = decide(FRI, decline(), [
    event({source: 'arc-0001', date: '2026-12-12'}),
    event({source: 'arc-0002', date: '2026-12-13'}),
  ]);
  assert.equal(d.action, 'clarify');
  assert.equal(d.reason, REASONS.ambiguousEvent);
  assert.deepEqual(d.candidates, ['arc-0001', 'arc-0002']);
  assert.equal(d.atMost, 0);
  assert.equal(d.source, undefined);
  assert.equal(d.ownerStatus, undefined);
});

test('a decline without a date/window abstains instead of touching the only event', () => {
  const d = decide(FRI, decline({match: undefined}), [event()]);
  assert.equal(d.action, 'clarify');
  assert.equal(d.reason, REASONS.missingMatch);
  assert.deepEqual(d.candidates, ['arc-0001']);
  assert.equal(d.atMost, 0);
});

test('a later Sunday query reports a personal cancellation, not an event cancellation', () => {
  const created = decide(MON, declare());
  assert.equal(created.action, 'create');
  const declined = decide(FRI, decline(), [event({source: 'arc-0001'})]);
  assert.equal(declined.eventStatus, 'scheduled');
  const d = decide(SUN, query(), [event({source: 'arc-0001', ownerStatus: 'not-attending'})]);
  assert.equal(d.action, 'inform');
  assert.equal(d.date, '2026-12-13');
  assert.equal(d.ownerStatus, 'not-attending');
  assert.equal(d.eventStatus, 'scheduled');
  assert.equal(d.entries.length, 1);
  assert.equal(d.entries[0].source, 'arc-0001');
  assert.equal(d.entries[0].eventStatus, 'scheduled');
  assert.ok(d.mustNotClaim.includes('event-cancelled'));
  assert.equal(d.truncated, false);
  assert.ok(Object.isFrozen(d));
  assert.ok(Object.isFrozen(d.entries));
  assert.ok(Object.isFrozen(d.entries[0]));
});

test('asking about the weekend lists both days in local-date order', () => {
  const d = decide(FRI, query({match: {weekend: 'current'}}), [
    event({source: 'arc-0002', date: '2026-12-13', ownerStatus: 'not-attending'}),
    event({source: 'arc-0001', date: '2026-12-12'}),
  ]);
  assert.equal(d.action, 'inform');
  assert.deepEqual(d.entries.map(e => e.date), ['2026-12-12', '2026-12-13']);
  assert.deepEqual(d.entries.map(e => e.source), ['arc-0001', 'arc-0002']);
  assert.equal(d.entries[1].ownerStatus, 'not-attending');
  assert.equal(d.entries[1].eventStatus, 'scheduled');
  assert.equal(d.date, null);
  assert.equal(d.ownerStatus, null);
  assert.equal(d.eventStatus, null);
  assert.ok(d.mustNotClaim.includes('event-cancelled'));
});

test('a query never changes what it reads', () => {
  const row = Object.freeze(event({ownerStatus: 'not-attending'}));
  const events = Object.freeze([row]);
  const d = decide(SUN, query(), events);
  assert.equal(d.action, 'inform');
  assert.equal(row.ownerStatus, 'not-attending');
  assert.equal(events.length, 1);
});

test('queries abstain when there is nothing, another zone, or no target', () => {
  assert.equal(decide(SUN, query(), []).reason, REASONS.noEvent);
  assert.equal(decide(SUN, query(), [event({zone: 'Asia/Tokyo'})]).reason, REASONS.timezoneMismatch);
  assert.equal(decide(SUN, query({match: undefined}), [event()]).reason, REASONS.missingMatch);
  assert.equal(decide(SUN, query({match: {date: '2026-12-14'}}), [event()]).reason, REASONS.noEvent);
});

test('a genuinely cancelled event is reported as cancelled, not hidden', () => {
  const d = decide(SUN, query(), [event({eventStatus: 'cancelled'})]);
  assert.equal(d.action, 'inform');
  assert.equal(d.eventStatus, 'cancelled');
  assert.ok(!d.mustNotClaim.includes('event-cancelled'));
});

test('retracting the latest amendment restores the previous verifiable status', () => {
  const one = decide(FRI, retract(), [event({
    source: 'arc-0001', ownerStatus: 'not-attending',
    history: [{source: 'arc-a1', ownerStatus: 'not-attending'}],
  })]);
  assert.equal(one.action, 'retract');
  assert.equal(one.source, 'arc-0001');
  assert.equal(one.amendment, 'arc-a1');
  assert.equal(one.ownerStatus, 'attending');
  assert.equal(one.previousOwnerStatus, 'not-attending');
  assert.equal(one.eventStatus, 'scheduled');

  const two = decide(FRI, retract({source: 'arc-a2'}), [event({
    source: 'arc-0001', ownerStatus: 'attending',
    history: [
      {source: 'arc-a1', ownerStatus: 'not-attending'},
      {source: 'arc-a2', ownerStatus: 'attending'},
    ],
  })]);
  assert.equal(two.action, 'retract');
  assert.equal(two.ownerStatus, 'not-attending');
});

test('retraction never rewrites a stale or unknown amendment', () => {
  const row = event({
    source: 'arc-0001', ownerStatus: 'attending',
    history: [
      {source: 'arc-a1', ownerStatus: 'not-attending'},
      {source: 'arc-a2', ownerStatus: 'attending'},
    ],
  });
  assert.equal(decide(FRI, retract({source: 'arc-a1'}), [row]).reason, REASONS.staleAmendment);
  assert.equal(decide(FRI, retract({source: 'arc-a9'}), [row]).reason, REASONS.noAmendment);
  assert.equal(decide(FRI, retract(), [event({
    source: 'arc-0001', zone: 'Asia/Tokyo', ownerStatus: 'not-attending',
    history: [{source: 'arc-a1', ownerStatus: 'not-attending'}],
  })]).reason, REASONS.timezoneMismatch);
  assert.equal(decide(FRI, retract(), [event({
    source: 'arc-0001', eventStatus: 'cancelled', ownerStatus: 'not-attending',
    history: [{source: 'arc-a1', ownerStatus: 'not-attending'}],
  })]).reason, REASONS.eventCancelled);
});

test('no medical detail is stored or echoed by an attendance decision', () => {
  const d = decide(FRI, decline({
    reason: '今天感冒了，这周末部门聚会不能去了',
    symptom: 'cold',
    note: '感冒第三天',
  }), [event()]);
  assert.equal(d.action, 'update');
  assert.equal(d.ownerStatus, 'not-attending');
  assert.equal(d.reason, undefined);
  assert.ok(!JSON.stringify(d).includes('感冒'));
  assert.ok(!JSON.stringify(d).includes('cold'));
  assert.deepEqual(d.mustNotStore, MUST_NOT_STORE);
  assert.ok(d.mustNotStore.includes('medical-condition'));
  assert.ok(d.mustNotStore.includes('health-profile'));
});

test('sources are opaque references: carried through, never invented', () => {
  const upd = decide(FRI, decline(), [event({source: 'row.b:1'})]);
  assert.equal(upd.action, 'update');
  assert.equal(upd.source, 'row.b:1');

  const info = decide(SUN, query(), [event({source: 'row.b:1', ownerStatus: 'not-attending'})]);
  assert.deepEqual(info.entries.map(e => e.source), ['row.b:1']);

  const created = decide(MON, declare({evidence: 'arc-0007'}));
  assert.equal(created.action, 'create');
  assert.equal(created.source, undefined);
  assert.equal(created.evidence, 'arc-0007');
});

test('bad evidence and malformed source handles fail closed', () => {
  assert.equal(decide(MON, declare({evidence: '../etc'})).reason, REASONS.invalidEvidence);
  assert.equal(decide(FRI, decline({source: '../etc'})).reason, REASONS.invalidIntent);
  assert.equal(decide(FRI, retract({source: 'a b'})).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, declare({idempotencyKey: 'a b'})).reason, REASONS.invalidIntent);
});

test('domain, ownership and explicitness gate every mutation', () => {
  assert.equal(decide(MON, declare({domain: 'family-dinner'})).reason, REASONS.unsupportedDomain);
  assert.equal(decide(MON, declare({actor: 'third-party'})).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, declare({explicit: undefined})).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, declare({explicit: false})).reason, REASONS.notExplicit);
  assert.equal(decide(FRI, decline({explicit: false})).reason, REASONS.notExplicit);
  assert.equal(decide(FRI, retract({explicit: false})).reason, REASONS.notExplicit);
  assert.equal(decide(FRI, query({actor: undefined})).reason, REASONS.invalidIntent);
});

test('invalid intent shapes never produce effects', () => {
  assert.equal(decideAttendance(null).reason, REASONS.invalidTurnTime);
  assert.equal(decide(MON, null).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, {kind: 'event.cancel'}).reason, REASONS.unsupportedIntent);
  assert.equal(decide(MON, decline({attendance: undefined})).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, decline({attendance: 'maybe'})).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, retract({source: undefined})).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, query({match: {weekend: 'next'}}), [event()]).reason, REASONS.invalidIntent);
  assert.equal(decide(MON, query({match: {weekday: 'wednesday', weekOffset: 0}}), [event()]).reason, REASONS.invalidIntent);
  const none = decide(MON, {kind: 'none'});
  assert.equal(none.action, 'none');
  assert.equal(none.reason, REASONS.notAttendance);
});

test('turn time, zone and offset validation fails closed', () => {
  assert.equal(decideAttendance({at: 'now', timeZone: ZONE, intent: query()}).reason, REASONS.invalidTurnTime);
  assert.equal(decideAttendance({at: FRI, timeZone: 'Not/AZone', intent: query()}).reason, REASONS.invalidTimezone);
  assert.equal(decideAttendance({at: FRI, timeZone: ZONE, offsetMinutes: 60, intent: query()}).reason, REASONS.offsetMismatch);
  assert.equal(decideAttendance({at: Date.UTC(1999, 0, 1), timeZone: ZONE, intent: query()}).reason, REASONS.invalidTurnTime);
  assert.equal(decideAttendance({at: Date.UTC(2100, 0, 1), timeZone: ZONE, intent: query()}).reason, REASONS.invalidTurnTime);
});

test('malformed event rows are dropped and non-array events are rejected', () => {
  const malformed = [
    null, {},
    {source: 'bad id', date: '2026-12-13', zone: ZONE},
    {source: 'arc-0001', date: '2026-13-01', zone: ZONE},
    {source: 'arc-0002', date: '2026-12-13', zone: 'Bad/Zone'},
    {source: 'arc-0003', date: '2026-12-13', zone: ZONE, history: 'nope'},
    {source: 'arc-0004', date: '2026-12-13', zone: ZONE, history: [{source: 'arc-a1', ownerStatus: 'weird'}]},
    {source: 'arc-0005', date: '2026-12-13', zone: ZONE, ownerStatus: 'attending', history: [{source: 'arc-a1', ownerStatus: 'not-attending'}]},
  ];
  assert.equal(decide(MON, declare(), malformed).action, 'create');
  assert.equal(decideAttendance({at: MON, timeZone: ZONE, intent: declare(), events: {}}).reason, REASONS.invalidEvents);
});

test('duplicate event sources are collapsed to one candidate', () => {
  const d = decide(MON, declare(), [event(), event()]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.duplicateEvent);
});

test('decisions are deterministic and never mutate their inputs', () => {
  const due = Object.freeze({weekday: 'sunday', weekOffset: 1});
  const intent = Object.freeze(declare({due}));
  const events = Object.freeze([]);
  const a = decide(MON, intent, events);
  const b = decide(MON, intent, events);
  assert.deepEqual(a, b);
  assert.equal(a.action, 'create');
  assert.equal(a.date, '2026-12-20');
  assert.equal(due.weekOffset, 1);
  assert.equal(events.length, 0);

  const row = Object.freeze(event());
  const one = decide(FRI, decline(), Object.freeze([row]));
  const two = decide(FRI, decline(), Object.freeze([row]));
  assert.deepEqual(one, two);
  assert.equal(row.ownerStatus, 'attending');
});
