/**
 * reporting-utils.js
 * Pure filtering, hour calculation, monthly offline/online day & hour metrics,
 * work-mode breakdown (On-site / Offline & Online), and UTF-8 BOM CSV exports.
 * Zero external dependencies — directly testable in Node.js and browsers.
 */

import {
  formatCairoDateTimeForCsv,
  formatCairoMonthName,
  formatDurationHHMM,
  getCairoDateKey,
  getCairoMonthKey,
  getCairoWeekBounds,
  getCairoWeekDays,
} from './time-utils.js';

export const WORK_MODES = ['On-site', 'Online'];

export const WORK_MODE_LABELS = {
  'On-site': 'On-site (Offline)',
  Online: 'Online',
};

/**
 * Normalizes legacy/synonym work modes to canonical SRS values ('On-site' or 'Online').
 * @param {string} mode
 * @returns {string}
 */
export function normalizeWorkMode(mode) {
  if (!mode) return 'On-site';
  const cleaned = String(mode).trim();
  const lower = cleaned.toLowerCase();
  if (lower === 'offline' || lower === 'on-site (offline)' || lower === 'on-site') {
    return 'On-site';
  }
  if (lower === 'online') {
    return 'Online';
  }
  return cleaned;
}

/**
 * Display label for a work mode ("On-site (Offline)" or "Online").
 * @param {string} mode
 * @returns {string}
 */
export function getWorkModeLabel(mode) {
  const canonical = normalizeWorkMode(mode);
  return WORK_MODE_LABELS[canonical] || canonical;
}

/**
 * Filters attendance logs by member, date range / month, status, and work mode.
 * @param {Array<object>} logs
 * @param {object} filters
 */
export function filterAttendanceLogs(logs = [], filters = {}) {
  const {
    userId = '',
    memberQuery = '',
    periodMode = 'all', // 'month' | 'range' | 'all'
    month = '',
    startDate = '',
    endDate = '',
    status = '',
    workMode = '',
  } = filters;

  const queryLower = memberQuery.trim().toLowerCase();
  const targetMode = workMode ? normalizeWorkMode(workMode) : '';

  return logs.filter((log) => {
    if (userId && log.userId !== userId) return false;

    if (queryLower) {
      const name = String(log.userName || '').toLowerCase();
      if (!name.includes(queryLower)) return false;
    }

    if (status && log.status !== status) return false;

    if (targetMode && normalizeWorkMode(log.workMode) !== targetMode) return false;

    const logDate = String(log.date || '');
    if (periodMode === 'month' && month) {
      if (!logDate.startsWith(month)) return false;
    } else if (periodMode === 'range') {
      if (startDate && logDate < startDate) return false;
      if (endDate && logDate > endDate) return false;
    }

    return true;
  });
}

/**
 * Computes approved hours summary, 7-day weekly breakdown (Sat–Fri), work-mode breakdown,
 * and current-month Offline/Online distinct days & total hours.
 * Open sessions are excluded from approved hour and day totals.
 * @param {Array<object>} logs
 * @param {Date|string|number} [referenceDate=new Date()]
 */
