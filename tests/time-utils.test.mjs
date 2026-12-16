import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAIRO_TIMEZONE,
  STALE_SESSION_MINUTES,
  cairoWallClockToISO,
  calculateDurationMinutes,
  formatCairoDateTimeForCsv,
  formatCairoISO,
  formatCairoMonthName,
  formatDuration,
  formatDurationHHMM,
  getCairoDateKey,
  getCairoMonthKey,
  getCairoOffsetString,
  getCairoWeekBounds,
  getCairoWeekDays,
  isSessionStale,
  isoToCairoInputParts,
  validatePastOnlineCheckOut,
  validatePastOnlineSession,
} from '../JAVASCRIPT/time-utils.js';

test('CAIRO_TIMEZONE constant is strictly Africa/Cairo', () => {
  assert.equal(CAIRO_TIMEZONE, 'Africa/Cairo');
});

test('Winter (UTC+02:00) formatting and offset in Africa/Cairo', () => {
  // 2026-12-15T07:00:00Z -> 2026-12-15T09:00:00+02:00 in Cairo
  const winterInstant = new Date('2026-12-15T07:00:00Z');
  assert.equal(getCairoOffsetString(winterInstant), '+02:00');
  assert.equal(formatCairoISO(winterInstant), '2026-12-15T09:00:00+02:00');
  assert.equal(getCairoDateKey(winterInstant), '2026-12-15');
  assert.equal(getCairoMonthKey(winterInstant), '2026-12');
});

test('Summer DST (UTC+03:00) formatting and offset in Africa/Cairo', () => {
  // 2026-07-15T07:00:00Z -> 2026-07-15T10:00:00+03:00 in Cairo
  const summerInstant = new Date('2026-07-15T07:00:00Z');
  assert.equal(getCairoOffsetString(summerInstant), '+03:00');
  assert.equal(formatCairoISO(summerInstant), '2026-07-15T10:00:00+03:00');
  assert.equal(getCairoDateKey(summerInstant), '2026-07-15');
});

test('Date rollover uses Africa/Cairo midnight rather than UTC midnight', () => {
  // 2026-12-15T22:30:00Z is already 2026-12-16T00:30:00+02:00 in Cairo
  const lateUtc = new Date('2026-12-15T22:30:00Z');
  assert.equal(getCairoDateKey(lateUtc), '2026-12-16');
  assert.equal(formatCairoISO(lateUtc), '2026-12-16T00:30:00+02:00');
});

test('7-day week bounds start on Saturday and end on Friday', () => {
  // 2026-12-15 is Tuesday -> Saturday is 2026-12-12, Friday is 2026-12-18
  const tuesday = new Date('2026-12-15T10:00:00+02:00');
  const days = getCairoWeekDays(tuesday);
  const bounds = getCairoWeekBounds(tuesday);

  assert.equal(days.length, 7);
  assert.equal(days[0].dayShort, 'Sat');
  assert.equal(days[0].dateKey, '2026-12-12');
  assert.equal(days[6].dayShort, 'Fri');
  assert.equal(days[6].dateKey, '2026-12-18');
  assert.deepEqual(bounds, { startDate: '2026-12-12', endDate: '2026-12-18' });
  assert.equal(days.filter((d) => d.isToday).length, 1);
  assert.equal(days.find((d) => d.isToday).dateKey, '2026-12-15');
  assert.equal(formatCairoMonthName(tuesday), 'December 2026');
});

test('Overnight shift calculates exact elapsed minutes across Cairo midnight', () => {
  const checkIn = '2026-12-15T22:30:00+02:00';
  const checkOut = '2026-12-16T01:45:00+02:00';
  assert.equal(calculateDurationMinutes(checkIn, checkOut), 195);
  assert.equal(formatDuration(195), '3h 15m');
  assert.equal(formatDurationHHMM(195), '03:15');
});

