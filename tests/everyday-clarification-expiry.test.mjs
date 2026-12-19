import test from 'node:test';
import assert from 'node:assert/strict';
import {clarificationExpires, clarificationLive} from '../modules/everyday/everyday-clarification.mjs';

const dates = (...days) => days.map((date, i) => ({date, proofs: ['arc-' + i]}));
for (const [name, zone, start, days, end] of [
  ['72 elapsed hours before weekend ends', 'Asia/Shanghai', '2025-12-10T14:00:00.123+08:00',
    ['2025-12-13','2025-12-14'], '2025-12-13T14:00:00.123+08:00'],
  ['Sunday ends before 72 hours', 'Asia/Shanghai', '2025-12-12T18:00:00+08:00',
    ['2025-12-13','2025-12-14'], '2025-12-15T00:00:00+08:00'],
  ['last parcel date ends', 'Asia/Shanghai', '2025-12-10T14:00:00+08:00',
    ['2025-12-11','2025-12-12'], '2025-12-13T00:00:00+08:00'],
  ['year rollover and fractional offset', 'Asia/Kathmandu', '2025-12-30T14:00:00+05:45',
    ['2025-12-30','2025-12-31'], '2026-01-01T00:00:00+05:45'],
  ['23-hour Sunday', 'America/New_York', '2025-03-08T10:00:00-05:00',
    ['2025-03-08','2025-03-09'], '2025-03-10T00:00:00-04:00'],
  ['25-hour Sunday', 'America/New_York', '2025-11-01T10:00:00-04:00',
    ['2025-11-01','2025-11-02'], '2025-11-03T00:00:00-05:00'],
  ['72 real hours across rollback', 'America/New_York', '2025-10-31T00:00:00-04:00',
    ['2025-11-01','2025-11-02'], '2025-11-02T23:00:00-05:00'],
  ['first midnight before a rollback into the previous date', 'America/St_Johns', '2009-10-30T18:30:00-02:30',
    ['2009-10-30','2009-10-31'], '2009-11-01T00:00:00-02:30'],
  ['skipped local midnight', 'America/Sao_Paulo', '2018-11-02T18:30:00-03:00',
    ['2018-11-02','2018-11-03'], '2018-11-04T01:00:00-02:00'],
]) {
  test('exclusive cutoff: ' + name, () => {
    const choices = dates(...days);
    const expires = clarificationExpires(Date.parse(start), zone, choices);
    assert.equal(expires, Date.parse(end));
    const p = {choices, zone, expires};
    assert.equal(clarificationLive(p, expires - 1, zone), true);
    assert.equal(clarificationLive(p, expires, zone), false);
    assert.equal(clarificationLive(p, expires + 1, zone), false);
    assert.equal(clarificationLive(p, expires - 1, 'UTC'), false);
  });
}

test('reject unknown zone, impossible or stale window, invalid timestamps and malformed pairs', () => {
  const zone = 'Asia/Shanghai', at = Date.parse('2025-02-25T00:00:00+08:00');
  const choices = dates('2025-02-26','2025-02-27');
  assert.equal(clarificationExpires(at, 'Not/AZone', choices), null);
  assert.equal(clarificationExpires(NaN, zone, choices), null);
  for (const invalid of [undefined, [], choices.slice(1), choices.toReversed(), [choices[0], choices[0]],
    dates('2025-02-23','2025-02-24'), dates('2025-02-26','2025-02-29')]) {
    assert.equal(clarificationExpires(at, zone, invalid), null);
  }
  assert.equal(clarificationLive({zone, choices, expires: NaN}, at, zone), false);
});