export function computeAttendanceSummary(logs = [], referenceDate = new Date()) {
  const todayKey = getCairoDateKey(referenceDate);
  const monthKey = getCairoMonthKey(referenceDate);
  const monthName = formatCairoMonthName(referenceDate);
  const weekBounds = getCairoWeekBounds(referenceDate);
  const weekDays = getCairoWeekDays(referenceDate);

  const dailyWeekMinutes = {};
  for (const d of weekDays) {
    dailyWeekMinutes[d.dateKey] = 0;
  }

  const byWorkMode = {
    'On-site': 0,
    Online: 0,
  };

  const monthOfflineDateSet = new Set();
  const monthOnlineDateSet = new Set();
  let monthOfflineMinutes = 0;
  let monthOnlineMinutes = 0;

  let todayMinutes = 0;
  let weekMinutes = 0;
  let monthMinutes = 0;
  let totalApprovedMinutes = 0;
  let completedCount = 0;
  let openCount = 0;

  for (const log of logs) {
    if (log.status === 'open') {
      openCount += 1;
      continue;
    }

    const mins = Math.max(0, Number(log.durationMinutes) || 0);
    const dateKey = String(log.date || '');
    const mode = normalizeWorkMode(log.workMode);

    completedCount += 1;
    totalApprovedMinutes += mins;

    if (dateKey === todayKey) {
      todayMinutes += mins;
    }
    if (dateKey >= weekBounds.startDate && dateKey <= weekBounds.endDate) {
      weekMinutes += mins;
      if (Object.prototype.hasOwnProperty.call(dailyWeekMinutes, dateKey)) {
        dailyWeekMinutes[dateKey] += mins;
      }
    }
    if (dateKey.startsWith(monthKey)) {
      monthMinutes += mins;
      if (mode === 'On-site') {
        monthOfflineMinutes += mins;
        if (dateKey) monthOfflineDateSet.add(dateKey);
      } else if (mode === 'Online') {
        monthOnlineMinutes += mins;
        if (dateKey) monthOnlineDateSet.add(dateKey);
      }
    }

    if (Object.prototype.hasOwnProperty.call(byWorkMode, mode)) {
      byWorkMode[mode] += mins;
    }
  }

  const monthOfflineDays = monthOfflineDateSet.size;
  const monthOnlineDays = monthOnlineDateSet.size;
  const monthTotalDays = monthOfflineDays + monthOnlineDays;
  const monthTotalMinutes = monthOfflineMinutes + monthOnlineMinutes;

  return {
    todayMinutes,
    weekMinutes,
    monthMinutes,
    monthKey,
    monthName,
    monthOfflineDays,
    monthOfflineMinutes,
    monthOnlineDays,
    monthOnlineMinutes,
    monthTotalDays,
    monthTotalMinutes,
    totalApprovedMinutes,
    completedCount,
    openCount,
    dailyWeekMinutes,
    weekDays,
    byWorkMode,
  };
}

/**
 * Computes per-member aggregated summaries (days & hours for Offline, Online, and Total)
 * for Dashboard summary tables & Summary CSV export.
 * @param {Array<object>} logs Filtered logs to aggregate
 * @param {Array<object>} [users=[]] Optional full user directory to include metadata
 * @param {{ includeAllUsers?: boolean }} [options={}] When true, includes users with 0 logs too
 */
