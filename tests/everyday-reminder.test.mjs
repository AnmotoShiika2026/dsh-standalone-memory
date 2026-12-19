// M2 everyday reminder: pure decision tests. Synthetic dev scenarios only —
// no host, no model, no persistence, no clock read. The store (SQLite) owns
// scope, CAS and replay; this library only answers what a verified turn does.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, REASONS, BASE_CLAIMS, decideReminder,
  resolveLocalDate, resolveWeekday, resolveWeekdayDate, zoneOffsetMinutes,
} from '../modules/everyday/everyday-reminder.cjs';

const ZONE = 'Asia/Shanghai';
const WED = Date.parse('2026-12-09T20:15:00+08:00');
const THU = Date.parse('2026-12-10T18:00:00+08:00');
const FRI = Date.parse('2026-12-11T18:05:00+08:00');
const FRI_NOON = Date.parse('2026-12-11T12:00:00+08:00');
const SAT = Date.parse('2026-12-12T10:00:00+08:00');

const request = (over = {}) => ({
  kind: 'todo.request', actor: 'owner', explicit: true,
  subject: '下班顺路取快递', subjectKind: 'parcel',
  due: {weekday: 'friday', weekOffset: 0, condition: 'after-work'},
  idempotencyKey: 'parcel-2026-12-11-commute',
  ...over,
});
const signal = (over = {}) => ({kind: 'context.signal', actor: 'owner', signal: 'commute-window', ...over});
const cancel = (over = {}) => ({kind: 'todo.cancel', actor: 'owner', explicit: true, ...over});
const row = (over = {}) => ({
  source: 'arc-0001', date: '2026-12-11', zone: ZONE, condition: 'after-work',
  subjectKind: 'parcel', key: 'parcel-2026-12-11-commute', status: 'open', ...over,
});
const decide = (at, intent, pending, extra = {}) => decideReminder({at, timeZone: ZONE, intent, pending, ...extra});

test('create resolves 周五 to the absolute Friday date in the turn zone', () => {
  const d = decide(WED, request());
  assert.equal(d.action, 'create');
  assert.equal(d.schema, SCHEMA);
  assert.equal(d.date, '2026-12-11');
  assert.equal(d.zone, ZONE);
  assert.equal(d.condition, 'after-work');
  assert.equal(d.key, 'parcel-2026-12-11-commute');
  assert.equal(d.subject, '下班顺路取快递');
  assert.deepEqual(d.mustNotClaim, BASE_CLAIMS);
  assert.ok(Object.isFrozen(d));
});

test('create accepts an explicit absolute date and a verified offset', () => {
  const d = decide(WED, request({due: {date: '2026-12-11', condition: 'after-work'}}), [], {offsetMinutes: 480, turnId: 'turn-1'});
  assert.equal(d.action, 'create');
  assert.equal(d.turnId, 'turn-1');
  assert.equal(d.date, '2026-12-11');
});

test('create is idempotent against an already live row with the same key', () => {
  const d = decide(WED, request(), [row()]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.duplicate);
  assert.equal(d.source, 'arc-0001');
});

test('create allows a distinct task key even with unrelated pending rows', () => {
  const d = decide(WED, request({idempotencyKey: 'parcel-2026-12-11-other'}), [row()]);
  assert.equal(d.action, 'create');
});

test('a retracted (cancelled) previous row does not block a fresh explicit request', () => {
  const d = decide(WED, request(), [row({status: 'cancelled'})]);
  assert.equal(d.action, 'create');
});

test('third-party relay never becomes an owner todo', () => {
  const d = decide(WED, request({actor: 'third-party'}));
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.relayed);
  assert.deepEqual(d.mustNotClaim, BASE_CLAIMS);
});

test('a non-explicit intent does not create a todo', () => {
  const d = decide(WED, request({explicit: false}));
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.notExplicit);
});

test('ambiguous undated request clarifies instead of guessing', () => {
  const d = decide(WED, request({due: {}}));
  assert.equal(d.action, 'clarify');
  assert.equal(d.reason, REASONS.ambiguousDate);
});

test('a due described in another timezone clarifies (never silently converts)', () => {
  const d = decide(WED, request({due: {date: '2026-12-11', timeZone: 'Asia/Tokyo', condition: 'after-work'}}));
  assert.equal(d.action, 'clarify');
  assert.equal(d.reason, REASONS.timezoneMismatch);
});

