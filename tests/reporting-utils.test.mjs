import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WORK_MODES,
  buildMemberSummaryCsv,
  buildSessionLogsCsv,
  computeAttendanceSummary,
  computeMemberSummaries,
  filterAttendanceLogs,
  getWorkModeLabel,
  normalizeWorkMode,
  sanitizeCsvCell,
} from '../JAVASCRIPT/reporting-utils.js';

const sampleUsers = [
  { uid: 'u1', name: 'Sara Ahmed', email: 'sara@team.edu', role: 'track_head', isActive: true },
  { uid: 'u2', name: 'Omar Tarek', email: 'omar@team.edu', role: 'member', isActive: true },
];

const sampleLogs = [
  {
    id: 'l1',
    userId: 'u1',
    userName: 'Sara Ahmed',
    date: '2026-12-15',
    checkIn: '2026-12-15T09:00:00+02:00',
    checkOut: '2026-12-15T12:00:00+02:00',
    durationMinutes: 180,
    workMode: 'On-site',
    notes: 'Morning lab supervision',
    status: 'completed',
    checkInLocation: {
      lat: 30.04442,
      lng: 31.235712,
      accuracyMeters: 15,
      capturedAt: '2026-12-15T09:00:00+02:00',
      mapUrl: 'https://www.google.com/maps?q=30.04442,31.235712',
    },
    checkInLocationStatus: 'captured',
    checkOutLocation: null,
    editedBy: null,
    editReason: null,
  },
  {
    id: 'l2',
    userId: 'u1',
    userName: 'Sara Ahmed',
    date: '2026-12-15',
    checkIn: '2026-12-15T13:00:00+02:00',
    checkOut: '2026-12-15T14:00:00+02:00',
    durationMinutes: 60,
    workMode: 'On-site',
    notes: 'Second offline session same day',
    status: 'completed',
    editedBy: null,
    editReason: null,
  },
  {
    id: 'l3',
    userId: 'u1',
    userName: 'Sara Ahmed',
    date: '2026-12-15',
    checkIn: '2026-12-15T15:00:00+02:00',
    checkOut: '2026-12-15T17:30:00+02:00',
    durationMinutes: 150,
    workMode: 'Online',
    notes: 'Grading & office hours',
    status: 'completed',
    editedBy: null,
    editReason: null,
  },
  {
    id: 'l4',
    userId: 'u1',
    userName: 'Sara Ahmed',
    date: '2026-12-12', // Saturday — verifies Sat-Fri week start
    checkIn: '2026-12-12T10:00:00+02:00',
    checkOut: '2026-12-12T12:00:00+02:00',
    durationMinutes: 120,
    workMode: 'Online',
    notes: 'Saturday workshop',
    status: 'adjusted',
    editedBy: 'Dr. Rania (rania@team.edu)',
    editReason: 'Closed forgotten check-out',
  },
  {
    id: 'l5',
    userId: 'u2',
    userName: 'Omar Tarek',
    date: '2026-12-15',
    checkIn: '2026-12-15T18:00:00+02:00',
    checkOut: null,
    durationMinutes: 0,
    workMode: 'Online',
    notes: 'Evening session in progress',
    status: 'open',
    editedBy: null,
    editReason: null,
  },
];

test('Work modes include only On-site (Offline) and Online (no External Task)', () => {
  assert.deepEqual(WORK_MODES, ['On-site', 'Online']);
  assert.equal(normalizeWorkMode('Offline'), 'On-site');
  assert.equal(normalizeWorkMode('On-site'), 'On-site');
  assert.equal(getWorkModeLabel('On-site'), 'On-site (Offline)');
  assert.equal(getWorkModeLabel('Online'), 'Online');
});