export function computeMemberSummaries(logs = [], users = [], { includeAllUsers = false } = {}) {
  const userMap = new Map();
  for (const u of users) {
    userMap.set(u.id || u.uid, u);
  }

  const map = new Map();

  function ensureEntry(userId, fallbackName) {
    if (!map.has(userId)) {
      const profile = userMap.get(userId);
      map.set(userId, {
        userId,
        name: profile?.name || fallbackName || 'Unknown Member',
        email: profile?.email || '',
        role: profile?.role || 'member',
        isActive: profile?.isActive !== false,
        completedSessions: 0,
        openSessions: 0,
        offlineDateSet: new Set(),
        onlineDateSet: new Set(),
        offlineMinutes: 0,
        onlineMinutes: 0,
        totalMinutes: 0,
        byWorkMode: {
          'On-site': 0,
          Online: 0,
        },
      });
    }
    return map.get(userId);
  }

  if (includeAllUsers) {
    for (const u of users) {
      ensureEntry(u.id || u.uid, u.name || u.email);
    }
  }

  for (const log of logs) {
    const entry = ensureEntry(log.userId, log.userName);
    if (log.status === 'open') {
      entry.openSessions += 1;
      continue;
    }
    const mins = Math.max(0, Number(log.durationMinutes) || 0);
    const dateKey = String(log.date || '');
    const mode = normalizeWorkMode(log.workMode);

    entry.completedSessions += 1;
    entry.totalMinutes += mins;
    if (mode === 'On-site') {
      entry.offlineMinutes += mins;
      entry.byWorkMode['On-site'] += mins;
      if (dateKey) entry.offlineDateSet.add(dateKey);
    } else if (mode === 'Online') {
      entry.onlineMinutes += mins;
      entry.byWorkMode.Online += mins;
      if (dateKey) entry.onlineDateSet.add(dateKey);
    }
  }

  return Array.from(map.values())
    .map((entry) => {
      const offlineDays = entry.offlineDateSet.size;
      const onlineDays = entry.onlineDateSet.size;
      const totalDays = offlineDays + onlineDays;
      return {
        userId: entry.userId,
        name: entry.name,
        email: entry.email,
        role: entry.role,
        isActive: entry.isActive,
        completedSessions: entry.completedSessions,
        openSessions: entry.openSessions,
        offlineDays,
        offlineMinutes: entry.offlineMinutes,
        onlineDays,
        onlineMinutes: entry.onlineMinutes,
        totalDays,
        totalMinutes: entry.totalMinutes,
        byWorkMode: entry.byWorkMode,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Escapes a single CSV value safely for Microsoft Excel, neutralizing formula injection.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);

  // Neutralize Excel formula injection if cell begins with =, +, -, @, tab, or CR
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }

  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatLocationCoords(loc) {
  if (!loc || typeof loc.lat !== 'number' || typeof loc.lng !== 'number') return '';
  return `${loc.lat.toFixed(6)}, ${loc.lng.toFixed(6)}`;
}

/**
 * Builds UTF-8 BOM CSV string for flat session logs (1 row per session).
 * All timestamps are rendered strictly in Africa/Cairo.
 * @param {Array<object>} logs
 * @returns {string}
 */
export function buildSessionLogsCsv(logs = []) {
  const headers = [
    'Date (Africa/Cairo)',
    'Member Name',
    'Check-In (Africa/Cairo)',
    'Check-Out (Africa/Cairo)',
    'Duration (Minutes)',
    'Duration (HH:MM)',
    'Work Mode',
    'Status',
    'Check-In Location (Lat, Lng)',
    'Check-In Map Link',
    'Check-Out Location (Lat, Lng)',
    'Notes',
    'Edited By',
    'Edit Reason',
  ];

  const rows = [headers.map(sanitizeCsvCell).join(',')];

  for (const log of logs) {
    const isOpen = log.status === 'open';
    const mins = isOpen ? '' : Math.max(0, Number(log.durationMinutes) || 0);
    const hhmm = isOpen ? '' : formatDurationHHMM(mins);
    const inCoords = formatLocationCoords(log.checkInLocation);
    const inMap = inCoords
      ? log.checkInLocation.mapUrl || `https://www.google.com/maps?q=${log.checkInLocation.lat},${log.checkInLocation.lng}`
      : '';
    const outCoords = formatLocationCoords(log.checkOutLocation);

    const row = [
      log.date || '',
      log.userName || '',
      formatCairoDateTimeForCsv(log.checkIn),
      log.checkOut ? formatCairoDateTimeForCsv(log.checkOut) : 'Open',
      mins,
      hhmm,
      getWorkModeLabel(log.workMode),
      log.status || '',
      inCoords || (log.checkInLocationStatus === 'denied' ? 'Permission denied' : ''),
      inMap,
      outCoords,
      log.notes || '',
      log.editedBy || '',
      log.editReason || '',
    ];
    rows.push(row.map(sanitizeCsvCell).join(','));
  }

  return `\uFEFF${rows.join('\r\n')}`;
}

/**
 * Builds UTF-8 BOM CSV string for per-member aggregated summary & work-mode breakdown.
 * @param {Array<object>} memberSummaries
 * @param {string} [periodLabel='All Records']
 * @returns {string}
 */
export function buildMemberSummaryCsv(memberSummaries = [], periodLabel = 'All Records') {
  const headers = [
    'Period',
    'Member Name',
    'Email',
    'Role',
    'Completed Sessions',
    'Open Sessions',
    'Total Days',
    'Total Hours (HH:MM)',
    'Total Minutes',
    'Offline Days',
    'On-site / Offline (HH:MM)',
    'Online Days',
    'Online (HH:MM)',
  ];

  const rows = [headers.map(sanitizeCsvCell).join(',')];

  for (const item of memberSummaries) {
    const row = [
      periodLabel,
      item.name,
      item.email,
      item.role,
      item.completedSessions,
      item.openSessions,
      item.totalDays ?? 0,
      formatDurationHHMM(item.totalMinutes),
      item.totalMinutes,
      item.offlineDays ?? 0,
      formatDurationHHMM(item.byWorkMode['On-site'] || 0),
      item.onlineDays ?? 0,
      formatDurationHHMM(item.byWorkMode.Online || 0),
    ];
    rows.push(row.map(sanitizeCsvCell).join(','));
  }

  return `\uFEFF${rows.join('\r\n')}`;
}

/**
 * Triggers a browser file download for a UTF-8 CSV string.
 * @param {string} csvContent
 * @param {string} filename
 */
export function downloadCsvFile(csvContent, filename) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