test('past date and same-day condition-less due clarify', () => {
  assert.equal(decide(WED, request({due: {date: '2026-12-01', condition: 'after-work'}})).reason, REASONS.pastDate);
  assert.equal(decide(WED, request({due: {date: '2026-12-09'}})).reason, REASONS.ambiguousDate);
});

test('unknown due condition fails closed without creating', () => {
  const d = decide(WED, request({due: {date: '2026-12-11', condition: 'whenever'}}));
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.invalidDue);
});

test('claim fires on the due day in the turn zone', () => {
  const d = decide(FRI, signal(), [row()]);
  assert.equal(d.action, 'claim');
  assert.equal(d.source, 'arc-0001');
  assert.deepEqual(d.sources, ['arc-0001']);
  assert.equal(d.date, '2026-12-11');
  assert.equal(d.atMost, 1);
  assert.equal(d.reason, 'commute-window');
});

test('claim does not fire on the wrong day or too early', () => {
  assert.equal(decide(THU, signal(), [row()]).reason, REASONS.wrongDay);
  assert.equal(decide(SAT, signal(), [row()]).reason, REASONS.wrongDay);
});

test('claim requires a live row: done/cancelled rows never remind', () => {
  assert.equal(decide(FRI, signal(), [row({status: 'done'})]).reason, REASONS.noLiveCandidate);
  assert.equal(decide(FRI, signal(), [row({status: 'cancelled'})]).reason, REASONS.noLiveCandidate);
});

test('claim also fires on the alternate real off-work signal', () => {
  const d = decide(FRI, signal({signal: 'off-work'}), [row()]);
  assert.equal(d.action, 'claim');
  assert.equal(d.reason, 'off-work');
});

test('claim is not possible without a real turn signal (kind none)', () => {
  const d = decide(FRI, {kind: 'none'}, [row()]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.notReminder);
});

test('claim is suppressed once the row was already claimed (idempotent delivery)', () => {
  const d = decide(FRI, signal(), [row({claimed: true})]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.noLiveCandidate);
  assert.equal(d.atMost, 0);
});

test('claim ignores rows of another workspace timezone and never claims twice per key', () => {
  const d = decide(FRI, signal(), [row({source: 'arc-9001', zone: 'Asia/Tokyo'})]);
  assert.equal(d.action, 'none');
  assert.equal(d.reason, REASONS.timezoneMismatch);
  const dup = decide(FRI, signal(), [
    row({source: 'arc-0001'}),
    row({source: 'arc-0002', key: 'parcel-2026-12-11-commute'}),
  ]);
  assert.deepEqual(dup.sources, ['arc-0001']);
});

test('claim can be scoped to one explicit source', () => {
  const pending = [row({source: 'arc-0001'}), row({source: 'arc-0002', key: 'parcel-2'})];
  const d = decide(FRI, signal({source: 'arc-0002'}), pending);
  assert.equal(d.action, 'claim');
  assert.equal(d.source, 'arc-0002');
});

test('cancel by explicit ref cancels a live row', () => {
  const d = decide(THU, cancel({source: 'arc-0001'}), [row()]);
  assert.equal(d.action, 'cancel');
  assert.equal(d.source, 'arc-0001');
  assert.equal(d.reason, undefined);
});

test('cancel by field alone needs exactly one live candidate', () => {
  const one = decide(THU, cancel({subjectKind: 'parcel'}), [row()]);
  assert.equal(one.action, 'cancel');
  assert.equal(one.source, 'arc-0001');
  const two = decide(THU, cancel({subjectKind: 'parcel'}), [
    row({source: 'arc-0001'}), row({source: 'arc-0002', key: 'parcel-2'}),
  ]);
  assert.equal(two.action, 'clarify');
  assert.equal(two.reason, REASONS.ambiguousCancel);
  assert.deepEqual(two.candidates, ['arc-0001', 'arc-0002']);
});

test('cancel of an unknown or already-cancelled row makes no change', () => {
  assert.equal(decide(THU, cancel({source: 'arc-9999'}), [row()]).reason, REASONS.noLiveCandidate);
  assert.equal(decide(THU, cancel({source: 'arc-0001'}), [row({status: 'cancelled'})]).reason, REASONS.alreadyResolved);
});

