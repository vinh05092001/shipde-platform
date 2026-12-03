import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rfc3339 } from './rfc3339';

/**
 * FEAT-TRK-02 A2 D10: every branch of the RFC 3339 §5.6 `date-time` grammar, valid and invalid.
 * Valid rows map to the expected UTC instant (`toISOString`); invalid rows must give null.
 */
const VALID: Record<string, string> = {
  // date-time = full-date "T" full-time; "T" and "Z" are case-insensitive (§5.6 NOTE, RFC 2234 strings)
  '2026-12-01T01:02:03Z': '2026-12-01T01:02:03.000Z',
  '2026-12-01t01:02:03Z': '2026-12-01T01:02:03.000Z',
  '2026-12-01T01:02:03z': '2026-12-01T01:02:03.000Z',
  '2026-12-01t01:02:03z': '2026-12-01T01:02:03.000Z',
  '2026-12-01t01:02:03+07:00': '2026-11-30T18:02:03.000Z',
  // time-numoffset = ("+" / "-") time-hour ":" time-minute; -00:00 is "UTC, local offset unknown" (§4.3)
  '2026-12-01T01:02:03+00:00': '2026-12-01T01:02:03.000Z',
  '2026-12-01T01:02:03-00:00': '2026-12-01T01:02:03.000Z',
  '2026-12-01T01:02:03+23:59': '2026-11-30T01:03:03.000Z',
  '2026-12-01T01:02:03-23:59': '2026-12-02T01:01:03.000Z',
  '2026-12-01T01:02:03-08:30': '2026-12-01T09:32:03.000Z',
  // time-secfrac = "." 1*DIGIT: any length, truncated to milliseconds
  '2026-12-01T01:02:03.1Z': '2026-12-01T01:02:03.100Z',
  '2026-12-01T01:02:03.12Z': '2026-12-01T01:02:03.120Z',
  '2026-12-01T01:02:03.123456789Z': '2026-12-01T01:02:03.123Z',
  '2026-12-01T01:02:03.1234567890z': '2026-12-01T01:02:03.123Z',
  '2026-12-01T01:02:03.9999999999999999999999Z': '2026-12-01T01:02:03.999Z',
  '2026-12-01T01:02:03.000+07:00': '2026-11-30T18:02:03.000Z',
  // time-hour 00-23, time-minute 00-59, time-second 00-59
  '2026-12-01T00:00:00Z': '2026-12-01T00:00:00.000Z',
  '2026-12-01T23:59:59Z': '2026-12-01T23:59:59.000Z',
  // date-mday 01-28/29/30/31 by month and Gregorian leap year; date-fullyear 0000-9999 exact
  '2026-01-31T00:00:00Z': '2026-01-31T00:00:00.000Z',
  '2026-04-30T00:00:00Z': '2026-04-30T00:00:00.000Z',
  '2026-02-28T00:00:00Z': '2026-02-28T00:00:00.000Z',
  '2024-02-29T00:00:00Z': '2024-02-29T00:00:00.000Z',
  '2000-02-29T00:00:00Z': '2000-02-29T00:00:00.000Z',
  '0000-02-29T00:00:00Z': '0000-02-29T00:00:00.000Z',
  '0000-01-01T00:00:00Z': '0000-01-01T00:00:00.000Z',
  '0099-12-31T23:30:00.1234567890-01:00': '0100-01-01T00:30:00.123Z',
  '9999-12-31T23:59:59Z': '9999-12-31T23:59:59.000Z',
  '9999-12-31T23:59:59-23:59': '+010000-01-01T23:58:59.000Z',
};

const INVALID = [
  // separator: only T or t (no space, no other letter, no missing separator)
  '2026-12-01 01:02:03Z',
  '2026-12-0101:02:03Z',
  '2026-12-01X01:02:03Z',
  '2026-12-01_01:02:03Z',
  // time-offset is required: Z, z or ±HH:MM
  '2026-12-01T01:02:03',
  '2026-12-01T01:02:03UTC',
  '2026-12-01T01:02:03+07',
  '2026-12-01T01:02:03+0700',
  '2026-12-01T01:02:03+7:00',
  '2026-12-01T01:02:03+07:0',
  '2026-12-01T01:02:03+24:00',
  '2026-12-01T01:02:03-24:00',
  '2026-12-01T01:02:03+23:60',
  '2026-12-01T01:02:03−07:00',
  '2026-12-01T01:02:03ZZ',
  '2026-12-01T01:02:03Z+07:00',
  // time-secfrac needs at least one digit; "," is ISO 8601, not RFC 3339
  '2026-12-01T01:02:03.Z',
  '2026-12-01T01:02:03,5Z',
  '2026-12-01T01:02:03.5.5Z',
  // partial-time: exactly two digits each; hour 00-23, minute 00-59, second 00-59
  '2026-12-01T24:00:00Z',
  '2026-12-01T01:60:00Z',
  '2026-12-01T01:02:60Z',
  '2026-12-01T01:02:61Z',
  '2026-12-01T01:02:99Z',
  '2026-12-01T1:02:03Z',
  '2026-12-01T01:2:03Z',
  '2026-12-01T01:02:3Z',
  '2026-12-01T01:02Z',
  // time-second 60 (leap second) is refused everywhere (D10, §5.7 lets an application restrict
  // leap seconds): checking one needs the IERS table, and none has been inserted since 2016.
  // The 23:59:60 UTC forms are refused too, also on real leap-second dates (1990, 2016) by design.
  '2026-12-01T23:59:60Z',
  '2026-12-01t15:59:60-08:00',
  '2026-12-01T23:59:60.5z',
  '1990-12-31T23:59:60Z',
  '1990-12-31t15:59:60-08:00',
  '1990-12-31T23:59:60.5z',
  '2016-12-31T23:59:60Z',
  '2016-12-31T23:59:60.000+00:00',
  '2026-12-01T00:00:60Z',
  '1990-12-31T23:58:60Z',
  '1990-12-31T23:59:60+01:00',
  '1990-12-31T15:59:60Z',
  // full-date: month 01-12, day by month and leap year
  '2026-00-01T00:00:00Z',
  '2026-13-01T00:00:00Z',
  '2026-12-00T00:00:00Z',
  '2026-12-32T00:00:00Z',
  '2026-04-31T00:00:00Z',
  '2026-02-29T00:00:00Z',
  '2026-02-30T00:00:00Z',
  '1900-02-29T00:00:00Z',
  '0100-02-29T00:00:00Z',
  // date-fullyear is exactly 4 ASCII digits; month and day exactly 2
  '10000-01-01T00:00:00Z',
  '+002026-12-01T00:00:00Z',
  '-2026-12-01T00:00:00Z',
  '226-12-01T00:00:00Z',
  '2026-1-01T00:00:00Z',
  '2026-12-1T00:00:00Z',
  '20261201T010203Z',
  '２０２６-12-01T00:00:00Z',
  '2026-12-01T٠١:02:03Z',
  // whole string only
  ' 2026-12-01T01:02:03Z',
  '2026-12-01T01:02:03Z ',
  '2026-12-01T01:02:03Z\n',
  '2026-12-01',
  '01:02:03Z',
  '',
];

test('AC-TRK-02-10 RFC 3339 §5.6 date-time: every valid grammar branch parses exactly', () => {
  for (const [value, iso] of Object.entries(VALID)) {
    assert.equal(rfc3339(value)?.toISOString(), iso, value);
  }
});

test('AC-TRK-02-10 RFC 3339 §5.6 date-time: every invalid form is refused', () => {
  for (const value of INVALID) {
    assert.equal(rfc3339(value), null, JSON.stringify(value));
  }
});