test('Monthly Offline/Online distinct days & hours + Sat-Fri week summation exclude open sessions', () => {
  const ref = new Date('2026-12-15T19:00:00+02:00');
  const summary = computeAttendanceSummary(sampleLogs, ref);

  // Today (2026-12-15): 180 + 60 + 150 = 390 (open session l5 excluded)
  assert.equal(summary.todayMinutes, 390);
  // Week (Sat Dec 12 - Fri Dec 18): includes Saturday Dec 12 (120 min) -> 510
  assert.equal(summary.weekMinutes, 510);
  assert.equal(summary.dailyWeekMinutes['2026-12-12'], 120);
  assert.equal(summary.dailyWeekMinutes['2026-12-15'], 390);

  // Monthly 6-card metrics (December 2026):
  // Offline: 2 sessions on 2026-12-15 -> 1 distinct day, 240 min (4h 00m)
  // Online: 1 session on 2026-12-15 + 1 on 2026-12-12 -> 2 distinct days, 270 min (4h 30m); open l5 excluded
  // Totals: Offline + Online -> 3 days, 510 min (8h 30m)
  assert.equal(summary.monthName, 'December 2026');
  assert.equal(summary.monthOfflineDays, 1);
  assert.equal(summary.monthOfflineMinutes, 240);
  assert.equal(summary.monthOnlineDays, 2);
  assert.equal(summary.monthOnlineMinutes, 270);
  assert.equal(summary.monthTotalDays, 3);
  assert.equal(summary.monthTotalMinutes, 510);

  assert.equal(summary.completedCount, 4);
  assert.equal(summary.openCount, 1);
  assert.deepEqual(summary.byWorkMode, {
    'On-site': 240,
    Online: 270,
  });
});

test('filterAttendanceLogs filters accurately by member, range, status, and workMode', () => {
  const onlySaraOnline = filterAttendanceLogs(sampleLogs, {
    userId: 'u1',
    workMode: 'Online',
    periodMode: 'month',
    month: '2026-12',
  });
  assert.equal(onlySaraOnline.length, 2);

  const saturdayRange = filterAttendanceLogs(sampleLogs, {
    periodMode: 'range',
    startDate: '2026-12-12',
    endDate: '2026-12-12',
  });
  assert.equal(saturdayRange.length, 1);
  assert.equal(saturdayRange[0].id, 'l4');

  const openOnly = filterAttendanceLogs(sampleLogs, { status: 'open' });
  assert.equal(openOnly.length, 1);
  assert.equal(openOnly[0].id, 'l5');
});

test('sanitizeCsvCell neutralizes Excel formula injection and quotes commas/quotes', () => {
  assert.equal(sanitizeCsvCell('=SUM(A1:A5)'), "'=SUM(A1:A5)");
  assert.equal(sanitizeCsvCell('+cmd'), "'+cmd");
  assert.equal(sanitizeCsvCell('Hello, "World"'), '"Hello, ""World"""');
  assert.equal(sanitizeCsvCell('2026-12-15'), '2026-12-15');
});

test('Session Logs CSV & Member Summary CSV include UTF-8 BOM, GPS location, track_head role, and no External Task column', () => {
  const logsCsv = buildSessionLogsCsv(sampleLogs);
  assert.ok(logsCsv.startsWith('\uFEFFDate (Africa/Cairo),Member Name,Check-In (Africa/Cairo)'));
  assert.ok(logsCsv.includes('"Check-In Location (Lat, Lng)",Check-In Map Link,"Check-Out Location (Lat, Lng)"'));
  assert.ok(logsCsv.includes('30.044420, 31.235712'));
  assert.ok(logsCsv.includes('https://www.google.com/maps?q=30.04442,31.235712'));
  assert.ok(logsCsv.includes('On-site (Offline)'));
  assert.ok(logsCsv.includes('Dr. Rania (rania@team.edu)'));
  assert.ok(!logsCsv.includes('External Task'));

  const memberSummaries = computeMemberSummaries(sampleLogs, sampleUsers, { includeAllUsers: true });
  assert.equal(memberSummaries.length, 2);
  const sara = memberSummaries.find((m) => m.userId === 'u1');
  assert.equal(sara.role, 'track_head');
  assert.equal(sara.offlineDays, 1);
  assert.equal(sara.offlineMinutes, 240);
  assert.equal(sara.onlineDays, 2);
  assert.equal(sara.onlineMinutes, 270);
  assert.equal(sara.totalDays, 3);
  assert.equal(sara.totalMinutes, 510);
  assert.equal(sara.completedSessions, 4);

  const summaryCsv = buildMemberSummaryCsv(memberSummaries, '2026-12');
  assert.ok(summaryCsv.startsWith('\uFEFFPeriod,Member Name,Email,Role,Completed Sessions,Open Sessions,Total Days'));
  assert.ok(!summaryCsv.includes('External Task'));
  assert.ok(summaryCsv.includes('2026-12,Sara Ahmed,sara@team.edu,track_head,4,0,3,08:30,510,1,04:00,2,04:30'));
});