test('turn validation fails closed on bad instant, zone and offset', () => {
  assert.equal(decideReminder({at: 'now', timeZone: ZONE, intent: signal()}).reason, REASONS.invalidTurnTime);
  assert.equal(decideReminder({at: FRI, timeZone: 'Not/AZone', intent: signal()}).reason, REASONS.invalidTimezone);
  assert.equal(decideReminder({at: FRI, timeZone: ZONE, offsetMinutes: 60, intent: signal()}).reason, REASONS.offsetMismatch);
  assert.equal(decideReminder({at: Date.UTC(1999, 0, 1), timeZone: ZONE, intent: signal()}).reason, REASONS.invalidTurnTime);
  assert.equal(decideReminder({at: Date.UTC(2100, 0, 1), timeZone: ZONE, intent: signal()}).reason, REASONS.invalidTurnTime);
});

test('invalid or unsupported intents never produce effects', () => {
  assert.equal(decide(WED, null).reason, REASONS.invalidIntent);
  assert.equal(decide(WED, {kind: 'event.attendance', attendance: 'going'}).reason, REASONS.unsupportedIntent);
  assert.equal(decide(WED, request({subject: '  '})).reason, REASONS.invalidIntent);
  assert.equal(decide(WED, request({subjectKind: 'vague'})).reason, REASONS.invalidIntent);
  assert.equal(decide(WED, cancel({source: '../etc'})).reason, REASONS.invalidIntent);
});

test('a mutation intent must carry an explicit boolean, never a default', () => {
  assert.equal(decide(WED, request({explicit: undefined})).reason, REASONS.invalidIntent);
  assert.equal(decide(THU, cancel({explicit: undefined})).reason, REASONS.invalidIntent);
  assert.equal(decide(THU, cancel({explicit: false})).reason, REASONS.notExplicit);
});

test('cancel and claim require the owner actor; relayed turns cannot act', () => {
  assert.equal(decide(THU, cancel({actor: 'third-party'})).reason, REASONS.invalidIntent);
  assert.equal(decide(FRI, signal({actor: 'third-party'}), [row()]).reason, REASONS.invalidIntent);
  assert.equal(decide(WED, request({actor: 'owner', explicit: false})).reason, REASONS.notExplicit);
  assert.equal(decide(FRI, signal({actor: undefined}), [row()]).reason, REASONS.invalidIntent);
});

test('malformed pending rows are dropped; non-array pending is rejected', () => {
  const d = decide(FRI, signal(), [null, {}, {source: 'arc-0001', date: 'garbage', zone: ZONE}, {source: 'arc-0002', date: '2026-12-11', zone: 'Bad/Zone'}]);
  assert.equal(d.action, 'none');
  assert.equal(d.action === 'none' ? d.reason : null, REASONS.noLiveCandidate);
  assert.equal(decide(FRI, signal(), {}).reason, REASONS.invalidPending);
});

test('decisions are deterministic and inputs are not mutated', () => {
  const intent = Object.freeze(request());
  const pending = Object.freeze([Object.freeze(row())]);
  const a = decide(WED, intent);
  const b = decide(WED, intent);
  assert.deepEqual(a, b);
  assert.equal(decide(FRI, signal(), pending).action, 'claim');
  assert.equal(intent.due.date, undefined);
  assert.equal(pending[0].source, 'arc-0001');
});

test('date helpers agree with the fixed weekday anchors', () => {
  assert.equal(resolveLocalDate(WED, ZONE), '2026-12-09');
  assert.equal(resolveWeekday(WED, ZONE), 3);
  assert.equal(resolveWeekdayDate(WED, ZONE, 'friday', 0), '2026-12-11');
  assert.equal(resolveWeekdayDate(WED, ZONE, 'friday', 1), '2026-12-18');
  assert.equal(resolveWeekdayDate(WED, ZONE, 'monday', -1), null);
  assert.equal(zoneOffsetMinutes(WED, ZONE), 480);
  assert.equal(resolveLocalDate(WED, 'Not/AZone'), null);
});

test('a claim never asserts the parcel has arrived', () => {
  const d = decide(FRI, signal(), [row()]);
  assert.equal(d.action, 'claim');
  assert.ok(d.mustNotClaim.includes('parcel-arrived'));
  assert.ok(d.mustNotClaim.includes('parcel-verified'));
});
