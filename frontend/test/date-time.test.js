import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calendarDateKey, formatBookingDateTime, formatDateOnly, formatDate, formatDateTime,
  formatMatchSchedule, formatTime, formatWallDateTime, vietnamDateKey, vietnamDateTimeInput,
} from '../src/utils/dateTime.js';

test('calendar dates retain their day even when SQL serializes them with a timezone suffix', () => {
  assert.equal(formatDateOnly('2026-04-09'), '09/04/26');
  assert.equal(formatDateOnly('2026-04-09T00:00:00.000Z'), '09/04/26');
  assert.equal(formatDateOnly('2026-04-09T00:00:00+11:00'), '09/04/26');
  assert.equal(calendarDateKey('2026-04-09T00:00:00+11:00'), '2026-04-09');
});

test('true timestamps cross midnight in Vietnam and use a 24-hour clock', () => {
  assert.equal(formatDateTime('2026-11-25T17:00:00Z'), '26/11/26 00:00');
  assert.equal(formatDateTime('2026-11-26T11:30:12Z'), '26/11/26 18:30');
  assert.equal(formatDate('2026-04-08T21:30:00Z'), '09/04/26');
  assert.equal(vietnamDateKey('2026-04-08T21:30:00Z'), '2026-04-09');
  assert.equal(vietnamDateTimeInput('2026-04-08T21:30:00Z'), '2026-04-09T04:30');
});

test('booking hours and SQL or form wall-clock fields retain their intended time', () => {
  assert.equal(formatBookingDateTime('2026-04-09', '1970-01-01T18:30:00.000Z', '20:00:00'), '09/04/26 18:30–20:00');
  assert.equal(formatWallDateTime('2026-04-09T18:30:00Z'), '09/04/26 18:30');
  assert.equal(formatDateTime('2026-04-09T18:30'), '09/04/26 18:30');
  assert.equal(formatTime('8:30'), '08:30');
  assert.equal(formatMatchSchedule({ play_time: '18:30 - 20:00 • 09/04/2026' }), '09/04/26 18:30–20:00');
});

test('invalid and empty values render a dash', () => {
  for (const input of [null, undefined, '', '09/04/26', '2026-02-29', '2026-02-30T00:00:00Z', '2026-04-09T24:00:00Z']) {
    assert.equal(formatDateOnly(input), '—');
    assert.equal(formatDateTime(input), '—');
  }
  assert.equal(formatTime('24:00'), '—');
});