test('cairoWallClockToISO converts Cairo inputs accurately in winter and summer DST', () => {
  const winterISO = cairoWallClockToISO('2026-12-15', '09:30');
  assert.equal(winterISO, '2026-12-15T09:30:00+02:00');
  assert.deepEqual(isoToCairoInputParts(winterISO), { date: '2026-12-15', time: '09:30' });

  const summerISO = cairoWallClockToISO('2026-07-15', '14:15');
  assert.equal(summerISO, '2026-07-15T14:15:00+03:00');
  assert.deepEqual(isoToCairoInputParts(summerISO), { date: '2026-07-15', time: '14:15' });
});

test('16-hour stale open session boundary enforces exact 960-minute cutoff', () => {
  assert.equal(STALE_SESSION_MINUTES, 960);
  const checkIn = '2026-12-15T08:00:00+02:00';
  const at15h59m = new Date('2026-12-15T23:59:00+02:00');
  const at16h00m = new Date('2026-12-16T00:00:00+02:00');

  assert.equal(isSessionStale(checkIn, at15h59m), false);
  assert.equal(isSessionStale(checkIn, at16h00m), true);
});

test('CSV Cairo timestamp formatter outputs explicit Cairo offset', () => {
  assert.equal(
    formatCairoDateTimeForCsv('2026-12-15T09:05:30+02:00'),
    '2026-12-15 09:05:30 (+02:00)'
  );
});

test('validatePastOnlineSession accepts valid past check-in/out and rejects future or inverted times', () => {
  const now = new Date('2026-12-15T14:00:00+02:00');

  // Valid completed past Online session (overnight across Cairo midnight)
  const validPast = validatePastOnlineSession({
    checkInDate: '2026-12-14',
    checkInTime: '22:30',
    checkOutDate: '2026-12-15',
    checkOutTime: '01:00',
    includeCheckOut: true,
    now,
  });
  assert.equal(validPast.valid, true);
  assert.equal(validPast.dateKey, '2026-12-14');
  assert.equal(validPast.durationMinutes, 150);

  // Reject future Check-Out
  const futureOut = validatePastOnlineSession({
    checkInDate: '2026-12-15',
    checkInTime: '12:00',
    checkOutDate: '2026-12-15',
    checkOutTime: '15:00',
    includeCheckOut: true,
    now,
  });
  assert.equal(futureOut.valid, false);

  // Reject Check-Out <= Check-In
  const inverted = validatePastOnlineSession({
    checkInDate: '2026-12-15',
    checkInTime: '12:00',
    checkOutDate: '2026-12-15',
    checkOutTime: '11:30',
    includeCheckOut: true,
    now,
  });
  assert.equal(inverted.valid, false);

  // Valid past Check-In only (ongoing < 16h)
  const openPast = validatePastOnlineSession({
    checkInDate: '2026-12-15',
    checkInTime: '10:00',
    includeCheckOut: false,
    now,
  });
  assert.equal(openPast.valid, true);
  assert.equal(openPast.checkOutISO, null);

  // Reject past Check-In only if >= 16h stale
  const staleOpenPast = validatePastOnlineSession({
    checkInDate: '2026-12-14',
    checkInTime: '18:00',
    includeCheckOut: false,
    now,
  });
  assert.equal(staleOpenPast.valid, false);
});

test('validatePastOnlineCheckOut validates past finish time on an open Online session', () => {
  const now = new Date('2026-12-15T14:00:00+02:00');
  const checkInISO = '2026-12-15T09:00:00+02:00';

  const ok = validatePastOnlineCheckOut({
    checkInISO,
    checkOutDate: '2026-12-15',
    checkOutTime: '12:30',
    now,
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.durationMinutes, 210);

  const beforeIn = validatePastOnlineCheckOut({
    checkInISO,
    checkOutDate: '2026-12-15',
    checkOutTime: '08:30',
    now,
  });
  assert.equal(beforeIn.valid, false);

  const inFuture = validatePastOnlineCheckOut({
    checkInISO,
    checkOutDate: '2026-12-15',
    checkOutTime: '14:30',
    now,
  });
  assert.equal(inFuture.valid, false);
});
